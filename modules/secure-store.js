/**
 * modules/secure-store.js
 * The only module that reads or writes user data in Firestore. Sensitive content
 * is encrypted before it leaves the browser; the offline cache holds the same
 * ciphertext that Firestore does.
 */

import { db, collection, doc, setDoc, getDocFromServer, getDocsFromServer, deleteDoc, writeBatch, runTransaction } from './firebase.js';
import { encryptJson, decryptJson, randomBytes, getDataKey } from './crypto.js';

export const SCHEMA_VERSION = 1;
const BATCH_LIMIT = 400;
const COLLECTIONS = ['months', 'settings', 'savingsGoals', 'inbox'];
const PLAIN_SETTINGS = ['density', 'dashboardLayout', 'dashboard'];
export const PRIVATE_SETTINGS = ['payDay', 'studentLoan', 'pension', 'taxCode', 'draft', 'budget', 'costOfLiving', 'benefits', 'profile', 'payslipLayouts', 'potAdjustments', 'planner'];
const LIST_SETTINGS = ['budget', 'costOfLiving', 'benefits'];
const INBOX_PLAIN = ['id', 'icon', 'time', 'read', 'action'];
const ENVELOPE = ['enc', 'monthId', 'taxYear', 'updatedAt', 'schemaVersion'];

export const LEGACY_KEYS = [
  'uk-finance-tracker', 'finance_history', 'uk-finance-history', 'finance_sl', 'finance_pension',
  'finance_taxcode', 'finance_goals', 'finance_budget', 'finance_col', 'finance_benefits', 'finance_payDay',
];

let _uid = null;
let _raw = _emptyRaw();
let _private = {};
let _goalIds = {};
let _queues = {};
let _timers = {};
let _loaded = false; // no setting writes until existing values have been read

function _emptyRaw() { return { months: {}, settings: {}, savingsGoals: {}, inbox: {} }; }
const _aad = (coll, id) => `${_uid}/${coll}/${id}`;
const _ref = (coll, id) => doc(db, 'users', _uid, coll, String(id));
const _cacheKey = uid => `pu_cache_${uid}`;
const _keysCacheKey = uid => `pu_keys_${uid}`;
const _clean = v => JSON.parse(JSON.stringify(v));
const _now = () => new Date().toISOString();

/**
 * Selects the signed-in user.
 * @param {string} uid
 */
export function open(uid) {
  _uid = uid;
  _raw = _emptyRaw(); _private = {}; _goalIds = {}; _queues = {}; _timers = {}; _loaded = false;
}

function _persistCache() {
  try { localStorage.setItem(_cacheKey(_uid), JSON.stringify(_raw)); } catch (e) {}
}

function _cachePut(coll, id, data) {
  if (data === null) delete _raw[coll][id];
  else _raw[coll][id] = data;
  _persistCache();
}

// Keeps writes to one document in call order without waiting for the server ack.
function _queue(path, work) {
  const prev = _queues[path] || Promise.resolve();
  let ack;
  const step = prev.catch(() => {}).then(async () => { ack = await work(); });
  _queues[path] = step;
  return step.then(() => ack?.done);
}

// ── Key document ─────────────────────────────────────────────────────────────
const _keysRef = () => doc(db, 'users', _uid, 'security', 'keys');

/**
 * Reads security/keys. Falls back to the cached copy when offline and throws if
 * neither is available, so an error is never mistaken for "no keys yet".
 * @returns {Promise<object|null>}
 */
export async function getKeys() {
  try {
    const snap = await getDocFromServer(_keysRef());
    const data = snap.exists() ? snap.data() : null;
    if (data) localStorage.setItem(_keysCacheKey(_uid), JSON.stringify(data));
    else localStorage.removeItem(_keysCacheKey(_uid));
    return data;
  } catch (e) {
    const cached = localStorage.getItem(_keysCacheKey(_uid));
    if (cached && e?.code !== 'permission-denied') return JSON.parse(cached);
    throw e;
  }
}

/**
 * Creates security/keys, refusing to overwrite one made by another device.
 * @param {object} data
 */
export async function createKeys(data) {
  await runTransaction(db, async tx => {
    if ((await tx.get(_keysRef())).exists()) throw new Error('keys-exist');
    tx.set(_keysRef(), data);
  });
  localStorage.setItem(_keysCacheKey(_uid), JSON.stringify(data));
}

/**
 * Replaces security/keys (passphrase change, new recovery key, migration flag).
 * @param {object} data - The complete document
 */
export async function saveKeys(data) {
  await setDoc(_keysRef(), data);
  localStorage.setItem(_keysCacheKey(_uid), JSON.stringify(data));
}

// ── Passkeys, devices and sessions ───────────────────────────────────────────
// Passkey records hold only a credential ID, a salt and the wrapped data key.
const _passkeys = () => collection(db, 'users', _uid, 'security', 'passkeys', 'items');
const _passkeyRef = id => doc(db, 'users', _uid, 'security', 'passkeys', 'items', id);
const _passkeyCacheKey = uid => `pu_passkeys_${uid}`;
const _sessionsRef = () => doc(db, 'users', _uid, 'security', 'sessions');

export async function listPasskeys() {
  try {
    const snap = await getDocsFromServer(_passkeys());
    const list = [];
    snap.forEach(d => list.push({ ...d.data(), id: d.id }));
    localStorage.setItem(_passkeyCacheKey(_uid), JSON.stringify(list));
    return list;
  } catch (e) {
    // Offline, or the rules for passkeys are not published yet.
    try { return JSON.parse(localStorage.getItem(_passkeyCacheKey(_uid))) || []; } catch (x) { return []; }
  }
}
export const savePasskey = (id, data) => setDoc(_passkeyRef(id), data);
export const deletePasskey = async id => { await deleteDoc(_passkeyRef(id)); localStorage.removeItem(_passkeyCacheKey(_uid)); };

/** Device records are encrypted like other data. */
export async function saveDevice(id, data) {
  const { stored } = await _seal('devices', id, data);
  await setDoc(_ref('devices', id), stored);
}
export async function listDevices() {
  const snap = await getDocsFromServer(collection(db, 'users', _uid, 'devices'));
  const rows = [];
  snap.forEach(d => rows.push([d.id, d.data()]));
  const out = [];
  for (const [id, d] of rows) {
    try { out.push({ ...await decryptJson(d.enc, _aad('devices', id)), id }); } catch (e) { /* from before a reset */ }
  }
  return out;
}
export const deleteDevice = id => deleteDoc(_ref('devices', id));

/** @returns {Promise<number>} Sessions started before this time should sign out */
export async function getSignOutBefore() {
  const snap = await getDocFromServer(_sessionsRef());
  return snap.exists() ? Number(snap.data().signOutBefore) || 0 : 0;
}
export const setSignOutBefore = time => setDoc(_sessionsRef(), { signOutBefore: time });

// ── Beta invites ─────────────────────────────────────────────────────────────
// Enforced by firestore.rules. A code is the document ID, so it can be looked up
// only by someone who already has it.
const _inviteRef = code => doc(db, 'invites', code);
const _memberRef = uid => doc(db, 'members', uid);

/** What decides whether an account may use the app. Throws if it can't be read. */
export async function accessFacts(uid) {
  const [member, keys, admin] = await Promise.all([
    getDocFromServer(_memberRef(uid)), getDocFromServer(doc(db, 'users', uid, 'security', 'keys')), isAdmin(uid),
  ]);
  return { member: member.exists() ? member.data() : null, hasData: keys.exists(), admin };
}

/** True only for accounts listed in `admins`, which is edited in the Firebase console. */
export async function isAdmin(uid) {
  try { return (await getDocFromServer(doc(db, 'admins', uid))).exists(); }
  catch (e) { return false; }
}

/**
 * Looks a code up before there is an account.
 * @returns {'ok'|'bad'|'unknown'} 'unknown' when the rules don't allow looking yet
 */
export async function checkInvite(code) {
  if (code.includes('/')) return 'bad';
  try {
    const snap = await getDocFromServer(_inviteRef(code));
    return snap.exists() && !snap.data().usedBy ? 'ok' : 'bad';
  } catch (e) {
    if (e?.code === 'permission-denied') return 'unknown';
    throw e;
  }
}

/** Uses a code once: the membership and the used mark are written together. */
export async function redeemInvite(uid, code) {
  await runTransaction(db, async tx => {
    const invite = await tx.get(_inviteRef(code));
    if (!invite.exists() || invite.data().usedBy) throw new Error('invite-invalid');
    tx.set(_memberRef(uid), { code, active: true, joinedAt: _now() });
    tx.set(_inviteRef(code), { ...invite.data(), usedBy: uid, usedAt: _now() });
  });
}

export async function createInvite(code, label) {
  await runTransaction(db, async tx => {
    if ((await tx.get(_inviteRef(code))).exists()) throw new Error('invite-exists');
    tx.set(_inviteRef(code), { label, createdAt: _now(), usedBy: null, usedAt: null });
  });
}

export async function listInvites() {
  const snap = await getDocsFromServer(collection(db, 'invites'));
  const list = [];
  snap.forEach(d => list.push({ ...d.data(), code: d.id }));
  for (const item of list.filter(i => i.usedBy)) {
    const member = await getDocFromServer(_memberRef(item.usedBy));
    item.active = member.exists() ? member.data().active : false;
  }
  return list.sort((a, b) => String(b.createdAt).localeCompare(a.createdAt));
}

export const deleteInvite = code => deleteDoc(_inviteRef(code));

export async function setMemberActive(uid, active) {
  const snap = await getDocFromServer(_memberRef(uid));
  await setDoc(_memberRef(uid), { ...(snap.exists() ? snap.data() : {}), active });
}

// ── Feedback tickets ─────────────────────────────────────────────────────────
// Readable by administrators only (firestore.rules).
export async function listTickets() {
  const snap = await getDocsFromServer(collection(db, 'tickets'));
  const list = [];
  snap.forEach(d => list.push({ ...d.data(), id: d.id }));
  return list.sort((a, b) => String(b.createdAt).localeCompare(a.createdAt));
}

/** Saves changes and adds `entries` to the ticket's history. Returns the new history. */
export async function updateTicket(id, changes, entries = []) {
  const ref = doc(db, 'tickets', id);
  const data = (await getDocFromServer(ref)).data();
  const history = [...(data.history || []), ...entries.map(e => ({ ...e, at: _now() }))];
  await setDoc(ref, { ...data, ...changes, ...(entries.length && { history }), updatedAt: _now() });
  return history;
}

export const deleteTicket = id => deleteDoc(doc(db, 'tickets', id));

// ── Reading ──────────────────────────────────────────────────────────────────
async function _fetchRaw() {
  try {
    const snaps = await Promise.all(COLLECTIONS.map(c => getDocsFromServer(collection(db, 'users', _uid, c))));
    const raw = _emptyRaw();
    snaps.forEach((snap, i) => snap.forEach(d => { raw[COLLECTIONS[i]][d.id] = d.data(); }));
    return { raw, offline: false };
  } catch (e) {
    const cached = localStorage.getItem(_cacheKey(_uid));
    if (!cached || e?.code === 'permission-denied') throw e;
    return { raw: JSON.parse(cached), offline: true };
  }
}

// Returns { data, legacy } for one stored document, accepting plaintext or encrypted.
async function _decode(coll, id, d) {
  if (coll === 'settings' && PLAIN_SETTINGS.includes(id)) return { data: d, legacy: false };
  if (!d.enc) return { data: d, legacy: true };
  const data = await decryptJson(d.enc, _aad(coll, id));
  const allowed = coll === 'inbox' ? [...INBOX_PLAIN, ...ENVELOPE] : ENVELOPE;
  const extra = Object.keys(d).filter(k => !allowed.includes(k));
  if (coll === 'inbox') INBOX_PLAIN.forEach(k => { if (k in d) data[k] = d[k]; });
  // Plaintext fields beside `enc` come from an older app version, so they are newer.
  extra.forEach(k => { data[k] = d[k]; });
  return { data, legacy: extra.length > 0 };
}

/**
 * Loads and decrypts everything for the current user. Throws if any month, goal
 * or financial setting cannot be decrypted.
 * @returns {Promise<object>} months, goals, inbox, settings, legacy count, offline flag
 */
export async function loadAll() {
  const { raw, offline } = await _fetchRaw();
  _raw = raw; _private = {}; _goalIds = {};
  const out = { months: [], goals: {}, inbox: [], settings: {}, legacy: 0, offline };

  for (const [id, d] of Object.entries(raw.months)) {
    const { data, legacy } = await _decode('months', id, d);
    out.months.push({ ...data, id: parseInt(id) });
    if (legacy) out.legacy++;
  }
  out.months.sort((a, b) => b.id - a.id);

  for (const [id, d] of Object.entries(raw.settings)) {
    if (id === 'emailPrefs') { out.legacy++; continue; }
    const { data, legacy } = await _decode('settings', id, d);
    out.settings[id] = data;
    if (PRIVATE_SETTINGS.includes(id)) _private[id] = data;
    if (legacy) out.legacy++;
  }

  const seen = {};
  for (const [docId, d] of Object.entries(raw.savingsGoals)) {
    const { data, legacy } = await _decode('savingsGoals', docId, d);
    const slug = data.id || docId;
    (_goalIds[slug] = _goalIds[slug] || []).push(docId);
    if (!seen[slug] || (d.updatedAt || '') > seen[slug]) { out.goals[slug] = data; seen[slug] = d.updatedAt || ''; }
    if (legacy || !d.enc) out.legacy++;
  }

  for (const [id, d] of Object.entries(raw.inbox)) {
    try {
      const { data, legacy } = await _decode('inbox', id, d);
      out.inbox.push(data);
      if (legacy) out.legacy++;
    } catch (e) { /* one unreadable notification must not lock the user out */ }
  }
  out.inbox.sort((a, b) => b.id - a.id);

  _persistCache();
  _loaded = true;
  return out;
}

// ── Writing ──────────────────────────────────────────────────────────────────
function _taxYear(entry) {
  const y = entry.month >= 3 ? entry.year : entry.year - 1;
  return `${y}/${String(y + 1).slice(2)}`;
}

// Builds the stored form of a document plus the exact plaintext that was encrypted.
async function _seal(coll, id, data) {
  const value = _clean(data);
  const meta = { updatedAt: _now(), schemaVersion: SCHEMA_VERSION };
  let payload = value;
  if (coll === 'months') Object.assign(meta, { monthId: String(id), taxYear: _taxYear(value) });
  if (coll === 'inbox') {
    payload = { title: value.title, body: value.body };
    INBOX_PLAIN.forEach(k => { if (k in value) meta[k] = value[k]; });
  }
  return { payload, stored: { ...meta, enc: await encryptJson(payload, _aad(coll, id)) } };
}

function _write(coll, id, data) {
  return _queue(`${coll}/${id}`, async () => {
    const plain = coll === 'settings' && PLAIN_SETTINGS.includes(id);
    const stored = plain ? _clean(data) : (await _seal(coll, id, data)).stored;
    _cachePut(coll, String(id), stored);
    return { done: setDoc(_ref(coll, id), stored) };
  });
}

function _remove(coll, id) {
  return _queue(`${coll}/${id}`, async () => {
    _cachePut(coll, String(id), null);
    return { done: deleteDoc(_ref(coll, id)) };
  });
}

export const saveMonth = entry => _write('months', entry.id, entry);
export const deleteMonth = id => _remove('months', id);
export const saveInboxItem = item => _write('inbox', item.id, item);
export const deleteInboxItem = id => _remove('inbox', id);
export const savePlainSetting = (id, data) => _write('settings', id, data);

/**
 * Partial update of an encrypted setting: read, decrypt, merge, re-encrypt, write.
 * @param {string} name
 * @param {object} patch
 */
export function writePrivate(name, patch) {
  if (!_loaded || !getDataKey()) return Promise.resolve();
  _private[name] = { ..._private[name], ..._clean(patch) };
  return _write('settings', name, _private[name]);
}

/**
 * Same as writePrivate, batched while the user is still typing.
 * @param {string} name
 * @param {object} patch
 */
export function writePrivateSoon(name, patch) {
  if (!_loaded || !getDataKey()) return;
  _private[name] = { ..._private[name], ..._clean(patch) };
  clearTimeout(_timers[name]?.id);
  const run = () => { delete _timers[name]; return _write('settings', name, _private[name]); };
  _timers[name] = { run, id: setTimeout(() => run().catch(() => {}), 1500) };
}

/**
 * @param {string} name
 * @returns {object|null} The decrypted setting held in memory
 */
export function readPrivate(name) {
  return _private[name] ? _clean(_private[name]) : null;
}

/**
 * Sends debounced writes now, giving the server a short time to accept them.
 */
export async function flush() {
  const pending = Object.values(_timers).map(t => { clearTimeout(t.id); return t.run().catch(() => {}); });
  await Promise.race([Promise.all(pending), new Promise(r => setTimeout(r, 2000))]);
}

// Goal documents use random ids because the goal's slug contains the pot name.
function _newGoalId() {
  return 'g_' + Array.from(randomBytes(12), b => b.toString(16).padStart(2, '0')).join('');
}

export function saveGoal(goal) {
  const ids = _goalIds[goal.id] = _goalIds[goal.id] || [];
  let docId = ids.find(i => i.startsWith('g_'));
  if (!docId) { docId = _newGoalId(); ids.push(docId); }
  return _write('savingsGoals', docId, goal);
}

export function deleteGoal(slug) {
  const ids = _goalIds[slug] || [];
  delete _goalIds[slug];
  return Promise.all(ids.map(id => _remove('savingsGoals', id)));
}

// ── Migration ────────────────────────────────────────────────────────────────
function _readLegacy(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}

/**
 * Plaintext left in localStorage by earlier versions.
 * @returns {object}
 */
export function readLegacyLocal() {
  return {
    months: _readLegacy('finance_history') || _readLegacy('uk-finance-history') || [],
    goals: _readLegacy('finance_goals') || {},
    payDay: parseInt(localStorage.getItem('finance_payDay')) || null,
    draft: _readLegacy('uk-finance-tracker'),
    studentLoan: _readLegacy('finance_sl'),
    pension: _readLegacy('finance_pension'),
    taxCode: _readLegacy('finance_taxcode'),
    budget: _readLegacy('finance_budget') || [],
    costOfLiving: _readLegacy('finance_col') || [],
    benefits: _readLegacy('finance_benefits') || [],
  };
}

export function hasLegacyLocal() {
  return LEGACY_KEYS.some(k => localStorage.getItem(k) !== null);
}

// Lists the writes needed; each group must be committed in the same batch.
function _planGroups(data, local, firstRun) {
  const groups = [];
  const set = (coll, id, value) => ({ type: 'set', coll, id: String(id), value });
  const del = (coll, id) => ({ type: 'delete', coll, id });
  const stale = (coll, id) => {
    const d = _raw[coll][id];
    const allowed = coll === 'inbox' ? [...INBOX_PLAIN, ...ENVELOPE] : ENVELOPE;
    return !d.enc || Object.keys(d).some(k => !allowed.includes(k));
  };

  data.months.forEach(m => {
    if (_raw.months[m.id] && stale('months', m.id)) groups.push([set('months', m.id, m)]);
  });
  if (!Object.keys(_raw.months).length) local.months.forEach(m => groups.push([set('months', m.id, m)]));

  Object.entries(data.settings).forEach(([id, value]) => {
    if (!PLAIN_SETTINGS.includes(id) && stale('settings', id)) groups.push([set('settings', id, value)]);
  });
  if (_raw.settings.emailPrefs) groups.push([del('settings', 'emailPrefs')]);

  // Local-only values: add what is missing, and merge lists by item name.
  ['payDay', 'studentLoan', 'pension', 'taxCode', 'draft'].forEach(name => {
    // Before this release pension, student loan and tax code were written to
    // Firestore but only ever read from this browser, so the local copy wins once.
    const preferLocal = firstRun && ['studentLoan', 'pension', 'taxCode'].includes(name);
    if (!local[name] || (_raw.settings[name] && !preferLocal)) return;
    groups.push([set('settings', name, name === 'payDay' ? { payDay: local.payDay } : local[name])]);
  });
  LIST_SETTINGS.forEach(name => {
    const have = data.settings[name]?.items || [];
    const extra = local[name].filter(i => !have.some(h => h.name === i.name));
    if (extra.length) groups.push([set('settings', name, { items: [...have, ...extra] })]);
  });

  Object.entries(_raw.savingsGoals).forEach(([docId, d]) => {
    if (d.enc && docId.startsWith('g_') && !stale('savingsGoals', docId)) return;
    const slug = Object.keys(_goalIds).find(s => _goalIds[s].includes(docId));
    const value = { ...data.goals[slug], id: slug };
    if (docId.startsWith('g_')) groups.push([set('savingsGoals', docId, value)]);
    else groups.push([set('savingsGoals', _newGoalId(), value), del('savingsGoals', docId)]);
  });
  Object.entries(local.goals).forEach(([slug, g]) => {
    if (!data.goals[slug]) groups.push([set('savingsGoals', _newGoalId(), { ...g, id: slug })]);
  });

  data.inbox.forEach(item => {
    if (_raw.inbox[item.id] && stale('inbox', item.id)) groups.push([set('inbox', item.id, item)]);
  });
  return groups;
}

/**
 * Encrypts all plaintext data. Every document is encrypted, decrypted and
 * compared before anything is written, so a failed check changes nothing.
 * Safe to run again after an interruption.
 * @param {object} data - Result of loadAll()
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function migrate(data, onProgress = () => {}, { firstRun = false } = {}) {
  const groups = _planGroups(data, readLegacyLocal(), firstRun);
  const ops = groups.flat();
  const total = ops.length * 2;
  let done = 0;

  for (const op of ops) {
    if (op.type === 'set') {
      const { payload, stored } = await _seal(op.coll, op.id, op.value);
      const back = await decryptJson(stored.enc, _aad(op.coll, op.id));
      const expected = op.coll === 'inbox' ? { title: op.value.title, body: op.value.body } : op.value;
      if (JSON.stringify(back) !== JSON.stringify(_clean(expected)) || JSON.stringify(back) !== JSON.stringify(payload)) {
        throw new Error('verify-failed');
      }
      op.stored = stored;
    }
    onProgress(++done, total);
  }

  let start = 0;
  while (start < groups.length) {
    const batch = writeBatch(db);
    const chunk = [];
    while (start < groups.length && chunk.length + groups[start].length <= BATCH_LIMIT) chunk.push(...groups[start++]);
    chunk.forEach(op => {
      if (op.type === 'set') batch.set(_ref(op.coll, op.id), op.stored);
      else batch.delete(_ref(op.coll, op.id));
    });
    await batch.commit();
    chunk.forEach(op => { if (op.type === 'set') _raw[op.coll][op.id] = op.stored; else delete _raw[op.coll][op.id]; });
    _persistCache();
    done += chunk.length;
    onProgress(done, total);
  }
}

/**
 * Removes the plaintext copies earlier versions kept in this browser. Call only
 * after they have been stored encrypted.
 */
export function clearLegacyLocal() {
  LEGACY_KEYS.forEach(k => localStorage.removeItem(k));
  Object.keys(localStorage).filter(k => k.startsWith('tax_milestones_')).forEach(k => localStorage.removeItem(k));
}

/**
 * Removes this user's cached ciphertext from the browser.
 */
export function clearCache(uid = _uid) {
  Object.values(_timers).forEach(t => clearTimeout(t.id));
  _timers = {}; _private = {}; _raw = _emptyRaw(); _goalIds = {};
  localStorage.removeItem(_cacheKey(uid));
  localStorage.removeItem(_keysCacheKey(uid));
  localStorage.removeItem(_passkeyCacheKey(uid));
}

/**
 * Permanently deletes every data document and security/keys for this user.
 * @param {{ everything?: boolean }} [opts] - Also delete UI preferences
 */
export async function eraseData({ everything = false, onProgress = () => {} } = {}) {
  const snaps = await Promise.all(COLLECTIONS.map(c => getDocsFromServer(collection(db, 'users', _uid, c))));
  const refs = [];
  snaps.forEach((snap, i) => snap.forEach(d => {
    if (!everything && COLLECTIONS[i] === 'settings' && PLAIN_SETTINGS.includes(d.id)) return;
    refs.push(_ref(COLLECTIONS[i], d.id));
  }));
  // These have their own rules, which may not be published yet.
  const extra = [[_passkeys(), id => _passkeyRef(id)], [collection(db, 'users', _uid, 'devices'), id => _ref('devices', id)]];
  for (const [coll, ref] of extra) {
    try { (await getDocsFromServer(coll)).forEach(d => refs.push(ref(d.id))); }
    catch (e) { if (e?.code !== 'permission-denied') throw e; }
  }
  try { if ((await getDocFromServer(_sessionsRef())).exists()) refs.push(_sessionsRef()); }
  catch (e) { if (e?.code !== 'permission-denied') throw e; }
  refs.push(_keysRef());
  // Deleting the account also removes its feedback tickets.
  if (everything) {
    try {
      (await getDocsFromServer(collection(db, 'users', _uid, 'tickets'))).forEach(d => refs.push(doc(db, 'tickets', d.id), doc(db, 'users', _uid, 'tickets', d.id)));
    } catch (e) { if (e?.code !== 'permission-denied') throw e; }
  }
  // Deleting the account also gives up the place in the beta.
  if (everything) {
    try { const m = await getDocFromServer(_memberRef(_uid)); if (m.exists() && m.data().active) refs.push(_memberRef(_uid)); }
    catch (e) { if (e?.code !== 'permission-denied') throw e; }
  }
  for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    refs.slice(i, i + BATCH_LIMIT).forEach(r => batch.delete(r));
    await batch.commit();
    onProgress(Math.min(refs.length, i + BATCH_LIMIT), refs.length);
  }
  clearCache();
  clearLegacyLocal();
}
