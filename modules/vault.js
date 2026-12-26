/**
 * modules/vault.js
 * Setup, unlock, recovery and migration screens. Passphrases and recovery keys
 * live only in local variables and form fields, which are removed on close.
 */

import * as C from './crypto.js';
import * as store from './secure-store.js';
import { MIN_LENGTH, passphraseProblems } from './passphrase.js';
import { pwnedCount, needsReverify, testRecoveryKey, lockDelay } from './security.js';
import * as passkeys from './passkeys.js';
import { auth, googleProvider, microsoftProvider, EmailAuthProvider,
         reauthenticateWithCredential, reauthenticateWithPopup, deleteUser, updateProfile,
         sendEmailVerification } from './firebase.js';

let _uid = null;
let _keys = null;
let _username = ''; // held until there is a key to encrypt it with
let _verifiedAt = 0; // last time the passphrase, passkey or recovery key was checked
let _warnedPwned = '';

const autoLock = () => localStorage.getItem('pu_autolock') || '60';
const lastActive = () => Number(localStorage.getItem('pu_last_active')) || 0;
const noteVerified = () => { _verifiedAt = Date.now(); };
const attr = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Lets a password manager file the passphrase under the account. Email accounts
// get a suffix so it cannot overwrite the saved account password.
const userField = () => {
  const email = auth.currentUser?.email || '';
  const name = usesPassword() ? `${email} (encryption)` : email;
  return `<input class="vault-user" type="text" id="pu-username" name="username" autocomplete="username" value="${attr(name)}" readonly tabindex="-1" aria-hidden="true">`;
};
const managerTip = '<p class="vault-note">Tip: save this in your password manager. You\'ll need it on each new device.</p>';

// Adds a show/hide button to every password box on the screen.
function addEyes(root) {
  root.querySelectorAll('input[type="password"]').forEach(input => {
    const wrap = document.createElement('div');
    wrap.className = 'vault-eye';
    input.before(wrap);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Show ' + (input.getAttribute('aria-label') || 'password').toLowerCase());
    btn.innerHTML = '<i class="ti ti-eye"></i>';
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = `<i class="ti ti-eye${show ? '-off' : ''}"></i>`;
      btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(show ? 'Show' : 'Hide', show ? 'Hide' : 'Show'));
    });
    wrap.append(input, btn);
  });
}

const q = (root, sel) => root.querySelector(sel);
const aadPass = () => `${_uid}/security/passphrase`;
const aadRec = () => `${_uid}/security/recovery`;

// ── Screen shell ─────────────────────────────────────────────────────────────
function show(title, sub, body) {
  let ov = document.getElementById('vault-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'vault-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    document.body.appendChild(ov);
  }
  const logo = (document.getElementById('auth-logo-mark')?.innerHTML || '').replace(/auth(g|c|m)\b/g, 'vlt$1');
  ov.setAttribute('aria-label', title);
  ov.innerHTML = `<div class="vault-wrap"><div class="auth-card">
    <div class="vault-brand">${logo}<span>Pay<em>Unite</em></span></div>
    <div class="auth-card-title">${title}</div>
    <div class="auth-card-sub">${sub}</div>
    ${body}
    <div class="auth-error vault-error" role="alert"></div>
  </div></div>`;
  addEyes(ov);
  ov.scrollTop = 0;
  q(ov, 'input:not(.vault-user)')?.focus();
  return ov;
}

function close() { document.getElementById('vault-overlay')?.remove(); }

function fail(root, msg) {
  const el = q(root, '.vault-error');
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
}

const signOutLink = '<button type="button" class="vault-link" data-act="signout">Sign out</button>';

function wireSignOut(root) {
  q(root, '[data-act="signout"]')?.addEventListener('click', () => window._confirmSignOut());
}

// Disables the button while slow work (key derivation, network) runs.
async function busy(btn, label, work) {
  const old = btn.innerHTML;
  btn.disabled = true; btn.textContent = label;
  try { return await work(); }
  finally { btn.disabled = false; btn.innerHTML = old; }
}

// ── Passphrase fields ────────────────────────────────────────────────────────
const usesPassword = () => (auth.currentUser?.providerData || []).some(p => p.providerId === 'password');
const personal = accountPassword => ({ name: `${auth.currentUser?.displayName || ''} ${_username}`, email: auth.currentUser?.email || '', accountPassword });

function strength(pass, who) {
  if (!pass) return { score: 0, label: '' };
  const problems = passphraseProblems(pass, who);
  if (problems.length) return { score: 1, label: 'Needs: ' + problems.join(', ') };
  return pass.length >= 20 ? { score: 4, label: 'Strong' } : pass.length >= 16 ? { score: 3, label: 'Good' } : { score: 2, label: 'Fair. Longer is stronger.' };
}

// Email accounts also give their account password so the two can be compared here
// on the device. The passphrase itself is never sent anywhere.
const newPassFields = () => `
  ${userField()}
  ${usesPassword() ? '<input class="auth-input" type="password" id="pu-account-password" name="account" placeholder="Your account password (to check they differ)" autocomplete="current-password" aria-label="Account password">' : ''}
  <input class="auth-input" type="password" id="pu-new-passphrase" name="new-passphrase" placeholder="New passphrase" autocomplete="new-password" aria-label="New passphrase">
  <div class="vault-meter"><i></i></div><div class="vault-meter-label" aria-live="polite"></div>
  <input class="auth-input" type="password" id="pu-confirm-passphrase" name="confirm-passphrase" placeholder="Confirm passphrase" autocomplete="new-password" aria-label="Confirm passphrase">
  <p class="vault-note">At least ${MIN_LENGTH} characters with a capital, a lower case letter, a number and a symbol. Do not use your name, email or account password.</p>
  ${managerTip}`;

function wireMeter(root) {
  const input = q(root, '[name="new-passphrase"]');
  const update = () => {
    const s = strength(input.value, personal(q(root, '[name="account"]')?.value));
    q(root, '.vault-meter i').dataset.score = s.score;
    q(root, '.vault-meter-label').textContent = s.label;
  };
  input.addEventListener('input', update);
  q(root, '[name="account"]')?.addEventListener('input', update);
}

// Resolves to the accepted passphrase, or null after showing why it was refused.
async function readNewPass(root) {
  const pass = q(root, '[name="new-passphrase"]').value;
  const account = q(root, '[name="account"]')?.value;
  if (usesPassword() && !account) { fail(root, 'Enter your account password.'); return null; }
  const problems = passphraseProblems(pass, personal(account));
  if (problems.length) { fail(root, 'Your passphrase needs: ' + problems.join(', ') + '.'); return null; }
  if (pass !== q(root, '[name="confirm-passphrase"]').value) { fail(root, 'Passphrases do not match.'); return null; }
  fail(root, '');
  if (usesPassword()) {
    // Confirms the account password is the real one, so the comparison means something.
    const user = auth.currentUser;
    try {
      await busy(q(root, '.auth-submit'), 'Checking…', () => reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, account)));
    } catch (err) { fail(root, identityError(err?.code)); return null; }
  }
  // Warns once about a passphrase seen in breaches; a second press accepts it.
  if (pass !== _warnedPwned && await pwnedCount(pass)) {
    _warnedPwned = pass;
    fail(root, 'This passphrase has appeared in known data breaches. Choose another, or press Continue again to use it anyway.');
    return null;
  }
  _warnedPwned = '';
  return pass;
}

function askNewPassphrase(title, sub) {
  return new Promise(resolve => {
    const root = show(title, sub, `<form>${newPassFields()}<button class="auth-submit">Continue</button></form>${signOutLink}`);
    wireMeter(root); wireSignOut(root);
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      if (q(root, '.auth-submit').disabled) return;
      const pass = await readNewPass(root);
      if (pass) resolve(pass);
    });
  });
}

// Shows a recovery key once and resolves after the user proves they saved it.
function showRecoveryKey(text, { cancellable = false } = {}) {
  return new Promise(resolve => {
    const root = show('Save your recovery key', 'This is shown once. It is the only other way to open your data.', `
      <div class="vault-key">${text.split('-').map(g => `<span>${g}</span>`).join('')}</div>
      <div class="vault-row">
        <button type="button" class="vault-btn" data-act="copy"><i class="ti ti-copy"></i> Copy</button>
        <button type="button" class="vault-btn" data-act="download"><i class="ti ti-download"></i> Download (.txt)</button>
      </div>
      <form>
        <label class="auth-remember"><input type="checkbox" name="saved"> I have saved my recovery key</label>
        <input class="auth-input" name="first" maxlength="4" autocapitalize="characters" placeholder="Type the first 4 characters" aria-label="First 4 characters of the recovery key">
        <button class="auth-submit">Continue</button>
      </form>
      ${cancellable ? '<button type="button" class="vault-link" data-act="cancel">Cancel and keep the old key</button>' : signOutLink}`);
    wireSignOut(root);
    q(root, '[data-act="copy"]').addEventListener('click', async e => {
      const btn = e.currentTarget;
      try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; }
      catch (err) { fail(root, 'Copy failed. Select the key and copy it manually.'); }
    });
    q(root, '[data-act="download"]').addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([`PayUnite recovery key\n\n${text}\n\nKeep this somewhere safe. Anyone with it and your account can read your data.\n`], { type: 'text/plain' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'payunite-recovery-key.txt';
      a.click();
      URL.revokeObjectURL(url);
    });
    q(root, '[data-act="cancel"]')?.addEventListener('click', () => resolve(false));
    q(root, 'form').addEventListener('submit', e => {
      e.preventDefault();
      if (!q(root, '[name="saved"]').checked) return fail(root, 'Tick the box once you have saved the key.');
      if (q(root, '[name="first"]').value.trim().toUpperCase() !== text.slice(0, 4)) return fail(root, 'Those characters do not match your key.');
      resolve(true);
    });
  });
}

// ── Errors ───────────────────────────────────────────────────────────────────
function showRetry(message) {
  return new Promise(resolve => {
    const root = show('Couldn\'t open your data', message, `<button type="button" class="auth-submit" data-act="retry">Try again</button>${signOutLink}`);
    wireSignOut(root);
    q(root, '[data-act="retry"]').addEventListener('click', () => resolve());
  });
}

function describe(e) {
  if (e?.code === 'permission-denied') return 'The server refused access. Sign out and back in, or contact help@payunite.co.uk if this continues.';
  if (e?.name === 'OperationError') return 'Some of your data could not be decrypted. Nothing has been changed.';
  return 'Check your internet connection and try again. Nothing has been changed.';
}

async function retrying(work) {
  for (;;) {
    try { return await work(); }
    catch (e) { await showRetry(describe(e)); }
  }
}

// ── Remember on this device ──────────────────────────────────────────────────
function idb(mode, work) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pu-vault', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode);
      const req = work(tx.objectStore('keys'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}

const rememberKey = () => idb('readwrite', s => s.put({ key: C.getDataKey(), createdAt: _keys.createdAt }, _uid)).catch(() => {});
const forgetKey = uid => idb('readwrite', s => s.delete(uid)).catch(() => {});

async function loadRemembered() {
  // Auto-lock overrides "remember": on tab close never keeps a key, and a long
  // idle gap since the app was last used forgets it.
  const idle = lockDelay(autoLock());
  if (autoLock() === 'close' || (idle && lastActive() && Date.now() - lastActive() > idle)) await forgetKey(_uid);
  const saved = await idb('readonly', s => s.get(_uid)).catch(() => null);
  if (!saved) return false;
  if (saved.createdAt !== _keys.createdAt) { await forgetKey(_uid); return false; }
  C.setDataKey(saved.key);
  return true;
}

// ── Verified email ───────────────────────────────────────────────────────────
// Only email-and-password accounts need it; Google and Microsoft have already
// proved the address.
function needsVerification() {
  const user = auth.currentUser;
  const ids = (user?.providerData || []).map(p => p.providerId);
  return !!user && !user.emailVerified && ids.every(id => id === 'password');
}

// Picks up a click made on the link in another tab or on another device.
async function refreshVerified() {
  await auth.currentUser.reload();
  if (needsVerification()) return false;
  await auth.currentUser.getIdToken(true); // so the server sees it too
  return true;
}

// Resolves 'verified' or 'delete'.
function askVerify() {
  return new Promise(resolve => {
    const user = auth.currentUser;
    const root = show('Check your email', 'Verify your email address to continue.', `
      <p class="vault-note vault-email"></p>
      <button type="button" class="auth-submit" data-act="check">I've verified my email</button>
      <button type="button" class="vault-link" data-act="resend">Send the email again</button>
      <button type="button" class="vault-link" data-act="delete">Wrong address? Delete this account</button>
      ${signOutLink}`);
    wireSignOut(root);
    q(root, '.vault-email').textContent = `We sent a link to ${user.email}. Check your junk folder too.`;

    const finish = result => { document.removeEventListener('visibilitychange', onReturn); resolve(result); };
    const onReturn = async () => {
      if (document.visibilityState !== 'visible' || !q(root, '[data-act="check"]')) return;
      try { if (await refreshVerified()) finish('verified'); } catch (e) {}
    };
    document.addEventListener('visibilitychange', onReturn);

    const send = async () => {
      try {
        await sendEmailVerification(user);
        sessionStorage.setItem('pu_verify_sent', user.uid);
        fail(root, '');
        return true;
      } catch (err) {
        fail(root, err?.code === 'auth/too-many-requests'
          ? 'Too many emails requested. Wait a few minutes and try again.'
          : 'Could not send the email. Check your connection and try again.');
        return false;
      }
    };
    // Once per session, so reloading the page does not send another.
    if (sessionStorage.getItem('pu_verify_sent') !== user.uid) send();

    q(root, '[data-act="resend"]').addEventListener('click', async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      if (await send()) btn.textContent = 'Email sent';
      setTimeout(() => { btn.disabled = false; btn.textContent = 'Send the email again'; }, 30000);
    });
    q(root, '[data-act="check"]').addEventListener('click', async e => {
      fail(root, '');
      await busy(e.currentTarget, 'Checking…', async () => {
        try {
          if (await refreshVerified()) finish('verified');
          else fail(root, 'Not verified yet. Click the link in the email, then try again.');
        } catch (err) { fail(root, 'Could not check. Check your connection and try again.'); }
      });
    });
    q(root, '[data-act="delete"]').addEventListener('click', () => finish('delete'));
  });
}

async function requireVerifiedEmail() {
  if (!needsVerification()) return;
  // The stored sign-in may be older than the click on the link.
  try { if (await refreshVerified()) return; } catch (e) {}
  while (await askVerify() === 'delete') {
    await deleteAccountFlow();
    if (!auth.currentUser) await new Promise(() => {}); // the page is reloading
  }
}

// ── About you ────────────────────────────────────────────────────────────────
function profileProblem(first, last, username) {
  if (!first || !last) return 'Enter your first and second name.';
  if (first.length > 40 || last.length > 40) return 'Names can be up to 40 characters.';
  if (username && !/^[A-Za-z0-9_.-]{3,20}$/.test(username)) return 'A username is 3 to 20 letters, numbers, dots, dashes or underscores.';
  return '';
}

/** @returns {{first: string, last: string, username: string}} What Settings shows */
export function readProfile() {
  const [first = '', ...rest] = (auth.currentUser?.displayName || '').split(/\s+/);
  return { first, last: rest.join(' '), username: store.readPrivate('profile')?.username || '' };
}

/**
 * Saves changes made in Settings.
 * @returns {Promise<{error: string}|{name: string}>}
 */
export async function saveProfile({ first, last, username }) {
  const error = profileProblem(first, last, username);
  if (error) return { error };
  try {
    await updateProfile(auth.currentUser, { displayName: `${first} ${last}` });
    await store.writePrivate('profile', { username });
  } catch (e) {
    return { error: 'Could not save. Check your connection and try again.' };
  }
  return { name: username || `${first} ${last}` };
}

// Asked once, before setup. The name goes on the sign-in account; the username
// is encrypted with the rest of the data.
function askProfile() {
  return new Promise(resolve => {
    const root = show('About you', 'Tell us what to call you.', `
      <form>
        <input class="auth-input" name="first" placeholder="First name" maxlength="40" autocomplete="given-name" aria-label="First name">
        <input class="auth-input" name="last" placeholder="Second name" maxlength="40" autocomplete="family-name" aria-label="Second name">
        <input class="auth-input" name="username" placeholder="Username (optional)" maxlength="20" autocomplete="nickname" autocapitalize="none" aria-label="Username, optional">
        <button class="auth-submit">Continue</button>
      </form>${signOutLink}`);
    wireSignOut(root);
    const [first = '', ...rest] = (auth.currentUser?.displayName || '').split(/\s+/);
    q(root, '[name="first"]').value = first;
    q(root, '[name="last"]').value = rest.join(' ');
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      const [given, family, username] = ['first', 'last', 'username'].map(n => q(root, `[name="${n}"]`).value.trim());
      const problem = profileProblem(given, family, username);
      if (problem) return fail(root, problem);
      fail(root, '');
      try {
        await busy(q(root, '.auth-submit'), 'Saving…', () => updateProfile(auth.currentUser, { displayName: `${given} ${family}` }));
      } catch (err) { return fail(root, 'Could not save. Check your connection and try again.'); }
      _username = username;
      resolve();
    });
  });
}

/**
 * Stores the username chosen at sign-up, once data can be encrypted.
 * @returns {string} The name to show for this user
 */
export function finishProfile() {
  if (_username) store.writePrivate('profile', { username: _username }).catch(() => {});
  return store.readPrivate('profile')?.username || auth.currentUser?.displayName || auth.currentUser?.email || 'User';
}

// ── Setup ────────────────────────────────────────────────────────────────────
async function setup() {
  const pass = await askNewPassphrase('Secure your data',
    'Your data is encrypted on your device. Nobody else can read it, including the developer. If you lose both your passphrase and recovery key, your data cannot be recovered. <a href="/privacy-policy" target="_blank" rel="noopener">How your data is protected</a>');
  const recovery = await C.generateRecoveryKey();
  await showRecoveryKey(recovery.text);
  show('Secure your data', 'Setting up encryption…', '');

  const salt = C.randomBytes(16);
  const kek = await C.deriveKek(pass, salt);
  const dek = await C.generateDek();
  const keys = {
    schemaVersion: store.SCHEMA_VERSION, kdf: C.KDF_NAME, iterations: C.KDF_ITERATIONS,
    salt: C.toBase64(salt),
    wrappedPassphrase: await C.wrapDek(dek, kek, aadPass()),
    wrappedRecovery: await C.wrapDek(dek, recovery.kek, aadRec()),
    createdAt: new Date().toISOString(),
  };
  await retrying(async () => {
    try { await store.createKeys(keys); }
    catch (e) { if (e.message === 'keys-exist') { location.reload(); await new Promise(() => {}); } throw e; }
  });
  _keys = keys;
  C.setDataKey(await C.unwrapDek(keys.wrappedPassphrase, kek, aadPass()));
  noteVerified();
}

// ── Unlock ───────────────────────────────────────────────────────────────────
async function unwrapWithPassphrase(pass, extractable = false) {
  const kek = await C.deriveKek(pass, C.fromBase64(_keys.salt), _keys.iterations);
  return C.unwrapDek(_keys.wrappedPassphrase, kek, aadPass(), extractable);
}

const failures = () => Number(sessionStorage.getItem('pu_unlock_failures')) || 0;
const delayFor = n => n < 3 ? 0 : Math.min(60, 2 ** (n - 2));

// Resolves 'unlocked', 'recover' or 'lost'.
function askUnlock(records = []) {
  return new Promise(resolve => {
    const passkey = records.length && passkeys.supported();
    const root = show('Unlock your data', passkey ? 'Use your passkey or your passphrase.' : 'Enter your encryption passphrase.', `
      ${passkey ? '<button type="button" class="auth-submit" data-act="passkey"><i class="ti ti-fingerprint"></i> Unlock with passkey</button><button type="button" class="vault-link" data-act="use-pass">Use passphrase instead</button>' : ''}
      <form${passkey ? ' hidden' : ''}>
        ${userField()}
        <input class="auth-input" type="password" id="pu-passphrase" name="passphrase" placeholder="Passphrase" autocomplete="current-password" aria-label="Passphrase">
        ${autoLock() === 'close' ? '' : '<label class="auth-remember"><input type="checkbox" name="remember"> Remember on this device</label>'}
        <button class="auth-submit">Unlock</button>
      </form>
      <button type="button" class="vault-link" data-act="recover">Forgot passphrase? Use recovery key</button>
      <button type="button" class="vault-link" data-act="lost">I've lost both</button>
      ${signOutLink}`);
    wireSignOut(root);
    q(root, '[data-act="recover"]').addEventListener('click', () => resolve('recover'));
    q(root, '[data-act="lost"]').addEventListener('click', () => resolve('lost'));
    q(root, '[data-act="use-pass"]')?.addEventListener('click', e => {
      q(root, 'form').hidden = false;
      e.currentTarget.remove();
      q(root, '#pu-passphrase').focus();
    });
    const passkeyButton = q(root, '[data-act="passkey"]');
    const usePasskey = async () => {
      fail(root, '');
      try {
        C.setDataKey(await passkeys.unlockWith(records, _uid));
        noteVerified();
        resolve('unlocked');
      } catch (err) { fail(root, passkeys.explain(err)); }
    };
    passkeyButton?.addEventListener('click', usePasskey);
    // Only when the user has asked for it in Security settings.
    if (passkeyButton && localStorage.getItem('pu_passkey_auto') === '1') usePasskey();

    const btn = q(root, 'form .auth-submit');
    const cooldown = () => {
      let left = delayFor(failures());
      if (!left) return;
      btn.disabled = true;
      const tick = () => {
        if (!btn.isConnected) return;
        if (!left) { btn.disabled = false; btn.textContent = 'Unlock'; return; }
        btn.textContent = `Wait ${left--}s`;
        setTimeout(tick, 1000);
      };
      tick();
    };
    cooldown();

    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      const input = q(root, '[name="passphrase"]');
      if (btn.disabled || !input.value) return;
      fail(root, '');
      let key = null;
      await busy(btn, 'Unlocking…', async () => {
        try { key = await unwrapWithPassphrase(input.value); } catch (err) {}
      });
      if (!key) {
        sessionStorage.setItem('pu_unlock_failures', failures() + 1);
        input.value = '';
        fail(root, 'That passphrase is not correct.');
        cooldown();
        return;
      }
      sessionStorage.removeItem('pu_unlock_failures');
      C.setDataKey(key);
      noteVerified();
      if (q(root, '[name="remember"]')?.checked) await rememberKey();
      resolve('unlocked');
    });
  });
}

// Recovery key → new passphrase → new recovery key. Returns false if cancelled.
async function recover() {
  const dek = await new Promise(resolve => {
    const root = show('Use your recovery key', 'Type or paste the key you saved. Dashes and capitals do not matter.', `
      <form>
        <input class="auth-input" id="pu-recovery-key" name="recovery-key" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-…" aria-label="Recovery key">
        <button class="auth-submit">Continue</button>
      </form>
      <button type="button" class="vault-link" data-act="back">Back</button>`);
    q(root, '[data-act="back"]').addEventListener('click', () => resolve(null));
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      try {
        const kek = await C.importRecoveryKey(q(root, '[name="recovery-key"]').value);
        resolve(await C.unwrapDek(_keys.wrappedRecovery, kek, aadRec(), true));
      } catch (err) { fail(root, 'That recovery key is not correct.'); }
    });
  });
  if (!dek) return false;

  const pass = await askNewPassphrase('Set a new passphrase', 'Your recovery key worked. Choose a new passphrase to continue.');
  const recovery = await C.generateRecoveryKey();
  await showRecoveryKey(recovery.text);
  show('Set a new passphrase', 'Saving…', '');
  const salt = C.randomBytes(16);
  const kek = await C.deriveKek(pass, salt);
  const keys = {
    ..._keys, iterations: C.KDF_ITERATIONS, salt: C.toBase64(salt),
    wrappedPassphrase: await C.wrapDek(dek, kek, aadPass()),
    wrappedRecovery: await C.wrapDek(dek, recovery.kek, aadRec()),
  };
  await retrying(() => store.saveKeys(keys));
  _keys = keys;
  C.setDataKey(await C.unwrapDek(keys.wrappedPassphrase, kek, aadPass()));
  sessionStorage.removeItem('pu_unlock_failures');
  noteVerified();
  return true;
}

// Deleting is irreversible, so being signed in is not enough: the user proves
// again that the account is theirs, the same way they signed in.
function identityCheck() {
  const user = auth.currentUser;
  const ids = (user?.providerData || []).map(p => p.providerId);
  if (ids.includes('password')) {
    return {
      field: '<input class="auth-input" type="password" id="pu-account-password" name="password" placeholder="Your account password" autocomplete="current-password" aria-label="Account password">',
      run: root => reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, q(root, '[name="password"]').value)),
    };
  }
  const google = ids.includes('google.com');
  return {
    field: '',
    label: `Confirm with ${google ? 'Google' : 'Microsoft'} and delete`,
    // Called straight from the click so the browser allows the popup.
    run: () => reauthenticateWithPopup(user, google ? googleProvider : microsoftProvider),
  };
}

function identityError(code) {
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/missing-password') return 'That account password is not correct.';
  if (code === 'auth/user-mismatch') return 'That is a different account. Choose the one you are signed in with.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'Sign-in was cancelled, so nothing was erased.';
  if (code === 'auth/popup-blocked') return 'Allow pop-ups for this site, then try again.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a few minutes and try again.';
  return 'Could not confirm your identity. Check your connection and try again.';
}

// Type DELETE and sign in again, then run the irreversible work.
// Resolves false if the user goes back.
function confirmDestructive({ title, sub, action, work, exportFirst }) {
  return new Promise(resolve => {
    const check = identityCheck();
    const root = show(title, sub, `
      ${exportFirst ? '<button type="button" class="vault-btn" data-act="export"><i class="ti ti-download"></i> Download my data first</button>' : ''}
      <form>
        ${check.field}
        <input class="auth-input" name="word" placeholder="Type DELETE to confirm" aria-label="Type DELETE to confirm">
        <button class="auth-submit vault-danger">${check.label || action}</button>
      </form>
      <button type="button" class="vault-link" data-act="back">Back</button>`);
    q(root, '[data-act="back"]').addEventListener('click', () => resolve(false));
    q(root, '[data-act="export"]')?.addEventListener('click', async e => {
      try { await busy(e.currentTarget, 'Preparing…', exportFirst); }
      catch (err) { fail(root, 'Could not create the download. Check your connection and try again.'); }
    });
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      if (q(root, '[name="word"]').value !== 'DELETE') return fail(root, 'Type DELETE in capitals to confirm.');
      fail(root, '');
      const btn = q(root, '.auth-submit');
      const confirmed = check.run(root);
      try { await busy(btn, 'Checking…', () => confirmed); }
      catch (err) { return fail(root, identityError(err?.code)); }
      try {
        await busy(btn, 'Deleting…', () => work((done, total) => { btn.textContent = `Deleting ${done} of ${total}…`; }));
        resolve(true);
      } catch (err) {
        console.error('delete failed:', err?.code);
        fail(root, 'Could not finish. Check your connection and try again.');
      }
    });
  });
}

// Returns true once everything encrypted has been erased.
const lostBoth = () => confirmDestructive({
  title: 'Erase and start again',
  sub: 'Without your passphrase or recovery key your data cannot be recovered by anyone. You can permanently erase it and start fresh.',
  action: 'Erase all my data',
  work: async () => { await store.eraseData(); await forgetKey(_uid); },
});

/** Deletes all of the user's data, then the account itself. */
export async function deleteAccountFlow() {
  const user = auth.currentUser;
  if (!user) return;
  // Someone whose email is unverified may have no keys yet.
  const hasData = !!_keys;
  if (hasData && !await requireRecentAuth()) return;
  const done = await confirmDestructive({
    title: 'Delete your account',
    sub: 'This permanently deletes your account and all its data. It cannot be undone.',
    action: 'Delete my account',
    exportFirst: hasData ? () => import('./security-ui.js').then(m => m.writeExport()) : null,
    work: async onProgress => {
      await store.eraseData({ everything: true, onProgress });
      await forgetKey(user.uid);
      sessionStorage.setItem('pu_deleted', '1');
      await deleteUser(user);
      localStorage.clear();
    },
  });
  if (!done) close();
}

/** The final confirmation shown after an account has been deleted. */
export function showDeleted() {
  const root = show('Account deleted', 'Your account and all its data have been permanently deleted.', '<button type="button" class="auth-submit" data-act="ok">OK</button>');
  q(root, '[data-act="ok"]').addEventListener('click', close);
}

// ── Re-verification and Security settings ────────────────────────────────────
/**
 * Asks for the passphrase or a passkey unless one was checked in the last five
 * minutes.
 * @returns {Promise<boolean>} False if the user cancels
 */
export async function requireRecentAuth() {
  if (!needsReverify(_verifiedAt, Date.now())) return true;
  const records = passkeys.supported() ? await store.listPasskeys() : [];
  const ok = await new Promise(resolve => {
    const root = show('Confirm it\'s you', 'Enter your passphrase to continue.', `
      ${records.length ? '<button type="button" class="vault-btn" data-act="passkey"><i class="ti ti-fingerprint"></i> Use passkey</button>' : ''}
      <form>
        ${userField()}
        <input class="auth-input" type="password" id="pu-passphrase" name="passphrase" placeholder="Passphrase" autocomplete="current-password" aria-label="Passphrase">
        <button class="auth-submit">Confirm</button>
      </form>
      <button type="button" class="vault-link" data-act="cancel">Cancel</button>`);
    q(root, '[data-act="cancel"]').addEventListener('click', () => resolve(false));
    q(root, '[data-act="passkey"]')?.addEventListener('click', async () => {
      try { await passkeys.unlockWith(records, _uid); resolve(true); }
      catch (err) { fail(root, passkeys.explain(err)); }
    });
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      await busy(q(root, '.auth-submit'), 'Checking…', async () => {
        try { await unwrapWithPassphrase(q(root, '[name="passphrase"]').value); resolve(true); }
        catch (err) { fail(root, 'That passphrase is not correct.'); }
      });
    });
  });
  if (ok) noteVerified();
  close();
  return ok;
}

/**
 * Registers a passkey. Wrapping needs an extractable copy of the data key, so
 * this always asks for the passphrase.
 * @returns {Promise<boolean>} True when a passkey was added
 */
export async function addPasskey(label) {
  const res = await askCurrent('Unlock with a passkey', 'Enter your passphrase, then follow your device\'s passkey prompt.', false);
  if (!res) { close(); return false; }
  noteVerified();
  return new Promise(resolve => {
    const root = show('Unlock with a passkey', 'Your device will ask for Face ID, Touch ID or your screen lock, possibly twice.', `
      <button type="button" class="auth-submit" data-act="create">Create passkey</button>
      <button type="button" class="vault-link" data-act="cancel">Cancel</button>`);
    q(root, '[data-act="cancel"]').addEventListener('click', () => { close(); resolve(false); });
    // Started from a tap, which iPhone requires before showing the prompt.
    q(root, '[data-act="create"]').addEventListener('click', async e => {
      fail(root, '');
      try {
        await busy(e.currentTarget, 'Waiting for your device…', () => passkeys.register({ uid: _uid, email: auth.currentUser.email || 'PayUnite', dek: res.dek, label }));
        close();
        resolve(true);
      } catch (err) { fail(root, passkeys.explain(err)); }
    });
  });
}

/** Checks a recovery key without changing it, and records that it worked. */
export function testRecovery() {
  return new Promise(resolve => {
    const root = show('Test your recovery key', 'This only checks the key. Nothing about your data changes.', `
      <form>
        <input class="auth-input" id="pu-recovery-key" name="recovery-key" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-…" aria-label="Recovery key">
        <button class="auth-submit">Test key</button>
      </form>
      <button type="button" class="vault-link" data-act="cancel">Close</button>`);
    q(root, '[data-act="cancel"]').addEventListener('click', () => { close(); resolve(false); });
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      if (!await testRecoveryKey(C, q(root, '[name="recovery-key"]').value, _keys.wrappedRecovery, aadRec())) return fail(root, 'That recovery key is not correct.');
      try {
        const keys = { ..._keys, lastRecoveryKeyTestAt: new Date().toISOString() };
        await store.saveKeys(keys);
        _keys = keys;
      } catch (err) { return fail(root, 'The key works, but the test date could not be saved.'); }
      close();
      const m = await import('./utils.js'); m.toast('Your recovery key works');
      resolve(true);
    });
  });
}

/** Dates from security/keys, for reminders. Contains no key material. */
export const keyDates = () => ({ createdAt: _keys?.createdAt, lastRecoveryKeyTestAt: _keys?.lastRecoveryKeyTestAt });

/**
 * Blocks until the signed-in user's data key is in memory.
 * @param {string} uid
 */
export async function unlock(uid) {
  _uid = uid;
  _username = '';
  C.lock();
  store.open(uid);
  await requireVerifiedEmail();
  for (;;) {
    _keys = await retrying(() => store.getKeys());
    if (!_keys) { await askProfile(); await setup(); break; }
    if (await loadRemembered()) break;
    const choice = await askUnlock(await store.listPasskeys());
    if (choice === 'unlocked') break;
    if (choice === 'recover' && await recover()) break;
    if (choice === 'lost') await lostBoth();
  }
  close();
}

// ── Load and migrate ─────────────────────────────────────────────────────────
function askMigrate(data) {
  return new Promise(resolve => {
    const root = show('Encrypt your existing data', 'Download a backup first. Your saved data will then be replaced with encrypted copies.', `
      <button type="button" class="vault-btn" data-act="export"><i class="ti ti-file-spreadsheet"></i> Download Excel backup</button>
      <form>
        <label class="auth-remember"><input type="checkbox" name="ok"> I have downloaded my backup</label>
        <button class="auth-submit">Encrypt my data</button>
      </form>
      <div class="vault-meter vault-progress" style="display:none"><i style="width:0"></i></div>
      <div class="vault-meter-label"></div>
      ${signOutLink}`);
    wireSignOut(root);
    let exported = false;
    q(root, '[data-act="export"]').addEventListener('click', async e => {
      try {
        const m = await import('./tracker.js');
        await m.exportAllExcel(data, store.readLegacyLocal());
        exported = true; fail(root, '');
      } catch (err) { fail(root, 'Could not create the backup. Check your connection and try again.'); }
    });
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      if (!exported) return fail(root, 'Download the backup first.');
      if (!q(root, '[name="ok"]').checked) return fail(root, 'Confirm that you have the backup.');
      fail(root, '');
      const bar = q(root, '.vault-progress'), label = q(root, '.vault-meter-label');
      bar.style.display = 'block';
      try {
        await busy(q(root, '.auth-submit'), 'Encrypting…', () => store.migrate(data, (done, total) => {
          q(bar, 'i').style.width = `${Math.round(done / total * 100)}%`;
          label.textContent = `${Math.round(done / total * 100)}%`;
        }, { firstRun: true }));
        resolve();
      } catch (err) {
        fail(root, err.message === 'verify-failed'
          ? 'A verification check failed, so nothing was changed. Please contact help@payunite.co.uk.'
          : 'Encryption was interrupted. Your data is safe. Try again to carry on.');
      }
    });
  });
}

/**
 * Loads decrypted data, migrating anything still stored in plaintext.
 * @returns {Promise<object>} Result of secure-store loadAll()
 */
export async function loadData() {
  return retrying(async () => {
    let data = await store.loadAll();
    const local = store.hasLegacyLocal();
    if (!_keys.migratedAt) {
      if (data.offline) throw new Error('offline');
      if (data.legacy || local) {
        await askMigrate(data);
        data = await store.loadAll();
      }
      _keys = { ..._keys, migratedAt: new Date().toISOString() };
      await store.saveKeys(_keys);
      store.clearLegacyLocal();
      close();
    } else if (!data.offline && (data.legacy || local)) {
      await store.migrate(data);
      store.clearLegacyLocal();
      data = await store.loadAll();
    }
    close();
    return data;
  });
}

// ── Locking ──────────────────────────────────────────────────────────────────
/**
 * Drops the key and every cached copy of this user's data (sign-out).
 * @param {string} uid
 */
export async function wipe(uid) {
  await store.flush();
  C.lock();
  await forgetKey(uid);
  store.clearCache(uid);
  localStorage.removeItem(`pu_session_${uid}`);
}

/**
 * Locks immediately. Reloading clears decrypted data from memory and the page.
 */
export async function lockNow() {
  await store.flush();
  C.lock();
  await forgetKey(_uid);
  location.reload();
}

// ── Settings actions ─────────────────────────────────────────────────────────
function askCurrent(title, sub, withNew) {
  return new Promise(resolve => {
    const root = show(title, sub, `
      <form>
        ${withNew ? '' : userField()}
        <input class="auth-input" type="password" id="pu-current-passphrase" name="current" placeholder="Current passphrase" autocomplete="current-password" aria-label="Current passphrase">
        ${withNew ? newPassFields() : ''}
        <button class="auth-submit">Continue</button>
      </form>
      <button type="button" class="vault-link" data-act="cancel">Cancel</button>`);
    if (withNew) wireMeter(root);
    q(root, '[data-act="cancel"]').addEventListener('click', () => resolve(null));
    q(root, 'form').addEventListener('submit', async e => {
      e.preventDefault();
      const pass = withNew ? await readNewPass(root) : null;
      if (withNew && !pass) return;
      const current = q(root, '[name="current"]').value;
      await busy(q(root, '.auth-submit'), 'Checking…', async () => {
        try { resolve({ dek: await unwrapWithPassphrase(current, true), pass }); }
        catch (err) { fail(root, 'Your current passphrase is not correct.'); }
      });
    });
  });
}

async function saveFromSettings(keys, done) {
  try {
    await store.saveKeys(keys);
    _keys = keys;
    const m = await import('./utils.js'); m.toast(done);
  } catch (e) {
    const m = await import('./utils.js'); m.toast('Could not save. Check your connection and try again.');
  }
  close();
}

/** Re-wraps the data key under a new passphrase. Data is not re-encrypted. */
export async function changePassphrase() {
  const res = await askCurrent('Change passphrase', 'Your data stays as it is; only the key is re-locked.', true);
  if (!res) return close();
  const salt = C.randomBytes(16);
  const kek = await C.deriveKek(res.pass, salt);
  await saveFromSettings({
    ..._keys, iterations: C.KDF_ITERATIONS, salt: C.toBase64(salt),
    wrappedPassphrase: await C.wrapDek(res.dek, kek, aadPass()),
  }, 'Passphrase changed');
}

/** Issues a new recovery key and invalidates the old one. */
export async function newRecoveryKey() {
  const res = await askCurrent('New recovery key', 'Confirm your passphrase. Your old recovery key will stop working.', false);
  if (!res) return close();
  const recovery = await C.generateRecoveryKey();
  if (!await showRecoveryKey(recovery.text, { cancellable: true })) return close();
  await saveFromSettings({ ..._keys, wrappedRecovery: await C.wrapDek(res.dek, recovery.kek, aadRec()) }, 'New recovery key saved');
}
