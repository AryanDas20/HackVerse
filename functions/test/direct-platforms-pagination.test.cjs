"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchDirectPlatform, findDirectPagination } = require("../lib/direct-platforms");

const platform = {
  name: "Unstop",
  url: "https://unstop.com/api/public/opportunity/search-new?opportunity=hackathons&oppstatus=open",
  fallbackUrls: [],
  pageSize: 10,
  maxPages: 120,
  continueUntilEmpty: true,
  parser: "unstop"
};

function makeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}

test("Unstop short pages continue until pagination metadata says the last page", async () => {
  const calls = [];
  const fakeFetch = async input => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get("page"));
    calls.push({ page, perPage: url.searchParams.get("per_page") });
    const rows = page === 1
      ? Array.from({ length: 10 }, (_, i) => ({ opportunityId: String(i + 1), title: `Hackathon ${i + 1}` }))
      : page === 2
        ? Array.from({ length: 10 }, (_, i) => ({ opportunityId: String(i + 11), title: `Hackathon ${i + 11}` }))
        : Array.from({ length: 3 }, (_, i) => ({ opportunityId: String(i + 21), title: `Hackathon ${i + 21}` }));
    return makeResponse({ data: { current_page: page, last_page: 3, per_page: 10, total: 23, data: rows } });
  };

  const result = await fetchDirectPlatform(platform, { fetchImpl: fakeFetch });
  assert.equal(result.rows.length, 23);
  assert.equal(result.pagesFetched, 3);
  assert.equal(result.pageCapReached, false);
  assert.deepEqual(calls.map(call => call.page), [1, 2, 3]);
  assert.equal(calls[0].perPage, "10");
});

test("Unstop short pages without metadata continue to the empty page", async () => {
  const requestedPages = [];
  const fakeFetch = async input => {
    const page = Number(new URL(String(input)).searchParams.get("page"));
    requestedPages.push(page);
    const rows = page === 1
      ? Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, title: `Listing ${i}` }))
      : page === 2
        ? [{ id: "b1", title: "Last listing" }]
        : [];
    return makeResponse({ data: { data: rows } });
  };

  const result = await fetchDirectPlatform(platform, { fetchImpl: fakeFetch });
  assert.equal(result.rows.length, 11);
  assert.equal(result.pagesFetched, 3);
  assert.equal(result.pageCapReached, false);
  assert.deepEqual(requestedPages, [1, 2, 3]);
});

test("a provider that ignores page numbers is detected instead of looping forever", async () => {
  const row = { opportunityId: "same", title: "Same listing" };
  const fakeFetch = async () => makeResponse({ data: { data: [row] } });
  const result = await fetchDirectPlatform(platform, { fetchImpl: fakeFetch });
  assert.equal(result.rows.length, 1);
  assert.equal(result.pagesFetched, 2);
  assert.match(result.warning, /repeated a page/i);
});

test("pagination parser supports common nested metadata shapes", () => {
  assert.deepEqual(findDirectPagination({ data: { current_page: 2, total: 31, per_page: 10, data: [] } }), {
    lastPage: 4,
    nextPage: null,
    nextPagePresent: false,
    nextPageTerminal: false,
    hasMore: undefined,
    currentPage: 2
  });
  assert.equal(findDirectPagination({ meta: { has_more: false } }).hasMore, false);
});

test("a broken primary endpoint falls back and merges additional provider pages", async () => {
  const platformWithFallback = {
    ...platform,
    url: "https://unstop.example/api/search-new",
    fallbackUrls: ["https://unstop.example/api/search-result"]
  };
  const requested = [];
  const fakeFetch = async input => {
    const url = new URL(String(input));
    requested.push(url.pathname);
    if (url.pathname.endsWith("search-new")) {
      if (url.searchParams.get("page") === "1") {
        return makeResponse({ data: { data: [{ opportunityId: "same", title: "Same listing" }] } });
      }
      return makeResponse({ error: "route changed" }, 503);
    }
    const page = Number(url.searchParams.get("page"));
    return makeResponse({ data: { current_page: page, last_page: 2, per_page: 10, data: page === 1
      ? [{ opportunityId: "same", title: "Same listing" }]
      : [{ opportunityId: "extra", title: "Extra listing" }] } });
  };

  const result = await fetchDirectPlatform(platformWithFallback, { fetchImpl: fakeFetch });
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.rows.map(row => row.opportunityId), ["same", "extra"]);
  assert.ok(requested.includes("/api/search-result"));
  assert.match(result.warning, /HTTP 503/i);
});
