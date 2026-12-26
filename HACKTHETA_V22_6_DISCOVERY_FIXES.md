# HackTheta v22.6 — Opportunity Discovery Fixes

## What changed

- Added `public/opportunity-search.mjs`, a dependency-free client-side discovery helper.
- Platform cards now act as independent toggle filters. They no longer inject the platform name into the search field or force the Hackathon category.
- Platform matching uses canonical aliases and source metadata (`sourceName`, `sourcePlatform`, provider/source URLs and hostnames). Organiser names are not treated as provider identity.
- Platform and skill cards show selected states and can be deselected by clicking again.
- “Show all platforms” clears only the platform filter. “Clear all filters” continues to reset all discovery controls.
- Skill-card filtering supports related terms such as AI / Artificial Intelligence / ML / LLM and Blockchain / Web3 / Ethereum.
- Search normalizes case, punctuation, whitespace and Unicode; corrects a small set of common misspellings; expands a curated synonym list; applies token coverage and edit-distance matching; and ranks results by relevance.
- Search and skill text inputs use a 140 ms debounce. Existing pagination and page size are preserved.
- Existing country, category, eligibility, location, track, format, level, cost and deadline filters remain separate constraints.

## Root causes found

1. Platform-card click handling selected a dropdown option using a substring match, wrote the platform into the search field, and forced `hackathon` category. These extra filters could hide otherwise valid platform listings.
2. The dropdown filter compared a single source string using exact equality and preferred `sourceName` over `sourcePlatform`, missing hostname and alternate source representations.
3. Skill cards assigned the skill input without toggle behavior or synchronized selected state.
4. Search relied on a single lowercase `includes()` comparison against a limited list of fields. It did not handle spelling variants, abbreviations or related terms.
5. The clear-platform action also reset the opportunity category, an unrelated filter.

## Tests

Added `tests/opportunity-search.test.cjs` covering provider aliases, source URL matching, organizer/provider distinction, IIT Roorkee spelling and abbreviation, AI/Web3/internship intent, unrelated-result rejection and skill synonyms.

Verified in this environment:
- `node --check public/app.js` — passed.
- `node --check public/opportunity-search.mjs` — passed.
- `npm test` — passed: 97 tests, 0 failures.
- `npm run check` — passed: 53 JavaScript files syntax-checked; Vercel function candidates 9/12.

`npm ci --ignore-scripts` did not complete within the available execution window. The repository has no `build` script; it is deployed as a static frontend plus Vercel API functions. Existing tests and project checks ran without installing dependencies because they exercise the checked-in local test utilities. Live Supabase/Firebase authentication, external provider feeds and Vercel deployment were not tested. No database schema or migration change is required for these client-side fixes.

## Deployment

1. Extract the ZIP and open the project root (`HackVerse-main`).
2. Commit and push the complete project to the intended GitHub repository.
3. In Vercel, import that repository and keep the existing project settings. The project has no build command; use the existing root directory and output configuration documented in the repository.
4. Configure the same Supabase, Firebase and other server-side environment variables already used by the existing deployment. Do not add secrets to frontend files.
5. Deploy a Preview first. Sign in and verify the platform cards, skill cards, search, country filter, pagination and combined filters against live opportunity records before promoting to Production.

No database migration is required.
