/**
 * modules/planner-ui.js
 * The Savings Planner screens and the dashboard "Upcoming costs" card. Every
 * sentence is a template filled from planner.js. Nothing leaves the device.
 */

import { state } from './state.js';
import { $, esc, toast, sanitise } from './utils.js';
import * as store from './secure-store.js';
import * as S from './savings.js';
import { saveGoal, goalBalance } from './goals.js';
import { openSheet, closeSheet, undoToast } from './savings-ui.js';
import * as P from './planner.js';
import * as D from './planner-data.js';
import { understand, readAmount, readDate } from './planner-chat.js';

const { gbp, shortDate } = P;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const go = path => import('./router.js').then(m => m.navigate(path));
const STATUS = { covered: ['on-track', 'Covered'], tight: ['behind', 'Tight'], shortfall: ['overdue', 'Shortfall'] };
const chip = s => `<span class="goal-status goal-${STATUS[s][0]}">${STATUS[s][1]}</span>`;
const monthName = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
const disclaimer = '<p class="ps-small">This is guidance based on your own figures, not regulated financial advice. Planning is calculated on your device.</p>';
const helpLink = '<p class="ps-small">Free, impartial help is available from <a href="https://www.moneyhelper.org.uk/" target="_blank" rel="noopener">MoneyHelper</a>.</p>';

let chat = []; // the conversation on screen, not stored
let asking = null; // a cost still missing details
let chips = null; // replies suggested by the last answer
let lastCost = null; // what "use Trading 212 instead" refers to

const say = (text, from = 'app') => chat.push({ from, text });

// ── Keeping data ─────────────────────────────────────────────────────────────
function snapshot() {
  const goals = JSON.stringify(state.savingsGoals);
  const adjustments = JSON.stringify(store.readPrivate('potAdjustments')?.items || []);
  const planner = JSON.stringify(D.readPlanner());
  return async () => {
    const old = JSON.parse(goals);
    for (const id of Object.keys(old)) {
      if (JSON.stringify(old[id]) !== JSON.stringify(state.savingsGoals[id])) { state.savingsGoals[id] = old[id]; await saveGoal(old[id].potName, old[id]); }
    }
    await store.writePrivate('potAdjustments', { items: JSON.parse(adjustments) });
    await D.writePlanner(JSON.parse(planner));
    refresh();
    toast('Undone');
  };
}

function refresh() {
  if ($('planner-screen')?.style.display === 'block') {
    location.pathname.includes('/savings/plan/') ? showPlan(location.pathname.split('/').pop()) : showPlanner();
  }
  if ($('dashboard-screen')?.style.display === 'block') renderUpcoming();
}

// ── Adding and changing costs ────────────────────────────────────────────────
export function expenseSheet({ id = null, goalId = '' } = {}) {
  const existing = D.readPlanner().expenses.find(e => e.id === id);
  const goals = D.activeGoals();
  const chosen = existing?.fundingGoalId ?? (goalId || goals[0]?.id || '');
  openSheet(existing ? `Update ${existing.name}` : 'Add a planned cost', `<form id="cost-form" novalidate>
    <div class="field"><label for="cost-name">What is it?</label><input id="cost-name" class="input-field" maxlength="40" value="${esc(existing?.name || '')}" placeholder="e.g. MOT, summer holiday"></div>
    <div class="field"><label for="cost-category">Type</label><select id="cost-category" class="input-field">${P.CATEGORIES.map(([v, t]) => `<option value="${v}"${v === existing?.category ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="field"><label for="cost-amount">Amount (£)</label><input id="cost-amount" class="input-field" inputmode="decimal" value="${existing ? existing.amount.toFixed(2) : ''}"></div>
    <div class="field"><label for="cost-date">Needed by</label><input id="cost-date" class="input-field" type="date" min="${D.today()}" value="${existing?.date || ''}"></div>
    <div class="field"><label for="cost-goal">Pay for it from</label><select id="cost-goal" class="input-field"><option value="">No savings goal</option>${goals.map(g => `<option value="${esc(g.id)}"${g.id === chosen ? ' selected' : ''}>${esc(g.goalName || g.potName)}</option>`).join('')}</select></div>
    <label class="sv-choice"><input type="checkbox" id="cost-flexible"${existing?.flexible === false ? '' : ' checked'}><span>The date could move if needed</span></label>
    <p class="ps-small">Don't include registration numbers or other identifying details.</p>
    <p class="sv-error" id="cost-error" role="alert"></p>
    <button class="btn btn-primary ps-wide">Save</button></form>`);
  $('cost-form').addEventListener('submit', async e => {
    e.preventDefault();
    const name = sanitise($('cost-name').value).slice(0, 40), amount = S.parseAmount($('cost-amount').value), date = $('cost-date').value;
    if (!name || !amount || !date) { $('cost-error').textContent = 'Enter a name, an amount and a date.'; return; }
    if (date < D.today() && !existing) { $('cost-error').textContent = 'Choose today or a later date.'; return; }
    const now = Date.now();
    const item = {
      id: existing?.id || newId(), name, category: $('cost-category').value, amount, estimatedAmount: existing?.estimatedAmount ?? amount, date,
      flexible: $('cost-flexible').checked, fundingGoalId: $('cost-goal').value || null, status: 'upcoming', createdAt: existing?.createdAt || now, updatedAt: now,
    };
    const planner = D.readPlanner();
    await D.writePlanner({ expenses: existing ? planner.expenses.map(x => (x.id === item.id ? item : x)) : [...planner.expenses, item] });
    closeSheet();
    say(existing ? `${name} is now ${gbp(amount)}.` : `Add ${name}, ${gbp(amount)}.`, 'you');
    reply(item.id);
    if ($('planner-screen')?.style.display !== 'block') go('/savings/plan');
    else showPlanner();
  });
}

// "It cost more than expected": choose the cost, then change the amount.
function costMore() {
  const list = D.readPlanner().expenses.filter(e => e.status === 'upcoming');
  if (!list.length) { say('There are no upcoming costs yet. Add one first.'); return showPlanner(); }
  if (list.length === 1) return expenseSheet({ id: list[0].id });
  openSheet('Which cost changed?', list.map(e => `<button type="button" class="btn btn-outline ps-wide" data-cost="${esc(e.id)}">${esc(e.name)} (${gbp(e.amount)})</button>`).join(''))
    .querySelectorAll('[data-cost]').forEach(b => b.addEventListener('click', () => expenseSheet({ id: b.dataset.cost })));
}

// ── Replies ──────────────────────────────────────────────────────────────────
function reply(expenseId) {
  const result = P.plan(D.plannerInput());
  const c = result.coverage.find(x => x.expense.id === expenseId);
  if (!c) return;
  const e = c.expense;
  if (!c.shortfall) {
    const hit = P.goalImpact(D.plannerInput()).find(i => i.goalId === e.fundingGoalId);
    say(`${e.name} is covered. ${c.goal.name} will have ${gbp(c.available)} by ${shortDate(e.date)}${c.status === 'tight' ? ', with little to spare' : ''}.`);
    if (hit && (hit.gap || hit.reachedAfter !== hit.reachedWithout)) say(impactText(hit));
    return;
  }
  const have = c.goal ? `${c.goal.name} has ${gbp(c.balanceNow)}${c.available !== c.balanceNow ? ` and will have ${gbp(c.available)} by then` : ''}` : 'No savings goal is set aside for it';
  const ways = result.plans.length;
  say(`Your ${e.name} is ${gbp(e.amount)}. ${have}, so you're ${gbp(c.shortfall)} short by ${shortDate(e.date)}. ${ways ? `Here ${ways === 1 ? 'is one way' : `are ${ways} ways`} to cover it.` : 'I can\'t find a way to cover all of it from your current figures, so here is what would help.'}`);
}

// A plain sentence about what the costs do to one goal's target.
function impactText(i) {
  const later = i.reachedAfter ? `you'd reach ${gbp(i.target)} around ${shortDate(i.reachedAfter)}` : `${gbp(i.target)} is more than three years away at this rate`;
  if (!i.targetDate) return `Paying from ${i.name} takes ${gbp(i.spend)} out of it, so ${later}. Add a target date to the goal to see what you'd need each month.`;
  if (!i.gap) return `${i.name} still reaches ${gbp(i.target)} by ${shortDate(i.targetDate)}, even after paying ${gbp(i.spend)}.`;
  const already = i.without < i.target ? `Without this you're already on course for ${gbp(i.without)}. ` : '';
  return `But your ${i.name} goal is ${gbp(i.target)} by ${shortDate(i.targetDate)}. ${already}After paying ${gbp(i.spend)} you'd have ${gbp(i.after)}, which is ${gbp(i.gap)} short. To stay on track you'd need about ${gbp(i.extraMonthly)} more a month, or ${later}.`;
}

function goalsAnswer() {
  const input = D.plannerInput(), result = P.plan(input), impacts = P.goalImpact(input);
  if (!result.short) {
    if (!impacts.length) return say('Your upcoming costs are covered, and none of them affects a goal target.');
    return impacts.forEach(i => say(impactText(i)));
  }
  if (!result.plans.length) return say('No plan covers everything yet, so I can\'t show new goal dates.');
  result.plans.forEach(p => say(`${p.name}: ${p.goalChanges.map(g => `${g.name} ${!g.targetFrom ? 'has no projected finish' : g.targetTo === g.targetFrom ? 'stays on course for ' + monthName(g.targetFrom) : `moves from ${monthName(g.targetFrom)} to ${g.targetTo ? monthName(g.targetTo) : 'beyond three years'}`}`).join('; ') || 'no goals change'}.`));
}

// ── Typed conversation ───────────────────────────────────────────────────────
// What is typed is understood on the device and only held in this conversation.
const live = () => D.readPlanner().expenses.filter(e => e.status === 'upcoming');

function helpText() {
  say('You can type things like "I need £450 for an MOT in March", "the MOT is now £600", "what if I save £100 a month into my goal?" or "how much spare money do I have?"');
}

// Asks for whatever is still missing, one thing at a time, then saves the cost.
async function continueDraft() {
  const d = asking, goals = D.activeGoals();
  chips = [];
  if (!d.name) { d.want = 'name'; return say('What is it for?'); }
  if (!d.amount) { d.want = 'amount'; return say(`Roughly how much will ${d.name.toLowerCase() === 'mot' ? 'the MOT' : 'it'} cost?`); }
  if (!d.date) {
    d.want = 'date';
    chips = ['Next month', 'In 3 months', 'In 6 months', 'End of year'];
    return say('When do you need the money by?');
  }
  if (d.goalId === undefined) {
    if (goals.length > 1) {
      d.want = 'goal';
      chips = [...goals.map(g => g.goalName || g.potName), 'No savings goal'];
      return say('Which savings should pay for it?');
    }
    d.goalId = goals[0]?.id || null;
  }
  asking = null;
  const now = Date.now();
  const item = { id: newId(), name: sanitise(d.name).slice(0, 40), category: d.category, amount: d.amount, estimatedAmount: d.amount, date: d.date, flexible: true, fundingGoalId: d.goalId, status: 'upcoming', createdAt: now, updatedAt: now };
  await D.writePlanner({ expenses: [...D.readPlanner().expenses, item] });
  lastCost = item.id;
  reply(item.id);
  suggest();
}

// Replies worth offering, based on where things stand now.
function suggest() {
  const input = D.plannerInput(), result = P.plan(input);
  const behind = P.goalImpact(input).find(i => i.gap > 0);
  chips = [];
  if (result.short) chips.push('What can I do?');
  // Only offer an amount the spare money can actually cover.
  const extra = Math.min(behind?.extraMonthly || 0, Math.floor(result.free.value / 5) * 5);
  if (extra) chips.push(`What if I save £${extra} a month into ${behind.name}?`);
  const funded = live().find(e => e.id === lastCost);
  if (funded && result.short) chips.push(...D.activeGoals().filter(g => g.id !== funded.fundingGoalId).slice(0, 2).map(g => `Use ${g.goalName || g.potName} instead`));
  if (live().length) chips.push('What happens to my goals?', 'How much spare money do I have?');
}

async function changeCost(expense, { amount, date }) {
  const patch = { ...(amount ? { amount } : {}), ...(date ? { date } : {}), updatedAt: Date.now(), reminded: false };
  await D.writePlanner({ expenses: D.readPlanner().expenses.map(e => (e.id === expense.id ? { ...e, ...patch } : e)) });
  lastCost = expense.id;
  say(`Updated: ${expense.name} is ${gbp(amount || expense.amount)} by ${shortDate(date || expense.date)}.`);
  reply(expense.id);
  suggest();
}

function whatIf(extra, goalId) {
  const input = D.plannerInput();
  const goal = input.goals.find(g => g.id === goalId) || input.goals.find(g => P.goalImpact(input).some(i => i.goalId === g.id && i.gap)) || input.goals[0];
  if (!goal) return say('Add a savings goal first, then I can show what saving more would do.');
  if (!extra) return say(`How much a month would you add to ${goal.name}? For example, "what if I save £100 a month".`);
  const spend = live().filter(e => e.fundingGoalId === goal.id).reduce((t, e) => t + e.amount, 0);
  const reach = monthlyTotal => {
    let value = goal.balance - spend, i = 0;
    const ahead = input.paydays.filter(d => d > input.today);
    for (; i < ahead.length; i++) { value += monthlyTotal + (goal.extra?.[i] || 0); if (value >= goal.target) return ahead[i]; }
    return null;
  };
  const before = reach(goal.monthly), after = reach(goal.monthly + extra), spare = P.conservativeFree(input.freeHistory, input.buffer).value;
  say(`Adding ${gbp(extra)} a month, ${goal.name} would reach ${gbp(goal.target)} ${after ? 'around ' + shortDate(after) : 'in more than three years'}${before && after ? `, instead of ${shortDate(before)}` : ''}${spend ? `, after paying ${gbp(spend)} of planned costs` : ''}. ${extra <= spare ? `That fits within your ${gbp(spare)} of spare money.` : `That's more than your ${gbp(spare)} of spare money a month.`}`);
  chips = extra <= spare ? [{ label: `Set up ${gbp(extra)} a month`, goalId: goal.id, extra }] : [`What if I save £${Math.floor(spare / 5) * 5} a month into ${goal.name}?`];
}

async function answer(text) {
  say(text, 'you');
  const goals = D.activeGoals().map(g => ({ id: g.id, name: g.goalName || g.potName }));
  const found = understand(text, { today: D.today(), goals, expenses: live() });
  chips = null;

  if (asking) {
    const d = asking;
    if (/^\s*(cancel|never ?mind|stop)\b/i.test(text)) { asking = null; return say('No problem, I\'ve dropped that.'); }
    if (['whatif', 'spare', 'goals', 'help'].includes(found.intent)) asking = null; // a different question
    else {
      if (d.want === 'name') { d.name = found.name || text.trim().slice(0, 40); d.category = found.category; }
      if (d.want === 'amount') d.amount = readAmount(text) || d.amount;
      if (d.want === 'date') d.date = readDate(text, D.today()).date || d.date;
      if (d.want === 'goal') d.goalId = /no (savings )?goal|none/i.test(text) ? null : found.goalId ?? undefined;
      if (d.date && d.date < D.today()) { d.date = null; say('That date has passed.'); }
      return continueDraft();
    }
  }

  // Naming a goal on its own, or "use X instead", moves the last cost to it.
  const recent = live().find(e => e.id === (found.expenseId || lastCost));
  if (recent && found.goalId && !found.amount && !found.date && (found.intent === 'unknown' || /\b(instead|use|from|switch)\b/i.test(text))) {
    await D.writePlanner({ expenses: D.readPlanner().expenses.map(e => (e.id === recent.id ? { ...e, fundingGoalId: found.goalId, updatedAt: Date.now() } : e)) });
    lastCost = recent.id;
    say(`OK, ${recent.name} will come from ${goals.find(g => g.id === found.goalId).name}.`);
    reply(recent.id);
    return suggest();
  }

  const expense = live().find(e => e.id === found.expenseId) || live().find(e => e.id === lastCost) || (live().length === 1 ? live()[0] : null);
  if (found.intent === 'add') {
    asking = { name: found.name, category: found.category, amount: found.amount, date: found.date && found.date >= D.today() ? found.date : null, goalId: found.goalId ?? undefined };
    return continueDraft();
  }
  if (found.intent === 'update') {
    if (!expense) { say(live().length ? 'Which cost do you mean? Say its name, for example "the MOT is now £600".' : 'There\'s no upcoming cost to change yet.'); return; }
    return changeCost(expense, found);
  }
  if (found.intent === 'whatif') return whatIf(found.amount, found.goalId);
  if (found.intent === 'cancel') return expense ? cancel(expense.id) : say('Which cost should I cancel?');
  if (found.intent === 'spare') {
    const f = P.plan(D.plannerInput()).free;
    say(`I plan with ${gbp(f.value)} of spare money a month. Your last three months averaged ${gbp(f.three)} and your last six ${gbp(f.six)}.`);
    return suggest();
  }
  if (found.intent === 'goals') { goalsAnswer(); return suggest(); }
  if (found.intent === 'options') {
    if (expense) reply(expense.id);
    const r = P.plan(D.plannerInput());
    say(!live().length ? 'Tell me about a cost first, such as "£300 for tyres in April".' : !r.short ? 'Everything coming up is covered, so there\'s nothing you need to change.' : r.plans.length ? r.plans.map(p => `${p.name}: ${P.explainPlan(p)}`).join('\n') : 'No plan covers it all yet. See what would help below.');
    return suggest();
  }
  helpText();
  chips = ['How much spare money do I have?', 'What happens to my goals?'];
}

// ── Planner screen ───────────────────────────────────────────────────────────
function spark(change) {
  const all = [...change.before, ...change.after], max = Math.max(1, ...all);
  const path = list => list.map((v, i) => `${i ? 'L' : 'M'}${(i / (list.length - 1) * 200).toFixed(1)},${(56 - v / max * 52).toFixed(1)}`).join('');
  return `<figure class="pl-spark"><figcaption>${esc(change.name)}</figcaption>
    <svg viewBox="0 0 200 60" preserveAspectRatio="none" role="img" aria-label="${esc(change.name)} over 12 months: ${gbp(change.before[11])} before, ${gbp(change.after[11])} after">
    <path d="${path(change.before)}" class="before"/><path d="${path(change.after)}" class="after"/></svg></figure>`;
}

const planCard = p => `<button type="button" class="card pl-plan" data-plan="${p.id}">
  <span class="pl-head"><strong>${p.name}</strong><span class="pl-risk pl-${p.risk}">${p.risk} risk</span></span>
  <span class="pl-text">${esc(P.explainPlan(p))}</span>
  ${p.goalChanges.map(spark).join('')}
  <span class="pl-more">See the detail →</span></button>`;

function alternativesCard(a) {
  return `<div class="card"><h2>What would help</h2><ul class="pl-list">
    <li><strong>Part-fund it:</strong> your figures can cover about ${gbp(a.canCover)}, leaving ${gbp(a.stillShort)} to find.</li>
    <li><strong>Move the date:</strong> ${a.laterDate ? `${esc(a.name)} works if it moves to about ${shortDate(a.laterDate)}.` : 'moving it within two years isn\'t enough on its own.'}</li>
    <li><strong>Reduce the amount:</strong> about ${gbp(a.reducedAmount)} would fit.</li>
    <li>You could also consider paying later or in instalments. Check any fees or interest first.</li></ul>
    <details><summary>Show working</summary><ol class="pl-list">${a.working.map(w => `<li>${esc(w)}</li>`).join('')}</ol></details>${helpLink}</div>`;
}

export function showPlanner() {
  const root = $('planner-content');
  if (!root) return;
  document.title = 'Savings Planner - PayUnite';
  const input = D.plannerInput(), result = P.plan(input), planner = D.readPlanner();
  if (!chat.length) say(planner.expenses.some(e => e.status === 'upcoming') ? 'Here\'s how your upcoming costs look.' : 'Hi. Tell me about a cost that\'s coming up, such as an MOT, a repair or a holiday, and I\'ll show how to cover it.');
  const free = result.free;
  const rows = result.coverage.map(c => `<li class="pl-cost" data-id="${esc(c.expense.id)}">
    <span class="pl-head"><strong>${esc(c.expense.name)}</strong>${chip(c.status)}</span>
    <span class="ps-small">${gbp(c.expense.amount)} by ${shortDate(c.expense.date)}${c.goal ? ' from ' + esc(c.goal.name) : ''}${c.shortfall ? ` · ${gbp(c.shortfall)} short` : ''}</span>
    <span class="pl-btns"><button type="button" class="btn btn-sm btn-outline" data-act="more">Cost changed</button>
      <button type="button" class="btn btn-sm btn-outline" data-act="paid">Record payment</button>
      <button type="button" class="btn btn-sm btn-outline" data-act="cancel">Cancel</button></span></li>`).join('');

  const spare = result.free.value;
  const behind = P.goalImpact(input).filter(i => i.gap > 0);
  const impactCards = behind.map(i => `<div class="card" data-goal="${esc(i.goalId)}"><h2>Your ${esc(i.name)} goal</h2>
    <p class="pl-text">${esc(impactText(i).replace(/^But your/, 'Your'))}</p>
    ${i.extraMonthly ? `<p class="ps-small">${i.extraMonthly <= spare ? `${gbp(i.extraMonthly)} a month fits within your ${gbp(spare)} of spare money.` : `That's more than your ${gbp(spare)} of spare money a month, so a later date may be more realistic.`}</p>` : ''}
    <div class="pl-btns">${i.extraMonthly && i.extraMonthly <= spare ? `<button type="button" class="btn btn-primary" data-act="keep">Save ${gbp(i.extraMonthly)} more a month</button>` : ''}
      ${i.reachedAfter ? `<button type="button" class="btn btn-outline" data-act="shift">Move target to ${shortDate(i.reachedAfter)}</button>` : ''}</div></div>`).join('');

  root.innerHTML = `<h1 class="screen-title">Savings Planner</h1>
    <div class="card pl-chat" aria-live="polite">${chat.slice(-8).map(m => `<p class="pl-msg pl-${m.from}">${esc(m.text)}</p>`).join('')}
      <div class="pl-chips">${chips?.length
    ? chips.map((c, i) => `<button type="button" class="btn btn-sm btn-outline" data-chip="${i}">${esc(c.label || c)}</button>`).join('')
    : [['add', 'Add an expense'], ['changed', 'It cost more than expected'], ['options', 'Show my options'], ['goals', 'What happens to my goals?']]
      .map(([a, t]) => `<button type="button" class="btn btn-sm btn-outline" data-act="${a}">${t}</button>`).join('')}</div>
      <form id="pl-say" class="pl-say"><input id="pl-text" class="input-field" maxlength="200" autocomplete="off" enterkeyhint="send" placeholder="Type, e.g. £300 for tyres in April" aria-label="Message the planner"><button class="btn btn-primary" aria-label="Send"><i class="ti ti-send"></i></button></form></div>
    ${result.plans.length ? `<div class="pl-grid">${result.plans.map(planCard).join('')}</div>` : ''}
    ${result.alternatives ? alternativesCard(result.alternatives) : ''}
    ${impactCards}
    ${rows ? `<div class="card"><h2>Upcoming costs</h2><ul class="pl-list pl-costs">${rows}</ul></div>` : ''}
    <div class="card"><h2>Your spare money</h2>
      <p class="ps-small">I plan with ${gbp(free.value)} a month, a careful figure: the lower of your 6-month average (${gbp(free.six)}) and 90% of your 3-month average (${gbp(free.three)}), less your buffer.</p>
      <label for="pl-buffer" class="ps-small">Always keep at least this much spare each month (£)</label>
      <input id="pl-buffer" class="input-field" inputmode="decimal" value="${planner.buffer || ''}" placeholder="0">
      ${P.persistentlyNegative(input.freeHistory) ? '<p class="ps-small">Your recent months have ended short.</p>' + helpLink : ''}</div>
    ${disclaimer}`;

  const talk = async text => {
    await answer(text);
    showPlanner();
    $('pl-text')?.focus({ preventScroll: true });
  };
  $('pl-say').addEventListener('submit', e => {
    e.preventDefault();
    const text = $('pl-text').value.trim();
    if (text) talk(text);
  });
  $('pl-buffer').addEventListener('change', async e => {
    const value = e.target.value.trim() === '' ? 0 : S.parseAmount(e.target.value);
    if (value === null && e.target.value !== '0') return toast('Enter an amount');
    await D.writePlanner({ buffer: value || 0 });
    showPlanner();
  });
  root.onclick = e => {
    const chip = chips?.[e.target.closest('[data-chip]')?.dataset.chip];
    if (chip) {
      if (typeof chip === 'string') return talk(chip);
      // Offered after a "what if": line the extra saving up for next month onwards.
      const goal = P.goalImpact(D.plannerInput()).find(i => i.goalId === chip.goalId);
      const name = state.savingsGoals[chip.goalId]?.goalName || state.savingsGoals[chip.goalId]?.potName;
      return keepOnTrack({ goalId: chip.goalId, name, extraMonthly: chip.extra, monthsLeft: goal?.monthsLeft || 12 });
    }
    const planId = e.target.closest('[data-plan]')?.dataset.plan;
    if (planId) return go('/savings/plan/' + planId);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const behindGoal = behind.find(i => i.goalId === e.target.closest('[data-goal]')?.dataset.goal);
    if (act === 'keep') return keepOnTrack(behindGoal);
    if (act === 'shift') return shiftTarget(behindGoal);
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (act === 'add') expenseSheet();
    else if (act === 'changed') costMore();
    else if (act === 'more') expenseSheet({ id });
    else if (act === 'paid') paymentSheet(id);
    else if (act === 'cancel') cancel(id);
    else if (act === 'options') {
      say('Show my options', 'you');
      const r = P.plan(D.plannerInput());
      say(!r.short ? 'Everything coming up is covered, so there\'s nothing to change.' : r.plans.length ? `You're ${gbp(r.short)} short overall. ${r.plans.map(p => p.name).join(', ')}: tap a plan below to compare.` : 'No plan covers it all. See what would help below.');
      showPlanner();
    } else if (act === 'goals') { say('What happens to my goals?', 'you'); goalsAnswer(); showPlanner(); }
  };
}

// Queues the extra saving as next-month pot changes, reviewed on New Month.
async function keepOnTrack(i) {
  if (!confirm(`Add ${gbp(i.extraMonthly)} a month to your ${i.name} pot for ${i.monthsLeft} months? You'll review it on New Month.`)) return;
  const undo = snapshot();
  const schedule = Array(i.monthsLeft).fill(i.extraMonthly);
  const item = { id: newId(), goalId: i.goalId, potName: null, amount: schedule[0], schedule, mode: 'one-off', planName: `Keep ${i.name} on track`, sourceTransactionId: null, transferId: null, createdAt: Date.now(), acknowledged: false, appliedToMonthId: null };
  await store.writePrivate('potAdjustments', { items: [...(store.readPrivate('potAdjustments')?.items || []), item] });
  say(`Done. ${gbp(i.extraMonthly)} a month is lined up for ${i.name}.`);
  chips = null;
  refresh();
  undoToast('Extra saving lined up', undo);
}

async function shiftTarget(i) {
  const goal = state.savingsGoals[i.goalId];
  if (!goal || !confirm(`Change the ${i.name} target date to ${shortDate(i.reachedAfter)}?`)) return;
  const undo = snapshot();
  goal.targetDate = i.reachedAfter;
  await saveGoal(goal.potName, goal);
  say(`${i.name} now aims for ${shortDate(i.reachedAfter)}.`);
  refresh();
  undoToast('Target date moved', undo);
}

async function cancel(id) {
  const planner = D.readPlanner(), e = planner.expenses.find(x => x.id === id);
  if (!e || !confirm(`Cancel ${e.name}?`)) return;
  const undo = snapshot();
  await D.writePlanner({ expenses: planner.expenses.map(x => (x.id === id ? { ...x, status: 'cancelled', updatedAt: Date.now() } : x)) });
  refresh();
  undoToast(`${e.name} cancelled`, undo);
}

function paymentSheet(id) {
  const e = D.readPlanner().expenses.find(x => x.id === id);
  if (!e) return;
  openSheet(`Record payment: ${e.name}`, `<form id="pay-form" novalidate>
    <div class="field"><label for="pay-amount">Amount taken from savings (£)</label><input id="pay-amount" class="input-field" inputmode="decimal"></div>
    <div class="field"><label for="pay-goal">From</label><select id="pay-goal" class="input-field">${D.activeGoals().map(g => `<option value="${esc(g.id)}"${g.id === e.fundingGoalId ? ' selected' : ''}>${esc(g.goalName || g.potName)} (${gbp(goalBalance(g))})</option>`).join('')}<option value="">Not from savings</option></select></div>
    <p class="sv-error" id="pay-error" role="alert"></p><button class="btn btn-primary ps-wide">Mark as paid</button></form>`);
  const fill = () => { const g = state.savingsGoals[$('pay-goal').value]; $('pay-amount').value = g ? Math.min(e.amount, goalBalance(g)).toFixed(2) : '0'; };
  $('pay-goal').addEventListener('change', fill);
  fill();
  $('pay-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const goal = state.savingsGoals[$('pay-goal').value], amount = goal ? S.parseAmount($('pay-amount').value) : null;
    if (goal && amount) {
      const error = S.checkOutflow(goal, state.financeHistory, amount, D.today(), D.today());
      if (error) { $('pay-error').textContent = error; return; }
    }
    const undo = snapshot();
    if (goal && amount) {
      goal.transactions = [...(goal.transactions || []), { id: newId(), date: D.today(), amount, type: 'withdrawal', note: e.name, linkedGoalId: null, transferId: null, createdAt: Date.now() }];
      await saveGoal(goal.potName, goal);
    }
    const planner = D.readPlanner();
    await D.writePlanner({ expenses: planner.expenses.map(x => (x.id === id ? { ...x, status: 'paid', updatedAt: Date.now() } : x)) });
    closeSheet();
    say(`${e.name} is paid. Nice one for planning ahead.`);
    refresh();
    undoToast('Payment recorded', undo);
  });
}

// ── Plan detail and applying ─────────────────────────────────────────────────
export function showPlan(planId) {
  const root = $('planner-content');
  if (!root) return;
  document.title = 'Plan - PayUnite';
  const p = P.plan(D.plannerInput()).plans.find(x => x.id === planId);
  if (!p) return go('/savings/plan');
  const dates = p.freeByMonth.map(m => m.date);
  const head = `<tr><th></th>${dates.map(d => `<th>${monthName(d)}</th>`).join('')}</tr>`;
  const line = (label, values, signed) => `<tr><th scope="row">${esc(label)}</th>${values.map(v => `<td>${signed && v > 0 ? '+' : ''}${signed && !v ? '–' : gbp(v)}</td>`).join('')}</tr>`;
  root.innerHTML = `<button type="button" class="btn btn-sm btn-outline" data-act="back">← All options</button>
    <h1 class="screen-title">${p.name}</h1>
    <div class="card"><p>${esc(P.explainPlan(p))}</p><p class="ps-small"><span class="pl-risk pl-${p.risk}">${p.risk} risk</span> based on how much of your spare money it uses.</p></div>
    ${p.goalChanges.length ? `<div class="card"><h2>Before and after</h2>${p.goalChanges.map(spark).join('')}<p class="ps-small">Grey is today's path, green is with this plan.</p></div>` : ''}
    <div class="card"><h2>Month by month</h2><div class="table-wrap pl-table"><table>${head}
      ${p.goalChanges.map(g => line(g.name + ' change', g.monthly.slice(0, dates.length), true) + line(g.name + ' balance', g.after, false)).join('')}
      ${p.potChanges.map(c => line(c.name + ' pot', c.monthly.map(v => -v), true)).join('')}
      ${line('Spare money left', p.freeByMonth.map(m => m.value), false)}</table></div>
      ${p.transfers.length ? `<p class="ps-small">Moved now: ${p.transfers.map(t => `${gbp(t.amount)} from ${esc(p.goalChanges.find(g => g.goalId === t.fromGoalId)?.name || '')}`).join(', ')}.</p>` : ''}</div>
    <div class="card"><details><summary>Show working</summary><ol class="pl-list">${p.working.map(w => `<li>${esc(w)}</li>`).join('')}</ol>
      <h3>Assumptions</h3><ul class="pl-list">${p.assumptions.map(a => `<li>${esc(a)}</li>`).join('')}</ul></details></div>
    <button type="button" class="btn btn-primary ps-wide" data-act="apply">Apply plan</button>
    ${disclaimer}`;
  root.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') go('/savings/plan');
    else if (act === 'apply') preview(p);
  };
}

// Turns a plan into next-month pot changes, transfers and new target dates.
function changesFor(p) {
  const planName = p.expenses.filter(e => e.shortfall > 0).map(e => e.name).join(' and ');
  const series = (goalId, potName, amounts) => {
    let last = amounts.length;
    while (last && !amounts[last - 1]) last--;
    if (!last) return null;
    const schedule = amounts.slice(0, last);
    return { id: newId(), goalId, potName, amount: schedule[0], schedule, mode: 'one-off', planName, sourceTransactionId: null, transferId: null, createdAt: Date.now(), acknowledged: false, appliedToMonthId: null };
  };
  const adjustments = [
    ...p.goalChanges.map(g => series(g.goalId, null, g.monthly)),
    ...p.potChanges.map(c => series(null, c.name, c.monthly.map(v => -v))),
  ].filter(Boolean);
  const dates = p.goalChanges.map(g => {
    const goal = state.savingsGoals[g.goalId];
    return goal?.targetDate && g.targetTo && g.targetTo > goal.targetDate ? { goalId: g.goalId, name: g.name, from: goal.targetDate, to: g.targetTo } : null;
  }).filter(Boolean);
  return { planName, adjustments, dates };
}

function preview(p) {
  const { planName, adjustments, dates } = changesFor(p);
  const nameOf = id => p.goalChanges.find(g => g.goalId === id)?.name || '';
  const lines = [
    ...adjustments.map(a => `${a.potName || nameOf(a.goalId)} pot: ${a.schedule.filter(v => v).length} month(s) of changes, starting ${a.amount ? (a.amount > 0 ? '+' : '−') + gbp(Math.abs(a.amount)) : 'later'}. You'll review each one on New Month.`),
    ...p.transfers.map(t => `Record a move of ${gbp(t.amount)} from ${nameOf(t.fromGoalId)} to ${nameOf(t.toGoalId) || 'the cost'} today. Move the money at your bank too.`),
    ...dates.map(d => `${d.name} target date: ${shortDate(d.from)} to ${shortDate(d.to)}.`),
  ];
  openSheet(`Apply "${p.name}"?`, `<ul class="pl-list">${lines.map(l => `<li>${esc(l)}</li>`).join('') || '<li>No changes are needed.</li>'}</ul>
    <p class="ps-small">Your saved pots don't change until you save a month.</p>
    <button type="button" class="btn btn-primary ps-wide" id="pl-confirm">Apply plan</button>`);
  $('pl-confirm').addEventListener('click', async () => {
    $('pl-confirm').disabled = true;
    const undo = snapshot(), now = Date.now();
    await store.writePrivate('potAdjustments', { items: [...(store.readPrivate('potAdjustments')?.items || []), ...adjustments] });
    const touched = new Set([...p.goalChanges.map(g => g.goalId)]);
    for (const id of touched) {
      const goal = state.savingsGoals[id];
      if (!goal) continue;
      const moves = p.transfers.filter(t => t.fromGoalId === id || t.toGoalId === id);
      goal.transactions = [...(goal.transactions || []), ...moves.map(t => ({
        id: newId(), date: D.today(), amount: t.amount, type: t.fromGoalId === id ? 'transfer-out' : 'transfer-in', note: 'Plan: ' + planName,
        linkedGoalId: t.fromGoalId === id ? t.toGoalId : t.fromGoalId, transferId: 'plan_' + t.expenseId + '_' + t.fromGoalId + '_' + now, createdAt: now,
      }))];
      const date = dates.find(d => d.goalId === id);
      if (date) goal.targetDate = date.to;
      goal.planNotes = [...(goal.planNotes || []), { date: D.today(), text: 'Plan: ' + planName }];
      await saveGoal(goal.potName, goal);
    }
    const planner = D.readPlanner();
    await D.writePlanner({ plans: [...planner.plans, ...p.expenses.filter(e => e.shortfall > 0).map(e => ({ id: newId(), expenseId: e.id, strategy: p.strategy, changes: { adjustments: adjustments.map(a => a.id), dates }, createdAt: now, appliedAt: now }))] });
    closeSheet();
    say(`Done. "${p.name}" is set up for ${planName}. You'll check the pot changes when you add next month.`);
    go('/savings/plan');
    undoToast('Plan applied', undo);
  });
}

// ── Dashboard card ───────────────────────────────────────────────────────────
export function renderUpcoming() {
  const slot = $('upcoming-costs');
  if (!slot) return;
  const list = D.upcomingCosts(90);
  slot.innerHTML = `<div class="card pl-widget"><div class="pl-head"><h2>Upcoming costs</h2><button type="button" class="btn btn-sm btn-outline" data-act="add">Add</button></div>
    ${list.length ? `<ul class="pl-list">${list.map(c => `<li><button type="button" class="pl-row" data-act="open"><span>${esc(c.expense.name)}<small>${gbp(c.expense.amount)} by ${shortDate(c.expense.date)}</small></span>${chip(c.status)}</button></li>`).join('')}</ul>`
    : '<p class="ps-small">Nothing planned in the next 90 days. Add an MOT, a repair or a holiday to check you can cover it.</p>'}</div>`;
  slot.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'add') expenseSheet();
    else if (act === 'open') go('/savings/plan');
  };
  D.remindCosts().catch(() => {});
}
