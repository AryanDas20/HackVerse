# HackTheta v22.9 — Performance and responsiveness update

## What changed

- Consolidated the existing ordered visual stylesheets into `public/hacktheta-v22.9.css`, reducing the initial page from 20+ render-blocking CSS requests to one while preserving the original cascade order.
- Removed the duplicate Google Fonts `@import`; the existing single Google Fonts link in `index.html` remains and uses `display=swap`.
- AI Pitch Arena is now lazy-loaded: its JavaScript module and dedicated stylesheet are requested only when the user opens that route. This reduces work on the home page and every other route without removing the feature.
- Opportunity filtering stores each event's fuzzy-search score once and reuses that score for sorting rather than recalculating it during every sort comparison.
- Learning-provider cards are rebuilt only when the selected opportunity category changes, not on each search keystroke.
- Opportunity card actions now use one delegated listener per grid instead of reattaching listeners to each rendered card.
- Hidden route grids are not rebuilt while their route is inactive; the active route renders its content when opened.
- Added touch-device animation limits and explicit reduced-motion handling while preserving normal desktop interaction feedback.
- Kept the existing data model, authentication, Supabase/Firebase integrations, responsive page structure and feature routes intact.

## Validation

Run `npm test` and `npm run check` from the project root. Browser/Lighthouse, CPU-throttled, real-network and physical-device measurements are not available in this offline editing environment, so no frame-rate or Lighthouse score is claimed. The changes remove known avoidable work and initial assets; actual performance should still be checked on the target devices after deployment.

## Deployment

Deploy the complete project. The homepage now references `public/hacktheta-v22.9.css`. Keep the existing CSS source files in the archive for maintainability; they are compiled in the bundle in the same order as the previous HTML links. `pitch-arena.css` and `pitch-arena.js` remain separate and are downloaded on the first visit to AI Pitch Arena. No database migration or new environment variable is required.
