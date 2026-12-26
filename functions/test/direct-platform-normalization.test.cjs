"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

process.env.SUPABASE_URL ||= "https://unit-test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-service-role";

// The discovery module only needs rss-parser for live feed requests. Stub that
// constructor here so the pure normalizer can be tested without network access.
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === "rss-parser") return class FakeParser { async parseURL() { return { items: [] }; } };
  return originalLoad.call(this, request, parent, isMain);
};
const { directListingCandidate, DIRECT_PLATFORM_SOURCES } = require("../index.js");
Module._load = originalLoad;

const unstop = DIRECT_PLATFORM_SOURCES.find(source => source.id === "direct-unstop");

test("an Unstop listing remains visible when registration is explicitly open", () => {
  const candidate = directListingCandidate(unstop, {
    opportunityId: "unstop-001",
    title: "Open Registration Hackathon",
    url: "https://unstop.com/hackathons/open-registration-hackathon-001",
    organizerName: "Example University",
    status: "Live",
    registrationOpen: true,
    startDate: "2026-12-20T00:00:00.000Z",
    endDate: "2026-12-25T00:00:00.000Z"
  });
  assert.ok(candidate);
  assert.equal(candidate.organizer, "Example University");
  assert.equal(candidate.endAt, null, "ambiguous endDate must not be mistaken for event end while registration is open");
  assert.equal(candidate.registrationDeadline, null, "do not invent a registration deadline from an ambiguous date");
});

test("an explicitly closed Unstop registration is not imported", () => {
  const candidate = directListingCandidate(unstop, {
    opportunityId: "unstop-002",
    title: "Closed Registration Hackathon",
    url: "https://unstop.com/hackathons/closed-registration-hackathon-002",
    organizerName: "Example University",
    status: "Closed",
    registrationOpen: false
  });
  assert.equal(candidate, null);
});

test("the Unstop connector has a current endpoint and a legacy fallback", () => {
  assert.match(unstop.url, /search-new/);
  assert.ok(unstop.fallbackUrls.some(url => url.includes("search-result")));
  assert.equal(unstop.pageSize, 10);
  assert.ok(unstop.maxPages >= 100);
});
