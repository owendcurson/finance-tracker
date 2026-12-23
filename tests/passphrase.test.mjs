// Run with: node tests/passphrase.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../modules/passphrase.js', import.meta.url));
const { passphraseProblems } = await import('data:text/javascript;base64,' + source.toString('base64'));
const who = { name: 'Sam Taylor', email: 'sam.taylor92@example.test', accountPassword: 'Harbour!Lamp77' };
const bad = p => passphraseProblems(p, who).length > 0;

test('a unique mixed passphrase is accepted', () => {
  assert.deepEqual(passphraseProblems('Violet-Kettle-Orbit-38', who), []);
});
test('needs length, capital, lower case, number and symbol', () => {
  for (const p of ['Ab1!ab', 'violet-kettle-38', 'VIOLET-KETTLE-38', 'Violet-Kettle-Orbit', 'VioletKettle38', 'Violet Kettle 38']) assert.ok(bad(p), p);
});
test('rejects name and email, including character swaps', () => {
  for (const p of ['Taylor-Orbit-38!', 'xx-S4m-Kettle-38', 'T@yl0r-Orbit-38']) assert.ok(bad(p), p);
});
test('rejects common words and repeats', () => {
  for (const p of ['P@ssw0rd-Orbit-38', 'Violet-12345-Orbit', 'Vioooolet-Kettle-3', 'PayUnite-Orbit-38']) assert.ok(bad(p), p);
});
test('rejects the account password and variations of it', () => {
  for (const p of ['Harbour!Lamp77', 'harbour!LAMP77', 'Harbour!Lamp77-x']) assert.ok(bad(p), p);
});
