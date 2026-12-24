/**
 * flight-engine.js
 * ブラウザ完結型 Universal Flight Board コアエンジン（proxy.php / FastAPI 両対応）
 */

const SEARCH_RADIUS_NM = 15;             // 探索半径 (海里: 約27.78km)
const FLIGHT_HOLD_SEC = 90.0;            // 通信途絶時の保持秒数
const MAX_ROUTE_LOOKUPS_PER_TICK = 4;    // 1回の更新で新規ルート検索する最大件数
const ROUTE_CACHE_TTL_MS = 3600 * 1000;  // ルート取得成功キャッシュ (1時間)
const ROUTE_NOT_FOUND_TTL_MS = 600 * 1000; // ルート未登録キャッシュ (10分)
const MAX_ROUTE_CACHE_SIZE = 500;        // ルートキャッシュ最大件数
const MAX_NEAREST_AIRPORT_KM = 200.0;    // 最寄り空港として紐づける最大距離

// 全国主要空港マスタ (IATAコード: [緯度, 経度, 名称])
const MAJOR_AIRPORTS = {
  "CTS": [42.7752, 141.6923, "新千歳"], "OKD": [43.1167, 141.3833, "丘珠"],
  "HKD": [41.7772, 140.8222, "函館"], "AKJ": [43.6708, 142.4475, "旭川"],
  "OBO": [42.7333, 143.2172, "帯広"], "KUH": [43.0408, 144.1931, "釧路"],
  "MMB": [43.8808, 144.1642, "女満別"], "WKJ": [45.4042, 141.8011, "稚内"],
  "RIS": [45.2422, 141.1128, "利尻"], "MBE": [44.3042, 143.4044, "紋別"],
  "SHB": [43.5775, 144.9606, "中標津"], "AOJ": [40.7333, 140.6900, "青森"],
  "MSJ": [40.7039, 141.3689, "三沢"], "ONJ": [40.1914, 140.3711, "大館能代"],
  "AXT": [39.6156, 140.2186, "秋田"], "HNA": [39.4289, 141.1350, "花巻"],
  "SYO": [38.8122, 139.7872, "庄内"], "SDJ": [38.1397, 140.9169, "仙台"],
  "GAJ": [38.4119, 140.3711, "山形"], "FKS": [37.2272, 140.4286, "福島"],
  "HND": [35.5494, 139.7798, "羽田"], "NRT": [35.7647, 140.3863, "成田"],
  "IBR": [36.1822, 140.4150, "茨城"], "KIJ": [37.9558, 139.1133, "新潟"],
  "MMJ": [36.1667, 137.9222, "松本"], "TOY": [36.6486, 137.1875, "富山"],
  "KMQ": [36.3944, 136.4075, "小松"], "NTQ": [37.2933, 136.9619, "能登"],
  "FSZ": [34.7961, 138.1894, "静岡"], "NGO": [34.8583, 136.8054, "中部"],
  "NKM": [35.2550, 136.9242, "小牧"], "ITM": [34.7855, 135.4382, "伊丹"],
  "KIX": [34.4320, 135.2304, "関西"], "UKB": [34.6328, 135.2239, "神戸"],
  "SHM": [33.6622, 135.3619, "南紀白浜"], "TJH": [35.5122, 134.7858, "但馬"],
  "OKJ": [34.7578, 133.8553, "岡山"], "HIJ": [34.4361, 132.9194, "広島"],
  "IWK": [34.1436, 132.2356, "岩国"], "TTJ": [35.5300, 134.1658, "鳥取"],
  "YGJ": [35.4939, 133.2367, "米子"], "IZO": [35.4136, 132.8897, "出雲"],
  "IWJ": [34.6761, 131.9344, "石見"], "UBJ": [33.9300, 131.2789, "山口宇部"],
  "TAK": [34.2142, 134.0156, "高松"], "TKS": [34.1328, 134.6064, "徳島"],
  "MYJ": [33.8272, 132.6997, "松山"], "KCZ": [33.5461, 133.6694, "高知"],
  "FUK": [33.5859, 130.4507, "福岡"], "KKJ": [33.8394, 130.9664, "北九州"],
  "HSG": [33.1497, 130.3025, "佐賀"], "NGS": [32.9169, 129.9136, "長崎"],
  "OIT": [33.4794, 131.7375, "大分"], "KMJ": [32.8378, 130.8550, "熊本"],
  "KMI": [31.8772, 131.4486, "宮崎"], "KOJ": [31.8034, 130.7194, "鹿児島"],
  "TSJ": [34.2883, 129.3303, "対馬"], "FUJ": [32.6669, 128.8328, "福江"],
  "ASJ": [28.4306, 129.7125, "奄美"], "TKN": [27.8358, 128.8814, "徳之島"],
  "OKE": [27.4253, 128.7019, "沖永良部"], "RNJ": [27.0433, 128.4014, "与論"],
  "OKA": [26.1958, 127.6459, "那覇"], "UEO": [26.3639, 126.7136, "久米島"],
  "MMY": [24.7828, 125.2844, "宮古"], "SHI": [24.8267, 125.1444, "下地島"],
  "ISG": [24.3964, 124.2450, "新石垣"], "TRA": [24.6533, 124.6931, "多良間"],
  "OGN": [24.4667, 122.9772, "与那国"]
};

const AIRLINE_DATA = {
  "ANA": { name: "ANA", code: "ANA", color: "#001e62" },
  "NH":  { name: "ANA", code: "ANA", color: "#001e62" },
  "AKX": { name: "ANA WINGS", code: "AKX", color: "#001e62" },
  "AJX": { name: "Air Japan", code: "AJX", color: "#001e62" },
  "JAL": { name: "JAL", code: "JAL", color: "#cc0000" },
  "JL":  { name: "JAL", code: "JAL", color: "#cc0000" },
  "JLJ": { name: "J-AIR", code: "JLJ", color: "#cc0000" },
  "JTA": { name: "JTA", code: "JTA", color: "#cc0000" },
  "RAC": { name: "RAC", code: "RAC", color: "#cc0000" },
  "JAC": { name: "JAC", code: "JAC", color: "#059669" },
  "SKY": { name: "SKYMARK", code: "SKY", color: "#002b49" },
  "APJ": { name: "Peach", code: "APJ", color: "#ff66b2" },
  "JJP": { name: "Jetstar", code: "JJP", color: "#ff6600" },
  "SFJ": { name: "StarFlyer", code: "SFJ", color: "#111827" },
  "ADO": { name: "AIRDO", code: "ADO", color: "#ffd400" },
  "SNA": { name: "Solaseed", code: "SNA", color: "#008a45" },
  "FDA": { name: "FDA", code: "FDA", color: "#b91c1c" },
  "IBX": { name: "IBEX", code: "IBX", color: "#1d4ed8" },
  "AMX": { name: "AMX", code: "AMX", color: "#db2777" },
  "HAC": { name: "HAC", code: "HAC", color: "#cc0000" }
};

const AIRCRAFT_MAP = {
  "B788": "B787-8", "B789": "B787-9", "B78X": "B787-10",
  "B772": "B777-200", "B773": "B777-300", "B77W": "B777-300ER",
  "B763": "B767-300", "B737": "B737-700", "B738": "B737-800", "B38M": "B737 MAX 8",
  "A359": "A350-900", "A35K": "A350-1000",
  "A320": "A320", "A20N": "A320neo", "A321": "A321", "A21N": "A321neo",
  "E190": "E190", "E175": "E175", "E170": "E170",
  "CRJ7": "CRJ700", "DH8D": "DHC-8-400",
  "AT76": "ATR72", "AT72": "ATR72", "AT46": "ATR42"
};

const COMPASS_MAP = { "N": "北", "NE": "北東", "E": "東", "SE": "南東", "S": "南", "SW": "南西", "W": "西", "NW": "北西" };

const WMO_CODES = {
  0: "快晴",
  1: "晴れ",
  2: "一部曇り",
  3: "曇り",
  45: "霧",
  48: "霧氷",
  51: "弱い霧雨",
  53: "霧雨",
  55: "強い霧雨",
  56: "弱い凍霧雨",
  57: "凍霧雨",
  61: "小雨",
  63: "雨",
  65: "大雨",
  66: "弱い凍雨",
  67: "凍雨",
  71: "小雪",
  73: "雪",
  75: "大雪",
  77: "霧雪",
  80: "弱いにわか雨",
  81: "にわか雨",
  82: "激しいにわか雨",
  85: "弱いにわか雪",
  86: "にわか雪",
  95: "雷雨",
  96: "雹を伴う雷雨",
  99: "激しい雹を伴う雷雨"
};

const GROUND_VEHICLE_PREFIXES = ["DENKI", "CAR", "TUG", "TOW", "BUS", "FIRE", "FOLLOW", "OPS", "MNT", "FUEL", "GND", "TEST", "0000"];

function toRad(deg) { return (deg * Math.PI) / 180; }
function toDeg(rad) { return (rad * 180) / Math.PI; }

function calcGeoMetrics(lat1, lon1, lat2, lon2, altFt = 0) {
  const R = 6371.0;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(lat2 - lat1);
  const dlambda = toRad(lon2 - lon1);

  const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  const clampedA = Math.min(1, Math.max(0, a));
  const distanceKm = 2 * R * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  const y = Math.sin(dlambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dlambda);
  const bearingDeg = (toDeg(Math.atan2(y, x)) + 360) % 360;

  return { distanceKm, bearingDeg, altM: altFt * 0.3048 };
}

function degToCompassCode(deg) {
  const codes = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return codes[Math.floor(((deg + 22.5) % 360) / 45)];
}

function degToCompass16(deg) {
  const val = Math.floor(deg / 22.5 + 0.5);
  const arr = ["北", "北北東", "北東", "東北東", "東", "東南東", "南東", "南南東", "南", "南南西", "南西", "西南西", "西", "西北西", "北西", "北北西"];
  return arr[((val % 16) + 16) % 16];
}

function getNearestAirport(lat, lon) {
  let nearestCode = "", nearestName = "", nearestLat = 0.0, nearestLon = 0.0;
  let minDist = Infinity;
  for (const [code, [aLat, aLon, name]] of Object.entries(MAJOR_AIRPORTS)) {
    const { distanceKm } = calcGeoMetrics(lat, lon, aLat, aLon);
    if (distanceKm < minDist) {
      minDist = distanceKm;
      nearestCode = code;
      nearestName = name;
      nearestLat = aLat;
      nearestLon = aLon;
    }
  }
  if (minDist > MAX_NEAREST_AIRPORT_KM) {
    return {
      aptCode: "LOCAL",
      aptName: "観測地点",
      aptLat: lat,
      aptLon: lon,
      aptDistKm: 0,
      isLocalFallback: true
    };
  }
  return {
    aptCode: nearestCode,
    aptName: nearestName,
    aptLat: nearestLat,
    aptLon: nearestLon,
    aptDistKm: minDist,
    isLocalFallback: false
  };
}

function describeWeatherCode(code) {
  if (code == null || !Object.prototype.hasOwnProperty.call(WMO_CODES, code)) {
    return "不明";
  }
  return WMO_CODES[code];
}

async function fetchWithTimeout(url, timeoutMs = 4000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(id);
    return res;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

class UniversalFlightEngine {
  constructor(fetchImpl = fetchWithTimeout) {
    this.fetchImpl = fetchImpl;
    this.routeCache = new Map();
    this.trackedFlights = new Map();
    this.cachedWeather = { temp: "--", humidity: "--", condition: "--", wind_speed: "--", wind_dir: "--" };
    this.lastWeatherFetch = 0;
    this.lastApiFetch = 0;
    this.lastFetchOk = true;
    this.lastError = null;
  }

  _getCachedRoute(callsign, nowMs = Date.now()) {
    const entry = this.routeCache.get(callsign);
    if (!entry) return { hit: false, value: null };
    if (nowMs >= entry.expiresAt) {
      this.routeCache.delete(callsign);
      return { hit: false, value: null };
    }
    return { hit: true, value: entry.value };
  }

  _setCachedRoute(callsign, value, ttlMs, nowMs = Date.now()) {
    if (this.routeCache.has(callsign)) {
      this.routeCache.delete(callsign);
    }
    this.routeCache.set(callsign, { value, expiresAt: nowMs + ttlMs });
    while (this.routeCache.size > MAX_ROUTE_CACHE_SIZE) {
      const oldestKey = this.routeCache.keys().next().value;
      this.routeCache.delete(oldestKey);
    }
  }

  // proxy.php経由でルート検索（404のみ短期nullキャッシュ、5xx・タイムアウト時は次回リトライ）
  async lookupRoute(callsign) {
    const cached = this._getCachedRoute(callsign);
    if (cached.hit) {
      return cached.value;
    }
    try {
      const r = await this.fetchImpl(`proxy.php?type=route&cs=${encodeURIComponent(callsign)}`, 2500);
      if (r.ok) {
        const data = await r.json();
        const fr = data?.response?.flightroute || {};
        const o = fr?.origin?.iata_code;
        const d = fr?.destination?.iata_code;
        if (o && d) {
          const route = `${o} > ${d}`;
          this._setCachedRoute(callsign, route, ROUTE_CACHE_TTL_MS);
          return route;
        }
        this._setCachedRoute(callsign, null, ROUTE_NOT_FOUND_TTL_MS);
        return null;
      }
      if (r.status === 404) {
        this._setCachedRoute(callsign, null, ROUTE_NOT_FOUND_TTL_MS);
      }
    } catch (_) {
      // タイムアウト・ネットワークエラー時はキャッシュせず次回再試行
    }
    return null;
  }

  async getWeather(lat, lon) {
    const now = Date.now() / 1000;
    if (now - this.lastWeatherFetch < 300) {
      return this.cachedWeather;
    }
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=auto`;
      const r = await this.fetchImpl(url, 2500);
      if (r.ok) {
        const data = await r.json();
        const c = data?.current || {};
        this.cachedWeather = {
          temp: c.temperature_2m != null ? String(c.temperature_2m) : "--",
          humidity: c.relative_humidity_2m != null ? String(c.relative_humidity_2m) : "--",
          condition: describeWeatherCode(c.weather_code),
          wind_speed: c.wind_speed_10m != null ? String(Math.round(c.wind_speed_10m * 10) / 10) : "--",
          wind_dir: c.wind_direction_10m != null ? degToCompass16(c.wind_direction_10m) : "--"
        };
        this.lastWeatherFetch = now;
      }
    } catch (_) {
      // エラー時は前回キャッシュを維持
    }
    return this.cachedWeather;
  }

  async updateFlights(homeLat, homeLon, visibleBearings = []) {
    const currentTime = Date.now() / 1000;
    const { aptCode, aptName, aptLat, aptLon, isLocalFallback } = getNearestAirport(homeLat, homeLon);

    if (currentTime - this.lastApiFetch >= 3.0) {
      let rawList = null;
      let fetchError = null;
      const url = `proxy.php?type=flights&lat=${homeLat.toFixed(4)}&lon=${homeLon.toFixed(4)}&radius=${SEARCH_RADIUS_NM}`;

      try {
        const r = await this.fetchImpl(url, 4500);
        if (r.ok) {
          const data = await r.json();
          rawList = data.ac || data.aircraft || null;
          if (rawList !== null) {
            this.lastApiFetch = currentTime;
            this.lastFetchOk = true;
            this.lastError = null;
          } else {
            fetchError = "ADS-Bデータの形式が不正です";
          }
        } else {
          fetchError = `ADS-B取得エラー (HTTP ${r.status})`;
        }
      } catch (err) {
        fetchError = err?.name === "AbortError" ? "ADS-B取得タイムアウト" : "ADS-Bサーバー通信エラー";
      }

      if (rawList === null && fetchError) {
        this.lastFetchOk = false;
        this.lastError = fetchError;
      }

      if (rawList !== null) {
        // 1. 幾何計算とフィルタリング
        const parsedList = [];
        for (const raw of rawList) {
          const lat = raw.lat;
          const lon = raw.lon;
          if (lat == null || lon == null) continue;

          const alt = raw.alt_baro;
          const gs = Math.floor(raw.gs || 0);
          const altBaro = (alt === "ground" || alt == null) ? 0 : Math.floor(alt);
          const cs = String(raw.flight || "").trim().toUpperCase();

          if (!cs || gs < 40 || GROUND_VEHICLE_PREFIXES.some(p => cs.startsWith(p))) {
            continue;
          }

          const { distanceKm: distHome, bearingDeg: bearingHome } = calcGeoMetrics(homeLat, homeLon, lat, lon, altBaro);
          const { distanceKm: distApt } = calcGeoMetrics(lat, lon, aptLat, aptLon, altBaro);
          const isNearApt = distApt <= 20.0 && altBaro <= 6500;

          parsedList.push({
            raw, lat, lon, cs, gs, altBaro, distHome, bearingHome, isNearApt
          });
        }

        // 2. ルート未取得のコールサインを優先度順に最大4件だけ取得
        const nowMs = Date.now();
        const uncached = parsedList
          .filter(item => !this._getCachedRoute(item.cs, nowMs).hit)
          .sort((a, b) => (b.isNearApt - a.isNearApt) || (a.distHome - b.distHome))
          .slice(0, MAX_ROUTE_LOOKUPS_PER_TICK);

        for (let i = 0; i < uncached.length; i += 2) {
          const batch = uncached.slice(i, i + 2);
          await Promise.all(batch.map(item => this.lookupRoute(item.cs)));
        }

        // 3. 追跡テーブルへ反映
        for (const item of parsedList) {
          const { raw, lat, lon, cs, gs, altBaro, distHome, bearingHome, isNearApt } = item;
          const vr = Math.floor(raw.baro_rate ?? raw.geom_rate ?? raw.vert_rate ?? 0);
          const track = raw.track ?? raw.true_heading ?? null;
          const hexId = String(raw.hex || cs).trim();
          const compassHome = degToCompassCode(bearingHome);
          const apiRoute = this._getCachedRoute(cs).value;

          let isTargetApt = false;
          if (!isLocalFallback && apiRoute && apiRoute.split(" > ").includes(aptCode)) {
            isTargetApt = true;
          } else if (isNearApt) {
            isTargetApt = true;
          }

          const prevF = this.trackedFlights.get(cs);
          if (prevF) {
            isTargetApt = isTargetApt || Boolean(prevF.is_target);
          }

          let phase = "通過・周辺便";
          if (isTargetApt) {
            if (altBaro <= 3500 && vr > 150) phase = `${aptName} 離陸・上昇`;
            else if (altBaro <= 4500 && vr < -150) phase = `${aptName} 進入・降下`;
            else if (vr > 250) phase = "離陸・上昇中";
            else if (vr < -250) phase = "進入・降下中";
            else phase = `${aptName}空域 飛行中`;
          }

          const alInfo = AIRLINE_DATA[cs.slice(0, 3)] || AIRLINE_DATA[cs.slice(0, 2)] || {
            name: "民間機", code: cs.slice(0, 3), color: "#475569"
          };

          let routeStr = apiRoute;
          if (!routeStr) {
            const hCompass = track != null ? degToCompassCode(track) : "---";
            routeStr = isTargetApt ? `${aptCode} > ${hCompass}` : `PASS > ${hCompass}`;
          }

          this.trackedFlights.set(cs, {
            hex: hexId,
            lat: lat,
            lon: lon,
            callsign: cs,
            airline: alInfo.name,
            airline_code: alInfo.code,
            color: alInfo.color,
            route: routeStr,
            phase: phase,
            model: AIRCRAFT_MAP[raw.t || ""] || raw.t || "Aircraft",
            alt: altBaro,
            vr: vr,
            gs: gs,
            track: track,
            distance: Math.round(distHome * 10) / 10,
            distance_raw: distHome,
            compass: COMPASS_MAP[compassHome] || compassHome,
            compass_code: compassHome,
            bearing: bearingHome,
            is_target: isTargetApt,
            last_seen: currentTime
          });
        }
      }
    }

    const weatherData = await this.getWeather(homeLat, homeLon);

    const windowF = [];
    const otherF = [];

    for (const [cs, f] of this.trackedFlights.entries()) {
      const age = currentTime - f.last_seen;
      if (age > FLIGHT_HOLD_SEC) {
        this.trackedFlights.delete(cs);
        continue;
      }

      const fCopy = {
        ...f,
        is_holding: age > 5.0,
        age_sec: Math.floor(age)
      };

      const inWin = visibleBearings.length > 0 ? visibleBearings.includes(f.compass_code) : true;
      if (f.is_target && inWin) {
        windowF.push(fCopy);
      } else {
        otherF.push(fCopy);
      }
    }

    windowF.sort((a, b) => a.distance_raw - b.distance_raw);
    otherF.sort((a, b) => a.distance_raw - b.distance_raw);

    return {
      window_flights: windowF,
      other_flights: otherF.slice(0, 10),
      weather: weatherData,
      apt_code: aptCode,
      apt_name: aptName,
      api_ok: this.lastFetchOk,
      api_error: this.lastError
    };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SEARCH_RADIUS_NM,
    FLIGHT_HOLD_SEC,
    WMO_CODES,
    MAJOR_AIRPORTS,
    AIRLINE_DATA,
    AIRCRAFT_MAP,
    calcGeoMetrics,
    degToCompassCode,
    degToCompass16,
    getNearestAirport,
    describeWeatherCode,
    UniversalFlightEngine
  };
}