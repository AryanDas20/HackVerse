const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('public/index.html');
const app = read('public/app.js');
const pitch = read('public/pitch-arena.js');
const css = read('public/hacktheta-v22.9.css');

test('AI Pitch Arena JavaScript and CSS are lazy-loaded only when its route opens', () => {
  assert.doesNotMatch(html, /pitch-arena\.css|pitch-arena\.js/);
  assert.match(app, /import\("\.\/pitch-arena\.js"\)/);
  assert.match(app, /new URL\("\.\/pitch-arena\.css", import\.meta\.url\)/);
  assert.match(app, /if \(view === "pitch-arena"\) void loadPitchArena\(\)/);
  assert.doesNotMatch(pitch, /void onPitchArenaRoute\(\);\s*$/);
});

test('Opportunity rendering avoids hidden route grids and delegates card actions', () => {
  assert.match(app, /preview\.closest\("\[hidden\]"\)/);
  assert.match(app, /full\.closest\("\[hidden\]"\)/);
  assert.match(app, /function bindOpportunityGridActions\(grid\)/);
  assert.match(app, /grid\.dataset\.actionsBound = "true"/);
});

test('Fuzzy opportunity scores are calculated once per event before sorting', () => {
  assert.match(app, /const searchScores = term \? new Map\(\) : null/);
  assert.match(app, /searchScores\.set\(event, searchScore\)/);
  assert.match(app, /list\.sort\(\(a,b\) => searchScores\.get\(b\) - searchScores\.get\(a\)\)/);
});

test('Learning catalogue only rebuilds when its category changes', () => {
  assert.match(app, /panel\.dataset\.renderedCategory === category/);
  assert.match(app, /panel\.dataset\.renderedCategory = category/);
});

test('performance stylesheet removes touch-only decorative animations and respects reduced motion', () => {
  const perf = read('public/hacktheta-v22.9-performance.css');
  assert.match(perf, /@media \(max-width: 820px\), \(hover: none\) and \(pointer: coarse\)/);
  assert.match(perf, /animation: none !important/);
  assert.match(perf, /body\.reduce-motion/);
});
