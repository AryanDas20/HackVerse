# HackTheta v22.8 — Brand lockup and search theme update

## Brand lockup
- Uses the supplied Kyzept geometric K symbol only (cropped from the supplied transparent logo assets).
- Displays **HackTheta** as the primary wordmark.
- Displays **by Kyzept.ai** as the small supporting byline beneath HackTheta.
- Applies the same lockup to the header, footer, sign-in modal and loading splash.
- Uses the white symbol in dark mode and forest-green symbol in light mode.

## Search controls
- Corrected the homepage hero search bar in dark and light themes.
- Corrected the opportunity directory search and skill-search inputs without changing unrelated forms.
- Added visible focus styling and readable placeholder colours in both themes.

## Files
- `public/index.html`
- `public/hacktheta-v22.8-brand-search.css`
- `public/kyzept-symbol-white.png`
- `public/kyzept-symbol-green.png`
- `tests/kyzept-branding.test.cjs`

## Verification
- `node --check public/app.js`: passed.
- `npm test`: 103 tests passed, 0 failed.
- `npm run check`: syntax checks passed for 54 JavaScript files; 9/12 Vercel function slots used.
- No database migration or new dependency required.
