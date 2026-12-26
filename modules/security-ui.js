/**
 * modules/security-ui.js
 * The Security screen, privacy mode, auto-lock, signed-in devices, data export
 * and the recovery key reminder.
 */

import { state } from './state.js';
import { $, esc, toast, ds } from './utils.js';
import * as store from './secure-store.js';
import * as vault from './vault.js';
import * as passkeys from './passkeys.js';
import * as S from './security.js';
import { randomBytes, toBase64 } from './crypto.js';

const read = k => localStorage.getItem(k);
const write = (k, v) => localStorage.setItem(k, v);
const autoLock = () => read('pu_autolock') || '60';
const when = t => t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'never';

// ── Privacy mode ─────────────────────────────────────────────────────────────
// Every element showing a pound amount is tagged, and one class on <html> blurs
// them all, including anything drawn later.
let observer = null;

function tag(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.nodeValue.includes('£')) node.parentElement?.classList.add('pu-money');
    return;
  }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) tag(t);
}

/** Applies the saved privacy choices. Safe to call before sign-in. */
export function applyPrivacy() {
  const on = read('pu_privacy') === '1';
  document.documentElement.classList.toggle('privacy-on', on);
  $('privacy-btn')?.setAttribute('aria-pressed', on);
  const icon = $('privacy-btn')?.querySelector('i');
  if (icon) icon.className = 'ti ' + (on ? 'ti-eye-off' : 'ti-eye');
  const watch = on || read('pu_privacy_background') === '1';
  if (watch && !observer) {
    tag(document.body);
    observer = new MutationObserver(changes => changes.forEach(c => (c.type === 'characterData' ? tag(c.target) : c.addedNodes.forEach(tag))));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  } else if (!watch && observer) {
    observer.disconnect();
    observer = null;
  }
}

export function togglePrivacy() {
  write('pu_privacy', read('pu_privacy') === '1' ? '0' : '1');
  applyPrivacy();
}

export function initPrivacy() {
  applyPrivacy();
  // Hides amounts from the phone's app switcher preview.
  document.addEventListener('visibilitychange', () => {
    document.documentElement.classList.toggle('privacy-hidden', document.hidden && read('pu_privacy_background') === '1');
  });
}

// ── Auto-lock ────────────────────────────────────────────────────────────────
let lockTimer = null, lastActive = 0, warned = false;

function activity() {
  const now = Date.now();
  // A long gap is checked before it is counted as activity.
  if (S.lockDelay(autoLock()) && now - lastActive >= S.lockDelay(autoLock())) return tick();
  if (now - lastActive > 2000) write('pu_last_active', now);
  lastActive = now;
  warned = false;
}

function tick() {
  const limit = S.lockDelay(autoLock());
  if (!limit || !state.unlocked) return;
  const idle = Date.now() - lastActive;
  if (idle >= limit) { stop(); vault.lockNow(); }
  else if (idle >= limit - 30000 && !warned) { warned = true; toast('Locking in 30 seconds. Tap anywhere to stay.'); }
}

const EVENTS = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
const onVisible = () => { if (!document.hidden) { tick(); heartbeat(); } };

// ── Signed-in devices ────────────────────────────────────────────────────────
let sessionTimer = null, deviceTimer = null;
const sessionKey = uid => `pu_session_${uid}`;

function deviceId() {
  let id = read('pu_device');
  if (!id) { id = 'd_' + toBase64(randomBytes(9)).replace(/[+/=]/g, 'x'); write('pu_device', id); write('pu_first_seen', new Date().toISOString()); }
  return id;
}

/**
 * True if another device has asked this one to sign out. This is enforced by
 * the app itself: Firebase tokens are not revoked, which would need a server.
 * @param {string} uid
 */
export async function sessionIsRevoked(uid) {
  if (!read(sessionKey(uid))) write(sessionKey(uid), Date.now());
  try { return S.sessionRevoked(await store.getSignOutBefore(), read(sessionKey(uid))); }
  catch (e) { return false; }
}

function heartbeat() {
  if (!state.unlocked) return;
  store.saveDevice(deviceId(), { label: S.deviceLabel(navigator.userAgent), firstSeen: read('pu_first_seen'), lastActive: new Date().toISOString() }).catch(() => {});
}

/** Starts the timers once the data is unlocked. */
export function start() {
  stop();
  lastActive = Date.now();
  write('pu_last_active', lastActive);
  warned = false;
  EVENTS.forEach(e => window.addEventListener(e, activity, { passive: true, capture: true }));
  document.addEventListener('visibilitychange', onVisible);
  lockTimer = setInterval(tick, 5000);
  heartbeat();
  deviceTimer = setInterval(heartbeat, 10 * 60000);
  sessionTimer = setInterval(async () => { if (await sessionIsRevoked(state.currentUser.uid)) window._confirmSignOut(); }, 60000);
  applyPrivacy();
  remindRecoveryKey();
}

export function stop() {
  [lockTimer, sessionTimer, deviceTimer].forEach(clearInterval);
  EVENTS.forEach(e => window.removeEventListener(e, activity, { capture: true }));
  document.removeEventListener('visibilitychange', onVisible);
}

// ── Recovery key reminder ────────────────────────────────────────────────────
function remindRecoveryKey() {
  const slot = $('security-banner');
  if (!slot) return;
  slot.innerHTML = '';
  if (!S.recoveryCheckDue(vault.keyDates(), Date.now())) return;
  slot.innerHTML = `<div class="ps-warn sv-banner"><span>It's been a year. Check you still have your recovery key.</span>
    <button type="button" class="btn btn-sm btn-outline">Test it</button></div>`;
  slot.querySelector('button').addEventListener('click', async () => { if (await vault.testRecovery()) slot.innerHTML = ''; });
  const flag = `pu_recovery_reminded_${new Date().getFullYear()}`;
  if (!read(flag)) {
    write(flag, '1');
    import('./inbox.js').then(m => m.addInboxItem('ti-key', 'Check your recovery key', 'Open Settings, then Security, and test your recovery key.'));
  }
}

// ── Download my data ─────────────────────────────────────────────────────────
/** Decrypts everything here and downloads it as JSON and Excel. No keys. */
export async function writeExport() {
  await store.flush();
  const data = await store.loadAll();
  const name = `payunite-data-export-${ds(new Date())}`;
  const bundle = S.exportBundle(data, new Date().toISOString());
  try { bundle.devices = (await store.listDevices()).map(({ id, ...d }) => d); } catch (e) { bundle.devices = []; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name + '.json';
  a.click();
  URL.revokeObjectURL(url);
  const settings = { ...data.settings };
  delete settings.payslipLayouts;
  const { exportAllExcel } = await import('./tracker.js');
  await exportAllExcel({ ...data, settings }, store.readLegacyLocal(), name + '.xlsx');
}

// ── Security screen ──────────────────────────────────────────────────────────
const card = (title, body) => `<div class="card"><h2>${title}</h2>${body}</div>`;
const button = (act, label, cls = 'btn-outline') => `<button type="button" class="btn ${cls} sec-btn" data-act="${act}">${label}</button>`;
const toggle = (id, label, on) => `<label class="sv-choice"><input type="checkbox" id="${id}"${on ? ' checked' : ''}><span>${label}</span></label>`;

export async function showSecurity() {
  const root = $('security-content');
  if (!root) return;
  root.innerHTML = '<h1 class="screen-title">Security</h1><div class="skeleton ps-skel"></div><div class="skeleton ps-skel"></div>';
  const [records, devices] = await Promise.all([store.listPasskeys(), store.listDevices().catch(() => null)]);
  const mine = deviceId();

  const passkeyList = !passkeys.supported()
    ? '<p class="ps-small">This device or browser doesn\'t support passkey unlock.</p>'
    : `<p class="ps-small">Open your data with Face ID, Touch ID or your screen lock. Your passphrase and recovery key always still work.</p>
      <ul class="sv-adj">${records.map(r => `<li data-id="${esc(r.id)}"><span><strong>${esc(r.label)}</strong><br><small>Added ${when(r.createdAt)} · last used ${when(r.lastUsedAt)}</small></span>
        <span class="sv-adj-btns">${button('rename', 'Rename')}${button('remove', 'Remove')}</span></li>`).join('')}</ul>
      ${button('add', 'Unlock with a passkey', 'btn-primary')}
      ${records.length ? toggle('sec-auto', 'Prompt automatically on the unlock screen', read('pu_passkey_auto') === '1') : ''}`;

  const deviceList = devices === null ? '<p class="ps-small">The device list isn\'t available yet.</p>'
    : `<ul class="sv-adj">${devices.sort((a, b) => String(b.lastActive).localeCompare(a.lastActive)).map(d => `<li><span><strong>${esc(d.label)}</strong>${d.id === mine ? ' <span class="ps-badge">This device</span>' : ''}<br><small>Last active ${when(d.lastActive)}</small></span></li>`).join('')}</ul>
      ${button('others', 'Sign out all other devices')}
      <p class="ps-small">The app enforces this: other devices sign out within a minute of being open and online. It doesn't cancel Firebase's own sign-in tokens, which would need a server. No IP addresses are collected.</p>`;

  root.innerHTML = `<h1 class="screen-title">Security</h1>
    ${card('Encryption', `<p class="ps-small"><i class="ti ti-lock" style="color:var(--green)"></i> Encryption: on</p>
      ${button('passphrase', 'Change passphrase')}${button('newkey', 'Generate a new recovery key')}${button('testkey', 'Test my recovery key')}
      <p class="ps-small">Recovery key last tested: ${when(vault.keyDates().lastRecoveryKeyTestAt)}</p>${button('lock', 'Lock now')}`)}
    ${card('Passkeys', passkeyList)}
    ${card('Auto-lock', `<label for="sec-autolock" class="ps-small">Lock after no activity</label>
      <select id="sec-autolock" class="input-field">${S.AUTOLOCK.map(([v, t]) => `<option value="${v}"${v === autoLock() ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <p class="ps-small">Locking also forgets "Remember on this device". You're signed out after an hour of inactivity as before.</p>`)}
    ${card('Privacy', toggle('sec-privacy', 'Blur all money amounts', read('pu_privacy') === '1') + toggle('sec-background', 'Blur when the app is in the background', read('pu_privacy_background') === '1'))}
    ${card('Signed-in devices', deviceList)}
    ${card('Your data', `${button('export', 'Download my data')}<p class="ps-small">Two files, JSON and Excel, decrypted on this device. Keep them somewhere safe: they aren't encrypted.</p>
      ${button('delete', 'Delete my account', 'btn-danger-solid')}
      <p class="ps-small"><a href="/privacy-policy" target="_blank" rel="noopener">How your data is protected</a></p>`)}`;

  $('sec-autolock').addEventListener('change', e => { write('pu_autolock', e.target.value); activity(); toast('Auto-lock updated'); });
  $('sec-privacy').addEventListener('change', e => { write('pu_privacy', e.target.checked ? '1' : '0'); applyPrivacy(); });
  $('sec-background').addEventListener('change', e => { write('pu_privacy_background', e.target.checked ? '1' : '0'); applyPrivacy(); });
  $('sec-auto')?.addEventListener('change', e => write('pu_passkey_auto', e.target.checked ? '1' : '0'));
  root.onclick = e => act(e, records, devices);
}

async function act(e, records, devices) {
  const name = e.target.closest('[data-act]')?.dataset.act;
  if (!name) return;
  const record = records.find(r => r.id === e.target.closest('[data-id]')?.dataset.id);
  try {
    if (name === 'passphrase') await vault.changePassphrase();
    else if (name === 'newkey') await vault.newRecoveryKey();
    else if (name === 'testkey') { await vault.testRecovery(); showSecurity(); }
    else if (name === 'lock') await vault.lockNow();
    else if (name === 'add') {
      if (await vault.addPasskey(S.deviceLabel(navigator.userAgent))) { toast('Passkey added'); showSecurity(); }
    } else if (name === 'rename') {
      const label = (prompt('Name this passkey', record.label) || '').trim().slice(0, 40);
      if (!label) return;
      const { id, ...data } = record;
      await store.savePasskey(id, { ...data, label });
      showSecurity();
    } else if (name === 'remove') {
      if (!await vault.requireRecentAuth()) return;
      if (!confirm(`Remove "${record.label}"? You can still unlock with your passphrase and recovery key.`)) return;
      await store.deletePasskey(record.id);
      showSecurity();
    } else if (name === 'others') {
      if (!confirm('Sign out every other device?')) return;
      const now = Date.now();
      write(sessionKey(state.currentUser.uid), now);
      await store.setSignOutBefore(now);
      await Promise.all((devices || []).filter(d => d.id !== deviceId()).map(d => store.deleteDevice(d.id)));
      toast('Other devices will sign out');
      showSecurity();
    } else if (name === 'export') {
      if (!await vault.requireRecentAuth()) return;
      await writeExport();
      toast('Your data was downloaded');
    } else if (name === 'delete') await vault.deleteAccountFlow();
  } catch (err) {
    toast('That didn\'t work. Check your connection and try again.');
  }
}
