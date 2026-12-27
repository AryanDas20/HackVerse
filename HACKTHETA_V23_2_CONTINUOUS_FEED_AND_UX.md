# HackTheta v23.2 — Continuous opportunity feed and UX improvements

## Opportunity feed

- Replaced the unordered first-page read with deterministic keyset pagination over the immutable `documents.created_at` metadata column, with document ID as a stable tie-breaker. Routine source refreshes update `data.updatedAt` but do not change the document creation timestamp, so existing cards no longer jump around after a refresh.
- The directory initially reads 80 records, shows 24 cards at a time, reveals another 24 from the buffered records, and requests the next 80-record database page only when needed.
- Cursor pages are appended and deduplicated; already visible card IDs are kept in place when a later page is added, including when a search or alternate sort is active.
- The load-more control now has a disabled/loading state, accessible status text, and a truthful end-of-feed state.
- The local cache now stores only the first bounded page and uses a new cache key so stale unordered v23.1 data is not reused.
- Completed, cancelled, closed, archived, expired, past-deadline and past-end-date listings are removed before rendering.

## Database setup

Run `supabase-opportunities-pagination-v23.2.sql` once in the Supabase SQL Editor. It adds a partial composite index for public hackathon feed pagination. The index is also included in `supabase-schema.sql` for fresh installations.

## Preserved functionality

Existing search, fuzzy matching, category/platform/skill filters, save/share actions, card design and other app routes remain in place. The default order is now “Recently discovered” so its visible sequence matches the database cursor. Other sort choices remain available.

## Validation

- `npm test`: 112 tests passed.
- `npm run check`: syntax check passed for 55 JavaScript files; Vercel API function count is 9/12.
- Static checks cover deterministic sorting, keyset cursor wiring, incremental card appending, legacy active-listing filtering and the supporting SQL index.
- Production Supabase behaviour, Lighthouse scores and physical-device performance were not benchmarked in this environment.
