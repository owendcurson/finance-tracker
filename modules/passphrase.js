/**
 * modules/passphrase.js
 * Rules for a new encryption passphrase. Pure functions: nothing is stored,
 * logged or sent anywhere.
 */

export const MIN_LENGTH = 12;

const COMMON = ['password', 'passphrase', 'qwerty', 'asdfgh', 'letmein', 'welcome', 'iloveyou', 'admin', 'payunite', 'abc123', '12345', '54321'];

// Lower case with common character swaps undone, so "P@ssw0rd" reads "password".
const plain = s => String(s).toLowerCase().replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!]/g, 'i')
  .replace(/3/g, 'e').replace(/[5$]/g, 's').replace(/7/g, 't');

// Name and email fragments of three characters or more.
function personalWords({ name = '', email = '' }) {
  const local = String(email).split('@')[0];
  return [local, ...local.split(/[^a-z]+/i), ...String(name).split(/[^a-z]+/i)]
    .map(w => w.toLowerCase()).filter(w => w.length >= 3);
}

/**
 * Lists what is wrong with a proposed passphrase.
 * @param {string} pass
 * @param {{ name?: string, email?: string, accountPassword?: string }} [who]
 * @returns {string[]} Empty when the passphrase is acceptable
 */
export function passphraseProblems(pass, who = {}) {
  const out = [];
  if (pass.length < MIN_LENGTH) out.push(`at least ${MIN_LENGTH} characters`);
  if (!/[a-z]/.test(pass)) out.push('a lower case letter');
  if (!/[A-Z]/.test(pass)) out.push('a capital letter');
  if (!/\d/.test(pass)) out.push('a number');
  if (!/[^A-Za-z0-9\s]/.test(pass)) out.push('a symbol');

  const low = pass.toLowerCase(), read = plain(pass);
  const has = word => low.includes(word) || read.includes(plain(word));
  if (personalWords(who).some(has)) out.push('no part of your name or email');
  if (COMMON.some(w => low.includes(w) || (/^[a-z]+$/.test(w) && read.includes(w)))) out.push('no common words or sequences like "password" or "12345"');
  if (/(.)\1{3}/.test(pass) || (pass && new Set(pass).size < 6)) out.push('fewer repeated characters');

  const account = String(who.accountPassword || '').toLowerCase();
  if (account && (low === account || low.includes(account) || (low.length >= 6 && account.includes(low)))) {
    out.push('to be different from your account password');
  }
  return out;
}
