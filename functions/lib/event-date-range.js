const MONTHS = new Map([
  ["jan", 0], ["january", 0], ["feb", 1], ["february", 1], ["mar", 2], ["march", 2],
  ["apr", 3], ["april", 3], ["may", 4], ["jun", 5], ["june", 5], ["jul", 6], ["july", 6],
  ["aug", 7], ["august", 7], ["sep", 8], ["sept", 8], ["september", 8], ["oct", 9], ["october", 9],
  ["nov", 10], ["november", 10], ["dec", 11], ["december", 11]
]);

function makeUtcEnd(monthName, day, year) {
  const month = MONTHS.get(String(monthName || "").toLowerCase());
  const d = Number(day);
  const y = Number(year);
  if (month === undefined || !Number.isInteger(d) || !Number.isInteger(y) || y < 2000 || y > 2200) return null;
  const date = new Date(Date.UTC(y, month, d, 23, 59, 59, 999));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== month || date.getUTCDate() !== d) return null;
  return date;
}

/** Parse common public hackathon date ranges such as "May 18 - 19, 2027". */
function parseSubmissionPeriodEnd(value) {
  const text = String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;

  // Different-month range: "Nov 28 - Dec 02, 2026" or
  // "Nov 28, 2026 - Dec 02, 2026".
  let match = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s*(\d{4}))?\s*(?:-|–|—|to)\s*([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{4})\b/i);
  if (match) return makeUtcEnd(match[4], match[5], match[6]);

  // Same-month range: "May 18 - 19, 2027".
  match = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2}),?\s*(\d{4})\b/i);
  if (match) return makeUtcEnd(match[1], match[3], match[4]);

  // Single date: "Dec 30, 2026".
  match = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/i);
  if (match) return makeUtcEnd(match[1], match[2], match[3]);

  const fallback = new Date(text);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

module.exports = { parseSubmissionPeriodEnd };
