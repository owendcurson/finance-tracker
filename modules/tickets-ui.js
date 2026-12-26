/**
 * modules/tickets-ui.js
 * The administrators' list of feedback tickets. firestore.rules stops anyone
 * else reading them; hiding the page is only for tidiness.
 */

import { $, esc, toast } from './utils.js';
import * as store from './secure-store.js';

const STATUS = { open: 'Open', progress: 'In progress', closed: 'Closed' };
const when = t => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
let filter = 'open';

const replyLink = t => `mailto:${encodeURIComponent(t.email).replace('%40', '@')}?subject=${encodeURIComponent(`[${t.id}] Your PayUnite feedback`)}`;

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
      <p class="tk-message">${esc(t.message)}</p>
      <p class="ps-small">${esc(t.name || 'No name')} · <span class="tk-email">${esc(t.email)}</span><br>Page ${esc(t.page || '-')} · Version ${esc(t.version || '-')}</p>
      <div class="field"><label>Status<select class="input-field" name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${(t.status || 'open') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <div class="field"><label>Who is dealing with it<input class="input-field" name="assignee" maxlength="30" value="${esc(t.assignee || '')}"></label></div>
      <div class="field"><label>Private note (admins only)<textarea class="input-field" name="note" rows="2" maxlength="1000">${esc(t.note || '')}</textarea></label></div>
      <div class="tk-buttons"><button type="button" class="btn btn-sm btn-primary" data-act="save">Save</button>
      ${t.email ? `<a class="btn btn-sm btn-outline" href="${esc(replyLink(t))}">Reply</a>` : ''}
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
      } else {
        const value = name => card.querySelector(`[name="${name}"]`).value.trim();
        const changes = { status: value('status'), assignee: value('assignee'), note: value('note') };
        await store.updateTicket(ticket.id, changes);
        Object.assign(ticket, changes);
        toast(`${ticket.id} saved`);
      }
      draw(root, all);
    } catch (err) { toast('That didn\'t work. Check your connection.'); }
  };
}
