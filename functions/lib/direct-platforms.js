"use strict";

const crypto = require("node:crypto");
const { findListingArray } = require("./listing-array");

function sha(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function directPageIdentity(row) {
  if (!row || typeof row !== "object") return String(row ?? "");
  return String(
    row.opportunityId ?? row.opportunity_id ?? row.id ?? row.uuid ?? row.slug ??
    row.url ?? row.link ?? row.public_url ??
    `${row.title || row.name || row.hackathon_name || ""}:${row.organizer?.name || row.organizerName || row.organizer || row.organisation?.name || ""}:${row.start_date || row.startDate || row.start_at || row.starts_at || row.deadline || ""}`
  );
}

function finiteNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function findDirectPagination(body, depth = 0) {
  if (!body || typeof body !== "object" || Array.isArray(body) || depth > 6) return null;

  const lastPageKeys = ["last_page", "lastPage", "total_pages", "totalPages", "page_count", "pageCount"];
  const nextPageKeys = ["next_page", "nextPage"];
  const moreKeys = ["has_more", "hasMore", "has_next", "hasNext"];
  const totalKeys = ["total", "total_count", "totalCount", "total_records", "totalRecords", "total_items", "totalItems"];
  const perPageKeys = ["per_page", "perPage", "page_size", "pageSize", "limit"];

  const findNumber = keys => {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        const value = finiteNumber(body[key]);
        if (value !== null) return value;
      }
    }
    return null;
  };

  const lastPage = findNumber(lastPageKeys);
  const total = findNumber(totalKeys);
  const perPage = findNumber(perPageKeys);
  const nextKey = nextPageKeys.find(key => Object.prototype.hasOwnProperty.call(body, key));
  const moreKey = moreKeys.find(key => Object.prototype.hasOwnProperty.call(body, key));
  const currentPage = findNumber(["current_page", "currentPage", "page"]);
  const derivedLastPage = lastPage || (total !== null && perPage > 0 ? Math.ceil(total / perPage) : null);

  if (derivedLastPage || nextKey || moreKey || (currentPage !== null && total !== null)) {
    const nextValue = nextKey ? body[nextKey] : undefined;
    return {
      lastPage: derivedLastPage,
      nextPage: nextValue === undefined || nextValue === null || nextValue === "" ? null : finiteNumber(nextValue),
      nextPagePresent: Boolean(nextKey),
      nextPageTerminal: Boolean(nextKey) && (nextValue === null || nextValue === ""),
      hasMore: moreKey ? Boolean(body[moreKey]) : undefined,
      currentPage
    };
  }

  for (const key of ["pagination", "meta", "metadata", "paging", "data", "result", "response"]) {
    const found = findDirectPagination(body[key], depth + 1);
    if (found) return found;
  }
  return null;
}

function responseHasListingArray(body) {
  if (Array.isArray(body)) return true;
  if (!body || typeof body !== "object") return false;
  const keys = ["hackathons", "opportunities", "events", "listings", "items", "results", "result", "data", "response", "nodes"];
  for (const key of keys) {
    const value = body[key];
    if (Array.isArray(value)) return true;
    if (value && typeof value === "object" && responseHasListingArray(value)) return true;
  }
  return false;
}

async function readPage(url, page, platform, fetchImpl) {
  const endpoint = new URL(url);
  if (platform.maxPages > 1) endpoint.searchParams.set(platform.pageParam || "page", String(page));
  if (platform.pageSize && (platform.pageSizeParam || platform.parser === "unstop")) {
    endpoint.searchParams.set(platform.pageSizeParam || "per_page", String(platform.pageSize));
  }
  const response = await fetchImpl(endpoint, {
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": "Mozilla/5.0 (compatible; HackVerseDiscovery/1.0)",
      Referer: platform.referer || "https://unstop.com/hackathons",
      Origin: platform.origin || "https://unstop.com"
    },
    signal: AbortSignal.timeout(platform.timeoutMs || 20000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} on page ${page}`);
  const body = await response.json();
  if (!responseHasListingArray(body)) {
    const message = body?.message || body?.error || body?.errors?.[0]?.message;
    throw new Error(message ? `Unexpected provider response: ${String(message).slice(0, 140)}` : "Provider response format changed; no listing array was found.");
  }
  return { body, rows: findListingArray(body), url: endpoint.toString() };
}

async function crawlEndpoint(url, platform, fetchImpl) {
  const collected = [];
  const seenRows = new Set();
  const seenPages = new Set();
  const pageCount = Math.max(1, Math.min(Number(platform.maxPages) || 1, 150));
  let pagesFetched = 0;
  let warning = "";
  let reachedEnd = false;

  for (let page = 1; page <= pageCount; page++) {
    let result;
    try {
      result = await readPage(url, page, platform, fetchImpl);
    } catch (error) {
      if (page === 1) throw error;
      warning = `Provider returned an error on page ${page}: ${String(error.message || error).slice(0, 160)}. Earlier pages were retained.`;
      break;
    }

    const { body, rows } = result;
    pagesFetched = page;
    if (!rows.length) {
      reachedEnd = true;
      break;
    }

    const identityList = rows.map(directPageIdentity);
    const fingerprint = sha(identityList.join("|"));
    if (seenPages.has(fingerprint)) {
      warning = "Provider repeated a page; pagination stopped to prevent duplicate imports.";
      break;
    }
    seenPages.add(fingerprint);

    let added = 0;
    for (let index = 0; index < rows.length; index++) {
      const identity = identityList[index];
      if (identity && seenRows.has(identity)) continue;
      if (identity) seenRows.add(identity);
      collected.push(rows[index]);
      added++;
    }
    if (added === 0) {
      reachedEnd = true;
      break;
    }

    const pagination = findDirectPagination(body);
    if (pagination?.hasMore === false || (pagination?.lastPage && page >= pagination.lastPage)
      || pagination?.nextPageTerminal === true) {
      reachedEnd = true;
      break;
    }
    if (pagination?.nextPage && pagination.nextPage > page) page = pagination.nextPage - 1;

    // Unstop's public browse endpoint currently returns only 10 rows per page,
    // even if callers request a larger page size. A short page is not the end.
    if (!platform.continueUntilEmpty && !pagination && platform.pageSize && rows.length < platform.pageSize) {
      reachedEnd = true;
      break;
    }
  }

  const pageCapReached = !reachedEnd && pagesFetched >= pageCount;
  if (pageCapReached) warning = `Configured page cap (${pageCount}) reached; more provider pages may remain.`;
  return { rows: collected, pagesFetched, pageCapReached, warning, endpoint: url };
}

async function fetchDirectPlatform(platform, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this runtime.");
  const endpoints = [platform.url, ...(platform.fallbackUrls || [])].filter(Boolean);
  if (!endpoints.length) throw new Error("No provider endpoint is configured.");

  const mergedRows = [];
  const seenRows = new Set();
  const failures = [];
  const warnings = [];
  let pagesFetched = 0;
  let pageCapReached = false;
  let successfulEndpoint = "";

  for (const endpoint of endpoints) {
    try {
      const result = await crawlEndpoint(endpoint, platform, fetchImpl);
      successfulEndpoint ||= result.endpoint;
      pagesFetched += result.pagesFetched;
      pageCapReached ||= result.pageCapReached;
      if (result.warning) warnings.push(`${endpoint}: ${result.warning}`);
      for (const row of result.rows) {
        const identity = directPageIdentity(row);
        if (identity && seenRows.has(identity)) continue;
        if (identity) seenRows.add(identity);
        mergedRows.push(row);
      }
      // A clean end-of-feed means this provider has confirmed the catalogue end.
      // Do not issue redundant fallback requests in that case.
      if (!result.warning && !result.pageCapReached && (mergedRows.length || endpoint === endpoints[endpoints.length - 1])) {
        return { ...result, rows: mergedRows, pagesFetched, pageCapReached, warning: warnings.join(" "), endpoint: result.endpoint };
      }
      // Continue to a fallback after partial pagination errors/caps so it can
      // contribute any listings missed by the primary endpoint.
    } catch (error) {
      failures.push(`${endpoint}: ${String(error.message || error).slice(0, 160)}`);
    }
  }

  if (!mergedRows.length && failures.length) throw new Error(failures.join("; ").slice(0, 500));
  return {
    rows: mergedRows,
    pagesFetched,
    pageCapReached,
    warning: [...warnings, ...failures].join(" ").slice(0, 500),
    endpoint: successfulEndpoint || endpoints[0]
  };
}
module.exports = { fetchDirectPlatform, findDirectPagination, directPageIdentity, responseHasListingArray };
