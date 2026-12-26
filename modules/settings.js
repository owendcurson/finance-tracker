import { state } from './state.js';
import { $, toast } from './utils.js';
import { APP_VERSION, DEFAULT_LAYOUT, DEFAULT_WIDGETS, DEFAULT_ORDER, DEFAULT_SIZES } from './constants.js';
import * as store from './secure-store.js';
import { initBH } from './payday.js';

// ── Pay day setting ───────────────────────────────────────────────────────────
export function initPDS() {
  const sel = $('pay-day-select'); if (!sel) return;
  for (let i = 1; i <= 28; i++) {
    const opt = document.createElement('option');
    opt.value = i; opt.textContent = i + (i===1||i===21?'st':i===2||i===22?'nd':i===3||i===23?'rd':'th');
    if (i === state.payDay) opt.selected = true;
    sel.appendChild(opt);
  }
}

export async function onPDC() {
  const sel = $('pay-day-select'); if (!sel) return;
  state.payDay = parseInt(sel.value) || 23;
  initBH();
  if (state.currentUser) store.writePrivate('payDay', { payDay: state.payDay }).catch(() => {});
  import('./dashboard.js').then(m => m.renderCountdown?.());
  toast('Pay day updated');
}

// ── Dashboard density (Part 4) ────────────────────────────────────────────────
export function applyDensity(val) {
  document.documentElement.setAttribute('data-density', val || 'default');
  const btns = document.querySelectorAll('.density-btn');
  btns.forEach(b => b.classList.toggle('active', b.dataset.density === val));
}

export async function setDensity(val) {
  applyDensity(val);
  localStorage.setItem('dash_density', val);
  if (state.currentUser) import('./themes-ui.js').then(m => store.savePlainSetting('density', { ...m.uiPrefs(), density: val })).catch(() => {});
}

export function initDensity() {
  const saved = localStorage.getItem('dash_density') || 'default';
  applyDensity(saved);
}

// ── Settings screen ───────────────────────────────────────────────────────────
export function renderSettingsScreen() {
  const vEl = $('app-version'); if (vEl) vEl.textContent = APP_VERSION;
  initPDS();
  initDensity();
  initSalCalc();
  initProfile();
  initSavingsGoal();
}

async function initProfile() {
  const form = $('profile-form');
  if (!form) return;
  const { readProfile, saveProfile } = await import('./vault.js');
  const field = name => $('profile-' + name);
  Object.entries(readProfile()).forEach(([name, value]) => { field(name).value = value; });
  field('error').textContent = '';
  form.onsubmit = async e => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    const result = await saveProfile({ first: field('first').value.trim(), last: field('last').value.trim(), username: field('username').value.trim() });
    button.disabled = false;
    field('error').textContent = result.error || '';
    if (result.error) return;
    const shown = $('user-display-name');
    if (shown) shown.textContent = result.name;
    window._setMobileAvatarUser?.(result.name, state.currentUser?.email || '');
    toast('Details saved');
  };
}

function initSavingsGoal() {
  const inp = $('savings-goal-input');
  if (!inp) return;
  inp.value = state.savingsGoal || 20;
  inp.addEventListener('change', () => {
    const v = Math.max(0, Math.min(100, parseFloat(inp.value) || 20));
    inp.value = v;
    state.savingsGoal = v;
    localStorage.setItem('finance_savings_goal', v);
    import('./charts.js').then(m => m.renderSavingsChart?.());
    toast('Savings goal updated');
  });
}

export function initSalCalc() {
  const cur = $('salcalc-current'), prop = $('salcalc-proposed');
  if (!cur || !prop) return;
  const calc = () => {
    import('./tracker.js').then(m => m.renderSalCalc());
  };
  cur.oninput = calc;
  prop.oninput = calc;
}

// ── Apply loaded settings ────────────────────────────────────────────────────
export function applySettings(all) {
  if (all.payDay) {
    state.payDay = all.payDay.payDay || 23;
    const sel = $('pay-day-select');
    if (sel) sel.value = state.payDay;
  }
  initBH();
  if (all.density) {
    import('./themes-ui.js').then(m => m.syncFromAccount(all.density));
    const d = all.density.density || 'default';
    localStorage.setItem('dash_density', d);
    applyDensity(d);
  }
  if (all.dashboardLayout) {
    const d = all.dashboardLayout;
    if (d.widgets && Array.isArray(d.widgets)) {
      state.dashLayout = d.widgets;
      try { localStorage.setItem('dashboard_layout', JSON.stringify(d.widgets)); } catch(e) {}
    }
  } else if (all.dashboard) {
    // Migrate from old format to new grid layout
    const d = all.dashboard;
    const oldWidgets = d.widgets || DEFAULT_WIDGETS;
    const oldOrder   = d.order   || DEFAULT_ORDER;
    const oldSizes   = d.sizes   || DEFAULT_SIZES;
    const migrated = DEFAULT_LAYOUT
      .map(item => ({
        ...item,
        visible: oldWidgets[item.id] !== false,
        colSpan: oldSizes[item.id] === 'half' ? 6 : 12,
      }))
      .sort((a, b) => {
        const ai = oldOrder.indexOf(a.id), bi = oldOrder.indexOf(b.id);
        return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
      });
    state.dashLayout = migrated;
    try { localStorage.setItem('dashboard_layout', JSON.stringify(migrated)); } catch(e) {}
    store.savePlainSetting('dashboardLayout', { version: 1, widgets: migrated }).catch(() => {});
  }
}

// ── Salary calc in settings ───────────────────────────────────────────────────
export function initSettingsSalCalc() {
  // Salary calculator is embedded in tracker; settings just links to it
  const openBtn = $('settings-open-sal-calc');
  if (openBtn) openBtn.addEventListener('click', () => {
    import('./tracker.js').then(m => m.openSalCalc());
  });
}

// ── Window globals ────────────────────────────────────────────────────────────
window._onPDC       = onPDC;
window._setDensity  = setDensity;
window._changePassphrase = () => import('./vault.js').then(m => m.changePassphrase());
window._newRecoveryKey   = () => import('./vault.js').then(m => m.newRecoveryKey());
window._lockNow          = () => import('./vault.js').then(m => m.lockNow());
