"""
engine.py: 幾何計算およびデータフェッチエンジン
"""

from collections import OrderedDict
from dataclasses import dataclass, field
import math
import time
from typing import Any, Dict, List, Optional, Tuple
import httpx
from constants import (
    SEARCH_RADIUS_NM, FLIGHT_HOLD_SEC, MAX_NEAREST_AIRPORT_KM, MAJOR_AIRPORTS,
    AIRLINE_DATA, AIRCRAFT_MAP, COMPASS_MAP, WMO_CODES, GROUND_VEHICLE_PREFIXES
)

ROUTE_CACHE_TTL_SEC = 3600.0
ROUTE_NOT_FOUND_TTL_SEC = 600.0
MAX_ROUTE_CACHE_SIZE = 500
FLIGHTS_PROXY_CACHE_TTL_SEC = 5.0
MAX_LOCATION_STATES = 64
LOCATION_STATE_TTL_SEC = 600.0
MAX_ROUTE_LOOKUPS_PER_TICK = 4


def calc_geo_metrics(lat1: float, lon1: float, lat2: float, lon2: float, alt_ft: int = 0) -> Tuple[float, float, float]:
    R = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2)**2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2)**2
    a = min(1.0, max(0.0, a))
    distance_km = 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    y = math.sin(dlambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlambda)
    bearing_deg = (math.degrees(math.atan2(y, x)) + 360) % 360
    return distance_km, bearing_deg, alt_ft * 0.3048


def deg_to_compass_code(deg: float) -> str:
    codes = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    return codes[int((deg + 22.5) % 360 // 45)]


def deg_to_compass_16(deg: float) -> str:
    val = int((deg / 22.5) + 0.5)
    arr = ["北", "北北東", "北東", "東北東", "東", "東南東", "南東", "南南東", "南", "南南西", "南西", "西南西", "西", "西北西", "北西", "北北西"]
    return arr[val % 16]


def describe_weather_code(code: Optional[int]) -> str:
    if code is None:
        return "不明"
    return WMO_CODES.get(code, "不明")


def get_nearest_airport(lat: float, lon: float) -> Tuple[str, str, float, float, bool]:
    nearest_code, nearest_name = "", ""
    nearest_lat, nearest_lon = 0.0, 0.0
    min_dist = float("inf")
    for code, (a_lat, a_lon, name) in MAJOR_AIRPORTS.items():
        dist, _, _ = calc_geo_metrics(lat, lon, a_lat, a_lon)
        if dist < min_dist:
            min_dist = dist
            nearest_code, nearest_name, nearest_lat, nearest_lon = code, name, a_lat, a_lon
    if min_dist > MAX_NEAREST_AIRPORT_KM:
        return "LOCAL", "観測地点", lat, lon, True
    return nearest_code, nearest_name, nearest_lat, nearest_lon, False


@dataclass
class _LocationState:
    tracked_flights: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    cached_weather: Dict[str, str] = field(default_factory=lambda: {
        "temp": "--", "humidity": "--", "condition": "--", "wind_speed": "--", "wind_dir": "--"
    })
    last_weather_fetch: float = 0.0
    last_api_fetch: float = 0.0
    last_access: float = 0.0


class UniversalFlightEngine:
    def __init__(self, client_factory=None):
        self._client_factory = client_factory
        # callsign -> (route_or_none, expires_at)
        self.route_cache: "OrderedDict[str, Tuple[Optional[str], float]]" = OrderedDict()
        # (lat_2dp, lon_2dp) -> _LocationState
        self._locations: "OrderedDict[Tuple[float, float], _LocationState]" = OrderedDict()
        # proxy cache: (lat_2dp, lon_2dp, radius) -> (payload_dict, expires_at)
        self._proxy_flights_cache: Dict[Tuple[float, float, int], Tuple[Dict[str, Any], float]] = {}
        # proxy route cache: callsign -> (status_code, payload_dict, expires_at)
        self._proxy_route_cache: "OrderedDict[str, Tuple[int, Dict[str, Any], float]]" = OrderedDict()
        self.headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            "Accept": "application/json",
        }

    def _create_client(self) -> httpx.AsyncClient:
        if self._client_factory is not None:
            return self._client_factory()
        return httpx.AsyncClient(headers=self.headers, follow_redirects=True)

    def _get_location_state(self, lat: float, lon: float, now: float) -> _LocationState:
        key = (round(lat, 2), round(lon, 2))
        # 古い座標状態を掃除
        expired = [k for k, st in self._locations.items() if (now - st.last_access) > LOCATION_STATE_TTL_SEC]
        for k in expired:
            del self._locations[k]

        state = self._locations.get(key)
        if state is None:
            state = _LocationState(last_access=now)
            self._locations[key] = state
            while len(self._locations) > MAX_LOCATION_STATES:
                self._locations.popitem(last=False)
        else:
            state.last_access = now
            self._locations.move_to_end(key)
        return state

    def _get_cached_route(self, callsign: str, now: float) -> Tuple[bool, Optional[str]]:
        entry = self.route_cache.get(callsign)
        if entry is None:
            return False, None
        value, expires_at = entry
        if now >= expires_at:
            del self.route_cache[callsign]
            return False, None
        return True, value

    def _set_cached_route(self, callsign: str, value: Optional[str], ttl: float, now: float) -> None:
        if callsign in self.route_cache:
            del self.route_cache[callsign]
        self.route_cache[callsign] = (value, now + ttl)
        while len(self.route_cache) > MAX_ROUTE_CACHE_SIZE:
            self.route_cache.popitem(last=False)

    async def lookup_route(self, client: httpx.AsyncClient, callsign: str) -> Optional[str]:
        now = time.time()
        hit, value = self._get_cached_route(callsign, now)
        if hit:
            return value
        try:
            r = await client.get(f"https://api.adsbdb.com/v0/callsign/{callsign}", timeout=2.5)
            if r.status_code == 200:
                fr = r.json().get("response", {}).get("flightroute", {})
                o = fr.get("origin", {}).get("iata_code")
                d = fr.get("destination", {}).get("iata_code")
                if o and d:
                    route = f"{o} > {d}"
                    self._set_cached_route(callsign, route, ROUTE_CACHE_TTL_SEC, now)
                    return route
                self._set_cached_route(callsign, None, ROUTE_NOT_FOUND_TTL_SEC, now)
                return None
            if r.status_code == 404:
                self._set_cached_route(callsign, None, ROUTE_NOT_FOUND_TTL_SEC, now)
        except Exception:
            # タイムアウト・通信エラー時はキャッシュせず次回再試行
            pass
        return None

    async def get_weather(self, client: httpx.AsyncClient, state: _LocationState, lat: float, lon: float) -> Dict[str, str]:
        now = time.time()
        if (now - state.last_weather_fetch) < 300:
            return state.cached_weather
        try:
            url = (
                f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
                f"&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m"
                f"&wind_speed_unit=ms&timezone=auto"
            )
            r = await client.get(url, timeout=2.5)
            if r.status_code == 200:
                c = r.json().get("current", {})
                temp = c.get("temperature_2m")
                humidity = c.get("relative_humidity_2m")
                wind_speed = c.get("wind_speed_10m")
                wind_dir = c.get("wind_direction_10m")
                state.cached_weather = {
                    "temp": str(temp) if temp is not None else "--",
                    "humidity": str(humidity) if humidity is not None else "--",
                    "condition": describe_weather_code(c.get("weather_code")),
                    "wind_speed": str(round(wind_speed, 1)) if wind_speed is not None else "--",
                    "wind_dir": deg_to_compass_16(wind_dir) if wind_dir is not None else "--",
                }
                state.last_weather_fetch = now
        except Exception:
            pass
        return state.cached_weather

    async def proxy_flights(self, lat: float, lon: float, radius: int = SEARCH_RADIUS_NM) -> Tuple[int, Dict[str, Any]]:
        now = time.time()
        cache_key = (round(lat, 2), round(lon, 2), radius)
        cached = self._proxy_flights_cache.get(cache_key)
        if cached is not None and now < cached[1]:
            return 200, cached[0]

        # 期限切れエントリを軽く掃除
        if len(self._proxy_flights_cache) > 64:
            self._proxy_flights_cache = {k: v for k, v in self._proxy_flights_cache.items() if now < v[1]}

        urls = [
            f"https://opendata.adsb.fi/api/v2/lat/{lat:.4f}/lon/{lon:.4f}/dist/{radius}",
            f"https://api.adsb.lol/v2/point/{lat:.4f}/{lon:.4f}/{radius}",
            f"https://api.airplanes.live/v2/point/{lat:.4f}/{lon:.4f}/{radius}",
        ]
        async with self._create_client() as client:
            for url in urls:
                try:
                    r = await client.get(url, timeout=4.0)
                    if r.status_code == 200:
                        data = r.json()
                        if isinstance(data, dict):
                            self._proxy_flights_cache[cache_key] = (data, now + FLIGHTS_PROXY_CACHE_TTL_SEC)
                            return 200, data
                except Exception:
                    continue
        return 502, {"error": "Upstream ADS-B providers unavailable", "ac": []}

    async def proxy_route(self, callsign: str) -> Tuple[int, Dict[str, Any]]:
        now = time.time()
        cached = self._proxy_route_cache.get(callsign)
        if cached is not None and now < cached[2]:
            return cached[0], cached[1]
        if cached is not None:
            del self._proxy_route_cache[callsign]

        async with self._create_client() as client:
            try:
                r = await client.get(f"https://api.adsbdb.com/v0/callsign/{callsign}", timeout=3.0)
                if r.status_code == 200:
                    data = r.json()
                    self._proxy_route_cache[callsign] = (200, data, now + ROUTE_CACHE_TTL_SEC)
                    while len(self._proxy_route_cache) > MAX_ROUTE_CACHE_SIZE:
                        self._proxy_route_cache.popitem(last=False)
                    return 200, data
                if r.status_code == 404:
                    payload = {"error": "Not found"}
                    self._proxy_route_cache[callsign] = (404, payload, now + ROUTE_NOT_FOUND_TTL_SEC)
                    while len(self._proxy_route_cache) > MAX_ROUTE_CACHE_SIZE:
                        self._proxy_route_cache.popitem(last=False)
                    return 404, payload
            except Exception:
                pass
        return 502, {"error": "Upstream route provider unavailable"}

    async def update_flights(self, home_lat: float, home_lon: float, visible_bearings: List[str]):
        current_time = time.time()
        state = self._get_location_state(home_lat, home_lon, current_time)
        apt_code, apt_name, apt_lat, apt_lon, is_local_fallback = get_nearest_airport(home_lat, home_lon)

        async with self._create_client() as client:
            if (current_time - state.last_api_fetch) >= 3.0:
                raw_list = None
                for url in [
                    f"https://opendata.adsb.fi/api/v2/lat/{home_lat:.4f}/lon/{home_lon:.4f}/dist/{SEARCH_RADIUS_NM}",
                    f"https://api.adsb.lol/v2/point/{home_lat:.4f}/{home_lon:.4f}/{SEARCH_RADIUS_NM}",
                    f"https://api.airplanes.live/v2/point/{home_lat:.4f}/{home_lon:.4f}/{SEARCH_RADIUS_NM}",
                ]:
                    try:
                        r = await client.get(url, timeout=3.5)
                        if r.status_code == 200:
                            data = r.json()
                            raw_list = data.get("ac") or data.get("aircraft")
                            if raw_list is not None:
                                state.last_api_fetch = current_time
                                break
                    except Exception:
                        continue

                if raw_list is not None:
                    parsed_list = []
                    for raw in raw_list:
                        lat, lon = raw.get("lat"), raw.get("lon")
                        if lat is None or lon is None:
                            continue
                        alt = raw.get("alt_baro")
                        gs = int(raw.get("gs") or 0)
                        alt_baro = 0 if alt in ("ground", None) else int(alt)
                        cs = str(raw.get("flight") or "").strip().upper()

                        if not cs or gs < 40 or any(cs.startswith(p) for p in GROUND_VEHICLE_PREFIXES):
                            continue

                        dist_home, bearing_home, _ = calc_geo_metrics(home_lat, home_lon, lat, lon, alt_baro)
                        dist_apt, _, _ = calc_geo_metrics(lat, lon, apt_lat, apt_lon, alt_baro)
                        is_near_apt = dist_apt <= 20.0 and alt_baro <= 6500
                        parsed_list.append((raw, lat, lon, cs, gs, alt_baro, dist_home, bearing_home, is_near_apt))

                    uncached = [
                        item for item in parsed_list
                        if not self._get_cached_route(item[3], current_time)[0]
                    ]
                    uncached.sort(key=lambda it: (not it[8], it[6]))
                    for item in uncached[:MAX_ROUTE_LOOKUPS_PER_TICK]:
                        await self.lookup_route(client, item[3])

                    for raw, lat, lon, cs, gs, alt_baro, dist_home, bearing_home, is_near_apt in parsed_list:
                        vr_raw = raw.get("baro_rate")
                        if vr_raw is None:
                            vr_raw = raw.get("geom_rate")
                        if vr_raw is None:
                            vr_raw = raw.get("vert_rate")
                        vr = int(vr_raw or 0)
                        track = raw.get("track") if raw.get("track") is not None else raw.get("true_heading")
                        hex_id = str(raw.get("hex") or cs).strip()
                        compass_home = deg_to_compass_code(bearing_home)
                        _, api_route = self._get_cached_route(cs, current_time)

                        is_target_apt = False
                        if not is_local_fallback and api_route and apt_code in api_route.split(" > "):
                            is_target_apt = True
                        elif is_near_apt:
                            is_target_apt = True

                        prev_f = state.tracked_flights.get(cs)
                        if prev_f:
                            is_target_apt = is_target_apt or bool(prev_f.get("is_target", False))

                        phase = "通過・周辺便"
                        if is_target_apt:
                            if alt_baro <= 3500 and vr > 150:
                                phase = f"{apt_name} 離陸・上昇"
                            elif alt_baro <= 4500 and vr < -150:
                                phase = f"{apt_name} 進入・降下"
                            elif vr > 250:
                                phase = "離陸・上昇中"
                            elif vr < -250:
                                phase = "進入・降下中"
                            else:
                                phase = f"{apt_name}空域 飛行中"

                        al_info = AIRLINE_DATA.get(cs[:3], AIRLINE_DATA.get(cs[:2], {"name": "民間機", "code": cs[:3], "color": "#475569"}))
                        route_str = api_route
                        if not route_str:
                            h_compass = deg_to_compass_code(track) if track is not None else "---"
                            route_str = f"{apt_code} > {h_compass}" if is_target_apt else f"PASS > {h_compass}"

                        state.tracked_flights[cs] = {
                            "hex": hex_id,
                            "lat": lat,
                            "lon": lon,
                            "callsign": cs,
                            "airline": al_info["name"],
                            "airline_code": al_info["code"],
                            "color": al_info["color"],
                            "route": route_str,
                            "phase": phase,
                            "model": AIRCRAFT_MAP.get(raw.get("t", ""), raw.get("t", "Aircraft")),
                            "alt": alt_baro,
                            "vr": vr,
                            "gs": gs,
                            "track": track,
                            "distance": round(dist_home, 1),
                            "distance_raw": dist_home,
                            "compass": COMPASS_MAP.get(compass_home, compass_home),
                            "compass_code": compass_home,
                            "bearing": bearing_home,
                            "is_target": is_target_apt,
                            "last_seen": current_time,
                        }

            weather_data = await self.get_weather(client, state, home_lat, home_lon)

        window_f, other_f = [], []
        for cs, f in list(state.tracked_flights.items()):
            age = current_time - f["last_seen"]
            if age > FLIGHT_HOLD_SEC:
                del state.tracked_flights[cs]
                continue

            f_copy = dict(f)
            f_copy["is_holding"] = age > 5.0
            f_copy["age_sec"] = int(age)

            in_win = (f["compass_code"] in visible_bearings) if visible_bearings else True
            if f["is_target"] and in_win:
                window_f.append(f_copy)
            else:
                other_f.append(f_copy)

        window_f.sort(key=lambda x: x["distance_raw"])
        other_f.sort(key=lambda x: x["distance_raw"])
        return window_f, other_f[:10], weather_data, apt_code, apt_name