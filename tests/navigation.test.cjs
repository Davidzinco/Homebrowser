"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webUrl, target } = require("../navigation.js");

test("webUrl normalizes explicit and bare web URLs", () => {
  assert.equal(webUrl("https://example.com"), "https://example.com/");
  assert.equal(webUrl("http://example.com/a?b=1#c"), "http://example.com/a?b=1#c");
  assert.equal(webUrl("HTTPS://Example.COM/Path"), "https://example.com/Path");
  assert.equal(webUrl("example.com"), "https://example.com/");
  assert.equal(webUrl("example.com/docs?q=1"), "https://example.com/docs?q=1");
  assert.equal(webUrl("sub.example.co.uk:8443/x"), "https://sub.example.co.uk:8443/x");
  assert.equal(webUrl("  example.com  "), "https://example.com/");
  assert.equal(webUrl("192.168.1.1"), "https://192.168.1.1/");
});

test("webUrl allows http for localhost with a port", () => {
  assert.equal(webUrl("localhost:3000"), "http://localhost:3000/");
  assert.equal(webUrl("localhost:3000/app?x=1"), "http://localhost:3000/app?x=1");
  assert.equal(webUrl("127.0.0.1:8080"), "http://127.0.0.1:8080/");
  assert.equal(webUrl("http://localhost:5173"), "http://localhost:5173/");
  assert.equal(webUrl("localhost"), "https://localhost/");
});

test("webUrl rejects unsafe and malformed input", () => {
  const bad = [
    "",
    "   ",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "file:///etc/passwd",
    "chrome://settings",
    "mailto:a@b.com",
    "ftp://example.com",
    "//evil.com",
    "http:/example.com",
    "https://user:pass@example.com",
    "https://user@example.com",
    "hello",
    "hello world",
    "example.com/a b",
    "http://",
    "https://exa mple.com",
    "http://256.256.256.256.x",
    null,
    undefined,
    42,
  ];
  for (const input of bad) {
    assert.equal(webUrl(input), null, `expected null for ${String(input)}`);
  }
});

test("target returns null for blank input", () => {
  assert.equal(target(""), null);
  assert.equal(target("   \t\n"), null);
  assert.equal(target(undefined), null);
});

test("target opens domain-like and explicit URLs directly", () => {
  assert.equal(target("example.com", "bing"), "https://example.com/");
  assert.equal(target("http://example.com/x"), "http://example.com/x");
  assert.equal(target("  localhost:3000 "), "http://localhost:3000/");
});

test("target searches plain terms with each engine", () => {
  const q = "cats & dogs?";
  const enc = "cats%20%26%20dogs%3F";
  assert.equal(target(q, "google"), `https://www.google.com/search?q=${enc}`);
  assert.equal(target(q, "duckduckgo"), `https://duckduckgo.com/?q=${enc}`);
  assert.equal(target(q, "bing"), `https://www.bing.com/search?q=${enc}`);
  assert.equal(target(q, "brave"), `https://search.brave.com/search?q=${enc}`);
});

test("target defaults to google for missing or unknown engines", () => {
  const expected = "https://www.google.com/search?q=hello";
  assert.equal(target("hello"), expected);
  assert.equal(target("hello", "nope"), expected);
  assert.equal(target("hello", "__proto__"), expected);
});

test("target trims search terms and searches multi-word input", () => {
  assert.equal(target("  best pizza  ", "brave"), "https://search.brave.com/search?q=best%20pizza");
  assert.equal(target("example.com is down"), "https://www.google.com/search?q=example.com%20is%20down");
});

test("target turns dangerous protocols into searches", () => {
  for (const input of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "https://u:p@example.com"]) {
    const url = target(input, "duckduckgo");
    assert.equal(url, `https://duckduckgo.com/?q=${encodeURIComponent(input)}`);
  }
});
