# HackTheta v26 — clearer colour, faster Explore reads, leaderboard diagnostics

## Visual system
- Replaced the low-contrast forest/cream-only palette with a more legible ink + teal + amber system.
- Light mode uses porcelain surfaces, deep ink text, teal actions and restrained amber accents.
- Dark mode uses deep slate surfaces, bright teal highlights and warm amber accents.
- Fixed the Explore loader's inherited dark pseudo-element overlay, which was washing out the complete screen and reducing text contrast.
- Applied consistent surface, border, text and hover colours to opportunity, builder, project and leaderboard cards.

## Explore performance
- Public opportunity index reads now select only `path`, `collection_path`, `doc_id`, `data`, and `created_at`, rather than transferring unused owner, participant and update metadata.
- Retains deterministic 1,000-row paging, five concurrent page reads, complete-index gating, retry and the 48-second hard timeout.
- The existing IndexedDB complete-catalogue cache remains the fast path on repeat visits.

## Leaderboard
- Leaderboard API failures now return actionable setup/runtime messages instead of the generic “community service had a problem” response.
- Added `supabase-leaderboard-v26.sql`, containing the public category-based leaderboard RPC, supporting indexes and PostgREST schema reload notification.

## Verification
- `npm test`: 135 tests passed.
- `npm run check`: syntax check passed for 56 JavaScript files; Vercel function count 9/12.

## Deployment
1. Run `supabase-leaderboard-v26.sql` in the Supabase SQL Editor.
2. Deploy the project to Vercel.
3. If the leaderboard still reports an API configuration error, verify `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in Vercel Project Settings → Environment Variables, then redeploy.
