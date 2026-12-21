"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SUGGESTIONS_SRC = fs.readFileSync(path.join(__dirname, "..", "suggestions.js"), "utf8");
const MANIFEST_PATH = path.join(__dirname, "..", "manifest.json");
const INITIAL_TIME = Date.UTC(2026, 11, 21, 10, 0, 0);

function plain(value) {
  return structuredClone(value);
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

function createHarness({
  fileMode = false,
  grantedSources = [],
  manifest = undefined,
  requestHandler = null,
  removeHandler = null,
  callbackChrome = false,
  tabs = [],
  currentTab = { id: 1, windowId: 1, url: "chrome://newtab/" },
  history = [],
  shortcuts = [],
  dial = undefined,
  fetchHandler = null,
  includeFetch = true,
  includeHistoryApi = true,
  includeGetTab = true,
  includeWindowsApi = true,
  tabsQueryError = null,
  historySearchError = null,
  tabsUpdateError = null,
  windowsUpdateError = null,
  virtualTimers = false,
  startTime = INITIAL_TIME
} = {}) {
  let now = startTime;
  const grantedPerms = new Set();
  const grantedOrigins = new Set();
  for (const s of grantedSources) {
    if (s === "tabs" || s === "history") grantedPerms.add(s);
    if (s === "online") grantedOrigins.add("https://suggestqueries.google.com/*");
  }

  let liveTabs = tabs.map((t) => ({ ...t }));
  const log = {
    permissionContains: [],
    permissionRequest: [],
    permissionRemove: [],
    tabsQuery: [],
    tabsGet: [],
    tabsUpdate: [],
    tabsRemove: [],
    windowsUpdate: [],
    historySearch: [],
    fetch: [],
    storageAccess: []
  };

  function hasDescriptor(desc) {
    if (!desc || typeof desc !== "object") return false;
    if (Array.isArray(desc.permissions)) {
      for (const p of desc.permissions) {
        if (!grantedPerms.has(p)) return false;
      }
    }
    if (Array.isArray(desc.origins)) {
      for (const o of desc.origins) {
        if (!grantedOrigins.has(o)) return false;
      }
    }
    return true;
  }

  function applyGrant(desc) {
    if (Array.isArray(desc.permissions)) {
      for (const p of desc.permissions) grantedPerms.add(p);
    }
    if (Array.isArray(desc.origins)) {
      for (const o of desc.origins) grantedOrigins.add(o);
    }
  }

  function applyRevoke(desc) {
    if (Array.isArray(desc.permissions)) {
      for (const p of desc.permissions) grantedPerms.delete(p);
    }
    if (Array.isArray(desc.origins)) {
      for (const o of desc.origins) grantedOrigins.delete(o);
    }
  }

  let chromeObj;
  if (!fileMode) {
    const runtime = { id: "test-ext-id", lastError: null };
    if (typeof manifest === "function") {
      runtime.getManifest = manifest;
    } else if (manifest !== undefined) {
      runtime.getManifest = () => plain(manifest);
    }

    const permissions = callbackChrome
      ? {
          contains(desc, cb) {
            log.permissionContains.push(plain(desc));
            runtime.lastError = null;
            cb(hasDescriptor(desc));
          },
          request(desc, cb) {
            log.permissionRequest.push(plain(desc));
            runtime.lastError = null;
            const ok = requestHandler ? requestHandler(desc) : true;
            if (ok) applyGrant(desc);
            cb(Boolean(ok));
          },
          remove(desc, cb) {
            log.permissionRemove.push(plain(desc));
            runtime.lastError = null;
            const ok = removeHandler ? removeHandler(desc) : true;
            if (ok) applyRevoke(desc);
            cb(Boolean(ok));
          }
        }
      : {
          async contains(desc) {
            log.permissionContains.push(plain(desc));
            return hasDescriptor(desc);
          },
          async request(desc) {
            log.permissionRequest.push(plain(desc));
            const ok = requestHandler ? await requestHandler(desc) : true;
            if (ok) applyGrant(desc);
            return Boolean(ok);
          },
          async remove(desc) {
            log.permissionRemove.push(plain(desc));
            const ok = removeHandler ? await removeHandler(desc) : true;
            if (ok) applyRevoke(desc);
            return Boolean(ok);
          }
        };

    const tabsApi = {
      async getCurrent() {
        return currentTab ? { ...currentTab } : undefined;
      },
      async query(queryInfo) {
        log.tabsQuery.push(plain(queryInfo));
        if (tabsQueryError) throw tabsQueryError;
        return liveTabs.map((t) => ({ ...t }));
      },
      async update(tabId, props) {
        log.tabsUpdate.push({ tabId, props: plain(props) });
        if (tabsUpdateError) throw tabsUpdateError;
        const found = liveTabs.find((t) => t.id === tabId);
        if (!found) throw new Error(`No tab with id: ${tabId}`);
        Object.assign(found, props);
        return { ...found };
      },
      async remove(tabId) {
        log.tabsRemove.push(tabId);
        throw new Error("tabs.remove must never be called");
      }
    };

    if (includeGetTab) {
      tabsApi.get = async (tabId) => {
        log.tabsGet.push(tabId);
        const found = liveTabs.find((t) => t.id === tabId);
        if (!found) throw new Error(`No tab with id: ${tabId}`);
        return { ...found };
      };
    }

    chromeObj = {
      runtime,
      permissions,
      tabs: tabsApi
    };

    if (includeWindowsApi) {
      chromeObj.windows = {
        async update(windowId, props) {
          log.windowsUpdate.push({ windowId, props: plain(props) });
          if (windowsUpdateError) throw windowsUpdateError;
          return { id: windowId, ...props };
        }
      };
    }

    if (includeHistoryApi) {
      chromeObj.history = {
        async search(queryObj) {
          log.historySearch.push(plain(queryObj));
          if (historySearchError) throw historySearchError;
          return history.map((h) => ({ ...h }));
        }
      };
    }
  }

  let nextTimerId = 1;
  const timers = new Map();

  const sandbox = {
    URL,
    URLSearchParams,
    AbortController,
    setTimeout: virtualTimers
      ? (fn, delay = 0) => {
          const id = nextTimerId++;
          timers.set(id, { id, fn, fireAt: now + Math.max(0, Number(delay) || 0) });
          return id;
        }
      : setTimeout,
    clearTimeout: virtualTimers
      ? (id) => {
          timers.delete(id);
        }
      : clearTimeout,
    localStorage: {
      getItem(k) {
        log.storageAccess.push(["getItem", k]);
        throw new Error("suggestions.js must never touch localStorage");
      },
      setItem(k, v) {
        log.storageAccess.push(["setItem", k, v]);
        throw new Error("suggestions.js must never touch localStorage");
      },
      removeItem(k) {
        log.storageAccess.push(["removeItem", k]);
        throw new Error("suggestions.js must never touch localStorage");
      }
    }
  };

  if (chromeObj) {
    sandbox.chrome = chromeObj;
  }

  if (dial !== undefined) {
    sandbox.Dial = dial;
  } else {
    sandbox.Dial = {
      list() {
        return shortcuts.map((s) => ({ ...s }));
      }
    };
  }

  if (includeFetch) {
    sandbox.fetch = async (url, options = {}) => {
      log.fetch.push({ url, options });
      if (!fetchHandler) {
        throw new Error(`Unexpected fetch call: ${url}`);
      }
      return fetchHandler(url, options, log.fetch.length);
    };
  }

  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  const VmDate = vm.runInContext("Date", ctx);
  VmDate.now = () => now;
  vm.runInContext(SUGGESTIONS_SRC, ctx, { filename: "suggestions.js" });

  return {
    Suggestions: ctx.window.Suggestions,
    chrome: chromeObj,
    log,
    setTabs(nextTabs) {
      liveTabs = nextTabs.map((t) => ({ ...t }));
    },
    revoke(source) {
      if (source === "tabs" || source === "history") grantedPerms.delete(source);
      if (source === "online") grantedOrigins.delete("https://suggestqueries.google.com/*");
    },
    grant(source) {
      if (source === "tabs" || source === "history") grantedPerms.add(source);
      if (source === "online") grantedOrigins.add("https://suggestqueries.google.com/*");
    },
    advanceTimers(ms) {
      now += ms;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.fireAt <= now) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
    pendingTimerCount() {
      return timers.size;
    }
  };
}

test("manifest.json declares 1.4.x version and optional permissions only", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  assert.match(manifest.version, /^1\.4\.\d+$/);
  assert.deepEqual(manifest.optional_permissions, ["tabs", "history"]);
  assert.deepEqual(manifest.optional_host_permissions, ["https://suggestqueries.google.com/*"]);
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.host_permissions, undefined);
});

test("exposes window.Suggestions exact API", () => {
  const { Suggestions } = createHarness();
  for (const method of ["available", "granted", "changeAccess", "setAccess", "combine", "find", "switchTab", "switchExact"]) {
    assert.equal(typeof Suggestions[method], "function", `missing ${method}`);
  }
  const required = require("../suggestions.js");
  assert.equal(typeof required.changeAccess, "function");
  assert.equal(typeof required.combine, "function");
  assert.equal(typeof required.find, "function");
});

test("file mode degrades safely without chrome APIs and makes no network requests", async () => {
  const { Suggestions, log } = createHarness({
    fileMode: true,
    shortcuts: [
      { title: "GitHub", url: "https://github.com/" },
      { title: "Bad", url: "javascript:alert(1)" }
    ]
  });

  for (const source of ["tabs", "history", "online", "unknown", "", null]) {
    assert.equal(Suggestions.available(source), false);
    assert.equal(await Suggestions.granted(source), false);
    assert.equal(await Suggestions.setAccess(source, true), false);
  }
  assert.equal(await Suggestions.setAccess("tabs", false), true);
  assert.equal(await Suggestions.setAccess("history", false), true);
  assert.equal(await Suggestions.setAccess("online", false), true);
  assert.equal(await Suggestions.setAccess("invalid", false), false);

  const items = plain(
    await Suggestions.find("git", { tabs: true, history: true, online: true })
  );
  assert.deepEqual(items, [{ type: "shortcut", title: "GitHub", url: "https://github.com/" }]);
  assert.equal(log.fetch.length, 0);
  assert.equal(
    await Suggestions.switchTab({
      type: "tab",
      tabId: 2,
      windowId: 1,
      url: "https://github.com/"
    }),
    false
  );
  assert.equal(await Suggestions.switchExact("https://github.com/"), false);
  assert.equal(log.storageAccess.length, 0);
});

test("permissions API: available, granted, setAccess grant/deny/revoke and user gesture preservation", async () => {
  let containsBeforeRequest = 0;
  const { Suggestions, log } = createHarness({
    includeHistoryApi: false, // MV3 optional API is absent before history permission is granted
    requestHandler(desc) {
      containsBeforeRequest = log.permissionContains.length;
      if (desc.permissions && desc.permissions.includes("history")) return false; // user denies history
      return true;
    }
  });

  assert.equal(Suggestions.available("tabs"), true);
  assert.equal(Suggestions.available("history"), true);
  assert.equal(Suggestions.available("online"), true);
  assert.equal(Suggestions.available("bookmarks"), false);
  assert.equal(Suggestions.available("__proto__"), false);

  assert.equal(await Suggestions.granted("tabs"), false);
  assert.equal(await Suggestions.granted("history"), false);
  assert.equal(await Suggestions.granted("online"), false);

  // Clear contains counter, then enable tabs: request must run directly without awaiting contains first.
  log.permissionContains.length = 0;
  assert.equal(await Suggestions.setAccess("tabs", true), true);
  assert.equal(containsBeforeRequest, 0);
  assert.deepEqual(log.permissionRequest[0], { permissions: ["tabs"] });
  assert.equal(await Suggestions.granted("tabs"), true);

  // Denied permission returns false and remains ungranted.
  assert.equal(await Suggestions.setAccess("history", true), false);
  assert.deepEqual(log.permissionRequest[1], { permissions: ["history"] });
  assert.equal(await Suggestions.granted("history"), false);

  // Online uses optional host permission origin.
  assert.equal(await Suggestions.setAccess("online", true), true);
  assert.deepEqual(log.permissionRequest[2], {
    origins: ["https://suggestqueries.google.com/*"]
  });
  assert.equal(await Suggestions.granted("online"), true);

  // Disabling an active permission calls chrome.permissions.remove and returns true.
  assert.equal(await Suggestions.setAccess("tabs", false), true);
  assert.deepEqual(log.permissionRemove[0], { permissions: ["tabs"] });
  assert.equal(await Suggestions.granted("tabs"), false);

  // Disabling an already-revoked permission succeeds cleanly without calling remove.
  assert.equal(await Suggestions.setAccess("tabs", false), true);
  assert.equal(log.permissionRemove.length, 1);

  // Unknown sources always return false.
  assert.equal(await Suggestions.setAccess("bogus", true), false);
  assert.equal(await Suggestions.setAccess("bogus", false), false);
});

test("setAccess returns false if revoking a granted permission fails", async () => {
  const { Suggestions } = createHarness({
    grantedSources: ["tabs"],
    removeHandler: () => false
  });
  assert.equal(await Suggestions.setAccess("tabs", false), false);
  assert.equal(await Suggestions.granted("tabs"), true);
});

test("available('online') is false when fetch is unavailable", () => {
  const { Suggestions } = createHarness({ includeFetch: false });
  assert.equal(Suggestions.available("tabs"), true);
  assert.equal(Suggestions.available("history"), true);
  assert.equal(Suggestions.available("online"), false);
});

test("supports callback-style chrome.permissions and handles lastError defensively", async () => {
  const { Suggestions, chrome } = createHarness({ callbackChrome: true });
  assert.equal(await Suggestions.setAccess("tabs", true), true);
  assert.equal(await Suggestions.granted("tabs"), true);

  chrome.permissions.contains = (_desc, cb) => {
    chrome.runtime.lastError = { message: "Permission API error" };
    cb(true);
  };
  assert.equal(await Suggestions.granted("tabs"), false);
});

test("no external network requests unless online is opted in AND permission is granted", async () => {
  const grantedEnv = createHarness({
    grantedSources: ["online"],
    fetchHandler: () => jsonResponse(["weather", ["weather today"]])
  });

  // Granted but not enabled in options -> no fetch
  assert.deepEqual(plain(await grantedEnv.Suggestions.find("weather", { online: false })), []);
  assert.deepEqual(plain(await grantedEnv.Suggestions.find("weather", {})), []);
  assert.deepEqual(plain(await grantedEnv.Suggestions.find("weather")), []);
  assert.equal(grantedEnv.log.fetch.length, 0);

  // Enabled in options but permission denied -> no fetch
  const deniedEnv = createHarness({
    grantedSources: [],
    fetchHandler: () => jsonResponse(["weather", ["weather today"]])
  });
  assert.deepEqual(plain(await deniedEnv.Suggestions.find("weather", { online: true })), []);
  assert.equal(deniedEnv.log.fetch.length, 0);

  // Blank query -> no fetch even when opted in and granted
  assert.deepEqual(plain(await grantedEnv.Suggestions.find("   ", { online: true })), []);
  assert.equal(grantedEnv.log.fetch.length, 0);
});

test("online suggestions use HTTPS Firefox endpoint with credentials omit and block URL-like/sensitive input", async () => {
  const { Suggestions, log } = createHarness({
    grantedSources: ["online"],
    fetchHandler(url) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get("q");
      return jsonResponse([q, [q + " forecast", q + " radar", q + " forecast", "", 123, null]]);
    }
  });

  const sensitiveInputs = [
    "https://example.com/private?token=123",
    "http://localhost:3000/admin",
    "https://",
    "http:",
    "chrome://settings/passwords",
    "chrome-extension://abcdef/index.html",
    "file:///C:/Users/me/secret.txt",
    "javascript:alert(1)",
    "data:text/html,secret",
    "about:blank",
    "mailto:alice@example.com",
    "alice@example.com",
    "example.com",
    "docs.internal.corp/secret",
    "www.google.com",
    "localhost",
    "localhost:8080",
    "192.168.1.1",
    "[::1]",
    "ping [::1]",
    "//evil.com/path",
    "/etc/passwd",
    "C:\\Users\\me\\secret.txt",
    "open https://private.corp/doc",
    "token=supersecret123",
    "password:hunter2",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0",
    "a".repeat(150)
  ];

  for (const input of sensitiveInputs) {
    const res = plain(await Suggestions.find(input, { online: true }));
    assert.deepEqual(res, [], `should not send or return online for: ${input}`);
  }
  assert.equal(log.fetch.length, 0);

  const safeQueries = ["weather jakarta", "what is react?", "node.js tutorial"];
  for (const q of safeQueries) {
    const res = plain(await Suggestions.find(q, { online: true }));
    assert.deepEqual(res, [
      { type: "online", title: `${q} forecast` },
      { type: "online", title: `${q} radar` }
    ]);
  }
  assert.equal(log.fetch.length, 3);
  assert.equal(
    log.fetch[0].url,
    "https://suggestqueries.google.com/complete/search?client=firefox&q=weather%20jakarta"
  );
  assert.equal(log.fetch[0].options.credentials, "omit");
  assert.equal(log.fetch[0].options.cache, "no-store");
  assert.equal(log.fetch[0].options.referrerPolicy, "no-referrer");
  assert.ok(log.fetch[0].options.signal);
});

test("online suggestions respect timeout and caller AbortSignal while keeping local results on timeout", async () => {
  // 1. Timeout aborts fetch and still returns matching local shortcuts
  const timeoutEnv = createHarness({
    virtualTimers: true,
    grantedSources: ["online"],
    shortcuts: [{ title: "Weather Station", url: "https://weather.example.com/" }],
    fetchHandler(_url, options) {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
  });

  const pending = timeoutEnv.Suggestions.find("weather", { online: true });
  // Wait microtasks so granted() settles and fetch starts
  await new Promise((r) => setImmediate(r));
  assert.equal(timeoutEnv.log.fetch.length, 1);
  assert.equal(timeoutEnv.log.fetch[0].options.signal.aborted, false);

  timeoutEnv.advanceTimers(2600);
  const resAfterTimeout = plain(await pending);
  assert.equal(timeoutEnv.log.fetch[0].options.signal.aborted, true);
  assert.equal(timeoutEnv.pendingTimerCount(), 0);
  assert.deepEqual(resAfterTimeout, [
    { type: "shortcut", title: "Weather Station", url: "https://weather.example.com/" }
  ]);

  // 2. Caller AbortSignal aborts in-flight fetch immediately and resolves []
  const abortEnv = createHarness({
    virtualTimers: true,
    grantedSources: ["online"],
    shortcuts: [{ title: "Weather Station", url: "https://weather.example.com/" }],
    fetchHandler() {
      return new Promise(() => {}); // Never settles on its own
    }
  });

  const ac = new AbortController();
  const pendingAbort = abortEnv.Suggestions.find("weather", { online: true, signal: ac.signal });
  await new Promise((r) => setImmediate(r));
  assert.equal(abortEnv.log.fetch.length, 1);
  ac.abort();

  const resAborted = plain(await pendingAbort);
  assert.equal(abortEnv.log.fetch[0].options.signal.aborted, true);
  assert.equal(abortEnv.pendingTimerCount(), 0);
  assert.deepEqual(resAborted, []);

  // 3. Already-aborted signal makes zero calls
  const preAborted = new AbortController();
  preAborted.abort();
  assert.deepEqual(
    plain(await abortEnv.Suggestions.find("weather", { online: true, signal: preAborted.signal })),
    []
  );
  assert.equal(abortEnv.log.fetch.length, 1);
});

test("tabs filter across windows, skip current/private/non-http(s), and handle revoked permissions", async () => {
  const env = createHarness({
    grantedSources: ["tabs", "history"],
    currentTab: { id: 10, windowId: 1, url: "https://docs.example.com/current" },
    tabs: [
      { id: 10, windowId: 1, title: "Docs Current", url: "https://docs.example.com/current" },
      { id: 11, windowId: 2, title: "Docs Private", url: "https://docs.example.com/secret", incognito: true },
      { id: 12, windowId: 2, title: "Docs Chrome", url: "chrome://docs-settings" },
      { id: 13, windowId: 2, title: "Docs Extension", url: "chrome-extension://abc/docs.html" },
      { id: 14, windowId: 2, title: "Docs File", url: "file:///C:/docs.html" },
      { id: 15, windowId: 2, title: "Docs Creds", url: "https://user:pass@docs.example.com/" },
      { id: 16, windowId: 2, title: "Docs Cross Window", url: "https://docs.example.com/guide", lastAccessed: INITIAL_TIME - 5000 },
      { id: 17, windowId: 3, title: "Guide Title Only", url: "https://other.example.org/docs-api", lastAccessed: INITIAL_TIME - 10000 }
    ],
    shortcuts: [{ title: "Docs Shortcut", url: "https://shortcut.example.com/docs" }]
  });

  const matched = plain(await env.Suggestions.find("docs", { tabs: true }));
  assert.equal(env.log.historySearch.length, 0); // history option not enabled
  assert.deepEqual(
    matched.map((item) => ({ type: item.type, tabId: item.tabId, windowId: item.windowId, url: item.url })),
    [
      { type: "tab", tabId: 16, windowId: 2, url: "https://docs.example.com/guide" },
      { type: "shortcut", tabId: undefined, windowId: undefined, url: "https://shortcut.example.com/docs" },
      { type: "tab", tabId: 17, windowId: 3, url: "https://other.example.org/docs-api" }
    ]
  );

  // Revoke tabs mid-session: tabs.query is not called and shortcuts still return
  env.revoke("tabs");
  const prevQueries = env.log.tabsQuery.length;
  const afterRevoke = plain(await env.Suggestions.find("docs", { tabs: true }));
  assert.equal(env.log.tabsQuery.length, prevQueries);
  assert.deepEqual(afterRevoke, [
    { type: "shortcut", title: "Docs Shortcut", url: "https://shortcut.example.com/docs" }
  ]);
});

test("handles runtime errors when chrome.tabs.query, chrome.history.search, Dial.list, or fetch fail", async () => {
  const env = createHarness({
    grantedSources: ["tabs", "history", "online"],
    tabsQueryError: new Error("tabs revoked"),
    historySearchError: new Error("history revoked"),
    fetchHandler: () => jsonResponse({ bad: true }, { ok: false, status: 500 }),
    dial: {
      list() {
        throw new Error("dial broken");
      }
    }
  });

  const items = plain(
    await env.Suggestions.find("weather", { tabs: true, history: true, online: true })
  );
  assert.deepEqual(items, []);
  assert.equal(env.log.storageAccess.length, 0);
});

test("deduplicates preferring tabs > shortcuts > history, prioritizes online first, and caps at 7 items", async () => {
  const { Suggestions } = createHarness({
    grantedSources: ["tabs", "history", "online"],
    tabs: [
      { id: 2, windowId: 1, title: "GitHub Home", url: "https://GITHUB.COM:443", lastAccessed: INITIAL_TIME - 1000 },
      { id: 3, windowId: 2, title: "GitHub Home Duplicate", url: "https://github.com/", lastAccessed: INITIAL_TIME - 60000 },
      { id: 4, windowId: 2, title: "GitLab Projects", url: "https://gitlab.com/projects", lastAccessed: INITIAL_TIME - 2000 }
    ],
    shortcuts: [
      { title: "GitHub", url: "https://github.com/" }, // dup of tab -> tab wins
      { title: "Git Book", url: "https://git-scm.com/book" },
      { title: "Git Notes", url: "https://notes.example.com/git" }
    ],
    history: [
      { title: "GitHub History", url: "https://github.com/", visitCount: 50, typedCount: 10, lastVisitTime: INITIAL_TIME },
      { title: "Git Book History", url: "https://git-scm.com/book", visitCount: 40, typedCount: 5, lastVisitTime: INITIAL_TIME },
      { title: "Git Reference", url: "https://git-scm.com/docs", visitCount: 20, typedCount: 2, lastVisitTime: INITIAL_TIME - 1000 },
      { title: "Git Cheat Sheet", url: "https://cheat.example.com/git", visitCount: 5, typedCount: 0, lastVisitTime: INITIAL_TIME - 86400000 },
      { title: "Bad History", url: "chrome://history/git", visitCount: 999 }
    ],
    fetchHandler: () =>
      jsonResponse(["git", ["git commit", "git rebase", "git status", "git stash"]])
  });

  // Local-only ranking & deduplication: tabs > shortcuts > history
  const localOnly = plain(await Suggestions.find("git", { tabs: true, history: true }));
  assert.equal(localOnly.length, 6);
  assert.deepEqual(
    localOnly.map((i) => i.type),
    ["tab", "tab", "shortcut", "shortcut", "history", "history"]
  );
  assert.equal(localOnly[0].url, "https://github.com/");
  assert.equal(localOnly[0].tabId, 2);
  assert.equal(localOnly[2].url, "https://git-scm.com/book");

  // Mixed query: Google online first in provider order, remaining slots filled by top deduped local items
  const items = plain(
    await Suggestions.find("git", { tabs: true, history: true, online: true })
  );

  // Max 7 items
  assert.equal(items.length, 7);

  // Exact keys only on each returned item
  for (const item of items) {
    if (item.type === "tab") {
      assert.deepEqual(Object.keys(item).sort(), ["tabId", "title", "type", "url", "windowId"]);
    } else if (item.type === "shortcut" || item.type === "history") {
      assert.deepEqual(Object.keys(item).sort(), ["title", "type", "url"]);
    } else if (item.type === "online") {
      assert.deepEqual(Object.keys(item).sort(), ["title", "type"]);
    } else {
      assert.fail(`unexpected type: ${item.type}`);
    }
  }

  // Online suggestions come first in provider order (4 online)
  assert.deepEqual(
    items.slice(0, 4),
    [
      { type: "online", title: "git commit" },
      { type: "online", title: "git rebase" },
      { type: "online", title: "git status" },
      { type: "online", title: "git stash" }
    ]
  );

  // Remaining 3 slots filled by top local items preserving dedup preference tabs > shortcuts > history
  assert.equal(items[4].type, "tab");
  assert.equal(items[4].url, "https://github.com/");
  assert.equal(items[4].tabId, 2);
  assert.equal(items[5].type, "tab");
  assert.equal(items[5].url, "https://gitlab.com/projects");
  assert.equal(items[5].tabId, 4);
  assert.equal(items[6].type, "shortcut");
  assert.equal(items[6].url, "https://git-scm.com/book");
});

test("ranking prefers exact normalized URL and strong prefix matches over weak substring matches", async () => {
  const { Suggestions } = createHarness({
    grantedSources: ["tabs", "history"],
    tabs: [
      { id: 2, windowId: 1, title: "Random Article", url: "https://blog.example.com/archive/notes-about-vercel" }
    ],
    shortcuts: [
      { title: "Vercel", url: "https://vercel.com/" }
    ],
    history: [
      { title: "Vercel Dashboard", url: "https://vercel.com/dashboard", visitCount: 10, lastVisitTime: INITIAL_TIME }
    ]
  });

  const byWord = plain(await Suggestions.find("vercel", { tabs: true, history: true }));
  assert.equal(byWord[0].type, "shortcut");
  assert.equal(byWord[0].url, "https://vercel.com/");
  assert.equal(byWord[1].type, "history");
  assert.equal(byWord[2].type, "tab");

  // Multi-word matching across title + URL
  const multi = plain(await Suggestions.find("random vercel", { tabs: true, history: true }));
  assert.equal(multi.length, 1);
  assert.equal(multi[0].type, "tab");
  assert.equal(multi[0].tabId, 2);

  // Exact normalized URL match works even with explicit default port
  const exactNorm = plain(await Suggestions.find("https://VERCEL.COM:443", { tabs: true, history: true }));
  assert.equal(exactNorm.length, 1);
  assert.equal(exactNorm[0].type, "shortcut");
  assert.equal(exactNorm[0].url, "https://vercel.com/");
});

test("matches localhost with port cleanly in find and switchExact without sending online request", async () => {
  const env = createHarness({
    grantedSources: ["tabs", "online"],
    tabs: [
      { id: 30, windowId: 2, title: "Local App", url: "http://localhost:3000/" },
      { id: 31, windowId: 2, title: "Local App Settings", url: "http://localhost:3000/settings" }
    ],
    fetchHandler: () => jsonResponse(["localhost:3000", ["should never happen"]])
  });

  const results = plain(await env.Suggestions.find("localhost:3000", { tabs: true, online: true }));
  assert.equal(env.log.fetch.length, 0);
  assert.equal(results.length, 2);
  assert.equal(results[0].tabId, 30); // Exact normalized http://localhost:3000/ ranks first
  assert.equal(results[1].tabId, 31);

  assert.equal(await env.Suggestions.switchExact("localhost:3000"), true);
  assert.deepEqual(env.log.tabsUpdate[0], { tabId: 30, props: { active: true } });
  assert.deepEqual(env.log.windowsUpdate[0], { windowId: 2, props: { focused: true } });
});

test("switchTab validates live tab & URL, focuses live window, rejects stale/mismatched tabs, never closes tabs", async () => {
  const env = createHarness({
    grantedSources: ["tabs"],
    tabs: [
      { id: 20, windowId: 5, title: "Docs", url: "https://example.com/docs" },
      { id: 21, windowId: 6, title: "Private", url: "https://example.com/private", incognito: true }
    ]
  });

  // Valid switch (with case/default-port normalization)
  assert.equal(
    await env.Suggestions.switchTab({
      type: "tab",
      tabId: 20,
      windowId: 1, // stale windowId: live tab moved to window 5
      url: "https://EXAMPLE.COM:443/docs"
    }),
    true
  );
  assert.deepEqual(env.log.tabsUpdate, [{ tabId: 20, props: { active: true } }]);
  assert.deepEqual(env.log.windowsUpdate, [{ windowId: 5, props: { focused: true } }]);
  assert.equal(env.log.tabsRemove.length, 0);

  // Stale URL: tab navigated away after suggestion was generated
  env.setTabs([{ id: 20, windowId: 5, title: "Other", url: "https://example.com/other" }]);
  assert.equal(
    await env.Suggestions.switchTab({
      type: "tab",
      tabId: 20,
      windowId: 5,
      url: "https://example.com/docs"
    }),
    false
  );
  assert.equal(env.log.tabsUpdate.length, 1);
  assert.equal(env.log.windowsUpdate.length, 1);

  // Stale closed tab: tabs.get throws
  env.setTabs([]);
  assert.equal(
    await env.Suggestions.switchTab({
      type: "tab",
      tabId: 20,
      windowId: 5,
      url: "https://example.com/other"
    }),
    false
  );

  // Rejects private/incognito tab
  env.setTabs([{ id: 21, windowId: 6, title: "Private", url: "https://example.com/private", incognito: true }]);
  assert.equal(
    await env.Suggestions.switchTab({
      type: "tab",
      tabId: 21,
      windowId: 6,
      url: "https://example.com/private"
    }),
    false
  );

  // Rejects non-tab item types and unsafe URLs without calling Chrome APIs
  assert.equal(
    await env.Suggestions.switchTab({ type: "history", tabId: 20, windowId: 5, url: "https://example.com/" }),
    false
  );
  assert.equal(
    await env.Suggestions.switchTab({ type: "tab", tabId: 20, windowId: 5, url: "chrome://settings" }),
    false
  );

  // Rejects when tabs permission is revoked
  env.setTabs([{ id: 20, windowId: 5, title: "Docs", url: "https://example.com/docs" }]);
  env.revoke("tabs");
  assert.equal(
    await env.Suggestions.switchTab({
      type: "tab",
      tabId: 20,
      windowId: 5,
      url: "https://example.com/docs"
    }),
    false
  );
  assert.equal(env.log.tabsRemove.length, 0);
});

test("switchExact switches only on exact normalized URL when tabs permission is granted", async () => {
  const env = createHarness({
    grantedSources: ["tabs"],
    currentTab: { id: 1, windowId: 1, url: "https://current.example.com/" },
    tabs: [
      { id: 1, windowId: 1, title: "Current", url: "https://current.example.com/" },
      { id: 2, windowId: 2, title: "Private", url: "https://secret.example.com/", incognito: true },
      { id: 3, windowId: 2, title: "Example Older", url: "https://example.com/", lastAccessed: INITIAL_TIME - 5000 },
      { id: 4, windowId: 1, title: "Example CurrentWin", url: "https://example.com/", lastAccessed: INITIAL_TIME - 9000 },
      { id: 5, windowId: 3, title: "Subpage", url: "https://example.com/docs?tab=1" },
      { id: 6, windowId: 3, title: "HTTP Only", url: "http://plain.example.com/" }
    ]
  });

  // Exact normalized URL matches (prefers current window tab id 4 over window 2 tab id 3)
  assert.equal(await env.Suggestions.switchExact("https://EXAMPLE.COM:443"), true);
  assert.deepEqual(env.log.tabsUpdate[0], { tabId: 4, props: { active: true } });
  assert.deepEqual(env.log.windowsUpdate[0], { windowId: 1, props: { focused: true } });

  // Bare domain normalizes to https://example.com/
  assert.equal(await env.Suggestions.switchExact("example.com"), true);

  // Non-exact URLs must NOT switch
  assert.equal(await env.Suggestions.switchExact("https://example.com/docs"), false);
  assert.equal(await env.Suggestions.switchExact("https://example.com/docs?tab=2"), false);
  assert.equal(await env.Suggestions.switchExact("https://example.com/docs?tab=1#top"), false);
  assert.equal(await env.Suggestions.switchExact("https://plain.example.com/"), false); // protocol mismatch
  assert.equal(await env.Suggestions.switchExact("https://current.example.com/"), false); // skip current tab
  assert.equal(await env.Suggestions.switchExact("https://secret.example.com/"), false); // skip incognito
  assert.equal(await env.Suggestions.switchExact("not a url"), false);
  assert.equal(await env.Suggestions.switchExact("chrome://settings"), false);
  assert.equal(await env.Suggestions.switchExact("javascript:alert(1)"), false);

  // Exact query match works
  assert.equal(await env.Suggestions.switchExact("https://example.com/docs?tab=1"), true);
  assert.deepEqual(env.log.tabsUpdate.at(-1), { tabId: 5, props: { active: true } });
  assert.deepEqual(env.log.windowsUpdate.at(-1), { windowId: 3, props: { focused: true } });

  // Revoked tabs permission -> returns false without querying tabs
  env.revoke("tabs");
  const prevQueries = env.log.tabsQuery.length;
  assert.equal(await env.Suggestions.switchExact("https://example.com/"), false);
  assert.equal(env.log.tabsQuery.length, prevQueries);
  assert.equal(env.log.tabsRemove.length, 0);
  assert.equal(env.log.storageAccess.length, 0);
});

test("changeAccess succeeds with fresh 1.4.0 manifest and invokes request synchronously in user gesture", async () => {
  const diskManifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  let inSyncStack = false;
  const syncObservations = [];

  const { Suggestions, log } = createHarness({
    manifest: diskManifest,
    requestHandler(desc) {
      syncObservations.push({
        desc: plain(desc),
        sync: inSyncStack,
        containsCount: log.permissionContains.length
      });
      return true;
    }
  });

  inSyncStack = true;
  const onlinePromise = Suggestions.changeAccess("online", true);
  inSyncStack = false;
  assert.deepEqual(plain(await onlinePromise), { ok: true });

  inSyncStack = true;
  const tabsPromise = Suggestions.setAccess("tabs", true);
  inSyncStack = false;
  assert.equal(await tabsPromise, true);

  inSyncStack = true;
  const historyPromise = Suggestions.changeAccess("history", true);
  inSyncStack = false;
  assert.deepEqual(plain(await historyPromise), { ok: true });

  assert.deepEqual(syncObservations, [
    { desc: { origins: ["https://suggestqueries.google.com/*"] }, sync: true, containsCount: 0 },
    { desc: { permissions: ["tabs"] }, sync: true, containsCount: 0 },
    { desc: { permissions: ["history"] }, sync: true, containsCount: 0 }
  ]);

  assert.deepEqual(plain(await Suggestions.changeAccess("online", false)), { ok: true });
  assert.equal(await Suggestions.granted("online"), false);
  // Disabling an already-revoked permission succeeds cleanly without removing again
  const prevRemoves = log.permissionRemove.length;
  assert.deepEqual(plain(await Suggestions.changeAccess("online", false)), { ok: true });
  assert.equal(log.permissionRemove.length, prevRemoves);
});

test("changeAccess detects stale active manifest (1.3.1 / missing optional declarations) before requesting", async () => {
  const stale131Manifest = {
    manifest_version: 3,
    name: "Homebrowser",
    version: "1.3.1",
    chrome_url_overrides: { newtab: "index.html" }
  };

  const staleEnv = createHarness({ manifest: stale131Manifest });
  for (const source of ["online", "tabs", "history"]) {
    const res = plain(await staleEnv.Suggestions.changeAccess(source, true));
    assert.equal(res.ok, false);
    assert.equal(res.reason, "reload");
    assert.match(res.detail, /1\.3\.1/);
    assert.equal(await staleEnv.Suggestions.setAccess(source, true), false);
  }
  assert.equal(staleEnv.log.permissionRequest.length, 0);
  // Disabling on a stale manifest when not granted still succeeds cleanly
  assert.deepEqual(plain(await staleEnv.Suggestions.changeAccess("online", false)), { ok: true });

  // Partial manifest: optional_permissions present, optional_host_permissions missing
  const partialEnv = createHarness({
    manifest: {
      manifest_version: 3,
      version: "1.4.0",
      optional_permissions: ["tabs", "history"]
    }
  });
  assert.deepEqual(plain(await partialEnv.Suggestions.changeAccess("tabs", true)), { ok: true });
  const missingHost = plain(await partialEnv.Suggestions.changeAccess("online", true));
  assert.equal(missingHost.ok, false);
  assert.equal(missingHost.reason, "reload");
  assert.match(missingHost.detail, /suggestqueries\.google\.com/);
  assert.equal(partialEnv.log.permissionRequest.length, 1);

  // MV3 manifest putting host origin in optional_permissions instead of optional_host_permissions
  const misplacedMv3Env = createHarness({
    manifest: {
      manifest_version: 3,
      optional_permissions: ["tabs", "history", "https://suggestqueries.google.com/*"]
    }
  });
  const misplacedRes = plain(await misplacedMv3Env.Suggestions.changeAccess("online", true));
  assert.equal(misplacedRes.ok, false);
  assert.equal(misplacedRes.reason, "reload");
  assert.equal(misplacedMv3Env.log.permissionRequest.length, 0);

  // Non-covering host patterns do not satisfy https://suggestqueries.google.com/*
  for (const pattern of [
    "http://suggestqueries.google.com/*",
    "https://example.com/*",
    "https://suggestqueries.google.com/complete/*"
  ]) {
    const badHostEnv = createHarness({
      manifest: {
        manifest_version: 3,
        optional_host_permissions: [pattern]
      }
    });
    const res = plain(await badHostEnv.Suggestions.changeAccess("online", true));
    assert.equal(res.ok, false, `expected reload for ${pattern}`);
    assert.equal(res.reason, "reload", `expected reload for ${pattern}`);
    assert.equal(badHostEnv.log.permissionRequest.length, 0);
  }

  // getManifest() throwing invalidated extension context returns reload without requesting
  const invalidatedManifestEnv = createHarness({
    manifest() {
      throw new Error("Extension context invalidated.");
    }
  });
  const invRes = plain(await invalidatedManifestEnv.Suggestions.changeAccess("online", true));
  assert.deepEqual(invRes, {
    ok: false,
    reason: "reload",
    detail: "Extension context invalidated."
  });
  assert.equal(invalidatedManifestEnv.log.permissionRequest.length, 0);
});

test("changeAccess distinguishes user denial from runtime errors, manifest errors, and invalidated context", async () => {
  // 1. Genuine user denial (Promise mode)
  const denyEnv = createHarness({
    requestHandler: () => false
  });
  const denyRes = plain(await denyEnv.Suggestions.changeAccess("online", true));
  assert.deepEqual(denyRes, { ok: false, reason: "denied" });
  assert.equal(await denyEnv.Suggestions.setAccess("online", true), false);

  // 2. Genuine user denial (callback mode without lastError)
  const cbDenyEnv = createHarness({
    callbackChrome: true,
    requestHandler: () => false
  });
  assert.deepEqual(plain(await cbDenyEnv.Suggestions.changeAccess("online", true)), {
    ok: false,
    reason: "denied"
  });

  // 3. Promise rejection errors
  const rejectionCases = [
    ["Only permissions specified in the manifest may be requested.", "reload"],
    ["Optional permissions must be listed in extension manifest.", "reload"],
    ["Permission 'tabs' is not declared in optional_permissions", "reload"],
    ["Permissions not declared", "reload"],
    ["Extension context invalidated.", "reload"],
    ["Internal permission store failure", "error"]
  ];

  for (const [message, expectedReason] of rejectionCases) {
    const env = createHarness({
      requestHandler() {
        throw new Error(message);
      }
    });
    const res = plain(await env.Suggestions.changeAccess("online", true));
    assert.deepEqual(res, { ok: false, reason: expectedReason, detail: message });
    assert.equal(await env.Suggestions.setAccess("online", true), false);
  }

  // 4. Callback runtime.lastError takes precedence over callback boolean value
  const cbEnv = createHarness({ callbackChrome: true });
  for (const [message, expectedReason, cbValue] of [
    ["Only permissions specified in the manifest may be requested.", "reload", false],
    ["Extension context invalidated.", "reload", true],
    ["Permission API error", "error", false]
  ]) {
    cbEnv.chrome.permissions.request = (_desc, cb) => {
      cbEnv.chrome.runtime.lastError = { message };
      cb(cbValue);
    };
    const res = plain(await cbEnv.Suggestions.changeAccess("online", true));
    assert.deepEqual(res, { ok: false, reason: expectedReason, detail: message });
  }

  // 5. Synchronous throw from chrome.permissions.request
  const syncThrowEnv = createHarness();
  syncThrowEnv.chrome.permissions.request = () => {
    throw new Error("Extension context invalidated.");
  };
  assert.deepEqual(plain(await syncThrowEnv.Suggestions.changeAccess("tabs", true)), {
    ok: false,
    reason: "reload",
    detail: "Extension context invalidated."
  });

  // 6. Revoke failure modes: false return, required permission error, invalidated context, missing remove
  const failRevokeEnv = createHarness({
    grantedSources: ["tabs"],
    removeHandler: () => false
  });
  assert.deepEqual(plain(await failRevokeEnv.Suggestions.changeAccess("tabs", false)), {
    ok: false,
    reason: "error"
  });

  const requiredRevokeEnv = createHarness({
    grantedSources: ["tabs"],
    removeHandler() {
      throw new Error("You cannot remove required permissions.");
    }
  });
  assert.deepEqual(plain(await requiredRevokeEnv.Suggestions.changeAccess("tabs", false)), {
    ok: false,
    reason: "error",
    detail: "You cannot remove required permissions."
  });

  const invRevokeEnv = createHarness({
    grantedSources: ["tabs"],
    removeHandler() {
      throw new Error("Extension context invalidated.");
    }
  });
  assert.deepEqual(plain(await invRevokeEnv.Suggestions.changeAccess("tabs", false)), {
    ok: false,
    reason: "reload",
    detail: "Extension context invalidated."
  });

  const invContainsEnv = createHarness({ grantedSources: ["tabs"] });
  invContainsEnv.chrome.permissions.contains = async () => {
    throw new Error("Extension context invalidated.");
  };
  assert.deepEqual(plain(await invContainsEnv.Suggestions.changeAccess("tabs", false)), {
    ok: false,
    reason: "reload",
    detail: "Extension context invalidated."
  });

  const noRemoveEnv = createHarness({ grantedSources: ["tabs"] });
  delete noRemoveEnv.chrome.permissions.remove;
  assert.deepEqual(plain(await noRemoveEnv.Suggestions.changeAccess("tabs", false)), {
    ok: false,
    reason: "unavailable"
  });
});

test("changeAccess classifies missing user gesture errors in both Promise and callback modes", async () => {
  const gestureMessages = [
    "This function must be called during a user gesture",
    "Must request in user gesture",
    "permissions.request may only be called from a user input handler"
  ];

  for (const message of gestureMessages) {
    const promiseEnv = createHarness({
      requestHandler() {
        throw new Error(message);
      }
    });
    assert.deepEqual(plain(await promiseEnv.Suggestions.changeAccess("online", true)), {
      ok: false,
      reason: "gesture",
      detail: message
    });
    assert.equal(await promiseEnv.Suggestions.setAccess("online", true), false);

    const cbEnv = createHarness({ callbackChrome: true });
    cbEnv.chrome.permissions.request = (_desc, cb) => {
      cbEnv.chrome.runtime.lastError = { message };
      cb(false);
    };
    assert.deepEqual(plain(await cbEnv.Suggestions.changeAccess("tabs", true)), {
      ok: false,
      reason: "gesture",
      detail: message
    });
  }
});

test("changeAccess stays compatible with required permissions in test fixtures without working around denials", async () => {
  const requiredManifest = {
    manifest_version: 3,
    version: "1.4.0",
    permissions: ["tabs", "history"],
    host_permissions: ["https://suggestqueries.google.com/*"]
  };

  // 1. Required permissions where chrome.permissions.request resolves true directly
  const directEnv = createHarness({
    manifest: requiredManifest,
    grantedSources: ["tabs", "history", "online"]
  });
  assert.deepEqual(plain(await directEnv.Suggestions.changeAccess("tabs", true)), { ok: true });
  assert.deepEqual(plain(await directEnv.Suggestions.changeAccess("history", true)), { ok: true });
  assert.deepEqual(plain(await directEnv.Suggestions.changeAccess("online", true)), { ok: true });
  assert.equal(directEnv.log.permissionContains.length, 0);
  assert.equal(directEnv.log.permissionRequest.length, 3);

  // 2. Required permissions where Chromium rejects request as non-optional while contains is already true
  const strictReqEnv = createHarness({
    manifest: requiredManifest,
    grantedSources: ["tabs", "online"],
    requestHandler() {
      throw new Error("Optional permissions must be listed in extension manifest.");
    }
  });
  assert.deepEqual(plain(await strictReqEnv.Suggestions.changeAccess("tabs", true)), { ok: true });
  assert.equal(await strictReqEnv.Suggestions.setAccess("online", true), true);
  // If required permission is NOT actually granted (contains === false), still fails with reload
  const ungrantedReq = plain(await strictReqEnv.Suggestions.changeAccess("history", true));
  assert.equal(ungrantedReq.ok, false);
  assert.equal(ungrantedReq.reason, "reload");

  // 3. Never work around user denial or missing gesture even when manifest lists required permissions
  const deniedReqEnv = createHarness({
    manifest: requiredManifest,
    grantedSources: ["online"],
    requestHandler: () => false
  });
  assert.deepEqual(plain(await deniedReqEnv.Suggestions.changeAccess("online", true)), {
    ok: false,
    reason: "denied"
  });
  assert.equal(deniedReqEnv.log.permissionContains.length, 0);

  const gestureReqEnv = createHarness({
    manifest: requiredManifest,
    grantedSources: ["tabs"],
    requestHandler() {
      throw new Error("This function must be called during a user gesture");
    }
  });
  assert.deepEqual(plain(await gestureReqEnv.Suggestions.changeAccess("tabs", true)), {
    ok: false,
    reason: "gesture",
    detail: "This function must be called during a user gesture"
  });
  assert.equal(gestureReqEnv.log.permissionContains.length, 0);

  // 4. Covering wildcard host patterns in test fixtures also pass manifest validation
  for (const pattern of ["https://*.google.com/*", "<all_urls>"]) {
    const wildcardEnv = createHarness({
      manifest: {
        manifest_version: 3,
        host_permissions: [pattern]
      }
    });
    assert.deepEqual(plain(await wildcardEnv.Suggestions.changeAccess("online", true)), {
      ok: true
    });
  }
});

test("changeAccess returns unavailable for unknown sources, file mode, or missing fetch", async () => {
  const fileEnv = createHarness({ fileMode: true });
  for (const source of ["tabs", "history", "online", "bogus", "", null]) {
    assert.deepEqual(plain(await fileEnv.Suggestions.changeAccess(source, true)), {
      ok: false,
      reason: "unavailable"
    });
  }
  assert.deepEqual(plain(await fileEnv.Suggestions.changeAccess("tabs", false)), { ok: true });
  assert.deepEqual(plain(await fileEnv.Suggestions.changeAccess("bogus", false)), {
    ok: false,
    reason: "unavailable"
  });

  const noFetchEnv = createHarness({ includeFetch: false });
  assert.deepEqual(plain(await noFetchEnv.Suggestions.changeAccess("online", true)), {
    ok: false,
    reason: "unavailable"
  });
  assert.deepEqual(plain(await noFetchEnv.Suggestions.changeAccess("tabs", true)), { ok: true });
});

test("combine prioritizes online first, reserves up to 2 local slots, fills rest up to 7, and keeps all 7 local when offline", () => {
  const { Suggestions, log } = createHarness({ fileMode: true });

  const local8 = Array.from({ length: 8 }, (_, i) => ({
    type: "history",
    title: `History ${i + 1}`,
    url: `https://history.example.com/item-${i + 1}`
  }));
  const online7 = Array.from({ length: 7 }, (_, i) => ({
    type: "online",
    title: `google query ${i + 1}`
  }));

  // 1. Full local/history (8 items) + full online (7 items) -> 5 online first + top 2 local
  const fullMixed = plain(Suggestions.combine(local8, online7));
  assert.equal(fullMixed.length, 7);
  assert.deepEqual(
    fullMixed.map((x) => `${x.type}:${x.title}`),
    [
      "online:google query 1",
      "online:google query 2",
      "online:google query 3",
      "online:google query 4",
      "online:google query 5",
      "history:History 1",
      "history:History 2"
    ]
  );

  // 2. Fewer online (3) + full local (8) -> 3 online first + top 4 local filling up to 7
  const fewerOnline = plain(Suggestions.combine(local8, online7.slice(0, 3)));
  assert.deepEqual(
    fewerOnline.map((x) => `${x.type}:${x.title}`),
    [
      "online:google query 1",
      "online:google query 2",
      "online:google query 3",
      "history:History 1",
      "history:History 2",
      "history:History 3",
      "history:History 4"
    ]
  );

  // 3. Only 1 local item + full online (7) -> 6 online + 1 local (only 1 slot reserved)
  const singleLocal = plain(Suggestions.combine(local8.slice(0, 1), online7));
  assert.equal(singleLocal.length, 7);
  assert.deepEqual(
    singleLocal.map((x) => `${x.type}:${x.title}`),
    [
      "online:google query 1",
      "online:google query 2",
      "online:google query 3",
      "online:google query 4",
      "online:google query 5",
      "online:google query 6",
      "history:History 1"
    ]
  );

  // 4. No local + full online -> all 7 online in provider order
  const onlineOnly = plain(Suggestions.combine([], online7));
  assert.equal(onlineOnly.length, 7);
  assert.deepEqual(
    onlineOnly.map((x) => x.title),
    online7.map((x) => x.title)
  );

  // 5. No online / fallback -> keeps all 7 local items in existing order
  for (const emptyOnline of [[], null, undefined]) {
    const localOnly = plain(Suggestions.combine(local8, emptyOnline));
    assert.equal(localOnly.length, 7);
    assert.deepEqual(
      localOnly.map((x) => x.title),
      ["History 1", "History 2", "History 3", "History 4", "History 5", "History 6", "History 7"]
    );
  }

  // 6. Small counts combined without padding
  const small = plain(Suggestions.combine(local8.slice(0, 2), online7.slice(0, 2)));
  assert.deepEqual(
    small.map((x) => `${x.type}:${x.title}`),
    ["online:google query 1", "online:google query 2", "history:History 1", "history:History 2"]
  );

  assert.deepEqual(plain(Suggestions.combine(null, undefined)), []);
  assert.equal(log.storageAccess.length, 0);
});

test("combine deduplicates online case-insensitively, preserves tabs > shortcuts > history, and sanitizes untrusted input", () => {
  const { Suggestions } = createHarness({ fileMode: true });

  const rawLocal = [
    { type: "history", title: "GitHub History", url: "https://github.com/", extra: "strip-me" },
    { type: "shortcut", title: "Git Docs", url: "https://git-scm.com/docs" },
    { type: "tab", title: "GitHub\x00\nTab  ", url: "https://GITHUB.COM:443", tabId: 9, windowId: 2, meta: { secret: 1 } },
    { type: "tab", title: "GitHub Duplicate Lower Rank", url: "https://github.com/", tabId: 10, windowId: 3 },
    { type: "history", title: "Git Docs History", url: "https://git-scm.com/docs" },
    { type: "shortcut", title: "Evil JS", url: "javascript:alert(1)" },
    { type: "tab", title: "Chrome Tab", url: "chrome://settings", tabId: 1, windowId: 1 },
    { type: "tab", title: "Bad Tab ID", url: "https://valid.example.com/", tabId: -1, windowId: 1 },
    { type: "history", title: "Creds", url: "https://user:pass@example.com/" },
    { type: "online", title: "Wrong Bucket" },
    { type: "__proto__", title: "Proto", url: "https://proto.example.com/" },
    null,
    "not-an-object",
    { type: "history", title: "   \x00\x1f  ", url: "https://www.fallback.example.org/guide" },
    { type: "history", title: "L".repeat(260), url: "https://long.example.com/" }
  ];

  const rawOnline = [
    { type: "online", title: "  Git\x00  Commit \n", url: "javascript:alert(1)", extra: 1 },
    { type: "online", title: "git commit" },
    { type: "online", title: "GIT   COMMIT" },
    { type: "online", title: "   \x00\x7f  " },
    { type: "online", title: 123 },
    { type: "tab", title: "Tab In Online", url: "https://example.com/", tabId: 1, windowId: 1 },
    "raw-string-ignored",
    null,
    { type: "online", title: "Git Status" },
    { type: "online", title: "git status" },
    { type: "online", title: "O".repeat(250) }
  ];

  const localSnapshot = structuredClone(rawLocal);
  const onlineSnapshot = structuredClone(rawOnline);

  const combined = plain(Suggestions.combine(rawLocal, rawOnline));

  // Inputs are never mutated (pure function)
  assert.deepEqual(rawLocal, localSnapshot);
  assert.deepEqual(rawOnline, onlineSnapshot);

  // 3 unique valid online items first, then 4 valid deduped local items (total 7)
  assert.equal(combined.length, 7);
  assert.deepEqual(combined[0], { type: "online", title: "Git Commit" });
  assert.deepEqual(combined[1], { type: "online", title: "Git Status" });
  assert.deepEqual(combined[2], { type: "online", title: "O".repeat(200) });

  // Local slot 0 upgraded from history -> tab (id 9) while keeping slot 0 order ahead of Git Docs shortcut
  assert.deepEqual(combined[3], {
    type: "tab",
    title: "GitHub Tab",
    url: "https://github.com/",
    tabId: 9,
    windowId: 2
  });
  assert.deepEqual(combined[4], {
    type: "shortcut",
    title: "Git Docs",
    url: "https://git-scm.com/docs"
  });
  assert.deepEqual(combined[5], {
    type: "history",
    title: "fallback.example.org/guide",
    url: "https://www.fallback.example.org/guide"
  });
  assert.deepEqual(combined[6], {
    type: "history",
    title: "L".repeat(200),
    url: "https://long.example.com/"
  });

  // Deduping duplicate local URLs happens before reserving slots (2 dups -> 1 unique local -> 6 online + 1 local)
  const dupLocals = [
    { type: "history", title: "GitHub H", url: "https://github.com/" },
    { type: "tab", title: "GitHub T", url: "https://github.com/", tabId: 4, windowId: 1 }
  ];
  const sevenOnline = Array.from({ length: 7 }, (_, i) => ({ type: "online", title: `q ${i + 1}` }));
  const dedupBeforeReserve = plain(Suggestions.combine(dupLocals, sevenOnline));
  assert.equal(dedupBeforeReserve.length, 7);
  assert.equal(dedupBeforeReserve.filter((x) => x.type === "online").length, 6);
  assert.deepEqual(dedupBeforeReserve[6], {
    type: "tab",
    title: "GitHub T",
    url: "https://github.com/",
    tabId: 4,
    windowId: 1
  });
});

test("find with onlineOnly skips shortcuts, tabs, and history while keeping permission, privacy, and abort guards", async () => {
  let dialCalls = 0;
  const env = createHarness({
    virtualTimers: true,
    grantedSources: ["tabs", "history", "online"],
    tabs: [{ id: 5, windowId: 1, title: "Weather Tab", url: "https://weather.example.com/" }],
    history: [{ title: "Weather History", url: "https://history.example.com/weather", visitCount: 50 }],
    dial: {
      list() {
        dialCalls++;
        return [{ title: "Weather Shortcut", url: "https://shortcut.example.com/weather" }];
      }
    },
    fetchHandler(url, options) {
      const q = new URL(url).searchParams.get("q");
      if (q === "slow query") {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return jsonResponse([
        q,
        ["Weather Today", "weather today", "weather radar", "weather hourly", "weather map", "weather wind", "weather rain", "weather uv", "weather extra"]
      ]);
    }
  });

  // 1. onlineOnly: true skips shortcuts, tabs, and history even if tabs/history flags are true
  const onlineRes = plain(
    await env.Suggestions.find("weather", { tabs: true, history: true, online: true, onlineOnly: true })
  );
  assert.equal(dialCalls, 0);
  assert.equal(env.log.tabsQuery.length, 0);
  assert.equal(env.log.historySearch.length, 0);
  assert.equal(env.log.fetch.length, 1);
  assert.deepEqual(onlineRes, [
    { type: "online", title: "Weather Today" },
    { type: "online", title: "weather radar" },
    { type: "online", title: "weather hourly" },
    { type: "online", title: "weather map" },
    { type: "online", title: "weather wind" },
    { type: "online", title: "weather rain" },
    { type: "online", title: "weather uv" }
  ]);

  // 2. Requires online: true opt-in (never fetches if online is omitted or false)
  assert.deepEqual(plain(await env.Suggestions.find("weather", { onlineOnly: true })), []);
  assert.deepEqual(plain(await env.Suggestions.find("weather", { online: false, onlineOnly: true })), []);
  assert.equal(env.log.fetch.length, 1);
  assert.equal(dialCalls, 0);

  // 3. Privacy guard blocks URLs/sensitive queries
  assert.deepEqual(
    plain(await env.Suggestions.find("https://private.example.com/secret", { online: true, onlineOnly: true })),
    []
  );
  assert.deepEqual(
    plain(await env.Suggestions.find("password=secret", { online: true, onlineOnly: true })),
    []
  );
  assert.equal(env.log.fetch.length, 1);

  // 4. Caller AbortSignal cancels in-flight onlineOnly request and pre-aborted makes no calls
  const ac = new AbortController();
  const pendingAbort = env.Suggestions.find("slow query", {
    online: true,
    onlineOnly: true,
    signal: ac.signal
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(env.log.fetch.length, 2);
  ac.abort();
  assert.deepEqual(plain(await pendingAbort), []);
  assert.equal(env.log.fetch[1].options.signal.aborted, true);
  assert.equal(env.pendingTimerCount(), 0);

  const preAborted = new AbortController();
  preAborted.abort();
  assert.deepEqual(
    plain(await env.Suggestions.find("weather", { online: true, onlineOnly: true, signal: preAborted.signal })),
    []
  );
  assert.equal(env.log.fetch.length, 2);

  // 5. Timeout cancels in-flight onlineOnly request cleanly
  const pendingTimeout = env.Suggestions.find("slow query", { online: true, onlineOnly: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(env.log.fetch.length, 3);
  env.advanceTimers(2600);
  assert.deepEqual(plain(await pendingTimeout), []);
  assert.equal(env.log.fetch[2].options.signal.aborted, true);
  assert.equal(env.pendingTimerCount(), 0);

  // 6. Permission check still enforced
  env.revoke("online");
  assert.deepEqual(plain(await env.Suggestions.find("weather", { online: true, onlineOnly: true })), []);
  assert.equal(env.log.fetch.length, 3);
  assert.equal(dialCalls, 0);
});

test("find prioritizes online before full history, preserves tabs, matches two-phase combine, and handles disabled/fallback", async () => {
  const historyEntries = Array.from({ length: 8 }, (_, i) => ({
    title: `React Guide ${i + 1}`,
    url: `https://history.example.com/react-${i + 1}`,
    visitCount: 50 - i * 5,
    typedCount: 5,
    lastVisitTime: INITIAL_TIME - i * 60000
  }));

  let onlineMode = "full";
  const env = createHarness({
    virtualTimers: true,
    grantedSources: ["tabs", "history", "online"],
    tabs: [
      { id: 11, windowId: 1, title: "React Docs Open Tab", url: "https://react.dev/", lastAccessed: INITIAL_TIME - 1000 },
      { id: 12, windowId: 1, title: "React Hooks Open Tab", url: "https://react.dev/reference/react", lastAccessed: INITIAL_TIME - 2000 }
    ],
    history: historyEntries,
    fetchHandler(_url, options) {
      if (onlineMode === "full") {
        return jsonResponse([
          "react",
          ["react docs", "react router", "react hooks", "react query", "react native", "react tutorial", "react context"]
        ]);
      }
      if (onlineMode === "few") {
        return jsonResponse(["react", ["react docs", "react hooks"]]);
      }
      if (onlineMode === "empty") {
        return jsonResponse(["react", []]);
      }
      if (onlineMode === "error") {
        return jsonResponse({ error: true }, { ok: false, status: 503 });
      }
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new Error("timeout")));
      });
    }
  });

  // 1. Full history (8 matching history entries) + online enabled -> 5 online first, then top 2 history
  const fullHistoryMixed = plain(
    await env.Suggestions.find("react", { tabs: false, history: true, online: true })
  );
  assert.equal(fullHistoryMixed.length, 7);
  assert.deepEqual(
    fullHistoryMixed.slice(0, 5),
    [
      { type: "online", title: "react docs" },
      { type: "online", title: "react router" },
      { type: "online", title: "react hooks" },
      { type: "online", title: "react query" },
      { type: "online", title: "react native" }
    ]
  );
  assert.equal(fullHistoryMixed[5].type, "history");
  assert.equal(fullHistoryMixed[5].title, "React Guide 1");
  assert.equal(fullHistoryMixed[6].type, "history");
  assert.equal(fullHistoryMixed[6].title, "React Guide 2");

  // 2. Preserving tabs when both history (8) and online (7) are full -> 5 online first, then 2 open tabs reserved
  const withTabs = plain(
    await env.Suggestions.find("react", { tabs: true, history: true, online: true })
  );
  assert.equal(withTabs.length, 7);
  assert.deepEqual(
    withTabs.slice(0, 5).map((x) => x.title),
    ["react docs", "react router", "react hooks", "react query", "react native"]
  );
  assert.deepEqual(
    withTabs.slice(5).map((x) => ({ type: x.type, tabId: x.tabId, url: x.url })),
    [
      { type: "tab", tabId: 11, url: "https://react.dev/" },
      { type: "tab", tabId: 12, url: "https://react.dev/reference/react" }
    ]
  );

  // 3. Two-phase async flow (local + onlineOnly -> combine) matches single-call find(mixed) identically
  const localPhase = plain(await env.Suggestions.find("react", { tabs: true, history: true }));
  const onlinePhase = plain(await env.Suggestions.find("react", { online: true, onlineOnly: true }));
  assert.deepEqual(plain(env.Suggestions.combine(localPhase, onlinePhase)), withTabs);

  // 4. Fewer online (2) fills remaining 5 slots with top local hits (2 tabs + 3 history)
  onlineMode = "few";
  const fewMixed = plain(
    await env.Suggestions.find("react", { tabs: true, history: true, online: true })
  );
  assert.equal(fewMixed.length, 7);
  assert.deepEqual(
    fewMixed.map((x) => x.type),
    ["online", "online", "tab", "tab", "history", "history", "history"]
  );
  assert.deepEqual(fewMixed.slice(0, 2).map((x) => x.title), ["react docs", "react hooks"]);

  // 5. Disabled online keeps all 7 local/history hits and makes zero network requests
  const fetchesBeforeDisabled = env.log.fetch.length;
  const disabledOnline = plain(
    await env.Suggestions.find("react", { tabs: false, history: true, online: false })
  );
  assert.equal(env.log.fetch.length, fetchesBeforeDisabled);
  assert.equal(disabledOnline.length, 7);
  assert.ok(disabledOnline.every((x) => x.type === "history"));
  assert.equal(disabledOnline[0].title, "React Guide 1");
  assert.equal(disabledOnline[6].title, "React Guide 7");

  // 6. Fallbacks: empty online, HTTP error, timeout, and revoked online permission all keep all 7 local items
  for (const mode of ["empty", "error"]) {
    onlineMode = mode;
    const res = plain(await env.Suggestions.find("react", { tabs: false, history: true, online: true }));
    assert.equal(res.length, 7, `expected 7 local results for fallback mode ${mode}`);
    assert.ok(res.every((x) => x.type === "history"));
  }

  onlineMode = "timeout";
  const pendingFallback = env.Suggestions.find("react", { tabs: false, history: true, online: true });
  await new Promise((r) => setImmediate(r));
  env.advanceTimers(2600);
  const timeoutFallback = plain(await pendingFallback);
  assert.equal(timeoutFallback.length, 7);
  assert.ok(timeoutFallback.every((x) => x.type === "history"));
  assert.equal(env.pendingTimerCount(), 0);

  onlineMode = "full";
  env.revoke("online");
  const revokedFallback = plain(
    await env.Suggestions.find("react", { tabs: false, history: true, online: true })
  );
  assert.equal(revokedFallback.length, 7);
  assert.ok(revokedFallback.every((x) => x.type === "history"));
});
