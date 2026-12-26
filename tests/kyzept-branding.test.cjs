const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const legacyCss = fs.readFileSync(path.join(root, 'public/kyzept-branding-v22.7.css'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/hacktheta-v22.8-brand-search.css'), 'utf8');

test('v22.9 bundles the existing visual system in cascade order into one render-blocking stylesheet', () => {
  assert.match(html, /href="\/hacktheta-v22\.9\.css"/);
  assert.doesNotMatch(html, /<link rel="stylesheet" href="(?:styles|workspace|redesign|pitch-arena)\.css"/);
  const bundle = fs.readFileSync(path.join(root, 'public/hacktheta-v22.9.css'), 'utf8');
  const refreshIndex = bundle.indexOf('===== hacktheta-v22.5-refresh.css =====');
  const brandingIndex = bundle.indexOf('===== kyzept-branding-v22.7.css =====');
  const updateIndex = bundle.indexOf('===== hacktheta-v22.8-brand-search.css =====');
  const performanceIndex = bundle.indexOf('===== hacktheta-v22.9-performance.css =====');
  assert.notEqual(refreshIndex, -1);
  assert.ok(brandingIndex > refreshIndex);
  assert.ok(updateIndex > brandingIndex);
  assert.ok(performanceIndex > updateIndex);
  assert.doesNotMatch(bundle, /@import url\('https:\/\/fonts\.googleapis\.com/);
});

test('header, footer, sign-in modal and loading splash use the Kyzept symbol with HackTheta name', () => {
  for (const section of ['class="topbar"', 'class="footer', 'class="modal-brand"', 'class="hv-boot-brand"']) {
    const start = html.indexOf(section);
    assert.notEqual(start, -1, `missing ${section}`);
    const snippet = html.slice(start, start + 900);
    assert.match(snippet, /kyzept-symbol-white\.png/);
    assert.match(snippet, /kyzept-symbol-green\.png/);
    assert.match(snippet, /<strong>HackTheta<\/strong>/);
    assert.match(snippet, /<small>by Kyzept\.ai<\/small>/);
  }
  for (const file of ['kyzept-symbol-white.png', 'kyzept-symbol-green.png']) {
    const asset = fs.readFileSync(path.join(root, 'public', file));
    assert.equal(asset.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
});

test('background typography stays decorative and does not intercept interaction', () => {
  assert.match(html, /class="kyzept-bg-text" aria-hidden="true"/);
  assert.match(legacyCss, /\.kyzept-bg-text\s*\{[^}]*z-index:\s*-1/s);
  assert.match(legacyCss, /\.kyzept-bg-text\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(legacyCss, /\.kyzept-bg-primary[\s\S]*?opacity:\s*\.0/);
});

test('light mode swaps to a contrasting green symbol', () => {
  assert.match(css, /body\.light \.brand-symbol-dark\s*\{\s*display:\s*none/s);
  assert.match(css, /body\.light \.brand-symbol-light\s*\{\s*display:\s*block/s);
});

test('brand lockup presents HackTheta as the primary name and Kyzept.ai as the small byline', () => {
  assert.match(css, /\.brand-name-wrap strong[\s\S]*?font:[^;]*Space Grotesk/s);
  assert.match(css, /\.brand-name-wrap small[\s\S]*?font:[^;]*DM Sans/s);
});

test('homepage and opportunity search bars have explicit dark and light theme colors', () => {
  assert.match(css, /\.hero-search\s*\{[^}]*background:\s*#20392c/s);
  assert.match(css, /body\.light \.hero-search\s*\{[^}]*background:\s*#fffdf7/s);
  assert.match(css, /#eventSearch/);
  assert.match(css, /body\.light #eventSearch/);
});
