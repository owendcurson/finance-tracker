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
      ...inviteEmail(String(fields.label?.stringValue || '').trim().slice(0, 30), code),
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
