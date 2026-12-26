// Run with: node tests/send-invite.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.TextDecoder ??= (await import('node:util')).TextDecoder;
globalThis.crypto ??= (await import('node:crypto')).webcrypto;
globalThis.atob ??= s => Buffer.from(s, 'base64').toString('binary');
const source = readFileSync(new URL('../worker/index.js', import.meta.url));
const { sendInvite, inviteEmail, isNewYear, sendFeedback, feedbackEmail, sendReply } = await import('data:text/javascript;base64,' + source.toString('base64'));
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

test('feedback goes to help@ with a confirmation to the sender only', async () => {
  const who = c => 'x.' + Buffer.from(JSON.stringify(c)).toString('base64') + '.y';
  const saved = [];
  let ticketsWork = true;
  const send = async (claims, body, ownRecord = true) => {
    const mail = [];
    globalThis.fetch = async (url, o) => { if (url.includes('/security/keys')) return { ok: ownRecord }; if (url.includes('/tickets?')) { saved.push(url); return { ok: ticketsWork }; } mail.push(JSON.parse(o.body)); return { ok: true }; };
    const res = await sendFeedback(request(body, who(claims)), { BREVO_API_KEY: 'k' });
    return { status: res.status, mail };
  };
  const me = { sub: 'a1', email: 'jo@example.test', email_verified: true, name: 'Jo Bloggs' };
  const body = { kind: 'Idea', message: 'A dark gold theme all year', page: '/dashboard', version: '3.1.0', email: 'victim@example.test' };
  const ok = await send(me, body);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.mail.map(m => m.to[0].email), ['help@payunite.co.uk', 'jo@example.test']);
  assert.equal(ok.mail[0].replyTo.email, 'jo@example.test');
  assert.equal(saved.length, 2);
  assert.match(ok.mail[0].subject, /^\[PU-[A-Z2-9]{5}\] Idea from Jo Bloggs$/);
  assert.match(ok.mail[1].textContent, /ticket number is PU-/);
  ticketsWork = false;
  const unsaved = await send({ ...me, sub: 'f6' }, body);
  assert.equal(unsaved.mail.length, 2, 'the emails still go');
  assert.doesNotMatch(unsaved.mail[0].subject, /PU-/);
  ticketsWork = true;
  assert.equal((await send({ ...me, sub: 'b2', email_verified: false }, body)).mail.length, 1);
  assert.equal((await send({ ...me, sub: 'c3' }, body, false)).mail.length, 0);
  assert.equal((await send({ ...me, sub: 'd4' }, { message: 'short' })).status, 400);
  for (let i = 0; i < 3; i++) await send({ ...me, sub: 'e5' }, body);
  assert.equal((await send({ ...me, sub: 'e5' }, body)).status, 429);
});

test('the feedback email escapes what was typed and shows the address', () => {
  const mail = feedbackEmail({ kind: 'Idea', message: '<img src=x>', name: 'Jo', email: 'jo@example.test', verified: true, page: '/dashboard', version: '3.1.0' });
  assert.ok(!mail.htmlContent.includes('<img src=x>'));
  assert.match(mail.htmlContent, /jo@example\.test/);
  assert.match(mail.textContent, /From: Jo \(jo@example\.test\)/);
});

test('only an administrator can reply, and only to the ticket address', async () => {
  const run = async (body, admin = true) => {
    const mail = [];
    globalThis.fetch = async (url, o) => {
      if (url.includes('/admins/')) return { ok: admin };
      if (url.includes('/tickets/')) return { ok: true, json: async () => ({ fields: { email: { stringValue: 'jo@example.test' }, name: { stringValue: 'Jo Bloggs' } } }) };
      mail.push(JSON.parse(o.body)); return { ok: true };
    };
    const res = await sendReply(request(body), { BREVO_API_KEY: 'k' });
    return { status: res.status, mail };
  };
  const ok = await run({ id: 'PU-ABCDE', message: 'Try <b>this</b>', email: 'victim@example.test' });
  assert.equal(ok.status, 200);
  assert.equal(ok.mail[0].to[0].email, 'jo@example.test');
  assert.equal(ok.mail[0].sender.email, 'help@payunite.co.uk');
  assert.match(ok.mail[0].textContent, /^Hi Jo,/);
  assert.ok(!ok.mail[0].htmlContent.includes('<b>this'));
  assert.equal((await run({ id: 'PU-ABCDE', message: 'x' }, false)).status, 403);
  assert.equal((await run({ id: '../admins/a', message: 'x' })).status, 400);
});
