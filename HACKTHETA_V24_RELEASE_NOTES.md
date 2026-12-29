# HackTheta v24 — Upgrade notes

## Included

- Professional editorial capability section replacing the large decorative homepage feature-card grid.
- Homepage opportunity section redesigned as a product explanation with categories, value proposition, steps and a direct Explore CTA; no duplicate opportunity preview cards.
- Public Explore route with an explicit full-page loading state, batch progress copy, full-index reveal, cache reuse and retry/error UI.
- New visual layer with Inter-ready typography, refined buttons, focus states, responsive rules and reduced-motion support. Existing core colors are mapped into both current and legacy CSS tokens.
- Supabase Realtime-first document listeners with a low-frequency fallback if channels cannot subscribe.
- Message date separators (Today / Yesterday / localized date) and full timestamp details on message times.
- Messages / Leaderboard switch with Overall, Builds, Community and Hackathons categories.
- Public profile follower/following counts and tabs are clickable when enabled; owners can hide both counts and lists from Settings. The API checks this preference.
- Open Graph, description, favicon, skip link and font preconnect metadata.

## SQL required

Apply, in order, the three files under `supabase/migrations/` after the project's existing base and community schema. Also confirm the existing public-hackathons read policy is installed for signed-out Explore.

## Important limitations

This archive does not include access to your production Supabase project, so the migrations are supplied but have not been executed against your live database. Run them in the SQL Editor and verify Realtime is enabled. The new leaderboard will show a helpful setup message until its RPC migration is applied.

The full WhatsApp-style roadmap is not complete in this release. Advanced read/delivery receipts, presence/last-seen controls, full invite-and-consent enforcement for groups and AI teams, disappearing-message cleanup, media gallery, group invitation links and WebRTC calling remain follow-up work. The current chat implementation is retained and upgraded rather than replaced with an unverified wholesale migration.

## Local verification

Run `npm run check` and `npm test` from the project root. For UI verification, sign in with a test account, open Explore while signed out and signed in, switch Messages / Leaderboard, and test follower visibility from a second account.

## Follow-up update: Explore loader and standalone leaderboard

- Added animated, readable Explore loading stages: connecting to sources, collecting listings, and preparing search and filters. The loader uses real batch progress where available, does not fabricate a percentage, and respects `prefers-reduced-motion`.
- Improved complete-index retrieval throughput from 100 to 200 records per range page and set the supported bounded concurrency to 5. Cached complete indexes still open immediately; actual speed remains dependent on Supabase latency, catalogue size and network conditions.
- Moved Leaderboard out of Messages into its own authenticated `/leaderboard` route, linked from the More navigation menu. Messages now contains only messaging UI.
- Added tests for the loader presentation and standalone leaderboard route.

Latest local verification: `npm test` — 127/127 passing; `npm run check` — 55 JavaScript files syntax-checked, 9/12 Vercel API function slots.
