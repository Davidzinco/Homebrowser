"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const PLANNER_PATH = path.join(__dirname, "..", "planner.js");
const NAV_PATH = path.join(__dirname, "..", "navigation.js");
const PLANNER_SRC = fs.readFileSync(PLANNER_PATH, "utf8");
const NAV_SRC = fs.readFileSync(NAV_PATH, "utf8");

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeMemoryStorage(initial) {
  const map = new Map();
  if (initial !== undefined) {
    map.set("homebrowser.planner.v1", typeof initial === "string" ? initial : JSON.stringify(initial));
  }
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

function loadBrowserPlanner(options = {}) {
  const windowObj = {
    document: {},
    localStorage: "localStorage" in options ? options.localStorage : makeMemoryStorage(),
  };
  if (options.chrome !== undefined) windowObj.chrome = options.chrome;
  if (options.open !== undefined) windowObj.open = options.open;
  const sandbox = { window: windowObj, URL };
  if (options.Date) sandbox.Date = options.Date;
  if (options.loadNav !== false) {
    vm.runInNewContext(NAV_SRC, sandbox);
  }
  vm.runInNewContext(PLANNER_SRC, sandbox);
  return { Planner: windowObj.Planner, window: windowObj };
}

test("CommonJS export matches expected API and storage key", () => {
  const Planner = require("../planner.js");
  assert.equal(Planner.key, "homebrowser.planner.v1");
  for (const name of ["read", "save", "today", "daysUntil", "month", "openWorkspace"]) {
    assert.equal(typeof Planner[name], "function");
  }
});

test("exposes window.Planner in classic browser script and fails closed without HomeNavigation", () => {
  const { Planner } = loadBrowserPlanner();
  assert.equal(Planner.key, "homebrowser.planner.v1");
  assert.equal(Planner.save("later", [{ title: "Example", url: "example.com" }]), true);
  assert.deepEqual(plain(Planner.read().later), [{ title: "Example", url: "https://example.com/" }]);

  const noNav = loadBrowserPlanner({ loadNav: false });
  assert.equal(noNav.Planner.save("later", [{ title: "Example", url: "https://example.com/" }]), true);
  assert.deepEqual(plain(noNav.Planner.read().later), []);
});

test("read() returns clean defaults when storage is absent or malformed", () => {
  const empty = { focus: [], later: [], workspace: [], countdown: null, events: {} };

  assert.deepEqual(plain(loadBrowserPlanner({ localStorage: null }).Planner.read()), empty);
  assert.deepEqual(plain(loadBrowserPlanner({ localStorage: makeMemoryStorage() }).Planner.read()), empty);
  for (const bad of ["{not json", "null", "[]", '"str"', "123", "true"]) {
    assert.deepEqual(plain(loadBrowserPlanner({ localStorage: makeMemoryStorage(bad) }).Planner.read()), empty);
  }

  const throwingStorage = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("SecurityError"); },
  };
  assert.deepEqual(plain(loadBrowserPlanner({ localStorage: throwingStorage }).Planner.read()), empty);
});

test("focus enforces max 3, manual reset (keeps done items), strict booleans, and text bounds", () => {
  const longEmoji = "😀".repeat(200);
  const { Planner } = loadBrowserPlanner({
    localStorage: makeMemoryStorage({
      focus: [
        { text: "  Ship   MVP  ", done: true },
        { text: "", done: false },
        { text: "   \t\n ", done: true },
        { text: 123, done: false },
        null,
        { text: "Review PR", done: "false" },
        { text: longEmoji, done: 1 },
        { text: "Fourth item should drop", done: false },
      ],
    }),
  });

  const focus = Planner.read().focus;
  assert.equal(focus.length, 3);
  assert.deepEqual(plain(focus[0]), { text: "Ship MVP", done: true });
  assert.deepEqual(plain(focus[1]), { text: "Review PR", done: false });
  assert.equal(focus[2].done, false);
  assert.equal(Array.from(focus[2].text).length, 160);
  assert.equal(focus[2].text, "😀".repeat(160));
});

test("later enforces max 30, HomeNavigation.webUrl validation, dedupe, hostname fallback, and title bounds", () => {
  const items = [
    { title: "  Example   Docs ", url: "example.com" },
    { title: "Duplicate normalized", url: "https://EXAMPLE.COM/" },
    { title: "JS", url: "javascript:alert(1)" },
    { title: "Data", url: "data:text/html,<h1>x</h1>" },
    { title: "File", url: "file:///etc/passwd" },
    { title: "Chrome", url: "chrome://settings" },
    { title: "Creds", url: "https://user:pass@example.com" },
    { title: "ProtoRel", url: "//evil.com" },
    { title: "TooLong", url: "https://example.com/" + "a".repeat(2100) },
    { title: "   ", url: "https://www.mozilla.org/docs" },
    { title: "x".repeat(200), url: "http://localhost:3000/app" },
  ];
  for (let i = 0; i < 35; i++) {
    items.push({ title: `Site ${i}`, url: `https://site${i}.example.com` });
  }

  const { Planner } = loadBrowserPlanner({ localStorage: makeMemoryStorage({ later: items }) });
  const later = Planner.read().later;
  assert.equal(later.length, 30);
  assert.deepEqual(plain(later[0]), { title: "Example Docs", url: "https://example.com/" });
  assert.deepEqual(plain(later[1]), { title: "mozilla.org", url: "https://www.mozilla.org/docs" });
  assert.deepEqual(plain(later[2]), { title: "x".repeat(120), url: "http://localhost:3000/app" });
  assert.equal(later[3].url, "https://site0.example.com/");
  assert.equal(later[29].url, "https://site26.example.com/");
});

test("workspace enforces max 8, 1-10 deduped safe URLs each, and drops empty titles or empty url lists", () => {
  const manyUrls = [];
  for (let i = 0; i < 15; i++) {
    manyUrls.push(`https://w${i}.example.com`);
  }
  const raw = [
    { title: "", urls: ["https://a.example.com"] },
    { title: "BadOnly", urls: ["javascript:alert(1)", "file:///a", "not a url"] },
    { title: "NotArray", urls: "https://a.example.com" },
    {
      title: "  Dev   Stack  ",
      urls: ["example.com", "https://example.com/", "javascript:x", ...manyUrls],
    },
    { title: "t".repeat(120), urls: ["https://single.example.com"] },
  ];
  for (let i = 0; i < 10; i++) {
    raw.push({ title: `WS ${i}`, urls: [`https://ws${i}.example.com`] });
  }

  const { Planner } = loadBrowserPlanner({ localStorage: makeMemoryStorage({ workspace: raw }) });
  const workspace = Planner.read().workspace;
  assert.equal(workspace.length, 8);
  assert.equal(workspace[0].title, "Dev Stack");
  assert.equal(workspace[0].urls.length, 10);
  assert.equal(workspace[0].urls[0], "https://example.com/");
  assert.equal(workspace[0].urls[1], "https://w0.example.com/");
  assert.equal(workspace[0].urls[9], "https://w8.example.com/");
  assert.equal(workspace[1].title, "t".repeat(80));
  assert.deepEqual(plain(workspace[1].urls), ["https://single.example.com/"]);
  assert.equal(workspace[7].title, "WS 5");
});

test("countdown validates title bounds and real calendar dates including leap years", () => {
  const invalid = [
    null,
    [],
    "2026-12-31",
    { title: "   ", date: "2026-12-31" },
    { title: "Bad", date: "2026-02-29" },
    { title: "Bad", date: "2026-04-31" },
    { title: "Bad", date: "2026-13-01" },
    { title: "Bad", date: "2026-00-10" },
    { title: "Bad", date: "2026-01-00" },
    { title: "Bad", date: "1900-02-29" },
    { title: "Bad", date: "0000-01-01" },
    { title: "Bad", date: "2026-1-5" },
    { title: "Bad", date: "2026-12-31T00:00:00Z" },
  ];
  for (const cd of invalid) {
    const { Planner } = loadBrowserPlanner({ localStorage: makeMemoryStorage({ countdown: cd }) });
    assert.equal(Planner.read().countdown, null, `expected null for ${JSON.stringify(cd)}`);
  }

  const leap2024 = loadBrowserPlanner({
    localStorage: makeMemoryStorage({ countdown: { title: "a".repeat(100), date: "2024-02-29" } }),
  }).Planner.read().countdown;
  assert.deepEqual(plain(leap2024), { title: "a".repeat(80), date: "2024-02-29" });

  const leap2000 = loadBrowserPlanner({
    localStorage: makeMemoryStorage({ countdown: { title: " Y2K  Leap ", date: "2000-02-29" } }),
  }).Planner.read().countdown;
  assert.deepEqual(plain(leap2000), { title: "Y2K Leap", date: "2000-02-29" });
});

test("events validates date keys, skips malformed/proto keys, bounds text, and caps at 500", () => {
  const rawEvents = Object.create(null);
  rawEvents["2026-12-25"] = "  Holiday   Dinner  ";
  rawEvents["2026-02-29"] = "Invalid leap day";
  rawEvents["2026-12-26"] = "   ";
  rawEvents["2026-12-27"] = 42;
  rawEvents["__proto__"] = "pollute";
  rawEvents["constructor"] = "bad";
  rawEvents["toString"] = "bad";
  rawEvents["2027-01-01"] = "e".repeat(150);

  const { Planner } = loadBrowserPlanner({ localStorage: makeMemoryStorage({ events: rawEvents }) });
  const events = Planner.read().events;
  assert.deepEqual(plain(events), {
    "2026-12-25": "Holiday Dinner",
    "2027-01-01": "e".repeat(120),
  });
  assert.equal(Object.hasOwn(events, "__proto__"), false);
  assert.equal(Object.hasOwn(events, "constructor"), false);

  const many = {};
  const cursor = new Date(Date.UTC(2025, 0, 1));
  for (let i = 0; i < 520; i++) {
    const key = cursor.toISOString().slice(0, 10);
    many[key] = `Event ${i}`;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const capped = loadBrowserPlanner({ localStorage: makeMemoryStorage({ events: many }) }).Planner.read().events;
  assert.equal(Object.keys(capped).length, 500);
});

test("save() updates only the requested key, handles errors, and repairs corrupt JSON", () => {
  const storage = makeMemoryStorage({
    focus: [{ text: "Keep me", done: false }],
    later: [{ title: "Keep link", url: "https://keep.example.com/" }],
    workspace: [{ title: "Keep ws", urls: ["https://ws.example.com/"] }],
    countdown: { title: "Launch", date: "2027-01-10" },
    events: { "2027-01-10": "Launch day" },
  });
  const { Planner } = loadBrowserPlanner({ localStorage: storage });

  assert.equal(Planner.save("focus", [{ text: "New task", done: true }]), true);
  assert.deepEqual(plain(Planner.read()), {
    focus: [{ text: "New task", done: true }],
    later: [{ title: "Keep link", url: "https://keep.example.com/" }],
    workspace: [{ title: "Keep ws", urls: ["https://ws.example.com/"] }],
    countdown: { title: "Launch", date: "2027-01-10" },
    events: { "2027-01-10": "Launch day" },
  });

  assert.equal(Planner.save("countdown", null), true);
  assert.equal(Planner.read().countdown, null);

  const beforeBadKey = storage.getItem(Planner.key);
  for (const badKey of ["workspaces", "__proto__", "constructor", "toString", "", null, 123]) {
    assert.equal(Planner.save(badKey, []), false);
  }
  assert.equal(storage.getItem(Planner.key), beforeBadKey);

  // Repairs corrupt JSON cleanly when saving a valid key.
  const corruptStorage = makeMemoryStorage("{broken");
  const repaired = loadBrowserPlanner({ localStorage: corruptStorage }).Planner;
  assert.equal(repaired.save("events", { "2026-12-21": "Fixed" }), true);
  assert.deepEqual(plain(repaired.read().events), { "2026-12-21": "Fixed" });

  // Returns false when storage is unavailable or throws on getItem/setItem.
  assert.equal(loadBrowserPlanner({ localStorage: null }).Planner.save("focus", []), false);
  const quotaStorage = {
    getItem() { return null; },
    setItem() { throw new Error("QuotaExceededError"); },
  };
  assert.equal(loadBrowserPlanner({ localStorage: quotaStorage }).Planner.save("focus", []), false);
  const getFailStorage = {
    getItem() { throw new Error("ReadError"); },
    setItem() { throw new Error("Should not be called"); },
  };
  assert.equal(loadBrowserPlanner({ localStorage: getFailStorage }).Planner.save("focus", []), false);
});

test("today() and daysUntil() return local ISO day and DST-safe signed integer deltas", () => {
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(2026, 2, 7, 12, 0, 0);
      } else {
        super(...args);
      }
    }
    static now() {
      return new RealDate(2026, 2, 7, 12, 0, 0).getTime();
    }
  }
  const { Planner } = loadBrowserPlanner({ Date: FixedDate });
  assert.equal(Planner.today(), "2026-03-07");
  assert.equal(Planner.daysUntil("2026-03-07"), 0);
  assert.equal(Planner.daysUntil("2026-03-09"), 2);
  assert.equal(Planner.daysUntil("2026-03-06"), -1);
  assert.equal(Planner.daysUntil("2026-02-29"), null);
  assert.equal(Planner.daysUntil("not-a-date"), null);

  // Verify across real America/New_York spring-forward (2026-03-08) and fall-back (2026-11-01) DST boundaries.
  const out = execFileSync(
    process.execPath,
    [
      "-e",
      `
      const RealDate = Date;
      let fixed = new RealDate(2026, 2, 7, 23, 30, 0);
      global.Date = class extends RealDate {
        constructor(...args) { if (args.length === 0) super(fixed.getTime()); else super(...args); }
        static now() { return fixed.getTime(); }
      };
      const P = require(${JSON.stringify(PLANNER_PATH)});
      const spring = [P.today(), P.daysUntil("2026-03-08"), P.daysUntil("2026-03-09")];
      fixed = new RealDate(2026, 9, 31, 23, 30, 0);
      const fall = [P.today(), P.daysUntil("2026-11-01"), P.daysUntil("2026-11-02")];
      console.log(JSON.stringify({ spring, fall }));
      `,
    ],
    { env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8" }
  );
  assert.deepEqual(JSON.parse(out), {
    spring: ["2026-03-07", 1, 2],
    fall: ["2026-10-31", 1, 2],
  });
});

test("month() builds Monday-first whole-week grids with null padding", () => {
  const { Planner } = loadBrowserPlanner();

  // February 2021 starts on Monday and has 28 days -> exact 4 weeks, no nulls.
  const feb2021 = Planner.month(2021, 1);
  assert.equal(feb2021.length, 28);
  assert.equal(feb2021[0], "2021-02-01");
  assert.equal(feb2021[27], "2021-02-28");
  assert.equal(feb2021.includes(null), false);

  // February 2024 starts on Thursday (index 3), leap year 29 days -> 35 cells (3 lead, 3 trail).
  const feb2024 = Planner.month(2024, 1);
  assert.equal(feb2024.length, 35);
  assert.deepEqual(plain(feb2024.slice(0, 4)), [null, null, null, "2024-02-01"]);
  assert.deepEqual(plain(feb2024.slice(31)), ["2024-02-29", null, null, null]);

  // March 2026 starts on Sunday (index 6), 31 days -> 42 cells (6 lead, 5 trail).
  const mar2026 = Planner.month(2026, 2);
  assert.equal(mar2026.length, 42);
  assert.deepEqual(plain(mar2026.slice(0, 7)), [null, null, null, null, null, null, "2026-03-01"]);
  assert.deepEqual(plain(mar2026.slice(36)), ["2026-03-31", null, null, null, null, null]);

  // Invalid inputs return empty array.
  assert.deepEqual(plain(Planner.month(2026, -1)), []);
  assert.deepEqual(plain(Planner.month(2026, 12)), []);
  assert.deepEqual(plain(Planner.month(0, 0)), []);
  assert.deepEqual(plain(Planner.month(2026.5, 0)), []);
});

test("openWorkspace() uses chrome.tabs.create with active:false, validates/dedupes/caps, and counts successes", async () => {
  const calls = [];
  const chrome = {
    runtime: {},
    tabs: {
      create(opts) {
        calls.push(opts);
        if (opts.url === "https://fail-async.example.com/") {
          return Promise.reject(new Error("Tab error"));
        }
        if (opts.url === "https://fail-sync.example.com/") {
          throw new Error("Sync error");
        }
        if (opts.url === "https://last-error.example.com/") {
          chrome.runtime.lastError = { message: "Failed" };
          return undefined;
        }
        delete chrome.runtime.lastError;
        return Promise.resolve({ id: calls.length });
      },
    },
  };
  let fallbackUsed = false;
  const { Planner } = loadBrowserPlanner({
    chrome,
    open() { fallbackUsed = true; },
  });

  const urls = [
    "example.com",
    "https://example.com/",
    "javascript:alert(1)",
    "https://fail-async.example.com/",
    "https://fail-sync.example.com/",
    "https://last-error.example.com/",
  ];
  for (let i = 0; i < 10; i++) urls.push(`https://extra${i}.example.com`);

  const count = await Planner.openWorkspace(urls);
  assert.equal(fallbackUsed, false);
  assert.equal(calls.length, 10);
  assert.ok(calls.every((c) => c.active === false));
  assert.equal(calls[0].url, "https://example.com/");
  assert.equal(count, 7); // 10 attempted - 3 failures
});

test("openWorkspace() falls back safely to window.open in file mode", async () => {
  const opened = [];
  const ctx = loadBrowserPlanner({
    open(url, target, features) {
      assert.equal(this, ctx.window);
      opened.push({ url, target, features });
      if (url === "https://throw.example.com/") throw new Error("Blocked");
      if (url === "https://false.example.com/") return false;
      return null; // Matches standard browser return value when noopener is specified.
    },
  });

  const count = await ctx.Planner.openWorkspace([
    "example.com",
    "javascript:alert(1)",
    "https://throw.example.com/",
    "https://false.example.com/",
    "https://ok.example.com/",
  ]);

  assert.equal(count, 2);
  assert.deepEqual(opened, [
    { url: "https://example.com/", target: "_blank", features: "noopener,noreferrer" },
    { url: "https://throw.example.com/", target: "_blank", features: "noopener,noreferrer" },
    { url: "https://false.example.com/", target: "_blank", features: "noopener,noreferrer" },
    { url: "https://ok.example.com/", target: "_blank", features: "noopener,noreferrer" },
  ]);

  // No chrome.tabs and no window.open returns 0 safely.
  const none = loadBrowserPlanner();
  assert.equal(await none.Planner.openWorkspace(["https://example.com/"]), 0);
  assert.equal(await none.Planner.openWorkspace(null), 0);
});
