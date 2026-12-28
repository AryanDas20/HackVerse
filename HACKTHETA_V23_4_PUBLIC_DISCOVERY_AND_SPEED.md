# HackTheta v23.4 — Public Opportunity Discovery & UI Speed

## Opportunity discovery
- Home-page opportunity preview is visible to signed-out visitors (first four active records).
- The full opportunity directory and read-details modal are publicly browsable.
- Saving opportunities and personal shortlists remain account-protected.
- Full-index loading uses a branded animated progress panel and continues in bounded parallel batches.
- Opportunity cards use a source cover image when available, otherwise the existing gradient art, with a Kyzept.ai brand mark.
- Read-details modal has a branded hero, cover image support, and larger responsive actions.

## Validation
- `npm run check`: passed; 55 JavaScript files checked; 9/12 Vercel function slots used.
- `npm test`: 120 tests passed, including a regression test for public preview and details access.

## Deployment note
This is a source update only. Deploy the full project to Vercel and confirm the production database's public-read policy for records marked `visibility = public`. No credentials or database policy changes were made in this update.
