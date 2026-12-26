/**
 * modules/savings-ui.js
 * Savings overview, goal detail, quick action sheets, and the review of pot
 * changes on New Month. All maths is in savings.js.
 */

import { state } from './state.js';
import { $, fmt, esc, toast, sanitise } from './utils.js';
import { getPD } from './payday.js';
import * as store from './secure-store.js';
import * as S from './savings.js';
import { saveGoal, removeGoal, plannedOut, plannedOutLine } from './goals.js';
import { loadChartJS } from './charts.js';
import { addInboxItem } from './inbox.js';

let currentKey = null;           // goal on screen
let range = 'All';
let showArchived = false;
const charts = {};

const today = () => S.iso(new Date());
const payDate = (y, m) => S.iso(getPD(y, m).payDate);
const goals = () => state.savingsGoals;
const list = () => Object.values(goals()).filter(g => (Number(g.targetAmount) || 0) > 0).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const name = g => g.goalName || g.potName;
const balance = g => S.balanceAt(g, state.financeHistory, today());
const readAdjustments = () => store.readPrivate('potAdjustments')?.items || [];
const saveAdjustments = items => store.writePrivate('potAdjustments', { items }).catch(() => toast('Could not save. Check your connection.'));
const waiting = () => S.pending(readAdjustments(), state.financeHistory);
const monthly = g => S.monthlyAmount(g, state.financeHistory, readAdjustments());
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const go = path => import('./router.js').then(m => m.navigate(path));
const stillMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const dayNum = date => Math.round(Date.parse(date + 'T00:00:00Z') / 86400000);
const fromNum = n => new Date(n * 86400000).toISOString().slice(0, 10);
const shortDate = date => date ? new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '–';
const addMonths = (date, n) => { const d = new Date(date + 'T12:00:00'); d.setMonth(d.getMonth() + n); return S.iso(d); };
const signed = n => (n < 0 ? '−' : '+') + fmt(n);
const TYPE_LABEL = { payday: 'Payday', deposit: 'Deposit', withdrawal: 'Withdrawal', 'transfer-in': 'Transfer in', 'transfer-out': 'Transfer out' };

const persist = g => saveGoal(g.potName, g);
const tomorrow = () => S.iso(new Date(Date.now() + 86400000));
const withPlanned = g => ({ ...g, transactions: [...(g.transactions || []), ...plannedOut(g.id).map((p, i) => ({ id: 'cost_' + i, type: 'withdrawal', amount: p.amount, date: p.date > today() ? p.date : tomorrow(), createdAt: Date.now(), note: p.label }))] });
const project = (g, amount = monthly(g), extra = {}) => S.projection(withPlanned(g), state.financeHistory, {
  today: today(), monthly: amount, payDate, until: plannedOut(g.id).map(p => p.date).pop() || '',
  extra: waiting().filter(a => a.goalId === g.id && a.mode === 'one-off').reduce((s, a) => s + a.amount, 0), ...extra,
});

function status(g) {
  const saved = balance(g), target = Number(g.targetAmount) || 0;
  if (saved >= target) return ['done', 'Complete'];
  if (g.paused) return ['overdue', 'Paused'];
  if (!g.targetDate) return ['on-track', 'On track'];
  if (g.targetDate < today()) return ['overdue', 'Overdue'];
  const reached = S.reachedOn(project(g), target);
  if (!reached || reached.slice(0, 7) > g.targetDate.slice(0, 7)) return ['behind', 'Behind schedule'];
  return reached.slice(0, 7) < g.targetDate.slice(0, 7) ? ['ahead', 'Ahead of schedule'] : ['on-track', 'On track'];
}

// ── Sheets, toasts, celebration ──────────────────────────────────────────────
export function openSheet(title, body) {
  closeSheet();
  const wrap = document.createElement('div');
  wrap.id = 'sheet';
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h3>${esc(title)}</h3><button type="button" class="sheet-x" aria-label="Close">×</button></div>${body}</div>`;
  wrap._opener = document.activeElement;
  document.body.appendChild(wrap);
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('.sheet-x')) closeSheet(); });
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
  (wrap.querySelector('input, select, textarea') || wrap.querySelector('button'))?.focus();
  return wrap;
}
export function closeSheet() {
  const el = $('sheet');
  if (!el) return;
  el.remove();
  el._opener?.focus?.();
}

export function undoToast(message, undo) {
  $('undo-toast')?.remove();
  const el = document.createElement('div');
  el.id = 'undo-toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(message)}</span><button type="button">Undo</button>`;
  document.body.appendChild(el);
  const timer = setTimeout(() => el.remove(), 7000);
  el.querySelector('button').addEventListener('click', () => { clearTimeout(timer); el.remove(); undo(); });
}

// Remembers goals and pot changes so the last action can be reversed.
function snapshot() {
  const before = JSON.stringify(goals()), adjustments = JSON.stringify(readAdjustments());
  return async () => {
    const old = JSON.parse(before);
    for (const id of Object.keys(old)) {
      if (JSON.stringify(old[id]) !== JSON.stringify(goals()[id])) { goals()[id] = old[id]; await persist(old[id]); }
    }
    await saveAdjustments(JSON.parse(adjustments));
    refresh();
    toast('Undone');
  };
}

async function celebrate() {
  for (const g of list()) {
    const complete = balance(g) >= Number(g.targetAmount);
    if (complete && !g.celebrated) {
      g.celebrated = true;
      await persist(g);
      if (!stillMotion()) import('./payday_modal.js').then(m => m.fireConfetti());
    }
  }
}

/** Redraws whichever savings view is open. */
function refresh() {
  if ($('savings-screen')?.style.display === 'block') currentKey ? showGoal(currentKey) : showOverview();
  import('./goals.js').then(m => m.renderSavingsGoals());
}

// ── Small graphics ───────────────────────────────────────────────────────────
function ring(pct, colour, icon) {
  const r = 24, c = 2 * Math.PI * r;
  return `<div class="ring" role="img" aria-label="${Math.round(pct)} percent complete">
    <svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="${r}" class="ring-bg"/><circle cx="30" cy="30" r="${r}" class="ring-fg" stroke="${colour}" stroke-dasharray="${(Math.min(100, pct) / 100 * c).toFixed(1)} ${c.toFixed(1)}"/></svg>
    <i class="ti ti-${icon}" style="color:${colour}"></i><span>${Math.round(pct)}%</span></div>`;
}

function miniChart(g) {
  const now = today(), from = addMonths(now, -3), to = addMonths(now, 3);
  const past = S.daily(g, state.financeHistory, from, now);
  const ahead = project(g).filter(p => p.date <= to);
  const max = Math.max(1, Number(g.targetAmount) || 0, ...past.map(p => p.value), ...ahead.map(p => p.value));
  const x = d => ((dayNum(d) - dayNum(from)) / (dayNum(to) - dayNum(from)) * 300).toFixed(1);
  const y = v => (66 - v / max * 60).toFixed(1);
  const steps = points => points.map((p, i) => (i ? `H${x(p.date)}V${y(p.value)}` : `M${x(p.date)},${y(p.value)}`)).join('');
  const projected = steps([...ahead, { date: to, value: ahead[ahead.length - 1].value }]);
  return `<svg class="mini-chart" viewBox="0 0 300 70" preserveAspectRatio="none" aria-hidden="true">
    <path d="${steps(past)}" stroke="#34d399"/><path d="${projected}" stroke="#f59e0b" stroke-dasharray="5 4"/></svg>`;
}

// ── Overview ─────────────────────────────────────────────────────────────────
function banner() {
  return waiting().length ? `<div class="ps-warn sv-banner"><span>You have changes that will affect next month's pots</span>
    <button type="button" class="btn btn-sm btn-outline" data-act="review">Review</button></div>` : '';
}

export function showOverview() {
  currentKey = null;
  document.title = 'Savings Goals - PayUnite';
  const root = $('savings-content');
  if (!root) return;
  const all = list(), active = all.filter(g => !g.archived), archived = all.filter(g => g.archived);
  if (!all.length) {
    root.innerHTML = `<h1 class="screen-title">Savings Goals</h1><div class="card goals-empty"><p>No savings goals yet.</p>
      <p class="ps-small">Add a savings pot in New Month and set a goal to track it here.</p>
      <button class="btn btn-primary" onclick="window._showTrackerNew()">Add savings goal</button></div>`;
    return;
  }
  const total = active.reduce((s, g) => s + balance(g), 0);
  const card = g => {
    const saved = balance(g), target = Number(g.targetAmount), [key, label] = status(g);
    const amount = monthly(g);
    const now = new Date(), thisPay = payDate(now.getFullYear(), now.getMonth());
    const nextPay = thisPay > today() ? thisPay : payDate(now.getFullYear(), now.getMonth() + 1);
    const leaving = plannedOut(g.id).filter(p => p.date <= nextPay).reduce((s, p) => s + p.amount, 0);
    const next = S.round(Math.max(0, Math.min(target, saved + (g.paused ? 0 : amount) - leaving)));
    return `<div class="goal-card sv-card" data-id="${esc(g.id)}" draggable="true" style="--goal:${esc(g.colour)}">
      <button type="button" class="sv-open" data-act="open" aria-label="Open ${esc(name(g))}">
        ${ring(saved / target * 100, g.colour, g.icon)}
        <span class="sv-main"><span class="goal-name">${esc(name(g))}</span>
          <span class="goal-status goal-${key}">${label}</span>
          <span class="sv-figs"><span style="color:#34d399">Confirmed: ${fmt(saved)}</span><span style="color:#f59e0b">Projected: ${fmt(next)}</span></span>
          <span class="ps-small">of ${fmt(target)}${amount ? ` · ${fmt(amount)}/month` : ''}</span></span>
      </button>
      ${plannedOutLine(g.id)}
      ${miniChart(g)}
      <div class="sv-actions">
        <button type="button" class="btn btn-outline" data-act="add" aria-label="Add money to ${esc(name(g))}">Add money</button>
        <button type="button" class="btn btn-outline" data-act="move" aria-label="Move money from ${esc(name(g))}">Move money</button>
        <button type="button" class="btn btn-outline sv-order" data-act="up" aria-label="Move ${esc(name(g))} up">↑</button>
        <button type="button" class="btn btn-outline sv-order" data-act="down" aria-label="Move ${esc(name(g))} down">↓</button>
      </div></div>`;
  };
  root.innerHTML = `<h1 class="screen-title">Savings Goals</h1>${banner()}
    <button type="button" class="btn btn-outline ps-wide" onclick="window._go('/savings/plan')"><i class="ti ti-map"></i> Plan for a cost</button>
    <div class="card"><div class="ps-small">Total saved</div><div class="sv-total">${fmt(total)}</div>
      <div class="sv-chart sv-chart-sm"><div class="skeleton ps-skel" id="sv-skel"></div><canvas id="sv-all" role="img" aria-label="Savings across all goals over the last twelve months, now ${fmt(total)}"></canvas></div></div>
    <div id="sv-list">${active.map(card).join('')}</div>
    ${archived.length ? `<button type="button" class="btn btn-outline ps-wide" data-act="archived">${showArchived ? 'Hide' : 'Show'} archived (${archived.length})</button>${showArchived ? archived.map(card).join('') : ''}` : ''}`;
  wireOverview(root);
  drawAll(active);
  celebrate();
}

function wireOverview(root) {
  root.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const id = e.target.closest('[data-id]')?.dataset.id, g = goals()[id];
    if (act === 'review') reviewSheet();
    else if (act === 'archived') { showArchived = !showArchived; showOverview(); }
    else if (act === 'open') go('/savings/' + g.key);
    else if (act === 'add') movementSheet('deposit', { goalId: id });
    else if (act === 'move') movementSheet('move', { goalId: id });
    else reorder(id, act === 'up' ? -1 : 1);
  };
  const holder = $('sv-list');
  let dragged = null;
  holder.addEventListener('dragstart', e => { dragged = e.target.closest('.sv-card'); dragged?.classList.add('dragging'); });
  holder.addEventListener('dragover', e => {
    e.preventDefault();
    const over = e.target.closest('.sv-card');
    if (!over || !dragged || over === dragged) return;
    const box = over.getBoundingClientRect();
    holder.insertBefore(dragged, e.clientY < box.top + box.height / 2 ? over : over.nextSibling);
  });
  holder.addEventListener('dragend', () => {
    dragged?.classList.remove('dragging');
    dragged = null;
    saveOrder([...holder.querySelectorAll('.sv-card')].map(c => c.dataset.id));
  });
}

function saveOrder(ids) {
  ids.forEach((id, i) => { const g = goals()[id]; if (g && g.order !== i) { g.order = i; persist(g); } });
}
function reorder(id, step) {
  const ids = list().filter(g => !g.archived).map(g => g.id), at = ids.indexOf(id), to = at + step;
  if (at < 0 || to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  saveOrder(ids);
  showOverview();
}

const axisOptions = (minX, maxX) => ({
  responsive: true, maintainAspectRatio: false, animation: stillMotion() ? false : { duration: 500 },
  scales: {
    x: { type: 'linear', min: minX, max: maxX, grid: { display: false }, ticks: { color: '#a0a0b0', maxTicksLimit: 5, callback: v => new Date(v * 86400000).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }) } },
    y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.08)' }, ticks: { color: '#a0a0b0', callback: v => '£' + v.toLocaleString('en-GB') } },
  },
});

async function chart(id, config) {
  try { await loadChartJS(); } catch (e) { $('sv-skel')?.replaceWith('The chart could not load.'); return null; }
  const canvas = $(id);
  if (!canvas) return null;
  $('sv-skel')?.remove();
  charts[id]?.destroy();
  return (charts[id] = new window.Chart(canvas, config));
}

function drawAll(active) {
  const end = today();
  // Up to a year back, but not before there is anything to show.
  const began = active.map(g => g.startDate).filter(Boolean).sort()[0];
  const start = [addMonths(end, -12), began && began < addMonths(end, -2) ? began : addMonths(end, -3)].sort()[1];
  const series = active.map(g => ({ g, days: S.daily(g, state.financeHistory, start, end) }));
  const options = axisOptions(dayNum(start), dayNum(end));
  options.scales.y.stacked = true;
  let only = null;
  options.plugins = {
    legend: {
      labels: { color: '#c9cbd6', boxWidth: 12, padding: 14 },
      onClick: (e, item, legend) => {
        only = only === item.datasetIndex ? null : item.datasetIndex;
        legend.chart.data.datasets.forEach((d, i) => legend.chart.setDatasetVisibility(i, only === null || only === i));
        legend.chart.update();
      },
    },
    tooltip: { callbacks: { title: items => shortDate(fromNum(items[0].parsed.x)), label: i => ` ${i.dataset.label}: ${fmt(i.parsed.y)}` } },
  };
  options.interaction = { mode: 'index', intersect: false };
  chart('sv-all', {
    type: 'line',
    data: { datasets: series.map(({ g, days }) => ({ label: name(g), data: days.map(d => ({ x: dayNum(d.date), y: d.value })), borderColor: g.colour, backgroundColor: g.colour + '55', fill: true, stepped: true, pointRadius: 0, borderWidth: 2 })) },
    options,
  });
}

// ── Goal detail ──────────────────────────────────────────────────────────────
export function showGoal(key) {
  const g = list().find(x => x.key === key);
  if (!g) return showOverview();
  currentKey = key;
  document.title = `${name(g)} - PayUnite`;
  const root = $('savings-content');
  const saved = balance(g), target = Number(g.targetAmount), amount = monthly(g);
  const points = project(g, amount), reached = saved >= target ? today() : S.reachedOn(points, target);
  const until = g.targetDate > today() ? g.targetDate : null;
  const byTarget = until ? points.filter(p => p.date <= until).pop().value : null;
  const monthsLeft = until ? Math.max(1, Math.round((dayNum(until) - dayNum(today())) / 30.44)) : null;
  const tile = (label, value, colour = '') => `<div class="sv-tile"><span>${label}</span><strong style="${colour ? 'color:' + colour : ''}">${value}</strong></div>`;
  const rows = S.events(g, state.financeHistory).reverse();
  root.innerHTML = `
    <button type="button" class="btn btn-sm btn-outline" data-act="back">← All goals</button>
    <div class="sv-title">${ring(saved / target * 100, g.colour, g.icon)}<div><h1 class="screen-title">${esc(name(g))}</h1>
      <span class="goal-status goal-${status(g)[0]}">${status(g)[1]}</span> <span class="ps-small">Target ${fmt(target)}${g.targetDate ? ' by ' + shortDate(g.targetDate) : ''}</span></div></div>
    ${banner()}
    <div class="card">
      <div class="sv-ranges" role="group" aria-label="Chart range">${['3M', '6M', 'All', 'Target'].map(r => `<button type="button" class="btn btn-sm ${r === range ? 'btn-primary' : 'btn-outline'}" data-range="${r}" aria-pressed="${r === range}" ${r === 'Target' && !until ? 'disabled' : ''}>${r}</button>`).join('')}</div>
      <div class="sv-chart"><div class="skeleton ps-skel" id="sv-skel"></div><canvas id="sv-goal" tabindex="0" role="img" aria-label="Balance chart for ${esc(name(g))}. ${fmt(saved)} confirmed of ${fmt(target)}${reached ? ', projected to be reached ' + shortDate(reached) : ''}. Use the arrow keys to step through days with changes."></canvas></div>
      <p class="ps-small" id="sv-live" aria-live="polite">Tap a point to see what changed. Green is confirmed, orange dashed is projected.</p>
    </div>
    <div class="sv-tiles">
      ${tile('Confirmed saved', fmt(saved), '#34d399')}
      ${tile('Projected by target date', byTarget === null ? '–' : fmt(byTarget), '#f59e0b')}
      ${tile('Remaining', fmt(Math.max(0, target - saved)))}
      ${tile('Monthly contribution', g.paused ? 'Paused' : fmt(amount))}
      ${tile('Needed per month', monthsLeft && saved < target ? fmt((target - saved) / monthsLeft) : '–')}
      ${tile('Projected completion', reached ? shortDate(reached) : 'Not yet')}
    </div>
    ${plannedOut(g.id).length ? `<div class="card"><h2>Planned money out</h2>
      <p class="ps-small">Not taken yet. The orange line on the chart allows for it.</p>
      <ul class="sv-time">${plannedOut(g.id).map(p => `<li class="pl-due"><span class="sv-badge sv-withdrawal">Planned</span><span class="sv-when">${shortDate(p.date)}<br>${esc(p.label)}</span><strong style="color:#f59e0b">−${fmt(p.amount)}</strong></li>`).join('')}</ul>
      <button type="button" class="btn btn-outline ps-wide" onclick="window._go('/savings/plan')">Open the Savings Planner</button></div>` : ''}
    <div class="card"><h2>What if?</h2>
      <label class="ps-small" for="sv-slider">Monthly contribution: <strong id="sv-what">${fmt(amount)}</strong> · reached <strong id="sv-when">${reached ? shortDate(reached) : 'not yet'}</strong></label>
      <input type="range" id="sv-slider" min="0" max="${Math.max(500, Math.ceil(amount * 2.5 / 50) * 50)}" step="5" value="${amount}" aria-label="Monthly contribution">
      <button type="button" class="btn btn-outline ps-wide" data-act="apply-monthly" disabled>Save as new monthly amount</button></div>
    <div class="sv-buttons">
      <button type="button" class="btn btn-primary" data-act="add">Add money</button>
      <button type="button" class="btn btn-outline" data-act="withdraw">Withdraw</button>
      <button type="button" class="btn btn-outline" data-act="move">Move to another goal</button>
      <button type="button" class="btn btn-outline" data-act="edit">Edit goal</button>
      <button type="button" class="btn btn-outline" data-act="cost">Add a planned cost</button>
      <button type="button" class="btn btn-outline" data-act="pause">${g.paused ? 'Resume goal' : 'Pause goal'}</button>
      <button type="button" class="btn btn-outline" data-act="archive">${g.archived ? 'Restore goal' : 'Archive goal'}</button></div>
    <div class="card"><h2>Timeline</h2>
      ${(g.transactions || []).length ? '' : '<p class="ps-small">No transactions yet. Add money to see your progress.</p>'}
      ${(g.planNotes || []).slice().reverse().map(n => `<p class="ps-small"><i class="ti ti-map"></i> ${esc(n.text)} · ${shortDate(n.date)}</p>`).join('')}
      <ul class="sv-time">${rows.map(e => `<li><button type="button" data-tx="${esc(e.id)}" ${e.type === 'payday' ? 'data-payday="' + e.monthId + '"' : ''} aria-label="${TYPE_LABEL[e.type]} of ${fmt(e.amount)} on ${shortDate(e.date)}">
        <span class="sv-badge sv-${e.type}">${TYPE_LABEL[e.type]}</span>
        <span class="sv-when">${shortDate(e.date)}${e.date > today() ? ' · projected' : ''}${e.linkedGoalId && goals()[e.linkedGoalId] ? ' · ' + (e.type === 'transfer-out' ? 'to ' : 'from ') + esc(name(goals()[e.linkedGoalId])) : ''}${e.note ? '<br>' + esc(e.note) : ''}</span>
        <strong style="color:${e.delta < 0 ? 'var(--red)' : '#34d399'}">${signed(e.delta)}</strong></button></li>`).join('')}</ul></div>`;
  wireGoal(root, g);
  drawGoal(g, amount);
  celebrate();
}

function wireGoal(root, g) {
  root.onclick = e => {
    const r = e.target.closest('[data-range]')?.dataset.range;
    if (r) { range = r; return showGoal(currentKey); }
    const row = e.target.closest('[data-tx]');
    if (row) return row.dataset.payday ? paydaySheet(Number(row.dataset.payday)) : editSheet(g.id, row.dataset.tx);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') go('/savings');
    else if (act === 'review') reviewSheet();
    else if (act === 'add') movementSheet('deposit', { goalId: g.id });
    else if (act === 'withdraw') movementSheet('withdrawal', { goalId: g.id });
    else if (act === 'move') movementSheet('move', { goalId: g.id });
    else if (act === 'edit') goalSheet(g);
    else if (act === 'cost') import('./planner-ui.js').then(m => m.expenseSheet({ goalId: g.id }));
    else if (act === 'pause' || act === 'archive') {
      const undo = snapshot(), field = act === 'pause' ? 'paused' : 'archived';
      g[field] = !g[field];
      persist(g);
      refresh();
      undoToast(`${name(g)} ${g[field] ? field : 'restored'}`, undo);
    } else if (act === 'apply-monthly') {
      const delta = S.round(Number($('sv-slider').value) - monthly(g));
      if (delta) impactSheet([{ goalId: g.id, amount: delta, sourceTransactionId: null }], { only: 'ongoing' });
    }
  };
  $('sv-slider').addEventListener('input', e => {
    const value = Number(e.target.value), points = project(g, value);
    const reached = balance(g) >= g.targetAmount ? today() : S.reachedOn(points, Number(g.targetAmount));
    $('sv-what').textContent = fmt(value);
    $('sv-when').textContent = reached ? shortDate(reached) : 'not yet';
    root.querySelector('[data-act="apply-monthly"]').disabled = value === monthly(g);
    const c = charts['sv-goal'];
    if (c) { c.data.datasets[1].data = points.map(p => ({ x: dayNum(p.date), y: p.value })); c.update('none'); }
  });
}

function drawGoal(g, amount) {
  const now = today(), target = Number(g.targetAmount);
  const rows = S.events(g, state.financeHistory);
  const first = [g.startDate, rows[0]?.date].filter(Boolean).sort()[0] || addMonths(now, -3);
  const ahead = project(g, amount);
  const last = [g.targetDate, ahead[ahead.length - 1].date, addMonths(now, 3)].filter(Boolean).sort().pop();
  const [from, to] = range === '3M' ? [addMonths(now, -3), addMonths(now, 3)] : range === '6M' ? [addMonths(now, -6), addMonths(now, 6)]
    : range === 'Target' && g.targetDate > now ? [now, g.targetDate] : [first < now ? first : addMonths(now, -1), last];
  const days = S.daily(g, state.financeHistory, first < from ? first : from, now);
  const shown = days.filter(d => d.date >= from);
  const marks = S.milestones(days, target);
  const options = axisOptions(dayNum(from), dayNum(to));
  options.interaction = { mode: 'nearest', axis: 'x', intersect: false };
  options.events = ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove'];
  const describe = x => {
    const date = fromNum(x), day = days.find(d => d.date === date);
    const due = plannedOut(g.id).filter(p => p.date === date && date > today()).map(p => `Planned: ${p.label} −${fmt(p.amount)}`);
    if (due.length) return due;
    return day ? day.events.map(e => `${TYPE_LABEL[e.type]} ${signed(e.delta)}${e.note ? ' – ' + e.note : ''}`) : [];
  };
  options.plugins = {
    legend: { display: false },
    tooltip: { filter: (item, i, all) => i === 0, callbacks: {
      title: items => shortDate(fromNum(items[0].parsed.x)),
      label: i => ` ${i.dataset.label}: ${fmt(i.parsed.y)}`,
      afterBody: items => describe(items[0].parsed.x),
    } },
  };
  options.onClick = (e, hit, c) => {
    const at = c.getElementsAtEventForMode(e, 'nearest', { axis: 'x', intersect: false }, false)[0];
    if (!at) return;
    const date = fromNum(c.data.datasets[at.datasetIndex].data[at.index].x);
    const tx = days.find(d => d.date === date)?.events.find(x => x.type !== 'payday');
    if (tx) editSheet(g.id, tx.id);
  };
  const point = d => ({ x: dayNum(d.date), y: d.value });
  chart('sv-goal', {
    type: 'line',
    data: { datasets: [
      { label: 'Confirmed', data: shown.map(point), borderColor: '#34d399', borderWidth: 2.5, stepped: true, pointRadius: shown.map(d => (d.events.length ? 4 : 0)), pointHoverRadius: 6, pointBackgroundColor: '#34d399' },
      { label: 'Projected', data: ahead.map(point), borderColor: '#f59e0b', borderDash: [6, 4], borderWidth: 2, stepped: true, pointRadius: 3, pointBackgroundColor: '#f59e0b' },
      { label: 'Target', data: [{ x: dayNum(from), y: target }, { x: dayNum(to), y: target }], borderColor: 'rgba(255,255,255,0.35)', borderDash: [2, 4], borderWidth: 1, pointRadius: 0 },
      { label: 'Milestone', data: marks.map(m => ({ x: dayNum(m.date), y: target * m.pct / 100 })), showLine: false, pointRadius: 6, pointStyle: 'rectRot', borderColor: '#fff', backgroundColor: g.colour },
      ...(g.targetDate ? [{ label: 'Target date', data: [{ x: dayNum(g.targetDate), y: target }], showLine: false, pointRadius: 8, pointStyle: 'triangle', borderColor: '#fff', backgroundColor: '#fff' }] : []),
    ] },
    options,
  }).then(c => { if (c) keyboard(c, shown, marks); });
}

// Arrow keys step through the days that have changes, showing the same tooltip.
function keyboard(c, shown, marks) {
  const stops = shown.map((d, i) => ({ d, i })).filter(({ d, i }) => d.events.length || i === shown.length - 1);
  let at = stops.length;
  c.canvas.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Escape') { c.tooltip.setActiveElements([]); return c.update(); }
    at = Math.max(0, Math.min(stops.length - 1, at + (e.key === 'ArrowLeft' ? -1 : 1)));
    const { d, i } = stops[at];
    c.tooltip.setActiveElements([{ datasetIndex: 0, index: i }], { x: 0, y: 0 });
    c.update();
    const mark = marks.find(m => m.date === d.date);
    $('sv-live').textContent = `${shortDate(d.date)}: ${fmt(d.value)}. ${d.events.map(x => `${TYPE_LABEL[x.type]} ${signed(x.delta)}`).join(', ')}${mark ? `. ${mark.pct}% reached` : ''}`;
  });
}

// ── Adding, withdrawing and moving money ─────────────────────────────────────
const options = (chosen, skip) => list().filter(g => !g.archived && g.id !== skip)
  .map(g => `<option value="${esc(g.id)}"${g.id === chosen ? ' selected' : ''}>${esc(name(g))} (${fmt(balance(g))})</option>`).join('');

function movementSheet(kind, { goalId }) {
  const moving = kind === 'move';
  if (moving && list().filter(g => !g.archived).length < 2) return toast('Add a second goal to move money between them');
  const title = moving ? 'Move money' : kind === 'deposit' ? 'Add money' : 'Withdraw';
  const sheet = openSheet(title, `<form id="sv-form" novalidate>
    ${moving ? `<div class="field"><label for="sv-from">From</label><select id="sv-from" class="input-field">${options(goalId)}</select></div>
    <div class="field"><label for="sv-to">To</label><select id="sv-to" class="input-field">${options(list().find(g => !g.archived && g.id !== goalId)?.id)}</select></div>` : `<p class="ps-small">${esc(name(goals()[goalId]))}: ${fmt(balance(goals()[goalId]))} confirmed</p>`}
    <div class="field"><label for="sv-amount">Amount (£)</label><input id="sv-amount" class="input-field" inputmode="decimal" autocomplete="off">
      ${kind !== 'deposit' ? '<button type="button" class="btn btn-sm btn-outline" id="sv-max">Max available</button>' : ''}</div>
    <div class="field"><label for="sv-date">Date</label><input id="sv-date" class="input-field" type="date" value="${today()}"></div>
    <div class="field"><label for="sv-note">Note (optional)</label><input id="sv-note" class="input-field" maxlength="100" autocomplete="off"></div>
    <p class="ps-small" id="sv-result" aria-live="polite"></p>
    <p class="sv-error" id="sv-error" role="alert"></p>
    <button class="btn btn-primary ps-wide">Save</button></form>`);
  const source = () => goals()[moving ? $('sv-from').value : goalId];
  const preview = () => {
    const amount = S.parseAmount($('sv-amount').value);
    if (!moving || !amount) { $('sv-result').textContent = ''; return; }
    const from = source(), to = goals()[$('sv-to').value];
    $('sv-result').textContent = `After this: ${name(from)} ${fmt(balance(from) - amount)}, ${name(to)} ${fmt(balance(to) + amount)}`;
  };
  sheet.addEventListener('input', preview);
  $('sv-max')?.addEventListener('click', () => { $('sv-amount').value = balance(source()).toFixed(2); preview(); });
  $('sv-form').addEventListener('submit', async e => {
    e.preventDefault();
    const amount = S.parseAmount($('sv-amount').value), date = $('sv-date').value;
    const from = kind === 'deposit' ? null : source(), to = moving ? goals()[$('sv-to').value] : kind === 'deposit' ? goals()[goalId] : null;
    const error = S.checkMovement({ from, to, amount, date }, state.financeHistory, today());
    if (error) { $('sv-error').textContent = error; return; }
    if (from) {
      const { leftUncovered } = await import('./planner-data.js');
      const names = leftUncovered(from.id, amount);
      if (names.length && !confirm(`This would leave ${names.join(' and ')} short. Carry on?`)) return;
    }
    const undo = snapshot();
    const made = S.buildMovement({ kind, goalId: moving ? from.id : goalId, toId: to?.id, amount, date, note: sanitise($('sv-note').value).slice(0, 100) }, { now: Date.now(), id: newId });
    for (const { goalId: id, tx } of made) {
      goals()[id].transactions = [...(goals()[id].transactions || []), tx];
      await persist(goals()[id]);
    }
    closeSheet();
    refresh();
    undoToast(`${title} saved`, undo);
    impactSheet(made.map(({ goalId: id, tx }) => ({
      goalId: id, amount: tx.type === 'withdrawal' || tx.type === 'transfer-out' ? -amount : amount,
      sourceTransactionId: tx.id, transferId: tx.transferId,
    })));
  });
}

// ── "Does this change next month's pots?" ────────────────────────────────────
function impactSheet(changes, { only = null } = {}) {
  const choices = only ? [] : [['none', 'No, this is a one-off', 'Pots stay as they are.'], ['one-off', 'Adjust next month only', 'Then back to the normal amount.'], ['ongoing', 'Change the monthly amount from now on', 'Updates the regular pot amount.']];
  openSheet(only ? 'Change the monthly amount' : 'Does this change next month\'s pots?', `<form id="sv-impact">
    ${choices.map(([v, t, d], i) => `<label class="sv-choice"><input type="radio" name="mode" value="${v}"${i === 0 ? ' checked' : ''}><span><strong>${t}</strong><small>${d}</small></span></label>`).join('')}
    <div id="sv-effect" aria-live="polite"></div><p class="sv-error" id="sv-error" role="alert"></p>
    <button class="btn btn-primary ps-wide">Confirm</button></form>`);
  const mode = () => only || document.querySelector('#sv-impact input[name="mode"]:checked').value;
  const work = () => S.previewChanges(changes, mode(), goals(), state.financeHistory, readAdjustments(), state.financeHistory[0]?.freeMoney || 0);
  const show = () => {
    if (mode() === 'none') { $('sv-effect').innerHTML = '<p class="ps-small">Your pots and free money stay the same.</p>'; $('sv-error').textContent = ''; return; }
    const p = work();
    $('sv-effect').innerHTML = `<ul class="sv-effect">${p.lines.map(l => `<li>${esc(l.pot)} pot: ${fmt(l.from)} to ${fmt(l.to)}</li>`).join('')}
      <li>Free money: ${p.freeFrom === p.freeTo ? 'unchanged' : `${p.freeFrom < 0 ? '−' : ''}${fmt(p.freeFrom)} to ${p.freeTo < 0 ? '−' : ''}${fmt(p.freeTo)}`}</li></ul>`;
    $('sv-error').textContent = p.problems.join(' ');
  };
  show();
  $('sv-impact').addEventListener('change', show);
  $('sv-impact').addEventListener('submit', async e => {
    e.preventDefault();
    const chosen = mode();
    if (chosen === 'none') return closeSheet();
    if (work().problems.length) return show();
    const made = changes.map(c => ({ id: newId(), goalId: c.goalId, amount: c.amount, mode: chosen, sourceTransactionId: c.sourceTransactionId, transferId: c.transferId || null, createdAt: Date.now(), acknowledged: false, appliedToMonthId: null }));
    await saveAdjustments([...readAdjustments(), ...made]);
    closeSheet();
    refresh();
    addInboxItem('ti-adjustments', 'Next month\'s pots will change', made.map(a => `${goals()[a.goalId].potName} ${signed(a.amount)}`).join(', '));
    toast('You\'ll review this when you add next month');
  });
}

// ── Editing and deleting a transaction ───────────────────────────────────────
function paydaySheet(monthId) {
  openSheet('Payday contribution', `<p class="ps-small">This comes from your pot in a saved month. Edit the month to change it.</p>
    <button type="button" class="btn btn-primary ps-wide" id="sv-edit-month">Edit that month</button>`);
  $('sv-edit-month').addEventListener('click', () => { closeSheet(); window._editE(monthId); });
}

function editSheet(goalId, txId) {
  const set = S.linked(goals(), goalId, txId);
  if (!set.length) return;
  const tx = set.find(x => x.tx.id === txId).tx, ids = set.map(x => x.tx.id);
  const applied = () => readAdjustments().some(a => ids.includes(a.sourceTransactionId) && !S.pending([a], state.financeHistory).length);
  openSheet(`Edit ${TYPE_LABEL[tx.type].toLowerCase()}`, `<form id="sv-form" novalidate>
    <div class="field"><label for="sv-amount">Amount (£)</label><input id="sv-amount" class="input-field" inputmode="decimal" value="${tx.amount.toFixed(2)}"></div>
    <div class="field"><label for="sv-date">Date</label><input id="sv-date" class="input-field" type="date" value="${tx.date}"></div>
    <div class="field"><label for="sv-note">Note</label><input id="sv-note" class="input-field" maxlength="100" value="${esc(tx.note || '')}"></div>
    ${set.length > 1 ? '<p class="ps-small">This is a transfer, so both goals change.</p>' : ''}
    <p class="sv-error" id="sv-error" role="alert"></p>
    <button class="btn btn-primary ps-wide">Save</button>
    <button type="button" class="btn btn-danger-solid ps-wide" id="sv-delete">Delete</button></form>`);
  $('sv-form').addEventListener('submit', async e => {
    e.preventDefault();
    const amount = S.parseAmount($('sv-amount').value), date = $('sv-date').value;
    const out = set.find(x => x.tx.type === 'withdrawal' || x.tx.type === 'transfer-out');
    const error = S.checkMovement({ from: out ? goals()[out.goalId] : null, to: null, amount, date }, state.financeHistory, today(), ids);
    if (error) { $('sv-error').textContent = error; return; }
    const wasApplied = applied(), undo = snapshot();
    for (const x of set) {
      const g = goals()[x.goalId];
      g.transactions = g.transactions.map(t => t.id === x.tx.id ? { ...t, amount, date, note: sanitise($('sv-note').value).slice(0, 100) } : t);
      await persist(g);
    }
    await saveAdjustments(readAdjustments().map(a => ids.includes(a.sourceTransactionId) && S.pending([a], state.financeHistory).length
      ? { ...a, amount: Math.sign(a.amount) * amount } : a));
    closeSheet();
    refresh();
    undoToast(wasApplied ? 'Saved. A month already saved still has the old pot amounts.' : 'Transaction updated', undo);
  });
  $('sv-delete').addEventListener('click', async () => {
    if (!confirm(set.length > 1 ? 'Delete both sides of this transfer?' : 'Delete this transaction?')) return;
    const wasApplied = applied(), undo = snapshot();
    for (const x of set) {
      const g = goals()[x.goalId];
      g.transactions = g.transactions.filter(t => t.id !== x.tx.id);
      await persist(g);
    }
    await saveAdjustments(readAdjustments().filter(a => !ids.includes(a.sourceTransactionId) || !S.pending([a], state.financeHistory).length));
    closeSheet();
    refresh();
    undoToast(wasApplied ? 'Deleted. A month already saved still includes its pot change.' : 'Transaction deleted', undo);
  });
}

// ── Editing a goal ───────────────────────────────────────────────────────────
function goalSheet(g) {
  openSheet('Edit goal', `<form id="sv-form" novalidate>
    <div class="field"><label for="sv-name">Name</label><input id="sv-name" class="input-field" maxlength="40" value="${esc(name(g))}"></div>
    <div class="field"><label for="sv-target">Target (£)</label><input id="sv-target" class="input-field" inputmode="decimal" value="${esc(g.targetAmount)}"></div>
    <div class="field"><label for="sv-date">Target date</label><input id="sv-date" class="input-field" type="date" value="${esc(g.targetDate || '')}"></div>
    <fieldset class="sv-swatches"><legend>Colour</legend>${S.COLOURS.map((c, i) => `<label><input type="radio" name="colour" value="${c}" aria-label="Colour ${i + 1}"${c === g.colour ? ' checked' : ''}><span style="background:${c}"></span></label>`).join('')}</fieldset>
    <fieldset class="sv-swatches"><legend>Icon</legend>${S.ICONS.map(i => `<label><input type="radio" name="icon" value="${i}" aria-label="${i.replace(/-/g, ' ')}"${i === g.icon ? ' checked' : ''}><span><i class="ti ti-${i}"></i></span></label>`).join('')}</fieldset>
    <p class="sv-error" id="sv-error" role="alert"></p>
    <button class="btn btn-primary ps-wide">Save</button>
    <button type="button" class="btn btn-danger ps-wide" id="sv-remove">Delete goal</button></form>`);
  $('sv-form').addEventListener('submit', async e => {
    e.preventDefault();
    const target = S.parseAmount($('sv-target').value), title = sanitise($('sv-name').value).slice(0, 40);
    if (!title || !target) { $('sv-error').textContent = 'Enter a name and a target amount.'; return; }
    const undo = snapshot();
    Object.assign(g, { goalName: title, targetAmount: target, targetDate: $('sv-date').value, colour: document.querySelector('[name="colour"]:checked').value, icon: document.querySelector('[name="icon"]:checked').value });
    if (balance(g) < target) g.celebrated = false;
    await persist(g);
    closeSheet();
    refresh();
    undoToast('Goal updated', undo);
  });
  $('sv-remove').addEventListener('click', async () => {
    if (!confirm(`Delete ${name(g)} and its transactions? Archive keeps them instead.`)) return;
    await saveAdjustments(readAdjustments().filter(a => a.goalId !== g.id));
    await removeGoal(g.potName);
    closeSheet();
    go('/savings');
  });
}

// ── Reviewing pending changes ────────────────────────────────────────────────
const potOf = a => a.potName || goals()[a.goalId]?.potName || '';
const describeSource = a => {
  if (a.planName) return `Plan: ${esc(a.planName)}`;
  const tx = goals()[a.goalId]?.transactions?.find(t => t.id === a.sourceTransactionId);
  return tx ? `${TYPE_LABEL[tx.type]} of ${fmt(tx.amount)} on ${shortDate(tx.date)}` : 'Changed monthly amount';
};
const adjustmentRows = items => items.filter(a => a.amount).map(a => `<li data-adj="${esc(a.id)}">
  <span><strong>${esc(potOf(a))}</strong> ${signed(a.amount)} · ${a.mode === 'ongoing' ? 'from now on' : 'next month only'}<br><small>${describeSource(a)}</small></span>
  <span class="sv-adj-btns"><button type="button" class="btn btn-sm btn-outline" data-adj-act="keep">Keep</button>
  <button type="button" class="btn btn-sm btn-outline" data-adj-act="edit">Edit amount</button>
  <button type="button" class="btn btn-sm btn-outline" data-adj-act="remove">Remove</button></span></li>`).join('');

// Handles Keep, Edit amount and Remove wherever the list is shown.
async function adjustmentAction(e, redraw) {
  const act = e.target.closest('[data-adj-act]')?.dataset.adjAct;
  if (!act) return;
  const row = e.target.closest('[data-adj]'), items = readAdjustments(), a = items.find(x => x.id === row.dataset.adj);
  if (!a) return;
  if (act === 'keep') { row.classList.add('kept'); return; }
  if (act === 'edit') {
    const value = S.parseAmount(prompt('New amount (£)', Math.abs(a.amount).toFixed(2)) || '');
    if (!value) return;
    await saveAdjustments(items.map(x => x.id === a.id ? { ...x, amount: Math.sign(a.amount) * value } : x));
  } else {
    const other = a.transferId && items.find(x => x.id !== a.id && x.transferId === a.transferId);
    if (!confirm('Remove this pot change?')) return;
    const both = other && confirm(`Also remove the other side (${goals()[other.goalId]?.potName} ${signed(other.amount)})?`);
    await saveAdjustments(items.filter(x => x.id !== a.id && !(both && x.id === other.id)));
  }
  redraw();
}

function reviewSheet() {
  const items = waiting();
  if (!items.length) { closeSheet(); return refresh(); }
  const sheet = openSheet('Changes to next month\'s pots', `<ul class="sv-adj">${adjustmentRows(items)}</ul>
    <button type="button" class="btn btn-primary ps-wide" id="sv-start">Start next month</button>`);
  sheet.addEventListener('click', e => adjustmentAction(e, () => { reviewSheet(); refresh(); }));
  $('sv-start').addEventListener('click', () => { closeSheet(); window._showTrackerNew(); });
}

// ── New Month ────────────────────────────────────────────────────────────────
let reviewed = false;

/** True when a new month (not an edit of a saved one) is being entered. */
const startingMonth = () => !state.editingId || state.editingId === '__template__';

/** Adds pending changes to the pots on the New Month screen and lists them. */
export async function renderPotReview() {
  const slot = $('pot-review');
  if (!slot) return;
  const items = startingMonth() ? waiting() : [];
  const tagged = state.pots.some(p => p.adj);
  if (!items.length && !tagged) { slot.innerHTML = ''; return; }
  let copied = '';
  if (items.length && !state.pots.length && state.financeHistory[0]) {
    state.pots = S.regularPots(state.financeHistory[0]).map(p => ({ name: p.name, amount: p.amount, account: p.account || '', target: p.target || '' }));
    copied = `Your pots were copied from ${state.financeHistory[0].label}.`;
  }
  const { pots, problems } = S.applyAdjustments(state.pots, items, goals());
  state.pots = pots;
  const { renderPots } = await import('./pots.js');
  const { calc } = await import('./tracker.js');
  renderPots();
  calc();
  if (!items.length) { slot.innerHTML = ''; return; }
  reviewed = false;
  const sum = list => list.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const after = sum(pots), change = S.round(after - (after - pots.reduce((s, p) => s + (p.adj || 0), 0)));
  slot.innerHTML = `<div class="card sv-review"><h2>Savings changes for this month</h2>${copied ? `<p class="ps-small">${esc(copied)}</p>` : ''}
    <ul class="sv-adj">${adjustmentRows(items)}</ul>
    ${problems.map(p => `<p class="sv-error">${esc(p)}</p>`).join('')}
    <p class="ps-small">Total pots ${fmt(after)} (${change ? signed(change) : 'no change'}). Free money is ${change ? (change > 0 ? 'lower by ' : 'higher by ') + fmt(change) : 'unchanged'}.</p>
    <label class="sv-choice"><input type="checkbox" id="pot-ack"${problems.length ? ' disabled' : ''}><span><strong>I've reviewed these savings changes</strong></span></label></div>`;
  $('pot-ack').addEventListener('change', e => { reviewed = e.target.checked; });
  slot.onclick = e => adjustmentAction(e, renderPotReview);
}

/** @returns {boolean} False while pending changes still need the user's tick */
export function canSaveMonth() {
  return !startingMonth() || !waiting().some(a => a.amount) || (reviewed && !!$('pot-ack')?.checked);
}

/** Marks the changes as used by a saved month and notes the one-off ones on it. */
export function applyToEntry(entry) {
  if (!startingMonth()) return { entry, commit: async () => {} };
  const items = waiting();
  const oneOffAdjustments = items.filter(a => a.mode === 'one-off').filter(a => a.amount).map(a => ({ potName: potOf(a), delta: a.amount }));
  return {
    entry: oneOffAdjustments.length ? { ...entry, oneOffAdjustments } : entry,
    commit: async () => {
      reviewed = false;
      if (!items.length) return;
      const ids = items.map(a => a.id);
      // A plan spread over several months queues its next step.
      const next = items.filter(a => a.schedule?.length > 1).map(a => ({ ...a, id: newId(), amount: a.schedule[1], schedule: a.schedule.slice(1), acknowledged: false, appliedToMonthId: null, afterMonthId: entry.id }));
      await saveAdjustments([...readAdjustments().map(a => ids.includes(a.id) ? { ...a, acknowledged: true, appliedToMonthId: entry.id } : a), ...next]);
    },
  };
}
