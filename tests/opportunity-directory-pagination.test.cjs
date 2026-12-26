"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const loadEventsStart = appJs.indexOf("async function loadEvents(");
const nextFunction = appJs.indexOf("\nfunction eventCategoryValue", loadEventsStart);
const loadEventsCode = appJs.slice(loadEventsStart, nextFunction);

test("the public opportunity directory is not capped at three 500-row pages", () => {
  assert.ok(loadEventsStart >= 0, "loadEvents function should exist");
  assert.match(loadEventsCode, /const pageSize = 500/);
  assert.match(loadEventsCode, /const maxPages = 1000/);
  assert.match(loadEventsCode, /while \(pagesLoaded < maxPages\)/);
  assert.doesNotMatch(loadEventsCode, /page\s*<\s*3/);
});
