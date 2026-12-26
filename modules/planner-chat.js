/**
 * modules/planner-chat.js
 * Understands what is typed into the Savings Planner. Pattern matching only:
 * pure, on the device, no AI service and no network.
 */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const iso = d => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));

// What a cost might be called, and which type it is.
const THINGS = [
  [/\bmot\b/i, 'MOT', 'car'], [/\bcar service\b|\bservice on (?:the|my) car\b/i, 'Car service', 'car'], [/\btyres?\b/i, 'Tyres', 'car'], [/\b(car repair|garage|car)\b/i, 'Car repair', 'car'],
  [/\b(holiday|trip|flights?|vacation|getaway)\b/i, 'Holiday', 'holiday'],
  [/\bboiler\b/i, 'Boiler repair', 'repair'], [/\broof\b/i, 'Roof repair', 'repair'], [/\bwashing machine\b/i, 'Washing machine', 'repair'], [/\b(repair|fix\w*|broke\w*)\b/i, 'Repair', 'repair'],
  [/\b(tax|council tax|bill|insurance)\b/i, 'Bill', 'bill'],
  [/\b(christmas|xmas)\b/i, 'Christmas', 'other'], [/\bwedding\b/i, 'Wedding', 'other'], [/\b(laptop|computer)\b/i, 'Laptop', 'other'], [/\bphone\b/i, 'New phone', 'other'], [/\b(vet|dog|cat)\b/i, 'Vet', 'other'], [/\bbirthday\b/i, 'Birthday', 'other'],
];

/**
 * @param {string} text
 * @param {string} today - YYYY-MM-DD
 * @returns {{ date: string|null, rest: string }} `rest` is the text without the date
 */
export function readDate(text, today) {
  const [y, m, d] = today.split('-').map(Number);
  const now = utc(y, m - 1, d);
  const s = ' ' + text.toLowerCase() + ' ';
  const done = (date, match) => ({ date: iso(date), rest: s.replace(match, ' ').trim() });
  // The next time that day and month comes round.
  const next = (month, day, year) => {
    if (year) return utc(year, month, day || 1);
    const last = day || new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
    return utc(utc(y, month, last) < now ? y + 1 : y, month, day || 1);
  };
  let x;
  if ((x = s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) return done(next(x[2] - 1, +x[1], x[3] ? (+x[3] < 100 ? 2000 + +x[3] : +x[3]) : 0), x[0]);
  if ((x = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?:\\s+(20\\d\\d))?\\b`)))) return done(next(MONTHS.findIndex(n => n.startsWith(x[2].slice(0, 3))), +x[1], +x[3] || 0), x[0]);
  if ((x = s.match(/\bend of (?:the |this )?year\b/))) return done(utc(y, 11, 31), x[0]);
  if ((x = s.match(/\bend of next year\b/))) return done(utc(y + 1, 11, 31), x[0]);
  if ((x = s.match(/\bin (\d{1,2}|a|one|two|three|four|five|six) (day|week|month|year)s?\b/))) {
    const n = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }[x[1]] || +x[1];
    if (x[2] === 'month') return done(utc(y, m - 1 + n, d), x[0]);
    return done(utc(y, m - 1, d + n * ({ day: 1, week: 7, year: 365 }[x[2]])), x[0]);
  }
  if ((x = s.match(/\bnext (week|month|year)\b/))) return done(x[1] === 'week' ? utc(y, m - 1, d + 7) : x[1] === 'month' ? utc(y, m, d) : utc(y + 1, m - 1, d), x[0]);
  if ((x = s.match(new RegExp(`\\b(?:(by|in|for|before|this|next|until)\\s+)?${MONTH_RE}(?:\\s+(20\\d\\d))?\\b`))) && (x[2] !== 'may' || x[1] || x[3])) {
    return done(next(MONTHS.findIndex(n => n.startsWith(x[2].slice(0, 3))), 0, +x[3] || 0), x[0]);
  }
  if ((x = s.match(/\bsummer\b/))) return done(next(6, 1), x[0]);
  if ((x = s.match(/\b(?:christmas|xmas)\b/))) return { date: iso(next(11, 20)), rest: s.trim() };
  return { date: null, rest: s.trim() };
}

/** @returns {number|null} The first money amount in the text */
export function readAmount(text) {
  const x = text.match(/£\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(k\b)?/i) || text.match(/(?<![\d/.])(\d[\d,]*(?:\.\d{1,2})?)\s?(k\b|pounds?\b|quid\b)/i) || text.match(/(?<![\d/.])(\d{2,6}(?:\.\d{1,2})?|\d{1,3}(?:,\d{3})+)(?![\d/])/);
  if (!x) return null;
  const n = Number(x[1].replace(/,/g, '')) * (/^k/i.test(x[2] || '') ? 1000 : 1);
  return n > 0 && n < 1000000 ? Math.round(n * 100) / 100 : null;
}

const goalIn = (text, goals) => goals.find(g => text.toLowerCase().includes(g.name.toLowerCase()))
  || goals.find(g => g.name.toLowerCase().split(/\s+/).some(w => w.length > 3 && !/saving|fund/.test(w) && new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}\\b`, 'i').test(text)));

/**
 * Payments written out one by one, for example
 * "£200 deposit now, £500 on 3 March and £300 in May".
 * @returns {Array<{date: string, amount: number, paid: boolean}>} Empty unless there are at least two
 */
export function readSchedule(text, today) {
  const out = [];
  for (const part of String(text).split(/,\s+|;|\+|\band\b|\bthen\b|\n/i)) {
    const now = /\b(now|today|deposit)\b/i.test(part);
    const { date, rest } = readDate(part, today);
    const amount = readAmount(rest);
    if (amount && (date || now)) out.push({ date: date || today, amount, paid: false });
  }
  return out.length > 1 ? out.sort((a, b) => a.date.localeCompare(b.date)) : [];
}

/**
 * @param {string} text - What was typed
 * @param {{ today: string, goals: Array<{id,name}>, expenses: Array<{id,name}> }} context
 * @returns {{ intent: string, amount: number|null, date: string|null, goalId: string|null, name: string, category: string, expenseId: string|null }}
 */
export function understand(text, { today, goals = [], expenses = [] }) {
  const raw = String(text).trim().slice(0, 200);
  const t = raw.toLowerCase();
  const { date, rest } = readDate(raw, today);
  const goal = goalIn(raw, goals);
  // A goal called "Holiday Savings" shouldn't turn every mention into a holiday.
  const withoutGoal = goal ? rest.replace(goal.name.toLowerCase(), ' ') : rest;
  const amount = readAmount(withoutGoal);
  const thing = THINGS.find(([re]) => re.test(withoutGoal)) || (/\b(christmas|xmas)\b/.test(t) ? THINGS.find(x => x[1] === 'Christmas') : null);
  const named = withoutGoal.match(/\b(?:for|afford) (?:a |an |my |the |some )?(?:new )?([a-z][a-z ]{2,24}?)(?=$|[,.?!]| (?:in|by|on|which|that|it|for|and|costing|cost)\b)/);
  const existing = expenses.find(e => t.includes(e.name.toLowerCase())) || (thing && expenses.find(e => e.name.toLowerCase().includes(thing[1].toLowerCase()))) || null;
  const out = {
    intent: 'unknown', amount, date, goalId: goal?.id || null, expenseId: existing?.id || null,
    name: thing ? thing[1] : named ? named[1].trim().replace(/^./, c => c.toUpperCase()) : '',
    category: thing ? thing[2] : 'other',
  };

  out.schedule = readSchedule(raw, today);
  const count = t.match(/\b(\d{1,2}|two|three|four|five|six|twelve)\s+(?:monthly\s+)?(?:instal?ments?|payments?)\b/);
  out.instalments = count ? ({ two: 2, three: 3, four: 4, five: 5, six: 6, twelve: 12 }[count[1]] || +count[1]) : /\binstal?ments?\b/.test(t) ? -1 : 0;
  if (count) out.amount = readAmount(withoutGoal.toLowerCase().replace(count[0], ' '));

  if (out.schedule.length) {
    out.amount = Math.round(out.schedule.reduce((s, p) => s + p.amount, 0) * 100) / 100;
    out.date = out.schedule[out.schedule.length - 1].date;
  }

  if (out.schedule.length && !/\b(less|skip|withdraw\w*|take|taking)\b/.test(t)) out.intent = 'add';
  else if (/\b(less|skip|miss|reduce|lower)\b/.test(t) && /\b(save|saving|put|putting|pay(?:ing)? in|add|month)\b|\bskip\b|\bmiss\b/.test(t) && !/\b(cost|price)\b/.test(t)) out.intent = 'less';
  else if (/\b(take|taking|withdraw\w*|need)\b.*\b(out|from)\b|\bwithdraw/.test(t) && !/\b(afford|cost)\b/.test(t) && (goal || /\b(out|withdraw)/.test(t))) out.intent = 'withdraw';
  else if (out.instalments && existing && !out.amount) out.intent = 'instalments';
  else if (/\b(what if|if i (?:save|put|add|pay))\b/.test(t) || (amount && /\b(a|per|each|every) month\b|\bmonthly\b/.test(t) && /\b(save|put|add)\b/.test(t))) out.intent = 'whatif';
  else if (/\b(cancel|remove|delete|scrap)\b/.test(t) && (existing || expenses.length === 1)) out.intent = 'cancel';
  else if (/\b(spare|left over|leftover|free money)\b|how much (?:can|could) i (?:save|afford)/.test(t) && !amount) out.intent = 'spare';
  else if ((existing || /\bit('?s| is| has)?\b/.test(t)) && amount && /\b(now|actually|instead|more than|gone up|went up|cost more|come in|quoted)\b/.test(t)) out.intent = 'update';
  else if (amount || thing || /\b(afford|need to pay|saving for|save for)\b/.test(t)) out.intent = existing && !amount && !date ? 'options' : 'add';
  else if (/\b(goal|target|on track)\b/.test(t)) out.intent = 'goals';
  else if (/\b(option|what can i do|what should i do|how (?:can|do) i|cover|afford|short)\b/.test(t)) out.intent = 'options';
  else if (/^(hi|hello|hey|help)\b|what can you do/.test(t)) out.intent = 'help';
  return out;
}
