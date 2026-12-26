/**
 * modules/themes-ui.js
 * The Appearance screen, the first-visit notice and the New Year features.
 * Everything is worked out in the browser.
 */

import { state } from './state.js';
import { $, fmt, toast } from './utils.js';
import { MF } from './constants.js';
import * as store from './secure-store.js';
import * as T from './themes.js';
import { kind } from './recommend.js';

const MIDNIGHT = () => new Date(2027, 0, 1);
const read = k => localStorage.getItem(k);
const write = (k, v) => localStorage.setItem(k, v);
const isNye = () => T.currentTheme().id === 'nye';

// ── Saved choice ─────────────────────────────────────────────────────────────
// Plain display settings. They share the display-preference document, which the
// published security rules already allow.
export const uiPrefs = () => ({
  density: read('dash_density') || 'default', themePreference: T.preference(), animatedEffects: T.effectsOn(),
  themeNoticeShown: read('pu_theme_notice') === '1', themeUpdatedAt: Number(read('pu_theme_at')) || 0,
});
const sync = () => { if (state.currentUser && state.unlocked) store.savePlainSetting('density', uiPrefs()).catch(() => {}); };

export function choose(patch) {
  write('pu_theme_at', Date.now());
  T.setLocal(patch);
  sync();
  refresh();
}

/** After sign-in: whichever of this device and the account changed last wins. */
export function syncFromAccount(saved) {
  if (saved?.themeNoticeShown) write('pu_theme_notice', '1');
  const theirs = Number(saved?.themeUpdatedAt) || 0, mine = Number(read('pu_theme_at')) || 0;
  if (theirs > mine) { write('pu_theme_at', theirs); T.setLocal(saved); }
  else if (mine > theirs) sync();
}

// ── Appearance screen ────────────────────────────────────────────────────────
export function showAppearance() {
  const root = $('appearance-content');
  if (!root) return;
  const chosen = T.preference(), auto = T.resolveTheme('auto');
  const card = (id, title, note, theme) => `<button type="button" class="theme-card${chosen === id ? ' on' : ''}" data-season="${id}" aria-pressed="${chosen === id}">
    <span class="theme-preview" style="background:${theme.swatch[0]}">${theme.swatch.slice(1).map(c => `<i style="background:${c}"></i>`).join('')}</span>
    <strong>${title}</strong><small>${note}</small>${chosen === id ? '<span class="ps-badge">Current</span>' : ''}</button>`;
  root.innerHTML = `<h1 class="screen-title">Appearance</h1>
    <div class="theme-grid">
      ${card('auto', 'Automatic (seasonal)', `Changes with the season. Now: ${auto.name}.`, auto)}
      ${card('standard', 'Standard', 'The usual PayUnite look.', T.THEMES[0])}
      ${card('nye', 'New Year\'s Eve', 'Midnight, champagne gold and silver.', T.THEMES[1])}
    </div>
    <div class="card">
      <label class="sv-choice"><input type="checkbox" id="costs-toggle"${read('pu_costs_hidden') === '1' ? '' : ' checked'}><span><strong>Show upcoming costs on the dashboard</strong></span></label>
      <label class="sv-choice"><input type="checkbox" id="fx-toggle"${T.effectsOn() ? ' checked' : ''}><span><strong>Animated effects</strong><small>Fireworks, sparkles and the countdown animation.</small></span></label>
      ${isNye() ? `<label class="sv-choice"><input type="checkbox" id="countdown-toggle"${read('pu_nye_countdown_hidden') === '1' ? '' : ' checked'}><span><strong>Show the New Year countdown</strong></span></label>` : ''}
    </div>`;
  root.onclick = e => { const id = e.target.closest('[data-season]')?.dataset.season; if (id) choose({ themePreference: id }); };
  $('costs-toggle').addEventListener('change', e => write('pu_costs_hidden', e.target.checked ? '0' : '1'));
  $('fx-toggle').addEventListener('change', e => choose({ animatedEffects: e.target.checked }));
  $('countdown-toggle')?.addEventListener('change', e => { write('pu_nye_countdown_hidden', e.target.checked ? '0' : '1'); refresh(); });
}

// ── First-visit notice ───────────────────────────────────────────────────────
export function firstVisitNotice() {
  if (!isNye() || read('pu_theme_notice') === '1' || $('season-notice')) return;
  write('pu_theme_notice', '1');
  sync();
  const el = document.createElement('div');
  el.id = 'season-notice';
  el.setAttribute('role', 'status');
  el.innerHTML = `<p>We've dressed PayUnite up for New Year. You can switch back any time.</p>
    <div><button type="button" class="btn btn-sm btn-outline" data-act="back">Switch back</button>
    <button type="button" class="btn btn-sm btn-outline" data-act="appearance">Appearance</button>
    <button type="button" class="sheet-x" data-act="close" aria-label="Dismiss">×</button></div>`;
  document.body.appendChild(el);
  el.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    el.remove();
    if (act === 'back') { choose({ themePreference: 'standard' }); toast('Back to the standard look'); }
    if (act === 'appearance') window._go('/settings/appearance');
  });
  setTimeout(() => el.remove(), 20000);
}

// ── Countdown, year in numbers and midnight ──────────────────────────────────
let ticker = null;

/** @returns {{ final: boolean, text: string }} Days, or a clock in the last 24 hours */
export function countdown(now) {
  const left = MIDNIGHT() - now;
  if (left <= 86400000) {
    const s = Math.max(0, Math.floor(left / 1000));
    return { final: true, text: [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':') };
  }
  const days = Math.ceil(left / 86400000);
  return { final: false, text: `${days} day${days === 1 ? '' : 's'}` };
}

function recap() {
  const year = state.financeHistory.filter(h => h.year === 2026);
  if (!year.length) return '';
  const takeHome = year.reduce((t, h) => t + (Number(h.takeHome) || 0), 0);
  const saved = year.reduce((t, h) => t + (h.pots || []).filter(p => kind(p) === 'Savings').reduce((s, p) => s + (Number(p.amount) || 0), 0), 0);
  const best = year.reduce((a, h) => ((h.freeMoney || 0) > (a.freeMoney || 0) ? h : a), year[0]);
  return `<div class="card"><div class="pl-head"><h2>Your 2026 in numbers</h2><button type="button" class="sheet-x" data-hide="pu_recap_hidden" aria-label="Hide">×</button></div>
    <div class="sv-tiles"><div class="sv-tile"><span>Total take-home</span><strong>${fmt(takeHome)}</strong></div>
    <div class="sv-tile"><span>Put into savings pots</span><strong>${fmt(saved)}</strong></div>
    <div class="sv-tile"><span>Best free money month</span><strong>${MF[best.month]}: ${(best.freeMoney || 0) < 0 ? '−' : ''}${fmt(best.freeMoney || 0)}</strong></div></div></div>`;
}

export function renderSeason() {
  const slot = $('season-slot');
  if (!slot) return;
  clearInterval(ticker);
  slot.innerHTML = '';
  if (!isNye()) return;
  const now = new Date();
  let html = '';
  if (now < MIDNIGHT() && read('pu_nye_countdown_hidden') !== '1') {
    html += `<div class="card ny-countdown"><div class="pl-head"><h2>Countdown to 2027</h2><button type="button" class="sheet-x" data-hide="pu_nye_countdown_hidden" aria-label="Hide the countdown">×</button></div>
      <div class="ny-time" id="ny-time" role="timer">${countdown(now).text}</div></div>`;
  }
  if (now >= MIDNIGHT() && now < new Date(2027, 0, 3) && read('pu_recap_hidden') !== '1') html += recap();
  slot.innerHTML = html;
  slot.onclick = e => { const key = e.target.closest('[data-hide]')?.dataset.hide; if (key) { write(key, '1'); renderSeason(); } };
  if ($('ny-time')) ticker = setInterval(() => {
    if (document.hidden || !$('ny-time')) return;
    const t = countdown(new Date());
    $('ny-time').textContent = t.text;
    $('ny-time').classList.toggle('final', t.final);
    if (new Date() >= MIDNIGHT()) renderSeason();
  }, 1000);
}

async function celebrate() {
  if (!isNye() || read('pu_fireworks_2027') === '1') return;
  write('pu_fireworks_2027', '1');
  const banner = document.createElement('div');
  banner.id = 'ny-banner';
  banner.setAttribute('role', 'status');
  banner.textContent = 'Happy New Year 2027';
  document.body.appendChild(banner);
  setTimeout(() => banner.classList.add('out'), 5000);
  setTimeout(() => banner.remove(), 7000);
  if (!T.canAnimate()) return;
  try {
    if (typeof window.confetti !== 'function') await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.4/dist/confetti.browser.min.js';
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  } catch (e) { return; }
  // Six soft bursts, under two a second.
  for (let i = 0; i < 6; i++) setTimeout(() => window.confetti({ particleCount: 60, spread: 75, startVelocity: 38, ticks: 140, origin: { x: 0.2 + (i % 3) * 0.3, y: 0.45 }, colors: ['#e8c87a', '#c9d3ea', '#8f8cf0'], disableForReducedMotion: true }), i * 600);
}

// ── Sparkles behind the splash title ─────────────────────────────────────────
let sparks = null;

function sparkles() {
  const splash = $('auth-screen');
  const wanted = isNye() && T.canAnimate() && splash && splash.style.display !== 'none';
  if (!wanted) { sparks?.stop(); return; }
  if (sparks) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'ny-sparkles';
  canvas.setAttribute('aria-hidden', 'true');
  splash.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const dots = Array.from({ length: 36 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.4, v: 0.00012 + Math.random() * 0.0002, p: Math.random() * 6 }));
  let frame = 0, last = 0;
  const draw = t => {
    frame = requestAnimationFrame(draw);
    if (document.hidden || t - last < 33) return; // at most 30 frames a second
    last = t;
    if (canvas.width !== canvas.clientWidth) { canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight; }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    dots.forEach((d, i) => {
      d.y -= d.v; if (d.y < 0) d.y = 1;
      ctx.globalAlpha = 0.35 + 0.3 * Math.sin(t / 1400 + d.p); // a slow fade, never a flash
      ctx.fillStyle = i % 3 ? '#e8c87a' : '#c9d3ea';
      ctx.beginPath(); ctx.arc(d.x * canvas.width, d.y * canvas.height, d.r, 0, 7); ctx.fill();
    });
  };
  frame = requestAnimationFrame(draw);
  sparks = { stop: () => { cancelAnimationFrame(frame); canvas.remove(); sparks = null; } };
}

function refresh() {
  if ($('appearance-screen')?.style.display === 'block') showAppearance();
  renderSeason();
  sparkles();
  if ($('dashboard-screen')?.style.display === 'block') import('./charts.js').then(m => m.renderCharts());
}

/** Once at start-up. */
export function initSeason() {
  T.applySeason();
  sparkles();
  // The splash is shown and hidden by sign-in, so follow it.
  const splash = $('auth-screen');
  if (splash) new MutationObserver(sparkles).observe(splash, { attributes: true, attributeFilter: ['style'] });
  document.addEventListener('visibilitychange', () => {
    document.documentElement.classList.toggle('fx-paused', document.hidden);
    if (!document.hidden) T.applySeason();
  });
  // Midnight, if the app is open for it.
  const untilMidnight = MIDNIGHT() - Date.now();
  if (untilMidnight > 0 && untilMidnight < 2 ** 31) setTimeout(() => { celebrate(); renderSeason(); }, untilMidnight);
}
