import unittest
import httpx
from fastapi.testclient import TestClient

from engine import (
    UniversalFlightEngine,
    calc_geo_metrics,
    deg_to_compass_code,
    describe_weather_code,
    get_nearest_airport,
)
import main


def _make_mock_transport(handlers):
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        for prefix, fn in handlers:
            if url.startswith(prefix):
                return fn(request)
        return httpx.Response(404, json={"error": "unhandled"})
    return httpx.MockTransport(handler)


class TestEngineAndFastAPI(unittest.TestCase):
    def test_weather_codes_and_fallback(self):
        self.assertEqual(describe_weather_code(0), "快晴")
        self.assertEqual(describe_weather_code(53), "霧雨")
        self.assertEqual(describe_weather_code(80), "弱いにわか雨")
        self.assertEqual(describe_weather_code(999), "不明")
        self.assertEqual(describe_weather_code(None), "不明")

    def test_nearest_airport_and_local_fallback(self):
        code, name, _, _, is_local = get_nearest_airport(34.7855, 135.4382)
        self.assertEqual(code, "ITM")
        self.assertEqual(name, "伊丹")
        self.assertFalse(is_local)

        code2, name2, _, _, is_local2 = get_nearest_airport(40.7128, -74.0060)
        self.assertEqual(code2, "LOCAL")
        self.assertEqual(name2, "観測地点")
        self.assertTrue(is_local2)

    def test_geo_metrics_and_compass(self):
        dist, _, alt_m = calc_geo_metrics(34.7855, 135.4382, 34.7855, 135.4382, 1000)
        self.assertEqual(dist, 0.0)
        self.assertAlmostEqual(alt_m, 304.8, places=2)
        self.assertEqual(deg_to_compass_code(0), "N")
        self.assertEqual(deg_to_compass_code(270), "W")

    def test_multi_location_state_isolation_and_route_retry(self):
        route_calls = {"n": 0}

        def adsb_handler(_req):
            return httpx.Response(
                200,
                json={
                    "ac": [
                        {
                            "hex": "84a111",
                            "flight": "JAL101",
                            "lat": 34.79,
                            "lon": 135.44,
                            "alt_baro": 2000,
                            "gs": 150,
                            "baro_rate": 800,
                            "track": 320,
                            "t": "A359",
                        }
                    ]
                },
            )

        def route_handler(_req):
            route_calls["n"] += 1
            if route_calls["n"] == 1:
                return httpx.Response(503, json={"error": "temp error"})
            return httpx.Response(
                200,
                json={
                    "response": {
                        "flightroute": {
                            "origin": {"iata_code": "ITM"},
                            "destination": {"iata_code": "HND"},
                        }
                    }
                },
            )

        def weather_handler(_req):
            return httpx.Response(
                200,
                json={
                    "current": {
                        "temperature_2m": 15.0,
                        "relative_humidity_2m": 55,
                        "weather_code": 61,
                        "wind_speed_10m": 4.2,
                        "wind_direction_10m": 180,
                    }
                },
            )

        transport = _make_mock_transport([
            ("https://opendata.adsb.fi/", adsb_handler),
            ("https://api.adsbdb.com/", route_handler),
            ("https://api.open-meteo.com/", weather_handler),
        ])
        eng = UniversalFlightEngine(client_factory=lambda: httpx.AsyncClient(transport=transport))

        import asyncio

        # First call gets 503 for route -> should not cache None
        win1, _, weather1, apt1, _ = asyncio.run(eng.update_flights(34.7855, 135.4382, []))
        self.assertEqual(apt1, "ITM")
        self.assertEqual(len(win1), 1)
        self.assertEqual(weather1["condition"], "小雨")
        self.assertNotIn("JAL101", eng.route_cache)

        # Different location gets isolated state
        _, _, _, apt2, _ = asyncio.run(eng.update_flights(35.5494, 139.7798, []))
        self.assertEqual(apt2, "HND")
        self.assertEqual(len(eng._locations), 2)

        # Force next fetch at ITM -> route succeeds on retry
        eng._locations[(34.79, 135.44)].last_api_fetch = 0
        win2, _, _, _, _ = asyncio.run(eng.update_flights(34.7855, 135.4382, []))
        self.assertEqual(win2[0]["route"], "ITM > HND")
        self.assertEqual(win2[0]["model"], "A350-900")

    def test_fastapi_routes_and_proxy_validation(self):
        transport = _make_mock_transport([
            ("https://opendata.adsb.fi/", lambda _r: httpx.Response(200, json={"ac": []})),
            ("https://api.adsbdb.com/", lambda _r: httpx.Response(404, json={"error": "not found"})),
        ])
        orig_engine = main.engine
        main.engine = UniversalFlightEngine(client_factory=lambda: httpx.AsyncClient(transport=transport))
        try:
            client = TestClient(main.app)

            self.assertEqual(client.get("/").status_code, 200)
            self.assertEqual(client.get("/index.html").status_code, 200)
            self.assertEqual(client.get("/board").status_code, 200)
            self.assertEqual(client.get("/board.html").status_code, 200)

            js_res = client.get("/flight-engine.js")
            self.assertEqual(js_res.status_code, 200)
            self.assertIn("UniversalFlightEngine", js_res.text)

            # proxy.php validation
            self.assertEqual(client.get("/proxy.php?type=flights").status_code, 400)
            self.assertEqual(client.get("/proxy.php?type=flights&lat=999&lon=135").status_code, 400)
            self.assertEqual(client.get("/proxy.php?type=flights&lat=34.78&lon=135.43&radius=999").status_code, 400)
            self.assertEqual(client.get("/proxy.php?type=flights&lat=34.78&lon=135.43&radius=0").status_code, 400)
            self.assertEqual(client.get("/proxy.php?type=flights&lat=34.78&lon=135.43&radius=15").status_code, 200)

            self.assertEqual(client.get("/proxy.php?type=route&cs=A").status_code, 400)
            self.assertEqual(client.get("/proxy.php?type=route&cs=UNKNOWN99").status_code, 404)
            self.assertEqual(client.get("/proxy.php?type=other").status_code, 400)

            # /api/flights coordinate bounds validation
            self.assertEqual(client.get("/api/flights?lat=999&lon=135").status_code, 422)
        finally:
            main.engine = orig_engine


if __name__ == "__main__":
    unittest.main()
