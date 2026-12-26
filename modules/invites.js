/**
 * modules/invites.js
 * Invite codes for the private beta. Pure functions, no imports.
 * The codes are enforced by firestore.rules; the screens only explain.
 */

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I to misread

/** @returns {string} A random code such as PAY-7KQ2-XM4D */
export function randomCode() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  const s = Array.from(bytes, b => LETTERS[b % LETTERS.length]).join('');
  return `PAY-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** @returns {string} The code as stored: upper case, without spaces */
export const normalise = code => String(code || '').toUpperCase().replace(/\s+/g, '');

/** @returns {string} Why a chosen code can't be used, or '' */
export function codeProblem(code) {
  if (!/^[A-Z0-9-]{8,32}$/.test(code)) return 'Use 8 to 32 letters, numbers or dashes.';
  if (/^(.)\1+$/.test(code.replace(/-/g, ''))) return 'That code is too easy to guess.';
  return '';
}

/**
 * Who may use the app. A membership record wins; otherwise people who set up
 * before the beta, and the administrator, are let in.
 * @returns {'in'|'off'|'code'}
 */
export function decideAccess({ member, hasData, admin }) {
  if (member) return member.active === false ? 'off' : 'in';
  return hasData || admin ? 'in' : 'code';
}
