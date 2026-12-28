# HackTheta v23.3 — Profile, discovery and sharing refresh

## What changed

- **One profile-photo source of truth:** signed-in member cards resolve their avatar through the canonical profile record. Clearing a photo now stays cleared instead of falling back to an older provider image. Community profile synchronization is awaited and reports failures.
- **Public profile preview:** the owner can open their own profile in visitor mode. Private profile content remains hidden, and a large, obvious **Exit preview** control returns to the account profile.
- **Complete opportunity index:** the directory reads all public opportunity documents in bounded batches, caches the complete index locally, and enables search and filters against that in-memory list. A usable cached index stays interactive while a fresh background read runs.
- **Predictable progressive display:** the directory reveals the next 24 matching records in the original stable order, without fetching a new page on every click. It reports the active opportunities loaded, the filtered match count, and the selected opportunity type.
- **Branded sharing:** opportunity shares generate a Kyzept.ai-branded square PNG with the official organiser website and HackTheta directory URL. Device sharing includes the card file where supported; WhatsApp flow saves the card for attachment and pre-fills both links; chat shares upload the card where possible.
- **Visual refresh:** expanded illustrated feature cards on the home page, a more expressive filter panel, a persistent low-contrast Kyzept.ai watermark, and motion that respects reduced-motion preferences.

## Validation

- `npm test` — automated test suite.
- `npm run check` — project syntax / configuration checks and Vercel function-count check.
- HTML IDs checked for duplicates.

## Deployment note

This update changes both browser code and the `api/social-v13.js` endpoint. Deploy the complete project to the hosting environment for the profile preview and sync behavior to take effect. Live Supabase accounts and production hosting were not available in this local validation session, so verify the account/profile and opportunity flows after deployment.
