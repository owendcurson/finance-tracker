/**
 * modules/router.js
 * Lightweight History API router for PayUnite.
 * Works on GitHub Pages via the 404.html redirect trick.
 */

import { state } from './state.js';

// Detect base path: /finance-tracker only on the GitHub Pages subdomain.
// The custom domain (payunite.co.uk) serves from root with no prefix.
const BASE = (() => {
  const h = location.hostname;
  if (h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost')) return '';
  if (h === 'owendcurson.github.io') return '/finance-tracker';
  return '';
})();

const TITLES = {
  '/':                        'PayUnite',
  '/dashboard':               'Dashboard - PayUnite',
  '/new-month':               'New Month - PayUnite',
  '/new-month/adjustments':   'Adjustments - PayUnite',
  '/new-month/pots':          'Pots & Summary - PayUnite',
  '/edit-month':              'Edit Month - PayUnite',
  '/edit-month/adjustments':  'Edit Adjustments - PayUnite',
  '/edit-month/pots':         'Edit Pots & Summary - PayUnite',
  '/history':                 'History - PayUnite',
  '/tools':                   'Tools - PayUnite',
  '/payslips/upload':         'Upload Payslip - PayUnite',
  '/payslips/review':         'Review Payslip - PayUnite',
  '/settings':                'Settings - PayUnite',
  '/settings/privacy':        'Privacy - PayUnite',
  '/settings/security':       'Security - PayUnite',
  '/settings/invites':        'Beta invites - PayUnite',
  '/settings/tickets':        'Tickets - PayUnite',
  '/settings/appearance':     'Appearance - PayUnite',
  '/savings':                 'Savings Goals - PayUnite',
  '/savings/plan':            'Savings Planner - PayUnite',
  '/insights':                'Insights - PayUnite',
  '/achievements':            'Achievements - PayUnite',
  '/salary-calculator':       'Salary Calculator - PayUnite',
  '/tax-year':                'Tax Year Summary - PayUnite',
  '/budget':                  'Budget Planner - PayUnite',
  '/cost-of-living':          'Cost of Living - PayUnite',
  '/benefits':                'Benefits & Perks - PayUnite',
  '/privacy-policy':          'Privacy Policy - PayUnite',
  '/terms':                   'Terms of Use - PayUnite',
};

// Paths that require auth (everything except the root auth screen)
const PROTECTED = new Set([
  '/dashboard', '/new-month', '/new-month/adjustments', '/new-month/pots',
  '/edit-month', '/edit-month/adjustments', '/edit-month/pots',
  '/history', '/tools', '/payslips/upload', '/payslips/review', '/settings', '/settings/privacy', '/settings/security', '/settings/invites', '/settings/tickets', '/settings/appearance', '/savings',
  '/insights', '/achievements', '/salary-calculator',
  '/tax-year', '/budget', '/cost-of-living', '/benefits',
]);

// Navigation active tab for each path prefix
const NAV_TAB = {
  '/dashboard':      'dashboard',
  '/new-month':      'tracker',
  '/edit-month':     'tracker',
  '/history':        'history',
  '/settings':       'settings',
  '/savings':        'tools',
  '/insights':       'dashboard',
  '/achievements':   'dashboard',
  '/tools':          'tools',
  '/payslips':       'history',
  '/salary-calculator': 'tools',
  '/tax-year':       'tools',
  '/budget':         'tools',
  '/cost-of-living': 'tools',
  '/benefits':       'tools',
};

function _getPath() {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  return p.startsWith(BASE) ? (p.slice(BASE.length) || '/') : '/';
}

function _navTab(path) {
  for (const [prefix, tab] of Object.entries(NAV_TAB)) {
    if (path.startsWith(prefix)) return tab;
  }
  return 'dashboard';
}

// For screens with no module of their own to switch to.
function _showScreen(id, showBack = false) {
  document.querySelectorAll('.screen').forEach(s => { s.style.display = 'none'; });
  document.getElementById(id).style.display = 'block';
  const back = document.getElementById('header-back');
  if (back) back.style.display = showBack ? 'inline-flex' : 'none';
}

const isProtected = path => PROTECTED.has(path) || path.startsWith('/savings/');

async function _render(path, { silent = false } = {}) {
  // Auth guard for protected routes
  if (isProtected(path) && !state.currentUser) {
    navigate('/', { replace: true });
    return;
  }
  // Signed in but still locked: the unlock screen is showing, so render nothing yet.
  if (isProtected(path) && !state.unlocked) return;

  if (!silent) {
    document.title = TITLES[path] || 'PayUnite';
    import('./ui.js').then(m => {
      m.setBottomNav(_navTab(path));
      m.setHeaderNav(path);
    });
  }

  // Screens that other modules don't know to close.
  ['history-screen', 'tools-screen', 'salary-screen', 'payslip-screen', 'savings-screen', 'security-screen', 'planner-screen', 'appearance-screen', 'invites-screen', 'tickets-screen'].forEach(id => {
    const el = document.getElementById(id); if (el) el.style.display = 'none';
  });

  if (state.unlocked) import('./savings-ui.js').then(m => m.closeSheet());

  // The planner conversation is not kept once you leave it.
  if (!path.startsWith('/savings/plan') && state.unlocked) import('./planner-ui.js').then(m => m.resetChat());

  // Anything read from a payslip is forgotten on leaving those screens.
  if (!path.startsWith('/payslips/') && state.unlocked) import('./payslip-ui.js').then(m => m.leave());

  switch (path) {
    case '/dashboard':
      await (await import('./dashboard.js')).showDashboard();
      (await import('./planner-ui.js')).renderUpcoming();
      (await import('./themes-ui.js')).renderSeason();
      (await import('./themes-ui.js')).firstVisitNotice();
      break;
    case '/savings/plan':
      _showScreen('planner-screen', true);
      (await import('./planner-ui.js')).showPlanner();
      break;
    case '/new-month':
      (await import('./tracker.js')).showTracker();
      break;
    case '/new-month/adjustments': {
      const mt = await import('./tracker.js');
      mt.goStep(2, { pushUrl: false });
      break;
    }
    case '/new-month/pots': {
      const mt = await import('./tracker.js');
      mt.goStep(3, { pushUrl: false });
      break;
    }
    case '/edit-month':
      // editingId must already be set in state before navigating here
      (await import('./tracker.js')).showTracker();
      break;
    case '/edit-month/adjustments': {
      const mt = await import('./tracker.js');
      mt.goStep(2, { pushUrl: false });
      break;
    }
    case '/edit-month/pots': {
      const mt = await import('./tracker.js');
      mt.goStep(3, { pushUrl: false });
      break;
    }
    case '/history':
      _showScreen('history-screen');
      (await import('./history.js')).showHistory();
      break;
    case '/payslips/upload':
      _showScreen('payslip-screen', true);
      (await import('./payslip-ui.js')).showUpload();
      break;
    case '/payslips/review':
      _showScreen('payslip-screen', true);
      (await import('./payslip-ui.js')).showReview();
      break;
    case '/tools':
      _showScreen('tools-screen');
      (await import('./tools.js')).renderRecommendations();
      break;
    case '/salary-calculator':
      _showScreen('salary-screen', true);
      (await import('./settings.js')).initSalCalc();
      {
        const current = document.getElementById('salcalc-current');
        if (current && !current.value && state.financeHistory[0]?.salary) {
          current.value = state.financeHistory[0].salary;
          current.dispatchEvent(new Event('input'));
        }
      }
      break;
    case '/savings':
      _showScreen('savings-screen', true);
      (await import('./savings-ui.js')).showOverview();
      break;
    case '/insights': {
      const d = await import('./dashboard.js');
      await d.showDashboard();
      setTimeout(() => document.querySelector('[data-widget="insights"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
      break;
    }
    case '/achievements': {
      const d = await import('./dashboard.js');
      await d.showDashboard();
      setTimeout(() => document.querySelector('[data-widget="achievements"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
      break;
    }
    case '/settings':
      window._renderSettings?.();
      break;
    case '/settings/appearance':
      _showScreen('appearance-screen', true);
      (await import('./themes-ui.js')).showAppearance();
      break;
    case '/settings/tickets':
      _showScreen('tickets-screen', true);
      (await import('./tickets-ui.js')).showTickets();
      break;
    case '/settings/invites':
      _showScreen('invites-screen', true);
      (await import('./invites-ui.js')).showInvites();
      break;
    case '/settings/security':
      _showScreen('security-screen', true);
      (await import('./security-ui.js')).showSecurity();
      break;
    case '/settings/privacy':
      import('./privacy.js').then(m => m.showPrivacy?.());
      break;
    case '/tax-year':
      (await import('./tax-year.js')).showTaxYear();
      break;
    case '/budget':
      (await import('./budget.js')).showBudget();
      break;
    case '/cost-of-living':
      (await import('./cost-of-living.js')).showCOL();
      break;
    case '/benefits':
      (await import('./benefits.js')).showBenefits();
      break;
    case '/privacy-policy':
      (await import('./legal.js')).showPrivacyPolicy();
      break;
    case '/terms':
      (await import('./legal.js')).showTerms();
      break;
    default:
      if (path.startsWith('/savings/plan/')) {
        _showScreen('planner-screen', true);
        (await import('./planner-ui.js')).showPlan(path.slice('/savings/plan/'.length));
      } else if (path.startsWith('/savings/')) {
        _showScreen('savings-screen', true);
        (await import('./savings-ui.js')).showGoal(path.slice('/savings/'.length));
      } else if (path.startsWith('/history/')) {
        // History detail — go to history and highlight
        navigate('/history', { replace: true });
      } else if (path !== '/') {
        navigate(state.currentUser ? '/dashboard' : '/', { replace: true });
      }
  }
}

/**
 * Navigate to a path, updating the browser URL and rendering the screen.
 * @param {string} path - Route path e.g. '/dashboard'
 * @param {{ replace?: boolean }} opts
 */
export function navigate(path, { replace = false } = {}) {
  const url = BASE + (path === '/' ? '/' : path);
  if (replace) history.replaceState({ path }, '', url);
  else history.pushState({ path }, '', url);
  document.title = TITLES[path] || 'PayUnite';
  _render(path);
}

/**
 * Initialise the router. Call once at app startup.
 * Handles initial URL (from 404.html redirect or direct navigation) and popstate.
 */
export function initRouter() {
  // Handle browser back/forward
  window.addEventListener('popstate', () => {
    const path = _getPath();
    document.title = TITLES[path] || 'PayUnite';
    _render(path);
  });

  // If we landed on a specific path (e.g. via 404.html redirect),
  // store it so auth can pick it up after sign-in
  const initialPath = _getPath();
  if (initialPath !== '/') {
    if (isProtected(initialPath)) {
      state._pendingRoute = initialPath;
    } else {
      // Public route (e.g. /privacy-policy, /terms) — render immediately
      _render(initialPath);
    }
  }
}

/**
 * Call after successful sign-in to navigate to any pending deep-link route.
 * Falls back to /dashboard.
 */
export function resolvePendingRoute() {
  const current = _getPath();
  // Public page rendered before auth resolved — re-render now that app is visible
  if (!isProtected(current) && current !== '/') {
    state._pendingRoute = null;
    _render(current);
    return;
  }
  const target = state._pendingRoute || '/dashboard';
  state._pendingRoute = null;
  navigate(target, { replace: true });
}

export function getCurrentPath() {
  return _getPath();
}
