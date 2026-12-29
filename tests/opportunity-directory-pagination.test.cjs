"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appJs = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const dataLayer = fs.readFileSync(path.join(__dirname, "../public/data-layer.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
const schema = fs.readFileSync(path.join(__dirname, "../supabase-opportunities-pagination-v23.2.sql"), "utf8");
const polishCss = fs.readFileSync(path.join(__dirname, "../public/hacktheta-v23.3-polish.css"), "utf8");
const professionalCss = fs.readFileSync(path.join(__dirname, "../public/hacktheta-v24-professional.css"), "utf8");
const socialApi = fs.readFileSync(path.join(__dirname, "../api/social-v13.js"), "utf8");

const extract = (source, start, end) => {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `Missing source marker: ${start}`);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to < 0 ? source.length : to);
};

test("Explore remains hidden until the complete opportunity index has finished loading", () => {
  const loadEvents = extract(appJs, "async function loadEvents(", "\nfunction showMoreOpportunities");
  const fetchAt = loadEvents.indexOf("const snapshot = await getAllDocs");
  const revealAt = loadEvents.indexOf("displayOpportunityRecords(records");
  assert.match(loadEvents, /getAllDocs\(query\(/);
  assert.doesNotMatch(loadEvents, /where\("visibility", "==", "public"\)/);
  assert.match(loadEvents, /orderBy\("__createdAt", "desc"\)/);
  assert.match(loadEvents, /pageSize:\s*1000/);
  assert.match(loadEvents, /concurrency:\s*5/);
  assert.match(loadEvents, /onProgress:\s*\(loaded, total, meta\)/);
  assert.match(loadEvents, /updateExploreLoaderProgress\(loaded, total, meta/);
  assert.doesNotMatch(loadEvents, /displayOpportunityRecords\(batchRecords/);
  assert.ok(fetchAt >= 0 && revealAt > fetchAt, "the first visible render must happen after the full-index promise resolves");
  assert.match(loadEvents, /opportunityIndexReady = true/);
  assert.match(loadEvents, /setExploreLoading\("ready"\)/);
  assert.match(loadEvents, /Explore opens only after every batch has finished/);
  assert.match(loadEvents, /No partial listings have been shown/);
  assert.match(loadEvents, /setOpportunityFiltersBusy\(true\)/);
  assert.match(loadEvents, /setOpportunityFiltersBusy\(false\)/);
  assert.match(appJs, /const OPPORTUNITY_BATCH_SIZE = 24/);
  assert.match(appJs, /hacktheta-opportunities-cache-v4-public/);
  assert.match(appJs, /complete:\s*true/);
  assert.doesNotMatch(loadEvents, /limit\(pageSize\)/);
});

test("full-index reader uses a planner estimate and parallel 1,000-row ranges without waiting on a COUNT scan", () => {
  const getAllDocs = extract(dataLayer, "export async function getAllDocs(", "\nexport async function getDoc(");
  assert.doesNotMatch(getAllDocs, /count:\s*"exact"/);
  assert.match(getAllDocs, /count:\s*"planned"/);
  assert.match(getAllDocs, /safePageSize = Math\.max\(100, Math\.min\(1000/);
  assert.match(getAllDocs, /safeConcurrency = Math\.max\(1, Math\.min\(5/);
  assert.match(getAllDocs, /await Promise\.all\(/);
  assert.match(getAllDocs, /\.range\(offset, offset \+ safePageSize - 1\)/);
  assert.match(getAllDocs, /\.order\("doc_id", \{ ascending: true \}\)/);
  assert.match(getAllDocs, /onProgress\?\./);
  assert.doesNotMatch(getAllDocs, /onBatch/);
  assert.match(getAllDocs, /estimatePromise/);
  assert.match(getAllDocs, /finished = true/);
  assert.match(getAllDocs, /morePagesLikely = !reachedEnd/);
  assert.match(getAllDocs, /: safeConcurrency;/);
  assert.match(getAllDocs, /return makeSnapshot\(rows\)/);
  assert.ok(getAllDocs.indexOf("const first = await buildPage(0)") < getAllDocs.indexOf("await estimatePromise") || !getAllDocs.includes("await estimatePromise"), "first data page must not wait for the planner estimate");
});

test("Show More reveals the next matching records locally and keeps feed order", () => {
  const showMore = extract(appJs, "function showMoreOpportunities(", "\nfunction eventCategoryValue");
  assert.match(showMore, /const before = allEventsVisible/);
  assert.match(showMore, /const list = filteredEvents\(\)/);
  assert.match(showMore, /before \+ OPPORTUNITY_BATCH_SIZE/);
  assert.doesNotMatch(showMore, /eventsLoadInProgress/);
  assert.match(showMore, /renderEvents\(\{ append: true, previousVisible: before \}\)/);
  assert.doesNotMatch(showMore, /fetchNextOpportunityPage|startAfter|opportunityCursor|Math\.random/);
  assert.match(appJs, /const canAppend = append && existingIds\.length === previousVisible/);
  assert.match(appJs, /shown\.slice\(previousVisible\)/);
  assert.doesNotMatch(appJs, /opportunityPreservedPrefix|opportunityCursor|fetchNextOpportunityPage/);
});

test("background index refresh preserves the current visible batch", () => {
  const display = extract(appJs, "function displayOpportunityRecords(", "\nfunction updateOpportunityPager");
  const loadEvents = extract(appJs, "async function loadEvents(", "\nfunction showMoreOpportunities");
  assert.match(display, /visibleCount = OPPORTUNITY_BATCH_SIZE/);
  assert.match(display, /Math\.max\(OPPORTUNITY_BATCH_SIZE, Number\(visibleCount\)/);
  assert.match(loadEvents, /const visibleBeforeLoad = events\.length \? Math\.max\(OPPORTUNITY_BATCH_SIZE, allEventsVisible\)/);
  assert.match(loadEvents, /displayOpportunityRecords\(records, \{ visibleCount: Math\.max\(visibleBeforeLoad, allEventsVisible\) \}\)/);
});

test("directory counts and the selected opportunity type remain visible after filtering", () => {
  assert.match(html, /id="opportunityLoadedNumber"/);
  assert.match(html, /id="opportunityResultType"/);
  const renderEvents = extract(appJs, "function renderEvents(", "\nfunction shareOpportunity");
  assert.match(renderEvents, /events\.length\.toLocaleString\(\)/);
  assert.match(renderEvents, /list\.length\.toLocaleString\(\)/);
  assert.match(renderEvents, /selectedType\.toLowerCase\(\)/);
  assert.match(appJs, /setTimeout\(\(\)=>\{allEventsVisible=24;renderEvents\(\);syncDiscoveryCardStates\(\);\},140\)/);
});

test("opportunity feed order is stable across source refreshes", () => {
  const sort = extract(appJs, "function sortOpportunityFeed(", "\nfunction setOpportunityFiltersBusy");
  assert.match(sort, /firstSeenAt \|\| b\.ingestedAt \|\| b\.createdAt/);
  assert.match(sort, /firstSeenAt \|\| a\.ingestedAt \|\| a\.createdAt/);
  assert.match(sort, /localeCompare/);
  assert.match(html, /<option value="newest">Recently discovered<\/option>/);
});

test("completed and expired opportunities are removed before they can be shown", () => {
  const active = extract(appJs, "function isActiveOpportunity(", "\nfunction sortOpportunityFeed");
  assert.match(active, /completed/);
  assert.match(active, /cancelled/);
  assert.match(active, /archived/);
  assert.match(active, /const deadline = tsMillis\(event\.registrationDeadline\)/);
  assert.match(active, /const eventEnd = tsMillis\(event\.endAt\)/);
  assert.match(active, /if \(deadline && deadline < now\) return false/);
  assert.match(active, /if \(eventEnd && eventEnd < now\) return false/);
});

test("legacy opportunity records retain the stable ordering index", () => {
  assert.match(schema, /documents_hackathons_public_created_idx/);
  assert.match(schema, /created_at DESC, doc_id ASC/);
  assert.match(dataLayer, /__createdAt/);
  assert.match(dataLayer, /order\("created_at"/);
});

test("profile avatars use one canonical image and do not revive a removed provider photo", () => {
  const helper = extract(appJs, "function profileAvatarUrl(", "\nfunction socialAvatar");
  assert.match(helper, /hasOwnProperty\.call\(profile, "avatarUrl"\)/);
  assert.match(helper, /if \(ownCamelValue\) return validUrl\(profile\.avatarUrl\)/);
  assert.match(helper, /if \(ownCamelValue\) return validUrl\(profile\.avatarUrl\);[\s\S]*?return validUrl\(candidate\) \|\| validUrl\(fallback\)/);
  assert.match(helper, /isCurrentMember && publicProfile && profile !== publicProfile/);
  assert.match(appJs, /p\.avatar_url = profileAvatarUrl\(publicProfile, currentUser\.photoURL\) \|\| null/);
  assert.match(appJs, /const avatarUrl = p\.isPublic \? profileAvatarUrl\(p\) : ""/);
  assert.match(appJs, /const authUpdates = \{ displayName: name, photoURL: profile\.avatarUrl \|\| "" \}/);
  assert.match(appJs, /await syncSocialProfile\(profile\)/);
});

test("public profile preview is owner-only and excludes non-public activity", () => {
  assert.match(html, /id="viewPublicProfileBtn"/);
  assert.match(appJs, /preview=public/);
  assert.match(appJs, /id="exitPublicProfilePreview"/);
  assert.match(appJs, /navigateToRoute\("profile"\)/);
  assert.match(socialApi, /body\.publicPreview === true && profile\.id === user\.id/);
  assert.match(socialApi, /body\.publicPreview === true && target\.id === user\.id/);
  assert.match(socialApi, /if \(publicPreview\) query = query\.eq\("visibility", "public"\)/);
  assert.match(socialApi, /if \(publicPreview\) repliesQuery = repliesQuery\.eq\("posts\.visibility", "public"\)/);
  assert.match(socialApi, /publicHackathonCount\(client, profile\.id\)/);
  assert.match(polishCss, /\.btn-preview-exit[^{]*\{[^}]*min-height:58px/s);
});

test("opportunity sharing creates a Kyzept-branded card and includes both destinations", () => {
  assert.match(appJs, /kyzept-ai-logo-white\.png/);
  assert.match(appJs, /OFFICIAL ORGANISER WEBSITE/);
  assert.match(appJs, /EXPLORE ON HACKTHETA/);
  assert.match(appJs, /navigator\.canShare\?\.\(\{ files: \[file\] \}\)/);
  assert.match(appJs, /uploadChatFile\(file, "file", conversationId\)/);
  assert.match(appJs, /async function shareViaWhatsApp\(item, popup = null\)/);
  assert.match(appJs, /data-share-whatsapp/);
  assert.match(appJs, /downloadShareCard\(blob, shareFilename\(normalized\)\)/);
  assert.match(appJs, /Official organiser website: \$\{url\}/);
  assert.match(appJs, /Explore on HackTheta: \$\{hackthetaUrl\}/);
  assert.match(appJs, /shareTextForItem\(\{ \.\.\.item, url, hackthetaUrl:/);
});

test("home capability overview uses a restrained editorial layout and persistent Kyzept branding", () => {
  assert.match(html, /class="hv-feature-grid"/);
  assert.equal((html.match(/class="hv-feature-item"/g) || []).length, 8);
  assert.match(html, /class="kyzept-bg-text"/);
  assert.match(html, /hacktheta-v24-professional\.css/);
  assert.match(polishCss, /@keyframes kyzept-watermark-drift/);
  assert.match(polishCss, /@media\s*\(prefers-reduced-motion:reduce\)/);
});

test("homepage opportunity story replaces preview cards; Explore waits for the complete index", () => {
  const access = extract(appJs, "function updateEventAccessUI()", "\nfunction canonicalOpportunityUrl");
  const loader = extract(appJs, "async function loadEvents(", "\nfunction showMoreOpportunities");
  const details = extract(appJs, "function viewEvent(", "\nasync function loadSaved");
  const route = extract(appJs, "function handleRoute(", "\nlet activeLeaderboardCategory");
  assert.match(access, /homeContent\.hidden = false/);
  assert.match(access, /directoryContent\.hidden = !opportunityIndexReady/);
  assert.doesNotMatch(loader, /if \(!currentUser\)/);
  assert.doesNotMatch(details, /requireAccount\(\)/);
  assert.match(html, /id="discover"[\s\S]*?Go to Explore/);
  assert.doesNotMatch(html, /id="eventGrid"/);
  assert.match(html, /id="exploreLoadingScreen"/);
  assert.match(html, /id="retryExploreLoad"/);
  assert.match(loader, /setExploreLoading\("loading"/);
  assert.match(loader, /setExploreLoading\("ready"/);
  assert.doesNotMatch(loader, /displayOpportunityRecords\(batchRecords/);
  assert.match(loader, /displayOpportunityRecords\(records/);
  assert.match(loader, /opportunityIndexReady = true/);
  assert.match(route, /const requiresMember = !\["home", "opportunities"\]\.includes\(view\)/);
  assert.match(appJs, /opportunity-kyzept-mark/);
  assert.match(appJs, /event-detail-brand/);
  assert.match(appJs, /function saveEvent\(eventId\) \{\n  if \(!requireAccount\(\)\) return;/);
});

test("anonymous opportunity reads are limited to the public hackathons collection", () => {
  const publicRead = extract(dataLayer, "function isPublicHackathonCollection(", "\nfunction fetchRows(");
  const fetch = extract(dataLayer, "async function fetchRows(", "\nexport function query(");
  const fullIndex = extract(dataLayer, "export async function getAllDocs(", "\nexport async function getDoc(");
  const migration = fs.readFileSync(path.join(__dirname, "../supabase-public-hackathons-read-v23.5.sql"), "utf8");
  assert.match(publicRead, /collectionRef\?\.path === "hackathons"/);
  assert.match(fetch, /if \(!isPublicHackathonCollection\(collectionRef\)\) await requireSession\(\)/);
  assert.match(fullIndex, /if \(!isPublicHackathonCollection\(collectionRef\)\) await requireSession\(\)/);
  assert.match(migration, /grant select on table public\.documents to anon/i);
  assert.match(migration, /documents_hackathons_created_public_browse_idx/);
  assert.match(migration, /for select to anon/i);
  assert.match(migration, /collection_path = 'hackathons'/);
  assert.match(migration, /coalesce\(data->>'visibility', 'public'\) = 'public'/);
  assert.doesNotMatch(migration, /for (insert|update|delete) to anon/i);
});

test("legacy records without visibility are included but explicitly private records are excluded", () => {
  const helper = extract(appJs, "function isPublicOpportunity(", "\nfunction isActiveOpportunity");
  const display = extract(appJs, "function displayOpportunityRecords(", "\nfunction updateOpportunityPager");
  assert.ok(helper.includes('event?.visibility ?? "public"'));
  assert.match(helper, /visibility === "public"/);
  assert.match(display, /isPublicOpportunity\(event\) && isActiveOpportunity\(event\)/);
});

test("partial database batches never expose opportunity cards; completed results render once", () => {
  const loadEvents = extract(appJs, "async function loadEvents(", "\nfunction showMoreOpportunities");
  const shareCss = fs.readFileSync(path.join(__dirname, "../public/hacktheta-v23.3-polish.css"), "utf8");
  assert.doesNotMatch(loadEvents, /onBatch:/);
  assert.doesNotMatch(loadEvents, /displayOpportunityRecords\(batchRecords/);
  assert.match(loadEvents, /const snapshot = await getAllDocs/);
  assert.match(loadEvents, /displayOpportunityRecords\(records/);
  assert.ok(loadEvents.indexOf("displayOpportunityRecords(records") > loadEvents.indexOf("const snapshot = await getAllDocs"));
  assert.match(loadEvents, /No partial listings have been shown/);
  assert.ok(shareCss.includes(".share-action-modal .share-opportunity-card { flex:0 0 auto;"));
  assert.match(shareCss, /share-card-brand>img/);
  assert.match(appJs, /share-card-brand"><img src=\"\/kyzept-ai-logo-white\.png\"/);
});

test("v24 Realtime listener and profile network privacy are server-backed", () => {
  const listener = extract(dataLayer, "export function onSnapshot(", "\nexport async function addDoc(");
  assert.match(listener, /postgres_changes/);
  assert.match(listener, /status === \"SUBSCRIBED\"/);
  assert.match(listener, /fallbackMs/);
  assert.match(socialApi, /profile-network-privacy-get/);
  assert.match(socialApi, /profile-network-privacy/);
  assert.match(socialApi, /target\.show_network_counts === false/);
  assert.match(appJs, /function socialAvatarLink\(/);
  assert.match(appJs, /data-social-profile/);
});

test("v24 ordered Supabase migrations and public leaderboard RPC are included", () => {
  const base = path.join(__dirname, "../supabase/migrations");
  const realtime = fs.readFileSync(path.join(base, "202612300001_enable_documents_realtime.sql"), "utf8");
  const privacy = fs.readFileSync(path.join(base, "202612300002_profile_network_privacy.sql"), "utf8");
  const leaderboard = fs.readFileSync(path.join(base, "202612300003_category_leaderboard.sql"), "utf8");
  assert.match(realtime, /alter publication supabase_realtime add table public\.documents/i);
  assert.match(privacy, /show_network_counts boolean not null default true/i);
  assert.match(leaderboard, /create or replace function public\.get_hacktheta_leaderboard/i);
  assert.match(leaderboard, /grant execute .* to anon, authenticated/i);
  assert.doesNotMatch(leaderboard, /\\n/);
});

test("Explore loading shows large real progress/ETA and rotates four local AI/coding scenes every three seconds", () => {
  assert.match(html, /explore-loader-steps/);
  assert.match(html, /exploreLoadingNote/);
  assert.match(html, /id="exploreLoaderPercent"/);
  assert.match(html, /id="exploreLoaderEta"/);
  assert.match(html, /id="exploreLoaderTrack" role="progressbar"/);
  assert.equal((html.match(/data-explore-scene=/g) || []).length, 4);
  assert.match(appJs, /window\.setInterval\(\(\) => setExploreArtwork\(exploreArtworkIndex \+ 1\), 3000\)/);
  assert.match(appJs, /updateExploreLoaderProgress/);
  assert.match(appJs, /formatExploreEta/);
  assert.match(professionalCss, /explore-loader-metric-percent/);
  assert.match(professionalCss, /transition:opacity \.72s/);
  assert.match(professionalCss, /prefers-reduced-motion:reduce/);
  for (const filename of ["explore-ai-workspace.webp", "explore-ai-collaboration.webp", "explore-ai-city-night.webp", "explore-ai-neural-lab.webp"]) {
    assert.ok(fs.existsSync(path.join(__dirname, "../public/assets", filename)), `${filename} should be bundled locally`);
  }
});

test("leaderboard is a standalone authenticated route, not a Messages tab", () => {
  assert.match(appJs, /"leaderboard"/);
  assert.match(appJs, /if \(view === "leaderboard"\).*loadLeaderboard/s);
  assert.match(html, /href="\/leaderboard" data-route="leaderboard">Leaderboard/);
  assert.match(html, /id="leaderboardPage" data-view="leaderboard"/);
  assert.doesNotMatch(html, /data-message-view/);
});


test("v24.4 fast Explore index migration supports stable range ordering", () => {
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612300004_opportunities_fast_order_index.sql"), "utf8");
  assert.match(migration, /create index if not exists documents_hackathons_catalogue_order_v24_4_idx/i);
  assert.match(migration, /on public\.documents \(created_at desc, doc_id asc\)/i);
  assert.match(migration, /where collection_path = 'hackathons'/i);
});
