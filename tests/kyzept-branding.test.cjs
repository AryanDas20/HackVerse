const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/kyzept-branding-v22.7.css'), 'utf8');

test('Kyzept.ai branding stylesheet is loaded after the existing theme styles', () => {
  const refreshIndex = html.indexOf('href="hacktheta-v22.5-refresh.css"');
  const brandingIndex = html.indexOf('href="kyzept-branding-v22.7.css"');
  assert.notEqual(refreshIndex, -1);
  assert.ok(brandingIndex > refreshIndex);
});

test('header, footer, sign-in modal and loading splash reference the new logo assets', () => {
  assert.match(html, /class="topbar"[\s\S]*?kyzept-ai-logo-white\.png/);
  assert.match(html, /class="footer[\s\S]*?kyzept-ai-logo-white\.png/);
  assert.match(html, /class="modal-brand"[\s\S]*?kyzept-ai-logo-white\.png/);
  assert.match(html, /class="hv-boot-brand"[\s\S]*?kyzept-ai-logo-white\.png/);
  for (const file of ['kyzept-ai-logo-white.png', 'kyzept-ai-logo-green.png']) {
    const asset = fs.readFileSync(path.join(root, 'public', file));
    assert.equal(asset.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
});

test('background typography stays decorative and does not intercept interaction', () => {
  assert.match(html, /class="kyzept-bg-text" aria-hidden="true"/);
  assert.match(css, /\.kyzept-bg-text\s*\{[^}]*z-index:\s*-1/s);
  assert.match(css, /\.kyzept-bg-text\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.kyzept-bg-primary[\s\S]*?opacity:\s*\.0/);
});

test('light mode swaps to a contrasting forest-green logo', () => {
  assert.match(css, /body\.light \.brand-logo-dark\s*\{\s*display:\s*none/s);
  assert.match(css, /body\.light \.brand-logo-light\s*\{\s*display:\s*block/s);
});
