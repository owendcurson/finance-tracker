/**
 * modules/themes.js
 * Seasonal themes. To add one: add an entry to THEMES, add themes/<id>.css, and
 * add its dates to the short list in index.html's <head> script (which paints
 * the right colours before any module has loaded; a test keeps the two in step).
 * No imports, so it runs under Node.
 */

export const THEMES = [
  { id: 'standard', name: 'Standard', color: '#0a0f1a', swatch: ['#0a0f1a', '#4f46e5', '#7c3aed', '#818cf8'] },
  {
    id: 'nye', name: 'New Year\'s Eve', css: 'themes/nye.css', color: '#060918', swatch: ['#060918', '#e8c87a', '#c9d3ea', '#8f8cf0'],
    from: '2026-12-26', to: '2027-01-02',
    // Colours for chart series that carry no meaning of their own.
    chart: ['#e8c87a', '#c9d3ea', '#8f8cf0', '#f4e3b0', '#8b9bc4', '#b9a6ff', '#d9a94f', '#6f7fd1'],
  },
];
export const PREFERENCES = ['auto', ...THEMES.map(t => t.id)];

const day = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** @returns {object|undefined} The seasonal theme whose window includes this local date */
export const seasonalNow = now => THEMES.find(t => t.from && day(now) >= t.from && day(now) <= t.to);

/**
 * An explicit choice always wins; `auto` follows the season.
 * @param {string} preference
 * @param {Date} [now] - Injectable clock, read as local time
 * @returns {object} The theme to show
 */
export function resolveTheme(preference, now = new Date()) {
  const chosen = THEMES.find(t => t.id === preference);
  return chosen || seasonalNow(now) || THEMES[0];
}

// ── Browser side ─────────────────────────────────────────────────────────────
const read = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };

export const preference = () => (PREFERENCES.includes(read('pu_theme')) ? read('pu_theme') : 'auto');
export const effectsOn = () => read('pu_effects') !== '0';
export const currentTheme = () => resolveTheme(preference());

/** Particles and fireworks only where they'll run comfortably and are wanted. */
export function canAnimate() {
  if (!effectsOn() || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  return !((navigator.hardwareConcurrency || 8) <= 2 || (navigator.deviceMemory || 8) <= 2);
}

/** Applies the saved choice now. Safe to call again whenever it changes. */
export function applySeason() {
  const theme = currentTheme(), root = document.documentElement;
  const seasonal = theme.id !== 'standard';
  if (seasonal) root.setAttribute('data-theme-season', theme.id);
  else root.removeAttribute('data-theme-season');
  root.classList.toggle('fx-off', !effectsOn());

  let link = document.getElementById('season-css');
  if (!seasonal) link?.remove();
  else {
    if (!link) {
      link = document.createElement('link');
      link.id = 'season-css';
      link.rel = 'stylesheet';
      document.head.appendChild(link);
    }
    if (link.getAttribute('href') !== theme.css) link.setAttribute('href', theme.css);
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.color);
  document.dispatchEvent(new CustomEvent('seasonchange', { detail: theme.id }));
  return theme;
}

/** Stores a choice on this device and applies it. */
export function setLocal({ themePreference, animatedEffects }) {
  try {
    if (themePreference) localStorage.setItem('pu_theme', themePreference);
    if (animatedEffects !== undefined) localStorage.setItem('pu_effects', animatedEffects ? '1' : '0');
  } catch (e) { /* private browsing: the choice lasts for this visit only */ }
  applySeason();
}
