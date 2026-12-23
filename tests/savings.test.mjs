// Run with: node tests/savings.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../modules/savings.js', import.meta.url));
const S = await import('data:text/javascript;base64,' + source.toString('base64'));

const NOW = new Date('2026-12-10T12:00:00').getTime();
const TODAY = '2026-12-15';
const payDate = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}-23`;
const month = (m, pots, extra = {}) => ({ id: new Date(2026, m, 1).getTime(), year: 2026, month: m, label: 'm' + m, payDate: payDate(2026, m), pots, ...extra });
const pots = (holiday, trading) => [{ name: 'Holiday', amount: holiday }, { name: 'Trading 212', amount: trading }];
const history = [month(10, pots(250, 675)), month(9, pots(250, 675))];

let n = 0;
const id = () => 'x' + (++n);
function goals() {
  const make = (slug, potName, saved) => {
    const g = { id: slug, potName, goalName: potName, currentSaved: saved, targetAmount: 3000, startDate: '2026-01-01' };
    S.ensureGoal(g, { now: NOW, key: slug });
    return g;
  };
  return { h: make('h', 'Holiday', 500), t: make('t', 'Trading 212', 1925) };
}
function apply(all, input, now = NOW + 1000) {
  S.buildMovement(input, { now, id }).forEach(({ goalId, tx }) => all[goalId].transactions.push(tx));
}
const bal = (g, date = TODAY, h = history) => S.balanceAt(g, h, date);

test('balances match the old figures with no manual transactions', () => {
  const g = goals();
  assert.equal(bal(g.h), 500);
  assert.equal(bal(g.t), 1925);
  assert.equal(bal(g.h, '2026-10-22'), 0, 'history is worked backwards from the typed figure');
});

test('a mid-month transfer changes both balances and makes a step that day', () => {
  const g = goals();
  apply(g, { kind: 'move', goalId: 'h', toId: 't', amount: 100, date: '2026-12-12' });
  assert.equal(bal(g.h), 400);
  assert.equal(bal(g.t), 2025);
  const days = S.daily(g.t, history, '2026-12-11', '2026-12-13');
  assert.deepEqual(days.map(d => d.value), [1925, 2025, 2025]);
  assert.equal(days[1].events[0].type, 'transfer-in');
});

test('a withdrawal larger than the balance is blocked', () => {
  const g = goals();
  assert.match(S.checkMovement({ from: g.h, amount: 500.01, date: TODAY }, history, TODAY), /only has £500.00/);
  assert.equal(S.checkMovement({ from: g.h, amount: 500, date: TODAY }, history, TODAY), '');
  assert.match(S.checkMovement({ from: g.h, amount: 10, date: '2025-01-01' }, history, TODAY), /before/);
  assert.equal(S.parseAmount('-5'), null);
  assert.equal(S.parseAmount('1.234'), null);
  assert.equal(S.parseAmount('£1,000.50'), 1000.5);
});

test('a future-dated deposit is projected, not confirmed', () => {
  const g = goals();
  apply(g, { kind: 'deposit', goalId: 'h', amount: 200, date: '2026-12-20' });
  assert.equal(bal(g.h), 500);
  const points = S.projection(g.h, history, { today: TODAY, monthly: 250, payDate });
  assert.deepEqual(points.slice(0, 3).map(p => [p.date, p.value]), [[TODAY, 500], ['2026-12-20', 700], ['2026-12-23', 950]]);
});

test('removing one side of a transfer finds the other', () => {
  const g = goals();
  apply(g, { kind: 'move', goalId: 'h', toId: 't', amount: 100, date: TODAY });
  const both = S.linked(g, 't', g.t.transactions[0].id);
  assert.deepEqual(both.map(x => x.goalId).sort(), ['h', 't']);
});

test('payday contributions saved after the typed figure are added', () => {
  const g = goals();
  const later = [month(11, pots(250, 675), { id: NOW + 5000 }), ...history];
  assert.equal(bal(g.h, TODAY, later), 500, 'not paid yet');
  assert.equal(bal(g.h, '2026-12-23', later), 750);
});

test('adjust next month only: both pots move by 100 then return to normal', () => {
  const g = goals();
  const adj = [{ id: 'a', goalId: 'h', amount: -100, mode: 'one-off' }, { id: 'b', goalId: 't', amount: 100, mode: 'one-off' }];
  const preview = S.previewChanges(adj, 'one-off', g, history, [], 654.44);
  assert.deepEqual(preview.lines, [{ pot: 'Holiday', from: 250, to: 150 }, { pot: 'Trading 212', from: 675, to: 775 }]);
  assert.equal(preview.freeTo, 654.44);
  const next = S.applyAdjustments(pots(250, 675), adj, g).pots;
  assert.deepEqual(next.map(p => p.amount), [150, 775]);
  assert.deepEqual(S.applyAdjustments(next, adj, g).pots.map(p => p.amount), [150, 775], 'applying twice changes nothing');
  const saved = month(11, next, { oneOffAdjustments: [{ potName: 'Holiday', delta: -100 }, { potName: 'Trading 212', delta: 100 }] });
  assert.deepEqual(S.regularPots(saved).map(p => p.amount), [250, 675]);
});

test('change from now on keeps the new amount', () => {
  const g = goals();
  const adj = [{ id: 'a', goalId: 't', amount: 100, mode: 'ongoing' }];
  assert.equal(S.monthlyAmount(g.t, history, adj), 775);
  const saved = month(11, S.applyAdjustments(pots(250, 675), adj, g).pots);
  assert.equal(S.monthlyAmount(g.t, [saved, ...history], [{ ...adj[0], appliedToMonthId: saved.id }]), 775);
});

test('an applied adjustment is no longer pending', () => {
  const list = [{ appliedToMonthId: history[0].id }, { appliedToMonthId: null }, { appliedToMonthId: 999 }];
  assert.equal(S.pending(list, history).length, 2, 'one whose month was deleted is pending again');
});

test('a deposit from free money lowers next free money by exactly that amount', () => {
  const g = goals();
  const preview = S.previewChanges([{ goalId: 'h', amount: 75.5 }], 'one-off', g, history, [], 600);
  assert.equal(preview.freeTo, 524.5);
});

test('a change that would empty a pot below zero is blocked', () => {
  const g = goals();
  assert.equal(S.previewChanges([{ goalId: 'h', amount: -300 }], 'one-off', g, history, [], 0).problems.length, 1);
  assert.equal(S.applyAdjustments(pots(250, 675), [{ goalId: 'h', amount: -300 }], g).problems.length, 1);
});

test('milestones are dated', () => {
  assert.deepEqual(S.milestones([{ date: 'a', value: 700 }, { date: 'b', value: 1600 }], 3000), [{ pct: 25, date: 'b' }, { pct: 50, date: 'b' }].slice(0, 2));
});
