/**
 * modules/savings.js
 * Balances, projections, movements and next-month pot changes. Pure functions
 * with no imports, so they run under Node. Dates are YYYY-MM-DD strings.
 *
 * A goal's balance is the figure the user last typed (`currentSaved`, as at
 * `baselineAt`) plus every payday contribution and transaction since then.
 */

export const COLOURS = ['#34d399', '#818cf8', '#f59e0b', '#38bdf8', '#f472b6', '#a3e635', '#fb7185', '#c084fc'];
export const ICONS = ['target', 'pig-money', 'plane', 'home', 'car', 'gift', 'school', 'heart', 'trending-up', 'shield'];
export const TYPES = ['deposit', 'withdrawal', 'transfer-in', 'transfer-out'];

export const round = n => Math.round(n * 100) / 100;
export const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sign = type => (type === 'withdrawal' || type === 'transfer-out' ? -1 : 1);

/**
 * @param {string|number} value - As typed
 * @returns {number|null} Positive, at most two decimal places
 */
export function parseAmount(value) {
  const s = String(value).trim().replace(/[£,]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n < 1000000 ? n : null;
}

/**
 * Adds the fields this version needs to a goal saved by an earlier one.
 * @returns {boolean} True when something was added and should be saved
 */
export function ensureGoal(goal, { now, index = 0, key }) {
  let changed = false;
  const fill = (name, value) => { if (goal[name] === undefined) { goal[name] = value; changed = true; } };
  fill('baselineAt', now);
  fill('transactions', []);
  fill('colour', COLOURS[index % COLOURS.length]);
  fill('icon', 'target');
  fill('order', index);
  fill('key', key);
  return changed;
}

// The month records holding a payday contribution to this goal's pot.
export function contributions(goal, history) {
  return history.map(h => {
    const amount = (h.pots || []).filter(p => p.name === goal.potName).reduce((a, p) => a + (Number(p.amount) || 0), 0);
    return { id: 'pay_' + h.id, date: h.payDate, amount: round(amount), type: 'payday', note: h.label || '', savedAt: h.id, monthId: h.id };
  }).filter(c => c.amount > 0 && c.date);
}

/**
 * Every movement on a goal, oldest first. `absorbed` marks ones already inside
 * the typed balance.
 */
export function events(goal, history) {
  const at = goal.baselineAt || 0, atDate = iso(new Date(at || 0));
  const paydays = contributions(goal, history).map(c => ({ ...c, delta: c.amount, absorbed: c.savedAt <= at && c.date <= atDate }));
  const manual = (goal.transactions || []).map(t => ({ ...t, delta: sign(t.type) * t.amount, absorbed: t.createdAt <= at && t.date <= atDate }));
  return [...paydays, ...manual].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || a.savedAt) - (b.createdAt || b.savedAt));
}

/** Balance at the end of a day, never below zero. */
export function balanceAt(goal, history, date, list = events(goal, history)) {
  let total = Number(goal.currentSaved) || 0;
  for (const e of list) {
    if (!e.absorbed && e.date <= date) total += e.delta;
    if (e.absorbed && e.date > date) total -= e.delta;
  }
  return Math.max(0, round(total));
}

/**
 * @returns {string} Why money cannot leave this goal on that date, or ''
 */
export function checkOutflow(goal, history, amount, date, today, ignoreIds = []) {
  const trimmed = { ...goal, transactions: (goal.transactions || []).filter(t => !ignoreIds.includes(t.id)) };
  const list = events(trimmed, history);
  const available = balanceAt(trimmed, history, today, list);
  const name = goal.goalName || goal.potName;
  const money = n => '£' + n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (amount > available) return `${name} only has ${money(available)} available.`;
  // The balance must also stay at zero or above on every later day.
  const later = [date, ...list.filter(e => e.date > date).map(e => e.date)];
  if (later.some(d => round(balanceAt(trimmed, history, d, list) - amount) < 0)) return `${name} would go below zero on a later date.`;
  return '';
}

/** @returns {string} Why a movement is invalid, or '' */
export function checkMovement({ from, to, amount, date }, history, today, ignoreIds = []) {
  if (!amount) return 'Enter a positive amount with no more than two decimal places.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Choose a date.';
  for (const g of [from, to].filter(Boolean)) {
    if (g.startDate && date < g.startDate) return `The date is before ${g.goalName || g.potName} was created.`;
  }
  if (from && to && from.id === to.id) return 'Choose two different goals.';
  return from ? checkOutflow(from, history, amount, date, today, ignoreIds) : '';
}

/**
 * Builds the transaction, or linked pair, for a movement.
 * @returns {Array<{goalId: string, tx: object}>}
 */
export function buildMovement({ kind, goalId, toId, amount, date, note }, { now, id }) {
  const base = { date, amount, note: note || '', createdAt: now };
  if (kind !== 'move') return [{ goalId, tx: { ...base, id: id(), type: kind, linkedGoalId: null, transferId: null } }];
  const transferId = id();
  return [
    { goalId, tx: { ...base, id: id(), type: 'transfer-out', linkedGoalId: toId, transferId } },
    { goalId: toId, tx: { ...base, id: id(), type: 'transfer-in', linkedGoalId: goalId, transferId } },
  ];
}

/** The transaction and, for a transfer, its other half. */
export function linked(goals, goalId, txId) {
  const tx = goals[goalId]?.transactions?.find(t => t.id === txId);
  if (!tx) return [];
  if (!tx.transferId) return [{ goalId, tx }];
  return Object.values(goals).flatMap(g => (g.transactions || []).filter(t => t.transferId === tx.transferId).map(t => ({ goalId: g.id, tx: t })));
}

// ── Monthly amounts and pot changes ──────────────────────────────────────────
/** An adjustment is pending until a saved month has used it. */
export const pending = (list, history) => (list || []).filter(a => (!a.appliedToMonthId || !history.some(h => h.id === a.appliedToMonthId))
  // A later step of a plan waits for the month before it to exist.
  && (!a.afterMonthId || history.some(h => h.id === a.afterMonthId)));

/** A month's pots without that month's one-off changes. */
export function regularPots(entry) {
  const once = entry?.oneOffAdjustments || [];
  return (entry?.pots || []).map(p => {
    const delta = once.filter(a => a.potName === p.name).reduce((s, a) => s + a.delta, 0);
    return { ...p, amount: Math.max(0, round((Number(p.amount) || 0) - delta)) };
  });
}

/** The amount usually paid into a goal each month, including ongoing changes not yet used. */
export function monthlyAmount(goal, history, adjustments = []) {
  const latest = history[0];
  const base = regularPots(latest).filter(p => p.name === goal.potName).reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const ongoing = pending(adjustments, history).filter(a => a.goalId === goal.id && a.mode === 'ongoing').reduce((s, a) => s + a.amount, 0);
  return Math.max(0, round(base + ongoing));
}

/**
 * Pots for the month being started: each pot's regular amount plus pending
 * changes. Safe to call again, since `adj` records what was already added.
 * @returns {{ pots: Array, problems: string[] }}
 */
export function applyAdjustments(pots, adjustments, goals) {
  const out = pots.map(p => {
    const { adj, ...rest } = p;
    return adj ? { ...rest, amount: round((Number(p.amount) || 0) - adj) } : rest;
  });
  const totals = {};
  adjustments.forEach(a => {
    const name = a.potName || goals[a.goalId]?.potName;
    if (name) totals[name] = round((totals[name] || 0) + a.amount);
  });
  const problems = [];
  Object.entries(totals).forEach(([name, delta]) => {
    let pot = out.find(p => p.name === name);
    if (!pot) out.push(pot = { name, amount: 0, account: '', target: '' });
    const next = round((Number(pot.amount) || 0) + delta);
    if (next < 0) { problems.push(`The ${name} pot cannot go below zero.`); return; }
    pot.amount = next;
    if (delta) pot.adj = delta;
  });
  return { pots: out, problems };
}

/**
 * The effect of a choice on next month, for the confirmation screen.
 * @param {Array<{goalId: string, amount: number}>} changes - Signed amounts
 */
export function previewChanges(changes, mode, goals, history, adjustments, freeMoney) {
  const problems = [];
  const lines = changes.map(c => {
    const goal = goals[c.goalId];
    const waiting = pending(adjustments, history).filter(a => a.goalId === c.goalId && a.mode === 'one-off').reduce((s, a) => s + a.amount, 0);
    const from = Math.max(0, round(monthlyAmount(goal, history, adjustments) + waiting));
    const to = round(from + c.amount);
    if (to < 0) problems.push(`The ${goal.potName} pot would go below zero (£${from.toFixed(2)} available).`);
    return { pot: goal.potName, from, to };
  });
  const total = round(changes.reduce((s, c) => s + c.amount, 0));
  return { lines, problems, freeFrom: freeMoney, freeTo: round(freeMoney - total), mode };
}

// ── Projection ───────────────────────────────────────────────────────────────
/**
 * Balance points from today onwards: future-dated transactions, saved months not
 * yet paid, then the monthly amount on each later pay day.
 * @param {(y: number, m: number) => string} payDate - Pay date of a month as ISO
 * @returns {Array<{date: string, value: number}>}
 */
export function projection(goal, history, { today, monthly, payDate, months = 120, extra = 0, until = '' }) {
  const list = events(goal, history);
  const target = Number(goal.targetAmount) || 0;
  const future = list.filter(e => !e.absorbed && e.date > today);
  const covered = new Set(history.map(h => `${h.year}-${h.month}`));
  const [y, m] = today.split('-').map(Number);
  let firstFree = true;
  if (!goal.paused) {
    for (let i = 0; i < months; i++) {
      const year = y + Math.floor((m - 1 + i) / 12), month = (m - 1 + i) % 12;
      const date = payDate(year, month);
      if (date <= today || covered.has(`${year}-${month}`)) continue;
      const delta = Math.max(0, monthly + (firstFree ? extra : 0));
      firstFree = false;
      if (delta) future.push({ date, delta });
    }
  }
  future.sort((a, b) => a.date.localeCompare(b.date));
  let value = balanceAt(goal, history, today, list);
  const points = [{ date: today, value }];
  for (const e of future) {
    value = Math.max(0, round(value + e.delta));
    points.push({ date: e.date, value });
    if (target && value >= target && (!until || e.date >= until)) break;
  }
  return points;
}

/** @returns {string|null} First date the target is met */
export const reachedOn = (points, target) => (target > 0 ? points.find(p => p.value >= target)?.date ?? null : null);

/** One confirmed balance per day, for the chart. */
export function daily(goal, history, from, to) {
  const list = events(goal, history);
  const out = [];
  for (let d = new Date(from + 'T12:00:00'); iso(d) <= to && out.length < 2000; d.setDate(d.getDate() + 1)) {
    const date = iso(d);
    out.push({ date, value: balanceAt(goal, history, date, list), events: list.filter(e => e.date === date) });
  }
  return out;
}

/** The first day each quarter of the target was reached. */
export function milestones(points, target) {
  if (!(target > 0)) return [];
  return [25, 50, 75, 100].map(pct => ({ pct, date: points.find(p => p.value >= target * pct / 100 - 0.001)?.date }))
    .filter(x => x.date);
}
