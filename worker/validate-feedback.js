// Validation for the beta feedback form (POST /api/feedback).
// Pure functions, unit-tested with plain Node (feedback.test.mjs).
// Mirrors validate.js (library interest).

export const CATEGORIES = [
  'bug',
  'balance',
  'onboarding',
  'story-riddle',
  'queue-matchmaking',
  'other',
];

export const BETA_RINGS = ['library', 'community', 'visiting'];

const LIMITS = {
  what_happened: 4000,
  expected: 2000,
  device_os: 120,
  app_version: 60,
  email: 254,
  utm: 200,
  referrer: 500,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// Long text keeps paragraph breaks; other controls stripped so nothing
// can inject an email header (these fields only ever go in the body).
function cleanMultiline(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

export function validateFeedback(raw) {
  const errors = {};

  if (clean(raw.website, 200)) {
    return { ok: false, honeypot: true, errors: {}, record: null };
  }

  const category = clean(raw.category, 40);
  const whatHappened = cleanMultiline(raw.what_happened, LIMITS.what_happened);
  const expected = cleanMultiline(raw.expected, LIMITS.expected);
  const deviceOs = clean(raw.device_os, LIMITS.device_os);
  const appVersion = clean(raw.app_version, LIMITS.app_version);
  const betaRing = clean(raw.beta_ring, 40);
  const email = clean(raw.email, LIMITS.email).toLowerCase();

  if (!CATEGORIES.includes(category)) errors.category = 'Please choose a category.';
  if (!whatHappened) errors.what_happened = 'Please tell us what happened.';
  if (betaRing && !BETA_RINGS.includes(betaRing)) {
    errors.beta_ring = 'Please choose your beta ring.';
  }
  if (email && !EMAIL_RE.test(email)) {
    errors.email = 'That contact email does not look valid.';
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, honeypot: false, errors, record: null };
  }

  const utm = {};
  for (const key of ['source', 'medium', 'campaign', 'term', 'content']) {
    const value = clean(raw[`utm_${key}`], LIMITS.utm);
    if (value) utm[key] = value;
  }

  return {
    ok: true,
    honeypot: false,
    errors: {},
    record: {
      category,
      what_happened: whatHappened,
      expected,
      device_os: deviceOs,
      app_version: appVersion,
      beta_ring: betaRing || 'visiting',
      email,
      utm,
      referrer: clean(raw.referrer, LIMITS.referrer),
    },
  };
}
