/* Homebrowser search suggestion service: local shortcuts, optional tabs/history/online suggestions. */
(function (global) {
  "use strict";

  const MAX_RESULTS = 7;
  const RESERVED_LOCAL_SLOTS = 2;
  const ONLINE_TIMEOUT_MS = 2500;
  const MAX_ONLINE_QUERY_LEN = 120;
  const MAX_TITLE_LEN = 200;
  const HISTORY_MAX_RESULTS = 40;
  const ONLINE_ORIGIN = "https://suggestqueries.google.com/*";
  const ONLINE_ENDPOINT = "https://suggestqueries.google.com/complete/search";

  const WEB_SCHEME_RE = /^https?:\/\//i;
  const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
  const SCHEME_WITH_BODY_RE = /^[a-z][a-z0-9+.-]*:\S/i;
  const SENSITIVE_SCHEME_RE = /^(?:https?|ftp|file|chrome|chrome-extension|edge|brave|about|data|javascript|vbscript|mailto|blob|view-source|ws|wss|ssh|sftp):/i;
  const HOST_WITH_PORT_RE = /^[^\s/?#:@]+:\d+(?:[/?#]|$)/;
  const LOCAL_WITH_PORT_RE = /^(?:localhost|127\.0\.0\.1):\d+(?:[/?#]|$)/i;
  const LOCALHOST_RE = /^localhost(?:[:/?#]|$)/i;
  const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  const TLD_RE = /^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;
  const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
  const WIN_OR_UNC_PATH_RE = /^(?:[a-z]:[\\/]|\\\\)/i;
  const UNIX_PATH_RE = /^(?:\/|~\/|\.\.?\/)/;
  const QUERY_PARAM_RE = /[?&][^=\s]+=/;
  const SECRET_ASSIGN_RE = /\b(?:password|passwd|pwd|secret|token|apikey|api[_-]?key|access[_-]?token|auth|authorization|bearer|cookie|session(?:id)?)\s*[:=]\s*\S/i;
  const SECRET_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|sk|pk|xox[baprs]|AKIA|AIza)[_-]?[A-Za-z0-9_-]{12,}/;
  const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
  const EMBEDDED_URL_TOKEN_RE = /^(?:www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)/i;
  const IPV6_TOKEN_RE = /^\[[0-9a-f:.]+\](?::\d+)?$/i;
  const MATCH_PATTERN_RE = /^(\*|https?):\/\/([^/]+)(\/.*)$/i;
  const INVALIDATED_CONTEXT_RE = /\b(?:context\s+(?:was\s+|is\s+)?invalidated|invalidated\s+context)\b/i;
  const USER_GESTURE_RE = /\b(?:user\s+gesture|user\s+activation|user\s+input\s+handler|user\s+action)\b/i;
  const MANIFEST_PERMISSION_RE =
    /(?:only\s+permissions?\s+specified\s+in\s+(?:the\s+)?(?:extension\s+)?manifest|(?:optional(?:[\s_]+host)?|host)?[\s_]*permissions?\s+must\s+be\s+(?:listed|declared|specified)\s+in\s+(?:(?:the\s+)?(?:extension\s+)?manifest|optional(?:[\s_]+host)?[\s_]+permissions?)|(?:not|never)\s+(?:declared|listed|specified|present|included)\s+in\s+(?:(?:the\s+)?(?:extension\s+)?manifest|optional(?:[\s_]+host)?[\s_]+permissions?)|missing\s+(?:from\s+)?(?:(?:the\s+)?(?:extension\s+)?manifest|optional(?:[\s_]+host)?[\s_]+permissions?)|optional(?:[\s_]+host)?[\s_]+permissions?\s+(?:(?:is|are)\s+)?missing|(?:permissions?|origins?)\s+(?:(?:are|is)\s+)?not\s+(?:declared|listed|specified)|not\s+in\s+(?:(?:the\s+)?(?:extension\s+)?manifest|optional(?:[\s_]+host)?[\s_]+permissions?))/i;
  const API_UNAVAILABLE_RE = /\bchrome\s+api\s+unavailable\b/i;

  const TYPE_WEIGHT = Object.freeze({
    tab: 150,
    shortcut: 100,
    history: 50,
    online: 0
  });

  function getChrome() {
    try {
      if (global && global.chrome && typeof global.chrome === "object") {
        return global.chrome;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function getPermissionsApi() {
    const ch = getChrome();
    const perms = ch && ch.permissions;
    if (
      perms &&
      typeof perms.contains === "function" &&
      typeof perms.request === "function"
    ) {
      return perms;
    }
    return null;
  }

  function getFetch() {
    try {
      if (global && typeof global.fetch === "function") {
        return global.fetch.bind(global);
      }
    } catch (_) {
      // Ignore global access errors.
    }
    if (typeof fetch === "function") {
      return fetch;
    }
    return null;
  }

  function getAbortControllerCtor() {
    try {
      if (global && typeof global.AbortController === "function") {
        return global.AbortController;
      }
    } catch (_) {
      // Ignore global access errors.
    }
    return typeof AbortController === "function" ? AbortController : null;
  }

  function getPermissionDescriptor(source) {
    if (source === "tabs") return { permissions: ["tabs"] };
    if (source === "history") return { permissions: ["history"] };
    if (source === "online") return { origins: [ONLINE_ORIGIN] };
    return null;
  }

  function callChrome(target, method) {
    const args = Array.prototype.slice.call(arguments, 2);
    return new Promise(function (resolve, reject) {
      if (!target || typeof target[method] !== "function") {
        reject(new Error("Chrome API unavailable: " + method));
        return;
      }
      const fn = target[method];
      let settled = false;
      function done(err, value) {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(value);
      }

      if (fn.length > args.length) {
        try {
          const maybePromise = fn.apply(
            target,
            args.concat([
              function (result) {
                const ch = getChrome();
                const lastErr = ch && ch.runtime && ch.runtime.lastError;
                if (lastErr) {
                  const errMsg =
                    typeof lastErr === "string"
                      ? lastErr
                      : typeof lastErr.message === "string"
                        ? lastErr.message
                        : String(lastErr);
                  done(new Error(errMsg || "Chrome runtime error"));
                } else {
                  done(null, result);
                }
              }
            ])
          );
          if (maybePromise && typeof maybePromise.then === "function") {
            maybePromise.then(
              function (val) {
                done(null, val);
              },
              function (err) {
                done(err);
              }
            );
          }
        } catch (err) {
          done(err);
        }
        return;
      }

      try {
        const result = fn.apply(target, args);
        if (result && typeof result.then === "function") {
          result.then(
            function (val) {
              done(null, val);
            },
            function (err) {
              done(err);
            }
          );
        } else {
          done(null, result);
        }
      } catch (err) {
        done(err);
      }
    });
  }

  function isValidId(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }

  function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    const limit = typeof maxLen === "number" && maxLen > 0 ? maxLen : MAX_TITLE_LEN;
    return value
      .replace(/[\x00-\x1f\x7f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, limit);
  }

  function isValidIpv4(hostname) {
    if (!IPV4_RE.test(hostname)) return false;
    const octets = hostname.split(".");
    for (let i = 0; i < octets.length; i++) {
      const n = Number(octets[i]);
      if (n < 0 || n > 255) return false;
    }
    return true;
  }

  function isHostAllowedForBareUrl(hostname) {
    if (!hostname) return false;
    if (hostname === "localhost" || hostname.startsWith("[") || isValidIpv4(hostname)) {
      return true;
    }
    const labels = hostname.split(".");
    return labels.length > 1 && TLD_RE.test(labels[labels.length - 1]);
  }

  /** Strictly validates and normalizes an explicit http(s) URL (no credentials). */
  function normalizeHttpUrl(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!text || /\s/.test(text) || CONTROL_CHARS_RE.test(text)) return null;
    if (!WEB_SCHEME_RE.test(text)) return null;

    let parsed;
    try {
      parsed = new URL(text);
    } catch (_) {
      return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    return parsed.href;
  }

  /** Normalizes either an explicit http(s) URL or a safe bare web URL (address-bar style). */
  function normalizeWebUrl(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!text || /\s/.test(text) || CONTROL_CHARS_RE.test(text)) return null;

    if (WEB_SCHEME_RE.test(text)) {
      return normalizeHttpUrl(text);
    }

    try {
      if (global && global.HomeNavigation && typeof global.HomeNavigation.webUrl === "function") {
        const delegated = global.HomeNavigation.webUrl(text);
        return normalizeHttpUrl(delegated);
      }
    } catch (_) {
      // Fall back to local normalization.
    }

    if (text.startsWith("//") || (ANY_SCHEME_RE.test(text) && !HOST_WITH_PORT_RE.test(text))) {
      return null;
    }

    const candidate = (LOCAL_WITH_PORT_RE.test(text) ? "http://" : "https://") + text;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch (_) {
      return null;
    }
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password ||
      !isHostAllowedForBareUrl(parsed.hostname)
    ) {
      return null;
    }
    return parsed.href;
  }

  function fallbackTitleFromUrl(normalizedUrl) {
    try {
      const parsed = new URL(normalizedUrl);
      const host = parsed.hostname.replace(/^www\./i, "");
      const suffix = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
      return cleanText(host + suffix, MAX_TITLE_LEN) || normalizedUrl.slice(0, MAX_TITLE_LEN);
    } catch (_) {
      return normalizedUrl.slice(0, MAX_TITLE_LEN);
    }
  }

  /** Returns true only when query is safe search text (never full URLs or sensitive URL-like input). */
  function canSendOnlineQuery(rawQuery) {
    if (typeof rawQuery !== "string") return false;
    if (CONTROL_CHARS_RE.test(rawQuery)) return false;
    const text = rawQuery.trim();
    if (!text || text.length > MAX_ONLINE_QUERY_LEN) return false;

    if (text.indexOf("://") !== -1 || text.startsWith("//")) return false;
    if (SENSITIVE_SCHEME_RE.test(text) || SCHEME_WITH_BODY_RE.test(text)) return false;
    if (/^www\./i.test(text)) return false;
    if (text.indexOf("@") !== -1) return false;
    if (WIN_OR_UNC_PATH_RE.test(text) || UNIX_PATH_RE.test(text)) return false;
    if (QUERY_PARAM_RE.test(text)) return false;
    if (SECRET_ASSIGN_RE.test(text) || SECRET_TOKEN_RE.test(text) || JWT_RE.test(text)) {
      return false;
    }

    if (!/\s/.test(text)) {
      if (LOCALHOST_RE.test(text)) return false;
      if (text.indexOf("/") !== -1 || text.indexOf("\\") !== -1) return false;
      if (HOST_WITH_PORT_RE.test(text)) return false;
      if (/\?\S/.test(text)) return false;
      if (normalizeWebUrl(text) !== null) return false;
    } else {
      const tokens = text.split(/\s+/);
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (!tok) continue;
        if (
          SENSITIVE_SCHEME_RE.test(tok) ||
          SCHEME_WITH_BODY_RE.test(tok) ||
          EMBEDDED_URL_TOKEN_RE.test(tok) ||
          WIN_OR_UNC_PATH_RE.test(tok) ||
          UNIX_PATH_RE.test(tok) ||
          HOST_WITH_PORT_RE.test(tok) ||
          LOCALHOST_RE.test(tok) ||
          isValidIpv4(tok) ||
          IPV6_TOKEN_RE.test(tok)
        ) {
          return false;
        }
      }
    }

    return true;
  }

  function isSeparatorChar(ch) {
    return !((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9"));
  }

  function hasBoundaryMatch(text, term) {
    if (!term) return false;
    let pos = text.indexOf(term);
    while (pos !== -1) {
      if (pos === 0 || isSeparatorChar(text.charAt(pos - 1))) {
        return true;
      }
      pos = text.indexOf(term, pos + 1);
    }
    return false;
  }

  function scoreLocalCandidate(candidate, queryInfo, now) {
    let parsed;
    try {
      parsed = new URL(candidate.url);
    } catch (_) {
      return -1;
    }

    const titleLower = candidate.title.toLowerCase();
    const urlLower = candidate.url.toLowerCase();
    const hostLower = parsed.hostname.toLowerCase();
    const hostPortLower = parsed.host.toLowerCase();
    const bareHost = hostLower.startsWith("www.") ? hostLower.slice(4) : hostLower;
    const bareHostPort = hostPortLower.startsWith("www.") ? hostPortLower.slice(4) : hostPortLower;
    const hostPath = bareHostPort + (parsed.pathname + parsed.search + parsed.hash).toLowerCase();
    const isRoot = parsed.pathname === "/" && !parsed.search && !parsed.hash;
    const exactNormalized = Boolean(queryInfo.normalizedUrl && candidate.url === queryInfo.normalizedUrl);

    if (!exactNormalized) {
      for (let i = 0; i < queryInfo.tokens.length; i++) {
        const tok = queryInfo.tokens[i];
        if (
          titleLower.indexOf(tok) === -1 &&
          urlLower.indexOf(tok) === -1 &&
          hostPath.indexOf(tok) === -1
        ) {
          return -1;
        }
      }
    }

    const q = queryInfo.lower;
    let matchScore = 0;

    if (exactNormalized) {
      matchScore = 1000;
    } else if (titleLower === q) {
      matchScore = 520;
    } else if (bareHost === q || hostLower === q || bareHostPort === q || hostPortLower === q) {
      matchScore = 480;
    } else if (titleLower.startsWith(q)) {
      matchScore = 360;
    } else if (bareHost.startsWith(q) || bareHostPort.startsWith(q)) {
      matchScore = 340;
    } else if (hostPath.startsWith(q)) {
      matchScore = 315;
    } else if (urlLower.startsWith(q)) {
      matchScore = 300;
    } else if (hasBoundaryMatch(titleLower, q)) {
      matchScore = 240;
    } else if (hasBoundaryMatch(hostPath, q)) {
      matchScore = 210;
    } else if (titleLower.indexOf(q) !== -1) {
      matchScore = 150;
    } else if (hostPath.indexOf(q) !== -1 || urlLower.indexOf(q) !== -1) {
      matchScore = 120;
    } else {
      let tokenBonus = 0;
      for (let i = 0; i < queryInfo.tokens.length; i++) {
        const tok = queryInfo.tokens[i];
        if (titleLower.startsWith(tok) || bareHost.startsWith(tok)) {
          tokenBonus += 25;
        } else if (hasBoundaryMatch(titleLower, tok) || hasBoundaryMatch(hostPath, tok)) {
          tokenBonus += 15;
        } else {
          tokenBonus += 8;
        }
      }
      matchScore = 90 + Math.min(tokenBonus, 90);
    }

    let extra = TYPE_WEIGHT[candidate.type] || 0;
    if (isRoot) {
      extra += 10;
    } else if (parsed.pathname.length <= 24 && !parsed.search) {
      extra += 3;
    }

    const meta = candidate.meta;
    if (candidate.type === "tab" && meta) {
      if (meta.sameWindow) extra += 6;
      if (typeof meta.lastAccessed === "number" && Number.isFinite(meta.lastAccessed) && meta.lastAccessed > 0) {
        const ageMs = Math.max(0, now - meta.lastAccessed);
        extra += 12 / (1 + ageMs / 3600000);
      }
    } else if (candidate.type === "history" && meta) {
      if (typeof meta.typedCount === "number" && Number.isFinite(meta.typedCount) && meta.typedCount > 0) {
        extra += Math.min(10, Math.log2(1 + meta.typedCount) * 3.5);
      }
      if (typeof meta.visitCount === "number" && Number.isFinite(meta.visitCount) && meta.visitCount > 0) {
        extra += Math.min(6, Math.log2(1 + meta.visitCount) * 2);
      }
      if (typeof meta.lastVisitTime === "number" && Number.isFinite(meta.lastVisitTime) && meta.lastVisitTime > 0) {
        const ageMs = Math.max(0, now - meta.lastVisitTime);
        extra += 6 / (1 + ageMs / 86400000);
      }
    }

    return matchScore + extra;
  }

  /* ---------- permissions API ---------- */

  function parseMatchPattern(pattern) {
    if (typeof pattern !== "string") return null;
    const trimmed = pattern.trim();
    if (!trimmed) return null;
    if (trimmed === "<all_urls>") {
      return { allUrls: true, scheme: "*", host: "*", path: "/*" };
    }
    const match = MATCH_PATTERN_RE.exec(trimmed);
    if (!match) return null;
    return {
      allUrls: false,
      scheme: match[1].toLowerCase(),
      host: match[2].toLowerCase(),
      path: match[3]
    };
  }

  function manifestOriginCovers(declaredPattern, requiredOrigin) {
    if (typeof declaredPattern !== "string" || typeof requiredOrigin !== "string") {
      return false;
    }
    const trimmed = declaredPattern.trim();
    if (!trimmed) return false;
    if (trimmed === requiredOrigin) return true;

    const declared = parseMatchPattern(trimmed);
    const required = parseMatchPattern(requiredOrigin);
    if (!declared || !required) return false;
    if (declared.allUrls) return true;

    if (declared.scheme !== "*" && declared.scheme !== required.scheme) {
      return false;
    }

    if (declared.host !== "*") {
      if (declared.host.startsWith("*.")) {
        const suffix = declared.host.slice(2);
        if (!suffix) return false;
        if (required.host !== suffix && !required.host.endsWith("." + suffix)) {
          return false;
        }
      } else if (declared.host !== required.host) {
        return false;
      }
    }

    if (declared.path === "/*") return true;
    return declared.path === required.path;
  }

  function originListCovers(patterns, requiredOrigin) {
    if (!Array.isArray(patterns)) return false;
    for (let i = 0; i < patterns.length; i++) {
      if (manifestOriginCovers(patterns[i], requiredOrigin)) {
        return true;
      }
    }
    return false;
  }

  function readRuntimeManifest() {
    const ch = getChrome();
    const runtime = ch && ch.runtime;
    if (!runtime || typeof runtime.getManifest !== "function") {
      return { manifest: null, error: null };
    }
    try {
      const manifest = runtime.getManifest();
      return {
        manifest: manifest && typeof manifest === "object" ? manifest : null,
        error: null
      };
    } catch (err) {
      return { manifest: null, error: err };
    }
  }

  function getManifestDeclaration(desc, manifest) {
    if (!manifest || typeof manifest !== "object") {
      return { declared: true, kind: "unknown", missing: null };
    }

    const isMv2 = manifest.manifest_version === 2;
    const optPerms = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : [];
    const reqPerms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    const optHosts = Array.isArray(manifest.optional_host_permissions) ? manifest.optional_host_permissions : [];
    const reqHosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];

    let usedRequired = false;

    if (Array.isArray(desc.permissions)) {
      for (let i = 0; i < desc.permissions.length; i++) {
        const perm = desc.permissions[i];
        if (optPerms.indexOf(perm) !== -1) {
          continue;
        }
        if (reqPerms.indexOf(perm) !== -1) {
          usedRequired = true;
          continue;
        }
        return {
          declared: false,
          kind: "missing",
          missing: "permission: " + perm
        };
      }
    }

    if (Array.isArray(desc.origins)) {
      const optionalOriginPool = isMv2 ? optHosts.concat(optPerms) : optHosts;
      const requiredOriginPool = isMv2 ? reqHosts.concat(reqPerms) : reqHosts;

      for (let i = 0; i < desc.origins.length; i++) {
        const origin = desc.origins[i];
        if (originListCovers(optionalOriginPool, origin)) {
          continue;
        }
        if (originListCovers(requiredOriginPool, origin)) {
          usedRequired = true;
          continue;
        }
        return {
          declared: false,
          kind: "missing",
          missing: "host permission: " + origin
        };
      }
    }

    return {
      declared: true,
      kind: usedRequired ? "required" : "optional",
      missing: null
    };
  }

  function extractErrorMessage(err) {
    if (!err) return "";
    let raw = "";
    if (typeof err === "string") {
      raw = err;
    } else if (typeof err.message === "string") {
      raw = err.message;
    } else {
      try {
        raw = String(err);
      } catch (_) {
        raw = "";
      }
    }
    return cleanText(raw, MAX_TITLE_LEN);
  }

  function classifyPermissionError(err) {
    const detail = extractErrorMessage(err);
    if (detail) {
      if (INVALIDATED_CONTEXT_RE.test(detail)) {
        return { reason: "reload", detail: detail, kind: "invalidated" };
      }
      if (USER_GESTURE_RE.test(detail)) {
        return { reason: "gesture", detail: detail, kind: "gesture" };
      }
      if (MANIFEST_PERMISSION_RE.test(detail)) {
        return { reason: "reload", detail: detail, kind: "manifest" };
      }
      if (API_UNAVAILABLE_RE.test(detail)) {
        return { reason: "unavailable", detail: detail, kind: "unavailable" };
      }
    }
    return { reason: "error", detail: detail, kind: "error" };
  }

  function failAccess(reason, detail) {
    const result = { ok: false, reason: reason };
    if (typeof detail === "string" && detail) {
      result.detail = detail;
    }
    return result;
  }

  function available(source) {
    if (!getPermissionDescriptor(source)) return false;
    if (!getPermissionsApi()) return false;
    if (source === "online") return Boolean(getFetch());
    return true;
  }

  async function granted(source) {
    const desc = getPermissionDescriptor(source);
    if (!desc) return false;
    const perms = getPermissionsApi();
    if (!perms) return false;
    try {
      return Boolean(await callChrome(perms, "contains", desc));
    } catch (_) {
      return false;
    }
  }

  async function changeAccess(source, enabled) {
    const desc = getPermissionDescriptor(source);
    if (!desc) return failAccess("unavailable");
    const enable = Boolean(enabled);

    if (enable) {
      if (!available(source)) return failAccess("unavailable");
      const perms = getPermissionsApi();
      if (!perms) return failAccess("unavailable");

      const runtimeManifest = readRuntimeManifest();
      if (runtimeManifest.error) {
        const classified = classifyPermissionError(runtimeManifest.error);
        return failAccess(classified.reason, classified.detail);
      }

      const decl = getManifestDeclaration(desc, runtimeManifest.manifest);
      if (!decl.declared) {
        const version =
          runtimeManifest.manifest && typeof runtimeManifest.manifest.version === "string"
            ? cleanText(runtimeManifest.manifest.version, 32)
            : "";
        const detail =
          "Active manifest" +
          (version ? " (" + version + ")" : "") +
          " does not declare " +
          decl.missing;
        return failAccess("reload", detail);
      }

      try {
        // Call request directly without awaiting contains first to preserve Chromium user activation.
        const allowed = Boolean(await callChrome(perms, "request", desc));
        return allowed ? { ok: true } : failAccess("denied");
      } catch (err) {
        const classified = classifyPermissionError(err);
        if (decl.kind === "required" && classified.kind === "manifest") {
          try {
            if (Boolean(await callChrome(perms, "contains", desc))) {
              return { ok: true };
            }
          } catch (_) {
            // Fall through to the original classified error.
          }
        }
        return failAccess(classified.reason, classified.detail);
      }
    }

    const perms = getPermissionsApi();
    if (!perms) return { ok: true };

    let currentlyGranted = false;
    try {
      currentlyGranted = Boolean(await callChrome(perms, "contains", desc));
    } catch (err) {
      const classified = classifyPermissionError(err);
      return failAccess(classified.reason, classified.detail);
    }
    if (!currentlyGranted) return { ok: true };

    if (typeof perms.remove !== "function") return failAccess("unavailable");
    try {
      const removed = Boolean(await callChrome(perms, "remove", desc));
      return removed ? { ok: true } : failAccess("error");
    } catch (err) {
      const classified = classifyPermissionError(err);
      return failAccess(classified.reason, classified.detail);
    }
  }

  async function setAccess(source, enabled) {
    const result = await changeAccess(source, enabled);
    return Boolean(result && result.ok);
  }

  /* ---------- data sources ---------- */

  async function getCurrentTabInfo() {
    const ch = getChrome();
    const tabsApi = ch && ch.tabs;
    if (!tabsApi || typeof tabsApi.getCurrent !== "function") {
      return { tabId: null, windowId: null };
    }
    try {
      const current = await callChrome(tabsApi, "getCurrent");
      return {
        tabId: current && isValidId(current.id) ? current.id : null,
        windowId: current && isValidId(current.windowId) ? current.windowId : null
      };
    } catch (_) {
      return { tabId: null, windowId: null };
    }
  }

  function getShortcutCandidates() {
    let rawList = null;
    try {
      if (global && global.Dial && typeof global.Dial.list === "function") {
        rawList = global.Dial.list();
      }
    } catch (_) {
      return [];
    }
    if (!Array.isArray(rawList)) return [];

    const out = [];
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (!entry || typeof entry !== "object") continue;
      const url = normalizeHttpUrl(entry.url);
      if (!url) continue;
      const title = cleanText(entry.title, MAX_TITLE_LEN) || fallbackTitleFromUrl(url);
      out.push({
        type: "shortcut",
        title: title,
        url: url,
        meta: null
      });
    }
    return out;
  }

  async function getTabCandidates(signal) {
    if (signal && signal.aborted) return [];
    if (!(await granted("tabs"))) return [];
    if (signal && signal.aborted) return [];

    const ch = getChrome();
    const tabsApi = ch && ch.tabs;
    if (!tabsApi || typeof tabsApi.query !== "function") return [];

    let current;
    let rawTabs;
    try {
      const pair = await Promise.all([
        getCurrentTabInfo(),
        callChrome(tabsApi, "query", {})
      ]);
      current = pair[0];
      rawTabs = pair[1];
    } catch (_) {
      return [];
    }
    if (!Array.isArray(rawTabs)) return [];

    const out = [];
    for (let i = 0; i < rawTabs.length; i++) {
      const tab = rawTabs[i];
      if (!tab || typeof tab !== "object") continue;
      if (tab.incognito === true || tab.private === true) continue;
      if (!isValidId(tab.id) || !isValidId(tab.windowId)) continue;
      if (current.tabId !== null && tab.id === current.tabId) continue;

      const url = normalizeHttpUrl(tab.url);
      if (!url) continue;
      const title = cleanText(tab.title, MAX_TITLE_LEN) || fallbackTitleFromUrl(url);
      out.push({
        type: "tab",
        title: title,
        url: url,
        tabId: tab.id,
        windowId: tab.windowId,
        meta: {
          sameWindow: current.windowId !== null && tab.windowId === current.windowId,
          lastAccessed: typeof tab.lastAccessed === "number" ? tab.lastAccessed : 0
        }
      });
    }
    return out;
  }

  async function getHistoryCandidates(trimmedQuery, signal) {
    if (signal && signal.aborted) return [];
    if (!(await granted("history"))) return [];
    if (signal && signal.aborted) return [];

    const ch = getChrome();
    const historyApi = ch && ch.history;
    if (!historyApi || typeof historyApi.search !== "function") return [];

    let rawItems;
    try {
      rawItems = await callChrome(historyApi, "search", {
        text: trimmedQuery,
        startTime: 0,
        maxResults: HISTORY_MAX_RESULTS
      });
    } catch (_) {
      return [];
    }
    if (!Array.isArray(rawItems)) return [];

    const out = [];
    for (let i = 0; i < rawItems.length; i++) {
      const entry = rawItems[i];
      if (!entry || typeof entry !== "object") continue;
      const url = normalizeHttpUrl(entry.url);
      if (!url) continue;
      const title = cleanText(entry.title, MAX_TITLE_LEN) || fallbackTitleFromUrl(url);
      out.push({
        type: "history",
        title: title,
        url: url,
        meta: {
          visitCount: typeof entry.visitCount === "number" ? entry.visitCount : 0,
          typedCount: typeof entry.typedCount === "number" ? entry.typedCount : 0,
          lastVisitTime: typeof entry.lastVisitTime === "number" ? entry.lastVisitTime : 0
        }
      });
    }
    return out;
  }

  async function getOnlineCandidates(rawQuery, trimmedQuery, signal) {
    if (signal && signal.aborted) return [];
    if (!canSendOnlineQuery(rawQuery) || !canSendOnlineQuery(trimmedQuery)) return [];
    if (!(await granted("online"))) return [];
    if (signal && signal.aborted) return [];

    const fetchImpl = getFetch();
    if (!fetchImpl) return [];

    const AbortCtrl = getAbortControllerCtor();
    const controller = AbortCtrl ? new AbortCtrl() : null;
    let timerId = null;
    let cancelResolve = null;
    let cancelled = false;

    const cancelPromise = new Promise(function (resolve) {
      cancelResolve = resolve;
    });

    function triggerCancel() {
      if (cancelled) return;
      cancelled = true;
      if (controller) {
        try {
          controller.abort();
        } catch (_) {
          // Ignore abort errors.
        }
      }
      if (cancelResolve) cancelResolve({ __cancelled: true });
    }

    function onCallerAbort() {
      triggerCancel();
    }

    if (signal && typeof signal.addEventListener === "function") {
      if (signal.aborted) {
        triggerCancel();
        return [];
      }
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    timerId = setTimeout(triggerCancel, ONLINE_TIMEOUT_MS);

    function raceCancel(promise) {
      const wrapped = Promise.resolve(promise);
      wrapped.catch(function () {});
      return Promise.race([wrapped, cancelPromise]);
    }

    try {
      const requestUrl = ONLINE_ENDPOINT + "?client=firefox&q=" + encodeURIComponent(trimmedQuery);
      const fetchOptions = {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer"
      };
      if (controller) {
        fetchOptions.signal = controller.signal;
      }

      const response = await raceCancel(fetchImpl(requestUrl, fetchOptions));
      if (cancelled || !response || response.__cancelled || response.ok !== true) {
        return [];
      }
      if (typeof response.json !== "function") {
        return [];
      }

      const data = await raceCancel(response.json());
      if (cancelled || !data || data.__cancelled) {
        return [];
      }
      if (!Array.isArray(data) || !Array.isArray(data[1])) {
        return [];
      }

      const seen = new Set();
      const out = [];
      for (let i = 0; i < data[1].length && out.length < MAX_RESULTS; i++) {
        const suggestion = cleanText(data[1][i], MAX_TITLE_LEN);
        if (!suggestion) continue;
        const key = suggestion.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          type: "online",
          title: suggestion
        });
      }
      return out;
    } catch (_) {
      return [];
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  /* ---------- search & ranking ---------- */

  function toPublicItem(candidate) {
    if (candidate.type === "tab") {
      return {
        type: "tab",
        title: candidate.title,
        url: candidate.url,
        tabId: candidate.tabId,
        windowId: candidate.windowId
      };
    }
    if (candidate.type === "shortcut" || candidate.type === "history") {
      return {
        type: candidate.type,
        title: candidate.title,
        url: candidate.url
      };
    }
    return {
      type: "online",
      title: candidate.title
    };
  }

  function sanitizeLocalItem(entry) {
    if (!entry || typeof entry !== "object") return null;
    const type = entry.type;
    if (type !== "tab" && type !== "shortcut" && type !== "history") {
      return null;
    }
    const url = normalizeHttpUrl(entry.url);
    if (!url) return null;
    const title = cleanText(entry.title, MAX_TITLE_LEN) || fallbackTitleFromUrl(url);
    if (type === "tab") {
      if (!isValidId(entry.tabId) || !isValidId(entry.windowId)) {
        return null;
      }
      return {
        type: "tab",
        title: title,
        url: url,
        tabId: entry.tabId,
        windowId: entry.windowId
      };
    }
    return {
      type: type,
      title: title,
      url: url
    };
  }

  function sanitizeOnlineItem(entry) {
    if (!entry || typeof entry !== "object") return null;
    if (entry.type !== "online") return null;
    const title = cleanText(entry.title, MAX_TITLE_LEN);
    if (!title) return null;
    return {
      type: "online",
      title: title
    };
  }

  function dedupeLocalItems(local) {
    if (!Array.isArray(local)) return [];
    const out = [];
    const indexByUrl = new Map();

    for (let i = 0; i < local.length; i++) {
      const item = sanitizeLocalItem(local[i]);
      if (!item) continue;

      const existingIdx = indexByUrl.get(item.url);
      if (existingIdx === undefined) {
        indexByUrl.set(item.url, out.length);
        out.push(item);
        continue;
      }

      const existing = out[existingIdx];
      const existingWeight = TYPE_WEIGHT[existing.type] || 0;
      const incomingWeight = TYPE_WEIGHT[item.type] || 0;
      if (incomingWeight > existingWeight) {
        out[existingIdx] = item;
      }
    }

    return out;
  }

  function dedupeOnlineItems(online) {
    if (!Array.isArray(online)) return [];
    const out = [];
    const seen = new Set();

    for (let i = 0; i < online.length && out.length < MAX_RESULTS; i++) {
      const item = sanitizeOnlineItem(online[i]);
      if (!item) continue;

      const key = item.title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }

    return out;
  }

  function combine(local, online) {
    const localItems = dedupeLocalItems(local);
    const onlineItems = dedupeOnlineItems(online);

    const reservedLocal = Math.min(localItems.length, RESERVED_LOCAL_SLOTS);
    const maxOnline = MAX_RESULTS - reservedLocal;
    const onlineCount = Math.min(onlineItems.length, maxOnline);
    const localCount = Math.min(localItems.length, MAX_RESULTS - onlineCount);

    return onlineItems.slice(0, onlineCount).concat(localItems.slice(0, localCount));
  }

  async function find(query, options) {
    if (typeof query !== "string") return [];
    const trimmed = cleanText(query, 512);
    if (!trimmed) return [];

    const opts = options && typeof options === "object" ? options : {};
    const signal = opts.signal;
    if (signal && signal.aborted) return [];

    if (opts.onlineOnly === true) {
      if (opts.online !== true) return [];
      const onlineOnlyItems = await getOnlineCandidates(query, trimmed, signal);
      if (signal && signal.aborted) return [];
      return combine([], onlineOnlyItems);
    }

    const shortcutItems = getShortcutCandidates();
    const results = await Promise.all([
      opts.tabs === true ? getTabCandidates(signal) : Promise.resolve([]),
      opts.history === true ? getHistoryCandidates(trimmed, signal) : Promise.resolve([]),
      opts.online === true ? getOnlineCandidates(query, trimmed, signal) : Promise.resolve([])
    ]);

    if (signal && signal.aborted) return [];

    const tabItems = results[0];
    const historyItems = results[1];
    const onlineItems = results[2];

    const lower = trimmed.toLowerCase();
    const queryInfo = {
      raw: trimmed,
      lower: lower,
      tokens: lower.split(" ").filter(Boolean),
      normalizedUrl: normalizeWebUrl(trimmed)
    };
    const now = Date.now();

    // Score and deduplicate URL-bearing candidates, preferring tab > shortcut > history.
    const byUrl = new Map();
    const localSources = [tabItems, shortcutItems, historyItems];
    let order = 0;

    for (let s = 0; s < localSources.length; s++) {
      const list = localSources[s];
      for (let i = 0; i < list.length; i++) {
        const candidate = list[i];
        const score = scoreLocalCandidate(candidate, queryInfo, now);
        if (score < 0) continue;

        const existing = byUrl.get(candidate.url);
        if (!existing) {
          byUrl.set(candidate.url, {
            candidate: candidate,
            score: score,
            order: order++
          });
          continue;
        }

        const existingWeight = TYPE_WEIGHT[existing.candidate.type] || 0;
        const incomingWeight = TYPE_WEIGHT[candidate.type] || 0;
        if (incomingWeight > existingWeight) {
          byUrl.set(candidate.url, {
            candidate: candidate,
            score: Math.max(score, existing.score),
            order: existing.order
          });
        } else if (incomingWeight === existingWeight) {
          if (score > existing.score) {
            byUrl.set(candidate.url, {
              candidate: candidate,
              score: score,
              order: existing.order
            });
          }
        } else {
          // Existing has higher type priority (e.g. tab over shortcut/history).
          // Keep existing item, preserving best match quality boost if relevant.
          if (score > existing.score) {
            existing.score = score;
          }
        }
      }
    }

    const rankedLocal = Array.from(byUrl.values());

    rankedLocal.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      const weightDiff = (TYPE_WEIGHT[b.candidate.type] || 0) - (TYPE_WEIGHT[a.candidate.type] || 0);
      if (weightDiff !== 0) return weightDiff;
      const aLen = (a.candidate.url || a.candidate.title).length;
      const bLen = (b.candidate.url || b.candidate.title).length;
      if (aLen !== bLen) return aLen - bLen;
      return a.order - b.order;
    });

    const localPublic = [];
    for (let i = 0; i < rankedLocal.length && localPublic.length < MAX_RESULTS; i++) {
      localPublic.push(toPublicItem(rankedLocal[i].candidate));
    }

    return combine(localPublic, onlineItems);
  }

  /* ---------- tab switching ---------- */

  async function activateAndFocus(tabId, windowId) {
    const ch = getChrome();
    const tabsApi = ch && ch.tabs;
    if (!tabsApi || typeof tabsApi.update !== "function") return false;

    try {
      await callChrome(tabsApi, "update", tabId, { active: true });
      if (
        isValidId(windowId) &&
        ch &&
        ch.windows &&
        typeof ch.windows.update === "function"
      ) {
        await callChrome(ch.windows, "update", windowId, { focused: true });
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function switchTab(item) {
    if (!item || typeof item !== "object") return false;
    if (item.type !== undefined && item.type !== "tab") return false;
    if (!isValidId(item.tabId)) return false;
    if (item.windowId !== undefined && !isValidId(item.windowId)) return false;

    const expectedUrl = normalizeHttpUrl(item.url);
    if (!expectedUrl) return false;

    if (!(await granted("tabs"))) return false;

    const ch = getChrome();
    const tabsApi = ch && ch.tabs;
    if (!tabsApi || typeof tabsApi.get !== "function" || typeof tabsApi.update !== "function") {
      return false;
    }

    let liveTab;
    try {
      liveTab = await callChrome(tabsApi, "get", item.tabId);
    } catch (_) {
      return false;
    }

    if (!liveTab || typeof liveTab !== "object") return false;
    if (liveTab.id !== item.tabId) return false;
    if (liveTab.incognito === true || liveTab.private === true) return false;

    const liveUrl = normalizeHttpUrl(liveTab.url);
    if (!liveUrl || liveUrl !== expectedUrl) return false;

    const targetWindowId = isValidId(liveTab.windowId)
      ? liveTab.windowId
      : isValidId(item.windowId)
        ? item.windowId
        : null;

    return activateAndFocus(liveTab.id, targetWindowId);
  }

  async function switchExact(url) {
    const targetUrl = normalizeWebUrl(url);
    if (!targetUrl) return false;

    if (!(await granted("tabs"))) return false;

    const ch = getChrome();
    const tabsApi = ch && ch.tabs;
    if (!tabsApi || typeof tabsApi.query !== "function" || typeof tabsApi.update !== "function") {
      return false;
    }

    let current;
    let rawTabs;
    try {
      const pair = await Promise.all([
        getCurrentTabInfo(),
        callChrome(tabsApi, "query", {})
      ]);
      current = pair[0];
      rawTabs = pair[1];
    } catch (_) {
      return false;
    }
    if (!Array.isArray(rawTabs)) return false;

    let best = null;
    for (let i = 0; i < rawTabs.length; i++) {
      const tab = rawTabs[i];
      if (!tab || typeof tab !== "object") continue;
      if (tab.incognito === true || tab.private === true) continue;
      if (!isValidId(tab.id)) continue;
      if (current.tabId !== null && tab.id === current.tabId) continue;

      const tabUrl = normalizeHttpUrl(tab.url);
      if (!tabUrl || tabUrl !== targetUrl) continue;

      if (!best) {
        best = tab;
        continue;
      }

      const bestSameWindow = current.windowId !== null && best.windowId === current.windowId;
      const tabSameWindow = current.windowId !== null && tab.windowId === current.windowId;
      if (tabSameWindow !== bestSameWindow) {
        if (tabSameWindow) best = tab;
        continue;
      }

      const bestAccessed = typeof best.lastAccessed === "number" && Number.isFinite(best.lastAccessed) ? best.lastAccessed : 0;
      const tabAccessed = typeof tab.lastAccessed === "number" && Number.isFinite(tab.lastAccessed) ? tab.lastAccessed : 0;
      if (tabAccessed > bestAccessed) {
        best = tab;
      }
    }

    if (!best) return false;

    if (typeof tabsApi.get === "function") {
      return switchTab({
        type: "tab",
        tabId: best.id,
        windowId: isValidId(best.windowId) ? best.windowId : undefined,
        url: targetUrl
      });
    }

    return activateAndFocus(best.id, isValidId(best.windowId) ? best.windowId : null);
  }

  const api = {
    available: available,
    granted: granted,
    changeAccess: changeAccess,
    setAccess: setAccess,
    combine: combine,
    find: find,
    switchTab: switchTab,
    switchExact: switchExact
  };

  if (global) {
    global.Suggestions = api;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
