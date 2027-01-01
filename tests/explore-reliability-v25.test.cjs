const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('public/app.js');
const data = read('public/data-layer.js');
const html = read('public/index.html');
const css = read('public/hacktheta-v24-professional.css');
const sql = read('supabase-opportunity-index-v25.sql');

test('Explore uses IndexedDB for the complete opportunity index and keeps localStorage as fallback', () => {
  assert.match(app, /indexedDB\.open\(OPPORTUNITY_CACHE_DB, 1\)/);
  assert.match(app, /objectStore\("catalogues"\)\.get\("public-opportunities"\)/);
  assert.match(app, /objectStore\("catalogues"\)\.put\(payload\)/);
  assert.match(app, /localStorage\.getItem\(OPPORTUNITY_CACHE_KEY/);
  assert.match(app, /serialized\.length < 3_700_000/);
});

test('Explore blocks duplicate catalogue requests before awaiting its cache', () => {
  const load = app.slice(app.indexOf('async function loadEvents('), app.indexOf('\nfunction showMoreOpportunities'));
  assert.ok(load.indexOf('eventsLoadInProgress = true;') < load.indexOf('await readOpportunityCache'));
  assert.match(load, /timeoutMs: 48000/);
  assert.match(load, /retries: 2/);
  assert.match(load, /cached\?\.complete[\s\S]*?cached\.records/);
});

test('full-index Supabase reads support timeout, abort and one transient retry', () => {
  const fullIndex = data.slice(data.indexOf('export async function getAllDocs('), data.indexOf('\nexport async function getDoc('));
  assert.match(fullIndex, /timeoutMs = 48000/);
  assert.match(fullIndex, /new AbortController\(\)/);
  assert.match(fullIndex, /controller\.abort\(/);
  assert.match(fullIndex, /request\.abortSignal\(controller\.signal\)/);
  assert.match(fullIndex, /attempt >= safeRetries/);
  assert.match(fullIndex, /The complete opportunity index took too long to respond/);
});

test('Explore loader is light, rectangular, and uses a real percentage width', () => {
  const loader = html.slice(html.indexOf('id="exploreLoadingScreen"'), html.indexOf('id="opportunitiesContent"'));
  assert.match(loader, /id="exploreLoaderBar"/);
  assert.match(loader, /data-explore-scene="3"/);
  assert.doesNotMatch(loader, /loader-ring|loader-core/);
  assert.match(css, /\.explore-loading-screen\s*\{[\s\S]*?background:linear-gradient\(135deg,#f7faf7/);
  assert.match(css, /\.explore-loader-track i\s*\{[\s\S]*?width:0%/);
  assert.match(css, /\.explore-loader-visual\s*\{[\s\S]*?min-width:0/);
});

test('homepage contains eight illustrated destination cards and the dashboard opportunity visual', () => {
  const cards = html.match(/class="hv-feature-item"/g) || [];
  const illustrations = html.match(/class="hv-feature-illustration"/g) || [];
  assert.equal(cards.length, 8);
  assert.equal(illustrations.length, 8);
  assert.match(html, /class="hv-index-window"/);
  for (const href of ['/opportunities', '/people', '/messages', '/feed', '/career', '/pitch-arena', '/aiwish', '/news']) {
    assert.ok(html.includes(`href="${href}"`), `missing destination ${href}`);
  }
});

test('builds are cached after first-page render and engagement does not block first paint', () => {
  const loader = app.slice(app.indexOf('async function loadBuilderFeed('), app.indexOf('\nfunction openBuilderPostComposer'));
  assert.ok(loader.indexOf('renderBuilderFeed();') < loader.indexOf('const engagementPromise'));
  assert.match(loader, /writeBuilderFeedCache\(\);/);
  assert.match(loader, /Promise\.race\(/);
  assert.match(loader, /4200/);
});

test('Supabase v25 migration grants read-only access and indexes public opportunities', () => {
  assert.match(sql, /grant select on table public\.documents to anon, authenticated/i);
  assert.match(sql, /documents_hackathons_public_catalogue_v25_idx/);
  assert.match(sql, /for select to anon/i);
  assert.match(sql, /for select to authenticated/i);
  assert.doesNotMatch(sql, /for (insert|update|delete) to anon/i);
});


test('v27 public opportunity RLS policy supports signed-in and signed-out readers', () => {
  const migration = read('supabase-opportunity-directory-v27.sql');
  assert.match(migration, /grant select on table public\.documents to anon, authenticated/i);
  assert.match(migration, /for select to anon, authenticated/i);
  assert.match(migration, /coalesce\(data->>'visibility', 'public'\) = 'public'/i);
  assert.match(migration, /documents_hackathons_public_v27_idx/);
  assert.doesNotMatch(migration, /for (insert|update|delete) to anon, authenticated/i);
});

test('v27 keeps the established green palette and limits polish to card surfaces', () => {
  const polish = read('public/hacktheta-v27-card-polish.css');
  assert.match(polish, /--ht-card-tint/);
  assert.match(polish, /\.event-card/);
  assert.match(polish, /\.leaderboard-row/);
  assert.doesNotMatch(polish, /body\s*\{[^}]*background:/s);
  assert.match(read('public/index.html'), /hacktheta-v27-card-polish\.css/);
});
