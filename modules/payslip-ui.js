/**
 * modules/payslip-ui.js
 * Upload, labelling and review screens. The file and its text exist only in
 * local variables while being read; only the review draft is held, and it is
 * cleared on leaving.
 */

import { state } from './state.js';
import { $, fmt, esc, toast, fdl, ds } from './utils.js';
import { MF, MS } from './constants.js';
import { getPD, movedReason } from './payday.js';
import { cTax, cNI, cTaxWithCode, parseTaxCode } from './tax.js';
import * as store from './secure-store.js';
import { randomBytes, toBase64 } from './crypto.js';
import * as P from './payslip.js';

const PDF = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const PDF_SRI = 'sha512-q+4liFwdPC/bNdhUpZx6aXDx/h77yEQtn4I1slHydcbZK34nLaR3cAeYSJshoxIOq3mjEf7xJE8YWIUHMn+oCQ==';
const WORKER_SRI = 'sha512-BbrZ76UNZq5BhH7LL7pn9A4TKQpQeNCHOo65/akfelcIBbcVvYWOFQKPXIrykE3qZxYjmDX573oa4Ywsc7rpTw==';
const OCR = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/';
const OCR_SRI = 'sha256-qOKZGNCYsrBuEBK9rv+0rsBEXF1WVHCQI+C9H0QqgOg=';
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 6;
const LOW = 0.75;

const MONEY_INPUTS = [['gross', 'Gross pay'], ['paye', 'Income tax (PAYE)'], ['ni', 'National Insurance'], ['pensionEmployee', 'Your pension'],
  ['pensionEmployer', 'Employer pension'], ['studentLoan', 'Student loan'], ['overtime', 'Overtime and bonus'], ['net', 'Net pay'], ['totalPay', 'Total paid']];
const LABEL_CHOICES = [['gross', 'Gross pay'], ['net', 'Net pay'], ['paye', 'Income tax'], ['ni', 'National Insurance'], ['pensionEmployee', 'Your pension'],
  ['pensionEmployer', 'Employer pension'], ['studentLoan', 'Student loan'], ['overtime', 'Overtime'], ['totalPay', 'Total paid']];

let draft = null;   // whitelisted figures plus the redacted figure lines needed for labelling
let target = null;  // month chosen before uploading
let session = 0;    // bumps whenever the user leaves, so late results are ignored

const root = () => $('payslip-content');
const go = path => import('./router.js').then(m => m.navigate(path));

/** Forgets everything read from a file. */
export function leave() {
  session++;
  draft = null;
  const input = $('ps-file'); if (input) input.value = '';
  const el = root(); if (el) el.innerHTML = '';
}

/** Opens the upload screen, optionally for one saved month. */
export function startUpload(monthId) {
  const h = state.financeHistory.find(e => e.id === monthId);
  target = h ? { month: h.month, year: h.year } : null;
  $('detail-modal')?.classList.remove('open');
  go('/payslips/upload');
}

function loadVerified(src, integrity) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)?.dataset.ok) return resolve();
    const s = document.createElement('script');
    s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous';
    s.onload = () => { s.dataset.ok = '1'; resolve(); };
    s.onerror = () => { s.remove(); reject(new Error('library')); };
    document.head.appendChild(s);
  });
}

// The worker script is loaded as an ordinary script so it is integrity-checked too.
const loadPdf = () => loadVerified(PDF + 'pdf.worker.min.js', WORKER_SRI).then(() => loadVerified(PDF + 'pdf.min.js', PDF_SRI));

// ── Upload screen ────────────────────────────────────────────────────────────
export function showUpload() {
  draft = null;
  loadPdf().catch(() => {});
  root().innerHTML = `
    <h1 class="screen-title">Upload payslip${target ? ` for ${MF[target.month]} ${target.year}` : ''}</h1>
    <p class="ps-notice"><i class="ti ti-shield-lock"></i> Your payslip is read on your device and never uploaded. Personal details like your name, address and NI number are removed and never stored.</p>
    <label class="card ps-drop" id="ps-drop" for="ps-file">
      <i class="ti ti-file-upload"></i>
      <strong>Choose a payslip</strong>
      <span>PDF, or a JPG or PNG photo. You can also drag it here.</span>
      <input type="file" id="ps-file" accept="application/pdf,image/jpeg,image/png" hidden>
    </label>
    <p class="ps-small">Photos and scans are less accurate, so check every figure.</p>
    <div id="ps-status" role="status"></div>`;
  const drop = $('ps-drop');
  $('ps-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) handle(f); });
  ['dragover', 'dragleave', 'drop'].forEach(type => drop.addEventListener(type, e => {
    e.preventDefault();
    drop.classList.toggle('over', type === 'dragover');
    if (type === 'drop' && e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]);
  }));
}

function status(html) { const el = $('ps-status'); if (el) el.innerHTML = html; }
const skeleton = text => `<p class="ps-small">${text}</p><div class="skeleton ps-skel"></div><div class="skeleton ps-skel"></div><div class="skeleton ps-skel"></div>`;
const failure = text => `<div class="ps-warn"><strong>We couldn't read this file.</strong><br>${text}</div>`;

function askPassword(wrong) {
  return new Promise(resolve => {
    status(`<form class="card" id="ps-pass"><p>${wrong ? 'That password did not work. Try again.' : 'This PDF has a password.'}</p>
      <input type="password" class="input-field" id="ps-pass-input" autocomplete="off" aria-label="PDF password">
      <button class="btn btn-primary">Open</button></form>`);
    $('ps-pass-input').focus();
    $('ps-pass').addEventListener('submit', e => { e.preventDefault(); resolve($('ps-pass-input').value); status(skeleton('Reading your payslip…')); });
  });
}

// Groups positioned words into rows, joining words that sit close together.
function toLines(words, page, tolerance = 3) {
  const rows = [];
  words.sort((a, b) => b.y - a.y || a.x - b.x).forEach(w => {
    const row = rows.find(r => Math.abs(r.y - w.y) <= tolerance);
    if (row) row.words.push(w); else rows.push({ y: w.y, words: [w] });
  });
  return rows.map(r => {
    const cells = [];
    r.words.sort((a, b) => a.x - b.x).forEach(w => {
      const last = cells[cells.length - 1];
      // A normal space is narrower than the text is tall; a column gap is wider.
      if (last && w.x - last.end < Math.max(6, (w.h || 0) * 0.9)) { last.text += ' ' + w.str; last.end = w.x + w.w; }
      else cells.push({ x: w.x, end: w.x + w.w, text: w.str });
    });
    return { page, y: r.y, cells: cells.map(({ x, text }) => ({ x, text })) };
  });
}

async function ocr(images, mine) {
  await loadVerified(OCR + 'tesseract.min.js', OCR_SRI);
  const worker = await window.Tesseract.createWorker('eng', 1, {
    workerPath: OCR + 'worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    cacheMethod: 'none', // keep the engine from writing to IndexedDB
  });
  const lines = [];
  try {
    for (let i = 0; i < images.length && mine === session; i++) {
      const { data } = await worker.recognize(images[i].source);
      const scale = 600 / images[i].width;
      lines.push(...toLines(data.words.map(w => ({ str: w.text, x: w.bbox.x0 * scale, w: (w.bbox.x1 - w.bbox.x0) * scale, h: (w.bbox.y1 - w.bbox.y0) * scale, y: -w.bbox.y1 * scale })), i + 1, 6));
    }
  } finally {
    await worker.terminate();
  }
  return lines;
}

async function readPdf(file, mine) {
  await loadPdf();
  const task = window.pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  task.onPassword = (provide, reason) => askPassword(reason === 2).then(provide);
  const doc = await task.promise;
  try {
    const count = Math.min(doc.numPages, MAX_PAGES);
    let lines = [], chars = 0;
    for (let n = 1; n <= count; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const words = content.items.filter(i => i.str.trim()).map(i => ({ str: i.str.trim(), x: i.transform[4], y: i.transform[5], w: i.width, h: i.height }));
      chars += words.reduce((a, w) => a + w.str.length, 0);
      lines = lines.concat(toLines(words, n));
    }
    if (chars > 60) return { lines, scanned: false };

    status(skeleton('This is a scan, so it takes longer. Check every figure afterwards.'));
    const images = [];
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n), viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      images.push({ source: canvas, width: canvas.width });
    }
    try { return { lines: await ocr(images, mine), scanned: true }; }
    finally { images.forEach(i => { i.source.width = i.source.height = 0; }); }
  } finally {
    await task.destroy();
  }
}

async function readImage(file, mine) {
  status(skeleton('Reading your photo. Photos are less accurate, so check every figure.'));
  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  bitmap.close();
  return { lines: await ocr([{ source: file, width }], mine), scanned: true };
}

const layouts = () => store.readPrivate('payslipLayouts') || { salt: toBase64(randomBytes(16)), maps: {} };

async function handle(file) {
  const isPdf = file.type === 'application/pdf';
  if (!isPdf && !/^image\/(jpeg|png)$/.test(file.type)) return status(failure('Use a PDF, JPG or PNG.'));
  if (file.size > MAX_BYTES) return status(failure('That file is over 10 MB.'));
  const mine = ++session;
  status(skeleton('Reading your payslip…'));
  try {
    let { lines, scanned } = isPdf ? await readPdf(file, mine) : await readImage(file, mine);
    if (mine !== session) return;
    // Personal details are removed before anything else looks at the text.
    const employer = P.findEmployerName(lines);
    const clean = P.redactLines(lines, { displayName: state.currentUser?.displayName || '' });
    lines = null;
    const saved = layouts();
    const key = await P.employerKey(employer, saved.salt);
    const { fields, confidence, missing } = P.extractFields(clean, { mapping: saved.maps[key] || [], ocr: scanned });
    if (mine !== session) return;
    draft = { fields, confidence, key, scanned, salt: saved.salt, lines: clean, rules: [] };
    if (missing.length) showLabelling(missing);
    else go('/payslips/review');
  } catch (e) {
    if (mine !== session) return;
    status(failure(e?.message === 'library' ? 'The reader could not load. Check your connection.' : 'Try the original PDF from your employer, or a clearer photo.'));
  }
}

// ── "Tap a line" screen ──────────────────────────────────────────────────────
function showLabelling(missing) {
  const names = { gross: 'gross pay', net: 'net pay', paymentDate: 'pay date' };
  root().innerHTML = `
    <h1 class="screen-title">Help us read it</h1>
    <p class="ps-notice">We couldn't find the ${missing.map(m => names[m]).join(', ')}. Tap a line and say what it is.</p>
    <div class="ps-lines">${P.labellableLines(draft.lines).map(l => `<button type="button" class="ps-line" data-i="${l.index}">${esc(l.text)}</button>`).join('') || '<p>No figures were found.</p>'}</div>
    <div id="ps-pick"></div>
    <button class="btn btn-primary" id="ps-continue">Continue to review</button>`;
  root().querySelectorAll('.ps-line').forEach(btn => btn.addEventListener('click', () => {
    const pick = $('ps-pick');
    pick.innerHTML = `<div class="card ps-pick"><label for="ps-field">This line is</label>
      <select id="ps-field" class="input-field"><option value="">Choose…</option>${LABEL_CHOICES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>`;
    pick.scrollIntoView({ block: 'nearest' });
    $('ps-field').addEventListener('change', e => {
      const result = e.target.value && P.labelLine(draft.lines, Number(btn.dataset.i), e.target.value);
      if (!result) return;
      draft.fields[result.rule.field] = result.value;
      draft.confidence[result.rule.field] = 0.9;
      draft.rules = draft.rules.filter(r => r.field !== result.rule.field).concat(result.rule);
      btn.classList.add('done');
      pick.innerHTML = '';
    });
  }));
  $('ps-continue').addEventListener('click', () => go('/payslips/review'));
}

// ── Review ───────────────────────────────────────────────────────────────────
const savedSalary = () => Number(store.readPrivate('draft')?.salary) || state.financeHistory[0]?.salary || 0;
const savedCode = () => { const t = store.readPrivate('taxCode'); return t?.enabled === false ? '' : (t?.code || t?.raw || ''); };
const monthRecord = (year, month) => state.financeHistory.find(h => h.year === year && h.month === month);

// What PayUnite expected for the month, broken down for comparison.
function estimateFor(entry) {
  const e = entry?.estimate || entry;
  const salary = entry?.salary || savedSalary();
  const extra = (entry?.overtime || 0) + (entry?.bonus || 0);
  const code = parseTaxCode(savedCode());
  const tax = v => cTaxWithCode(v, code) / 12;
  const gross = salary / 12 + (entry?.estimate && !entry.togOvertime ? 0 : extra);
  const pension = e?.pension?.enabled ? e.pension.employeeCost || 0 : 0;
  const sl = e?.studentLoan?.enabled ? (e.studentLoan.monthlyUG || 0) + (e.studentLoan.monthlyPGL || 0) : 0;
  const incomeTax = tax(salary) + (cTax(salary + extra * 12) - cTax(salary)) / 12;
  const ni = (cNI(salary) + (cNI(salary + extra * 12) - cNI(salary))) / 12;
  return {
    gross, paye: incomeTax, ni, pensionEmployee: pension, studentLoan: sl,
    net: entry ? e.takeHome || 0 : gross - incomeTax - ni - pension - sl,
    expenses: (e?.mileage || 0) + (e?.workExpenses || 0), overtime: extra,
  };
}

const input = (id, label, value, type = 'number', low = false) => `<div class="field ps-field${low ? ' low' : ''}" data-field="${id}"><label for="ps-${id}">${label}</label>
  <input id="ps-${id}" class="input-field" type="${type}" ${type === 'number' ? 'step="0.01" inputmode="decimal"' : ''} value="${esc(value ?? '')}">${low ? '<small>Please check</small>' : ''}</div>`;

const itemRows = (kind, items, choices) => items.map((item, i) => `<div class="ps-item">
  <select class="input-field" data-${kind}-label="${i}" aria-label="Type">${choices.map(c => `<option${c === item.label ? ' selected' : ''}>${c}</option>`).join('')}</select>
  <input class="input-field" type="number" step="0.01" data-${kind}-amount="${i}" value="${item.amount}" aria-label="Amount"></div>`).join('');

export function showReview() {
  if (!draft) return go('/payslips/upload');
  const f = draft.fields, c = draft.confidence;
  const paid = f.paymentDate ? P.budgetMonth(f.paymentDate, state.payDay, getPD) : null;
  const month = target || paid || { month: new Date().getMonth(), year: new Date().getFullYear() };
  const low = k => f[k] === undefined || (c[k] ?? 1) < LOW;
  root().innerHTML = `
    <h1 class="screen-title">Review payslip</h1>
    ${draft.scanned ? '<p class="ps-notice">Read from a photo or scan, so check every figure against your payslip.</p>' : ''}
    <div id="ps-warnings"></div>
    <form id="ps-form">
      <div class="card">
        <h2>Month</h2>
        <div class="ps-grid">
          <div class="field"><label for="ps-month">Month</label><select id="ps-month" class="input-field">${MF.map((m, i) => `<option value="${i}"${i === month.month ? ' selected' : ''}>${m}</option>`).join('')}</select></div>
          <div class="field"><label for="ps-year">Year</label><input id="ps-year" class="input-field" type="number" value="${month.year}"></div>
          ${input('paymentDate', 'Payment date', f.paymentDate, 'date', low('paymentDate'))}
          ${input('periodStart', 'Period start', f.periodStart, 'date')}
          ${input('periodEnd', 'Period end', f.periodEnd, 'date')}
          ${input('taxMonth', 'Tax month', f.taxMonth, 'number')}
          ${input('taxCode', 'Tax code', f.taxCode, 'text', f.taxCode !== undefined && low('taxCode'))}
        </div>
        ${f.taxBasis ? `<p class="ps-small">Tax basis: ${esc(f.taxBasis)}</p>` : ''}
      </div>
      <div class="card">
        <h2>Figures</h2>
        <div class="ps-grid">${MONEY_INPUTS.map(([k, label]) => input(k, label, f[k], 'number', f[k] !== undefined ? (c[k] ?? 1) < LOW : k === 'gross' || k === 'net')).join('')}</div>
        ${f.employerNi !== undefined ? `<p class="ps-small">Employer National Insurance: ${fmt(f.employerNi)} (shown for reference, not saved)</p>` : ''}
        ${f.otherDeductions.length ? `<h3>Other deductions</h3>${itemRows('ded', f.otherDeductions, P.SAFE_LABELS)}` : ''}
        ${f.reimbursements.length ? `<h3>Reimbursements</h3>${itemRows('reim', f.reimbursements, ['Mileage', 'Expenses', 'Other'])}` : ''}
        ${Object.keys(f.ytd).length ? `<h3>Year to date</h3><div class="ps-grid">${MONEY_INPUTS.filter(([k]) => k in f.ytd).map(([k, label]) => input('ytd-' + k, label, f.ytd[k])).join('')}</div>` : ''}
      </div>
      <div class="card"><h2>Estimate and actual</h2><div class="table-wrap"><table class="ps-table" id="ps-compare"></table></div></div>
      <button class="btn btn-primary ps-wide" id="ps-confirm">Confirm and update</button>
      <button type="button" class="btn btn-outline ps-wide" id="ps-cancel">Cancel</button>
    </form>`;
  $('ps-form').addEventListener('input', refresh);
  $('ps-form').addEventListener('submit', e => { e.preventDefault(); confirmSave(); });
  $('ps-cancel').addEventListener('click', () => { leave(); go('/history'); });
  refresh();
}

function readForm() {
  const value = id => $('ps-' + id)?.value ?? '';
  const number = id => (value(id) === '' ? undefined : Number(value(id)));
  const items = kind => [...root().querySelectorAll(`[data-${kind}-amount]`)].map(el => ({
    label: root().querySelector(`[data-${kind}-label="${el.dataset[kind + 'Amount']}"]`).value, amount: Number(el.value) || 0,
  }));
  const out = { paymentDate: value('paymentDate'), periodStart: value('periodStart'), periodEnd: value('periodEnd'), taxMonth: number('taxMonth'), taxCode: value('taxCode'), ytd: {} };
  MONEY_INPUTS.forEach(([k]) => { out[k] = number(k); const y = number('ytd-' + k); if (y !== undefined) out.ytd[k] = y; });
  out.otherDeductions = items('ded');
  out.reimbursements = items('reim');
  return out;
}

const chosenMonth = () => ({ month: Number($('ps-month').value), year: Number($('ps-year').value) });

function refresh() {
  const p = readForm(), { month, year } = chosenMonth(), entry = monthRecord(year, month);
  const problems = P.reconcile(p);
  root().querySelectorAll('.ps-field').forEach(el => el.classList.toggle('bad', problems.some(x => x.fields.includes(el.dataset.field))));
  const sl = store.readPrivate('studentLoan');
  const warnings = P.payslipWarnings(p, { salary: entry?.salary || savedSalary(), taxCode: savedCode(), studentLoan: !!sl?.enabled, month: entry });
  warnings.push(...P.earlyPaymentWarnings(p, state.financeHistory, { year, month }));
  if (p.paymentDate && /^\d{4}-/.test(p.paymentDate)) {
    const due = P.budgetMonth(p.paymentDate, state.payDay, getPD);
    if (due.month !== month || due.year !== year) warnings.push(`This payslip was paid in ${MF[due.month]} ${due.year}, not ${MF[month]} ${year}.`);
  }
  $('ps-warnings').innerHTML = [...problems.map(x => x.message), ...warnings].map(w => `<div class="ps-warn">${esc(w)}</div>`).join('')
    + (entry ? '' : `<div class="ps-warn">There is no record for ${MF[month]} ${year}. Saving will create one from this payslip.</div>`);

  const est = estimateFor(entry);
  const paidBack = (p.reimbursements || []).reduce((a, r) => a + r.amount, 0);
  const rows = [['Gross', 'gross'], ['Tax', 'paye'], ['NI', 'ni'], ['Pension', 'pensionEmployee'], ['Student loan', 'studentLoan'], ['Net', 'net'], ['Expenses', 'expenses'], ['Overtime', 'overtime']];
  $('ps-compare').innerHTML = '<tr><th></th><th>PayUnite estimate</th><th>Payslip</th><th>Difference</th></tr>' + rows.map(([label, k]) => {
    const actual = k === 'expenses' ? paidBack : p[k] || 0, diff = actual - est[k];
    const known = !!(entry || savedSalary());
    return `<tr><td>${label}</td><td>${known ? fmt(est[k]) : '–'}</td><td>${fmt(actual)}</td><td>${!known || Math.abs(diff) < 0.005 ? '–' : (diff < 0 ? '−' : '+') + fmt(diff)}</td></tr>`;
  }).join('');
  $('ps-confirm').textContent = entry ? 'Confirm and update' : `Create ${MF[month]} ${year} and save`;
}

function newMonth(year, month, p) {
  const pay = getPD(year, month);
  const salary = savedSalary() || Math.round((p.gross || 0) * 12);
  const entry = {
    id: Date.now(), month, year, label: MS[month] + ' ' + year,
    payDate: ds(pay.payDate), payDateLong: fdl(pay.payDate), payDateMoved: pay.moved,
    payDateReason: pay.moved ? movedReason(pay.original) : '', payDayUsed: state.payDay, salary,
    togExpenses: false, workExpenses: 0, togMileage: false, miles: 0, togOvertime: false, overtime: 0, togBonus: false, bonus: 0,
    mileage: 0, outgoings: 0, pots: [], pension: { enabled: false }, studentLoan: { enabled: false },
  };
  const tax = cTaxWithCode(salary, parseTaxCode(savedCode()));
  entry.takeHome = entry.freeMoney = Math.round((salary - tax - cNI(salary)) / 12 * 100) / 100;
  return entry;
}

async function confirmSave() {
  if (!draft) return;
  const p = readForm(), { month, year } = chosenMonth();
  if (!(p.net > 0) || !(p.gross > 0)) return toast('Enter gross pay and net pay first');
  if (!p.paymentDate) return toast('Enter the payment date first');
  if (!(year >= 2020 && year <= 2035)) return toast('Check the year');
  const record = P.toPayslipRecord(p, { id: Date.now(), uploadedAt: new Date().toISOString() });
  const existing = monthRecord(year, month);
  let slips = existing?.payslips || [];
  const same = P.findDuplicate(existing, record);
  if (same) {
    if (!confirm('You have already added a payslip for this period with the same net pay. Replace it?')) return;
    slips = slips.filter(x => x.id !== same.id);
  }
  const entry = P.withPayslips(existing || newMonth(year, month, p), [...slips, record]);
  const button = $('ps-confirm');
  button.disabled = true;
  const { rules, key, salt } = draft;
  try {
    await store.saveMonth(entry);
  } catch (e) {
    button.disabled = false;
    return toast('Could not save. Check your connection and try again.');
  }
  state.financeHistory = existing ? state.financeHistory.map(h => h.id === entry.id ? entry : h)
    : [entry, ...state.financeHistory].sort((a, b) => b.id - a.id);
  if (rules.length && key) {
    const saved = layouts();
    saved.salt = salt;
    saved.maps[key] = (saved.maps[key] || []).filter(r => !rules.some(n => n.field === r.field)).concat(rules);
    store.writePrivate('payslipLayouts', saved).catch(() => {});
  }
  leave();
  target = null;
  toast('Payslip saved for ' + entry.label);
  go('/history');
}

/** Returns a month to PayUnite's own estimate. */
export async function removePayslips(id) {
  const h = state.financeHistory.find(e => e.id === id);
  if (!h?.payslips || !confirm(`Remove the payslip figures for ${MF[h.month]} ${h.year} and go back to the estimate?`)) return;
  const entry = P.withPayslips(h, []);
  try { await store.saveMonth(entry); } catch (e) { return toast('Could not save. Check your connection and try again.'); }
  state.financeHistory = state.financeHistory.map(e => e.id === id ? entry : e);
  $('detail-modal')?.classList.remove('open');
  const { renderDashHistory } = await import('./history.js');
  renderDashHistory();
  toast('Back to the estimate');
}

// ── Extra payments ───────────────────────────────────────────────────────────
async function saveExtras(h, items, message) {
  const entry = P.withExtras(h, items);
  try { await store.saveMonth(entry); }
  catch (e) { return toast('Could not save. Check your connection and try again.'); }
  state.financeHistory = state.financeHistory.map(e => e.id === h.id ? entry : e);
  const { viewEntry, renderDashHistory } = await import('./history.js');
  renderDashHistory();
  viewEntry(h.id);
  toast(message);
}

/** Shows the extra payment form inside the month detail window. */
export function addExtraForm(id) {
  const h = state.financeHistory.find(e => e.id === id);
  const slot = $('extra-slot');
  if (!h || !slot) return;
  slot.innerHTML = `<form class="card" id="extra-form">
    <div class="ps-grid">
      <div class="field"><label for="extra-amount">Amount received</label><input id="extra-amount" class="input-field" type="number" step="0.01" min="0.01" inputmode="decimal" required></div>
      <div class="field"><label for="extra-date">Date received</label><input id="extra-date" class="input-field" type="date" value="${ds(new Date())}" required></div>
      <div class="field"><label for="extra-reason">Why</label><select id="extra-reason" class="input-field"><option value="underpayment">Underpayment put right</option><option value="other">Other payment</option></select></div>
    </div>
    <label class="ps-small"><input type="checkbox" id="extra-later" checked> This will also show on a later payslip</label>
    <button class="btn btn-primary ps-wide">Save payment</button>
  </form>`;
  $('extra-amount').focus();
  $('extra-form').addEventListener('submit', e => {
    e.preventDefault();
    const item = { id: Date.now(), amount: Number($('extra-amount').value), date: $('extra-date').value, reason: $('extra-reason').value, onLaterPayslip: $('extra-later').checked };
    if (!(item.amount > 0 && item.amount < 100000)) return toast('Enter the amount you received');
    e.submitter.disabled = true;
    saveExtras(h, [...(h.extraPayments || []), item], 'Extra payment added');
  });
}

export function removeExtra(monthId, extraId) {
  const h = state.financeHistory.find(e => e.id === monthId);
  if (!h || !confirm('Remove this extra payment?')) return;
  saveExtras(h, (h.extraPayments || []).filter(x => x.id !== String(extraId)), 'Extra payment removed');
}
