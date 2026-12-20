(function (global) {
  "use strict";

  const SEARCH_ENGINES = {
    google: "https://www.google.com/search?q=",
    duckduckgo: "https://duckduckgo.com/?q=",
    bing: "https://www.bing.com/search?q=",
    brave: "https://search.brave.com/search?q=",
  };
  const DEFAULT_ENGINE = "google";

  const WEB_SCHEME = /^https?:\/\//i;
  const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i; // javascript:, data:, mailto:, ...
  const HOST_WITH_PORT = /^[^\s/?#:@]+:\d+(?:[/?#]|$)/; // localhost:3000/path
  const LOCAL_WITH_PORT = /^(?:localhost|127\.0\.0\.1):\d+(?:[/?#]|$)/i;
  const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  const TLD = /^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;

  function isHostAllowed(hostname) {
    if (hostname === "localhost" || hostname.startsWith("[") || IPV4.test(hostname)) {
      return true;
    }
    const labels = hostname.split(".");
    return labels.length > 1 && TLD.test(labels[labels.length - 1]);
  }

  /** Returns a normalized http(s) URL string, or null if unsafe/malformed. */
  function webUrl(input) {
    if (typeof input !== "string") return null;
    const text = input.trim();
    if (!text || /\s/.test(text)) return null;

    let candidate;
    if (WEB_SCHEME.test(text)) {
      candidate = text;
    } else if (text.startsWith("//") || (ANY_SCHEME.test(text) && !HOST_WITH_PORT.test(text))) {
      return null;
    } else {
      candidate = (LOCAL_WITH_PORT.test(text) ? "http://" : "https://") + text;
    }

    let url;
    try {
      url = new URL(candidate);
    } catch (_) {
      return null;
    }
    const safe =
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      isHostAllowed(url.hostname);
    return safe ? url.href : null;
  }

  /** Returns the URL to open for address-bar style input, or null if blank. */
  function target(query, engine) {
    if (typeof query !== "string") return null;
    const text = query.trim();
    if (!text) return null;
    const direct = webUrl(text);
    if (direct) return direct;
    const known = Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, engine);
    const base = SEARCH_ENGINES[known ? engine : DEFAULT_ENGINE];
    return base + encodeURIComponent(text);
  }

  const api = { webUrl, target };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  if (global && global.document) {
    global.HomeNavigation = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
