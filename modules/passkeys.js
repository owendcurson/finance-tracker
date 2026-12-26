/**
 * modules/passkeys.js
 * Unlock with a passkey, using the WebAuthn PRF extension. The passkey only
 * derives a key on this device that unwraps the data key. It is not a sign-in,
 * no server checks it, and no PRF output is ever stored.
 */

import * as C from './crypto.js';
import * as store from './secure-store.js';

const b64url = bytes => C.toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => C.fromBase64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
const aad = (uid, id) => `${uid}/security/passkey/${id}`;
const rpId = () => location.hostname;

export const supported = () => !!(window.PublicKeyCredential && navigator.credentials?.create);

/** @returns {string} A plain explanation for a WebAuthn failure */
export function explain(error) {
  if (error?.message === 'no-prf') return 'This device or passkey provider doesn\'t support passkey unlock.';
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return 'The passkey prompt was cancelled or timed out. If the passkey isn\'t on this device, use your passphrase.';
  if (error?.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (error?.message === 'unknown-passkey' || error?.name === 'OperationError') return 'That passkey can\'t open your data. Use your passphrase instead.';
  return 'Something went wrong with the passkey. Use your passphrase instead.';
}

// Asks the passkey for its PRF output for the matching salt.
async function prfFor(records) {
  const allowCredentials = records.map(r => ({ type: 'public-key', id: fromB64url(r.credentialId) }));
  const prf = records.length === 1
    ? { eval: { first: C.fromBase64(records[0].salt) } }
    : { evalByCredential: Object.fromEntries(records.map(r => [r.credentialId, { first: C.fromBase64(r.salt) }])) };
  const assertion = await navigator.credentials.get({ publicKey: {
    challenge: C.randomBytes(32), rpId: rpId(), allowCredentials, userVerification: 'required', extensions: { prf },
  } });
  const first = assertion.getClientExtensionResults().prf?.results?.first;
  if (!first) throw new Error('no-prf');
  const record = records.find(r => r.credentialId === b64url(new Uint8Array(assertion.rawId)));
  if (!record) throw new Error('unknown-passkey');
  return { record, output: new Uint8Array(first) };
}

/**
 * Creates a passkey and stores the data key wrapped by it.
 * @param {{ uid: string, email: string, dek: CryptoKey, label: string }} input - `dek` must be extractable
 */
export async function register({ uid, email, dek, label }) {
  const created = await navigator.credentials.create({ publicKey: {
    challenge: C.randomBytes(32),
    rp: { id: rpId(), name: 'PayUnite' },
    user: { id: C.randomBytes(32), name: email, displayName: 'PayUnite unlock' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
    extensions: { prf: {} },
  } });
  if (!created.getClientExtensionResults().prf?.enabled) throw new Error('no-prf');

  const record = { credentialId: b64url(new Uint8Array(created.rawId)), salt: C.toBase64(C.randomBytes(32)) };
  // Some browsers only return PRF results from get(), so ask straight away.
  const { output } = await prfFor([record]);
  const id = 'pk_' + b64url(C.randomBytes(12));
  try {
    const wrapped = await C.wrapDek(dek, await C.keyFromPrf(output), aad(uid, id));
    await store.savePasskey(id, { ...record, wrapped, label, createdAt: new Date().toISOString(), lastUsedAt: null });
  } finally {
    output.fill(0);
  }
}

/**
 * @param {Array} records - Stored passkeys, each with its `id`
 * @returns {Promise<CryptoKey>} The data key
 */
export async function unlockWith(records, uid, extractable = false) {
  const { record, output } = await prfFor(records);
  try {
    const key = await C.unwrapDek(record.wrapped, await C.keyFromPrf(output), aad(uid, record.id), extractable);
    const { id, ...data } = record;
    store.savePasskey(id, { ...data, lastUsedAt: new Date().toISOString() }).catch(() => {});
    return key;
  } finally {
    output.fill(0);
  }
}
