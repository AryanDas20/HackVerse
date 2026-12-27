const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

process.env.SUPABASE_URL ||= 'https://unit-test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role';
let records = {};
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === '@supabase/supabase-js') {
    return {
      createClient() {
        return {
          from(table) {
            assert.equal(table, 'documents');
            const filters = {};
            const chain = {
              select() { return chain; },
              eq(field, value) { filters[field] = value; return chain; },
              async maybeSingle() {
                const id = filters.doc_id;
                const event = records[id];
                return { data: event ? { data: event } : null, error: null };
              }
            };
            return chain;
          }
        };
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const handler = require('../api/opportunity-share.js');
Module._load = originalLoad;

function invoke({ method = 'GET', id = 'event-123', event = null } = {}) {
  records = event ? { [id]: event } : {};
  const req = { method, query: { id }, headers: { host: 'hackverse-theta.vercel.app', 'x-forwarded-proto': 'https' } };
  const response = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
    json(body) { this.body = body; return this; }
  };
  return handler(req, response).then(() => response);
}

test('public opportunity share route renders a public details page and social metadata', async () => {
  const response = await invoke({ event: {
    visibility: 'public',
    title: 'Agentic AI Buildathon',
    organizer: 'Example University',
    sourceName: 'Unstop',
    category: 'hackathon',
    summary: 'Build an agentic AI solution.',
    registrationDeadline: '2027-01-15T00:00:00.000Z',
    officialRegistrationUrl: 'https://example.org/register'
  } });
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /Agentic AI Buildathon \| HackTheta/);
  assert.match(response.body, /og:title/);
  assert.match(response.body, /HackTheta details: https:\/\/hackverse-theta\.vercel\.app\/opportunity\?id=event-123/);
  assert.match(response.body, /https:\/\/example\.org\/register/);
  assert.match(response.body, /Share this opportunity/);
});

test('private and missing opportunities are not disclosed by the public share route', async () => {
  const response = await invoke({ event: { visibility: 'private', title: 'Secret event' } });
  assert.equal(response.statusCode, 404);
  assert.doesNotMatch(response.body, /Secret event/);
});

test('invalid IDs and unsupported methods are rejected', async () => {
  const invalid = await invoke({ id: '../private' });
  assert.equal(invalid.statusCode, 400);
  const method = await invoke({ method: 'POST' });
  assert.equal(method.statusCode, 405);
});
