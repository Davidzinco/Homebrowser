"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { format } = require("../time.js");

test("exposes window.HomeTime.format when loaded as a classic browser script", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "time.js"), "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox);

  assert.equal(typeof sandbox.window.HomeTime?.format, "function");
  const result = sandbox.window.HomeTime.format(
    new Date(2026, 11, 20, 9, 5),
    "David",
    false
  );
  assert.deepEqual({ ...result }, {
    time: "09:05",
    period: "",
    date: "Sunday, December 20, 2026",
    greeting: "Good morning, David",
  });
});

test("formats midnight (00:00) in 24h and 12h modes", () => {
  const midnight = new Date(2026, 11, 20, 0, 0);

  assert.deepEqual(format(midnight, "David", false), {
    time: "00:00",
    period: "",
    date: "Sunday, December 20, 2026",
    greeting: "Good morning, David",
  });

  assert.deepEqual(format(midnight, "David", true), {
    time: "12:00",
    period: "AM",
    date: "Sunday, December 20, 2026",
    greeting: "Good morning, David",
  });
});

test("formats morning hours with zero-padded 24h and unpadded 12h", () => {
  const morning = new Date(2026, 11, 20, 9, 5);

  assert.deepEqual(format(morning, "David"), {
    time: "09:05",
    period: "",
    date: "Sunday, December 20, 2026",
    greeting: "Good morning, David",
  });

  assert.deepEqual(format(morning, "David", true), {
    time: "9:05",
    period: "AM",
    date: "Sunday, December 20, 2026",
    greeting: "Good morning, David",
  });

  assert.equal(
    format(new Date(2026, 11, 20, 11, 59), "David").greeting,
    "Good morning, David"
  );
});

test("formats noon (12:00) and afternoon boundaries", () => {
  const noon = new Date(2026, 11, 20, 12, 0);

  assert.deepEqual(format(noon, "David", false), {
    time: "12:00",
    period: "",
    date: "Sunday, December 20, 2026",
    greeting: "Good afternoon, David",
  });

  assert.deepEqual(format(noon, "David", true), {
    time: "12:00",
    period: "PM",
    date: "Sunday, December 20, 2026",
    greeting: "Good afternoon, David",
  });

  const afternoon = new Date(2026, 0, 5, 15, 7);
  assert.deepEqual(format(afternoon, "David", true), {
    time: "3:07",
    period: "PM",
    date: "Monday, January 5, 2026",
    greeting: "Good afternoon, David",
  });

  assert.equal(
    format(new Date(2026, 11, 20, 17, 59), "David").greeting,
    "Good afternoon, David"
  );
});

test("formats evening from 18:00 through 23:59", () => {
  const startEvening = new Date(2026, 11, 20, 18, 0);
  const lateEvening = new Date(2026, 11, 20, 23, 59);

  assert.deepEqual(format(startEvening, "David", false), {
    time: "18:00",
    period: "",
    date: "Sunday, December 20, 2026",
    greeting: "Good evening, David",
  });

  assert.deepEqual(format(startEvening, "David", true), {
    time: "6:00",
    period: "PM",
    date: "Sunday, December 20, 2026",
    greeting: "Good evening, David",
  });

  assert.deepEqual(format(lateEvening, "David", true), {
    time: "11:59",
    period: "PM",
    date: "Sunday, December 20, 2026",
    greeting: "Good evening, David",
  });
});

test("handles blank, whitespace, and trimmed names without end punctuation", () => {
  const morning = new Date(2026, 11, 20, 8, 30);
  const afternoon = new Date(2026, 11, 20, 14, 0);
  const evening = new Date(2026, 11, 20, 20, 0);

  assert.equal(format(morning, "").greeting, "Good morning");
  assert.equal(format(morning, "   \t\n ").greeting, "Good morning");
  assert.equal(format(afternoon, undefined).greeting, "Good afternoon");
  assert.equal(format(evening, null).greeting, "Good evening");
  assert.equal(format(morning, "  David  ").greeting, "Good morning, David");
});
