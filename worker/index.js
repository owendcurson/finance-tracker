/**
 * Cloudflare Worker for /api/send-invite and /api/feedback. Everything else is served as static files.
 * Only a PayUnite administrator can send, proved with their own Firebase sign-in:
 * Firestore checks the token and only returns admins/{uid} to that person.
 * The Brevo key is the secret BREVO_API_KEY, set in the Cloudflare dashboard.
 */
const DB = 'https://firestore.googleapis.com/v1/projects/financial-tracker-f8d47/databases/(default)/documents';
const SITE = 'https://payunite.co.uk';
const FROM = { name: 'PayUnite', email: 'noreply@payunite.co.uk' };

const reply = (status, error) => new Response(JSON.stringify(error ? { error } : { ok: true }),
  { status, headers: { 'Content-Type': 'application/json' } });

const escapeHtml = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// Same dates as the site's New Year theme (modules/themes.js).
export const isNewYear = (now = new Date()) => {
  const day = now.toISOString().slice(0, 10);
  return day >= '2026-12-26' && day <= '2027-01-02';
};

/** The invite email, as plain text and HTML. The logo is a PNG because mail apps don't show SVG. */
export function inviteEmail(name, code, now = new Date()) {
  const season = isNewYear(now);
  const banner = season ? 'email-banner-nye.png' : 'email-banner.png';
  const button = season ? 'background:#e8c87a;color:#191204;' : 'background:#4f46e5;color:#ffffff;';
  const link = `${SITE}/?invite=${code}`;
  const hello = name ? `Hi ${name},` : 'Hi,';
  const textContent = `${hello}

You're invited to try PayUnite, a free UK pay and finance tracker that is in private beta.

Join here: ${link}
Your invite code: ${code}

The code works once. If you weren't expecting this, you can ignore it.

Thanks,
The PayUnite Team`;
  const p = 'margin:0 0 16px;font-size:16px;line-height:1.6;color:#334155;';
  const htmlContent = `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px 12px;background:#eef0f7;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0a0e1a;font-size:22px;font-weight:bold;color:#ffffff;text-align:center;line-height:1.4;">
<img src="${SITE}/assets/${banner}" width="520" alt="PayUnite private beta" style="display:block;width:100%;max-width:520px;height:auto;border:0;"></td></tr>
<tr><td style="padding:28px 28px 12px;">
<p style="${p}">${escapeHtml(hello)}</p>
<p style="${p}">You're invited to try <strong>PayUnite</strong>, a free UK pay and finance tracker that is in private beta.</p>
<p style="text-align:center;margin:24px 0;"><a href="${link}" style="display:inline-block;${button}text-decoration:none;font-weight:bold;font-size:16px;padding:14px 32px;border-radius:10px;">Join PayUnite</a></p>
<p style="${p}text-align:center;">Your invite code<br><strong style="font-size:20px;letter-spacing:1px;color:#0f172a;">${code}</strong></p>
<p style="${p}font-size:13px;color:#64748b;">The code works once. If you weren't expecting this, you can ignore it.</p>
<p style="${p}">Thanks,<br>The PayUnite Team</p></td></tr>
</table></body></html>`;
  return { textContent, htmlContent };
}

/** The token's contents. Only trustworthy after Firestore has accepted the same token. */
function claimsFrom(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(part), c => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return /^[A-Za-z0-9]{1,128}$/.test(claims.sub) ? claims : null;
  } catch (e) { return null; }
}

const bearer = request => (request.headers.get('Authorization') || '').replace(/^Bearer /, '');

const brevo = (env, message) => fetch('https://api.brevo.com/v3/smtp/email', {
  method: 'POST',
  headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ sender: FROM, ...message }),
});

// ── Feedback ─────────────────────────────────────────────────────────────────
const KINDS = ['Problem', 'Idea', 'Question'];
const recent = new Map(); // a light limit per person: 3 in 10 minutes

export function feedbackReceipt(name, ticket = '', now = new Date()) {
  const hello = name ? `Hi ${name},` : 'Hi,';
  const banner = isNewYear(now) ? 'email-banner-nye.png' : 'email-banner.png';
  const lines = [`Thanks for your feedback. We\'ve received it and will reply if we need more detail.${ticket ? ` Your ticket number is ${ticket}.` : ''}`];
  const p = 'margin:0 0 16px;font-size:16px;line-height:1.6;color:#334155;';
  return {
    textContent: `${hello}\n\n${lines[0]}\n\nThanks,\nThe PayUnite Team`,
    htmlContent: `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px 12px;background:#eef0f7;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0a0e1a;color:#ffffff;text-align:center;"><img src="${SITE}/assets/${banner}" width="520" alt="PayUnite" style="display:block;width:100%;max-width:520px;height:auto;border:0;"></td></tr>
<tr><td style="padding:28px 28px 12px;"><p style="${p}">${escapeHtml(hello)}</p><p style="${p}">${lines[0]}</p><p style="${p}">Thanks,<br>The PayUnite Team</p></td></tr>
</table></body></html>`,
  };
}

/** The message as it arrives at help@. Everything typed by the sender is escaped. */
export function feedbackEmail({ kind, message, name, email, verified, page, version, ticket = '' }, now = new Date()) {
  const season = isNewYear(now);
  const banner = season ? 'email-banner-nye.png' : 'email-banner.png';
  const tag = { Problem: '#fee2e2;color:#991b1b', Idea: '#fef3c7;color:#92400e', Question: '#e0e7ff;color:#3730a3' }[kind];
  const who = `${name || 'No name'} (${email || 'no email'}${verified ? '' : ', not verified'})`;
  const row = (label, value) => `<tr><td style="padding:4px 16px 4px 0;color:#64748b;white-space:nowrap;vertical-align:top;">${label}</td><td style="padding:4px 0;color:#0f172a;word-break:break-word;">${escapeHtml(value || '-')}</td></tr>`;
  const reply = email ? `<p style="text-align:center;margin:24px 0 8px;"><a href="mailto:${escapeHtml(encodeURIComponent(email).replace('%40', '@'))}?subject=${encodeURIComponent(`${ticket ? `[${ticket}] ` : ''}Your PayUnite feedback`)}" style="display:inline-block;${season ? 'background:#e8c87a;color:#191204;' : 'background:#4f46e5;color:#ffffff;'}text-decoration:none;font-weight:bold;font-size:15px;padding:12px 28px;border-radius:10px;">Reply to ${escapeHtml(name.split(' ')[0] || 'sender')}</a></p>` : '';
  return {
    textContent: `${ticket} ${kind}\n\n${message}\n\n---\nFrom: ${who}\nPage: ${page}\nVersion: ${version}`,
    htmlContent: `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px 12px;background:#eef0f7;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0a0e1a;color:#ffffff;text-align:center;"><img src="${SITE}/assets/${banner}" width="520" alt="PayUnite" style="display:block;width:100%;max-width:520px;height:auto;border:0;"></td></tr>
<tr><td style="padding:24px 28px;">
<p style="margin:0 0 16px;"><span style="display:inline-block;background:${tag};font-size:12px;font-weight:bold;letter-spacing:1px;padding:5px 12px;border-radius:20px;">${kind.toUpperCase()}</span></p>
<div style="background:#f8fafc;border-left:4px solid #818cf8;border-radius:8px;padding:16px;font-size:16px;line-height:1.6;color:#0f172a;white-space:pre-wrap;word-break:break-word;">${escapeHtml(message)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px;font-size:14px;">${ticket ? row('Ticket', ticket) : ''}${row('From', name)}${row('Email', email + (verified ? '' : ' (not verified)'))}${row('Page', page)}${row('Version', version)}</table>
${reply}</td></tr></table></body></html>`,
  };
}

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Saves the ticket with the sender's own sign-in, so the database rules apply.
 * @returns {Promise<string>} The ticket number, or '' if it couldn't be saved
 */
async function openTicket(token, uid, details) {
  const number = 'PU-' + Array.from(crypto.getRandomValues(new Uint8Array(5)), b => LETTERS[b % 32]).join('');
  const createdAt = new Date().toISOString();
  const create = (path, data) => fetch(`${DB}/${path}?documentId=${number}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { stringValue: v }])) }),
  });
  try {
    if (!(await create(`users/${uid}/tickets`, { createdAt })).ok) return '';
    return (await create('tickets', { uid, ...details, status: 'open', createdAt })).ok ? number : '';
  } catch (e) { return ''; }
}

export async function sendFeedback(request, env) {
  if (request.method !== 'POST') return reply(405, 'method');
  const token = bearer(request), claims = claimsFrom(token);
  if (!claims) return reply(401, 'signin');
  // Only you can read your own keys record, so this proves the sign-in is genuine.
  const own = await fetch(`${DB}/users/${claims.sub}/security/keys`, { headers: { Authorization: `Bearer ${token}` } });
  if (!own.ok) return reply(403, 'account');

  let body;
  try { body = await request.json(); } catch (e) { return reply(400, 'request'); }
  const message = String(body?.message || '').trim();
  if (message.length < 10 || message.length > 2000) return reply(400, 'message');
  const kind = KINDS.includes(body?.kind) ? body.kind : 'Question';
  const page = /^\/[\w\/-]{0,120}$/.test(body?.page) ? body.page : '';
  const version = /^[\d.]{1,12}$/.test(body?.version) ? body.version : '';
  if (!env.BREVO_API_KEY) return reply(503, 'setup');

  const now = Date.now();
  const times = (recent.get(claims.sub) || []).filter(t => now - t < 600000);
  if (times.length >= 3) return reply(429, 'limit');
  recent.set(claims.sub, [...times, now]);

  const email = String(claims.email || ''), name = String(claims.name || '').trim().slice(0, 60);
  // The email still goes if the ticket can't be saved.
  const ticket = await openTicket(token, claims.sub, { name, email, kind, message, page, version });
  const sent = await brevo(env, {
    to: [{ email: 'help@payunite.co.uk' }],
    ...(email && { replyTo: { email } }),
    sender: { ...FROM, name: 'PayUnite Feedback' },
    subject: `${ticket ? `[${ticket}] ` : ''}${kind} from ${name || email || 'a PayUnite user'}`,
    ...feedbackEmail({ kind, message, name, email, verified: !!claims.email_verified, page, version, ticket }),
  });
  if (!sent.ok) return reply(502, 'send');

  // The confirmation only ever goes to the sender's own, verified address.
  let confirmed = false;
  if (email && claims.email_verified) {
    const receipt = await brevo(env, { to: [{ email }], replyTo: { email: 'help@payunite.co.uk' }, subject: `We got your feedback${ticket ? ` [${ticket}]` : ''}`, ...feedbackReceipt(name.split(' ')[0], ticket) });
    confirmed = receipt.ok;
  }
  return new Response(JSON.stringify({ ok: true, confirmed, ticket }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

export async function sendInvite(request, env) {
  if (request.method !== 'POST') return reply(405, 'method');
  const token = bearer(request);
  const uid = claimsFrom(token)?.sub;
  if (!uid) return reply(401, 'signin');
  const admin = await fetch(`${DB}/admins/${uid}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!admin.ok) return reply(403, 'admin');

  let body;
  try { body = await request.json(); } catch (e) { return reply(400, 'request'); }
  const email = String(body?.email || '').trim(), code = String(body?.code || '');
  if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email) || email.length > 120) return reply(400, 'email');
  if (!/^[A-Z0-9-]{8,32}$/.test(code)) return reply(400, 'code');

  // Only real, unused codes are ever emailed. The message wording is fixed.
  const invite = await fetch(`${DB}/invites/${code}`, { headers: { Authorization: `Bearer ${token}` } });
  const fields = invite.ok ? (await invite.json()).fields : null;
  if (!fields || fields.usedBy?.stringValue) return reply(400, 'code');
  if (!env.BREVO_API_KEY) return reply(503, 'setup');

  const sent = await brevo(env, {
    replyTo: { email: 'help@payunite.co.uk' }, to: [{ email }],
    subject: 'Your invite to the PayUnite beta',
    ...inviteEmail(String(fields.label?.stringValue || '').trim().slice(0, 30), code),
  });
  return sent.ok ? reply(200) : reply(502, 'send');
}

// ── Replying to a ticket ─────────────────────────────────────────────────────
export function replyEmail(name, ticket, message, now = new Date()) {
  const hello = name ? `Hi ${name},` : 'Hi,';
  const banner = isNewYear(now) ? 'email-banner-nye.png' : 'email-banner.png';
  const p = 'margin:0 0 16px;font-size:16px;line-height:1.6;color:#334155;';
  return {
    textContent: `${hello}\n\n${message}\n\nKind regards,\nPayUnite Support Team\n\nTicket ${ticket}`,
    htmlContent: `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px 12px;background:#eef0f7;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0a0e1a;color:#ffffff;text-align:center;"><img src="${SITE}/assets/${banner}" width="520" alt="PayUnite" style="display:block;width:100%;max-width:520px;height:auto;border:0;"></td></tr>
<tr><td style="padding:28px 28px 12px;"><p style="${p}">${escapeHtml(hello)}</p>
<p style="${p}white-space:pre-wrap;word-break:break-word;">${escapeHtml(message).replace(/&#13;/g, '')}</p>
<p style="${p}">Kind regards,<br>PayUnite Support Team</p>
<p style="${p}font-size:13px;color:#64748b;">Ticket ${ticket}. Reply to this email if you need more help.</p></td></tr>
</table></body></html>`,
  };
}

/** Administrators only. The address comes from the ticket, never from the request. */
export async function sendReply(request, env) {
  if (request.method !== 'POST') return reply(405, 'method');
  const token = bearer(request), claims = claimsFrom(token);
  if (!claims) return reply(401, 'signin');
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  if (!(await fetch(`${DB}/admins/${claims.sub}`, auth)).ok) return reply(403, 'admin');

  let body;
  try { body = await request.json(); } catch (e) { return reply(400, 'request'); }
  const id = String(body?.id || ''), message = String(body?.message || '').trim();
  if (!/^PU-[A-Z2-9]{5}$/.test(id)) return reply(400, 'ticket');
  if (!message || message.length > 4000) return reply(400, 'message');
  const found = await fetch(`${DB}/tickets/${id}`, auth);
  const fields = found.ok ? (await found.json()).fields : null;
  const email = fields?.email?.stringValue;
  if (!email) return reply(400, 'ticket');
  if (!env.BREVO_API_KEY) return reply(503, 'setup');

  const sent = await brevo(env, {
    sender: { name: 'PayUnite Support', email: 'help@payunite.co.uk' },
    replyTo: { email: 'help@payunite.co.uk' }, to: [{ email }],
    subject: `[${id}] Your PayUnite feedback`,
    ...replyEmail(String(fields.name?.stringValue || '').split(' ')[0], id, message),
  });
  return sent.ok ? reply(200) : reply(502, 'send');
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/send-invite') return sendInvite(request, env);
    if (pathname === '/api/feedback') return sendFeedback(request, env);
    if (pathname === '/api/ticket-reply') return sendReply(request, env);
    return env.ASSETS.fetch(request);
  },
};
