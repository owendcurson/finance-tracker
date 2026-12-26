/**
 * modules/tickets-ui.js
 * The administrators' list of feedback tickets. firestore.rules stops anyone
 * else reading them; hiding the page is only for tidiness.
 */

import { $, esc, toast } from './utils.js';
import * as store from './secure-store.js';
import { auth } from './firebase.js';

const STATUS = { open: 'Open', progress: 'In progress', closed: 'Closed' };
const when = t => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
let filter = 'open';

const me = () => (auth.currentUser?.displayName || auth.currentUser?.email || 'Admin').split(' ')[0];
const replied = t => (t.history || []).some(h => h.type === 'reply');
const entry = (type, text) => ({ type, text, by: me() });

function historyList(t) {
  const items = t.history || [];
  if (!items.length) return '';
  return `<ul class="tk-history">${items.map(h => `<li class="${h.type === 'reply' ? 'tk-reply' : ''}"><small>${esc(h.by)} ${h.type === 'reply' ? 'replied' : ''} · ${esc(when(h.at))}</small><span>${esc(h.text)}</span></li>`).join('')}</ul>`;
}

/** @returns {Promise<boolean>} Whether the email went */
async function sendReply(id, message) {
  try {
    const res = await fetch('/api/ticket-reply', {
      method: 'POST', body: JSON.stringify({ id, message }),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await auth.currentUser.getIdToken()}` },
    });
    return res.ok && (await res.json()).ok === true;
  } catch (e) { return false; }
}

export async function showTickets() {
  const root = $('tickets-content');
  if (!root) return;
  root.innerHTML = '<h1 class="screen-title">Tickets</h1><div class="skeleton ps-skel"></div>';
  let all;
  try { all = await store.listTickets(); }
  catch (e) { root.innerHTML = '<h1 class="screen-title">Tickets</h1><p class="ps-small">Only an administrator can see this. If you are one, check the latest database rules are published.</p>'; return; }
  draw(root, all);
}

function draw(root, all) {
  const list = all.filter(t => (t.status || 'open') === filter);
  root.innerHTML = `<h1 class="screen-title">Tickets</h1>
    <div class="tk-tabs">${Object.entries(STATUS).map(([k, v]) => `<button type="button" class="btn btn-sm ${k === filter ? 'btn-primary' : 'btn-outline'}" data-filter="${k}" aria-pressed="${k === filter}">${v} (${all.filter(t => (t.status || 'open') === k).length})</button>`).join('')}</div>
    ${list.length ? list.map(t => `<div class="card tk" data-id="${esc(t.id)}">
      <div class="tk-head"><h2>${esc(t.id)} · ${esc(t.kind)}</h2><small>${esc(when(t.createdAt))}</small></div>
      <span class="tk-mark ${replied(t) ? 'done' : ''}">${replied(t) ? 'Replied' : 'Awaiting reply'}</span>
      <p class="tk-message">${esc(t.message)}</p>
      <p class="ps-small">${esc(t.name || 'No name')} · <span class="tk-email">${esc(t.email)}</span><br>Page ${esc(t.page || '-')} · Version ${esc(t.version || '-')}</p>
      ${historyList(t)}
      ${t.email ? `<div class="field"><label>Reply by email<textarea class="input-field" name="reply" rows="4" maxlength="4000" placeholder="The greeting and sign-off are added for you."></textarea></label></div>
      <div class="tk-buttons"><button type="button" class="btn btn-sm btn-primary" data-act="reply">Send reply</button></div>` : ''}
      <div class="field"><label>Status<select class="input-field" name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${(t.status || 'open') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <div class="field"><label>Who is dealing with it<input class="input-field" name="assignee" maxlength="30" value="${esc(t.assignee || '')}"></label></div>
      <div class="field"><label>Private note (admins only)<textarea class="input-field" name="note" rows="2" maxlength="1000">${esc(t.note || '')}</textarea></label></div>
      <div class="tk-buttons"><button type="button" class="btn btn-sm btn-primary" data-act="save">Save</button>
      <button type="button" class="btn btn-sm btn-outline" data-act="delete">Delete</button></div></div>`).join('') : `<p class="ps-small">No ${STATUS[filter].toLowerCase()} tickets.</p>`}`;

  root.onclick = async e => {
    const tab = e.target.closest('[data-filter]');
    if (tab) { filter = tab.dataset.filter; return draw(root, all); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const card = e.target.closest('[data-id]'), ticket = all.find(t => t.id === card.dataset.id);
    try {
      if (act === 'delete') {
        if (!confirm(`Delete ${ticket.id} for good?`)) return;
        await store.deleteTicket(ticket.id);
        all = all.filter(t => t !== ticket);
      } else if (act === 'reply') {
        const box = card.querySelector('[name="reply"]'), message = box.value.trim();
        if (!message) return toast('Write a reply first.');
        const button = card.querySelector('[data-act="reply"]');
        button.disabled = true;
        if (!(await sendReply(ticket.id, message))) { button.disabled = false; return toast('The reply wasn\'t sent. Try again.'); }
        const changes = { status: ticket.status === 'closed' ? 'closed' : 'progress', assignee: ticket.assignee || me() };
        try {
          ticket.history = await store.updateTicket(ticket.id, changes, [entry('reply', message)]);
          Object.assign(ticket, changes);
          filter = changes.status;
          toast('Reply sent');
        } catch (err) { button.disabled = false; box.value = ''; return toast('Sent, but not saved on the ticket. Check the database rules are published.'); }
      } else {
        const value = name => card.querySelector(`[name="${name}"]`).value.trim();
        const changes = { status: value('status'), assignee: value('assignee'), note: value('note') };
        const done = [];
        if (changes.status !== (ticket.status || 'open')) done.push(entry('status', `Changed ${STATUS[ticket.status || 'open']} to ${STATUS[changes.status]}`));
        if (changes.assignee !== (ticket.assignee || '')) done.push(entry('assignee', changes.assignee ? `Given to ${changes.assignee}` : 'Unassigned'));
        if (changes.note !== (ticket.note || '')) done.push(entry('note', 'Updated the private note'));
        ticket.history = await store.updateTicket(ticket.id, changes, done);
        Object.assign(ticket, changes);
        toast(`${ticket.id} saved`);
      }
      draw(root, all);
    } catch (err) { toast('That didn\'t work. Check your connection.'); }
  };
}
