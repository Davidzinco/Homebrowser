(function (global) {
  "use strict";

  const STORAGE_KEY = "homebrowser.planner.v1";
  const VALID_KEYS = new Set(["focus", "later", "workspace", "countdown", "events"]);

  const MAX_FOCUS = 3;
  const MAX_FOCUS_TEXT = 160;
  const MAX_LATER = 30;
  const MAX_LATER_TITLE = 120;
  const MAX_WORKSPACES = 8;
  const MAX_WORKSPACE_TITLE = 80;
  const MAX_WORKSPACE_URLS = 10;
  const MAX_COUNTDOWN_TITLE = 80;
  const MAX_EVENTS = 500;
  const MAX_EVENT_TEXT = 120;
  const MAX_URL = 2048;

  const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const HTTP_SCHEME_RE = /^https?:\/\//i;
  const DAY_MS = 86400000;

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    const normalized = value.replace(/\s+/g, " ").trim();
    if (!normalized) return "";
    return Array.from(normalized).slice(0, maxLen).join("");
  }

  function getStorage() {
    try {
      return (global && global.localStorage) || (typeof localStorage !== "undefined" ? localStorage : null);
    } catch (_) {
      return null;
    }
  }

  function getWebUrlFn() {
    if (global && global.HomeNavigation && typeof global.HomeNavigation.webUrl === "function") {
      return global.HomeNavigation.webUrl;
    }
    if (
      typeof globalThis !== "undefined" &&
      globalThis.HomeNavigation &&
      typeof globalThis.HomeNavigation.webUrl === "function"
    ) {
      return globalThis.HomeNavigation.webUrl;
    }
    if (typeof require === "function") {
      try {
        const nav = require("./navigation.js");
        if (nav && typeof nav.webUrl === "function") return nav.webUrl;
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function safeUrl(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_URL) return null;
    const webUrl = getWebUrlFn();
    if (!webUrl) return null;
    let out;
    try {
      out = webUrl(trimmed);
    } catch (_) {
      return null;
    }
    if (typeof out !== "string" || out.length > MAX_URL || !HTTP_SCHEME_RE.test(out)) {
      return null;
    }
    return out;
  }

  function hostFallback(url) {
    try {
      return cleanText(new URL(url).hostname.replace(/^www\./, ""), MAX_LATER_TITLE);
    } catch (_) {
      return "";
    }
  }

  function parseDate(value) {
    if (typeof value !== "string") return null;
    const match = ISO_DATE_RE.exec(value);
    if (!match) return null;
    const year = Number(match[1]);
    const monthNum = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1 || year > 9999 || monthNum < 1 || monthNum > 12 || day < 1 || day > 31) {
      return null;
    }
    const probe = new Date(0);
    probe.setUTCFullYear(year, monthNum - 1, day);
    probe.setUTCHours(0, 0, 0, 0);
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== monthNum - 1 ||
      probe.getUTCDate() !== day
    ) {
      return null;
    }
    return { year, monthIndex: monthNum - 1, day };
  }

  function formatDay(year, monthIndex, day) {
    return (
      String(year).padStart(4, "0") +
      "-" +
      String(monthIndex + 1).padStart(2, "0") +
      "-" +
      String(day).padStart(2, "0")
    );
  }

  function utcDayNumber(year, monthIndex, day) {
    const dt = new Date(0);
    dt.setUTCFullYear(year, monthIndex, day);
    dt.setUTCHours(0, 0, 0, 0);
    return dt.getTime() / DAY_MS;
  }

  function emptyState() {
    return {
      focus: [],
      later: [],
      workspace: [],
      countdown: null,
      events: {},
    };
  }

  function sanitizeUrls(rawUrls, maxCount) {
    if (!Array.isArray(rawUrls)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rawUrls.length && out.length < maxCount; i++) {
      const url = safeUrl(rawUrls[i]);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }

  function sanitizeFocus(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < MAX_FOCUS; i++) {
      const item = raw[i];
      if (!isPlainObject(item)) continue;
      const text = cleanText(item.text, MAX_FOCUS_TEXT);
      if (!text) continue;
      out.push({ text, done: item.done === true });
    }
    return out;
  }

  function sanitizeLater(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < raw.length && out.length < MAX_LATER; i++) {
      const item = raw[i];
      if (!isPlainObject(item)) continue;
      const url = safeUrl(item.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const title = cleanText(item.title, MAX_LATER_TITLE) || hostFallback(url);
      out.push({ title, url });
    }
    return out;
  }

  function sanitizeWorkspace(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < MAX_WORKSPACES; i++) {
      const item = raw[i];
      if (!isPlainObject(item)) continue;
      const title = cleanText(item.title, MAX_WORKSPACE_TITLE);
      if (!title) continue;
      const urls = sanitizeUrls(item.urls, MAX_WORKSPACE_URLS);
      if (urls.length === 0) continue;
      out.push({ title, urls });
    }
    return out;
  }

  function sanitizeCountdown(raw) {
    if (!isPlainObject(raw)) return null;
    const title = cleanText(raw.title, MAX_COUNTDOWN_TITLE);
    if (!title || !parseDate(raw.date)) return null;
    return { title, date: raw.date };
  }

  function sanitizeEvents(raw) {
    const out = {};
    if (!isPlainObject(raw)) return out;
    const keys = Object.keys(raw);
    let count = 0;
    for (let i = 0; i < keys.length && count < MAX_EVENTS; i++) {
      const dateKey = keys[i];
      if (!parseDate(dateKey)) continue;
      const text = cleanText(raw[dateKey], MAX_EVENT_TEXT);
      if (!text) continue;
      out[dateKey] = text;
      count += 1;
    }
    return out;
  }

  function sanitizeKey(key, value) {
    switch (key) {
      case "focus":
        return sanitizeFocus(value);
      case "later":
        return sanitizeLater(value);
      case "workspace":
        return sanitizeWorkspace(value);
      case "countdown":
        return sanitizeCountdown(value);
      case "events":
        return sanitizeEvents(value);
      default:
        return null;
    }
  }

  function parseStoredState(rawJson) {
    const fresh = emptyState();
    if (typeof rawJson !== "string" || !rawJson) return fresh;
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (_) {
      return fresh;
    }
    if (!isPlainObject(parsed)) return fresh;
    return {
      focus: sanitizeFocus(parsed.focus),
      later: sanitizeLater(parsed.later),
      workspace: sanitizeWorkspace(parsed.workspace),
      countdown: sanitizeCountdown(parsed.countdown),
      events: sanitizeEvents(parsed.events),
    };
  }

  function read() {
    const storage = getStorage();
    if (!storage) return emptyState();
    try {
      return parseStoredState(storage.getItem(STORAGE_KEY));
    } catch (_) {
      return emptyState();
    }
  }

  function save(key, value) {
    if (typeof key !== "string" || !VALID_KEYS.has(key)) return false;
    const storage = getStorage();
    if (!storage) return false;
    let rawJson;
    try {
      rawJson = storage.getItem(STORAGE_KEY);
    } catch (_) {
      return false;
    }
    const next = parseStoredState(rawJson);
    next[key] = sanitizeKey(key, value);
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(next));
      return true;
    } catch (_) {
      return false;
    }
  }

  function today() {
    const now = new Date();
    return formatDay(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function daysUntil(date) {
    const target = parseDate(date);
    if (!target) return null;
    const now = new Date();
    const diff =
      utcDayNumber(target.year, target.monthIndex, target.day) -
      utcDayNumber(now.getFullYear(), now.getMonth(), now.getDate());
    return diff === 0 ? 0 : Math.round(diff);
  }

  function month(year, monthIndex) {
    if (
      !Number.isInteger(year) ||
      year < 1 ||
      year > 9999 ||
      !Number.isInteger(monthIndex) ||
      monthIndex < 0 ||
      monthIndex > 11
    ) {
      return [];
    }
    const first = new Date(0);
    first.setUTCFullYear(year, monthIndex, 1);
    first.setUTCHours(0, 0, 0, 0);
    const lead = (first.getUTCDay() + 6) % 7;

    const last = new Date(0);
    last.setUTCFullYear(year, monthIndex + 1, 0);
    last.setUTCHours(0, 0, 0, 0);
    const daysInMonth = last.getUTCDate();

    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(null);
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push(formatDay(year, monthIndex, day));
    }
    const trail = (7 - (cells.length % 7)) % 7;
    for (let i = 0; i < trail; i++) cells.push(null);
    return cells;
  }

  async function openWorkspace(urls) {
    const validUrls = sanitizeUrls(urls, MAX_WORKSPACE_URLS);
    if (validUrls.length === 0) return 0;

    const chromeTabs = global && global.chrome && global.chrome.tabs;
    let opened = 0;

    if (chromeTabs && typeof chromeTabs.create === "function") {
      for (let i = 0; i < validUrls.length; i++) {
        try {
          const result = chromeTabs.create({ url: validUrls[i], active: false });
          if (result && typeof result.then === "function") {
            await result;
          } else if (global.chrome && global.chrome.runtime && global.chrome.runtime.lastError) {
            continue;
          }
          opened += 1;
        } catch (_) {
          // Continue opening remaining URLs even if one tab creation fails.
        }
      }
      return opened;
    }

    if (global && typeof global.open === "function") {
      for (let i = 0; i < validUrls.length; i++) {
        try {
          const win = global.open(validUrls[i], "_blank", "noopener,noreferrer");
          if (win !== false) opened += 1;
        } catch (_) {
          // Safe fallback in file:// mode where window.open may be blocked or throw.
        }
      }
    }

    return opened;
  }

  const api = {
    key: STORAGE_KEY,
    read,
    save,
    today,
    daysUntil,
    month,
    openWorkspace,
  };

  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.Planner = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
