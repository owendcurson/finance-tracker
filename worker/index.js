/**
 * Cloudflare Worker for /api/send-invite. Everything else is served as static files.
 * Only a PayUnite administrator can send, proved with their own Firebase sign-in:
 * Firestore checks the token and only returns admins/{uid} to that person.
 * The Brevo key is the secret BREVO_API_KEY, set in the Cloudflare dashboard.
 */
const DB = 'https://firestore.googleapis.com/v1/projects/financial-tracker-f8d47/databases/(default)/documents';
const SITE = 'https://payunite.co.uk';
const FROM = { name: 'PayUnite', email: 'noreply@payunite.co.uk' };

const reply = (status, error) => new Response(JSON.stringify(error ? { error } : { ok: true }),
  { status, headers: { 'Content-Type': 'application/json' } });

function uidFrom(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const uid = JSON.parse(atob(part)).sub;
    return /^[A-Za-z0-9]{1,128}$/.test(uid) ? uid : '';
  } catch (e) { return ''; }
}

export async function sendInvite(request, env) {
  if (request.method !== 'POST') return reply(405, 'method');
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  const uid = uidFrom(token);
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

  const sent = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sender: FROM, replyTo: { email: 'help@payunite.co.uk' }, to: [{ email }],
      subject: 'Your invite to the PayUnite beta',
      textContent: `You're invited to try PayUnite, a free UK pay and finance tracker that is in private beta.

Join here: ${SITE}/?invite=${code}
Your invite code: ${code}

The code works once. If you weren't expecting this, you can ignore it.`,
    }),
  });
  return sent.ok ? reply(200) : reply(502, 'send');
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/api/send-invite') return sendInvite(request, env);
    return env.ASSETS.fetch(request);
  },
};
