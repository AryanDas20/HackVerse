# HackVerse hackathon discovery coverage

HackVerse uses several independent public discovery routes rather than relying on one platform. It cannot promise every hackathon on the internet: some events are private, login-only, posted in closed communities, unindexed, or available only through provider-approved APIs. This pipeline is designed to maximise publicly discoverable coverage and make source failures/caps visible.

## Sources currently scanned

### Direct platform connectors

- Unstop current `search-new` endpoint with legacy `search-result` fallback — up to 120 pages per endpoint. The scanner honours returned pagination metadata and does not stop just because the provider returned fewer rows than the requested page size (Unstop may cap a response at 10 rows). It stops on an empty page or repeated-page fingerprint when metadata is absent, and merges the legacy endpoint if the current endpoint is partial.
- Devpost — paginated direct listing connector.
- Devfolio — paginated direct listing connector.
- HackerEarth — public events listing connector.

### Public aggregators and calendars

- Brabble.ai hackathons RSS feed and supported platform feeds (Unstop, Devpost, Devfolio, MLH, HackerEarth, Hack Club, ETHGlobal, and other configured feeds).
- Brabble.ai paginated `hub=hackathons` API when its API key is configured.
- Hackalendar RSS feed and its free public JSON API (paged using `meta.nextOffset`).
- Hackathon Tracker new-listings RSS feed.
- Open Hackathons community JSON catalogue. This source is supplementary; records with expired submission periods are rejected even when the upstream `isOpen` flag is stale.

### Additional public catalogues

The HTML/sitemap catalogue scanner also checks supported public event catalogues such as MLH Hack Days, Hack2Skill, DoraHacks, ETHGlobal, NASA Space Apps, and lablab.ai. These pages can change their markup or pagination, so their health is recorded in `discoverySources` and their records are not treated as guaranteed complete.

## Enable the Brabble API for the broadest feed

The Brabble API requires a free API key. RSS feeds remain enabled without this key, but the API offers paginated access to the full hackathons hub.

1. Sign in at <https://brabble.ai/dashboard>.
2. Open **Developer settings** and generate/copy the API key. The provider shows it once.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret**.
4. Set the secret name to `HACKVERSE_BRABBLE_API_KEY` and paste the key as its value.
5. Run **Actions → HackVerse Automatic Hackathon Discovery → Run workflow** once to verify it.

The workflow already maps that secret to the server-side discovery runner. The key is not sent to the browser. Brabble documents a 200-row maximum page size and a 1,000-request daily free quota; this pipeline requests at most 30 pages per scheduled run (four scheduled runs per day) and automatically stops when the API reports the end of the catalogue.

## Refresh schedule and monitoring

- GitHub Actions runs discovery every six hours.
- You can also trigger the workflow manually from the Actions tab.
- The admin **Discovery Sources** panel shows last checked time, fetched/imported counts, errors, and pagination warnings. The public website now follows the database cursor until all public pages are loaded; the previous three-page (1,500-record) UI ceiling has been removed.
- A source that reaches a configured page cap is marked with a warning rather than silently presented as complete.
- New public RSS sources can be added from the admin source manager. Use feeds you are permitted to ingest and retain the source's attribution and original registration URL.

## Data quality and deduplication

- Listings with an expired submission deadline or event end date are excluded by the source parser where dates are available.
- The same event discovered from multiple feeds is merged using the source URL, organiser, and date/location evidence.
- Identical titles from different organisers are kept as separate events. When the same organiser reuses a title for a different dated edition, those editions are also kept separate.
- Details are attributed to the source provider; users should verify deadlines and eligibility on the original organiser page before applying.

## Important boundary

This is broad public-web discovery, not a guarantee that every event on every website has been captured. Coverage depends on public feeds/APIs, provider pagination and availability, rate limits, robots/terms, and whether the event is indexed. Private or login-gated sources need an approved integration or an organiser-submitted public link; HackVerse should not bypass access controls.
