// Run with: node tests/planner-chat.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../modules/planner-chat.js', import.meta.url), 'utf8');
const C = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const context = { today: '2026-12-26', goals: [{ id: 't', name: 'Trading 212' }, { id: 'h', name: 'Holiday Savings' }], expenses: [{ id: 'e1', name: 'MOT' }] };
const read = text => C.understand(text, context);

test('a cost with an amount and a date', () => {
  const a = read('I need £450 for my boiler in March');
  assert.deepEqual([a.intent, a.name, a.amount, a.date, a.category], ['add', 'Boiler repair', 450, '2027-03-01', 'repair']);
  const b = read('can I afford a holiday costing 1.2k on 14th June 2027?');
  assert.deepEqual([b.intent, b.name, b.amount, b.date], ['add', 'Holiday', 1200, '2027-06-14']);
  assert.equal(read('new sofa for £800').amount, 800);
  assert.equal(read('saving for a sofa by 3/4/2027').date, '2027-04-03');
});

test('dates in everyday words', () => {
  assert.equal(C.readDate('end of year', '2026-12-26').date, '2026-12-31');
  assert.equal(C.readDate('in 3 months', '2026-12-26').date, '2027-03-26');
  assert.equal(C.readDate('next month', '2026-12-26').date, '2027-01-26');
  assert.equal(C.readDate('in summer', '2026-12-26').date, '2027-07-01');
  assert.equal(C.readDate('I may need it', '2026-12-26').date, null);
});

test('a goal name is not read as an amount or a holiday', () => {
  const r = read('pay for the MOT from Trading 212');
  assert.deepEqual([r.goalId, r.amount, r.name], ['t', null, 'MOT']);
});

test('changes, what-ifs and questions', () => {
  assert.deepEqual([read('the MOT is now £600').intent, read('the MOT is now £600').expenseId], ['update', 'e1']);
  assert.equal(read('actually it has gone up to 520').intent, 'update');
  const w = read('what if I save £200 a month into trading 212?');
  assert.deepEqual([w.intent, w.amount, w.goalId], ['whatif', 200, 't']);
  assert.equal(read('how much spare money do I have?').intent, 'spare');
  assert.equal(read('am I on track with my goals').intent, 'goals');
  assert.equal(read('what can I do?').intent, 'options');
  assert.equal(read('cancel the MOT').intent, 'cancel');
  assert.equal(read('hello').intent, 'help');
  assert.equal(read('purple monkeys').intent, 'unknown');
});

test('no network or storage', () => assert.ok(!/fetch\(|XMLHttpRequest|localStorage|indexedDB/.test(source)));

test('instalments, lighter months and money out', () => {
  const a = read('£1200 holiday in June in 4 instalments');
  assert.deepEqual([a.intent, a.amount, a.instalments], ['add', 1200, 4]);
  assert.equal(read("I'll save £100 less in March").intent, 'less');
  assert.equal(read('I need to skip saving in April').intent, 'less');
  assert.equal(read("I'm taking £200 out of holiday savings in April").intent, 'withdraw');
  assert.equal(read('the MOT cost is less now, £300').intent, 'update');
});

test('payments on set dates with different amounts', () => {
  const r = read('holiday: £200 deposit now, £500 on 3 March and £1,300 in August');
  assert.equal(r.intent, 'add');
  assert.deepEqual(r.schedule.map(p => [p.date, p.amount]), [['2026-12-26', 200], ['2027-03-03', 500], ['2027-08-01', 1300]]);
  assert.deepEqual([r.amount, r.date, r.name], [2000, '2027-08-01', 'Holiday']);
  assert.equal(read('£450 MOT in March').schedule.length, 0);
});
