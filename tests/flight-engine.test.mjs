import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  WMO_CODES,
  calcGeoMetrics,
  degToCompassCode,
  degToCompass16,
  getNearestAirport,
  describeWeatherCode,
  UniversalFlightEngine
} = require("../templates/flight-engine.js");

test("describeWeatherCode covers rain/showers/snow and returns 不明 for unknown codes", () => {
  assert.equal(describeWeatherCode(0), "快晴");
  assert.equal(describeWeatherCode(53), "霧雨");
  assert.equal(describeWeatherCode(73), "雪");
  assert.equal(describeWeatherCode(80), "弱いにわか雨");
  assert.equal(describeWeatherCode(99), "激しい雹を伴う雷雨");
  assert.equal(describeWeatherCode(999), "不明");
  assert.equal(describeWeatherCode(null), "不明");
  assert.ok(Object.keys(WMO_CODES).length >= 25);
});

test("getNearestAirport finds ITM near Itami and falls back to LOCAL overseas", () => {
  const itm = getNearestAirport(34.7855, 135.4382);
  assert.equal(itm.aptCode, "ITM");
  assert.equal(itm.aptName, "伊丹");
  assert.equal(itm.isLocalFallback, false);

  const nyc = getNearestAirport(40.7128, -74.006);
  assert.equal(nyc.aptCode, "LOCAL");
  assert.equal(nyc.aptName, "観測地点");
  assert.equal(nyc.isLocalFallback, true);
});

test("calcGeoMetrics and compass helpers work accurately", () => {
  const { distanceKm, bearingDeg } = calcGeoMetrics(34.7855, 135.4382, 34.7855, 135.4382);
  assert.equal(distanceKm, 0);
  assert.equal(degToCompassCode(0), "N");
  assert.equal(degToCompassCode(90), "E");
  assert.equal(degToCompassCode(359), "N");
  assert.equal(degToCompass16(0), "北");
  assert.equal(degToCompass16(180), "南");
  assert.equal(degToCompass16(-10), "北");
  assert.ok(Number.isFinite(bearingDeg));
});

test("lookupRoute caches 404 briefly but retries after 502 errors", async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 502, json: async () => ({ error: "bad gateway" }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        response: {
          flightroute: {
            origin: { iata_code: "ITM" },
            destination: { iata_code: "HND" }
          }
        }
      })
    };
  };

  const engine = new UniversalFlightEngine(mockFetch);
  const first = await engine.lookupRoute("ANA14");
  assert.equal(first, null);
  assert.equal(engine.routeCache.has("ANA14"), false);

  const second = await engine.lookupRoute("ANA14");
  assert.equal(second, "ITM > HND");
  assert.equal(calls, 2);

  // 3rd call hits cache
  const third = await engine.lookupRoute("ANA14");
  assert.equal(third, "ITM > HND");
  assert.equal(calls, 2);
});

test("lookupRoute caches 404 and respects TTL expiration", async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
  };

  const engine = new UniversalFlightEngine(mockFetch);
  assert.equal(await engine.lookupRoute("UNKNOWN1"), null);
  assert.equal(await engine.lookupRoute("UNKNOWN1"), null);
  assert.equal(calls, 1);

  // Force expiry
  engine.routeCache.get("UNKNOWN1").expiresAt = Date.now() - 1;
  assert.equal(await engine.lookupRoute("UNKNOWN1"), null);
  assert.equal(calls, 2);
});

test("updateFlights exposes api_ok=false on upstream failure and parses flights on success", async () => {
  const failingEngine = new UniversalFlightEngine(async () => ({
    ok: false,
    status: 502,
    json: async () => ({ error: "down" })
  }));
  const failed = await failingEngine.updateFlights(34.7855, 135.4382, []);
  assert.equal(failed.api_ok, false);
  assert.match(failed.api_error, /502/);

  const okEngine = new UniversalFlightEngine(async (url) => {
    if (url.startsWith("proxy.php?type=flights")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ac: [
            {
              hex: "84a123",
              flight: "ANA14 ",
              lat: 34.79,
              lon: 135.44,
              alt_baro: 2400,
              gs: 160,
              baro_rate: 1200,
              track: 320,
              t: "B789"
            },
            {
              hex: "ground1",
              flight: "TUG01",
              lat: 34.785,
              lon: 135.438,
              alt_baro: "ground",
              gs: 50
            }
          ]
        })
      };
    }
    if (url.startsWith("proxy.php?type=route")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          response: {
            flightroute: {
              origin: { iata_code: "ITM" },
              destination: { iata_code: "HND" }
            }
          }
        })
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        current: {
          temperature_2m: 18.5,
          relative_humidity_2m: 60,
          weather_code: 80,
          wind_speed_10m: 3.4,
          wind_direction_10m: 90
        }
      })
    };
  });

  const res = await okEngine.updateFlights(34.7855, 135.4382, []);
  assert.equal(res.api_ok, true);
  assert.equal(res.apt_code, "ITM");
  assert.equal(res.window_flights.length, 1);
  assert.equal(res.window_flights[0].callsign, "ANA14");
  assert.equal(res.window_flights[0].route, "ITM > HND");
  assert.equal(res.window_flights[0].model, "B787-9");
  assert.equal(res.window_flights[0].lat, 34.79);
  assert.equal(res.weather.condition, "弱いにわか雨");
  assert.equal(res.weather.wind_dir, "東");
});
