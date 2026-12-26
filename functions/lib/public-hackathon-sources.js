const { parseSubmissionPeriodEnd } = require("./event-date-range");

function clean(value, maxLength = 1800) {
  return String(value ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function secureUrl(value, base) {
  if (!value) return "";
  try {
    const url = new URL(String(value), base);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.toString();
  } catch {
    return "";
  }
}

function parseInstant(value, endOfDay = false) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" || /^\d{10,13}$/.test(String(value).trim())) {
    const number = Number(value);
    const date = new Date(number < 100000000000 ? number * 1000 : number);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const text = String(value).trim();
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T23:59:59.999Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function joinLocation(item) {
  const raw = item.location ?? item.displayed_location ?? item.venue ?? item.city ?? "";
  if (typeof raw === "string") return clean(raw, 180);
  if (raw && typeof raw === "object") {
    return clean([raw.name, raw.venue, raw.city, raw.region, raw.state, raw.country].filter(Boolean).join(", "), 180);
  }
  return "";
}

function buildCandidate(item, source) {
  if (!item || typeof item !== "object") return null;
  const base = source.id === "hackalendar-public-api" ? "https://hackalendar.com/" : "https://devpost.com/";
  const title = clean(item.title || item.name || item.eventName, 180);
  const sourceUrl = secureUrl(item.url || item.eventUrl || item.event_url || item.website || item.registrationUrl || item.registration_url || item.link, base);
  if (!title || !sourceUrl) return null;

  const location = joinLocation(item);
  const modeRaw = clean(item.mode || item.format || item.eventMode || "", 40).toLowerCase();
  const mode = /hybrid/.test(modeRaw) ? "Hybrid"
    : /online|virtual|remote|worldwide/.test(modeRaw) || /\bonline\b|worldwide/i.test(location) ? "Online"
      : /offline|in.?person|onsite|on.?site/.test(modeRaw) ? "In-person" : null;
  const themes = Array.isArray(item.themes) ? item.themes : Array.isArray(item.tags) ? item.tags : [];
  const tags = themes.map(value => clean(value?.name || value, 60)).filter(Boolean).slice(0, 12);
  const description = clean(item.description || item.summary || item.about || item.tagline || item.shortDescription || "", 1800);
  const registrationDeadline = source.id === "open-hackathons-community-api"
    ? parseSubmissionPeriodEnd(item.submission_period_dates)
    : parseInstant(item.registrationDeadline || item.registration_deadline || item.deadline, true);
  const startAt = parseInstant(item.startAt || item.start_at || item.startDate || item.start_date, false);
  const endAt = parseInstant(item.endAt || item.end_at || item.endDate || item.end_date, true);
  const now = Date.now();
  if (registrationDeadline && registrationDeadline.getTime() < now) return null;
  if (endAt && endAt.getTime() < now) return null;
  if (source.id === "open-hackathons-community-api" && String(item.isOpen || "").toLowerCase() !== "open") return null;

  const organizer = clean(item.organizer?.name || item.organisation?.name || item.organization_name || item.organizer || item.organisation || item.host || item.organizerName || "Organiser not listed", 120);
  const registrationUrl = secureUrl(item.start_a_submission_url || item.registrationUrl || item.registration_url || item.applyUrl || item.apply_url, sourceUrl);
  const prize = clean(item.prizeText || item.prize?.label || item.prize || "", 140).replace(/<[^>]*>/g, " ");
  const platform = clean(item.platform || item.source || (source.id === "hackalendar-public-api" ? "Hackalendar" : "Devpost / Open Hackathons API"), 80);

  return {
    title,
    category: "hackathon",
    opportunityType: "hackathon",
    organizer,
    summary: description || `Open hackathon listed by ${source.name}. Check the organiser's page for current rules and dates.`,
    description: description || `Discovered through ${source.name}. Visit the original organiser listing for full details.`,
    sourceUrl,
    officialEventUrl: sourceUrl,
    officialRegistrationUrl: registrationUrl || sourceUrl,
    registrationDeadline,
    startAt,
    endAt,
    timezone: item.timezone || null,
    mode,
    location,
    city: clean(item.city || "", 100),
    region: clean(item.region || item.state || "", 100),
    country: clean(item.country || "", 80),
    tracks: tags,
    technologies: tags,
    tags,
    skills: [],
    level: clean(item.level || "Check organiser requirements", 80),
    teamSize: clean(item.teamSize || item.team_size || item.team || "", 50),
    prize,
    prizePool: null,
    currency: null,
    isFree: typeof item.isFree === "boolean" ? item.isFree : null,
    price: item.isFree === true ? "Free" : "Check organiser details",
    eligibility: clean(item.eligibility || item.eligibilityText || item.eligibility_criteria || "Check the organiser's eligibility rules.", 500),
    eligibleCountries: [],
    isWorldwide: /online|worldwide/i.test(`${mode || ""} ${location}`),
    sourcePlatform: platform,
    sourceType: "hackathon",
    sourceName: source.name,
    attributionText: `Discovered via ${source.name}; registration details link to the original event listing.`,
    verificationStatus: "source-attributed",
    status: "upcoming",
    visibility: "public",
    autoPublished: true,
    discoveryScore: 98,
    sourcePublishedAt: parseInstant(item.updatedAt || item.updated_at || item.publishedAt || item.published_at || item.created_at),
    sourceIds: [source.id]
  };
}

module.exports = { buildCandidate, parseInstant, secureUrl };
