// Tomebound Tactics website Worker.
//
// The site itself is static Astro output served from the assets binding
// (asset-first; see wrangler.jsonc `run_worker_first`). This script only
// runs first for /api/*, and currently implements two endpoints:
//
//   POST /api/library-interest   (the /libraries/ form)
//   POST /api/feedback           (the /feedback/ beta form)
//
// Submissions are validated, stored in KV (LIBRARY_INTEREST / FEEDBACK),
// and (when the SEND_EMAIL binding is present) emailed to the verified
// destination address. Storage is the record of truth; email is a
// notification and its failure never fails the submission.

import { validateSubmission } from './validate.js';
import { validateFeedback } from './validate-feedback.js';

const CONFIRMATION =
  'Thank you. We will reply from castspells@tomeboundtactics.com. ' +
  'Pilot places are limited and forming now for 2027.';

const FEEDBACK_CONFIRMATION =
  'Thank you. Your feedback is recorded and read. ' +
  'Beta testers shape Epoch 1, so this genuinely helps.';

const NOTIFY_FROM = 'castspells@tomeboundtactics.com';
const NOTIFY_TO = 'alchemistgolddevelopment@gmail.com';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// Standalone page for no-JS form posts (progressive enhancement: the
// form works without JavaScript, it just lands here instead of showing
// the confirmation inline).
function htmlPage(title, message, status = 200, backHref = '/libraries/', backLabel = 'Back to the libraries page') {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} — Tomebound Tactics</title>
<style>
  body { margin:0; background:#0c0e1a; color:#e9e4d6; line-height:1.6;
         font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width:640px; margin:4rem auto; padding:2rem 1.75rem;
         background:linear-gradient(#10142a,#0d1020);
         border:1px solid #b99a55; border-radius:8px; }
  h1 { font-family:Georgia,"Times New Roman",serif; color:#e9c979; margin-top:0; }
  a { color:#e9c979; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${message}</p>
<p><a href="${backHref}">${backLabel}</a></p>
</main>
</body>
</html>`;
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function wantsJson(request) {
  const accept = request.headers.get('accept') || '';
  return (
    accept.includes('application/json') ||
    request.headers.get('x-requested-with') === 'fetch'
  );
}

async function parseFields(request) {
  const type = request.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    const data = await request.json();
    return data && typeof data === 'object' ? data : {};
  }
  const form = await request.formData();
  const fields = {};
  for (const [key, value] of form.entries()) {
    if (typeof value !== 'string') continue;
    if (key === 'interests') {
      (fields.interests ??= []).push(value);
    } else {
      fields[key] = value;
    }
  }
  return fields;
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Notification via the legacy Email Routing send path: free, and only
// able to reach the verified destination declared in wrangler.jsonc.
// Hand-rolled MIME so the Worker keeps zero dependencies. Best-effort:
// any failure is logged and swallowed; the KV record already exists.
async function notifyByEmail(env, record) {
  if (!env.SEND_EMAIL) return;
  try {
    const { EmailMessage } = await import('cloudflare:email');
    const plainSubject =
      `Library interest: ${record.library} (${record.town_state})`.slice(0, 150);
    // RFC 2047 encoded-word when the library name is not plain ASCII.
    const subject = /^[\x20-\x7e]*$/.test(plainSubject)
      ? plainSubject
      : `=?utf-8?B?${base64Utf8(plainSubject)}?=`;
    const lines = [
      `Library: ${record.library}`,
      `Town & state: ${record.town_state}`,
      `Name: ${record.name}`,
      `Work email: ${record.email}`,
      `Role: ${record.role}`,
      `Interests: ${record.interests.join(', ')}`,
      `Submitted: ${record.submitted_at}`,
      `Record id: ${record.id}`,
    ];
    const utm = Object.entries(record.utm)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    if (utm) lines.push(`UTM: ${utm}`);
    if (record.referrer) lines.push(`Referrer: ${record.referrer}`);

    const raw = [
      `From: Tomebound Tactics <${NOTIFY_FROM}>`,
      `To: <${NOTIFY_TO}>`,
      `Reply-To: <${record.email}>`,
      `Subject: ${subject}`,
      `Message-ID: <${record.id}@tomeboundtactics.com>`,
      `Date: ${new Date(record.submitted_at).toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Utf8(lines.join('\n') + '\n'),
    ].join('\r\n');

    await env.SEND_EMAIL.send(new EmailMessage(NOTIFY_FROM, NOTIFY_TO, raw));
  } catch (err) {
    console.error('library-interest email notification failed', err);
  }
}

async function notifyFeedbackByEmail(env, record) {
  if (!env.SEND_EMAIL) return;
  try {
    const { EmailMessage } = await import('cloudflare:email');
    const plainSubject = `Beta feedback [${record.category}]: ${record.what_happened.split('\n')[0]}`.slice(0, 150);
    const subject = /^[\x20-\x7e]*$/.test(plainSubject)
      ? plainSubject
      : `=?utf-8?B?${base64Utf8(plainSubject)}?=`;
    const lines = [
      `Category: ${record.category}`,
      `Beta ring: ${record.beta_ring}`,
      `Device/OS: ${record.device_os || '(not given)'}`,
      `App version: ${record.app_version || '(not given)'}`,
      `Contact: ${record.email || '(none given)'}`,
      '',
      'What happened:',
      record.what_happened,
    ];
    if (record.expected) lines.push('', 'Expected:', record.expected);
    lines.push('', `Submitted: ${record.submitted_at}`, `Record id: ${record.id}`);
    const utm = Object.entries(record.utm).map(([k, v]) => `${k}=${v}`).join(' ');
    if (utm) lines.push(`UTM: ${utm}`);
    if (record.referrer) lines.push(`Referrer: ${record.referrer}`);
    const headers = [
      `From: Tomebound Tactics <${NOTIFY_FROM}>`,
      `To: <${NOTIFY_TO}>`,
    ];
    if (record.email) headers.push(`Reply-To: <${record.email}>`);
    headers.push(
      `Subject: ${subject}`,
      `Message-ID: <${record.id}@tomeboundtactics.com>`,
      `Date: ${new Date(record.submitted_at).toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Utf8(lines.join('\n') + '\n'),
    );
    await env.SEND_EMAIL.send(new EmailMessage(NOTIFY_FROM, NOTIFY_TO, headers.join('\r\n')));
  } catch (err) {
    console.error('feedback email notification failed', err);
  }
}

async function handleFeedback(request, env, ctx) {
  const back = ['/feedback/', 'Back to the feedback page'];
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'Method not allowed.' }, 405);
  }
  let raw;
  try { raw = await parseFields(request); } catch { raw = {}; }
  const { ok, honeypot, errors, record } = validateFeedback(raw);
  if (honeypot) {
    return wantsJson(request)
      ? json({ ok: true, message: FEEDBACK_CONFIRMATION })
      : htmlPage('Thank you', FEEDBACK_CONFIRMATION, 200, ...back);
  }
  if (!ok) {
    if (wantsJson(request)) return json({ ok: false, errors }, 422);
    const list = Object.values(errors).map((e) => `<li>${e}</li>`).join('');
    return htmlPage('Almost there',
      `Please go back and check the form:</p><ul>${list}</ul><p>` +
      'Or write to us directly at ' +
      '<a href="mailto:castspells@tomeboundtactics.com">castspells@tomeboundtactics.com</a>.',
      422, ...back);
  }
  const stored = { id: crypto.randomUUID(), submitted_at: new Date().toISOString(), ...record };
  try {
    await env.FEEDBACK.put(`feedback:${stored.submitted_at}:${stored.id}`, JSON.stringify(stored));
  } catch (err) {
    console.error('feedback KV store failed', err);
    const message = 'Something went wrong saving your feedback. Please email us at castspells@tomeboundtactics.com instead.';
    return wantsJson(request)
      ? json({ ok: false, error: message }, 500)
      : htmlPage('Something went wrong',
          'Please email us at <a href="mailto:castspells@tomeboundtactics.com">castspells@tomeboundtactics.com</a> instead.',
          500, ...back);
  }
  ctx.waitUntil(notifyFeedbackByEmail(env, stored));
  return wantsJson(request)
    ? json({ ok: true, message: FEEDBACK_CONFIRMATION })
    : htmlPage('Thank you', FEEDBACK_CONFIRMATION, 200, ...back);
}

async function handleLibraryInterest(request, env, ctx) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'Method not allowed.' }, 405);
  }

  let raw;
  try {
    raw = await parseFields(request);
  } catch {
    raw = {};
  }

  const { ok, honeypot, errors, record } = validateSubmission(raw);

  if (honeypot) {
    // Silent drop: bots get a success response, nothing is stored.
    return wantsJson(request)
      ? json({ ok: true, message: CONFIRMATION })
      : htmlPage('Thank you', CONFIRMATION);
  }

  if (!ok) {
    if (wantsJson(request)) return json({ ok: false, errors }, 422);
    const list = Object.values(errors)
      .map((e) => `<li>${e}</li>`)
      .join('');
    return htmlPage(
      'Almost there',
      `Please go back and check the form:</p><ul>${list}</ul><p>` +
        'Or write to us directly at ' +
        '<a href="mailto:castspells@tomeboundtactics.com">' +
        'castspells@tomeboundtactics.com</a>.',
      422,
    );
  }

  const stored = {
    id: crypto.randomUUID(),
    submitted_at: new Date().toISOString(),
    ...record,
  };

  try {
    await env.LIBRARY_INTEREST.put(
      `library-interest:${stored.submitted_at}:${stored.id}`,
      JSON.stringify(stored),
    );
  } catch (err) {
    console.error('library-interest KV store failed', err);
    const message =
      'Something went wrong saving your message. Please email us at ' +
      'castspells@tomeboundtactics.com instead.';
    return wantsJson(request)
      ? json({ ok: false, error: message }, 500)
      : htmlPage(
          'Something went wrong',
          'Please email us at ' +
            '<a href="mailto:castspells@tomeboundtactics.com">' +
            'castspells@tomeboundtactics.com</a> instead.',
          500,
        );
  }

  ctx.waitUntil(notifyByEmail(env, stored));

  return wantsJson(request)
    ? json({ ok: true, message: CONFIRMATION })
    : htmlPage('Thank you', CONFIRMATION);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/library-interest') {
      return handleLibraryInterest(request, env, ctx);
    }
    if (url.pathname === '/api/feedback') {
      return handleFeedback(request, env, ctx);
    }
    if (url.pathname.startsWith('/api/')) {
      return json({ ok: false, error: 'Not found.' }, 404);
    }
    // Everything else is the static site. With run_worker_first limited
    // to /api/* this is only reached for asset misses, but serving via
    // the binding keeps behaviour identical if that ever changes.
    return env.ASSETS.fetch(request);
  },
};
