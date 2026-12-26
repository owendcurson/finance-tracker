/**
 * modules/tools.js
 * The "Where you could save" list at the top of the Tools screen.
 */

import { state } from './state.js';
import { $, esc, fmt } from './utils.js';
import { readPrivate } from './secure-store.js';
import { recommendations } from './recommend.js';
import { goalBalance } from './goals.js';

export function renderRecommendations() {
  const el = $('tools-tips');
  if (!el) return;
  const goals = Object.values(state.savingsGoals).filter(g => !g.archived && Number(g.targetAmount) > 0)
    .map(g => ({ name: g.goalName || g.potName, saved: goalBalance(g), target: Number(g.targetAmount) }));
  const list = recommendations(state.financeHistory, { savingsTarget: state.savingsGoal, goals, budget: readPrivate('budget')?.items || [] });
  const month = state.financeHistory[0];
  if (!list.length) {
    el.innerHTML = month ? '<div class="card"><h2>Where you could save</h2><p class="ps-small">Nothing stands out this month.</p></div>'
      : '<div class="card"><h2>Where you could save</h2><p class="ps-small">Add a month with your pots and suggestions will appear here.</p></div>';
    return;
  }
  const item = r => `<li class="tip"><i class="ti ti-${r.icon}"></i><span><strong>${esc(r.title)}</strong><small>${esc(r.body)}</small>
    ${r.go ? `<button type="button" class="btn btn-sm btn-outline" onclick="window._go('${r.go}')">Open</button>` : ''}</span></li>`;
  el.innerHTML = `<div class="card"><h2>Where you could save</h2>
    <p class="ps-small">From your ${esc(month.label)} budget${month.takeHome ? ` of ${fmt(month.takeHome)} take-home` : ''}. Worked out on your device.</p>
    <ul class="tips">${list.slice(0, 3).map(item).join('')}</ul>
    ${list.length > 3 ? `<details><summary>${list.length - 3} more</summary><ul class="tips">${list.slice(3).map(item).join('')}</ul></details>` : ''}
    <p class="ps-small">These are prompts from your own figures, not financial advice.</p></div>`;
}
