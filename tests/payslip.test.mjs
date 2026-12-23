// Run with: node tests/payslip.test.mjs
// Every personal value below is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
globalThis.localStorage = new Proxy({}, {
  get(t, k) {
    if (k === 'getItem') return n => (Object.hasOwn(t, n) ? t[n] : null);
    if (k === 'setItem') return (n, v) => { t[n] = String(v); };
    if (k === 'removeItem') return n => { delete t[n]; };
    return t[k];
  },
});
const logged = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug']) console[m] = (...a) => logged.push(a.join(' '));

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const read = n => readFileSync(new URL('../modules/' + n, import.meta.url), 'utf8');
const P = await import(asModule(read('payslip.js')));

const FAKE = ['QQ123456C', 'QQ 12 34 56 C', 'Jane', 'Example Street', 'Exampletown', 'AB1 2CD', '00-11-22', '12345678', 'EMP0042', '01/02/1990', 'Widgets', 'jane@example.test', '07700 900123', 'ZZ9 9ZZ', '1 Sample Road'];

// Rows of [x, text] pairs become positioned lines.
const page = rows => rows.map((r, i) => ({ page: 1, y: 800 - i * 14, cells: r.map((c, k) => (Array.isArray(c) ? { x: c[0], text: c[1] } : { x: 40 + k * 150, text: c })) }));

const header = [
  ['Example Widgets Ltd'], ['1 Sample Road'], ['Sampleton ZZ9 9ZZ'],
  ['Mrs Jane Example'], ['1 Example Street'], ['Exampletown'], ['AB1 2CD'],
  ['Employee No', 'EMP0042', 'Date of Birth', '01/02/1990'],
  ['NI Number', 'QQ123456C'], ['QQ 12 34 56 C'],
  ['Email: jane@example.test'], ['Phone 07700 900123'],
  ['Bank', 'Sort Code 00-11-22', 'Account No 12345678'],
  [[40, 'Tax Code'], [200, 'Tax Period'], [340, 'Pay Date']],
  [[40, '1257L'], [200, '9'], [340, '23/12/2026']],
  ['Pay Period', '01/12/2026 - 31/12/2026'],
];
const body = [
  ['Description', 'Amount'],
  ['Basic Salary', '£2,333.33'],
  ['Gross Pay', '£2,333.33'],
  ['PAYE Tax', '257.00'],
  ['National Insurance', '102.82'],
  ['NEST Pension (RAS)', '72.53'],
  ['Employer Pension', '54.40'],
  ['Employer NI', '250.00'],
];
const normal = page([...header, ...body, ['Student Loan Plan 2', '2.00'], ['Net Pay', '£1,898.98'], ['Jane Example', '1,898.98']]);
const who = { displayName: 'Jane Example' };

const run = (lines, opts) => { const clean = P.redactLines(lines, who); return { clean, ...P.extractFields(clean, opts) }; };
const text = lines => lines.map(l => l.cells.map(c => c.text).join(' ')).join('\n');
const noFake = (value, where) => { const s = typeof value === 'string' ? value : JSON.stringify(value); for (const f of FAKE) assert.ok(!s.toLowerCase().includes(f.toLowerCase()), `${f} found in ${where}`); };

test('normal payslip', () => {
  const { clean, fields, missing } = run(normal);
  noFake(text(clean), 'redacted text');
  noFake(fields, 'extracted object');
  assert.deepEqual(missing, []);
  assert.equal(fields.gross, 2333.33);
  assert.equal(fields.paye, 257);
  assert.equal(fields.ni, 102.82);
  assert.equal(fields.pensionEmployee, 72.53);
  assert.equal(fields.pensionEmployer, 54.4);
  assert.equal(fields.studentLoan, 2);
  assert.equal(fields.net, 1898.98);
  assert.equal(fields.taxCode, '1257L');
  assert.equal(fields.taxMonth, 9);
  assert.equal(fields.paymentDate, '2026-12-23');
  assert.equal(fields.periodStart, '2026-12-01');
  assert.deepEqual(P.reconcile(fields), []);
});

test('THIS PAY and YTD columns, with employer contributions', () => {
  // Invented figures in a common two-column layout; x positions matter.
  const row = (label, now, ytd) => [[40, label], ...(now ? [[430, now]] : []), ...(ytd ? [[520, ytd]] : [])];
  const slip = page([
    ['Pay Period: 01/12/2026 - 31/12/2026 (Tax Month 9)'],
    ['Payment Date: 22/12/2026', 'Gross Pay: £3,000.00', 'Net Pay: £2,400.00', 'Total Pay: £2,400.00'],
    [[430, 'THIS PAY'], [540, 'YTD']],
    ['EARNINGS'],
    row('Regular Hours', '£3,000.00', '£27,000.00'),
    row('Other Previous Earnings', null, '£500.00'),
    row('TOTAL', '£3,000.00', '£27,500.00'),
    ['DEDUCTIONS'],
    row('PAYE', '£400.00', '£3,600.00'),
    row('Employee National Insurance Contribution - A', '£150.00', '£1,350.00'),
    row('NEST (RAS)', '£50.00', '£450.00'),
    row('Student Loans', null, '£90.00'),
    row('TOTAL', '£600.00', '£5,490.00'),
    ['PAYMENT DETAILS', [540, 'AMOUNT']],
    row('Electronic Transfer', null, '£2,400.00'),
    ['EMPLOYER CONTRIBUTIONS'],
    row('NEST', '£60.00', '£540.00'),
    row('Employer National Insurance Contribution - A', '£300.00', '£2,700.00'),
  ]);
  const { fields } = run(slip);
  assert.equal(fields.paye, 400);
  assert.equal(fields.ni, 150);
  assert.equal(fields.pensionEmployee, 50);
  assert.equal(fields.pensionEmployer, 60);
  assert.equal(fields.employerNi, 300);
  assert.equal(fields.studentLoan, undefined);
  assert.equal(fields.taxMonth, 9);
  assert.deepEqual(fields.otherDeductions, []);
  assert.deepEqual(fields.ytd, { gross: 27500, paye: 3600, ni: 1350, pensionEmployee: 450, studentLoan: 90, pensionEmployer: 540 });
  assert.deepEqual(P.reconcile(fields), []);
});

test('an extra payment counts once and survives payslip changes', () => {
  const month = { id: 1, month: 11, year: 2026, takeHome: 1900, freeMoney: 900, outgoings: 1000, pension: { enabled: false }, studentLoan: { enabled: false } };
  const paid = P.withExtras(month, [{ id: 'a', date: '2026-12-23', amount: 250.5, reason: 'underpayment', onLaterPayslip: true, note: 'Jane Example' }]);
  assert.equal(paid.freeMoney, 1150.5);
  assert.equal(paid.takeHome, 1900);
  noFake(paid, 'extra payment');
  const slip = P.toPayslipRecord({ gross: 2000, net: 1800 }, { id: 's', uploadedAt: 'now' });
  const verified = P.withPayslips(paid, [slip]);
  assert.equal(verified.freeMoney, 1050.5);
  assert.equal(P.withPayslips(verified, []).freeMoney, 1150.5);
  assert.equal(P.withExtras(verified, []).freeMoney, 800);

  const january = { year: 2027, month: 0 };
  assert.match(P.earlyPaymentWarnings({ otherDeductions: [] }, [paid], january)[0], /counted twice/);
  const repaid = run(page([['Gross Pay', '2,250.50'], ['Salary advance', '250.50'], ['Net Pay', '2,000.00']])).fields;
  assert.deepEqual(repaid.otherDeductions, [{ label: 'Advance repayment', amount: 250.5 }]);
  assert.match(P.earlyPaymentWarnings(repaid, [paid], january)[0], /not counted twice/);
});

test('reimbursements are listed and added to total pay', () => {
  const { fields } = run(page([...header, ...body, ['Student Loan', '2.00'], ['Net Pay', '1,898.98'], ['Mileage', '110.00'], ['Expenses reimbursed', '20.00'], ['Total Pay', '2,028.98']]));
  assert.deepEqual(fields.reimbursements, [{ label: 'Mileage', amount: 110 }, { label: 'Expenses', amount: 20 }]);
  assert.equal(fields.totalPay, 2028.98);
  assert.deepEqual(P.reconcile(fields), []);
});

test('bracketed and trailing-minus negatives', () => {
  assert.equal(P.parseMoney('(45.00)'), -45);
  assert.equal(P.parseMoney('45.00-'), -45);
  assert.equal(P.parseMoney('-£1,900.96'), -1900.96);
  assert.equal(P.parseMoney('1900.96'), 1900.96);
  const { fields } = run(page([['Gross Pay', '1000.00'], ['PAYE', '(50.00)'], ['Net Pay', '950.00'], ['Pay Date', '23/12/2026']]));
  assert.equal(fields.paye, 50);
  assert.deepEqual(P.reconcile(fields), []);
});

test('a payslip with no student loan line', () => {
  const { fields } = run(page([...header, ...body, ['Net Pay', '1,900.98']]));
  assert.equal(fields.studentLoan, undefined);
  assert.deepEqual(P.reconcile(fields), []);
  assert.ok(P.payslipWarnings(fields, { studentLoan: true }).some(w => w.includes('student loan')));
});

test('a failed reconciliation is reported with the fields to check', () => {
  const { fields } = run(page([...header, ...body, ['Net Pay', '1,500.00']]));
  const [problem] = P.reconcile(fields);
  assert.ok(problem.fields.includes('net'));
});

test('unknown fields are dropped and unknown labels become Other', () => {
  const rec = P.toPayslipRecord({ gross: 10, net: 10, name: 'Jane Example', niNumber: 'QQ123456C', taxCode: 'QQ123456C', paymentDate: 'Jane', otherDeductions: [{ label: 'Jane Example loan', amount: 5 }], ytd: { gross: 1, name: 'Jane' } }, { id: 'a', uploadedAt: 't' });
  assert.equal(rec.name, undefined);
  assert.equal(rec.taxCode, null);
  assert.equal(rec.paymentDate, null);
  assert.deepEqual(rec.otherDeductions, [{ label: 'Other', amount: 5 }]);
  noFake(rec, 'whitelisted record');
  const { fields } = run(page([['Gross Pay', '1000.00'], ['Sports club', '10.00'], ['Net Pay', '990.00']]));
  assert.deepEqual(fields.otherDeductions, [{ label: 'Other', amount: 10 }]);
});

test('payment dates map to the budgeting month', () => {
  const getPD = (y, m, pd) => { const d = new Date(y, m, pd); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1); return { payDate: d }; };
  assert.deepEqual(P.budgetMonth('2026-06-23', 23, getPD), { year: 2026, month: 5 });
  assert.deepEqual(P.budgetMonth('2026-08-21', 23, getPD), { year: 2026, month: 7 });
  assert.deepEqual(P.budgetMonth('2026-07-31', 1, getPD), { year: 2026, month: 7 });
});

test('the full pipeline never stores or logs personal data, and two payslips add up', async () => {
  const fake = asModule(`
    export const store = {}; export const db = {};
    export const collection = (d, ...p) => ({ path: p.join('/') });
    export const doc = (d, ...p) => ({ path: p.join('/') });
    const snap = p => ({ id: p.split('/').pop(), exists: () => p in store, data: () => structuredClone(store[p]) });
    export const setDoc = async (r, v) => { store[r.path] = structuredClone(v); };
    export const deleteDoc = async r => { delete store[r.path]; };
    export const getDocFromServer = async r => snap(r.path);
    export const getDocsFromServer = async c => { const l = Object.keys(store).filter(k => k.startsWith(c.path + '/')).map(snap); return { forEach: f => l.forEach(f) }; };
    export const writeBatch = () => ({ set() {}, delete() {}, commit: async () => {} });
    export const runTransaction = async () => {};
  `);
  const cryptoUrl = asModule(read('crypto.js'));
  const fb = await import(fake);
  const C = await import(cryptoUrl);
  const S = await import(asModule(read('secure-store.js').replace("'./firebase.js'", `'${fake}'`).replace("'./crypto.js'", `'${cryptoUrl}'`)));
  const kek = await C.deriveKek('a long test passphrase', C.randomBytes(16), 1000);
  C.setDataKey(await C.unwrapDek(await C.wrapDek(await C.generateDek(), kek, 'x'), kek, 'x'));
  S.open('u1');
  await S.loadAll();

  const { fields } = run(normal);
  const first = P.toPayslipRecord(fields, { id: '1', uploadedAt: 'now' });
  const second = P.toPayslipRecord({ gross: 500, net: 400, paye: 100, paymentDate: '2026-12-29' }, { id: '2', uploadedAt: 'now' });
  const month = { id: 5, month: 11, year: 2026, takeHome: 1900, freeMoney: 900, outgoings: 1000, mileage: 0, workExpenses: 0, pension: { enabled: false }, studentLoan: { enabled: false } };
  assert.equal(P.findDuplicate(month, first), undefined);
  const one = P.withPayslips(month, [first]);
  assert.ok(P.findDuplicate(one, first));
  assert.equal(P.findDuplicate(one, second), undefined);
  const two = P.withPayslips(one, [...one.payslips, second]);
  assert.equal(two.takeHome, 2298.98);
  assert.equal(two.freeMoney, 1298.98);
  assert.equal(two.estimate.takeHome, 1900);
  assert.equal(two.source, 'payslip');
  assert.equal(P.withPayslips(two, []).takeHome, 1900);

  const key = await P.employerKey(P.findEmployerName(normal), 'salt');
  assert.match(key, /^[0-9a-f]{64}$/);
  await S.writePrivate('payslipLayouts', { salt: 'salt', maps: { [key]: [P.labelLine(P.redactLines(normal, who), 2, 'net')?.rule].filter(Boolean) } });
  noFake(two, 'object before encryption');
  await S.saveMonth(two);
  noFake(fb.store, 'Firestore');
  assert.ok(!JSON.stringify(fb.store).includes('1898.98'), 'figures must be encrypted');
  noFake(S.readPrivate('payslipLayouts'), 'layout mapping');
  noFake({ ...localStorage }, 'localStorage');
  noFake(logged.join('\n'), 'log output');
});

test('no code in the feature touches IndexedDB, web storage or the console', () => {
  for (const file of ['payslip.js', 'payslip-ui.js']) {
    let source;
    try { source = read(file); } catch (e) { continue; }
    assert.ok(!/indexedDB|localStorage\.|sessionStorage|console\./.test(source), file);
  }
});
