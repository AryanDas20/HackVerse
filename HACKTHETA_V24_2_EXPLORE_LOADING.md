# HackTheta v24.2 — Explore loading and speed

## Changes
- Replaced the compact Explore loader with a larger cinematic loading screen using original CSS landscape scenes, rotating scene layers, animated orbit rings, a live local clock, larger status text and prominent loading stages.
- Retained the existing opportunity-directory wording and added clear progress text without inventing a percentage.
- The loading screen respects `prefers-reduced-motion`.
- The opportunity index now fetches up to 1,000 records per page with five parallel range requests (the data layer caps page size and concurrency at safe limits).
- Removed repeated full-list filtering/deduplication from every batch callback. Batch callbacks now update lightweight progress text; the full list is normalized and rendered once after the fetch completes.
- A complete cached index up to seven days old can be displayed immediately while a background refresh runs. The normal fresh-cache lifetime remains ten minutes.

## Notes
- The loader is an original cinematic/open-world-inspired presentation, not Rockstar/GTA artwork or branding.
- Actual first-visit time still depends on Supabase response time, row count, network quality and RLS/index configuration. The code reduces client work and round trips but cannot guarantee a fixed load duration.
- No SQL migration is required for these frontend changes.
