// Run with: node tests/planner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let calls = 0;
globalThis.fetch = () => { calls++; throw new Error('network'); };
globalThis.XMLHttpRequest = class { constructor() { calls++; } };
globalThis.WebSocket = class { constructor() { calls++; } };

const source = readFileSync(new URL('../modules/planner.js', import.meta.url), 'utf8');
const P = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const TODAY = '2027-01-10';
const paydays = Array.from({ length: 40 }, (_, i) => `${2027 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-23`);
const goal = (id, name, balance, monthly, extra = {}) => ({ id, name, balance, monthly, target: 3000, targetDate: '2028-01-01', order: 0, ...extra });
const cost = (id, amount, date, extra = {}) => ({ id, name: id, amount, date, fundingGoalId: 'hol', status: 'upcoming', flexible: true, ...extra });
const pots = [{ name: 'Rent', amount: 700, account: 'Rent' }, { name: 'Car Finance', amount: 175 }, { name: 'O2 Phone bill', amount: 50 }, { name: 'Trains', amount: 180 }, { name: 'Gym membership', amount: 127 }, { name: 'Xbox', amount: 11 }, { name: 'Netflix', amount: 45, account: 'Netflix' }, { name: 'Car insurance', amount: 39 }, { name: 'Amex Repay', amount: 70 }];
const input = over => ({ today: TODAY, paydays, pots, freeHistory: [200, 200, 200, 200, 200, 200], buffer: 0, goals: [goal('hol', 'Holiday Savings', 250, 0), goal('trade', 'Trading 212', 1900, 300, { order: 1 })], expenses: [cost('mot', 450, '2027-03-14', { name: 'MOT' })], ...over });
const everyPlanSafe = r => r.plans.forEach(p => {
  assert.ok(p.freeByMonth.every(m => m.value >= 0), 'free money never negative');
  p.potChanges.forEach(c => { assert.ok(P.isDiscretionary({ name: c.name, account: pots.find(x => x.name === c.name).account }), c.name); assert.ok(c.from - c.to <= c.from * 0.15 + 0.001); assert.equal((c.from - c.to) % 5, 0); });
});

test('an MOT that costs more than expected', () => {
  const before = P.plan(input({ expenses: [cost('mot', 150, '2027-03-14')] }));
  assert.equal(before.short, 0);
  const after = P.plan(input());
  assert.equal(after.short, 200);
  assert.equal(after.coverage[0].status, 'shortfall');
  assert.ok(after.feasible && after.plans.length >= 2 && after.plans.length <= 3);
  assert.equal(after.plans[0].name, 'Least disruption');
  assert.equal(after.plans[0].transfers.length, 0);
  assert.match(P.explainPlan(after.plans[0]), /spare money/);
  everyPlanSafe(after);
});

test('a holiday in five months', () => {
  const r = P.plan(input({ goals: [goal('hol', 'Holiday Savings', 400, 50)], expenses: [cost('trip', 1200, '2027-06-01')] }));
  assert.equal(r.coverage[0].available, 650);
  assert.equal(r.short, 550);
  assert.ok(r.feasible);
  everyPlanSafe(r);
});

test('an impossible cost says so and offers alternatives', () => {
  const r = P.plan(input({ goals: [goal('hol', 'Holiday Savings', 0, 0)], freeHistory: [50, 50, 50], expenses: [cost('roof', 9000, '2027-02-25')] }));
  assert.equal(r.feasible, false);
  assert.equal(r.plans.length, 0);
  assert.ok(r.alternatives.stillShort > 0);
  assert.ok(r.alternatives.canCover < 9000);
  assert.ok('laterDate' in r.alternatives && r.alternatives.reducedAmount < 9000);
});

test('essential pots are never reduced', () => {
  for (const p of pots.filter(x => !['Gym membership', 'Xbox', 'Netflix'].includes(x.name))) assert.equal(P.maxTrim(p), 0, p.name);
  assert.equal(P.maxTrim({ name: 'Gym membership', amount: 127 }), 15);
  const r = P.plan(input({ freeHistory: [0], goals: [goal('hol', 'Holiday Savings', 0, 0)], expenses: [cost('mot', 30, '2027-04-25')] }));
  assert.ok(r.feasible);
  assert.ok(r.plans[0].potChanges.length);
  everyPlanSafe(r);
});

test('the careful free money figure', () => {
  assert.equal(P.conservativeFree([300, 300, 300, 600, 600, 600]).value, 270);
  assert.equal(P.conservativeFree([600, 600, 600, 100, 100, 100]).value, 350);
  assert.equal(P.conservativeFree([300, 300, 300], 100).value, 170);
  assert.equal(P.conservativeFree([-50, -50]).value, 0);
  assert.ok(P.persistentlyNegative([-10, -20, 5]));
});

test('moving money pushes the other goal later', () => {
  const r = P.plan(input({ freeHistory: [0], pots: [], goals: [goal('hol', 'Holiday Savings', 0, 0), goal('trade', 'Trading 212', 2400, 300, { order: 1 })], expenses: [cost('mot', 600, '2027-01-15')] }));
  const trade = r.plans[0].goalChanges.find(g => g.goalId === 'trade');
  assert.equal(trade.targetFrom, '2027-02-23');
  assert.equal(trade.targetTo, '2027-04-23');
});

test('two costs in the same month are handled together', () => {
  const r = P.plan(input({ expenses: [cost('a', 200, '2027-03-10'), cost('b', 200, '2027-03-20')] }));
  assert.deepEqual(r.coverage.map(c => c.shortfall), [0, 150]);
  assert.equal(r.short, 150);
  everyPlanSafe(r);
});

test('amounts are sensible', () => {
  const r = P.plan(input({ expenses: [cost('mot', 453.37, '2027-03-14')] }));
  r.plans.forEach(p => p.topUps.forEach(t => assert.equal(t.amount % 5, 0)));
});

test('identical inputs give identical plans', () => {
  assert.deepEqual(P.plan(input()), P.plan(input()));
});

test('planning makes no network calls', () => {
  P.plan(input());
  assert.equal(calls, 0);
  assert.equal(P.FEATURES.aiExplanation, false);
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|document\.|window\./.test(source.replace(/\/\/.*$/gm, '')));
});

test('an applied plan counts as covered and its spare money is not reused', () => {
  const goals = [goal('hol', 'Holiday Savings', 250, 0, { extra: [100, 100] })];
  const covered = P.plan(input({ goals, committed: [100, 100] }));
  assert.equal(covered.short, 0);
  const second = P.plan(input({ goals, committed: [180, 180], expenses: [cost('mot', 450, '2027-03-14'), cost('tyre', 100, '2027-03-20')] }));
  second.plans.forEach(p => assert.ok(p.freeByMonth.slice(0, 2).every(m => m.value === 0)));
});

test('a covered cost still shows what it does to the goal target', () => {
  const goals = [goal('hol', 'Trading 212', 3000, 300, { target: 7000, targetDate: '2027-12-31' })];
  const r = P.plan(input({ goals, expenses: [cost('trip', 1200, '2027-06-12')] }));
  assert.equal(r.short, 0, 'the money is there on the day');
  const [hit] = P.goalImpact(input({ goals, expenses: [cost('trip', 1200, '2027-06-12')] }));
  assert.deepEqual([hit.without, hit.after, hit.gap, hit.monthsLeft, hit.extraMonthly], [6600, 5400, 1600, 12, 135]);
  assert.equal(hit.causedByCosts, 1200);
  assert.ok(hit.reachedAfter > hit.reachedWithout);
});

test('instalments are checked one payment at a time', () => {
  const list = P.instalmentPlan({ total: 1000, deposit: 100, count: 4, due: '2027-06-10', today: TODAY });
  assert.deepEqual(list.map(x => [x.date, x.amount]), [[TODAY, 100], ['2027-03-10', 225], ['2027-04-10', 225], ['2027-05-10', 225], ['2027-06-10', 225]]);
  const goals = [goal('hol', 'Holiday Savings', 150, 100)];
  const r = P.plan(input({ goals, expenses: [cost('trip', 1000, '2027-06-10', { instalments: list })] }));
  // 650 goes in by June against 1000 due; each payment only counts its own new gap.
  assert.deepEqual(r.coverage.map(c => c.shortfall), [0, 0, 100, 125, 125]);
  assert.equal(r.short, 350);
  assert.equal(P.payments(cost('a', 10, '2027-02-01', { instalments: [{ date: TODAY, amount: 5, paid: true }, { date: '2027-02-01', amount: 5 }] })).length, 1);
});

test('lighter months and planned withdrawals are counted, and shown by month', () => {
  const goals = [goal('hol', 'Holiday Savings', 300, 100, { extra: [0, -100], moves: [{ date: '2027-03-01', amount: -200, label: 'Gift' }] })];
  const i = input({ goals, expenses: [cost('trip', 400, '2027-03-20')] });
  assert.equal(P.coverage(i)[0].shortfall, 200);
  const rows = P.cashflow(i, 'hol', 3);
  assert.deepEqual(rows.map(r => r.saved), [100, 0, 100]);
  assert.deepEqual(rows.map(r => r.balance), [400, 400, -100]);
  assert.equal(rows[1].change, -100);
  assert.deepEqual(rows[2].out.map(o => o.name), ['trip', 'Gift']);
});

test('a new total is shared across unpaid payments, keeping their dates', () => {
  const list = [{ date: '2027-02-01', amount: 200, paid: true }, { date: '2027-03-15', amount: 500, paid: false }, { date: '2027-08-02', amount: 300, paid: false }];
  const next = P.rescale(list, 1400);
  assert.deepEqual(next.map(p => [p.date, p.amount]), [['2027-02-01', 200], ['2027-03-15', 750], ['2027-08-02', 450]]);
  assert.equal(P.rescale(list, 200), null);
});
