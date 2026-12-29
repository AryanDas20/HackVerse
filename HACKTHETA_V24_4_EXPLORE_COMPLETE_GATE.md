# HackTheta v24.4 — Complete-index Explore gate

## Behavior

- Explore now remains on its cinematic loading screen until every public catalogue range has been fetched and the final short page confirms end-of-index.
- No partial opportunity cards or active filters are exposed during a fresh full load.
- A previously saved **complete** local index can still open immediately; it already contains the entire directory from a successful earlier load. A stale/partial cache is never accepted as complete.
- Four compact local WebP AI/coding scenes rotate every 3 seconds with a crossfade.
- A large percentage, loaded/estimated record count, and time-left estimate are displayed. The UI labels the total and ETA as estimates because Postgres planner counts are approximate and network throughput varies. Completion corrects the display to 100%.
- Fetches use up to 1,000 rows per page and five concurrent range requests, and start without waiting for the planner estimate.
- A short SQL index migration is included to support the ordered range scans.

## Loading / speed notes

The loader never fabricates a countdown. When the planner estimate or a usable throughput sample is not yet available, it displays "Calculating…". The complete catalogue is rendered only after all range reads succeed. On network failure without a complete cache, the user sees a retry state rather than a partial directory.

The archive can be syntax- and unit-tested locally. Actual first-visit time still depends on Supabase response latency, RLS, database region, network quality, and the live number of rows; no production performance measurement is claimed.

## Supabase SQL

Run `supabase/migrations/202612300004_opportunities_fast_order_index.sql` in Supabase SQL Editor to add the range-query index. No schema/data changes are made.
