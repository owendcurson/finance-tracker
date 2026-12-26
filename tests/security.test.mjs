// Run with: node tests/security.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto, createHash } from 'node:crypto';

globalThis.crypto ??= webcrypto;
globalThis.localStorage = new Proxy({}, {
  get(t, k) {
    if (k === 'getItem') return n => (Object.hasOwn(t, n) ? t[n] : null);
    if (k === 'setItem') return (n, v) => { t[n] = String(v); };
    if (k === 'removeItem') return n => { delete t[n]; };
    return t[k];
  },
});
const logged = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug']) console[m] = (...a) => logged.push(a.join(' '));

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const read = n => readFileSync(new URL('../modules/' + n, import.meta.url), 'utf8');
const fake = asModule(`
  export const store = {}; export const writes = []; export const db = {};
  export const collection = (d, ...p) => ({ path: p.join('/') });
  export const doc = (d, ...p) => ({ path: p.join('/') });
  const snap = p => ({ id: p.split('/').pop(), exists: () => p in store, data: () => structuredClone(store[p]) });
  export const setDoc = async (r, v) => { writes.push(r.path); store[r.path] = structuredClone(v); };
  export const deleteDoc = async r => { delete store[r.path]; };
  export const getDocFromServer = async r => snap(r.path);
  export const getDocsFromServer = async c => { const l = Object.keys(store).filter(k => k.startsWith(c.path + '/') && !k.slice(c.path.length + 1).includes('/')).map(snap); return { forEach: f => l.forEach(f) }; };
  export const writeBatch = () => { const ops = []; return { set: (r, v) => ops.push(() => setDoc(r, v)), delete: r => ops.push(() => deleteDoc(r)), commit: async () => { for (const o of ops) await o(); } }; };
  export const runTransaction = async (d, fn) => fn({ get: getDocFromServer, set: setDoc });
`);
const cryptoUrl = asModule(read('crypto.js'));
const fb = await import(fake);
const C = await import(cryptoUrl);
const S = await import(asModule(read('security.js')));
const store = await import(asModule(read('secure-store.js').replace("'./firebase.js'", `'${fake}'`).replace("'./crypto.js'", `'${cryptoUrl}'`)));

const PASS = 'Violet-Kettle-Orbit-38';
const AAD = 'u1/security/passkey/pk_1';
const kek = await C.deriveKek(PASS, C.randomBytes(16), 1000);
const dek = await C.generateDek();
const prf = C.randomBytes(32);
const prfCopy = Uint8Array.from(prf);
const wrapped = await C.wrapDek(dek, await C.keyFromPrf(prf), AAD);
const recovery = await C.generateRecoveryKey();
const wrappedRecovery = await C.wrapDek(dek, recovery.kek, 'u1/security/recovery');
const rawDek = C.toBase64(await webcrypto.subtle.exportKey('raw', dek));

test('a passkey secret wraps and unwraps the data key', async () => {
  const key = await C.unwrapDek(wrapped, await C.keyFromPrf(prfCopy), AAD);
  assert.equal(key.extractable, false);
  const enc = await C.encryptJson({ a: 1 }, 'p', dek);
  assert.deepEqual(await C.decryptJson(enc, 'p', key), { a: 1 });
});

test('a wrong secret or a tampered wrapper fails', async () => {
  await assert.rejects(C.unwrapDek(wrapped, await C.keyFromPrf(C.randomBytes(32)), AAD));
  const bytes = C.fromBase64(wrapped.ct); bytes[0] ^= 1;
  await assert.rejects(C.unwrapDek({ ...wrapped, ct: C.toBase64(bytes) }, await C.keyFromPrf(prfCopy), AAD));
  await assert.rejects(C.unwrapDek(wrapped, await C.keyFromPrf(prfCopy), 'u2/security/passkey/pk_1'));
});

test('the breach check sends only five hash characters', async () => {
  const hash = createHash('sha1').update(PASS).digest('hex').toUpperCase();
  let asked, headers;
  const reply = async (url, opts) => { asked = url; headers = opts.headers; return { ok: true, text: async () => `0000000000000000000000000000000000A:0\r\n${hash.slice(5)}:42\r\n` }; };
  assert.equal(await S.pwnedCount(PASS, reply), 42);
  assert.equal(asked, `https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
  assert.equal(headers['Add-Padding'], 'true');
  assert.equal(await S.pwnedCount('something else entirely', reply), 0);
  assert.equal(await S.pwnedCount(PASS, async () => { throw new Error('offline'); }), 0);
});

test('testing the recovery key changes nothing', async () => {
  const before = JSON.stringify(wrappedRecovery), writes = fb.writes.length;
  assert.equal(await S.testRecoveryKey(C, recovery.text, wrappedRecovery, 'u1/security/recovery'), true);
  assert.equal(await S.testRecoveryKey(C, 'AAAA-BBBB', wrappedRecovery, 'u1/security/recovery'), false);
  assert.equal(JSON.stringify(wrappedRecovery), before);
  assert.equal(fb.writes.length, writes);
});

test('timers, reminders and device rules', () => {
  assert.equal(S.lockDelay('5'), 300000);
  assert.equal(S.lockDelay('close'), 0);
  assert.equal(S.needsReverify(0, 1000), true);
  assert.equal(S.needsReverify(1000, 1000 + 4 * 60000), false);
  assert.equal(S.needsReverify(1000, 1000 + 6 * 60000), true);
  assert.equal(S.sessionRevoked(200, 100), true);
  assert.equal(S.sessionRevoked(200, 200), false);
  assert.equal(S.sessionRevoked(0, 100), false);
  assert.equal(S.recoveryCheckDue({ createdAt: '2025-01-01' }, Date.parse('2026-02-01')), true);
  assert.equal(S.recoveryCheckDue({ createdAt: '2025-01-01', lastRecoveryKeyTestAt: '2026-01-15' }, Date.parse('2026-02-01')), false);
  assert.equal(S.deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Safari/604.1'), 'Safari on iPhone');
});

test('exports hold no key material', () => {
  const bundle = S.exportBundle({ months: [], settings: { payslipLayouts: { salt: 's' }, payDay: { payDay: 23 } }, goals: { a: { goalName: 'G', transactions: [{ amount: 1 }] } }, inbox: [] }, 'now');
  assert.equal(bundle.settings.payslipLayouts, undefined);
  assert.equal(bundle.transactions.length, 1);
});

test('no secret reaches logs, storage or Firestore, and erase removes passkeys and devices', async () => {
  C.setDataKey(await C.unwrapDek(await C.wrapDek(dek, kek, 'x'), kek, 'x'));
  store.open('u1');
  await store.loadAll();
  await store.savePasskey('pk_1', { credentialId: 'c', salt: 's', wrapped, label: 'Phone', createdAt: 'now', lastUsedAt: null });
  await store.saveDevice('d_1', { label: 'Safari on iPhone', lastActive: 'now' });
  await store.setSignOutBefore(5);
  assert.equal((await store.listDevices())[0].label, 'Safari on iPhone');
  assert.equal((await store.listPasskeys())[0].label, 'Phone');
  assert.equal(await store.getSignOutBefore(), 5);
  const dump = JSON.stringify([fb.store, { ...localStorage }, logged]);
  for (const secret of [PASS, C.toBase64(prfCopy), recovery.text, recovery.text.replace(/-/g, ''), rawDek, 'Safari on iPhone']) {
    assert.ok(!dump.includes(secret), 'a secret was found');
  }
  await store.eraseData({ everything: true });
  assert.deepEqual(Object.keys(fb.store), []);
});

test('the new modules never use IndexedDB or the console for secrets', () => {
  for (const file of ['security.js', 'passkeys.js', 'security-ui.js']) assert.ok(!/indexedDB|console\./.test(read(file)), file);
});
