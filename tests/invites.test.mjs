// Run with: node tests/invites.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
const source = readFileSync(new URL('../modules/invites.js', import.meta.url));
const I = await import('data:text/javascript;base64,' + source.toString('base64'));

test('random codes are unique, readable and valid', () => {
  const codes = new Set(Array.from({ length: 200 }, I.randomCode));
  assert.equal(codes.size, 200);
  for (const c of codes) { assert.match(c, /^PAY-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/); assert.equal(I.codeProblem(c), ''); }
});

test('typed codes are tidied and weak ones refused', () => {
  assert.equal(I.normalise(' pay-ab12 cd34 '), 'PAY-AB12CD34');
  assert.ok(I.codeProblem('SHORT'));
  assert.ok(I.codeProblem('AAAAAAAAAA'));
  assert.ok(I.codeProblem('HAS SPACE1'));
  assert.equal(I.codeProblem('SAM-BETA-2027'), '');
});

test('who gets in', () => {
  assert.equal(I.decideAccess({ member: null, hasData: false, admin: false }), 'code');
  assert.equal(I.decideAccess({ member: null, hasData: true, admin: false }), 'in', 'existing users are not locked out');
  assert.equal(I.decideAccess({ member: null, hasData: false, admin: true }), 'in');
  assert.equal(I.decideAccess({ member: { active: true }, hasData: false, admin: false }), 'in');
  assert.equal(I.decideAccess({ member: { active: false }, hasData: true, admin: false }), 'off', 'turning access off wins');
});
