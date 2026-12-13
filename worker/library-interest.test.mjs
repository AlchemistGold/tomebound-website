// Unit tests for the library interest endpoint.
// Run: node --test worker/library-interest.test.mjs
// Uses Node's built-in fetch API globals and a fake KV binding; no
// Cloudflare runtime needed. The SEND_EMAIL binding is omitted, which
// also covers the "email binding absent" path.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.js';
import { validateSubmission } from './validate.js';

const VALID = {
  library: 'Example Public Library',
  town_state: 'Exampleton, WI',
  name: 'Jordan Librarian',
  email: 'Jordan@ExampleLibrary.org',
  role: 'youth-services',
  interests: ['pilot-program', 'beta-testing'],
  utm_source: 'cheap-seats',
  utm_medium: 'video',
  referrer: 'https://example.org/post',
};

function fakeEnv() {
  const store = new Map();
  return {
    store,
    LIBRARY_INTEREST: {
      put: async (key, value) => store.set(key, value),
    },
    ASSETS: {
      fetch: async () => new Response('static asset', { status: 200 }),
    },
  };
}

const ctx = { waitUntil: (p) => p };

function post(fields, { json = true } = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) value.forEach((v) => body.append(key, v));
    else body.append(key, value);
  }
  return new Request('https://tomeboundtactics.com/api/library-interest', {
    method: 'POST',
    headers: json ? { accept: 'application/json' } : { accept: 'text/html' },
    body,
  });
}

test('validateSubmission accepts a valid submission and cleans it', () => {
  const { ok, record } = validateSubmission({
    ...VALID,
    library: '  Example   Public Library ',
    interests: ['pilot-program', 'pilot-program', 'bogus'],
  });
  assert.equal(ok, true);
  assert.equal(record.library, 'Example Public Library');
  assert.equal(record.email, 'jordan@examplelibrary.org');
  assert.deepEqual(record.interests, ['pilot-program']);
  assert.deepEqual(record.utm, { source: 'cheap-seats', medium: 'video' });
});

test('validateSubmission rejects missing/invalid fields', () => {
  const { ok, errors } = validateSubmission({
    library: '',
    town_state: '',
    name: '',
    email: 'not-an-email',
    role: 'principal',
    interests: [],
  });
  assert.equal(ok, false);
  assert.deepEqual(Object.keys(errors).sort(), [
    'email',
    'interests',
    'library',
    'name',
    'role',
    'town_state',
  ]);
});

test('validateSubmission flags the honeypot', () => {
  const result = validateSubmission({ ...VALID, website: 'http://spam.example' });
  assert.equal(result.honeypot, true);
  assert.equal(result.record, null);
});

test('POST stores the submission in KV and returns confirmation JSON', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post(VALID), env, ctx);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.match(data.message, /Pilot places are limited/);

  assert.equal(env.store.size, 1);
  const [[key, value]] = [...env.store.entries()];
  assert.match(key, /^library-interest:\d{4}-\d{2}-\d{2}T/);
  const stored = JSON.parse(value);
  assert.equal(stored.library, 'Example Public Library');
  assert.equal(stored.role, 'youth-services');
  assert.deepEqual(stored.interests, ['pilot-program', 'beta-testing']);
  assert.equal(stored.utm.source, 'cheap-seats');
  assert.ok(stored.id && stored.submitted_at);
});

test('honeypot submission looks successful but stores nothing', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post({ ...VALID, website: 'spam' }), env, ctx);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(env.store.size, 0);
});

test('invalid submission returns 422 with field errors, stores nothing', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post({ ...VALID, email: 'nope' }), env, ctx);
  assert.equal(res.status, 422);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.ok(data.errors.email);
  assert.equal(env.store.size, 0);
});

test('no-JS form post returns an HTML confirmation page', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post(VALID, { json: false }), env, ctx);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /Thank you/);
  assert.equal(env.store.size, 1);
});

test('GET on the endpoint is 405; unknown /api route is 404', async () => {
  const env = fakeEnv();
  const get = await worker.fetch(
    new Request('https://tomeboundtactics.com/api/library-interest'),
    env,
    ctx,
  );
  assert.equal(get.status, 405);
  const other = await worker.fetch(
    new Request('https://tomeboundtactics.com/api/nope', { method: 'POST' }),
    env,
    ctx,
  );
  assert.equal(other.status, 404);
});

test('non-API requests fall through to static assets', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(
    new Request('https://tomeboundtactics.com/libraries/'),
    env,
    ctx,
  );
  assert.equal(await res.text(), 'static asset');
});

test('KV failure returns 500 with mailto fallback, not a crash', async () => {
  const env = fakeEnv();
  env.LIBRARY_INTEREST.put = async () => {
    throw new Error('kv down');
  };
  const res = await worker.fetch(post(VALID), env, ctx);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /castspells@tomeboundtactics\.com/);
});
