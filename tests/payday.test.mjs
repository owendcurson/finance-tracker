// Run with: node tests/payday.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const stubs = `const BH = { '2027-01-01': true }, state = { payDay: 23 };
const ds = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const os = () => 'th', fdl = ds, fds = ds, MF = [], MS = [], DN = [];
`;
const source = readFileSync(new URL('../modules/payday.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '');
const P = await import('data:text/javascript;base64,' + Buffer.from(stubs + source).toString('base64'));
const day = (y, m, rule, today) => { const d = P.getPD(y, m, rule, today).payDate; return `${d.getMonth() + 1}/${d.getDate()}`; };

test('a date each month, including days a month does not have', () => {
  assert.equal(day(2027, 1, 23), '2/23');
  assert.equal(day(2027, 1, 30), '2/26', '28 Feb 2027 is a Sunday');
  assert.equal(day(2027, 2, 31), '3/31');
});

test('the last Thursday or Friday of the month', () => {
  assert.equal(day(2027, 0, 'last:4'), '1/28');
  assert.equal(day(2027, 1, 'last:4'), '2/25');
  assert.equal(day(2027, 11, 'last:5'), '12/31');
});

test('fortnightly gives the next pay in the month', () => {
  const rule = 'every:14:2027-01-08';
  const on = d => new Date(2027, 0, d);
  assert.equal(day(2027, 0, rule, on(1)), '1/8');
  assert.equal(day(2027, 0, rule, on(9)), '1/22');
  assert.equal(day(2027, 0, rule, on(22)), '1/22', 'payday itself');
  assert.equal(day(2027, 1, rule, on(22)), '2/5');
  assert.equal(P.everyDays(rule), 14);
  assert.equal(P.everyDays(23), 0);
});

test('every four weeks counts backwards from the known date too', () => {
  assert.equal(day(2026, 11, 'every:28:2027-01-08', new Date(2026, 11, 1)), '12/11');
});

test('bank holidays are worked out for each year', () => {
  assert.deepEqual(Object.keys(P.bankHolidays(2027)).sort(), ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']);
  assert.deepEqual(Object.keys(P.bankHolidays(2026)).sort(), ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28']);
  assert.ok(P.bankHolidays(2022)['2022-12-26'] && P.bankHolidays(2022)['2022-12-27']);
});
