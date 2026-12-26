const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCandidate, parseInstant, secureUrl } = require("../lib/public-hackathon-sources");

test("builds a Hackalendar API candidate and preserves the official event URL", () => {
  const candidate = buildCandidate({
    title: "Global AI Buildathon",
    url: "https://organiser.example/events/ai-buildathon",
    organizer: "Example University",
    startAt: "2027-01-10",
    endAt: "2027-01-12",
    mode: "online",
    themes: ["AI", { name: "Education" }]
  }, { id: "hackalendar-public-api", name: "Hackalendar Public API" });
  assert.ok(candidate);
  assert.equal(candidate.category, "hackathon");
  assert.equal(candidate.organizer, "Example University");
  assert.equal(candidate.sourceUrl, "https://organiser.example/events/ai-buildathon");
  assert.deepEqual(candidate.tags, ["AI", "Education"]);
});

test("does not import expired listings even when an aggregator marks them open", () => {
  const candidate = buildCandidate({
    title: "Old Devpost Hackathon",
    url: "https://old-event.devpost.com/",
    organization_name: "Old Org",
    isOpen: "open",
    submission_period_dates: "May 15 - 21, 2026"
  }, { id: "open-hackathons-community-api", name: "Open Hackathons Community API" });
  assert.equal(candidate, null);
});

test("accepts future community aggregator listings and keeps registration URL", () => {
  const candidate = buildCandidate({
    title: "Future Build Challenge",
    url: "https://future-build.devpost.com/",
    start_a_submission_url: "https://future-build.devpost.com/challenges/start_a_submission",
    organization_name: "Future Org",
    isOpen: "open",
    submission_period_dates: "Jan 15 - 21, 2027",
    displayed_location: "Online"
  }, { id: "open-hackathons-community-api", name: "Open Hackathons Community API" });
  assert.ok(candidate);
  assert.equal(candidate.officialRegistrationUrl, "https://future-build.devpost.com/challenges/start_a_submission");
  assert.equal(candidate.mode, "Online");
  assert.equal(candidate.registrationDeadline.toISOString(), "2027-01-21T23:59:59.999Z");
});

test("rejects insecure or malformed links", () => {
  assert.equal(secureUrl("http://example.com/event"), "");
  assert.equal(secureUrl("javascript:alert(1)"), "");
  assert.equal(parseInstant("not-a-date"), null);
});
