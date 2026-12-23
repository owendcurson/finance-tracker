/**
 * modules/payslip.js
 * Reads payslip text: removes personal information, extracts the figures and
 * folds them into a month record. Pure functions with no imports, so they run
 * under Node. Nothing here stores, logs or sends anything.
 *
 * A "line" is { page, y, cells: [{ x, text }] }. As text, cells are tab-separated.
 */

const REMOVED = '[REMOVED]';

// ── Money and dates ──────────────────────────────────────────────────────────
const MONEY_SRC = '\\(\\s*£?\\s*(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{2}\\s*\\)|-?\\s*£?\\s*-?(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{2}(?!\\d)-?';
const moneyRe = () => new RegExp(MONEY_SRC, 'g');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE_SRC = '\\b(?:\\d{1,2}[\\/.]\\d{1,2}[\\/.]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?[\\s-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\\s-]\\d{2,4})\\b';
const dateRe = () => new RegExp(DATE_SRC, 'gi');

/**
 * @param {string} s - e.g. "£1,900.96", "(45.00)", "12.50-"
 * @returns {number|null}
 */
export function parseMoney(s) {
  const t = String(s).trim();
  if (!new RegExp('^(?:' + MONEY_SRC + ')$').test(t)) return null;
  const n = parseFloat(t.replace(/[^\d.]/g, ''));
  return /^\(|-/.test(t) ? -n : n;
}

/**
 * @param {string} s - UK day-first date in any common form
 * @returns {string|null} YYYY-MM-DD
 */
export function parseDate(s) {
  const t = String(s).trim().toLowerCase();
  let m, y, mo, d;
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [, y, mo, d] = m;
  else if ((m = t.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})$/))) [, d, mo, y] = m;
  else if ((m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]([a-z]{3})[a-z]*[\s-](\d{2,4})$/))) { d = m[1]; mo = MONTHS.indexOf(m[2]) + 1; y = m[3]; }
  else return null;
  y = Number(y); mo = Number(mo); d = Number(d);
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const TAX_CODE = /^(?:[SC]?(?:K?\d{1,4}[LMNT]?|BR|D0|D1|D2|0T|NT))(?:\s*\/?\s*(?:W1|M1|X|CUMUL(?:ATIVE)?|WK1\/MTH1))?$/i;

// ── Redaction ────────────────────────────────────────────────────────────────
// Words that mark a line as payroll content rather than a name or address.
const PAYROLL = /\b(pay|paid|payment|gross|net|nett|tax|paye|ni|nic|insurance|pension|nest|ras|student|loan|sloan|pgl|mileage|expenses?|reimburse\w*|overtime|bonus|salary|basic|deductions?|earnings|allowances?|total|period|date|month|week|code|basis|year|ytd|to date|employer|ers|holiday|sick|commission|units|rate|hours|description|amount|this)\b/i;

const SENSITIVE_LABEL = /(employee\s*(no\b|number|ref|id\b|code|name)|payroll\s*(id\b|no\b|number|ref)|works\s*(no\b|number)|staff\s*(id\b|no\b|number)|clock\s*(no\b|number)|date of birth|\bd\.?o\.?b\b|birth date|phone|telephone|\bmobile\b|e-?mail|\bbank\b(?!\s*holiday)|account\s*(no\b|number|name)|sort\s*code|\bn\.?i\.?\s*(no\b|number|num\b)|national insurance\s*(no\b|number)|\bnino\b|^\s*name\b|\bemployee\s*:|\baddress\b|department|\bdept\b)/i;

const PATTERNS = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/g,                                        // email
  /\b[A-Za-z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-Da-d]\b/g,             // NI number
  /\b(?:GIR\s?0AA|[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2})\b/g,   // postcode
  /\b\d{2}-\d{2}-\d{2}\b/g,                                           // sort code
  /(?:\+44\s?\(?0?\)?\s?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g,  // phone
  /(?<![\d.,])\d{8}(?![\d.,])/g,                                      // account number
  /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.?\s+[A-Z][A-Za-z'’-]*(?:\s+[A-Z][A-Za-z'’.-]*){0,3}/g,
];

const STREET = /\b\d+[A-Za-z]?[\s,]+[A-Za-z'’ -]+\b(street|st|road|rd|avenue|ave|lane|ln|drive|dr|close|court|ct|way|place|pl|crescent|terrace|gardens|grove|hill|park|row|square|walk|mews)\b|\b(flat|apartment|unit)\s+\d+/i;
const COMPANY = /\b(ltd|limited|plc|llp|inc|group|holdings|council|trust|university|college|school|services|solutions)\b\.?/i;

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasMoney = s => moneyRe().test(s);
const isDataCell = s => hasMoney(s) || dateRe().test(s) || TAX_CODE.test(s.trim()) || /^\d{1,2}$/.test(s.trim()) || PAYROLL.test(s);

/**
 * Removes personal information. Returns the same number of lines; a line that
 * was only personal data comes back empty.
 * @param {string} text - Newline-separated lines, tab-separated cells
 * @param {{ displayName?: string }} [who]
 * @returns {string}
 */
export function redactPersonalInfo(text, { displayName = '' } = {}) {
  const names = String(displayName).split(/\s+/).filter(w => w.length >= 2);
  const nameRes = names.map(n => new RegExp('\\b' + escapeRe(n) + '\\b', 'i'));
  const lines = String(text).split('\n');

  // Address blocks: the lines just above a postcode that hold no figures or payroll words.
  const inAddress = new Set();
  lines.forEach((line, i) => {
    PATTERNS[2].lastIndex = 0;
    if (!PATTERNS[2].test(line)) return;
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      if (hasMoney(lines[j]) || PAYROLL.test(lines[j])) break;
      inAddress.add(j);
    }
  });

  return lines.map((line, i) => {
    if (inAddress.has(i)) return '';
    const cells = line.split('\t');
    const money = hasMoney(line);
    const dated = dateRe().test(line);
    // A line with no figures, dates, tax code or payroll words is not needed at all.
    if (!money && !dated && !PAYROLL.test(line) && !cells.some(c => TAX_CODE.test(c.trim()) && /[A-Z]/i.test(c))) return '';

    let dropNext = false;
    const out = cells.map(cell => {
      if (dropNext) {
        dropNext = false;
        if (!hasMoney(cell) && !SENSITIVE_LABEL.test(cell) && !PAYROLL.test(cell)) return REMOVED;
      }
      if (SENSITIVE_LABEL.test(cell)) { dropNext = !/[:\s]\S*\d/.test(cell.replace(SENSITIVE_LABEL, '')); return REMOVED; }
      if (STREET.test(cell) || COMPANY.test(cell) || nameRes.some(r => r.test(cell))) {
        const figures = cell.match(moneyRe());
        return figures ? `${REMOVED} ${figures.join(' ')}` : REMOVED;
      }
      let c = cell;
      PATTERNS.forEach(p => { c = c.replace(p, REMOVED); });
      // Anything left that is neither a figure nor payroll wording is not kept.
      if (!money && !isDataCell(c)) return c.trim() ? REMOVED : c;
      return c;
    });
    return out.every(c => !c.trim() || c.trim() === REMOVED) ? '' : out.join('\t');
  }).join('\n');
}

/**
 * Redacts positioned lines, including values printed underneath a sensitive
 * column heading. Lines left with nothing are removed.
 * @param {Array} lines
 * @param {{ displayName?: string }} [who]
 * @returns {Array}
 */
export function redactLines(lines, who) {
  const clean = redactPersonalInfo(lines.map(l => l.cells.map(c => c.text.replace(/[\t\n]/g, ' ')).join('\t')).join('\n'), who).split('\n');
  return lines.map((line, i) => {
    if (!clean[i]) return null;
    const texts = clean[i].split('\t');
    const above = lines[i - 1];
    const cells = line.cells.map((cell, k) => {
      let text = texts[k] ?? '';
      const underSensitive = above && above.page === line.page && above.cells.some(a => SENSITIVE_LABEL.test(a.text) && !/\d/.test(a.text) && Math.abs(a.x - cell.x) < 25);
      if (underSensitive && !hasMoney(text) && !PAYROLL.test(text)) text = REMOVED;
      return { x: cell.x, text };
    });
    return { page: line.page, y: line.y, cells };
  }).filter(Boolean);
}

/**
 * Finds the employer name, used only to make a one-way layout key.
 * @param {Array} lines - Unredacted
 * @returns {string} Lower-cased name, or ''
 */
export function findEmployerName(lines) {
  for (const l of lines) {
    for (const c of l.cells) {
      const m = c.text.match(/^\s*employer(?:\s+name)?\s*[:\-]\s*(.+)$/i);
      if (m) return m[1].trim().toLowerCase();
    }
    const company = l.cells.find(c => COMPANY.test(c.text) && !hasMoney(c.text));
    if (company) return company.text.trim().toLowerCase();
  }
  return '';
}

/**
 * @param {string} employerName
 * @param {string} salt - Per-user random value
 * @returns {Promise<string>} SHA-256 hex, or '' when no name was found
 */
export async function employerKey(employerName, salt) {
  if (!employerName) return '';
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(employerName.toLowerCase() + salt));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

// ── Field extraction ─────────────────────────────────────────────────────────
const norm = s => String(s).toLowerCase().replace(/\[removed\]/g, ' ').replace(new RegExp(MONEY_SRC, 'g'), ' ')
  .replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Order matters: more specific labels are claimed first.
const MONEY_FIELDS = [
  ['pensionEmployer', /\b(employers?|ers|er|company)('? ?s)? (pension|nest)\b|\b(pension|nest) (employers?|ers|er)\b/],
  ['employerNi',      /\b(employers?|ers|er)('? ?s)? (ni|nic|national insurance)\b/],
  ['studentLoan',     /\b(student loans?|stud loans?|s ?loan|postgrad\w* loans?|pgl)\b/],
  ['pensionEmployee', /\b(nest|ras|pension|net pay arrangement|smart)\b/],
  ['paye',            /\b(paye|p a y e|income tax)\b|^tax( paid| deducted)?$/],
  ['ni',              /\b(national insurance|nat ins|nic|nics|employee ni|ees ni)\b|^ni( contributions?| a)?$/],
  ['totalPay',        /\b(total payment|amount paid|total paid|total pay to you|payment total)\b|^total pay$/],
  ['net',             /\b(nett? pay|take home)\b/],
  ['gross',           /\b(gross pay|total gross|gross earnings|total earnings|total payments|gross total)\b|^gross$/],
];
const YTD_LABEL = /\b(ytd|year to date|to date)\b/;
const EMPLOYEE_FIELDS = ['gross', 'paye', 'ni', 'pensionEmployee', 'pensionEmployer', 'studentLoan', 'net'];

const REIMBURSEMENTS = [['mileage', /\b(mileage|miles)\b/], ['expenses', /\b(expenses?|expense claim)\b/], ['other', /\b(reimburse\w*|refund of)\b/]];
export const SAFE_DEDUCTIONS = [
  ['Union subscription', /\bunion\b/], ['Cycle to work', /\bcycle\b/], ['Childcare', /\bchildcare\b/],
  ['Healthcare', /\b(health ?care|medical|dental)\b/], ['Season ticket', /\bseason ticket\b/],
  ['Charity', /\b(charity|give as you earn|gaye)\b/],
  ['Advance repayment', /\b(advance|paid early|already paid|interim payment)\b/], ['Salary sacrifice', /\b(salary sacrifice|sal sac)\b/],
];
export const SAFE_LABELS = ['PAYE', 'NI', 'NEST', 'Pension', 'Student loan', 'Mileage', 'Expenses', 'Overtime', 'Other', ...SAFE_DEDUCTIONS.map(d => d[0])];
const NOT_A_LINE = /\b(basic|salary|total|units?|rate|hours?|balance|taxable|niable|pensionable|allowance|tax code|period|date)\b/;

const round = n => Math.round(n * 100) / 100;

// Money on the label's row to its right, otherwise the cell printed underneath.
function valuesFor(lines, i, k) {
  const line = lines[i], cell = line.cells[k];
  const own = (cell.text.match(moneyRe()) || []).map(parseMoney);
  if (own.length) return { values: own, how: 'row' };
  const right = [];
  for (let j = k + 1; j < line.cells.length; j++) {
    const found = line.cells[j].text.match(moneyRe());
    if (found) right.push(...found.map(parseMoney));
    else if (/[a-z]{3}/i.test(line.cells[j].text)) break; // the next label starts here
  }
  if (right.length) return { values: right, how: 'row' };
  const below = lines[i + 1];
  if (below && below.page === line.page) {
    const under = below.cells.filter(c => parseMoney(c.text) !== null && Math.abs(c.x - cell.x) < 45)
      .sort((a, b) => Math.abs(a.x - cell.x) - Math.abs(b.x - cell.x))[0];
    if (under) return { values: [parseMoney(under.text)], how: 'below' };
  }
  return { values: [], how: null };
}

function textAfter(lines, i, k, label, test) {
  const line = lines[i];
  const same = line.cells[k].text.replace(label, ' ');
  const candidates = [same, ...line.cells.slice(k + 1).map(c => c.text)];
  for (const t of candidates) { const v = test(t); if (v) return v; }
  const below = lines[i + 1];
  if (below && below.page === line.page) {
    for (const c of below.cells) if (Math.abs(c.x - line.cells[k].x) < 45) { const v = test(c.text); if (v) return v; }
  }
  return null;
}

const firstDate = t => { const m = t.match(dateRe()); return m ? parseDate(m[0]) : null; };
const firstCode = t => {
  const m = t.replace(/[:\-]/g, ' ').trim().match(/^([SC]?(?:K?\d{1,4}[LMNT]?|BR|D0|D1|D2|0T|NT))\b(?:\s*\/?\s*(W1|M1|X|cumulative|cumul))?/i);
  if (!m || /^\d{1,2}$/.test(m[1])) return null;
  return { code: m[1].toUpperCase(), basis: m[2] ? (/^cum/i.test(m[2]) ? 'Cumulative' : m[2].toUpperCase()) : 'Cumulative' };
};

/**
 * Separates a "year to date" column from the current figures. Returns the lines
 * without it, plus each line's year-to-date figure by line number.
 */
function splitColumns(lines) {
  const toDate = {};
  const boundary = {}; // per page
  const current = lines.map((line, i) => {
    const ytdHead = line.cells.find(c => /^(ytd|year to date|to date)$/.test(norm(c.text)));
    const nowHead = line.cells.find(c => /^(this pay|this period|this month|current|amount)$/.test(norm(c.text)));
    if (ytdHead && nowHead && ytdHead.x > nowHead.x) { boundary[line.page] = (ytdHead.x + nowHead.x) / 2; return line; }
    const edge = boundary[line.page];
    if (edge === undefined) return line;
    const cells = line.cells.filter(c => {
      if (c.x <= edge || parseMoney(c.text) === null) return true;
      toDate[i] = parseMoney(c.text);
      return false;
    });
    return { ...line, cells };
  });
  return { current, toDate };
}

/**
 * Pulls the figures out of redacted lines.
 * @param {Array} lines - Output of redactLines
 * @param {{ mapping?: Array<{field: string, label: string, below: boolean}>, ocr?: boolean }} [opts]
 * @returns {{ fields: object, confidence: object, missing: string[] }}
 */
export function extractFields(lines, { mapping = [], ocr = false } = {}) {
  const f = { otherDeductions: [], reimbursements: [], overtime: 0, ytd: {} };
  const conf = {};
  const set = (key, value, c) => {
    if (value === null || value === undefined || f[key] !== undefined && key !== 'overtime') return;
    f[key] = value; conf[key] = round(c * (ocr ? 0.7 : 1));
  };
  const { current: rows, toDate: toDateRows } = splitColumns(lines);
  lines = rows;
  let inYtdSection = false;
  let section = '';
  const unknown = [];

  lines.forEach((line, i) => {
    const whole = norm(line.cells.map(c => c.text).join(' '));
    if (/^(year to date|ytd|totals to date)( totals| figures| summary)?$/.test(whole)) { inYtdSection = true; return; }
    if (/^(this period|this month|payments|deductions|earnings)\b/.test(whole)) inYtdSection = false;
    const heading = whole.match(/^(employer contributions|employers contributions|earnings|payments|deductions|payment details)\b/);
    if (heading) section = heading[1].startsWith('employer') ? 'employer' : heading[1];
    if (toDateRows[i] !== undefined) {
      const rowLabel = norm(line.cells.map(c => c.text).join(' '));
      let field = MONEY_FIELDS.find(([, re]) => re.test(rowLabel))?.[0];
      if (section === 'employer') field = field === 'pensionEmployee' ? 'pensionEmployer' : field === 'ni' ? 'employerNi' : field;
      if (rowLabel === 'total' && section === 'earnings') field = 'gross';
      if (EMPLOYEE_FIELDS.includes(field)) f.ytd[field] ??= toDateRows[i];
    }

    line.cells.forEach((cell, k) => {
      const label = norm(cell.text);
      if (!label || !/[a-z]/.test(label)) return;

      if (/\btax code\b/.test(label)) {
        const v = textAfter(lines, i, k, /tax\s*code\s*[:\-]?/i, firstCode);
        if (v) { set('taxCode', v.code, 0.95); f.taxBasis ??= v.basis; }
      }
      if (/\b(pay date|payment date|date paid|date of payment|paid on)\b/.test(label)) set('paymentDate', textAfter(lines, i, k, /^\D*?(date|on)\s*[:\-]?/i, firstDate), 0.95);
      if (/\b(period start|start date|period from)\b/.test(label)) set('periodStart', textAfter(lines, i, k, /^\D+/, firstDate), 0.9);
      if (/\b(period end\w*|end date|period to)\b/.test(label)) set('periodEnd', textAfter(lines, i, k, /^\D+/, firstDate), 0.9);
      if (/\bpay period\b/.test(label)) {
        const row = line.cells.slice(k).map(c => c.text).join(' ').match(dateRe());
        if (row && row.length >= 2) { set('periodStart', parseDate(row[0]), 0.9); set('periodEnd', parseDate(row[1]), 0.9); }
      }
      const inline = cell.text.match(/\btax (?:month|period)\s*[:\-]?\s*(\d{1,2})(?![\d\/.])/i);
      if (inline && +inline[1] >= 1 && +inline[1] <= 12) set('taxMonth', +inline[1], 0.95);
      if (/\b(tax month|tax period|month no|month number|period no|period number)\b/.test(label)) {
        const n = textAfter(lines, i, k, /^\D+/, t => { const m = t.trim().match(/^(\d{1,2})$/); return m && +m[1] >= 1 && +m[1] <= 12 ? +m[1] : null; });
        set('taxMonth', n, 0.9);
      }

      const { values, how } = valuesFor(lines, i, k);
      if (!values.length) return;
      const base = how === 'below' ? 0.6 : 0.95;
      const isYtd = inYtdSection || YTD_LABEL.test(label);
      const current = values[values.length - 1];
      const plainLabel = label.replace(YTD_LABEL, '').trim();
      let field = MONEY_FIELDS.find(([, re]) => re.test(plainLabel))?.[0];
      // A pension or NI line under "Employer contributions" is the employer's.
      if (section === 'employer') field = field === 'pensionEmployee' ? 'pensionEmployer' : field === 'ni' ? 'employerNi' : field;
      const storeYtd = (key, v) => { const name = key === 'pensionEmployee' || key === 'pensionEmployer' || EMPLOYEE_FIELDS.includes(key) ? key : null; if (name) f.ytd[name] ??= v; };

      if (field) {
        if (isYtd) { storeYtd(field, values[values.length - 1]); return; }
        const fuzzy = plainLabel.split(' ').length > 4 ? 0.8 : 1;
        set(field, field === 'net' || field === 'gross' || field === 'totalPay' ? current : Math.abs(current), base * fuzzy);
        return;
      }
      if (isYtd) return;
      const reimbursement = REIMBURSEMENTS.find(([, re]) => re.test(label));
      if (reimbursement) {
        const name = { mileage: 'Mileage', expenses: 'Expenses', other: 'Other' }[reimbursement[0]];
        f.reimbursements.push({ label: name, amount: Math.abs(current) });
        conf.reimbursements = round(base * (ocr ? 0.7 : 1));
        return;
      }
      if (/\b(overtime|bonus|commission)\b/.test(label)) { f.overtime = round(f.overtime + current); conf.overtime = round(base * (ocr ? 0.7 : 1)); return; }
      const safe = SAFE_DEDUCTIONS.find(([, re]) => re.test(label));
      if (safe) { f.otherDeductions.push({ label: safe[0], amount: Math.abs(current) }); return; }
      if (!NOT_A_LINE.test(label) && current !== 0) unknown.push(Math.abs(current));
    });
  });

  // Lines the user labelled on an earlier payslip from the same employer.
  mapping.forEach(m => {
    for (let i = 0; i < lines.length; i++) {
      const k = lines[i].cells.findIndex(c => norm(c.text) === m.label);
      if (k < 0) continue;
      const { values } = valuesFor(lines, i, k);
      if (values.length) { f[m.field] = values[values.length - 1]; conf[m.field] = 0.9; break; }
    }
  });

  // Unrecognised amounts count as "Other" deductions only if they exactly explain the gap to net pay.
  if (f.gross !== undefined && f.net !== undefined && unknown.length && unknown.length <= 12) {
    const gap = round(f.gross - knownDeductions(f) - f.net);
    if (gap > 0) {
      for (let mask = 1; mask < (1 << unknown.length); mask++) {
        const chosen = unknown.filter((_, n) => mask & (1 << n));
        if (Math.abs(chosen.reduce((a, b) => a + b, 0) - gap) <= 0.01) {
          chosen.forEach(amount => f.otherDeductions.push({ label: 'Other', amount }));
          break;
        }
      }
    }
  }

  const reimbursed = f.reimbursements.reduce((a, r) => a + r.amount, 0);
  if (f.totalPay === undefined && f.net !== undefined) { f.totalPay = round(f.net + reimbursed); conf.totalPay = conf.net; }
  const missing = ['gross', 'net', 'paymentDate'].filter(k => f[k] === undefined);
  return { fields: f, confidence: conf, missing };
}

const knownDeductions = f => ['paye', 'ni', 'pensionEmployee', 'studentLoan'].reduce((a, k) => a + (f[k] || 0), 0)
  + (f.otherDeductions || []).reduce((a, d) => a + d.amount, 0);

/**
 * Lines the user can tap to label: only those carrying a figure or a date, so
 * names and addresses are never shown.
 * @param {Array} lines - Redacted
 * @returns {Array<{index: number, text: string}>}
 */
export function labellableLines(lines) {
  return lines.map((l, index) => ({
    index,
    text: l.cells.map(c => c.text).filter(t => t !== REMOVED).join('   ').replaceAll(REMOVED, '').trim(),
  })).filter(l => hasMoney(l.text));
}

/**
 * Turns a tapped line into a field value and a reusable label pattern.
 * The pattern holds words only, never figures.
 * @returns {{ value: number, rule: {field: string, label: string} } | null}
 */
export function labelLine(lines, index, field) {
  const line = lines[index];
  for (let k = 0; k < line.cells.length; k++) {
    const label = norm(line.cells[k].text);
    if (!label || !/[a-z]{2}/.test(label)) continue;
    const { values } = valuesFor(lines, index, k);
    if (values.length) return { value: values[values.length - 1], rule: { field, label: label.replace(/\d+/g, '').trim() } };
  }
  return null;
}

/**
 * @param {object} p - Extracted or edited fields
 * @returns {Array<{fields: string[], message: string}>} Failed checks
 */
export function reconcile(p) {
  const problems = [];
  if (p.gross === undefined || p.net === undefined) return problems;
  if (Math.abs(round(p.gross - knownDeductions(p)) - p.net) > 0.01) {
    problems.push({ fields: ['gross', 'paye', 'ni', 'pensionEmployee', 'studentLoan', 'net'], message: 'Gross pay minus deductions does not equal net pay.' });
  }
  const reimbursed = (p.reimbursements || []).reduce((a, r) => a + r.amount, 0);
  if (p.totalPay !== undefined && Math.abs(round(p.net + reimbursed) - p.totalPay) > 0.01) {
    problems.push({ fields: ['net', 'reimbursements', 'totalPay'], message: 'Net pay plus reimbursements does not equal total pay.' });
  }
  return problems;
}

// ── Whitelist ────────────────────────────────────────────────────────────────
const NUMBERS = ['gross', 'paye', 'ni', 'pensionEmployee', 'pensionEmployer', 'studentLoan', 'net', 'overtime', 'totalPay'];
const DATES = ['periodStart', 'periodEnd', 'paymentDate'];
const num = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7 ? round(v) : 0);
const list = (items, allowed) => (Array.isArray(items) ? items : []).filter(i => num(i.amount) !== 0)
  .map(i => ({ label: allowed.includes(i.label) ? i.label : 'Other', amount: num(i.amount) }));

/**
 * Builds the only object that is ever saved. Unknown fields are dropped and
 * unknown labels become "Other".
 * @param {object} input
 * @param {{ id: string, uploadedAt: string }} meta
 * @returns {object}
 */
export function toPayslipRecord(input, { id, uploadedAt }) {
  const out = { id: String(id), uploadedAt: String(uploadedAt) };
  DATES.forEach(k => { out[k] = /^\d{4}-\d{2}-\d{2}$/.test(input[k]) ? input[k] : null; });
  const month = Number(input.taxMonth);
  out.taxMonth = Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
  const code = String(input.taxCode || '').trim().toUpperCase();
  out.taxCode = TAX_CODE.test(code) ? code : null;
  NUMBERS.forEach(k => { out[k] = num(input[k]); });
  out.otherDeductions = list(input.otherDeductions, SAFE_LABELS);
  out.reimbursements = list(input.reimbursements, ['Mileage', 'Expenses', 'Other']);
  out.ytd = {};
  EMPLOYEE_FIELDS.forEach(k => { if (typeof input.ytd?.[k] === 'number') out.ytd[k] = num(input.ytd[k]); });
  return out;
}

// ── Month record ─────────────────────────────────────────────────────────────
/**
 * The budgeting month a payment belongs to. A pay day moved back over a month
 * end still counts for the month it was due.
 * @param {string} paymentDate - YYYY-MM-DD
 * @param {number} payDay
 * @param {(y: number, m: number, pd: number) => {payDate: Date}} getPD
 * @returns {{ year: number, month: number }}
 */
export function budgetMonth(paymentDate, payDay, getPD) {
  const [y, m, d] = paymentDate.split('-').map(Number);
  const next = new Date(y, m, 1);
  const moved = getPD(next.getFullYear(), next.getMonth(), payDay).payDate;
  if (moved.getFullYear() === y && moved.getMonth() === m - 1 && moved.getDate() === d) {
    return { year: next.getFullYear(), month: next.getMonth() };
  }
  return { year: y, month: m - 1 };
}

/** @returns {object|undefined} A stored payslip that looks like the same one */
export function findDuplicate(entry, p) {
  return (entry?.payslips || []).find(x => x.periodStart === p.periodStart && x.periodEnd === p.periodEnd
    && (p.periodEnd || x.paymentDate === p.paymentDate) && Math.abs(x.net - p.net) < 0.01);
}

/** Adds up all of a month's payslips. */
export function payslipTotals(payslips) {
  const t = { gross: 0, paye: 0, ni: 0, pensionEmployee: 0, pensionEmployer: 0, studentLoan: 0, net: 0, overtime: 0, totalPay: 0, mileage: 0, expenses: 0, otherReimbursed: 0, otherDeductions: 0 };
  payslips.forEach(p => {
    NUMBERS.forEach(k => { t[k] += p[k] || 0; });
    p.otherDeductions.forEach(d => { t.otherDeductions += d.amount; });
    p.reimbursements.forEach(r => { t[r.label === 'Mileage' ? 'mileage' : r.label === 'Expenses' ? 'expenses' : 'otherReimbursed'] += r.amount; });
  });
  Object.keys(t).forEach(k => { t[k] = round(t[k]); });
  return t;
}

const ESTIMATED = ['takeHome', 'freeMoney', 'mileage', 'workExpenses', 'pension', 'studentLoan'];

// ── Money paid outside a payslip ─────────────────────────────────────────────
const REASONS = ['underpayment', 'other'];

export const extraTotal = entry => round((entry?.extraPayments || []).reduce((a, x) => a + x.amount, 0));

/**
 * Sets a month's extra payments, for example an underpayment put right by bank
 * transfer. They add to free money and leave take-home as the payslip shows it.
 * Only these fields are kept.
 * @param {object} entry
 * @param {Array<{id, date, amount, reason, onLaterPayslip}>} items
 * @returns {object}
 */
export function withExtras(entry, items) {
  const clean = items.filter(x => num(x.amount) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(x.date)).map(x => ({
    id: String(x.id), date: x.date, amount: num(x.amount),
    reason: REASONS.includes(x.reason) ? x.reason : 'other', onLaterPayslip: !!x.onLaterPayslip,
  }));
  const out = { ...entry, freeMoney: round((entry.freeMoney || 0) - extraTotal(entry) + clean.reduce((a, x) => a + x.amount, 0)) };
  delete out.extraPayments;
  return clean.length ? { ...out, extraPayments: clean } : out;
}

/**
 * Warns when a payslip may include money the user has already been sent.
 * @param {object} p - Payslip fields
 * @param {Array} history - Month records
 * @param {{ year: number, month: number }} month - Month the payslip is for
 * @returns {string[]}
 */
export function earlyPaymentWarnings(p, history, { year, month }) {
  const index = h => h.year * 12 + h.month, now = year * 12 + month;
  const out = [];
  history.filter(h => index(h) < now && index(h) >= now - 2).forEach(h => {
    (h.extraPayments || []).filter(x => x.onLaterPayslip).forEach(x => {
      const repaid = (p.otherDeductions || []).some(d => d.label === 'Advance repayment' && Math.abs(d.amount - x.amount) < 0.01);
      out.push(repaid
        ? `This payslip takes back the ${gbp(x.amount)} you were sent early, so it is not counted twice.`
        : `You were sent ${gbp(x.amount)} on ${x.date.split('-').reverse().join('/')} ahead of a payslip. Check this one takes it off again. If net pay includes it, remove that extra payment so it is not counted twice.`);
    });
  });
  return out;
}

/**
 * Returns a copy of a month using actual payslip figures, keeping the original
 * estimate. With no payslips the estimate is restored.
 * @param {object} entry
 * @param {Array} payslips
 * @returns {object}
 */
export function withPayslips(entry, payslips) {
  // Work on the month without its extra payments, then put them back.
  const extras = entry.extraPayments || [];
  return withExtras(applyPayslips(withExtras(entry, []), payslips), extras);
}

function applyPayslips(entry, payslips) {
  const estimate = entry.estimate || Object.fromEntries(ESTIMATED.map(k => [k, entry[k] ?? null]));
  const out = { ...entry };
  delete out.estimate; delete out.payslips; delete out.source;
  if (!payslips.length) {
    ESTIMATED.forEach(k => { if (estimate[k] !== null) out[k] = estimate[k]; });
    return { ...out, source: 'estimate' };
  }
  const t = payslipTotals(payslips);
  const reimbursed = t.mileage + t.expenses + t.otherReimbursed;
  return {
    ...out,
    takeHome: t.net,
    mileage: t.mileage,
    workExpenses: round(t.expenses + t.otherReimbursed),
    freeMoney: round(t.net + reimbursed - (entry.outgoings || 0)),
    pension: t.pensionEmployee || t.pensionEmployer
      ? { ...(estimate.pension || {}), enabled: true, employeeCost: t.pensionEmployee, employerMonthly: t.pensionEmployer }
      : { enabled: false },
    studentLoan: t.studentLoan
      ? { ...(estimate.studentLoan || {}), enabled: true, monthlyUG: t.studentLoan, monthlyPGL: 0 }
      : { enabled: false },
    estimate, payslips, source: 'payslip',
  };
}

// ── Checks shown as warnings ─────────────────────────────────────────────────
const QE_LOWER = 520, QE_UPPER = 4189.17; // as in tracker.js
const gbp = n => '£' + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * @param {object} p - Payslip fields
 * @param {{ salary?: number, taxCode?: string, studentLoan?: boolean, month?: object }} saved
 * @returns {string[]}
 */
export function payslipWarnings(p, { salary = 0, taxCode = '', studentLoan = false, month = null } = {}) {
  const out = [];
  if (salary && p.gross && Math.abs(p.gross - (p.overtime || 0) - salary / 12) > 1) {
    out.push(`Your payslip shows ${gbp(p.gross)} gross but your saved salary is ${gbp(salary).replace('.00', '')} a year (${gbp(salary / 12)} a month). A pay change may not have been processed.`);
  }
  if (taxCode && p.taxCode && p.taxCode.replace(/\s/g, '') !== taxCode.toUpperCase().replace(/\s/g, '')) {
    out.push(`Your payslip tax code is ${p.taxCode} but your saved tax code is ${taxCode.toUpperCase()}.`);
  }
  const qualifying = Math.max(0, Math.min(p.gross || 0, QE_UPPER) - QE_LOWER);
  // Relief-at-source deductions are 80% of the contribution, so allow for that.
  if (p.pensionEmployee && p.pensionEmployee < qualifying * 0.05 * 0.8 - 0.01) out.push('Your pension contribution looks below the auto-enrolment minimum. Check with your employer.');
  const expected = month?.estimate || month;
  const paid = k => (p.reimbursements || []).some(r => r.label === k);
  if (month?.overtime > 0 && !p.overtime) out.push('You saved an overtime claim for this month, but the payslip shows none.');
  if (expected?.mileage > 0 && !paid('Mileage')) out.push('You saved a mileage claim for this month, but the payslip does not include it.');
  if (month?.togExpenses && expected?.workExpenses > 0 && !paid('Expenses')) out.push('You saved an expenses claim for this month, but the payslip does not include it.');
  if (studentLoan && !p.studentLoan) out.push('You have a student loan saved, but the payslip shows no deduction.');
  return out;
}

/** @returns {string} Why a payslip differs from the estimate */
export function likelyCauses(entry) {
  const t = payslipTotals(entry.payslips), e = entry.estimate || {}, causes = [];
  if (entry.payslips.some(p => p.taxCode && !/^1257L/.test(p.taxCode))) causes.push('your tax code');
  if (Math.abs(t.pensionEmployee - (e.pension?.enabled ? e.pension.employeeCost : 0)) > 1) causes.push('pension');
  if (Math.abs(t.studentLoan - (e.studentLoan?.enabled ? (e.studentLoan.monthlyUG || 0) + (e.studentLoan.monthlyPGL || 0) : 0)) > 1) causes.push('student loan');
  if ((entry.overtime > 0) !== (t.overtime > 0)) causes.push('overtime');
  if (Math.abs((e.mileage || 0) - t.mileage) > 1 || Math.abs((e.workExpenses || 0) - t.expenses) > 1) causes.push('expenses or mileage');
  return causes.length ? causes.join(', ') : 'tax or National Insurance';
}
