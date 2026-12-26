// Run with: node tests/send-invite.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.atob ??= s => Buffer.from(s, 'base64').toString('binary');
const source = readFileSync(new URL('../worker/index.js', import.meta.url));
const { sendInvite, inviteEmail, isNewYear } = await import('data:text/javascript;base64,' + source.toString('base64'));
if (!globalThis.Response) {
  globalThis.Response = class { constructor(body, init) { this.body = body; this.status = init.status; } };
}

const token = 'x.' + Buffer.from('{"sub":"admin1"}').toString('base64') + '.y';
const request = (body, auth = token) => ({ method: 'POST', headers: { get: () => (auth ? 'Bearer ' + auth : null) }, json: async () => body });
const good = { email: 'jo@example.test', code: 'PAY-ABCD-EFGH' };

async function run(req, { admin = true, used = false, key = 'k' } = {}) {
  const mail = [];
  globalThis.fetch = async (url, options) => {
    if (url.includes('/admins/')) return { ok: admin };
    if (url.includes('/invites/')) return { ok: true, json: async () => ({ fields: { usedBy: used ? { stringValue: 'u2' } : { nullValue: null } } }) };
    mail.push(JSON.parse(options.body));
    return { ok: true };
  };
  const res = await sendInvite(req, { BREVO_API_KEY: key });
  return { status: res.status, mail };
}

test('an administrator can send an unused code', async () => {
  const { status, mail } = await run(request(good));
  assert.equal(status, 200);
  assert.equal(mail[0].to[0].email, good.email);
  assert.match(mail[0].textContent, /\?invite=PAY-ABCD-EFGH/);
});

test('nobody else can send anything', async () => {
  for (const [req, options, status] of [
    [request(good, null), {}, 401],
    [request(good), { admin: false }, 403],
    [request({ ...good, email: 'a@b.com, c@d.com' }), {}, 400],
    [request({ ...good, code: '../admins/x' }), {}, 400],
    [request(good), { used: true }, 400],
    [request(good), { key: '' }, 503],
  ]) {
    const result = await run(req, options);
    assert.equal(result.status, status);
    assert.equal(result.mail.length, 0);
  }
});

test('the email greets by name, safely', () => {
  const mail = inviteEmail('<b>Jo</b>', 'PAY-ABCD-EFGH');
  assert.match(mail.textContent, /^Hi <b>Jo<\/b>,/);
  assert.ok(!mail.htmlContent.includes('<b>Jo'));
  assert.match(mail.htmlContent, /Thanks,<br>The PayUnite Team/);
  assert.match(inviteEmail('', 'PAY-ABCD-EFGH').textContent, /^Hi,/);
});

test('the New Year banner runs to 2 January, then stops', () => {
  assert.equal(isNewYear(new Date('2027-01-02T23:00:00Z')), true);
  assert.equal(isNewYear(new Date('2027-01-03T00:00:00Z')), false);
  assert.match(inviteEmail('Jo', 'PAY-ABCD-EFGH', new Date('2026-12-31T12:00:00Z')).htmlContent, /email-banner-nye\.png/);
  assert.match(inviteEmail('Jo', 'PAY-ABCD-EFGH', new Date('2027-02-01T12:00:00Z')).htmlContent, /email-banner\.png/);
});
