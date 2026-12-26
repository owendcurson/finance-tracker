/**
 * modules/security.js
 * Pure logic for the security features. No imports, no storage, no logging.
 */

export const AUTOLOCK = [['1', '1 minute'], ['5', '5 minutes'], ['15', '15 minutes'], ['60', '1 hour'], ['close', 'When I close the tab']];
export const REVERIFY_MS = 5 * 60 * 1000;
export const YEAR_MS = 365 * 86400000;

/** @returns {number} Idle time before locking, or 0 for no idle lock */
export const lockDelay = choice => (/^\d+$/.test(choice) ? Number(choice) * 60000 : 0);

/** @returns {boolean} True when the passphrase or passkey must be checked again */
export const needsReverify = (lastVerified, now) => !lastVerified || now - lastVerified > REVERIFY_MS;

/**
 * Looks a passphrase up in Have I Been Pwned without sending it: only the first
 * five characters of its SHA-1 hash leave the device.
 * @param {string} passphrase
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<number>} Times seen in breaches; 0 when unknown or offline
 */
export async function pwnedCount(passphrase, fetchImpl = globalThis.fetch) {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-1', new TextEncoder().encode(passphrase));
    const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${hex.slice(0, 5)}`, { headers: { 'Add-Padding': 'true' } });
    if (!res.ok) return 0;
    const line = (await res.text()).split('\n').find(l => l.startsWith(hex.slice(5) + ':'));
    return line ? Number(line.split(':')[1]) || 0 : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Checks that a recovery key still opens the data key. Writes nothing.
 * @param {object} crypto - The crypto.js module
 * @returns {Promise<boolean>}
 */
export async function testRecoveryKey(crypto, text, wrapped, aad) {
  try {
    await crypto.unwrapDek(wrapped, await crypto.importRecoveryKey(text), aad);
    return true;
  } catch (e) {
    return false;
  }
}

/** @returns {boolean} True a year after the key was made or last tested */
export function recoveryCheckDue(keys, now) {
  const last = Date.parse(keys?.lastRecoveryKeyTestAt || keys?.createdAt || '');
  return Number.isFinite(last) && now - last > YEAR_MS;
}

/** @returns {string} A short browser and system label, for example "Safari on iPhone" */
export function deviceLabel(ua) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) || /AppleWebKit/.test(ua) ? 'Safari' : 'Browser';
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'unknown device';
  return `${browser} on ${system}`;
}

/** Enforced by the app, not by Firebase: a session that started earlier signs itself out. */
export const sessionRevoked = (signOutBefore, startedAt) => Number(signOutBefore) > 0 && Number(startedAt) < Number(signOutBefore);

/**
 * Shapes a user's decrypted data for download. Keys and key material are never
 * part of it.
 * @param {object} data - Result of secure-store loadAll()
 */
export function exportBundle(data, exportedAt) {
  const settings = { ...data.settings };
  delete settings.payslipLayouts; // holds a salt
  const goals = Object.values(data.goals || {});
  return {
    exportedAt,
    months: data.months,
    settings,
    savingsGoals: goals,
    transactions: goals.flatMap(g => (g.transactions || []).map(t => ({ goal: g.goalName || g.potName, ...t }))),
    payslips: data.months.flatMap(m => (m.payslips || []).map(p => ({ month: m.label, ...p }))),
    notifications: data.inbox,
  };
}
