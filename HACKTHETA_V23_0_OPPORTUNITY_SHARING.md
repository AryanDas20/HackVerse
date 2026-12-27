# HackTheta v23.0 — Shareable opportunity cards

## Fixed
- Opportunity Share now uses a public HackTheta detail URL instead of making the organiser's external registration URL the only shared destination.
- Added a server-rendered public opportunity page at `/opportunity?id=<listing-id>`. It is available to anyone with the link and includes the event title, organiser, description, key facts and official registration link when supplied by the source.
- Added social metadata (Open Graph and Twitter summary tags) so shared links carry the HackTheta name, opportunity title and description into supported messaging and social platforms.
- The share message now includes the opportunity name, HackTheta detail link and official organiser / registration link.
- Added reliable clipboard fallback when the browser does not support the native device share sheet. The fallback copies the entire message instead of downloading an image unexpectedly.
- Added an explicit “Download branded share card” action for users who want a PNG attachment.
- Updated HackTheta chat sharing to retain both the HackTheta detail URL and official source URL.
- Normalised the tracks/tags field before building the share preview so listings with a string instead of an array do not break sharing.

## Deployment note
The public share endpoint uses the existing server-side `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` environment variables. The service-role key is used only by the Vercel function and is never sent to the browser. The endpoint returns details only for records marked `visibility: public`.
