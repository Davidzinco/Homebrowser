"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const WEATHER_SRC = fs.readFileSync(path.join(__dirname, "..", "weather.js"), "utf8");
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const CACHE_KEY_PREFIX = "homebrowser.weather.v1:";
const CACHE_FRESH_MS = 15 * 60 * 1000;
const CACHE_MAX_STALE_MS = 24 * 60 * 60 * 1000;
const INITIAL_TIME = 1_700_000_000_000;

function createMemoryStorage({ onSetItem, onGetItem } = {}) {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      const k = String(key);
      if (onGetItem) onGetItem(k);
      return store.has(k) ? store.get(k) : null;
    },
    setItem(key, value) {
      const k = String(key);
      const v = String(value);
      if (onSetItem) onSetItem(k, v);
      store.set(k, v);
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    }
  };
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    }
  };
}

function forecastPayload(temp = 18.4, code = 2, isDay = 1) {
  return {
    current: {
      temperature_2m: temp,
      weather_code: code,
      is_day: isDay
    }
  };
}

function toPlain(value) {
  if (Array.isArray(value)) return Array.from(value, toPlain);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = toPlain(v);
    return out;
  }
  return value;
}

function createWeatherEnv({
  fetch: fetchImpl,
  storage,
  storageThrowsOnAccess = false,
  initialTime = INITIAL_TIME
} = {}) {
  let now = initialTime;
  let nextTimerId = 1;
  const timers = new Map();
  const calls = [];
  let VmError;

  const sandbox = {
    URLSearchParams,
    AbortController,
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      const ms = Math.max(0, Number(delay) || 0);
      timers.set(id, { id, fn, delay: ms, fireAt: now + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    }
  };

  if (fetchImpl !== null) {
    sandbox.fetch = async (url, options) => {
      calls.push({ url, options, parsedUrl: new URL(url) });
      if (fetchImpl === undefined) {
        throw new VmError("Unexpected network call: " + url);
      }
      return fetchImpl(url, options, calls.length);
    };
  }

  let activeStorage = null;
  if (storageThrowsOnAccess) {
    Object.defineProperty(sandbox, "localStorage", {
      configurable: true,
      enumerable: true,
      get() {
        throw new VmError("SecurityError");
      }
    });
  } else if (storage !== null) {
    activeStorage = storage || createMemoryStorage();
    sandbox.localStorage = activeStorage;
  }

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext("Date", ctx).now = () => now;
  VmError = vm.runInContext("Error", ctx);
  vm.runInContext(WEATHER_SRC, ctx, { filename: "weather.js" });

  function advanceTime(ms) {
    const target = now + ms;
    while (true) {
      let earliest = null;
      for (const timer of timers.values()) {
        if (timer.fireAt <= target) {
          if (!earliest || timer.fireAt < earliest.fireAt || (timer.fireAt === earliest.fireAt && timer.id < earliest.id)) {
            earliest = timer;
          }
        }
      }
      if (!earliest) break;
      timers.delete(earliest.id);
      now = earliest.fireAt;
      earliest.fn();
    }
    now = target;
  }

  function pendingTimers() {
    return Array.from(timers.values()).map(({ id, delay, fireAt }) => ({ id, delay, fireAt }));
  }

  return {
    Weather: ctx.window.Weather,
    storage: activeStorage,
    calls,
    advanceTime,
    setTime(t) {
      now = t;
    },
    pendingTimers,
    Error: VmError,
    jsonResponse
  };
}

describe("window.Weather API surface", () => {
  it("exports search and current functions", () => {
    const env = createWeatherEnv();
    assert.equal(typeof env.Weather, "object");
    assert.equal(typeof env.Weather.search, "function");
    assert.equal(typeof env.Weather.current, "function");
  });
});

describe("Weather.search", () => {
  it("returns [] without fetching for non-strings and blank queries", async () => {
    const env = createWeatherEnv();
    for (const input of [null, undefined, 123, {}, "", "   "]) {
      assert.deepEqual(toPlain(await env.Weather.search(input)), []);
    }
    assert.equal(env.calls.length, 0);
  });

  it("trims query and calls Open-Meteo geocoding endpoint with expected params and signal", async () => {
    const env = createWeatherEnv({
      fetch: async () => jsonResponse({ results: [] })
    });
    const out = await env.Weather.search("  Paris  ");
    assert.deepEqual(toPlain(out), []);
    assert.equal(env.calls.length, 1);
    const { parsedUrl, options } = env.calls[0];
    assert.equal(parsedUrl.origin + parsedUrl.pathname, GEOCODING_URL);
    assert.equal(parsedUrl.searchParams.get("name"), "Paris");
    assert.equal(parsedUrl.searchParams.get("count"), "6");
    assert.equal(parsedUrl.searchParams.get("language"), "en");
    assert.equal(parsedUrl.searchParams.get("format"), "json");
    assert.ok(options && options.signal instanceof AbortSignal);
  });

  it("maps valid results, falls back country_code, skips invalid items, and caps at 6", async () => {
    const env = createWeatherEnv({
      fetch: async () =>
        jsonResponse({
          results: [
            null,
            { name: "   ", country: "FR", latitude: 1, longitude: 2 },
            { name: "BadLat", latitude: 91, longitude: 2 },
            { name: "BadLon", latitude: 1, longitude: -181 },
            { name: "BadNaN", latitude: NaN, longitude: 2 },
            { name: "BadBool", latitude: true, longitude: 2 },
            { name: "BadEmpty", latitude: "", longitude: 2 },
            { name: " Paris ", country: " France ", latitude: 48.8566, longitude: 2.3522 },
            { name: "Lyon", country: "  ", country_code: " FR ", latitude: "45.764", longitude: "4.8357" },
            { name: "NoCountry", latitude: 10, longitude: 20 },
            { name: "City4", country: "DE", latitude: 52.52, longitude: 13.405 },
            { name: "City5", country: "IT", latitude: 41.9, longitude: 12.5 },
            { name: "City6", country: "ES", latitude: 40.4, longitude: -3.7 },
            { name: "City7", country: "NL", latitude: 52.37, longitude: 4.89 }
          ]
        })
    });

    const out = await env.Weather.search("test");
    assert.equal(out.length, 6);
    assert.deepEqual(toPlain(out[0]), { name: "Paris", country: "France", latitude: 48.8566, longitude: 2.3522 });
    assert.deepEqual(toPlain(out[1]), { name: "Lyon", country: "FR", latitude: 45.764, longitude: 4.8357 });
    assert.deepEqual(toPlain(out[2]), { name: "NoCountry", country: "", latitude: 10, longitude: 20 });
    assert.equal(out[5].name, "City6");
  });

  it("returns [] when results is absent or not an array", async () => {
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) =>
        n === 1 ? jsonResponse({}) : jsonResponse({ results: "not-an-array" })
    });
    assert.deepEqual(toPlain(await env.Weather.search("a")), []);
    assert.deepEqual(toPlain(await env.Weather.search("b")), []);
  });

  it("skips geocoding results with whitespace-only string or empty-array coordinates", async () => {
    const env = createWeatherEnv({
      fetch: async () =>
        jsonResponse({
          results: [
            { name: "WhitespaceCoord", country: "XX", latitude: "   ", longitude: "2" },
            { name: "ArrayCoord", country: "XX", latitude: [], longitude: [] },
            { name: "Valid", country: "FR", latitude: 48.8566, longitude: 2.3522 }
          ]
        })
    });
    const out = await env.Weather.search("valid");
    assert.deepEqual(toPlain(out), [{ name: "Valid", country: "FR", latitude: 48.8566, longitude: 2.3522 }]);
  });

  it("handles HTTP errors, API error payloads, invalid JSON, missing fetch, and non-Error rejections", async () => {
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => {
        if (n === 1) return jsonResponse({ reason: "Bad param" }, { ok: false, status: 400 });
        if (n === 2) {
          return {
            ok: false,
            status: 500,
            async json() {
              throw new Error("not json");
            }
          };
        }
        if (n === 3) return jsonResponse({ error: true, reason: "Rate limited" });
        if (n === 4) {
          return {
            ok: true,
            status: 200,
            async json() {
              throw new SyntaxError("unexpected token");
            }
          };
        }
        if (n === 5) throw { message: "Custom error" };
        throw "raw failure";
      }
    });

    await assert.rejects(() => env.Weather.search("q"), /HTTP 400.*Bad param/);
    await assert.rejects(() => env.Weather.search("q"), /HTTP 500/);
    await assert.rejects(() => env.Weather.search("q"), { message: "Weather API error: Rate limited" });
    await assert.rejects(() => env.Weather.search("q"), { message: "Invalid JSON from weather API" });
    await assert.rejects(() => env.Weather.search("q"), { message: "Custom error" });
    await assert.rejects(() => env.Weather.search("q"), { message: "Weather request failed" });

    const noFetchEnv = createWeatherEnv({ fetch: null });
    await assert.rejects(() => noFetchEnv.Weather.search("q"), { message: "Fetch API is unavailable" });
  });

  it("times out after 5000ms, aborts signal, and clears timers", async () => {
    const env = createWeatherEnv({
      fetch: () => new Promise(() => {})
    });
    const promise = env.Weather.search("Paris");
    const { signal } = env.calls[0].options;
    assert.equal(signal.aborted, false);
    assert.equal(env.pendingTimers().length, 1);

    env.advanceTime(4999);
    assert.equal(signal.aborted, false);
    env.advanceTime(1);

    await assert.rejects(promise, { message: "Weather request timed out" });
    assert.equal(signal.aborted, true);
    assert.equal(env.pendingTimers().length, 0);
  });
});

describe("Weather.current — Open-Meteo parsing and validation", () => {
  it("calls forecast endpoint with expected params and accepts lat/lon, string, and boundary coords", async () => {
    const env = createWeatherEnv({
      fetch: async () => jsonResponse(forecastPayload(12, 0, 1))
    });
    await env.Weather.current({ latitude: -90, longitude: -180 });
    await env.Weather.current({ lat: "90", lon: "180" });

    assert.equal(env.calls.length, 2);
    const first = env.calls[0].parsedUrl;
    assert.equal(first.origin + first.pathname, FORECAST_URL);
    assert.equal(first.searchParams.get("latitude"), "-90");
    assert.equal(first.searchParams.get("longitude"), "-180");
    assert.equal(first.searchParams.get("current"), "temperature_2m,weather_code,is_day");
    assert.equal(first.searchParams.get("temperature_unit"), "celsius");

    const second = env.calls[1].parsedUrl;
    assert.equal(second.searchParams.get("latitude"), "90");
    assert.equal(second.searchParams.get("longitude"), "180");
  });

  it("rejects invalid places without fetching", async () => {
    const env = createWeatherEnv();
    const invalidPlaces = [
      null,
      undefined,
      "Paris",
      {},
      { latitude: 90.1, longitude: 0 },
      { latitude: 0, longitude: -180.1 },
      { latitude: NaN, longitude: 0 },
      { latitude: Infinity, longitude: 0 },
      { latitude: true, longitude: 0 },
      { latitude: "", longitude: 0 }
    ];
    for (const place of invalidPlaces) {
      await assert.rejects(() => env.Weather.current(place), /Invalid place/);
    }
    assert.equal(env.calls.length, 0);
  });

  it("rejects whitespace-only string and empty-array coordinates", async () => {
    const env = createWeatherEnv({
      fetch: async () => jsonResponse(forecastPayload(15, 0, 1))
    });
    await assert.rejects(
      () => env.Weather.current({ latitude: "   ", longitude: "   " }),
      /Invalid place coordinates/
    );
    await assert.rejects(
      () => env.Weather.current({ latitude: [], longitude: [] }),
      /Invalid place coordinates/
    );
    assert.equal(env.calls.length, 0);
  });

  it("parses temperature rounding, -0 normalization, weather code truncation/labels, and is_day", async () => {
    const cases = [
      { raw: [-0.4, 0.9, 1], expected: { temperature: 0, code: 0, isDay: true, label: "Clear", stale: false } },
      { raw: [21.6, 63.2, 0], expected: { temperature: 22, code: 63, isDay: false, label: "Rain", stale: false } },
      { raw: [5.4, 96, true], expected: { temperature: 5, code: 96, isDay: true, label: "Thunderstorm with hail", stale: false } },
      { raw: [-3.6, 999, false], expected: { temperature: -4, code: 999, isDay: false, label: "Unknown", stale: false } }
    ];
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => jsonResponse(forecastPayload(...cases[n - 1].raw))
    });
    for (let i = 0; i < cases.length; i++) {
      const actual = await env.Weather.current({ latitude: i + 1, longitude: 0 });
      assert.deepEqual(toPlain(actual), cases[i].expected);
      assert.equal(Object.is(actual.temperature, cases[i].expected.temperature), true);
    }
  });

  it("rejects malformed forecast payloads", async () => {
    const payloads = [
      {},
      { current: { temperature_2m: "20", weather_code: 0, is_day: 1 } },
      { current: { temperature_2m: NaN, weather_code: 0, is_day: 1 } },
      { current: { temperature_2m: 20, is_day: 1 } },
      { current: { temperature_2m: 20, weather_code: 0, is_day: 2 } },
      { current: { temperature_2m: 20, weather_code: 0, is_day: "1" } }
    ];
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => jsonResponse(payloads[n - 1])
    });
    for (let i = 0; i < payloads.length; i++) {
      await assert.rejects(() => env.Weather.current({ latitude: i, longitude: i }), /Invalid weather response/);
    }
  });

  it("times out after 6000ms, aborts signal, and clears timers", async () => {
    const env = createWeatherEnv({
      fetch: () => new Promise(() => {})
    });
    const promise = env.Weather.current({ latitude: 48.8566, longitude: 2.3522 });
    const { signal } = env.calls[0].options;

    env.advanceTime(5999);
    assert.equal(signal.aborted, false);
    env.advanceTime(1);

    await assert.rejects(promise, { message: "Weather request timed out" });
    assert.equal(signal.aborted, true);
    assert.equal(env.pendingTimers().length, 0);
  });
});

describe("Weather.current — cache and stale behavior", () => {
  it("serves fresh cache up to exact 15m, normalizes 4-decimal keys, and isolates distinct coords", async () => {
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => jsonResponse(forecastPayload(10 + n, 0, 1))
    });

    const first = await env.Weather.current({ latitude: 48.85661, longitude: 2.35221 });
    assert.equal(first.temperature, 11);
    assert.equal(first.stale, false);

    env.advanceTime(CACHE_FRESH_MS);
    const second = await env.Weather.current({ latitude: 48.85664, longitude: 2.35224 });
    assert.deepEqual(second, first);
    assert.equal(env.calls.length, 1);

    // -0.00001 rounds to 0.0000 and shares cache key with (0, 0).
    const zeroA = await env.Weather.current({ latitude: -0.00001, longitude: -0.00001 });
    const zeroB = await env.Weather.current({ latitude: 0, longitude: 0 });
    assert.equal(zeroA.temperature, 12);
    assert.deepEqual(zeroB, zeroA);
    assert.equal(env.calls.length, 2);
  });

  it("refetches when cache exceeds 15m and updates stored entry", async () => {
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => jsonResponse(forecastPayload(n === 1 ? 10 : 22, n === 1 ? 3 : 0, 1))
    });
    const place = { latitude: 48.8566, longitude: 2.3522 };
    assert.equal((await env.Weather.current(place)).temperature, 10);

    env.advanceTime(CACHE_FRESH_MS + 1);
    const refreshed = await env.Weather.current(place);
    assert.deepEqual(toPlain(refreshed), { temperature: 22, code: 0, isDay: true, label: "Clear", stale: false });
    assert.equal(env.calls.length, 2);

    const key = CACHE_KEY_PREFIX + "48.8566,2.3522";
    assert.equal(JSON.parse(env.storage.getItem(key)).temperature, 22);
  });

  it("force=true bypasses fresh cache and falls back to stale cache on failure", async () => {
    let fail = false;
    const env = createWeatherEnv({
      fetch: async (_url, _opts, n) => {
        if (fail) throw new env.Error("offline");
        return jsonResponse(forecastPayload(10 + n, 1, 1));
      }
    });
    const place = { latitude: 40, longitude: -70 };
    assert.equal((await env.Weather.current(place)).temperature, 11);

    const forced = await env.Weather.current(place, true);
    assert.equal(forced.temperature, 12);
    assert.equal(forced.stale, false);
    assert.equal(env.calls.length, 2);

    fail = true;
    const fallback = await env.Weather.current(place, true);
    assert.equal(fallback.temperature, 12);
    assert.equal(fallback.stale, true);
    assert.equal(env.calls.length, 3);
  });

  it("returns stale cache up to exact 24h on errors/timeout/malformed payload, then evicts and rejects", async () => {
    let mode = "ok";
    const env = createWeatherEnv({
      fetch: async () => {
        if (mode === "ok") return jsonResponse(forecastPayload(17, 2, 1));
        if (mode === "network") throw new env.Error("Network down");
        if (mode === "http") return jsonResponse({}, { ok: false, status: 500 });
        if (mode === "timeout") return new Promise(() => {});
        if (mode === "apiError") return jsonResponse({ error: true, reason: "boom" });
        return jsonResponse({ current: {} });
      }
    });
    const place = { latitude: 51.5074, longitude: -0.1278 };
    const key = CACHE_KEY_PREFIX + "51.5074,-0.1278";

    await env.Weather.current(place);
    env.advanceTime(CACHE_FRESH_MS + 1);

    for (const errMode of ["network", "http", "apiError", "malformed"]) {
      mode = errMode;
      const res = await env.Weather.current(place);
      assert.deepEqual(toPlain(res), { temperature: 17, code: 2, isDay: true, label: "Partly cloudy", stale: true });
    }

    // Timeout fallback.
    mode = "timeout";
    const timeoutPromise = env.Weather.current(place);
    env.advanceTime(6000);
    assert.equal((await timeoutPromise).stale, true);

    // Exactly 24h since original write still returns stale.
    mode = "network";
    env.setTime(INITIAL_TIME + CACHE_MAX_STALE_MS);
    assert.equal((await env.Weather.current(place)).stale, true);

    // 24h + 1ms evicts entry and throws.
    env.setTime(INITIAL_TIME + CACHE_MAX_STALE_MS + 1);
    await assert.rejects(() => env.Weather.current(place), { message: "Network down" });
    assert.equal(env.storage.getItem(key), null);
  });

  it("evicts and ignores corrupt JSON, invalid schema, and future-timestamp cache entries", async () => {
    const place = { latitude: 10, longitude: 20 };
    const key = CACHE_KEY_PREFIX + "10.0000,20.0000";
    const badValues = [
      "{not-json",
      JSON.stringify({ temperature: 10, code: 0, isDay: true, label: "", timestamp: INITIAL_TIME }),
      JSON.stringify({ temperature: 10, code: 0, isDay: true, label: "Clear", timestamp: INITIAL_TIME + 1000 })
    ];

    for (const raw of badValues) {
      const storage = createMemoryStorage();
      storage.setItem(key, raw);
      const env = createWeatherEnv({
        storage,
        fetch: async () => {
          throw new env.Error("offline");
        }
      });
      await assert.rejects(() => env.Weather.current(place), { message: "offline" });
      assert.equal(storage.getItem(key), null);
      assert.equal(env.calls.length, 1);
    }
  });

  it("falls back to in-memory cache when localStorage is absent or throws on access", async () => {
    for (const opts of [{ storage: null }, { storageThrowsOnAccess: true }]) {
      const env = createWeatherEnv({
        ...opts,
        fetch: async () => jsonResponse(forecastPayload(19, 0, 1))
      });
      const place = { latitude: 35.6762, longitude: 139.6503 };
      assert.equal((await env.Weather.current(place)).temperature, 19);
      assert.equal((await env.Weather.current(place)).temperature, 19);
      assert.equal(env.calls.length, 1);
    }
  });

  it("prunes expired and corrupt weather entries on quota error while preserving unrelated and valid keys", async () => {
    let quotaHit = true;
    const storage = createMemoryStorage({
      onSetItem() {
        if (!quotaHit) {
          quotaHit = true;
          throw new Error("QuotaExceededError");
        }
      }
    });

    const expiredKey = CACHE_KEY_PREFIX + "1.0000,1.0000";
    const corruptKey = CACHE_KEY_PREFIX + "2.0000,2.0000";
    const validKey = CACHE_KEY_PREFIX + "3.0000,3.0000";
    const unrelatedKey = "other.app.key";

    storage.setItem(expiredKey, JSON.stringify({ temperature: 5, code: 0, isDay: true, label: "Clear", timestamp: INITIAL_TIME - CACHE_MAX_STALE_MS - 1 }));
    storage.setItem(corruptKey, "bad-json");
    storage.setItem(validKey, JSON.stringify({ temperature: 14, code: 1, isDay: true, label: "Mainly clear", timestamp: INITIAL_TIME - 1000 }));
    storage.setItem(unrelatedKey, "keep-me");
    // Reset flag so the first write from Weather.current triggers QuotaExceededError.
    quotaHit = false;

    const env = createWeatherEnv({
      storage,
      fetch: async () => jsonResponse(forecastPayload(21, 0, 1))
    });
    const res = await env.Weather.current({ latitude: 48.8566, longitude: 2.3522 });
    assert.equal(res.temperature, 21);
    assert.equal(storage.getItem(expiredKey), null);
    assert.equal(storage.getItem(corruptKey), null);
    assert.notEqual(storage.getItem(validKey), null);
    assert.equal(storage.getItem(unrelatedKey), "keep-me");
    assert.equal(JSON.parse(storage.getItem(CACHE_KEY_PREFIX + "48.8566,2.3522")).temperature, 21);
  });

  it("does not let stale localStorage entry shadow newer memoryCache fallback after quota failure", async () => {
    let blockWrites = false;
    let mode = "initial";
    const storage = createMemoryStorage({
      onSetItem() {
        if (blockWrites) {
          throw new Error("QuotaExceededError");
        }
      }
    });
    const env = createWeatherEnv({
      storage,
      fetch: async () => {
        if (mode === "initial") return jsonResponse(forecastPayload(10, 3, 1));
        if (mode === "refresh") return jsonResponse(forecastPayload(22, 0, 1));
        throw new env.Error("offline");
      }
    });
    const place = { latitude: 48.8566, longitude: 2.3522 };

    // t = 0: cached 10°C in localStorage.
    assert.equal((await env.Weather.current(place)).temperature, 10);

    // t = 20m: cache is stale, refresh succeeds (22°C), localStorage.setItem fails permanently -> stored in memoryCache.
    env.advanceTime(20 * 60 * 1000);
    blockWrites = true;
    mode = "refresh";
    const refreshed = await env.Weather.current(place);
    assert.equal(refreshed.temperature, 22);
    assert.equal(refreshed.stale, false);
    assert.equal(env.calls.length, 2);

    // t = 21m: refreshed entry is still fresh; must return 22°C (stale: false) without refetching.
    env.advanceTime(60 * 1000);
    mode = "offline";
    const cached = await env.Weather.current(place);
    assert.equal(cached.temperature, 22);
    assert.equal(cached.stale, false);
    assert.equal(env.calls.length, 2);
  });
});
