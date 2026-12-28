# HackTheta v23.5 — Public opportunities and share preview hotfix

## Fixes
- Public visitors can read the `hackathons` collection through the data adapter without creating an account. This read is still constrained by Supabase row-level security.
- The public-read policy exposes only `hackathons` documents that are explicitly public or are legacy listings with no `visibility` field. No anonymous write policy is added.
- Removed the client-side `visibility = public` equality filter from the listing query because it excluded legitimate legacy documents with no visibility property. The app mirrors the database policy and excludes explicitly private, moderation, or otherwise non-public records.
- The homepage now renders its first opportunity batch (100 records fetched in the first request, first four cards shown) while the remaining index pages load in parallel. This avoids holding the home preview until the full catalogue has finished.
- Opportunity share preview cards no longer shrink into a clipped strip in the fixed-height share modal, and the preview now displays the actual Kyzept.ai logo.
- Home and full-directory access gates are removed from the public opportunity experience. Save/shortlist actions remain account-protected.

## One-time database step
Run `supabase-public-hackathons-read-v23.5.sql` in the Supabase SQL Editor for the production project. The frontend cannot override database RLS. This grants `anon` SELECT only; RLS limits the rows to public hackathon listings. The v4 browser-cache key also invalidates potentially incomplete v23.4 cached indexes automatically.

## Deploy
Deploy the complete project folder to Vercel after applying the SQL migration. The v4 cache key invalidates old indexes from the strict-visibility release. No manual browser-cache clearing should be necessary.
