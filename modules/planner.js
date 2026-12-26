/**
 * modules/planner.js
 * The Savings Planner engine. Pure and deterministic: no DOM, storage, clock or
 * network. Dates are YYYY-MM-DD strings and "today" is always passed in.
 *
 * Time is counted in pay days. Month i of a plan is the i-th pay day from today.
 */

export const HORIZON = 12;
export const MAX_TRIM = 0.15;
export const CATEGORIES = [['holiday', 'Holiday'], ['car', 'MOT or car'], ['repair', 'Repair'], ['bill', 'Tax or bill'], ['other', 'Other']];
export const STRATEGIES = [['least', 'Least disruption'], ['balanced', 'Balanced'], ['fastest', 'Fastest recovery']];

const round = n => Math.round(n * 100) / 100;
const up5 = n => Math.ceil(round(n) / 5) * 5;
const down5 = n => Math.floor(round(n) / 5) * 5;
const sum = list => round(list.reduce((s, v) => s + v, 0));
export const gbp = n => (n < 0 ? '−£' : '£') + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const shortDate = d => { const [y, m, day] = d.split('-'); return `${Number(day)} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]}${y ? ' ' + y : ''}`; };

// ── Pots ─────────────────────────────────────────────────────────────────────
const ESSENTIAL = /\b(rent|mortgage|council|car finance|finance|lease|hp|insurance|phone|mobile|o2|ee|vodafone|loan|credit|repay\w*|debt|klarna|amex|barclay\w*|train\w*|bus|fuel|petrol|diesel|transport|parking|mot|tax|gas|electric\w*|water|energy|broadband|childcare|saving\w*)\b/i;
const EXTRAS = /\b(netflix|spotify|prime|disney|apple|youtube|sky|now ?tv|xbox|playstation|gaming|subscription\w*|gym|entertainment|eating out|takeaways?|coffee|cinema|fun|treats?)\b/i;
const EXTRA_ACCOUNTS = /^(netflix|spotify|amazon prime|disney|apple one|gym membership|newspaper|software|gaming|other subscriptions|eating out|takeaways|coffee)/i;

/** Only subscriptions, entertainment, gym and similar may ever be trimmed. */
export function isDiscretionary(pot) {
  if (ESSENTIAL.test(pot.name || '') || ESSENTIAL.test(pot.account || '')) return false;
  return EXTRA_ACCOUNTS.test(pot.account || '') || EXTRAS.test(pot.name || '');
}

/** The most that may be taken from a pot each month: 15%, in whole fives. */
export const maxTrim = pot => (isDiscretionary(pot) ? down5((Number(pot.amount) || 0) * MAX_TRIM) : 0);

// ── Free money ───────────────────────────────────────────────────────────────
/**
 * A careful estimate of what's left each month: the lower of the six-month
 * average and 90% of the three-month average, less the buffer.
 * @param {number[]} history - Free money, newest first
 */
export function conservativeFree(history, buffer = 0) {
  if (!history.length) return { value: 0, six: 0, three: 0, buffer };
  const avg = list => sum(list) / list.length;
  const six = round(avg(history.slice(0, 6))), three = round(avg(history.slice(0, 3)));
  return { value: Math.max(0, round(Math.min(six, three * 0.9) - buffer)), six, three, buffer };
}

/** @returns {boolean} True when recent months have usually ended short */
export const persistentlyNegative = history => history.length > 0 && sum(history.slice(0, 3)) / Math.min(3, history.length) < 0;

// ── Goals over time ──────────────────────────────────────────────────────────
const paydaysUntil = (paydays, today, date) => paydays.filter(d => d > today && d <= date).length;

// Balance after each pay day, given changes to the monthly amount and lump sums.
function track(goal, months, delta = [], lump = 0) {
  let value = round(goal.balance + lump);
  const out = [];
  for (let i = 0; i < months; i++) {
    value = Math.max(0, round(value + (goal.paused ? 0 : goal.monthly) + (goal.extra?.[i] || 0) + (delta[i] || 0)));
    out.push(value);
  }
  return out;
}

function reachedOn(goal, paydays, delta, lump) {
  if (!(goal.target > 0)) return null;
  if (goal.balance + lump >= goal.target) return paydays[0] || null;
  const i = track(goal, paydays.length, delta, lump).findIndex(v => v >= goal.target);
  return i < 0 ? null : paydays[i];
}

/**
 * Splits a cost into the payments still to make. A cost paid in one go is a
 * single payment.
 */
export function payments(expense) {
  const list = (expense.instalments || []);
  if (!list.length) return [expense];
  return list.map((p, i) => ({ ...expense, id: `${expense.id}#${i + 1}`, parentId: expense.id, name: `${expense.name} (payment ${i + 1} of ${list.length})`, amount: p.amount, date: p.date, paid: p.paid, instalments: undefined }))
    .filter(p => !p.paid);
}

/**
 * Splits an amount into a deposit and equal monthly payments ending on the date
 * the full cost is due. The last payment takes any rounding.
 * @returns {Array<{date: string, amount: number, paid: boolean}>}
 */
export function instalmentPlan({ total, deposit = 0, count, due, today }) {
  const n = Math.max(1, Math.min(36, Math.floor(count) || 1));
  const rest = round(total - deposit);
  const each = Math.floor(rest / n * 100) / 100;
  const [y, m, d] = due.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const last = new Date(Date.UTC(y, m - i, 0)).getUTCDate();
    const date = new Date(Date.UTC(y, m - 1 - i, Math.min(d, last))).toISOString().slice(0, 10);
    out.push({ date: date < today ? today : date, amount: i === 0 ? round(rest - each * (n - 1)) : each, paid: false });
  }
  if (deposit > 0) out.unshift({ date: today, amount: round(deposit), paid: false });
  return out;
}

/**
 * Shares a new total across the payments still to make, keeping their dates.
 * @returns {Array|null} Null if the total is no more than what's already paid
 */
export function rescale(instalments, total) {
  const paid = sum(instalments.filter(p => p.paid).map(p => p.amount));
  const open = instalments.filter(p => !p.paid);
  const rest = round(total - paid), was = sum(open.map(p => p.amount));
  if (!open.length || rest <= 0 || was <= 0) return null;
  let given = 0, n = 0;
  return instalments.map(p => {
    if (p.paid) return p;
    const amount = ++n === open.length ? round(rest - given) : Math.floor(p.amount / was * rest * 100) / 100;
    given = round(given + amount);
    return { ...p, amount };
  });
}

// Money already scheduled in or out of a goal by a date, such as a planned withdrawal.
const movesBy = (goal, date) => sum((goal?.moves || []).filter(m => m.date <= date).map(m => m.amount));

/**
 * A goal month by month: what goes in, what comes out and what's left. A balance
 * below zero means the payments that month are not covered.
 */
export function cashflow(input, goalId, count = HORIZON) {
  const goal = input.goals.find(g => g.id === goalId);
  if (!goal) return [];
  const paydays = input.paydays.filter(d => d > input.today);
  const due = upcoming(input.expenses).filter(e => e.fundingGoalId === goalId);
  let balance = goal.balance, from = '';
  return paydays.slice(0, count).map((date, i) => {
    // A row runs up to and including its pay day.
    const inRow = x => x.date > from && x.date <= date;
    const out = [...due.filter(inRow).map(e => ({ name: e.name, amount: e.amount })), ...(goal.moves || []).filter(m => inRow(m) && m.amount < 0).map(m => ({ name: m.label || 'Withdrawal', amount: -m.amount }))];
    const added = sum((goal.moves || []).filter(m => inRow(m) && m.amount > 0).map(m => m.amount));
    const change = goal.extra?.[i] || 0;
    const saved = round((goal.paused ? 0 : goal.monthly) + change + added);
    balance = round(balance + saved - sum(out.map(o => o.amount)));
    from = date;
    return { date, saved, change, out, balance, short: balance < 0 };
  });
}

/** How each upcoming payment stands on today's plans, taking shared goals into account. */
export function coverage(input) {
  const { today, paydays, goals, expenses } = input;
  const spent = {}, counted = {};
  return upcoming(expenses).map(e => {
    const goal = goals.find(g => g.id === e.fundingGoalId);
    const k = paydaysUntil(paydays, today, e.date);
    // `extra` holds changes already agreed for later pay days, by month.
    const have = goal ? round(goal.balance + (goal.paused ? 0 : goal.monthly) * k + sum((goal.extra || []).slice(0, k)) + movesBy(goal, e.date)) : 0;
    const key = e.fundingGoalId || e.id;
    const available = Math.max(0, round(have - (spent[key] || 0)));
    spent[key] = round((spent[key] || 0) + e.amount);
    // Only the part of the gap not already counted against an earlier payment.
    const shortfall = Math.min(e.amount, Math.max(0, round(spent[key] - have - (counted[key] || 0))));
    counted[key] = round((counted[key] || 0) + shortfall);
    const status = shortfall > 0 ? 'shortfall' : available < e.amount * 1.1 ? 'tight' : 'covered';
    return { expense: e, goal: goal || null, months: k, balanceNow: goal ? goal.balance : 0, available, shortfall, status };
  });
}

/**
 * What paying costs out of a goal does to that goal's own target. A cost can be
 * covered on the day and still leave the goal short.
 * @returns {Array<object>} One entry per funding goal that has a target
 */
export function goalImpact(input) {
  const { today, paydays, goals, expenses } = input;
  const ahead = paydays.filter(d => d > today);
  return goals.map(goal => {
    const costs = upcoming(expenses).filter(e => e.fundingGoalId === goal.id);
    const spend = sum(costs.map(e => e.amount));
    if (!spend || !(goal.target > 0)) return null;
    const dated = goal.targetDate && goal.targetDate > today;
    const months = dated ? paydaysUntil(paydays, today, goal.targetDate) : 0;
    const path = track(goal, ahead.length).map((v, i) => round(v + movesBy(goal, ahead[i])));
    const without = months ? path[months - 1] : goal.balance;
    // Only costs paid by the target date count against it.
    const spentByThen = sum(costs.filter(e => !dated || e.date <= goal.targetDate).map(e => e.amount));
    const after = Math.max(0, round(without - spentByThen));
    const reach = extra => { const i = path.findIndex((v, n) => v - extra >= goal.target && ahead[n] >= costs[costs.length - 1].date); return i < 0 ? null : ahead[i]; };
    const gap = dated ? Math.max(0, round(goal.target - after)) : 0;
    return {
      goalId: goal.id, name: goal.name, target: goal.target, targetDate: dated ? goal.targetDate : '', spend: spentByThen,
      without, after, gap, monthsLeft: months,
      // How much of the gap the costs themselves cause.
      causedByCosts: Math.min(gap, spentByThen),
      extraMonthly: gap && months ? up5(gap / months) : 0,
      reachedWithout: reach(0), reachedAfter: reach(spend),
    };
  }).filter(Boolean);
}

const upcoming = expenses => expenses.filter(e => e.status === 'upcoming').flatMap(payments).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

// ── Plan building ────────────────────────────────────────────────────────────
// Each recipe is the order in which measures are tried for a shortfall.
const RECIPES = {
  least: [['free', 1], ['trim'], ['reduce'], ['move']],
  balanced: [['free', 0.5], ['trim'], ['reduce'], ['free', 1], ['move']],
  fastest: [['move'], ['free', 1], ['trim'], ['reduce']],
};

function build(strategy, input, free) {
  const { today, paydays, goals, pots } = input;
  const months = paydays.filter(d => d > today).slice(0, 36);
  // Spare money already promised to an earlier plan is not offered again.
  const freeLeft = months.map((_, i) => Math.max(0, round(free.value - (input.committed?.[i] || 0))));
  const delta = Object.fromEntries(goals.map(g => [g.id, months.map(() => 0)]));
  const lump = Object.fromEntries(goals.map(g => [g.id, 0]));
  const balanceLeft = Object.fromEntries(goals.map(g => [g.id, g.balance]));
  const reducible = Object.fromEntries(goals.map(g => [g.id, months.map(() => (g.paused ? 0 : g.monthly))]));
  const trimLeft = (pots || []).map(p => ({ name: p.name, amount: Number(p.amount) || 0, left: maxTrim(p), months: months.map(() => 0) })).filter(p => p.left > 0);
  const transfers = [], topUps = [], working = [], covered = [];
  let feasible = true, leftOver = 0;

  for (const c of coverage(input)) {
    const { expense: e, goal } = c;
    let need = c.shortfall;
    const k = Math.min(c.months, months.length);
    working.push(`${e.name}: ${gbp(e.amount)} due ${shortDate(e.date)}. ${goal ? `${goal.name} will hold ${gbp(c.available)} by then (${gbp(c.balanceNow)} now, plus ${k} pay day${k === 1 ? '' : 's'}).` : 'No funding goal chosen.'}`);
    if (!need) { working.push(`${e.name} is already covered.`); covered.push({ ...c, stillShort: 0 }); continue; }
    // The goal you're saving into for this cost, and others that can give, lowest priority first.
    const others = goals.filter(g => g.id !== e.fundingGoalId).sort((a, b) => (b.order ?? 0) - (a.order ?? 0) || a.id.localeCompare(b.id));
    const target = goal?.id || null;

    for (const [measure, share = 1] of RECIPES[strategy]) {
      if (need <= 0) break;
      if (measure === 'free' && k) {
        let each = up5(need / k);
        const room = freeLeft.slice(0, k).map(v => down5(v * share));
        for (let i = 0; i < k && need > 0; i++) {
          const take = Math.min(each, room[i], freeLeft[i], up5(need));
          if (take <= 0) continue;
          freeLeft[i] = round(freeLeft[i] - take);
          if (target) delta[target][i] = round(delta[target][i] + take);
          topUps.push({ expenseId: e.id, goalId: target, month: i, amount: take });
          need = round(need - take);
        }
        if (topUps.some(t => t.expenseId === e.id)) working.push(`From free money: up to ${gbp(each)} a month over ${k} month${k === 1 ? '' : 's'}. Still needed: ${gbp(Math.max(0, need))}.`);
      }
      if (measure === 'trim' && k) {
        for (const pot of trimLeft) {
          if (need <= 0) break;
          const each = Math.min(pot.left, up5(need / k));
          if (each <= 0) continue;
          for (let i = 0; i < k && need > 0; i++) {
            pot.months[i] += each;
            if (target) delta[target][i] = round(delta[target][i] + each);
            need = round(need - each);
          }
          pot.left -= each;
          working.push(`Trim ${pot.name} by ${gbp(each)} a month (at most 15% of ${gbp(pot.amount)}). Still needed: ${gbp(Math.max(0, need))}.`);
        }
      }
      if (measure === 'reduce' && k) {
        for (const g of others) {
          if (need <= 0) break;
          const each = Math.min(down5(Math.min(...reducible[g.id].slice(0, k))), up5(need / k));
          if (each <= 0) continue;
          let used = 0;
          for (let i = 0; i < k && need > 0; i++) {
            reducible[g.id][i] -= each;
            delta[g.id][i] = round(delta[g.id][i] - each);
            if (target) delta[target][i] = round(delta[target][i] + each);
            need = round(need - each);
            used++;
          }
          working.push(`Pay ${gbp(each)} a month less into ${g.name} for ${used} month${used === 1 ? '' : 's'}. Still needed: ${gbp(Math.max(0, need))}.`);
        }
      }
      if (measure === 'move') {
        for (const g of others) {
          if (need <= 0) break;
          const amount = Math.min(up5(need), balanceLeft[g.id]);
          if (amount <= 0) continue;
          balanceLeft[g.id] = round(balanceLeft[g.id] - amount);
          lump[g.id] = round(lump[g.id] - amount);
          if (target) lump[target] = round(lump[target] + amount);
          transfers.push({ expenseId: e.id, fromGoalId: g.id, toGoalId: target, amount });
          need = round(need - amount);
          working.push(`Move ${gbp(amount)} from ${g.name}. Still needed: ${gbp(Math.max(0, need))}.`);
          // Fastest recovery pays it back from free money once the cost is paid.
          if (strategy === 'fastest') {
            let owe = amount;
            for (let i = k; i < months.length && owe > 0; i++) {
              const back = Math.min(down5(freeLeft[i]), owe);
              if (back <= 0) continue;
              freeLeft[i] = round(freeLeft[i] - back);
              delta[g.id][i] = round(delta[g.id][i] + back);
              topUps.push({ expenseId: e.id, goalId: g.id, month: i, amount: back, payback: true });
              owe = round(owe - back);
            }
            working.push(owe < amount ? `Put ${gbp(amount - owe)} back into ${g.name} from free money afterwards.` : `No spare free money to put back into ${g.name}.`);
          }
        }
      }
    }
    if (need > 0) { feasible = false; leftOver = round(leftOver + need); working.push(`Still ${gbp(need)} short for ${e.name}.`); }
    covered.push({ ...c, stillShort: Math.max(0, need) });
  }

  // What this means for each goal, the pots and free money.
  const goalChanges = goals.map(g => {
    const changed = lump[g.id] !== 0 || delta[g.id].some(v => v);
    if (!changed) return null;
    // Money that goes out to pay the costs leaves the funding goal on their dates.
    const costs = upcoming(input.expenses).filter(e => e.fundingGoalId === g.id);
    const spend = list => list.map((v, i) => Math.max(0, round(v - sum(costs.filter(e => e.date <= months[i]).map(e => e.amount)))));
    return {
      goalId: g.id, name: g.name,
      monthly: delta[g.id].slice(0, HORIZON),
      lump: lump[g.id],
      before: spend(track(g, HORIZON)),
      after: spend(track(g, HORIZON, delta[g.id], lump[g.id])),
      targetFrom: reachedOn(g, months, [], -sum(costs.map(e => e.amount))),
      targetTo: reachedOn(g, months, delta[g.id], lump[g.id] - sum(costs.map(e => e.amount))),
    };
  }).filter(Boolean);
  const freeByMonth = months.slice(0, HORIZON).map((date, i) => ({ date, value: freeLeft[i] }));
  const usedShare = free.value > 0 ? Math.max(0, ...freeByMonth.map(m => (free.value - m.value) / free.value)) : 0;
  const potChanges = trimLeft.filter(p => p.months.some(v => v)).map(p => ({ name: p.name, from: p.amount, to: round(p.amount - Math.max(...p.months)), months: p.months.filter(v => v).length, monthly: p.months.slice(0, HORIZON) }));
  const disruption = sum(transfers.map(t => t.amount)) * 3 + sum(potChanges.map(p => (p.from - p.to) * p.months)) * 2
    + sum(Object.values(delta).flat().filter(v => v < 0).map(v => -v)) * 2.5 + sum(topUps.filter(t => !t.payback).map(t => t.amount));

  return {
    id: strategy, strategy, name: STRATEGIES.find(s => s[0] === strategy)[1], feasible, stillShort: leftOver,
    expenses: covered.map(c => ({ id: c.expense.parentId || c.expense.id, name: c.expense.name, amount: c.expense.amount, date: c.expense.date, available: c.available, shortfall: c.shortfall, goalName: c.goal?.name || null, fundingGoalId: c.expense.fundingGoalId })),
    transfers, topUps, goalChanges, potChanges, freeByMonth, disruption,
    risk: usedShare >= 0.8 || !feasible ? 'high' : usedShare >= 0.4 || transfers.length ? 'medium' : 'low',
    working,
    assumptions: [
      `Spare money of ${gbp(free.value)} a month: the lower of your 6-month average (${gbp(free.six)}) and 90% of your 3-month average (${gbp(free.three)})${free.buffer ? `, less your ${gbp(free.buffer)} buffer` : ''}.`,
      'Your pay and monthly pots stay as they are now.',
      'Paused goals receive nothing.',
    ],
  };
}

const signature = p => JSON.stringify([p.transfers, p.topUps, p.potChanges, p.goalChanges.map(g => g.monthly), p.stillShort]);

/**
 * @param {object} input - today, paydays (ascending ISO), goals, pots, expenses,
 *   freeHistory (newest first) and buffer
 * @returns {{ free: object, coverage: Array, short: number, plans: Array, feasible: boolean, alternatives: object|null }}
 */
export function plan(input) {
  const free = conservativeFree(input.freeHistory || [], input.buffer || 0);
  const cover = coverage(input);
  const short = sum(cover.map(c => c.shortfall));
  if (!short) return { free, coverage: cover, short, plans: [], feasible: true, alternatives: null };

  const built = STRATEGIES.map(([key]) => build(key, input, free));
  const seen = new Set();
  const plans = built.filter(p => p.feasible).sort((a, b) => a.disruption - b.disruption)
    .filter(p => !seen.has(signature(p)) && seen.add(signature(p)));
  if (plans.length) return { free, coverage: cover, short, plans, feasible: true, alternatives: null };

  // Nothing closes the gap: say what would.
  const closest = built.slice().sort((a, b) => a.stillShort - b.stillShort)[0];
  return { free, coverage: cover, short, plans: [], feasible: false, alternatives: alternatives(input, free, cover, closest) };
}

function alternatives(input, free, cover, closest) {
  const worst = cover.filter(c => c.shortfall > 0)[0];
  const e = input.expenses.find(x => x.id === (worst.expense.parentId || worst.expense.id));
  const change = patch => ({ ...input, expenses: input.expenses.map(x => (x.id === e.id ? { ...x, ...patch } : x)) });
  const works = patch => STRATEGIES.some(([key]) => build(key, change(patch), free).feasible);
  let date = null;
  if (e.flexible !== false && !e.instalments?.length) date = input.paydays.filter(d => d > e.date).slice(0, 24).find(d => works({ date: d })) || null;
  return {
    expenseId: e.id, name: e.name, instalments: !!e.instalments?.length,
    canCover: Math.max(0, round(cover.reduce((s, c) => s + c.expense.amount, 0) - closest.stillShort)),
    stillShort: closest.stillShort,
    laterDate: date,
    reducedAmount: Math.max(0, down5(e.amount - closest.stillShort)),
    working: closest.working,
  };
}

// ── Explanations ─────────────────────────────────────────────────────────────
// A future "AI explanation" provider could be offered behind this flag. It must
// be opt-in, must show the user exactly what would be sent before sending it,
// and must send only the minimum figures. None is implemented and nothing here
// makes a network call.
export const FEATURES = { aiExplanation: false };

const templated = p => {
  const parts = [];
  const topUp = sum(p.topUps.filter(t => !t.payback).map(t => t.amount));
  if (topUp) parts.push(`set aside ${gbp(topUp)} from spare money`);
  if (p.potChanges.length) parts.push(`trim ${p.potChanges.map(c => `${c.name} by ${gbp(c.from - c.to)} a month`).join(' and ')}`);
  p.goalChanges.forEach(g => { const low = Math.min(0, ...g.monthly); if (low < 0) parts.push(`pay ${gbp(-low)} a month less into ${g.name} for ${g.monthly.filter(v => v < 0).length} month(s)`); });
  p.transfers.forEach(t => parts.push(`move ${gbp(t.amount)} from ${p.goalChanges.find(g => g.goalId === t.fromGoalId)?.name}`));
  const moved = p.goalChanges.filter(g => g.targetFrom && g.targetTo !== g.targetFrom).map(g => `${g.name} moves to ${g.targetTo ? shortDate(g.targetTo) : 'beyond three years'}`);
  return `${parts.length ? 'This would ' + parts.join(', ') + '.' : 'No changes are needed.'}${moved.length ? ' ' + moved.join('. ') + '.' : ''}`;
};

/** @returns {string} Plain-English summary of a plan */
export const explainPlan = p => templated(p);
