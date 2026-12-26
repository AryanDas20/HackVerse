# HackVerse v22.4 — discovery and directory fixes

## Fixed in this package

- The Unstop connector now uses the current public `search-new` browse endpoint and falls back to `search-result` if the first endpoint errors or returns no listings.
- Unstop is paged at 10 rows per page (the currently observed browse-page size), with up to 120 pages per endpoint.
- Pagination follows metadata where available. If metadata is missing, it continues through short pages until an empty or repeated page proves the end. Repeated pages are detected to avoid infinite loops.
- If the primary Unstop endpoint only returns a partial result, HackVerse tries the fallback endpoint and merges unique listings from both.
- Current Unstop fields such as `opportunityId`, `organizerName`, `url`, `registrationOpen`, `requiredSkills`, and `prizes` are mapped into HackVerse records.
- A generic `endDate` no longer causes a listing to be rejected when Unstop explicitly reports that registration is open. Only actual registration deadline fields are used to expire an open listing.
- The public website no longer stops loading after three 500-record pages (1,500 listings). It follows the database cursor until the last page, with repeat-cursor protection.
- Discovery Sources health information stores the actual endpoint used, number of pages fetched, and any truncation/provider warnings.
- Added regression tests for short pages, nested pagination metadata, ignored page parameters, repeated pages, fallback merging, active registrations, and directory page loading.

## Deploy and verify

1. Replace the repository contents with this package and push the changes to the repository's deployment branch.
2. In GitHub, open **Actions → HackVerse Automatic Hackathon Discovery → Run workflow**.
3. Open the workflow run and inspect the `direct:Unstop` log line. It should report the number fetched and how many were published/updated. Check any provider warning or error instead of assuming the scan completed.
4. Verify that GitHub Actions has the `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` repository secrets. `HACKVERSE_BRABBLE_API_KEY` is optional; the independent Unstop connector does not depend on it.
5. Once the code is pushed, Vercel should redeploy the website if the repository is connected to that project. Refresh the site and force-refresh the opportunity feed.

The automated tests use mocked provider responses; a live Unstop ingestion run still needs to be verified in the user's GitHub Actions environment with their Supabase credentials. No crawler can guarantee every event on the entire internet, particularly private/login-only or unindexed listings.
