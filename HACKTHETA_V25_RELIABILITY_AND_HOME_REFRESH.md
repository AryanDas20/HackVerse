# HackTheta v25 — Explore reliability and homepage refresh

## Explore catalogue
- Added a complete opportunity-index cache in IndexedDB, with a small localStorage fallback for browsers where IndexedDB is unavailable. This avoids losing the saved catalogue when it grows beyond the usual localStorage quota.
- Added a single-flight guard before the asynchronous cache read so navigation and tab-visibility events cannot start overlapping full catalogue downloads.
- Full-index reads now retry one transient page failure and stop after a bounded 48-second request window. Explore shows a clear retry state rather than remaining stuck indefinitely.
- The directory still reveals only after the complete live index is ready. A previously saved complete index remains available if a live refresh fails.
- Added `supabase-opportunity-index-v25.sql` to reinforce public read access for both anonymous and authenticated visitors and add a partial index matching the public catalogue scan.

## Explore loader
- Replaced the dark full-screen scene and orbit/ring loader with a light two-column layout, square brand mark, actual determinate progress bar, ETA, loaded count, and a restrained image panel.
- The local technology/workspace images continue to rotate every three seconds. The loader collapses to a focused text/progress layout on smaller screens.

## Homepage
- Reworked the eight workspace features into minimalist, tinted cards with original inline vector illustrations and clearer hierarchy.
- Replaced the circular opportunity orbit graphic with a compact catalogue/dashboard illustration.
- Preserved the supplied feature copy, category list, and section destinations.

## Posts and Builds
- Builder Builds render and cache the first page as soon as the posts query completes, before waiting for likes/reposts/follow metadata.
- Secondary engagement reads no longer hold the first page in a loading state: they apply as soon as ready, or continue in the background after a short UI wait.
- Increased the local builder-feed reuse window and the social-post feed fresh-cache window to reduce avoidable reloads while navigating.

## Deployment note
Apply `supabase-opportunity-index-v25.sql` once in the Supabase SQL Editor, then deploy the updated project. Browser-side changes cannot update the already-deployed Vercel site until the new project is deployed.
