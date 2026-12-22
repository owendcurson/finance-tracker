// Run with: node tests/crypto.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
// Loaded as a data URL so Node treats it as ESM without a package.json in the site.
const source = readFileSync(new URL('../modules/crypto.js', import.meta.url));
const C = await import('data:text/javascript;base64,' + source.toString('base64'));

const PATH = 'userA/months/1';
const data = { salary: 41234, pots: [{ name: 'Rent', amount: 900 }] };

async function setup() {
  const salt = C.randomBytes(16);
  const kek = await C.deriveKek('correct horse battery staple', salt);
  const dek = await C.generateDek();
  const recovery = await C.generateRecoveryKey();
  return {
    salt, recovery,
    byPass: await C.wrapDek(dek, kek, 'userA/security/passphrase'),
    byRecovery: await C.wrapDek(dek, recovery.kek, 'userA/security/recovery'),
    key: await C.unwrapDek(await C.wrapDek(dek, kek, 'x'), kek, 'x'),
  };
}
const s = await setup();

test('encrypt then decrypt round trip', async () => {
  const enc = await C.encryptJson(data, PATH, s.key);
  assert.equal(enc.v, 1);
  assert.ok(!Buffer.from(enc.ct, 'base64').toString('latin1').includes('Rent'));
  assert.deepEqual(await C.decryptJson(enc, PATH, s.key), data);
});

test('each encryption uses a fresh IV', async () => {
  const a = await C.encryptJson(data, PATH, s.key);
  const b = await C.encryptJson(data, PATH, s.key);
  assert.notEqual(a.iv, b.iv);
});

test('passphrase unwraps a non-extractable key that reads the data', async () => {
  const kek = await C.deriveKek('correct horse battery staple', s.salt);
  const key = await C.unwrapDek(s.byPass, kek, 'userA/security/passphrase');
  assert.equal(key.extractable, false);
  assert.deepEqual(await C.decryptJson(await C.encryptJson(data, PATH, s.key), PATH, key), data);
});

test('wrong passphrase fails', async () => {
  const kek = await C.deriveKek('wrong horse battery staple', s.salt);
  await assert.rejects(C.unwrapDek(s.byPass, kek, 'userA/security/passphrase'));
});

test('recovery key works when typed back loosely', async () => {
  assert.match(s.recovery.text, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  const kek = await C.importRecoveryKey(' ' + s.recovery.text.toLowerCase().replaceAll('-', ' ') + ' ');
  await C.unwrapDek(s.byRecovery, kek, 'userA/security/recovery');
});

test('wrong recovery key fails', async () => {
  const other = await C.generateRecoveryKey();
  await assert.rejects(C.unwrapDek(s.byRecovery, other.kek, 'userA/security/recovery'));
  await assert.rejects(C.importRecoveryKey('ABCD'));
});

test('tampered ciphertext fails', async () => {
  const enc = await C.encryptJson(data, PATH, s.key);
  const bytes = C.fromBase64(enc.ct);
  bytes[0] ^= 1;
  await assert.rejects(C.decryptJson({ ...enc, ct: C.toBase64(bytes) }, PATH, s.key));
});

test('ciphertext moved to another document or user fails', async () => {
  const enc = await C.encryptJson(data, PATH, s.key);
  await assert.rejects(C.decryptJson(enc, 'userA/months/2', s.key));
  await assert.rejects(C.decryptJson(enc, 'userB/months/1', s.key));
});

test('lock drops the key', async () => {
  C.setDataKey(s.key);
  C.lock();
  assert.equal(C.getDataKey(), null);
  await assert.rejects(C.encryptJson(data, PATH), /locked/);
});
