# HackTheta v24.3 — Explore Fast Reveal

## What changed

- Added two original, optimised WebP AI/developer artwork assets for the Explore loading scene.
- The first artwork is a cinematic AI coding workspace; the second is a developer/coding collaboration illustration.
- Artwork is requested with high priority only when the Explore loader is actually displayed. On the Home route, the artwork remains lazy so it does not compete with the homepage's initial render.
- Explore now reveals the first 200 public catalogue records as soon as the first database batch returns. Search, filters and Show More become available while later batches continue loading in the background.
- Remaining rows are fetched in ordered range pages with bounded concurrency. The loader no longer waits for an exact PostgreSQL row count before returning the first batch.
- The directory progressively expands, preserves the number of cards already revealed, and writes the complete index to the local cache after the final batch.
- If a later background batch fails, already loaded opportunities remain visible instead of being covered by a blocking full-screen error.
- A valid local cache remains immediately usable while the live directory refreshes.

## Supabase / SQL

No new SQL migration is required. This is a frontend and data-fetch optimisation using the existing public `hackathons` catalogue and its existing public-read policy.

## Verification

- `node --check public/app.js`
- `node --check public/data-layer.js`
- `npm test` — 127 tests passed.

A live network speed measurement against the production Supabase project was not performed in this local archive. Real first-batch time still depends on the user's network, Supabase region/latency, RLS policy, and catalogue size.
