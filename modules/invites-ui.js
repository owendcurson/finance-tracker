/**
 * modules/invites-ui.js
 * The invite code screen for new people, and the administrator's list.
 */

import { $, esc, toast, sanitise } from './utils.js';
import * as store from './secure-store.js';
import * as I from './invites.js';
import { auth } from './firebase.js';

const when = t => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const link = code => new URL('?invite=' + encodeURIComponent(code), document.baseURI).href;

// ── The gate ─────────────────────────────────────────────────────────────────
function screen(body) {
  let ov = $('vault-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'vault-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    document.body.appendChild(ov);
  }
  ov.innerHTML = `<div class="vault-wrap"><div class="auth-card">
    <div class="vault-brand"><span>Pay<em>Unite</em></span></div>${body}
    <div class="auth-error vault-error" role="alert"></div>
    <button type="button" class="vault-link" data-act="signout">Sign out</button></div></div>`;
  ov.querySelector('[data-act="signout"]').addEventListener('click', () => window._confirmSignOut());
  return ov;
}

/**
 * Resolves once this account is allowed in. Never resolves for a blocked one.
 * @param {string} uid
 */
export async function requireInvite(uid) {
  let access;
  try { access = I.decideAccess(await store.accessFacts(uid)); }
  catch (e) { return; } // offline, or the beta rules aren't published: the database still decides
  if (access === 'in') return;
  if (access === 'off') {
    screen('<div class="auth-card-title">Access turned off</div><div class="auth-card-sub">Your access to the PayUnite beta has been turned off. Email help@payunite.co.uk if you think this is a mistake.</div>');
    return new Promise(() => {});
  }
  // A code already given on the sign-up form is used without asking twice.
  const given = sessionStorage.getItem('pu_invite');
  if (given) {
    try { await store.redeemInvite(uid, given); sessionStorage.removeItem('pu_invite'); return; }
    catch (e) { /* ask below */ }
  }
  const ov = screen(`<div class="auth-card-title">PayUnite is in beta</div>
    <div class="auth-card-sub">It's invite only for now. Enter the code you were given.</div>
    <form id="invite-form"><input class="auth-input" id="invite-code" name="invite" autocapitalize="characters" spellcheck="false" placeholder="PAY-XXXX-XXXX" aria-label="Invite code">
    <button class="auth-submit">Join the beta</button></form>`);
  const input = ov.querySelector('#invite-code');
  input.value = sessionStorage.getItem('pu_invite') || '';
  input.focus();
  await new Promise(resolve => {
    ov.querySelector('#invite-form').addEventListener('submit', async e => {
      e.preventDefault();
      const error = ov.querySelector('.vault-error'), button = ov.querySelector('.auth-submit');
      const code = I.normalise(input.value);
      error.style.display = 'none';
      if (!code) return;
      button.disabled = true;
      try {
        await store.redeemInvite(uid, code);
        sessionStorage.removeItem('pu_invite');
        resolve();
      } catch (err) {
        button.disabled = false;
        error.textContent = err?.message === 'invite-invalid' || err?.code === 'permission-denied'
          ? 'That code isn\'t valid or has already been used.' : 'Could not check the code. Check your connection and try again.';
        error.style.display = 'block';
      }
    });
  });
  ov.remove();
}

/** Keeps a code from a shared link until the person has signed in. */
export function rememberLinkCode() {
  const code = new URLSearchParams(location.search).get('invite');
  if (!code) return;
  sessionStorage.setItem('pu_invite', I.normalise(code).slice(0, 32));
  history.replaceState(history.state, '', location.pathname);
}

// ── Before sign-up ───────────────────────────────────────────────────────────
/** Puts the code box in front of the Sign up form (styles.css hides the rest). */
export function initSignupGate() {
  const form = $('form-signup'), card = form?.closest('.auth-card');
  if (!card) return;
  const gate = document.createElement('form');
  gate.id = 'signup-gate';
  gate.innerHTML = `<p class="auth-card-sub">PayUnite is in invite-only beta. Enter your code to sign up.</p>
    <div class="auth-error" role="alert"></div>
    <input class="auth-input" id="signup-code" autocapitalize="characters" spellcheck="false" placeholder="PAY-XXXX-XXXX" aria-label="Invite code">
    <button class="auth-submit">Continue</button>`;
  card.appendChild(gate);
  const input = gate.querySelector('#signup-code'), error = gate.querySelector('.auth-error');
  input.value = sessionStorage.getItem('pu_invite') || '';
  gate.addEventListener('submit', async e => {
    e.preventDefault();
    const code = I.normalise(input.value), button = gate.querySelector('button');
    error.style.display = 'none';
    if (!code) return;
    button.disabled = true;
    let result;
    try { result = await store.checkInvite(code); } catch (err) { result = 'offline'; }
    button.disabled = false;
    if (result === 'ok' || result === 'unknown') {
      sessionStorage.setItem('pu_invite', code.slice(0, 32));
      card.classList.add('invite-ok');
      return;
    }
    error.textContent = result === 'bad' ? 'That code isn\'t valid or has already been used.' : 'Could not check the code. Check your connection and try again.';
    error.style.display = 'block';
  });
}

const SEND_ERRORS = {
  email: 'That email address doesn\'t look right.', code: 'That code has already been used.',
  setup: 'Email sending isn\'t set up yet.', admin: 'Only an administrator can send invites.',
};

/** Emails a code through the site's own server. The address isn't stored. */
async function emailInvite(code, email) {
  try {
    const res = await fetch('/api/send-invite', {
      method: 'POST', body: JSON.stringify({ code, email }),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await auth.currentUser.getIdToken()}` },
    });
    const data = await res.json();
    toast(data.ok ? `Invite emailed to ${email}` : SEND_ERRORS[data.error] || 'The email wasn\'t sent. Try again.');
  } catch (e) { toast('The email wasn\'t sent. Use Copy link instead.'); }
}

// ── Administrator ────────────────────────────────────────────────────────────
/** Shows the Settings card only to the administrator. */
export async function showAdminEntry(uid) {
  const card = $('invites-card');
  if (card) card.style.display = (await store.isAdmin(uid)) ? '' : 'none';
}

export async function showInvites() {
  const root = $('invites-content');
  if (!root) return;
  root.innerHTML = '<h1 class="screen-title">Beta invites</h1><div class="skeleton ps-skel"></div>';
  let list;
  try { list = await store.listInvites(); }
  catch (e) { root.innerHTML = '<h1 class="screen-title">Beta invites</h1><p class="ps-small">Only the administrator can see this.</p>'; return; }
  const state = x => (!x.usedBy ? 'Not used yet' : x.active === false ? 'Turned off' : `Joined ${when(x.usedAt)}`);
  root.innerHTML = `<h1 class="screen-title">Beta invites</h1>
    <div class="card"><h2>New invite</h2><form id="invite-new">
      <div class="field"><label for="invite-for">Who is it for?</label><input id="invite-for" class="input-field" maxlength="30" placeholder="First name is enough"></div>
      <div class="field"><label for="invite-email">Email it to them (optional)</label><input id="invite-email" class="input-field" inputmode="email" autocapitalize="off" maxlength="120" autocomplete="off" placeholder="name@example.com"></div>
      <div class="field"><label for="invite-own">Your own code (optional)</label><input id="invite-own" class="input-field" maxlength="32" autocapitalize="characters" placeholder="Leave empty for a random one"></div>
      <p class="sv-error" id="invite-error" role="alert"></p><button class="btn btn-primary ps-wide">Create invite</button></form>
      <p class="ps-small">Each code works once. Random codes are safer than ones you make up.</p></div>
    <div class="card"><h2>Invites</h2>${list.length ? `<ul class="sv-adj">${list.map(x => `<li data-code="${esc(x.code)}" data-user="${esc(x.usedBy || '')}">
      <span><strong>${esc(x.label || 'Unnamed')}</strong> · <code>${esc(x.code)}</code><br><small>${state(x)}</small></span>
      <span class="sv-adj-btns">${!x.usedBy
    ? '<button type="button" class="btn btn-sm btn-outline" data-act="copy">Copy link</button><button type="button" class="btn btn-sm btn-outline" data-act="email">Email</button><button type="button" class="btn btn-sm btn-outline" data-act="delete">Delete</button>'
    : `<button type="button" class="btn btn-sm btn-outline" data-act="${x.active === false ? 'on' : 'off'}">${x.active === false ? 'Turn back on' : 'Turn off access'}</button>`}</span></li>`).join('')}</ul>` : '<p class="ps-small">No invites yet.</p>'}</div>`;

  $('invite-new').addEventListener('submit', async e => {
    e.preventDefault();
    const label = sanitise($('invite-for').value).slice(0, 30), own = I.normalise($('invite-own').value);
    const code = own || I.randomCode();
    const email = $('invite-email').value.trim();
    const problem = !label ? 'Say who it is for.' : own ? I.codeProblem(own) : '';
    if (problem) { $('invite-error').textContent = problem; return; }
    try { await store.createInvite(code, label); }
    catch (err) { $('invite-error').textContent = err?.message === 'invite-exists' ? 'That code already exists.' : 'Could not create it. Check your connection.'; return; }
    if (email) await emailInvite(code, email); else toast(`Invite ${code} created`);
    showInvites();
  });
  root.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const row = e.target.closest('[data-code]'), code = row.dataset.code, user = row.dataset.user;
    try {
      if (act === 'copy') {
        await navigator.clipboard.writeText(`You're invited to the PayUnite beta: ${link(code)} (code ${code})`);
        return toast('Invite copied');
      }
      if (act === 'email') {
        const email = prompt('Email address to send this invite to');
        if (email) await emailInvite(code, email.trim());
        return;
      }
      if (act === 'delete') { if (!confirm('Delete this unused invite?')) return; await store.deleteInvite(code); }
      else { if (act === 'off' && !confirm('Turn off this person\'s access?')) return; await store.setMemberActive(user, act === 'on'); }
      showInvites();
    } catch (err) { toast('That didn\'t work. Check your connection.'); }
  };
}
