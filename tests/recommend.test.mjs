// Run with: node tests/recommend.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../modules/recommend.js', import.meta.url));
const R = await import('data:text/javascript;base64,' + source.toString('base64'));
const pot = (name, amount, account = '', target = 0) => ({ name, amount, account, target });
const month = (netflix, extra = []) => ({ takeHome: 2000, freeMoney: 300, pots: [pot('Rent', 700, 'Rent'), pot('Netflix', netflix), pot('Gym', 30, 'Gym Membership'), pot('Trading 212', 200), pot('Car insurance', 60), ...extra] });
const history = [month(45), month(10), month(10), month(10)];

test('pots are recognised by account, or by name without one', () => {
  assert.equal(R.kind(pot('Anything', 1, 'Spotify')), 'Subscriptions');
  assert.equal(R.kind(pot('Trading 212', 1, 'Direct Payment')), 'Savings');
  assert.equal(R.kind(pot('Mystery', 1)), 'Other');
});

test('finds spare money, subscriptions, creeping pots and overspends', () => {
  const list = R.recommendations([month(45, [pot('Takeaways', 90, '', 50)]), ...history.slice(1)], { goals: [{ name: 'Holiday', saved: 100, target: 1000 }] });
  const titles = list.map(r => r.title).join(' | ');
  assert.match(titles, /£300.00 isn't allocated/);
  assert.match(titles, /Subscriptions cost £900.00 a year/);
  assert.match(titles, /Netflix is up £35.00/);
  assert.match(titles, /Takeaways is over budget/);
  assert.match(titles, /saving 10%/);
  assert.match(titles, /No emergency fund/);
  assert.equal(list[0].saving, 300, 'the biggest saving comes first');
});

test('says nothing without saved months', () => assert.deepEqual(R.recommendations([]), []));

test('fills the tools from pots without duplicating or including savings', () => {
  const budget = R.budgetFromPots(month(45), [{ name: 'rent', target: 1 }]);
  assert.deepEqual(budget.map(b => b.name), ['Netflix', 'Gym', 'Car insurance']);
  const costs = R.costsFromPots(month(45));
  assert.deepEqual(costs.map(c => c.category), ['Housing', 'Subscriptions', 'Subscriptions', 'Insurance']);
});
