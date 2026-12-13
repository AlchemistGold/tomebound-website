// Validation for the library interest form (POST /api/library-interest).
// Pure functions with no Worker/runtime dependencies, so they can be
// unit-tested with plain Node (see library-interest.test.mjs).

export const ROLES = ['director', 'youth-services', 'adult-services', 'other'];

export const INTERESTS = [
  'pilot-program',
  'release-event',
  'beta-testing',
  'just-information',
];

const LIMITS = {
  library: 200,
  town_state: 120,
  name: 120,
  email: 254,
  utm: 200,
  referrer: 500,
};

// Deliberately permissive: one @, no spaces, a dot in the domain.
// The real check is that a reply to the address gets an answer.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value, max) {
  if (typeof value !== 'string') return '';
  // Strip control characters (incl. CR/LF, so nothing here can ever
  // inject an email header) and collapse runs of whitespace.
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Validate raw form fields (strings / string arrays, as parsed from
 * FormData or JSON). Returns { ok, errors, record } where record is
 * the cleaned submission (without id/timestamp) when ok.
 */
export function validateSubmission(raw) {
  const errors = {};

  // Honeypot: a field real visitors never see or fill. If it has a
  // value, the caller should pretend success and store nothing.
  if (clean(raw.website, 200)) {
    return { ok: false, honeypot: true, errors: {}, record: null };
  }

  const library = clean(raw.library, LIMITS.library);
  const townState = clean(raw.town_state, LIMITS.town_state);
  const name = clean(raw.name, LIMITS.name);
  const email = clean(raw.email, LIMITS.email).toLowerCase();
  const role = clean(raw.role, 40);

  const rawInterests = Array.isArray(raw.interests)
    ? raw.interests
    : raw.interests
      ? [raw.interests]
      : [];
  const interests = [...new Set(rawInterests.map((i) => clean(i, 40)))].filter(
    (i) => INTERESTS.includes(i),
  );

  if (!library) errors.library = 'Please enter your library name.';
  if (!townState) errors.town_state = 'Please enter your town and state.';
  if (!name) errors.name = 'Please enter your name.';
  if (!email || !EMAIL_RE.test(email)) {
    errors.email = 'Please enter a valid work email.';
  }
  if (!ROLES.includes(role)) errors.role = 'Please choose your role.';
  if (interests.length === 0) {
    errors.interests = 'Please tick at least one interest.';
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
      library,
      town_state: townState,
      name,
      email,
      role,
      interests,
      utm,
      referrer: clean(raw.referrer, LIMITS.referrer),
    },
  };
}
