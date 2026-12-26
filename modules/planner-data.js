/**
 * modules/planner-data.js
 * Builds the planner's inputs from the decrypted data in memory, and stores
 * planned costs through secure-store.js.
 */

import { state } from './state.js';
import { getPD } from './payday.js';
import * as store from './secure-store.js';
import * as S from './savings.js';
import { goalBalance } from './goals.js';
import { coverage, gbp, shortDate } from './planner.js';

export const today = () => S.iso(new Date());

export function readPlanner() {
  const saved = store.readPrivate('planner') || {};
  return { expenses: saved.expenses || [], plans: saved.plans || [], buffer: Number(saved.buffer) || 0 };
}
export const writePlanner = patch => store.writePrivate('planner', patch);

export const activeGoals = () => Object.values(state.savingsGoals)
  .filter(g => (Number(g.targetAmount) || 0) > 0 && !g.archived).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

function paydays(count = 40) {
  const now = new Date();
  return Array.from({ length: count }, (_, i) => S.iso(getPD(now.getFullYear() + Math.floor((now.getMonth() + i) / 12), (now.getMonth() + i) % 12).payDate));
}

/** @param {{ expenses?: Array }} [override] */
export function plannerInput(override = {}) {
  const planner = readPlanner();
  const adjustments = store.readPrivate('potAdjustments')?.items || [];
  const waiting = S.pending(adjustments, state.financeHistory);
  // Month by month, the pot changes already waiting: one entry per later pay day.
  const later = list => list.reduce((out, a) => { (a.schedule || [a.amount]).forEach((v, i) => { out[i] = S.round((out[i] || 0) + v); }); return out; }, []);
  return {
    today: today(),
    committed: later(waiting).map(v => Math.max(0, v || 0)),
    paydays: paydays(),
    goals: activeGoals().map((g, i) => ({
      id: g.id, name: g.goalName || g.potName, order: g.order ?? i, paused: !!g.paused,
      balance: goalBalance(g),
      // Changes already waiting count towards what the goal will hold.
      extra: later(waiting.filter(x => x.goalId === g.id && x.mode === 'one-off')),
      monthly: S.monthlyAmount(g, state.financeHistory, adjustments),
      // Withdrawals and deposits you've already dated in the future.
      moves: (g.transactions || []).filter(t => t.date > today()).map(t => ({ date: t.date, amount: t.type === 'withdrawal' || t.type === 'transfer-out' ? -t.amount : t.amount, label: t.note || (t.type === 'withdrawal' ? 'Withdrawal' : 'Transfer') })),
      target: Number(g.targetAmount) || 0, targetDate: g.targetDate || '',
    })),
    pots: S.regularPots(state.financeHistory[0]),
    expenses: planner.expenses,
    freeHistory: state.financeHistory.map(h => Number(h.freeMoney) || 0),
    buffer: planner.buffer,
    ...override,
  };
}

/** Upcoming costs within a number of days, each with how it stands. */
export function upcomingCosts(days = 90) {
  const limit = S.iso(new Date(Date.now() + days * 86400000));
  return coverage(plannerInput()).filter(c => c.expense.date <= limit);
}

/** @returns {string[]} Names of costs that would be left short if this goal had less */
export function leftUncovered(goalId, amount) {
  const before = coverage(plannerInput());
  const input = plannerInput();
  const after = coverage({ ...input, goals: input.goals.map(g => (g.id === goalId ? { ...g, balance: Math.max(0, g.balance - amount) } : g)) });
  return after.filter((c, i) => c.shortfall > before[i].shortfall).map(c => c.expense.name);
}

/** Insights for costs due within 60 days that the funding goal can't cover. */
export function plannerInsights() {
  return upcomingCosts(60).filter(c => c.shortfall > 0).map(c => ({
    icon: 'ti-calendar-exclamation', type: 'warning', key: 'cost_' + c.expense.id + '_' + Math.round(c.shortfall),
    title: `${c.expense.name} isn't covered yet`,
    body: `You're ${gbp(c.shortfall)} short for ${shortDate(c.expense.date)}. Open the Savings Planner to see your options.`,
  }));
}

/** One notification, 30 days before a cost that isn't covered. */
export async function remindCosts() {
  const due = upcomingCosts(30).filter(c => c.shortfall > 0 && !c.expense.reminded);
  if (!due.length) return;
  const ids = due.map(c => c.expense.id);
  await writePlanner({ expenses: readPlanner().expenses.map(e => (ids.includes(e.id) ? { ...e, reminded: true } : e)) });
  const { addInboxItem } = await import('./inbox.js');
  for (const c of due) await addInboxItem('ti-calendar-exclamation', `${c.expense.name} is due ${shortDate(c.expense.date)}`, `${gbp(c.shortfall)} still to cover.`);
}
