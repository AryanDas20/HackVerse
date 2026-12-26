const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSubmissionPeriodEnd } = require("../lib/event-date-range");

test("parses same-month submission ranges", () => {
  assert.equal(parseSubmissionPeriodEnd("May 18 - 19, 2027").toISOString(), "2027-05-19T23:59:59.999Z");
});

test("parses ranges that cross months", () => {
  assert.equal(parseSubmissionPeriodEnd("Nov 28 - Dec 02, 2026").toISOString(), "2026-12-02T23:59:59.999Z");
});

test("parses a single date and ignores unparseable labels", () => {
  assert.equal(parseSubmissionPeriodEnd("Dec 30, 2026").toISOString(), "2026-12-30T23:59:59.999Z");
  assert.equal(parseSubmissionPeriodEnd("Date to be announced"), null);
});
