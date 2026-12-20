(function (global) {
  "use strict";

  const REPOS_API_BASE = "https://api.github.com/users/";
  const CONTRIBUTIONS_API_BASE = "https://github-contributions-api.jogruber.de/v4/";

  const MAX_REPOS = 3;
  const REQUEST_TIMEOUT_MS = 8000;
  const CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
  const CACHE_KEY_PREFIX = "homebrowser.github.v1:";

  const USERNAME_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  // Used only when localStorage is unavailable or throws.
  const memoryCache = new Map();

  function normalizeUsername(raw) {
    if (typeof raw !== "string") {
      throw new Error("Enter a GitHub username.");
    }
    const username = raw.trim();
    if (!username) {
      throw new Error("Enter a GitHub username.");
    }
    if (!USERNAME_RE.test(username)) {
      throw new Error("Invalid GitHub username. Use 1-39 letters, numbers, or single hyphens.");
    }
    return username;
  }

  function makeCacheKey(kind, username) {
    return CACHE_KEY_PREFIX + kind + ":" + username.toLowerCase();
  }

  function isNonNegativeInt(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }

  function isSafeHttpUrl(raw) {
    if (typeof raw !== "string") {
      return false;
    }
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch (_) {
      return false;
    }
  }

  function isValidIsoDate(value) {
    if (typeof value !== "string" || !DATE_RE.test(value)) {
      return false;
    }
    const parts = value.split("-");
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }

  function parseRepoList(items, urlKey, starsKey, filterPrivate) {
    if (!Array.isArray(items)) {
      throw new Error("Invalid response from GitHub repositories API.");
    }

    const repos = [];
    for (let i = 0; i < items.length && repos.length < MAX_REPOS; i++) {
      const item = items[i];
      if (!item || typeof item !== "object") {
        throw new Error("Invalid response from GitHub repositories API.");
      }
      if (filterPrivate && item.private === true) {
        continue;
      }

      const name = typeof item.name === "string" ? item.name.trim() : "";
      const url = typeof item[urlKey] === "string" ? item[urlKey].trim() : "";
      const stars = item[starsKey];
      if (!name || !isSafeHttpUrl(url) || !isNonNegativeInt(stars)) {
        throw new Error("Invalid response from GitHub repositories API.");
      }

      if (
        item.language !== null &&
        item.language !== undefined &&
        typeof item.language !== "string"
      ) {
        throw new Error("Invalid response from GitHub repositories API.");
      }
      const language =
        typeof item.language === "string" && item.language.trim() ? item.language.trim() : null;

      repos.push({
        name: name,
        url: url,
        language: language,
        stars: stars
      });
    }

    return repos;
  }

  function parseReposResponse(data) {
    return parseRepoList(data, "html_url", "stargazers_count", true);
  }

  function validateCachedRepos(data) {
    return parseRepoList(data, "url", "stars", false);
  }

  function parseContributionDays(items) {
    if (!Array.isArray(items)) {
      throw new Error("Invalid response from GitHub contributions API.");
    }

    const seenDates = new Set();
    const days = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== "object") {
        throw new Error("Invalid response from GitHub contributions API.");
      }
      if (
        !isValidIsoDate(item.date) ||
        seenDates.has(item.date) ||
        !isNonNegativeInt(item.count) ||
        !isNonNegativeInt(item.level) ||
        item.level > 4
      ) {
        throw new Error("Invalid response from GitHub contributions API.");
      }

      seenDates.add(item.date);
      days.push({
        date: item.date,
        count: item.count,
        level: item.level
      });
    }

    days.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });

    return days;
  }

  function parseContributionsResponse(data) {
    if (
      !data ||
      typeof data !== "object" ||
      !data.total ||
      typeof data.total !== "object" ||
      !isNonNegativeInt(data.total.lastYear)
    ) {
      throw new Error("Invalid response from GitHub contributions API.");
    }

    return {
      total: data.total.lastYear,
      days: parseContributionDays(data.contributions)
    };
  }

  function validateCachedContributions(data) {
    if (!data || typeof data !== "object" || !isNonNegativeInt(data.total)) {
      throw new Error("Invalid response from GitHub contributions API.");
    }

    return {
      total: data.total,
      days: parseContributionDays(data.days)
    };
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
    if (!storage || typeof storage.length !== "number" || typeof storage.key !== "function") {
      return;
    }
    try {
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
          const age =
            parsed && typeof parsed.timestamp === "number" && Number.isFinite(parsed.timestamp)
              ? now - parsed.timestamp
              : Infinity;
          if (age < 0 || age >= CACHE_TTL_MS) {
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

  function readCache(key, validate, now) {
    const storage = getStorage();
    let entry = null;

    if (storage) {
      let raw = null;
      let readable = true;
      try {
        raw = storage.getItem(key);
      } catch (_) {
        readable = false;
      }

      if (readable && raw !== null) {
        try {
          entry = JSON.parse(raw);
        } catch (_) {
          removeCacheKey(storage, key);
          return null;
        }
      } else {
        entry = memoryCache.get(key) || null;
      }
    } else {
      entry = memoryCache.get(key) || null;
    }

    if (!entry || typeof entry !== "object") {
      return null;
    }

    const timestamp = entry.timestamp;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
      removeCacheKey(storage, key);
      return null;
    }

    const age = now - timestamp;
    if (age < 0 || age >= CACHE_TTL_MS) {
      removeCacheKey(storage, key);
      return null;
    }

    try {
      return validate(entry.data);
    } catch (_) {
      removeCacheKey(storage, key);
      return null;
    }
  }

  function writeCache(key, data, now) {
    const record = {
      timestamp: now,
      data: data
    };

    const serialized = JSON.stringify(record);
    const storage = getStorage();
    if (!storage) {
      memoryCache.set(key, JSON.parse(serialized));
      return;
    }

    try {
      storage.setItem(key, serialized);
      memoryCache.delete(key);
    } catch (_) {
      pruneExpiredStorageEntries(storage, now);
      try {
        storage.setItem(key, serialized);
        memoryCache.delete(key);
      } catch (__) {
        memoryCache.set(key, JSON.parse(serialized));
      }
    }
  }

  function getHeader(response, name) {
    if (!response.headers || typeof response.headers.get !== "function") {
      return null;
    }
    return response.headers.get(name);
  }

  function formatRateLimitError(response, label) {
    const resetHeader = getHeader(response, "X-RateLimit-Reset");
    const retryAfterHeader = getHeader(response, "Retry-After");
    let waitMinutes = 0;

    if (resetHeader !== null && /^\d+$/.test(resetHeader.trim())) {
      const resetMs = Number(resetHeader.trim()) * 1000;
      waitMinutes = Math.ceil((resetMs - Date.now()) / 60000);
    } else if (retryAfterHeader !== null && /^\d+$/.test(retryAfterHeader.trim())) {
      waitMinutes = Math.ceil(Number(retryAfterHeader.trim()) / 60);
    }

    if (waitMinutes > 0) {
      return new Error(label + " rate limit reached. Try again in " + waitMinutes + " min.");
    }
    return new Error(label + " rate limit reached. Try again later.");
  }

  async function readErrorMessage(response, label, username, raceWithTimeout, didTimeout) {
    const status = typeof response.status === "number" ? response.status : "unknown";

    if (status === 404) {
      return new Error('GitHub user "' + username + '" was not found. Check the username.');
    }

    if (status === 429) {
      return formatRateLimitError(response, label);
    }

    if (status === 403) {
      const remaining = getHeader(response, "X-RateLimit-Remaining");
      if (remaining !== null && remaining.trim() === "0") {
        return formatRateLimitError(response, label);
      }
      try {
        const body = await raceWithTimeout(response.json());
        if (body && typeof body.message === "string" && /rate limit/i.test(body.message)) {
          return formatRateLimitError(response, label);
        }
      } catch (_) {
        if (didTimeout()) {
          return new Error(label + " request timed out. Check your connection and retry.");
        }
      }
      return new Error(label + " denied the request (HTTP 403).");
    }

    return new Error(label + " request failed (HTTP " + status + ").");
  }

  async function fetchJson(url, options) {
    const fetchImpl =
      typeof fetch === "function"
        ? fetch
        : global && typeof global.fetch === "function"
          ? global.fetch.bind(global)
          : null;

    if (!fetchImpl) {
      throw new Error("Fetch API is unavailable in this environment.");
    }

    const label = options.label;
    const timeoutMessage = label + " request timed out. Check your connection and retry.";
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
        reject(new Error(timeoutMessage));
      }, REQUEST_TIMEOUT_MS);
    });

    function raceWithTimeout(promise) {
      const wrapped = Promise.resolve(promise);
      wrapped.catch(function () {});
      return Promise.race([wrapped, timeoutPromise]);
    }

    try {
      const fetchOptions = {};
      if (controller) {
        fetchOptions.signal = controller.signal;
      }
      if (options.accept) {
        fetchOptions.headers = { Accept: options.accept };
      }

      const response = await raceWithTimeout(fetchImpl(url, fetchOptions));
      if (!response || typeof response.ok !== "boolean") {
        throw new Error("Invalid response from " + label + ".");
      }

      if (!response.ok) {
        throw await readErrorMessage(
          response,
          label,
          options.username,
          raceWithTimeout,
          function () {
            return timedOut;
          }
        );
      }

      try {
        return await raceWithTimeout(response.json());
      } catch (_) {
        if (timedOut) {
          throw new Error(timeoutMessage);
        }
        throw new Error("Invalid JSON from " + label + ".");
      }
    } catch (err) {
      if (timedOut) {
        throw new Error(timeoutMessage);
      }
      if (err instanceof TypeError) {
        throw new Error("Could not reach " + label + ". Check your connection and retry.");
      }
      if (err instanceof Error) {
        throw err;
      }
      throw new Error(label + " request failed.");
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }

  async function loadWithCache(kind, rawUsername, force, request, parseApi, validateCache) {
    const username = normalizeUsername(rawUsername);
    const key = makeCacheKey(kind, username);

    if (!force) {
      const cached = readCache(key, validateCache, Date.now());
      if (cached !== null) {
        return cached;
      }
    }

    const encoded = encodeURIComponent(username);
    const payload = await fetchJson(request.url(encoded), {
      label: request.label,
      username: username,
      accept: request.accept
    });
    const parsed = parseApi(payload);
    writeCache(key, parsed, Date.now());
    return parsed;
  }

  async function repos(username, force = false) {
    return loadWithCache(
      "repos",
      username,
      force,
      {
        label: "GitHub repositories API",
        accept: "application/vnd.github+json",
        url: function (encoded) {
          return (
            REPOS_API_BASE +
            encoded +
            "/repos?type=owner&sort=pushed&direction=desc&per_page=" +
            MAX_REPOS
          );
        }
      },
      parseReposResponse,
      validateCachedRepos
    );
  }

  async function contributions(username, force = false) {
    return loadWithCache(
      "contributions",
      username,
      force,
      {
        label: "GitHub contributions API",
        url: function (encoded) {
          return CONTRIBUTIONS_API_BASE + encoded + "?y=last";
        }
      },
      parseContributionsResponse,
      validateCachedContributions
    );
  }

  global.GitHubData = {
    repos: repos,
    contributions: contributions
  };
})(typeof window !== "undefined" ? window : globalThis);
