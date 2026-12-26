/**
 * modules/crypto.js
 * Client-side encryption using only the Web Crypto API. No imports, no DOM,
 * no logging, so it also runs under Node for tests.
 */

export const KDF_NAME = 'PBKDF2-SHA256';
export const KDF_ITERATIONS = 600000;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

let _dek = null;

const subtle = () => globalThis.crypto.subtle;
const utf8 = s => new TextEncoder().encode(s);

/**
 * Returns cryptographically random bytes.
 * @param {number} n - Number of bytes
 * @returns {Uint8Array}
 */
export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

/**
 * Encodes bytes as base64.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {string}
 */
export function toBase64(bytes) {
  const u8 = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Decodes base64 into bytes.
 * @param {string} str
 * @returns {Uint8Array}
 */
export function fromBase64(str) {
  return Uint8Array.from(atob(str), c => c.charCodeAt(0));
}

/**
 * Derives the passphrase key-encryption key with PBKDF2-SHA256.
 * @param {string} passphrase
 * @param {Uint8Array} salt - 16 random bytes stored per user
 * @param {number} [iterations]
 * @returns {Promise<CryptoKey>} Non-extractable AES-GCM key for wrapping only
 */
export async function deriveKek(passphrase, salt, iterations = KDF_ITERATIONS) {
  const material = await subtle().importKey('raw', utf8(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']
  );
}

/**
 * Generates a new data key. Extractable only so it can be wrapped; unwrap it
 * again (non-extractable) before using it for data.
 * @returns {Promise<CryptoKey>}
 */
export function generateDek() {
  return subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

/**
 * Turns a passkey's PRF output into a wrapping key with HKDF-SHA256. The
 * caller zeroes the output afterwards.
 * @param {Uint8Array} prf
 * @returns {Promise<CryptoKey>} Non-extractable AES-GCM key for wrapping only
 */
export async function keyFromPrf(prf) {
  const material = await subtle().importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8('payunite-dek-wrap-v1') },
    material, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']
  );
}

/**
 * Wraps the data key with a key-encryption key.
 * @param {CryptoKey} dek - Extractable data key
 * @param {CryptoKey} kek
 * @param {string} aad - Binds the wrapper to a user and slot
 * @returns {Promise<{iv: string, ct: string}>}
 */
export async function wrapDek(dek, kek, aad) {
  const iv = randomBytes(12);
  const ct = await subtle().wrapKey('raw', dek, kek, { name: 'AES-GCM', iv, additionalData: utf8(aad) });
  return { iv: toBase64(iv), ct: toBase64(ct) };
}

/**
 * Unwraps the data key. Rejects if the key-encryption key or AAD is wrong.
 * @param {{iv: string, ct: string}} wrapped
 * @param {CryptoKey} kek
 * @param {string} aad
 * @param {boolean} [extractable] - True only when the key must be re-wrapped
 * @returns {Promise<CryptoKey>}
 */
export function unwrapDek(wrapped, kek, aad, extractable = false) {
  return subtle().unwrapKey(
    'raw', fromBase64(wrapped.ct), kek,
    { name: 'AES-GCM', iv: fromBase64(wrapped.iv), additionalData: utf8(aad) },
    { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts any JSON value with AES-GCM and a fresh IV.
 * @param {*} value
 * @param {string} aad - `uid/collection/docId`
 * @param {CryptoKey} [key] - Defaults to the unlocked data key
 * @returns {Promise<{v: 1, iv: string, ct: string}>}
 */
export async function encryptJson(value, aad, key = _dek) {
  if (!key) throw new Error('locked');
  const iv = randomBytes(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad) }, key, utf8(JSON.stringify(value)));
  return { v: 1, iv: toBase64(iv), ct: toBase64(ct) };
}

/**
 * Decrypts an `enc` field. Rejects on tampering or a mismatched document path.
 * @param {{v: number, iv: string, ct: string}} enc
 * @param {string} aad - `uid/collection/docId`
 * @param {CryptoKey} [key]
 * @returns {Promise<*>}
 */
export async function decryptJson(enc, aad, key = _dek) {
  if (!key) throw new Error('locked');
  if (!enc || enc.v !== 1) throw new Error('unsupported');
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: fromBase64(enc.iv), additionalData: utf8(aad) }, key, fromBase64(enc.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

/**
 * Creates a 256-bit recovery key.
 * @returns {Promise<{text: string, kek: CryptoKey}>} `text` is shown to the user once
 */
export async function generateRecoveryKey() {
  const bytes = randomBytes(32);
  let bits = 0, acc = 0, out = '';
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += B32[(acc >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  const kek = await _importKek(bytes);
  bytes.fill(0);
  return { text: out.match(/.{1,4}/g).join('-'), kek };
}

/**
 * Turns a typed recovery key back into its key-encryption key.
 * @param {string} text - Spaces, dashes and case are ignored
 * @returns {Promise<CryptoKey>}
 */
export async function importRecoveryKey(text) {
  const clean = String(text).toUpperCase().replace(/[^A-Z0-9]/g, '')
    .replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B');
  if (clean.length !== 52) throw new Error('bad-recovery-key');
  const bytes = new Uint8Array(32);
  let bits = 0, acc = 0, n = 0;
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error('bad-recovery-key');
    acc = ((acc << 5) | v) & 0xffff; bits += 5;
    if (bits >= 8 && n < 32) { bytes[n++] = (acc >>> (bits - 8)) & 255; bits -= 8; }
  }
  const kek = await _importKek(bytes);
  bytes.fill(0);
  return kek;
}

/**
 * Imports raw recovery bytes as a wrapping key.
 * @param {Uint8Array} bytes
 * @returns {Promise<CryptoKey>}
 */
function _importKek(bytes) {
  return subtle().importKey('raw', bytes, { name: 'AES-GCM' }, false, ['wrapKey', 'unwrapKey']);
}

/**
 * Holds the unlocked, non-extractable data key in memory.
 * @param {CryptoKey} key
 */
export function setDataKey(key) {
  if (key.extractable) throw new Error('data key must be non-extractable');
  _dek = key;
}

/**
 * @returns {CryptoKey|null} The unlocked data key
 */
export function getDataKey() { return _dek; }

/**
 * Drops the data key from memory.
 */
export function lock() { _dek = null; }
