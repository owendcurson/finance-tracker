// Run with: node tests/secure-store.test.mjs
// Runs the real secure-store.js and crypto.js against an in-memory Firestore.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
globalThis.localStorage = new Proxy({}, {
  get(t, k) {
    if (k === 'getItem') return n => (Object.hasOwn(t, n) ? t[n] : null);
    if (k === 'setItem') return (n, v) => { t[n] = String(v); };
    if (k === 'removeItem') return n => { delete t[n]; };
    if (k === 'clear') return () => Object.keys(t).forEach(n => delete t[n]);
    return t[k];
  },
});

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const read = name => readFileSync(new URL('../modules/' + name, import.meta.url), 'utf8');

const fake = asModule(`
  export const store = {};
  export const failNext = { commit: false };
  export const db = {};
  export const collection = (d, ...p) => ({ path: p.join('/') });
  export const doc = (d, ...p) => ({ path: p.join('/') });
  const snap = path => ({ id: path.split('/').pop(), exists: () => path in store, data: () => structuredClone(store[path]) });
  export const setDoc = async (r, v) => { store[r.path] = structuredClone(v); };
  export const deleteDoc = async r => { delete store[r.path]; };
  export const getDocFromServer = async r => snap(r.path);
  export const getDocsFromServer = async c => { const list = Object.keys(store).filter(k => k.startsWith(c.path + '/')).map(snap); return { forEach: f => list.forEach(f) }; };
  export const writeBatch = () => { const ops = []; return {
    set: (r, v) => ops.push(() => setDoc(r, v)), delete: r => ops.push(() => deleteDoc(r)),
    commit: async () => { if (failNext.commit) { failNext.commit = false; throw new Error('offline'); } for (const o of ops) await o(); } }; };
  export const runTransaction = async (d, fn) => fn({ get: getDocFromServer, set: setDoc });
`);
const cryptoUrl = asModule(read('crypto.js'));
const fb = await import(fake);
const C = await import(cryptoUrl);
const S = await import(asModule(read('secure-store.js').replace("'./firebase.js'", `'${fake}'`).replace("'./crypto.js'", `'${cryptoUrl}'`)));

const dek = await C.unwrapDek(await (async () => {
  const k = await C.deriveKek('a long test passphrase', C.randomBytes(16), 1000);
  globalThis.kek = k;
  return C.wrapDek(await C.generateDek(), k, 'x');
})(), globalThis.kek, 'x');

const month = { month: 10, year: 2026, salary: 45678, takeHome: 2987, pots: [{ name: 'Rentpot', amount: 900 }] };
const SECRETS = ['45678', '2987', 'Rentpot', 'Japantrip', 'Freemoneytext', 'Groceries', '1257L', 'Gymbenefit', 'Holiday'];

function seed() {
  Object.keys(fb.store).forEach(k => delete fb.store[k]);
  localStorage.clear();
  Object.assign(fb.store, {
    'users/u1/months/1700000000000': month,
    'users/u1/settings/payDay': { payDay: 25 },
    'users/u1/settings/density': { density: 'compact' },
    'users/u1/settings/emailPrefs': { email: 'x@example.test', enabled: false },
    'users/u1/settings/taxCode': { code: 'OLD1' },
    'users/u1/savingsGoals/sg_holiday': { id: 'sg_holiday', potName: 'Holiday', goalName: 'Japantrip', targetAmount: 3000 },
    'users/u1/inbox/1700000000001': { id: 1700000000001, icon: 'x', title: 'Saved', body: 'Freemoneytext', time: 't', read: false },
  });
  localStorage.setItem('finance_history', JSON.stringify([{ ...month, id: 1700000000000 }]));
  localStorage.setItem('finance_taxcode', JSON.stringify({ code: '1257L' }));
  localStorage.setItem('finance_budget', JSON.stringify([{ name: 'Groceries', budget: 250 }]));
  localStorage.setItem('finance_benefits', JSON.stringify([{ name: 'Gymbenefit', value: 30 }]));
  C.setDataKey(dek);
  S.open('u1');
}

function assertNoPlaintext() {
  const dump = JSON.stringify(Object.entries(fb.store).filter(([k]) => !k.endsWith('/density')));
  for (const secret of SECRETS) assert.ok(!dump.includes(secret), `${secret} is readable on the server`);
}

test('migration encrypts everything, including local-only data', async () => {
  seed();
  const data = await S.loadAll();
  assert.ok(data.legacy > 0);
  await S.migrate(data, () => {}, { firstRun: true });
  S.clearLegacyLocal();
  assertNoPlaintext();
  assert.equal(fb.store['users/u1/settings/emailPrefs'], undefined);
  assert.equal(fb.store['users/u1/savingsGoals/sg_holiday'], undefined);
  for (const [path, d] of Object.entries(fb.store)) {
    if (path.endsWith('/density')) continue;
    assert.deepEqual(Object.keys(d.enc).sort(), ['ct', 'iv', 'v'], path);
  }
  const m = fb.store['users/u1/months/1700000000000'];
  assert.deepEqual(Object.keys(m).sort(), ['enc', 'monthId', 'schemaVersion', 'taxYear', 'updatedAt']);
  assert.equal(m.taxYear, '2026/27');
  for (const v of Object.values(localStorage)) if (typeof v === 'string') for (const s of SECRETS) assert.ok(!v.includes(s), `${s} left in localStorage`);

  S.open('u1');
  const again = await S.loadAll();
  assert.equal(again.legacy, 0);
  assert.equal(again.months[0].salary, 45678);
  assert.equal(again.months[0].id, 1700000000000);
  assert.equal(again.goals.sg_holiday.goalName, 'Japantrip');
  assert.equal(again.inbox[0].body, 'Freemoneytext');
  assert.equal(again.settings.payDay.payDay, 25);
  assert.equal(again.settings.taxCode.code, '1257L', 'local tax code should win on first run');
  assert.equal(again.settings.budget.items[0].name, 'Groceries');
  assert.equal(again.settings.benefits.items[0].name, 'Gymbenefit');
});

test('an interrupted migration leaves data intact and resumes', async () => {
  seed();
  fb.failNext.commit = true;
  await assert.rejects(S.migrate(await S.loadAll(), () => {}, { firstRun: true }));
  assert.equal(fb.store['users/u1/months/1700000000000'].salary, 45678);
  assert.ok(localStorage.getItem('finance_budget'));
  S.open('u1');
  await S.migrate(await S.loadAll(), () => {}, { firstRun: true });
  assertNoPlaintext();
});

test('writes before data has loaded are ignored', async () => {
  seed();
  await S.writePrivate('draft', { salary: '1' });
  assert.equal(fb.store['users/u1/settings/draft'], undefined);
});

test('writes are encrypted and partial updates merge', async () => {
  seed();
  await S.loadAll();
  await S.writePrivate('draft', { salary: '45678' });
  await S.writePrivate('draft', { bonus: '2987' });
  await S.saveGoal({ id: 'sg_car', potName: 'Holiday', goalName: 'Japantrip' });
  const draft = fb.store['users/u1/settings/draft'];
  assert.deepEqual(await C.decryptJson(draft.enc, 'u1/settings/draft'), { salary: '45678', bonus: '2987' });
  const ids = Object.keys(fb.store).filter(k => k.includes('/savingsGoals/g_'));
  assert.equal(ids.length, 1);
  await S.deleteGoal('sg_car');
  assert.equal(fb.store[ids[0]], undefined);
});

test('a ciphertext copied onto another month is rejected, not shown as empty', async () => {
  seed();
  await S.loadAll();
  await S.saveMonth({ ...month, id: 1 });
  fb.store['users/u1/months/2'] = fb.store['users/u1/months/1'];
  S.open('u1');
  await assert.rejects(S.loadAll());
});

test('erase removes data and keys but keeps display preferences', async () => {
  seed();
  fb.store['users/u1/security/keys'] = { schemaVersion: 1 };
  await S.eraseData();
  assert.deepEqual(Object.keys(fb.store), ['users/u1/settings/density']);
  await S.eraseData({ everything: true });
  assert.deepEqual(Object.keys(fb.store), []);
});
