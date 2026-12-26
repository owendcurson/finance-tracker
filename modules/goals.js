/**
 * modules/goals.js
 * Savings goals — CRUD, Firestore sync, and dashboard rendering.
 * Goals are keyed by a slug derived from the pot name and stored under
 * users/{uid}/savingsGoals/{slug} in Firestore.
 */

import { state } from './state.js';
import { $, fmt, esc } from './utils.js';
import * as store from './secure-store.js';
import { getPD, getNextPD } from './payday.js';
import * as S from './savings.js';
import { payments, gbp, shortDate } from './planner.js';

export function goalSlug(potName) {
  return 'sg_' + (potName || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'unnamed';
}

const defaults = index => ({ now: Date.now(), index, key: Date.now().toString(36) + Math.random().toString(36).slice(2, 8) });

/** The confirmed balance of a goal today. */
export const goalBalance = g => S.balanceAt(g, state.financeHistory, S.iso(new Date()));

/** Payments from planned costs still to come out of a goal, soonest first. */
export function plannedOut(goalId) {
  return (store.readPrivate('planner')?.expenses || []).filter(e => e.status === 'upcoming' && e.fundingGoalId === goalId)
    .flatMap(payments).map(p => ({ date: p.date, amount: p.amount, label: p.name }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** One line saying what's due out of a goal, or ''. */
export function plannedOutLine(goalId) {
  const list = plannedOut(goalId);
  if (!list.length) return '';
  const total = list.reduce((s, p) => s + p.amount, 0);
  return `<div class="pl-out"><i class="ti ti-calendar-minus"></i> ${gbp(total)} planned to come out. Next: ${gbp(list[0].amount)} on ${shortDate(list[0].date)} (${esc(list[0].label)}).</div>`;
}

/** Gives goals saved by earlier versions the fields they are missing. */
export function prepareGoals() {
  Object.values(state.savingsGoals).forEach((g, i) => {
    if (S.ensureGoal(g, defaults(i))) store.saveGoal(g).catch(() => {});
  });
}

export function getGoal(potName) {
  return state.savingsGoals[goalSlug(potName)] || null;
}

export async function saveGoal(potName, data) {
  const id = goalSlug(potName);
  state.savingsGoals[id] = { ...data, id, potName };
  S.ensureGoal(state.savingsGoals[id], defaults(Object.keys(state.savingsGoals).length - 1));
  if (state.currentUser) {
    store.saveGoal(state.savingsGoals[id]).catch(e => console.error('saveGoal failed:', e?.code));
  }
}

export async function removeGoal(potName) {
  const id = goalSlug(potName);
  delete state.savingsGoals[id];
  if (state.currentUser) store.deleteGoal(id).catch(() => {});
}

// ── Dashboard render ──────────────────────────────────────────────────────────

function _lastCompletedPayDate() {
  const now = new Date();
  const thisPD = getPD(now.getFullYear(), now.getMonth());
  if (now >= thisPD.payDate) return thisPD.payDate;
  let m = now.getMonth() - 1, y = now.getFullYear();
  if (m < 0) { m = 11; y--; }
  return getPD(y, m).payDate;
}

function _nextPayDate() {
  const now = new Date();
  const thisPD = getPD(now.getFullYear(), now.getMonth());
  if (now < thisPD.payDate) return thisPD.payDate;
  return getNextPD(now.getFullYear(), now.getMonth()).payDate;
}

function monthsApart(fromDate, toIso) {
  const to = new Date(toIso);
  return (to.getFullYear() - fromDate.getFullYear()) * 12
       + (to.getMonth() - fromDate.getMonth());
}

function relDate(toIso) {
  const now = new Date();
  const m = monthsApart(now, toIso);
  if (m < 0) return `Overdue by ${Math.abs(m)} month${Math.abs(m)!==1?'s':''}`;
  if (m === 0) return 'This month';
  return `${m} month${m!==1?'s':''} away`;
}

function sparklineSVG(saved, target, startDate, targetDate, monthlyContrib) {
  const now = new Date();
  const start = startDate ? new Date(startDate) : now;
  const end   = targetDate ? new Date(targetDate) : null;
  if (!end || end <= start || target <= 0) return '';

  const totalMs = end - start;
  const w = 140, h = 44, pad = 6;

  const dateToX = d => pad + Math.max(0, Math.min(1, (new Date(d) - start) / totalMs)) * (w - 2 * pad);
  const amtToY  = a => h - pad - Math.max(0, Math.min(1, a / target)) * (h - 2 * pad);

  const x1 = pad, y1 = h - pad;  // origin (start date, £0)
  const x2 = w - pad, y2 = pad;  // target diagonal endpoint

  // Green confirmed line: from start to most recently completed pay date
  const confirmedDate = _lastCompletedPayDate();
  const confX = dateToX(confirmedDate);
  const confY = amtToY(saved);
  const midX  = (x1 + confX) / 2;
  const fillPath = `M${x1},${y1} Q${midX},${y1} ${confX},${confY} L${confX},${y1} Z`;

  // Orange projected line: confirmed point → next pay date
  let projSVG = '';
  if (monthlyContrib > 0) {
    const projDate   = _nextPayDate();
    const projSaved  = Math.min(target, saved + monthlyContrib);
    const projX      = dateToX(projDate);
    const projY      = amtToY(projSaved);
    projSVG = `
      <path d="M${confX},${confY} L${projX},${projY}" stroke="#f59e0b" stroke-width="2" fill="none" stroke-dasharray="4 3" stroke-linecap="round"/>
      <circle cx="${projX}" cy="${projY}" r="3.5" fill="var(--surface)" stroke="#f59e0b" stroke-width="2"/>`;
  }

  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" class="goal-sparkline" aria-hidden="true">
    <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--border)" stroke-width="1.5" stroke-dasharray="4 3"/>
    <path d="${fillPath}" fill="#34d399" fill-opacity="0.15"/>
    <path d="M${x1},${y1} Q${midX},${y1} ${confX},${confY}" stroke="#34d399" stroke-width="2.5" fill="none" stroke-linecap="round"/>
    <circle cx="${confX}" cy="${confY}" r="4.5" fill="#34d399" stroke="var(--surface)" stroke-width="1.5"/>
    ${projSVG}
  </svg>`;
}

export function renderSavingsGoals() {
  const el = $('dash-savings'); if (!el) return;

  const goals = Object.values(state.savingsGoals);
  const active = goals.filter(g => (parseFloat(g.targetAmount) || 0) > 0 && !g.archived)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  if (!active.length) {
    el.innerHTML = `<div class="card"><div class="card-header-row"><h2>Savings Goals</h2></div>
      <div class="goals-empty">
        <i class="ti ti-target" style="font-size:2rem;color:var(--text-secondary);margin-bottom:8px"></i>
        <p style="color:var(--text-secondary);margin-bottom:4px">No savings goals set.</p>
        <p style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:16px">Add a savings pot in the tracker and set a goal to track your progress here.</p>
        <button class="btn btn-primary btn-sm" onclick="window._showTrackerNew()">Add savings goal</button>
      </div></div>`;
    return;
  }

  const latestPots = (state.financeHistory[0]?.pots) || [];
  const potAmtByName = {};
  latestPots.forEach(p => { potAmtByName[p.name] = parseFloat(p.amount) || 0; });

  let totalMonthly = 0, totalTarget = 0;
  const now = new Date();

  const cards = active.map(g => {
    const saved   = goalBalance(g);
    const target  = parseFloat(g.targetAmount) || 0;
    const pct     = Math.min(100, target > 0 ? (saved / target) * 100 : 0);
    const remaining = Math.max(0, target - saved);
    const monthly = potAmtByName[g.potName] || 0;
    totalMonthly += monthly;
    totalTarget  += target;

    const hasEnd = g.targetDate && new Date(g.targetDate) > now;
    const mLeft  = hasEnd ? Math.max(0, monthsApart(now, g.targetDate)) : null;
    const needed = (mLeft && mLeft > 0) ? remaining / mLeft : null;

    let statusKey = 'on-track', statusLabel = 'On track';
    if (g.targetDate && new Date(g.targetDate) < now && pct < 100) {
      statusKey = 'overdue'; statusLabel = 'Overdue';
    } else if (pct >= 100) {
      statusKey = 'done'; statusLabel = 'Complete';
    } else if (needed !== null && monthly > 0) {
      if (monthly >= needed * 1.05)      { statusKey = 'ahead';  statusLabel = 'Ahead of schedule'; }
      else if (monthly < needed * 0.95)  { statusKey = 'behind'; statusLabel = 'Behind schedule'; }
    }

    const barColor = statusKey === 'overdue' || statusKey === 'behind'
      ? (statusKey === 'overdue' ? 'var(--red)' : 'var(--amber)')
      : 'var(--green)';

    const dateStr = g.targetDate
      ? new Date(g.targetDate).toLocaleDateString('en-GB', { month:'long', year:'numeric' }) : '';

    let projStr = '';
    if (monthly > 0 && remaining > 0) {
      const mToGo = Math.ceil(remaining / monthly);
      const proj  = new Date(now.getFullYear(), now.getMonth() + mToGo, 1);
      projStr = proj.toLocaleDateString('en-GB', { month:'long', year:'numeric' });
    }

    const projectedSaved = monthly > 0 ? Math.min(target, saved + monthly) : null;

    return `<div class="goal-card sv-tap" role="link" tabindex="0" aria-label="Open ${esc(g.goalName || g.potName)}" data-key="${esc(g.key || '')}" onclick="window._openGoal(event, this.dataset.key)" onkeydown="if(event.key==='Enter')window._openGoal(event, this.dataset.key)">
      <div class="goal-card-top">
        <div>
          <div class="goal-name">${esc(g.goalName || g.potName)}</div>
          ${dateStr ? `<div class="goal-date">Target: ${esc(dateStr)} <span class="goal-rel">(${esc(relDate(g.targetDate))})</span></div>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="goal-status goal-${statusKey}">${esc(statusLabel)}</span>
            <button data-pot="${esc(g.potName)}" onclick="window._removeGoal(this.dataset.pot)" aria-label="Remove goal" title="Remove goal" style="background:none;border:1px solid var(--border);border-radius:4px;cursor:pointer;color:var(--text-secondary);padding:2px 7px;font-size:1rem;line-height:1.4">&times;</button>
          </div>
          ${sparklineSVG(saved, target, g.startDate, g.targetDate, monthly)}
        </div>
      </div>
      <div class="goal-progress-track">
        <div class="goal-progress-fill" style="width:${pct.toFixed(1)}%;background:${barColor}"></div>
      </div>
      <div class="goal-progress-labels">
        <span style="color:#34d399">Confirmed: ${fmt(saved)}</span>
        ${projectedSaved !== null
          ? `<span style="color:#f59e0b">Projected: ${fmt(projectedSaved)}</span>`
          : `<span>${fmt(remaining)} remaining</span>`}
      </div>
      ${plannedOutLine(g.id)}
      <div class="goal-meta-row">
        ${monthly > 0 ? `<span>Contributing ${fmt(monthly)}/month</span>` : ''}
        ${needed !== null && monthly > 0 ? `<span>Need ${fmt(needed)}/month</span>` : ''}
        ${projStr ? `<span>Projected: ${esc(projStr)}</span>` : ''}
      </div>
    </div>`;
  }).join('');

  el.innerHTML = `<div class="card">
    <div class="card-header-row">
      <h2>Savings Goals</h2>
      <button class="btn btn-sm btn-outline" onclick="window._go('/savings')">View all</button>
    </div>
    <p class="goals-summary-line">${active.length} active goal${active.length!==1?'s':''} &middot; ${fmt(totalMonthly)}/month &middot; ${fmt(totalTarget)} total target</p>
    ${cards}
  </div>`;
}

// ── Update balances modal (shown after saving a month) ────────────────────────

export function maybeShowGoalBalancePrompt() {
  const goals = Object.values(state.savingsGoals).filter(g => (parseFloat(g.targetAmount) || 0) > 0);
  if (!goals.length) return;

  if (document.getElementById('goal-balance-modal')) return;

  const rows = goals.map(g =>
    `<div class="goal-balance-row">
      <div class="goal-balance-name">${esc(g.goalName || g.potName)}</div>
      <div class="input-wrap"><span class="prefix">&pound;</span>
        <input type="number" class="has-prefix" min="0" step="10" placeholder="0"
          value="${goalBalance(g) || ''}"
          data-slug="${esc(goalSlug(g.potName))}"
          style="width:120px">
      </div>
    </div>`
  ).join('');

  const modal = document.createElement('div');
  modal.id = 'goal-balance-modal';
  modal.className = 'confirm-modal-overlay';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.55)';
  modal.innerHTML = `<div class="confirm-modal" style="max-width:420px;width:90%">
    <h3 style="margin-bottom:6px">Update savings balances</h3>
    <p style="font-size:0.85rem;color:var(--text-secondary);margin-bottom:16px">How much have you saved in each pot so far?</p>
    <div id="goal-balance-rows" style="margin-bottom:16px">${rows}</div>
    <div class="confirm-modal-btns">
      <button class="btn btn-outline" id="goal-bal-skip">Skip</button>
      <button class="btn btn-primary" id="goal-bal-save">Save balances</button>
    </div>
  </div>`;
  document.body.appendChild(modal);

  modal.querySelector('#goal-bal-skip').addEventListener('click', () => modal.remove());
  modal.querySelector('#goal-bal-save').addEventListener('click', async () => {
    modal.querySelectorAll('input[data-slug]').forEach(inp => {
      const slug = inp.dataset.slug;
      if (state.savingsGoals[slug]) {
        state.savingsGoals[slug].currentSaved = parseFloat(inp.value) || 0;
        state.savingsGoals[slug].baselineAt = Date.now();
        saveGoal(state.savingsGoals[slug].potName, state.savingsGoals[slug]).catch(() => {});
      }
    });
    modal.remove();
    import('./dashboard.js').then(m => m.renderDashboard?.());
  });
}

window._openGoal = (event, key) => { if (!event.target.closest('button')) window._go('/savings/' + key); };

window._removeGoal = (potName) => {
  if (!confirm(`Remove the goal for ${potName} and its transactions?`)) return;
  removeGoal(potName).then(() => renderSavingsGoals()).catch(e => console.error('removeGoal failed:', e?.code));
};
