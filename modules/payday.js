/**
 * modules/payday.js
 * Pay-date calculation engine for UK PAYE workers.
 *
 * Exports: initBH, isWD, getPD, getNextPD, movedReason, taxYearStart, inTaxYear, ytdMonths
 *
 * The user sets a pay rule: a date (e.g. 23rd), the last weekday of the month,
 * or every 1, 2 or 4 weeks. If a pay date falls on a
 * weekend or UK bank holiday the pay date is moved to the preceding working day.
 *
 * initBH() works out the England and Wales bank holidays across a ±2 year
 * window — call it at startup. One-off holidays (such as a coronation) need
 * adding to ONE_OFF below when GOV.UK announces them.
 */

import { BH, MF, MS, DN } from './constants.js';
import { state } from './state.js';
import { ds, os, fdl, fds } from './utils.js';

const ONE_OFF = {}; // 'YYYY-MM-DD': 'Name'

/** Easter Sunday (Gregorian calendar). */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** @returns {Object<string, string>} England and Wales bank holidays for a year */
export function bankHolidays(y) {
  const out = {};
  const add = (d, name) => { out[ds(d)] = name; };
  // A holiday on a weekend moves to the next free weekday.
  const fixed = (month, day, name) => {
    const d = new Date(y, month, day);
    while (d.getDay() === 0 || d.getDay() === 6 || out[ds(d)]) d.setDate(d.getDate() + 1);
    add(d, name);
  };
  const monday = (month, fromEnd) => {
    const d = fromEnd ? new Date(y, month + 1, 0) : new Date(y, month, 1);
    while (d.getDay() !== 1) d.setDate(d.getDate() + (fromEnd ? -1 : 1));
    return d;
  };
  const sunday = easter(y);
  fixed(0, 1, "New Year's Day");
  add(new Date(y, sunday.getMonth(), sunday.getDate() - 2), 'Good Friday');
  add(new Date(y, sunday.getMonth(), sunday.getDate() + 1), 'Easter Monday');
  add(monday(4, false), 'the early May bank holiday');
  add(monday(4, true), 'the spring bank holiday');
  add(monday(7, true), 'the summer bank holiday');
  // Boxing Day first when Christmas is on a Sunday, so it keeps the Monday.
  if (new Date(y, 11, 25).getDay() === 0) { fixed(11, 26, 'Boxing Day'); fixed(11, 25, 'Christmas Day'); }
  else { fixed(11, 25, 'Christmas Day'); fixed(11, 26, 'Boxing Day'); }
  return { ...out, ...Object.fromEntries(Object.entries(ONE_OFF).filter(([k]) => k.startsWith(`${y}-`))) };
}

/** Fills the BH lookup for the current ±2 year window. */
export function initBH() {
  const year = new Date().getFullYear();
  for (let y = year - 2; y <= year + 2; y++) Object.assign(BH, bankHolidays(y));
}

/**
 * Returns true if the given date is a working day (Monday–Friday, not a bank holiday).
 * @param {Date} date
 * @returns {boolean}
 */
export function isWD(date) {
  const day = date.getDay();
  return day >= 1 && day <= 5 && !BH[ds(date)];
}

/** @returns {number} Days between pays for a weekly pattern, or 0 for a monthly one */
export function everyDays(pd = state.payDay) {
  return Number(/^every:(7|14|28):\d{4}-\d\d-\d\d$/.exec(pd)?.[1] || 0);
}

/** The dates pay is due in a month, before weekends and holidays. */
function dueDates(year, month, pd) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  const last = /^last:([1-5])$/.exec(pd);
  if (last) {
    const d = new Date(year, month, lastDay);
    while (d.getDay() !== Number(last[1])) d.setDate(d.getDate() - 1);
    return [d];
  }
  const every = everyDays(pd);
  if (every) {
    const [y, m, d] = pd.split(':')[2].split('-').map(Number);
    // Whole days in UTC, so the clocks changing can't shift a date.
    const anchor = Date.UTC(y, m - 1, d) / 86400000, first = Date.UTC(year, month, 1) / 86400000;
    const dates = [];
    for (let n = anchor + Math.ceil((first - anchor) / every) * every; n < first + lastDay; n += every) {
      dates.push(new Date(year, month, n - first + 1));
    }
    return dates;
  }
  return [new Date(year, month, Math.min(Number(pd) || 23, lastDay))];
}

/**
 * Calculates the actual pay date for a given month, accounting for weekends
 * and bank holidays. If the due date is not a working day, the result is moved
 * back to the nearest preceding working day. Where a month has several pays,
 * this is the next one still to come, or the last if they have all passed.
 *
 * @param {number} year  - Full year (e.g. 2026)
 * @param {number} month - Month index 0–11
 * @param {number|string} [pd]  - Pay rule (see payday-ui.js), defaults to state.payDay
 * @returns {{ payDate: Date, original: Date, moved: boolean }}
 */
export function getPD(year, month, pd, today = new Date()) {
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const pays = dueDates(year, month, pd ?? state.payDay).map(original => {
    const t = new Date(original);
    while (!isWD(t)) t.setDate(t.getDate() - 1);
    return { payDate: t, original, moved: t.getTime() !== original.getTime() };
  });
  return pays.find(p => p.payDate >= from) || pays[pays.length - 1];
}

/**
 * Calculates the pay date for the month after the given month/year.
 * @param {number} year
 * @param {number} month - 0–11
 * @param {number} [pd]
 * @returns {{ payDate: Date, original: Date, moved: boolean }}
 */
export function getNextPD(year, month, pd) {
  let nextMonth = month + 1;
  let nextYear  = year;
  if (nextMonth > 11) { nextMonth = 0; nextYear++; }
  return getPD(nextYear, nextMonth, pd);
}

/**
 * Returns a human-readable reason why a pay date was moved.
 * @param {Date} original - The nominal pay date before adjustment
 * @param {number} [pd]
 * @returns {string} e.g. "23rd falls on a Saturday"
 */
export function movedReason(original, pd) {
  pd = pd ?? state.payDay;
  const actualDay = original.getDate();
  const suffix = actualDay + os(actualDay);
  const day    = original.getDay();
  const key    = ds(original);
  if (day === 0) return `${suffix} falls on a Sunday`;
  if (day === 6) return `${suffix} falls on a Saturday`;
  if (BH[key])   return `${suffix} is ${BH[key]}`;
  return `${suffix} is a non-working day`;
}

/**
 * Returns the start date of the UK tax year that contains the given date.
 * The UK tax year runs 6 April to 5 April the following year.
 * @param {Date} date
 * @returns {Date} The 6 April that opened the current tax year
 */
export function taxYearStart(date) {
  const year  = date.getFullYear();
  const start = new Date(year, 3, 6); // April 6
  if (date < start) return new Date(year - 1, 3, 6);
  return start;
}

/**
 * Returns true if the given month record falls within the tax year starting at `start`.
 * @param {{ year: number, month: number }} monthRecord
 * @param {Date} start - Tax year start date from taxYearStart()
 * @returns {boolean}
 */
export function inTaxYear(monthRecord, start) {
  const end    = new Date(start.getFullYear() + 1, 3, 5); // April 5 following year
  const recDate = new Date(monthRecord.year, monthRecord.month, 15);
  return recDate >= new Date(start.getFullYear(), start.getMonth(), 1) && recDate <= end;
}

/**
 * Returns the month records in state.financeHistory that fall within the
 * current UK tax year.
 * @returns {Array} Subset of state.financeHistory
 */
export function ytdMonths() {
  const start = taxYearStart(new Date());
  return state.financeHistory.filter(h => inTaxYear(h, start));
}
