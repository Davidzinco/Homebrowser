"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const WEATHER_SRC = fs.readFileSync(path.join(__dirname, "..", "weather.js"), "utf8");
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const FORECAST_PREFIX = "homebrowser.weather.forecast.v1:";
const CACHE_FRESH_MS = 15 * 60 * 1000;
const CACHE_MAX_STALE_MS = 24 * 60 * 60 * 1000;
// 2023-11-14T22:13:20Z
const INITIAL_TIME = 1_700_000_000_000;

function createStorage({ failSet = false } = {}) {
  const store = new Map();
  return {
    get length() { return store.size; },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    getItem(k) { return store.has(String(k)) ? store.get(String(k)) : null; },
    setItem(k, v) {
      if (failSet) throw new Error("QuotaExceededError");
      store.set(String(k), String(v));
    },
    removeItem(k) { store.delete(String(k)); },
    clear() { store.clear(); }
  };
}

function toPlain(v) {
  return JSON.parse(JSON.stringify(v));
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, async json() { return body; } };
}

function dateAdd(start, n) {
  return new Date(Date.parse(start + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}

function dailyPayload({
  start = "2023-11-14",
  offset = 0,
  max = [20.4, 21.5, 22.5, -0.4, 19],
  min = [10.2, 11.5, 12.5, -3.6, 9],
  codes = [0, 3, 61, 99, 1234],
  count = 5
} = {}) {
  const time = [];
  for (let i = 0; i < count; i++) time.push(dateAdd(start, i));
  return {
    utc_offset_seconds: offset,
    daily: {
      time,
      temperature_2m_max: max.slice(0, count),
      temperature_2m_min: min.slice(0, count),
      weather_code: codes.slice(0, count)
    }
  };
}

function createEnv({ fetch: fetchImpl, storage, noStorage = false } = {}) {
  let now = INITIAL_TIME;
  const calls = [];
  const sandbox = {
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout
  };
  if (fetchImpl) {
    sandbox.fetch = async (url, options) => {
      calls.push({ url, options, parsedUrl: new URL(url) });
      return fetchImpl(url, options, calls.length);
    };
  }
  const activeStorage = noStorage ? null : storage || createStorage();
  if (activeStorage) sandbox.localStorage = activeStorage;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext("Date", ctx).now = () => now;
  vm.runInContext(WEATHER_SRC, ctx, { filename: "weather.js" });
  return {
    Weather: ctx.window.Weather,
    storage: activeStorage,
    calls,
    setTime(t) { now = t; },
    advance(ms) { now += ms; }
  };
}

const PLACE = { latitude: 51.5, longitude: -0.12 };

describe("Weather.forecast", () => {
  it("does not fetch on load and exposes forecast", () => {
    const env = createEnv({ fetch: async () => { throw new Error("no"); } });
    assert.equal(typeof env.Weather.forecast, "function");
    assert.equal(typeof env.Weather.current, "function");
    assert.equal(env.calls.length, 0);
  });

  it("requests 5 daily days in celsius with auto timezone", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 1);
    const u = env.calls[0].parsedUrl;
    assert.equal(u.origin + u.pathname, FORECAST_URL);
    assert.equal(u.searchParams.get("latitude"), "51.5");
    assert.equal(u.searchParams.get("longitude"), "-0.12");
    assert.equal(u.searchParams.get("daily"), "weather_code,temperature_2m_max,temperature_2m_min");
    assert.equal(u.searchParams.get("timezone"), "auto");
    assert.equal(u.searchParams.get("forecast_days"), "5");
    assert.equal(u.searchParams.get("temperature_unit"), "celsius");
    assert.ok(env.calls[0].options && env.calls[0].options.signal);
  });

  it("resolves exactly {days, stale} with rounded values and labels", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    const result = await env.Weather.forecast(PLACE);
    assert.deepEqual(Object.keys(result).sort(), ["days", "stale"]);
    assert.equal(result.stale, false);
    assert.equal(result.days.length, 5);
    assert.deepEqual(Object.keys(result.days[0]).sort(), ["code", "date", "label", "max", "min"]);
    assert.deepEqual(toPlain(result.days), [
      { date: "2023-11-14", min: 10, max: 20, code: 0, label: "Clear" },
      { date: "2023-11-15", min: 12, max: 22, code: 3, label: "Overcast" },
      { date: "2023-11-16", min: 13, max: 23, code: 61, label: "Light rain" },
      { date: "2023-11-17", min: -4, max: 0, code: 99, label: "Severe thunderstorm" },
      { date: "2023-11-18", min: 9, max: 19, code: 1234, label: "Unknown" }
    ]);
    assert.ok(Object.is(result.days[3].max, 0));
  });

  it("truncates extra days to 5", async () => {
    const env = createEnv({
      fetch: async () => jsonResponse(dailyPayload({
        count: 7, max: [1, 2, 3, 4, 5, 6, 7], min: [0, 1, 2, 3, 4, 5, 6], codes: [0, 0, 0, 0, 0, 0, 0]
      }))
    });
    const result = await env.Weather.forecast(PLACE);
    assert.equal(result.days.length, 5);
  });

  it("serves fresh cache without fetching, and force bypasses it", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    await env.Weather.forecast(PLACE);
    env.advance(CACHE_FRESH_MS - 1);
    const cached = await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 1);
    assert.equal(cached.stale, false);
    await env.Weather.forecast(PLACE, true);
    assert.equal(env.calls.length, 2);
  });

  it("refetches after fresh window expires", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    await env.Weather.forecast(PLACE);
    env.advance(CACHE_FRESH_MS + 1);
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 2);
  });

  it("refetches fresh cache once the location's date rolls over", async () => {
    // Location at UTC+7: local date is 2023-11-15 already at INITIAL_TIME (22:13Z).
    const env = createEnv({
      fetch: async () => jsonResponse(dailyPayload({ start: "2023-11-15", offset: 25200 }))
    });
    await env.Weather.forecast(PLACE);
    // Still same local day 10 minutes later: cached.
    env.advance(10 * 60 * 1000);
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 1);
    // Move to local 2023-11-16 00:05 (17:05Z + ... ) -> within 15 min of write is impossible,
    // so write a fresh entry just before midnight, then cross it.
    env.setTime(Date.parse("2023-11-15T16:55:00Z")); // local 23:55 on 11-15
    await env.Weather.forecast(PLACE, true);
    const before = env.calls.length;
    env.advance(10 * 60 * 1000); // local 00:05 on 11-16, still age < 15 min
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, before + 1);
  });

  it("caches separately per coordinates", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    await env.Weather.forecast({ latitude: 10, longitude: 20 });
    await env.Weather.forecast({ latitude: 10, longitude: 21 });
    await env.Weather.forecast({ lat: "10", lon: "20" });
    assert.equal(env.calls.length, 2);
    const keys = Array.from({ length: env.storage.length }, (_, i) => env.storage.key(i));
    assert.deepEqual(keys.sort(), [FORECAST_PREFIX + "10.0000,20.0000", FORECAST_PREFIX + "10.0000,21.0000"]);
  });

  it("does not collide with the current-weather cache", async () => {
    const env = createEnv({
      fetch: async (url) =>
        jsonResponse(
          new URL(url).searchParams.get("daily")
            ? dailyPayload()
            : { current: { temperature_2m: 5, weather_code: 0, is_day: 1 } }
        )
    });
    await env.Weather.current(PLACE);
    const result = await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 2);
    assert.equal(result.days.length, 5);
    const again = await env.Weather.current(PLACE);
    assert.equal(again.temperature, 5);
    assert.equal(env.calls.length, 2);
  });

  it("coalesces concurrent requests for the same coordinates", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const env = createEnv({
      fetch: async () => { await gate; return jsonResponse(dailyPayload()); }
    });
    const p1 = env.Weather.forecast(PLACE);
    const p2 = env.Weather.forecast(PLACE, true);
    const p3 = env.Weather.forecast({ latitude: 1, longitude: 1 });
    await Promise.resolve();
    release();
    const [r1, r2] = await Promise.all([p1, p2, p3]);
    assert.equal(env.calls.length, 2);
    assert.deepEqual(toPlain(r1), toPlain(r2));
    r1.days[0].min = 999;
    assert.notEqual(r2.days[0].min, 999);
    // In-flight entry cleared after completion.
    await env.Weather.forecast(PLACE, true);
    assert.equal(env.calls.length, 3);
  });

  it("clears in-flight entry after failure so retry fetches again", async () => {
    let n = 0;
    const env = createEnv({
      fetch: async () => {
        n++;
        if (n === 1) throw new Error("boom");
        return jsonResponse(dailyPayload());
      }
    });
    await assert.rejects(() => env.Weather.forecast(PLACE), /boom/);
    const r = await env.Weather.forecast(PLACE);
    assert.equal(r.stale, false);
    assert.equal(env.calls.length, 2);
  });

  it("falls back to stale cache on network failure, dropping past days", async () => {
    let fail = false;
    const env = createEnv({
      fetch: async () => {
        if (fail) throw new Error("offline");
        return jsonResponse(dailyPayload());
      }
    });
    await env.Weather.forecast(PLACE);
    fail = true;
    env.advance(CACHE_FRESH_MS + 1);
    const stale = await env.Weather.forecast(PLACE);
    assert.equal(stale.stale, true);
    assert.equal(stale.days.length, 5);

    // 23h later (still within 24h max stale): local date is 2023-11-15, so day one is dropped.
    env.setTime(INITIAL_TIME + 23 * 3600 * 1000);
    const later = await env.Weather.forecast(PLACE);
    assert.equal(later.stale, true);
    assert.deepEqual(toPlain(later.days.map((d) => d.date)), ["2023-11-15", "2023-11-16", "2023-11-17", "2023-11-18"]);
  });

  it("serves stale on force failure, on bad payload and HTTP errors", async () => {
    let mode = "ok";
    const env = createEnv({
      fetch: async () => {
        if (mode === "ok") return jsonResponse(dailyPayload());
        if (mode === "http") return jsonResponse({ reason: "nope" }, { ok: false, status: 500 });
        return jsonResponse({ daily: {} });
      }
    });
    await env.Weather.forecast(PLACE);
    mode = "http";
    assert.equal((await env.Weather.forecast(PLACE, true)).stale, true);
    mode = "bad";
    assert.equal((await env.Weather.forecast(PLACE, true)).stale, true);
  });

  it("rejects when cache is older than max stale age or absent", async () => {
    let fail = false;
    const env = createEnv({
      fetch: async () => {
        if (fail) throw new Error("offline");
        return jsonResponse(dailyPayload());
      }
    });
    fail = true;
    await assert.rejects(() => env.Weather.forecast({ latitude: 3, longitude: 3 }), /offline/);
    fail = false;
    await env.Weather.forecast(PLACE);
    fail = true;
    env.advance(CACHE_MAX_STALE_MS + 1);
    await assert.rejects(() => env.Weather.forecast(PLACE), /offline/);
  });

  it("rejects invalid place without fetching", async () => {
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()) });
    for (const bad of [null, undefined, "x", {}, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: "" }, { latitude: NaN, longitude: 0 }]) {
      await assert.rejects(() => env.Weather.forecast(bad), /Invalid place/);
    }
    assert.equal(env.calls.length, 0);
  });

  it("rejects malformed payloads", async () => {
    const good = dailyPayload();
    const variants = {
      noDaily: { utc_offset_seconds: 0 },
      noOffset: { daily: good.daily },
      tooFew: dailyPayload({ count: 4 }),
      badDate: (() => { const p = dailyPayload(); p.daily.time[2] = "2023-13-40"; return p; })(),
      unordered: (() => { const p = dailyPayload(); p.daily.time[1] = "2023-11-10"; return p; })(),
      nullTemp: (() => { const p = dailyPayload(); p.daily.temperature_2m_max[0] = null; return p; })(),
      strCode: (() => { const p = dailyPayload(); p.daily.weather_code[4] = "3"; return p; })(),
      nanMin: (() => { const p = dailyPayload(); p.daily.temperature_2m_min[1] = NaN; return p; })()
    };
    for (const [name, body] of Object.entries(variants)) {
      const env = createEnv({ fetch: async () => jsonResponse(body) });
      await assert.rejects(() => env.Weather.forecast(PLACE), /Invalid weather response/, name);
      assert.equal(env.storage.length, 0, name);
    }
  });

  it("surfaces API error flag and HTTP failures when no cache", async () => {
    let env = createEnv({ fetch: async () => jsonResponse({ error: true, reason: "bad coords" }) });
    await assert.rejects(() => env.Weather.forecast(PLACE), /bad coords/);
    env = createEnv({ fetch: async () => jsonResponse({ reason: "busy" }, { ok: false, status: 503 }) });
    await assert.rejects(() => env.Weather.forecast(PLACE), /HTTP 503/);
  });

  it("works with memory-only cache when storage is unavailable or full", async () => {
    let env = createEnv({ fetch: async () => jsonResponse(dailyPayload()), noStorage: true });
    await env.Weather.forecast(PLACE);
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 1);

    env = createEnv({
      fetch: async () => jsonResponse(dailyPayload()),
      storage: createStorage({ failSet: true })
    });
    await env.Weather.forecast(PLACE);
    await env.Weather.forecast(PLACE);
    assert.equal(env.calls.length, 1);
  });

  it("discards corrupt cache entries and refetches", async () => {
    const storage = createStorage();
    storage.setItem(FORECAST_PREFIX + "51.5000,-0.1200", "{not json");
    const env = createEnv({ fetch: async () => jsonResponse(dailyPayload()), storage });
    const result = await env.Weather.forecast(PLACE);
    assert.equal(result.stale, false);
    assert.equal(env.calls.length, 1);
    const entry = JSON.parse(storage.getItem(FORECAST_PREFIX + "51.5000,-0.1200"));
    assert.equal(entry.days.length, 5);
  });
});
