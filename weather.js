(function (global) {
  "use strict";

  const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
  const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

  const MAX_SEARCH_RESULTS = 6;
  const SEARCH_TIMEOUT_MS = 5000;
  const FORECAST_TIMEOUT_MS = 6000;
  const CACHE_FRESH_MS = 15 * 60 * 1000; // 15 minutes
  const CACHE_MAX_STALE_MS = 24 * 60 * 60 * 1000; // 24 hours
  const CACHE_KEY_PREFIX = "homebrowser.weather.v1:";
  const FORECAST_CACHE_KEY_PREFIX = "homebrowser.weather.forecast.v1:";
  const FORECAST_DAYS = 5;
  const MAX_UTC_OFFSET_SECONDS = 18 * 60 * 60;

  const WMO_LABELS = {
    0: "Clear",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Rime fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Dense drizzle",
    56: "Light freezing drizzle",
    57: "Freezing drizzle",
    61: "Light rain",
    63: "Rain",
    65: "Heavy rain",
    66: "Light freezing rain",
    67: "Freezing rain",
    71: "Light snow",
    73: "Snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Light showers",
    81: "Rain showers",
    82: "Heavy showers",
    85: "Light snow showers",
    86: "Snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Severe thunderstorm"
  };

  // Fallback only used when localStorage is unavailable or throws.
  const memoryCache = new Map();
  const forecastMemoryCache = new Map();
  const forecastInflight = new Map();

  function getWmoLabel(code) {
    return Object.prototype.hasOwnProperty.call(WMO_LABELS, code)
      ? WMO_LABELS[code]
      : "Unknown";
  }

  function normalizeCoord(value) {
    const rounded = Number(value.toFixed(4));
    return (rounded === 0 ? 0 : rounded).toFixed(4);
  }

  function makeCacheKey(latitude, longitude) {
    return CACHE_KEY_PREFIX + normalizeCoord(latitude) + "," + normalizeCoord(longitude);
  }

  function parseCoord(raw, min, max) {
    if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) {
      return NaN;
    }
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num) || num < min || num > max) {
      return NaN;
    }
    return num;
  }

  function parsePlace(place) {
    if (!place || typeof place !== "object") {
      throw new Error("Invalid place: expected an object with latitude and longitude");
    }
    const rawLat = place.latitude !== undefined ? place.latitude : place.lat;
    const rawLon = place.longitude !== undefined ? place.longitude : place.lon;
    const latitude = parseCoord(rawLat, -90, 90);
    const longitude = parseCoord(rawLon, -180, 180);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new Error("Invalid place coordinates");
    }

    return { latitude, longitude };
  }

  function isValidCacheEntry(entry) {
    return Boolean(
      entry &&
      typeof entry === "object" &&
      typeof entry.timestamp === "number" &&
      Number.isFinite(entry.timestamp) &&
      typeof entry.temperature === "number" &&
      Number.isFinite(entry.temperature) &&
      typeof entry.code === "number" &&
      Number.isFinite(entry.code) &&
      typeof entry.isDay === "boolean" &&
      typeof entry.label === "string" &&
      entry.label.length > 0
    );
  }

  function getStorage() {
    try {
      if (typeof global !== "undefined" && global.localStorage) {
        return global.localStorage;
      }
      if (typeof localStorage !== "undefined") {
        return localStorage;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function removeCacheKey(storage, key) {
    memoryCache.delete(key);
    if (!storage) {
      return;
    }
    try {
      storage.removeItem(key);
    } catch (_) {
      // Ignore storage removal errors.
    }
  }

  function pruneExpiredStorageEntries(storage, now) {
    try {
      if (!storage || typeof storage.length !== "number" || typeof storage.key !== "function") {
        return;
      }
      const keysToRemove = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || key.indexOf(CACHE_KEY_PREFIX) !== 0) {
          continue;
        }
        const raw = storage.getItem(key);
        if (!raw) {
          keysToRemove.push(key);
          continue;
        }
        try {
          const parsed = JSON.parse(raw);
          const age = isValidCacheEntry(parsed) ? now - parsed.timestamp : Infinity;
          if (!isValidCacheEntry(parsed) || age < 0 || age > CACHE_MAX_STALE_MS) {
            keysToRemove.push(key);
          }
        } catch (_) {
          keysToRemove.push(key);
        }
      }
      for (let i = 0; i < keysToRemove.length; i++) {
        storage.removeItem(keysToRemove[i]);
      }
    } catch (_) {
      // Ignore storage enumeration errors.
    }
  }

  function readCache(key, now) {
    const storage = getStorage();
    let entry = memoryCache.get(key);
    try {
      const stored = JSON.parse(storage?.getItem(key) || "null");
      if (isValidCacheEntry(stored) && stored.timestamp <= now &&
          (!entry || stored.timestamp > entry.timestamp)) {
        entry = stored;
      } else if (stored && !entry) {
        removeCacheKey(storage, key);
      }
    } catch {
      if (!entry) removeCacheKey(storage, key);
    }
    if (!entry) {
      return null;
    }

    if (!isValidCacheEntry(entry)) {
      removeCacheKey(storage, key);
      return null;
    }

    const age = now - entry.timestamp;
    if (age < 0 || age > CACHE_MAX_STALE_MS) {
      removeCacheKey(storage, key);
      return null;
    }

    return {
      temperature: entry.temperature,
      code: entry.code,
      isDay: entry.isDay,
      label: entry.label,
      timestamp: entry.timestamp,
      age: age
    };
  }

  function writeCache(key, weather, now) {
    const record = {
      temperature: weather.temperature,
      code: weather.code,
      isDay: weather.isDay,
      label: weather.label,
      timestamp: now
    };

    const storage = getStorage();
    if (!storage) {
      memoryCache.set(key, record);
      return;
    }

    const serialized = JSON.stringify(record);
    try {
      storage.setItem(key, serialized);
      memoryCache.delete(key);
    } catch (_) {
      pruneExpiredStorageEntries(storage, now);
      try {
        storage.setItem(key, serialized);
        memoryCache.delete(key);
      } catch (__) {
        memoryCache.set(key, record);
      }
    }
  }

  async function fetchJsonWithTimeout(url, timeoutMs) {
    const fetchImpl =
      typeof fetch === "function"
        ? fetch
        : global && typeof global.fetch === "function"
          ? global.fetch.bind(global)
          : null;

    if (!fetchImpl) {
      throw new Error("Fetch API is unavailable");
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timedOut = false;
    let timerId = null;

    const timeoutPromise = new Promise(function (_, reject) {
      timerId = setTimeout(function () {
        timedOut = true;
        if (controller) {
          try {
            controller.abort();
          } catch (_) {
            // Ignore abort errors.
          }
        }
        reject(new Error("Weather request timed out"));
      }, timeoutMs);
    });

    try {
      const fetchOptions = controller ? { signal: controller.signal } : undefined;
      const response = await Promise.race([fetchImpl(url, fetchOptions), timeoutPromise]);

      if (!response || typeof response.ok !== "boolean") {
        throw new Error("Invalid response from weather API");
      }

      if (!response.ok) {
        let reason = "";
        try {
          const errData = await Promise.race([response.json(), timeoutPromise]);
          if (errData && typeof errData.reason === "string" && errData.reason.trim()) {
            reason = ": " + errData.reason.trim();
          }
        } catch (_) {
          // Ignore non-JSON error bodies.
        }
        const status = typeof response.status === "number" ? response.status : "unknown";
        throw new Error("Weather API request failed (HTTP " + status + ")" + reason);
      }

      let data;
      try {
        data = await Promise.race([response.json(), timeoutPromise]);
      } catch (_) {
        if (timedOut) {
          throw new Error("Weather request timed out");
        }
        throw new Error("Invalid JSON from weather API");
      }

      if (!data || typeof data !== "object") {
        throw new Error("Unexpected response from weather API");
      }

      if (data.error === true) {
        const apiReason =
          typeof data.reason === "string" && data.reason.trim()
            ? data.reason.trim()
            : "API returned an error";
        throw new Error("Weather API error: " + apiReason);
      }

      return data;
    } catch (err) {
      if (timedOut) {
        throw new Error("Weather request timed out");
      }
      if (err instanceof Error) {
        throw err;
      }
      if (err && typeof err.message === "string" && err.message) {
        throw new Error(err.message);
      }
      throw new Error("Weather request failed");
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }

  function parseForecastPayload(data) {
    const current = data && typeof data.current === "object" ? data.current : null;
    if (!current) {
      throw new Error("Invalid weather response: missing current conditions");
    }

    const rawTemp = current.temperature_2m;
    if (typeof rawTemp !== "number" || !Number.isFinite(rawTemp)) {
      throw new Error("Invalid weather response: missing temperature");
    }

    const rawCode = current.weather_code;
    if (typeof rawCode !== "number" || !Number.isFinite(rawCode)) {
      throw new Error("Invalid weather response: missing weather code");
    }

    const rawIsDay = current.is_day;
    let isDay;
    if (typeof rawIsDay === "boolean") {
      isDay = rawIsDay;
    } else if (rawIsDay === 1 || rawIsDay === 0) {
      isDay = rawIsDay === 1;
    } else {
      throw new Error("Invalid weather response: missing day/night flag");
    }

    const roundedTemp = Math.round(rawTemp);
    const temperature = roundedTemp === 0 ? 0 : roundedTemp;
    const code = Math.trunc(rawCode);

    return {
      temperature: temperature,
      code: code,
      isDay: isDay,
      label: getWmoLabel(code),
      stale: false
    };
  }

  // ---- Daily forecast -------------------------------------------------

  function isValidDateString(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const t = Date.UTC(
      Number(value.slice(0, 4)),
      Number(value.slice(5, 7)) - 1,
      Number(value.slice(8, 10))
    );
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
  }

  function roundTemp(value) {
    const rounded = Math.round(value);
    return rounded === 0 ? 0 : rounded;
  }

  function isFiniteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function isValidForecastDay(day) {
    return Boolean(
      day &&
      typeof day === "object" &&
      isValidDateString(day.date) &&
      isFiniteNumber(day.min) &&
      isFiniteNumber(day.max) &&
      isFiniteNumber(day.code) &&
      typeof day.label === "string" &&
      day.label.length > 0
    );
  }

  function isValidForecastEntry(entry) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !isFiniteNumber(entry.timestamp) ||
      !isFiniteNumber(entry.utcOffsetSeconds) ||
      Math.abs(entry.utcOffsetSeconds) > MAX_UTC_OFFSET_SECONDS ||
      !Array.isArray(entry.days) ||
      entry.days.length === 0
    ) {
      return false;
    }
    for (let i = 0; i < entry.days.length; i++) {
      if (!isValidForecastDay(entry.days[i])) {
        return false;
      }
    }
    return true;
  }

  function makeForecastCacheKey(latitude, longitude) {
    return FORECAST_CACHE_KEY_PREFIX + normalizeCoord(latitude) + "," + normalizeCoord(longitude);
  }

  // Today's date (YYYY-MM-DD) in the location's timezone.
  function localToday(now, utcOffsetSeconds) {
    return new Date(now + utcOffsetSeconds * 1000).toISOString().slice(0, 10);
  }

  function cloneDays(days) {
    return days.map(function (d) {
      return { date: d.date, min: d.min, max: d.max, code: d.code, label: d.label };
    });
  }

  function removeForecastKey(storage, key) {
    forecastMemoryCache.delete(key);
    if (!storage) {
      return;
    }
    try {
      storage.removeItem(key);
    } catch (_) {
      // Ignore storage removal errors.
    }
  }

  function pruneExpiredForecastEntries(storage, now) {
    try {
      if (!storage || typeof storage.length !== "number" || typeof storage.key !== "function") {
        return;
      }
      const keysToRemove = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || key.indexOf(FORECAST_CACHE_KEY_PREFIX) !== 0) {
          continue;
        }
        let remove = true;
        try {
          const parsed = JSON.parse(storage.getItem(key));
          const age = isValidForecastEntry(parsed) ? now - parsed.timestamp : Infinity;
          remove = !(age >= 0 && age <= CACHE_MAX_STALE_MS);
        } catch (_) {
          remove = true;
        }
        if (remove) {
          keysToRemove.push(key);
        }
      }
      for (let i = 0; i < keysToRemove.length; i++) {
        storage.removeItem(keysToRemove[i]);
      }
    } catch (_) {
      // Ignore storage enumeration errors.
    }
  }

  function readForecastCache(key, now) {
    const storage = getStorage();
    let entry = forecastMemoryCache.get(key);
    try {
      const stored = JSON.parse(storage?.getItem(key) || "null");
      if (isValidForecastEntry(stored) && stored.timestamp <= now &&
          (!entry || stored.timestamp > entry.timestamp)) {
        entry = stored;
      } else if (stored && !entry) {
        removeForecastKey(storage, key);
      }
    } catch {
      if (!entry) removeForecastKey(storage, key);
    }
    if (!entry) {
      return null;
    }
    if (!isValidForecastEntry(entry)) {
      removeForecastKey(storage, key);
      return null;
    }
    const age = now - entry.timestamp;
    if (age < 0 || age > CACHE_MAX_STALE_MS) {
      removeForecastKey(storage, key);
      return null;
    }
    return {
      days: cloneDays(entry.days),
      utcOffsetSeconds: entry.utcOffsetSeconds,
      timestamp: entry.timestamp,
      age: age
    };
  }

  function writeForecastCache(key, parsed, now) {
    const record = {
      days: cloneDays(parsed.days),
      utcOffsetSeconds: parsed.utcOffsetSeconds,
      timestamp: now
    };
    const storage = getStorage();
    if (!storage) {
      forecastMemoryCache.set(key, record);
      return;
    }
    const serialized = JSON.stringify(record);
    try {
      storage.setItem(key, serialized);
      forecastMemoryCache.delete(key);
    } catch (_) {
      pruneExpiredForecastEntries(storage, now);
      try {
        storage.setItem(key, serialized);
        forecastMemoryCache.delete(key);
      } catch (__) {
        forecastMemoryCache.set(key, record);
      }
    }
  }

  function parseDailyPayload(data) {
    const daily = data && typeof data.daily === "object" ? data.daily : null;
    if (!daily) {
      throw new Error("Invalid weather response: missing daily forecast");
    }

    const offset = data.utc_offset_seconds;
    if (!isFiniteNumber(offset) || Math.abs(offset) > MAX_UTC_OFFSET_SECONDS) {
      throw new Error("Invalid weather response: missing timezone offset");
    }

    const times = daily.time;
    const maxes = daily.temperature_2m_max;
    const mins = daily.temperature_2m_min;
    const codes = daily.weather_code;
    if (!Array.isArray(times) || !Array.isArray(maxes) || !Array.isArray(mins) || !Array.isArray(codes)) {
      throw new Error("Invalid weather response: incomplete daily forecast");
    }
    if (
      times.length < FORECAST_DAYS ||
      maxes.length < FORECAST_DAYS ||
      mins.length < FORECAST_DAYS ||
      codes.length < FORECAST_DAYS
    ) {
      throw new Error("Invalid weather response: incomplete daily forecast");
    }

    const days = [];
    for (let i = 0; i < FORECAST_DAYS; i++) {
      const date = times[i];
      if (!isValidDateString(date)) {
        throw new Error("Invalid weather response: bad forecast date");
      }
      if (i > 0 && date <= days[i - 1].date) {
        throw new Error("Invalid weather response: forecast dates out of order");
      }
      if (!isFiniteNumber(maxes[i]) || !isFiniteNumber(mins[i])) {
        throw new Error("Invalid weather response: missing forecast temperature");
      }
      if (!isFiniteNumber(codes[i])) {
        throw new Error("Invalid weather response: missing forecast weather code");
      }
      const code = Math.trunc(codes[i]);
      days.push({
        date: date,
        min: roundTemp(mins[i]),
        max: roundTemp(maxes[i]),
        code: code,
        label: getWmoLabel(code)
      });
    }

    return { days: days, utcOffsetSeconds: offset };
  }

  async function fetchForecast(coords, key, cached) {
    const params = new URLSearchParams({
      latitude: String(coords.latitude),
      longitude: String(coords.longitude),
      daily: "weather_code,temperature_2m_max,temperature_2m_min",
      timezone: "auto",
      forecast_days: String(FORECAST_DAYS),
      temperature_unit: "celsius"
    });

    try {
      const data = await fetchJsonWithTimeout(
        FORECAST_URL + "?" + params.toString(),
        FORECAST_TIMEOUT_MS
      );
      const parsed = parseDailyPayload(data);
      writeForecastCache(key, parsed, Date.now());
      return { days: cloneDays(parsed.days), stale: false };
    } catch (err) {
      if (cached) {
        const nowMs = Date.now();
        if (nowMs - cached.timestamp <= CACHE_MAX_STALE_MS) {
          // Only serve days that are not already in the past locally.
          const today = localToday(nowMs, cached.utcOffsetSeconds);
          const remaining = cached.days.filter(function (d) {
            return d.date >= today;
          });
          if (remaining.length > 0) {
            return { days: cloneDays(remaining), stale: true };
          }
        }
      }
      throw err;
    }
  }

  async function forecast(place, force = false) {
    const coords = parsePlace(place);
    const key = makeForecastCacheKey(coords.latitude, coords.longitude);
    const now = Date.now();
    const cached = readForecastCache(key, now);

    if (
      !force &&
      cached &&
      cached.age <= CACHE_FRESH_MS &&
      cached.days[0].date === localToday(now, cached.utcOffsetSeconds)
    ) {
      return { days: cloneDays(cached.days), stale: false };
    }

    let pending = forecastInflight.get(key);
    if (!pending) {
      pending = fetchForecast(coords, key, cached).finally(function () {
        forecastInflight.delete(key);
      });
      forecastInflight.set(key, pending);
    }
    const result = await pending;
    return { days: cloneDays(result.days), stale: result.stale };
  }

  async function search(query) {
    if (typeof query !== "string") {
      return [];
    }
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }

    const params = new URLSearchParams({
      name: trimmed,
      count: String(MAX_SEARCH_RESULTS),
      language: "en",
      format: "json"
    });

    const data = await fetchJsonWithTimeout(
      GEOCODING_URL + "?" + params.toString(),
      SEARCH_TIMEOUT_MS
    );

    if (!Array.isArray(data.results)) {
      return [];
    }

    const options = [];
    for (let i = 0; i < data.results.length && options.length < MAX_SEARCH_RESULTS; i++) {
      const item = data.results[i];
      if (!item || typeof item !== "object") {
        continue;
      }
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const country =
        typeof item.country === "string" && item.country.trim()
          ? item.country.trim()
          : typeof item.country_code === "string"
            ? item.country_code.trim()
            : "";
      const latitude = parseCoord(item.latitude, -90, 90);
      const longitude = parseCoord(item.longitude, -180, 180);

      if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        continue;
      }

      options.push({
        name: name,
        country: country,
        latitude: latitude,
        longitude: longitude
      });
    }

    return options;
  }

  async function current(place, force = false) {
    const coords = parsePlace(place);
    const key = makeCacheKey(coords.latitude, coords.longitude);
    const now = Date.now();
    const cached = readCache(key, now);

    if (!force && cached && cached.age <= CACHE_FRESH_MS) {
      return {
        temperature: cached.temperature,
        code: cached.code,
        isDay: cached.isDay,
        label: cached.label,
        stale: false
      };
    }

    const params = new URLSearchParams({
      latitude: String(coords.latitude),
      longitude: String(coords.longitude),
      current: "temperature_2m,weather_code,is_day",
      temperature_unit: "celsius"
    });

    try {
      const data = await fetchJsonWithTimeout(
        FORECAST_URL + "?" + params.toString(),
        FORECAST_TIMEOUT_MS
      );
      const result = parseForecastPayload(data);
      writeCache(key, result, Date.now());
      return result;
    } catch (err) {
      if (cached && Date.now() - cached.timestamp <= CACHE_MAX_STALE_MS) {
        return {
          temperature: cached.temperature,
          code: cached.code,
          isDay: cached.isDay,
          label: cached.label,
          stale: true
        };
      }
      throw err;
    }
  }

  global.Weather = {
    search: search,
    current: current,
    forecast: forecast
  };
})(typeof window !== "undefined" ? window : globalThis);
