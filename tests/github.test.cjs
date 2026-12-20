"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const GITHUB_SOURCE = fs.readFileSync(path.join(__dirname, "..", "github.js"), "utf8");
const CACHE_TTL_MS = 20 * 60 * 1000;
const INITIAL_TIME = Date.UTC(2026, 3, 15, 12, 0, 0);

function plain(value) {
  return structuredClone(value);
}

function createLocalStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(index) {
      const keys = Array.from(store.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() {
      return body;
    },
  };
}

function loadGitHub({ handler, storage, startTime = INITIAL_TIME } = {}) {
  const calls = [];
  let now = startTime;
  const activeStorage = storage === undefined ? createLocalStorage() : storage;

  const sandbox = {
    URL,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (!handler) {
        throw new Error(`Unexpected fetch call: ${url}`);
      }
      return handler(url, options, calls.length);
    },
  };
  if (activeStorage !== null) {
    sandbox.localStorage = activeStorage;
  }
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  const VmDate = vm.runInContext("Date", ctx);
  VmDate.now = () => now;
  vm.runInContext(GITHUB_SOURCE, ctx, { filename: "github.js" });

  return {
    GitHubData: ctx.window.GitHubData,
    calls,
    storage: activeStorage,
    advanceTime(ms) {
      now += ms;
    },
  };
}

function makeReposPayload() {
  return [
    {
      name: "secret",
      html_url: "https://github.com/octocat/secret",
      language: "Rust",
      stargazers_count: 99,
      private: true,
    },
    {
      name: "alpha",
      html_url: "https://github.com/octocat/alpha",
      language: "JavaScript",
      stargazers_count: 12,
      private: false,
    },
    {
      name: "beta",
      html_url: "https://github.com/octocat/beta",
      language: null,
      stargazers_count: 0,
      private: false,
    },
    {
      name: "gamma",
      html_url: "https://github.com/octocat/gamma",
      language: "TypeScript",
      stargazers_count: 42,
      private: false,
    },
    {
      name: "delta",
      html_url: "https://github.com/octocat/delta",
      language: "Go",
      stargazers_count: 7,
      private: false,
    },
  ];
}

function makeContributionsPayload(total = 18) {
  return {
    total: { lastYear: total },
    contributions: [
      { date: "2026-04-03", count: 5, level: 2 },
      { date: "2026-04-01", count: 0, level: 0 },
      { date: "2026-04-02", count: 13, level: 4 },
    ],
  };
}

const EXPECTED_REPOS = [
  { name: "alpha", url: "https://github.com/octocat/alpha", language: "JavaScript", stars: 12 },
  { name: "beta", url: "https://github.com/octocat/beta", language: null, stars: 0 },
  { name: "gamma", url: "https://github.com/octocat/gamma", language: "TypeScript", stars: 42 },
];

const EXPECTED_CONTRIBUTIONS = {
  total: 18,
  days: [
    { date: "2026-04-01", count: 0, level: 0 },
    { date: "2026-04-02", count: 13, level: 4 },
    { date: "2026-04-03", count: 5, level: 2 },
  ],
};

test("exposes window.GitHubData async API", () => {
  const { GitHubData } = loadGitHub();
  assert.equal(typeof GitHubData, "object");
  assert.equal(typeof GitHubData.repos, "function");
  assert.equal(typeof GitHubData.contributions, "function");
});

test("rejects invalid usernames without calling fetch", async () => {
  const { GitHubData, calls } = loadGitHub();
  const invalid = [
    "",
    "   ",
    "-octo",
    "octo-",
    "octo--cat",
    "octo/cat",
    "octo cat",
    "user?x=1",
    "a".repeat(40),
    null,
    undefined,
    42,
  ];
  for (const bad of invalid) {
    await assert.rejects(GitHubData.repos(bad), /username/i);
    await assert.rejects(GitHubData.contributions(bad), /username/i);
  }
  assert.equal(calls.length, 0);
});

test("repos trims username, requests 3 recent owned public repos, and maps fields", async () => {
  const { GitHubData, calls } = loadGitHub({
    handler(url) {
      const parsed = new URL(url);
      assert.equal(parsed.origin + parsed.pathname, "https://api.github.com/users/octocat/repos");
      assert.equal(parsed.searchParams.get("type"), "owner");
      assert.equal(parsed.searchParams.get("sort"), "pushed");
      assert.equal(parsed.searchParams.get("direction"), "desc");
      return jsonResponse(makeReposPayload());
    },
  });

  const result = plain(await GitHubData.repos("  octocat  "));
  assert.deepEqual(result, EXPECTED_REPOS);
  assert.equal(calls.length, 1);
});

test("contributions returns total and chronologically sorted days", async () => {
  const { GitHubData, calls } = loadGitHub({
    handler(url) {
      assert.equal(url, "https://github-contributions-api.jogruber.de/v4/octocat?y=last");
      return jsonResponse(makeContributionsPayload());
    },
  });

  const result = plain(await GitHubData.contributions("octocat"));
  assert.deepEqual(result, EXPECTED_CONTRIBUTIONS);
  assert.equal(calls.length, 1);
});

test("caches case-insensitively, bypasses on force=true, and expires after TTL", async () => {
  let repoCalls = 0;
  let contribCalls = 0;
  const { GitHubData, calls, advanceTime } = loadGitHub({
    handler(url) {
      if (url.startsWith("https://api.github.com/users/")) {
        repoCalls += 1;
        return jsonResponse([
          {
            name: `repo-${repoCalls}`,
            html_url: `https://github.com/octocat/repo-${repoCalls}`,
            language: "JS",
            stargazers_count: repoCalls,
          },
        ]);
      }
      if (url.startsWith("https://github-contributions-api.jogruber.de/v4/")) {
        contribCalls += 1;
        return jsonResponse(makeContributionsPayload(contribCalls));
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const r1 = plain(await GitHubData.repos("octocat"));
  const r2 = plain(await GitHubData.repos("  OctoCat "));
  const c1 = plain(await GitHubData.contributions("octocat"));
  const c2 = plain(await GitHubData.contributions("  OCTOCAT  "));
  assert.deepEqual(r2, r1);
  assert.deepEqual(c2, c1);
  assert.equal(calls.length, 2);

  const rForced = plain(await GitHubData.repos("octocat", true));
  const cForced = plain(await GitHubData.contributions("octocat", true));
  assert.equal(rForced[0].name, "repo-2");
  assert.equal(cForced.total, 2);
  assert.deepEqual(plain(await GitHubData.repos("octocat")), rForced);
  assert.deepEqual(plain(await GitHubData.contributions("octocat")), cForced);
  assert.equal(calls.length, 4);

  advanceTime(CACHE_TTL_MS + 1);
  const rExpired = plain(await GitHubData.repos("octocat"));
  const cExpired = plain(await GitHubData.contributions("octocat"));
  assert.equal(rExpired[0].name, "repo-3");
  assert.equal(cExpired.total, 3);
  assert.equal(calls.length, 6);
});

test("persists in localStorage, recovers from corrupt entries, and falls back to memory", async () => {
  const storage = createLocalStorage();
  const first = loadGitHub({
    storage,
    handler(url) {
      return url.includes("jogruber")
        ? jsonResponse(makeContributionsPayload())
        : jsonResponse(makeReposPayload());
    },
  });
  await first.GitHubData.repos("octocat");
  await first.GitHubData.contributions("octocat");
  assert.equal(first.calls.length, 2);

  const second = loadGitHub({ storage });
  assert.deepEqual(plain(await second.GitHubData.repos("octocat")), EXPECTED_REPOS);
  assert.deepEqual(
    plain(await second.GitHubData.contributions("octocat")),
    EXPECTED_CONTRIBUTIONS
  );
  assert.equal(second.calls.length, 0);

  storage.setItem("homebrowser.github.v1:repos:octocat", "{not valid json");
  const third = loadGitHub({
    storage,
    handler() {
      return jsonResponse(makeReposPayload());
    },
  });
  assert.deepEqual(plain(await third.GitHubData.repos("octocat")), EXPECTED_REPOS);
  assert.equal(third.calls.length, 1);

  const memoryOnly = loadGitHub({
    storage: null,
    handler() {
      return jsonResponse(makeReposPayload());
    },
  });
  assert.deepEqual(plain(await memoryOnly.GitHubData.repos("octocat")), EXPECTED_REPOS);
  assert.deepEqual(plain(await memoryOnly.GitHubData.repos("octocat")), EXPECTED_REPOS);
  assert.equal(memoryOnly.calls.length, 1);
});

test("does not cache HTTP 404 or malformed payloads", async () => {
  let repoAttempt = 0;
  let contribAttempt = 0;
  const { GitHubData, calls } = loadGitHub({
    handler(url) {
      if (url.startsWith("https://api.github.com/users/")) {
        repoAttempt += 1;
        return repoAttempt === 1
          ? jsonResponse({ message: "Not Found" }, { status: 404 })
          : jsonResponse(makeReposPayload());
      }
      if (url.startsWith("https://github-contributions-api.jogruber.de/v4/")) {
        contribAttempt += 1;
        return contribAttempt === 1
          ? jsonResponse({ total: { lastYear: "bad" }, contributions: [] })
          : jsonResponse(makeContributionsPayload());
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  await assert.rejects(GitHubData.repos("octocat"), /not found/i);
  assert.deepEqual(plain(await GitHubData.repos("octocat")), EXPECTED_REPOS);

  await assert.rejects(GitHubData.contributions("octocat"), /invalid response/i);
  assert.deepEqual(plain(await GitHubData.contributions("octocat")), EXPECTED_CONTRIBUTIONS);
  assert.equal(calls.length, 4);
});
