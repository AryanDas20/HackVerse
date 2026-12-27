"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
const schema = fs.readFileSync(path.join(__dirname, "../supabase-opportunities-pagination-v23.2.sql"), "utf8");

const extract = (start, end) => appJs.slice(appJs.indexOf(start), appJs.indexOf(end, appJs.indexOf(start)));

test("opportunity loading uses a bounded, deterministic first page", () => {
  const loadEvents = extract("async function loadEvents(", "\nasync function showMoreOpportunities");
  assert.match(loadEvents, /const pageSize = OPPORTUNITY_PAGE_SIZE/);
  assert.match(loadEvents, /orderBy\("__createdAt", "desc"\)/);
  assert.match(loadEvents, /limit\(pageSize\)/);
  assert.doesNotMatch(loadEvents, /while\s*\(/);
  assert.match(appJs, /const OPPORTUNITY_PAGE_SIZE = 80, OPPORTUNITY_BATCH_SIZE = 24/);
});

test("Show More fetches the next cursor page and appends without replacing prior pages", () => {
  const nextPage = extract("async function fetchNextOpportunityPage(", "\nasync function loadEvents(");
  assert.match(nextPage, /startAfter\(opportunityCursor\)/);
  assert.match(nextPage, /orderBy\("__createdAt", "desc"\)/);
  assert.match(nextPage, /opportunityCursor = docs\.at\(-1\)/);
  assert.match(nextPage, /displayOpportunityRecords\(records, \{ append: true, render: false \}\)/);
  const showMore = extract("async function showMoreOpportunities(", "\nfunction eventCategoryValue");
  assert.match(showMore, /const target = before \+ OPPORTUNITY_BATCH_SIZE/);
  assert.match(showMore, /while \(filteredEvents\(\)\.length < target && opportunityHasMore && attempts < 2\)/);
  assert.match(showMore, /renderEvents\(\{ append: true, previousVisible: before \}\)/);
  assert.match(showMore, /opportunityPreservedPrefix =/);
  const filter = extract("function filteredEvents(", "\nfunction dateLabel");
  assert.match(filter, /const positions = new Map\(opportunityPreservedPrefix/);
  assert.match(filter, /list = \[...pinned/);
});

test("opportunity feed order is stable across source refreshes", () => {
  const sort = extract("function sortOpportunityFeed(", "\nfunction displayOpportunityRecords");
  assert.match(sort, /firstSeenAt \|\| b\.ingestedAt \|\| b\.createdAt/);
  assert.match(sort, /firstSeenAt \|\| a\.ingestedAt \|\| a\.createdAt/);
  assert.match(sort, /localeCompare/);
  assert.match(html, /<option value="newest">Recently discovered<\/option>/);
});

test("completed and expired opportunities are removed before they can be shown", () => {
  const active = extract("function isActiveOpportunity(", "\nfunction sortOpportunityFeed");
  assert.match(active, /completed/);
  assert.match(active, /cancelled/);
  assert.match(active, /archived/);
  assert.match(active, /const deadline = tsMillis\(event\.registrationDeadline\)/);
  assert.match(active, /const eventEnd = tsMillis\(event\.endAt\)/);
  assert.match(active, /if \(deadline && deadline < now\) return false/);
  assert.match(active, /if \(eventEnd && eventEnd < now\) return false/);
});

test("legacy opportunity records are backfilled and receive a pagination index", () => {
  assert.match(schema, /documents_hackathons_public_created_idx/);
  assert.match(schema, /created_at DESC, doc_id ASC/);
  const dataLayer = fs.readFileSync(path.join(__dirname, "../public/data-layer.js"), "utf8");
  assert.match(dataLayer, /__createdAt/);
  assert.match(dataLayer, /order\("created_at"/);
  assert.match(dataLayer, /__cursorCreatedAt/);
});
