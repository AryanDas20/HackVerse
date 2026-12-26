# HackVerse v22.3 — Hackathon discovery expansion

## Discovery improvements

- Expanded public RSS discovery with Hackalendar, Hackathon Tracker, the Brabble global hackathons feed, and additional supported platform feeds.
- Added Hackalendar's no-key paginated JSON API and the Open Hackathons community JSON catalogue as supplemental sources.
- Increased the Unstop direct connector to 30 pages of 100 results and raised the fetcher's internal page ceiling so configured pagination is actually honoured.
- Expanded the Brabble API page budget to 6,000 rows per run while remaining below the provider's documented daily request quota under the six-hour schedule.
- Added pagination-cap warnings and source-health visibility to the admin Discovery Sources panel.
- Increased the configured-source query/list limit to 500.
- Reworked in-run deduplication to merge only when URL, organiser, or date/location evidence supports a match; same-title events from different organisers and different dated editions remain separate.
- Buffered all source candidates until the full run is complete so cross-provider duplicates can be merged before database writes.
- Added expired-date filtering for the community JSON source and documented the Brabble API key setup.

## Verification

- `npm run check` — passed.
- `npm test` — 81 tests passed.
- `npm test --prefix functions` — 60 tests passed.

Live provider/API calls require the deployed runner's network access and configured Supabase/Brabble credentials; those production credentials are not present in this archive.
