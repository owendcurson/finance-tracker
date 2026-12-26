/**
 * modules/recommend.js
 * Turns saved months into spending observations and pre-filled tool entries.
 * Pure functions: nothing is stored or sent. Observations only; it never
 * recommends financial products.
 */

const round = n => Math.round(n * 100) / 100;
const gbp = n => '£' + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const BY_ACCOUNT = {
  Housing: /^(mortgage|rent|council tax|home insurance|ground rent|home maintenance)/i,
  Utilities: /^(gas|electricity|water|broadband|tv licence|home phone)/i,
  Transport: /^(car loan|car insurance|road tax|mot|fuel|parking|congestion|public transport|cycling|hire purchase|lease|second car|breakdown)/i,
  Food: /^(groceries|eating out|takeaways|coffee|meal kits)/i,
  Subscriptions: /^(netflix|spotify|amazon prime|disney|apple one|gym membership|newspaper|software|gaming|other subscriptions)/i,
  Savings: /^(emergency fund|holiday savings|house deposit|car savings|general savings|stocks|cash isa|pension top|christmas fund)/i,
  Debt: /^(credit card|personal loan|student loan over|buy now|other debt)/i,
  Family: /^(childcare|school|child activities|pocket money)/i,
};
// Used when a pot has no account chosen, so the name is all there is.
const BY_NAME = [
  ['Savings', /\b(saving\w*|isa|invest\w*|trading ?212|emergency|deposit|holiday fund)\b/i],
  ['Debt', /\b(credit card|loan|klarna|clearpay|debt|overdraft)\b/i],
  ['Subscriptions', /\b(netflix|spotify|prime|disney|icloud|apple|youtube|sky|now tv|gym|subscriptions?|xbox|playstation)\b/i],
  ['Housing', /\b(rent|mortgage|council tax|housekeeping)\b/i],
  ['Utilities', /\b(gas|electric\w*|energy|water|broadband|wifi|internet|phone|mobile|tv licence)\b/i],
  ['Transport', /\b(car|fuel|petrol|diesel|insurance|mot|train|bus|parking|transport)\b/i],
  ['Food', /\b(food|grocer\w*|shopping|takeaways?|eating out)\b/i],
  ['Family', /\b(childcare|nursery|school)\b/i],
];

/** @returns {string} The kind of spending a pot is */
export function kind(pot) {
  const account = pot.account || '';
  const found = Object.entries(BY_ACCOUNT).find(([, re]) => re.test(account))?.[0];
  return found || BY_NAME.find(([, re]) => re.test(pot.name || ''))?.[0] || 'Other';
}

const amount = p => Number(p.amount) || 0;
const potsOf = (h, ...kinds) => (h?.pots || []).filter(p => amount(p) > 0 && kinds.includes(kind(p)));
const total = list => round(list.reduce((s, p) => s + amount(p), 0));

/**
 * @param {Array} history - Months, newest first
 * @param {{ savingsTarget?: number, goals?: Array<{name: string, saved: number, target: number}>, budget?: Array<{name: string, target: number}> }} [extra]
 * @returns {Array<{icon: string, title: string, body: string, saving: number, go: string}>} Most useful first
 */
export function recommendations(history, { savingsTarget = 20, goals = [], budget = [] } = {}) {
  const month = history[0];
  if (!month || !month.takeHome) return [];
  const out = [];
  const add = (icon, title, body, saving = 0, go = '') => out.push({ icon, title, body, saving: round(saving), go });
  const free = round(month.freeMoney || 0);

  if (free < 0) {
    const flexible = potsOf(month, 'Subscriptions', 'Food', 'Other').sort((a, b) => amount(b) - amount(a)).slice(0, 3);
    add('alert-triangle', `You're ${gbp(free)} over this month`, flexible.length ? `The easiest places to look are ${flexible.map(p => `${p.name} (${gbp(amount(p))})`).join(', ')}.` : 'Check your pots against your take-home pay.', -free);
  } else if (free >= 50) {
    const open = goals.filter(g => g.saved < g.target).sort((a, b) => a.saved / a.target - b.saved / b.target)[0];
    add('pig-money', `${gbp(free)} isn't allocated`, open ? `Putting it towards ${open.name} would leave ${gbp(Math.max(0, open.target - open.saved - free))} to go.` : 'Set a savings goal so this money has a job.', free, '/savings');
  }

  const subs = potsOf(month, 'Subscriptions');
  if (subs.length) {
    const sum = total(subs);
    add('repeat', `Subscriptions cost ${gbp(sum * 12)} a year`, `${subs.map(p => p.name).join(', ')}. Cancelling the one you use least could save up to ${gbp(Math.max(...subs.map(amount)) * 12)} a year.`, Math.min(...subs.map(amount)));
  }

  // Pots that have crept up against their own recent average.
  const earlier = history.slice(1, 4);
  if (earlier.length >= 2) {
    (month.pots || []).filter(p => kind(p) !== 'Savings').forEach(p => {
      const past = earlier.map(h => (h.pots || []).find(x => x.name === p.name)).filter(Boolean).map(amount);
      if (past.length < 2) return;
      const average = past.reduce((s, v) => s + v, 0) / past.length, rise = amount(p) - average;
      if (rise >= 15 && rise >= average * 0.1) add('trending-up', `${p.name} is up ${gbp(rise)}`, `It's ${gbp(amount(p))} against a recent average of ${gbp(average)}.`, rise);
    });
  }

  (month.pots || []).forEach(p => {
    const limit = Number(p.target) || budget.find(b => b.name?.toLowerCase().trim() === p.name?.toLowerCase().trim())?.target || 0;
    if (limit > 0 && amount(p) > limit) add('target', `${p.name} is over budget`, `${gbp(amount(p))} against a budget of ${gbp(limit)}.`, amount(p) - limit, '/budget');
  });

  const debts = potsOf(month, 'Debt');
  if (debts.length) add('credit-card', `${gbp(total(debts))} a month goes on debt`, 'If you have spare money, paying off the debt with the highest interest rate first usually costs you least. Check for early repayment charges.');

  const saved = total(potsOf(month, 'Savings'));
  const rate = saved / month.takeHome * 100;
  if (rate < savingsTarget) add('chart-arrows-vertical', `You're saving ${rate.toFixed(0)}% of your pay`, `Your target is ${savingsTarget}%. That's another ${gbp(month.takeHome * savingsTarget / 100 - saved)} a month.`, 0, '/savings');

  const essential = total(potsOf(month, 'Housing', 'Utilities', 'Food', 'Transport', 'Debt'));
  if (essential > 0) {
    const fund = goals.find(g => /emergency|rainy/i.test(g.name));
    if (!fund) add('shield', 'No emergency fund goal yet', `Your essential pots come to ${gbp(essential)} a month. A common starting aim is three months of that, ${gbp(essential * 3)}.`, 0, '/savings');
    else if (fund.saved < essential * 3) add('shield', 'Emergency fund', `You have ${gbp(fund.saved)}. Three months of essential pots would be ${gbp(essential * 3)}.`, 0, '/savings');
  }

  return out.sort((a, b) => b.saving - a.saving);
}

/** Budget categories from the latest month's spending pots that aren't listed yet. */
export function budgetFromPots(month, existing = []) {
  const have = new Set(existing.map(c => c.name?.toLowerCase().trim()));
  return (month?.pots || []).filter(p => amount(p) > 0 && kind(p) !== 'Savings' && !have.has(p.name.toLowerCase().trim()))
    .map(p => ({ name: p.name, target: Number(p.target) || amount(p) }));
}

/** Fixed costs from the latest month's pots that aren't listed yet. */
export function costsFromPots(month, existing = []) {
  const category = { Housing: 'Housing', Utilities: 'Utilities', Transport: 'Transport', Food: 'Food', Subscriptions: 'Subscriptions', Family: 'Childcare', Debt: 'Other' };
  const have = new Set(existing.map(c => c.name?.toLowerCase().trim()));
  return potsOf(month, ...Object.keys(category)).filter(p => !have.has(p.name.toLowerCase().trim()))
    .map(p => ({ name: p.name, category: /insurance/i.test(p.name) ? 'Insurance' : category[kind(p)], amount: amount(p) }));
}
