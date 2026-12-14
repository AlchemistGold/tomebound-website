// Unit tests for the beta feedback endpoint.
// Run: node --test worker/feedback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.js';
import { validateFeedback } from './validate-feedback.js';

const VALID = {
  category: 'queue-matchmaking',
  what_happened: 'Waited in queue.\n\nBackfill offer never appeared.',
  expected: 'Offer at 45 seconds.',
  device_os: 'Pixel 8, Android 15',
  app_version: '0.9.2',
  beta_ring: 'community',
  email: 'Tester@Example.org',
  utm_source: 'discord',
  referrer: 'https://example.org/post',
};

function fakeEnv() {
  const store = new Map();
  return {
    store,
    FEEDBACK: { put: async (key, value) => store.set(key, value) },
    LIBRARY_INTEREST: { put: async () => {} },
    ASSETS: { fetch: async () => new Response('static asset', { status: 200 }) },
  };
}

const ctx = { waitUntil: (p) => p };

function post(fields, { json = true } = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return new Request('https://tomeboundtactics.com/api/feedback', {
    method: 'POST',
    headers: json ? { accept: 'application/json' } : { accept: 'text/html' },
    body,
  });
}

test('validateFeedback accepts valid, cleans, keeps paragraphs', () => {
  const { ok, record } = validateFeedback(VALID);
  assert.equal(ok, true);
  assert.equal(record.email, 'tester@example.org');
  assert.match(record.what_happened, /queue\.\n\nBackfill/);
  assert.deepEqual(record.utm, { source: 'discord' });
});

test('optional fields may be empty; ring defaults to visiting', () => {
  const { ok, record } = validateFeedback({
    category: 'bug',
    what_happened: 'Crash on scan.',
  });
  assert.equal(ok, true);
  assert.equal(record.beta_ring, 'visiting');
  assert.equal(record.email, '');
});

test('rejects bad category, empty what_happened, bad email/ring', () => {
  const { ok, errors } = validateFeedback({
    category: 'praise',
    what_happened: '  ',
    beta_ring: 'press',
    email: 'nope',
  });
  assert.equal(ok, false);
  assert.deepEqual(Object.keys(errors).sort(), [
    'beta_ring', 'category', 'email', 'what_happened',
  ]);
});

test('honeypot flagged', () => {
  assert.equal(validateFeedback({ ...VALID, website: 'spam' }).honeypot, true);
});

test('POST stores in FEEDBACK KV, returns confirmation', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post(VALID), env, ctx);
  assert.equal(res.status, 200);
  assert.match((await res.json()).message, /feedback is recorded/);
  assert.equal(env.store.size, 1);
  const [[key, value]] = [...env.store.entries()];
  assert.match(key, /^feedback:\d{4}-\d{2}-\d{2}T/);
  const stored = JSON.parse(value);
  assert.equal(stored.category, 'queue-matchmaking');
  assert.equal(stored.beta_ring, 'community');
  assert.ok(stored.id && stored.submitted_at);
});

test('honeypot looks successful, stores nothing', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post({ ...VALID, website: 'spam' }), env, ctx);
  assert.equal(res.status, 200);
  assert.equal(env.store.size, 0);
});

test('invalid returns 422, stores nothing', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post({ ...VALID, category: 'x' }), env, ctx);
  assert.equal(res.status, 422);
  assert.ok((await res.json()).errors.category);
  assert.equal(env.store.size, 0);
});

test('no-JS post returns HTML confirmation with feedback back link', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post(VALID, { json: false }), env, ctx);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Thank you/);
  assert.match(html, /href="\/feedback\/"/);
  assert.equal(env.store.size, 1);
});

test('GET is 405', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(
    new Request('https://tomeboundtactics.com/api/feedback'), env, ctx);
  assert.equal(res.status, 405);
});

test('KV failure returns 500 with mailto fallback', async () => {
  const env = fakeEnv();
  env.FEEDBACK.put = async () => { throw new Error('kv down'); };
  const res = await worker.fetch(post(VALID), env, ctx);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /castspells@tomeboundtactics\.com/);
});
