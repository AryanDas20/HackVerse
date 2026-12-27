# HackTheta v23.1 — Opportunity performance and active-listing cleanup

## Changes

- Replaced the unbounded startup crawl of every public opportunity document with one bounded 200-record read. The previous flow could fetch hundreds of thousands of documents and rerender the opportunity grids after every page, creating large network, memory, CPU and layout costs.
- Kept the existing 24-card progressive display so only a small number of cards are mounted at once.
- Cached opportunity data for 10 minutes and render a valid recent cache immediately while the bounded refresh runs.
- Excluded records with expired registration deadlines and past end dates, plus records explicitly marked expired, completed, cancelled, closed or ended.
- Added `content-visibility: auto` to opportunity cards to reduce off-screen rendering work.
- Preserved the existing search, fuzzy matching, filters, save/share actions and opportunity card layout.

## Validation

- `npm test`: 109 tests passed.
- `npm run check`: syntax check passed for 55 JavaScript files; Vercel API function count is 9/12.
- Real-device, browser performance profiling, Lighthouse and production database behavior were not available in this environment. No guaranteed frame rate or universal zero-bug claim is made.

## Notes

The public opportunity feed now reads at most the first 200 public documents per refresh. This is intentionally bounded for responsiveness; a future cursor-based "load more" backend flow should be added if the directory needs to expose more than those 200 records in one session. Expiry filtering relies on accurate `registrationDeadline`, `endAt` and `status` fields from source records.
