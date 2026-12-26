/**
 * modules/payday-ui.js
 * The "when do you get paid?" picker used in Settings and first-time setup.
 * The value is what payday.js calls a pay rule:
 *   23                     the 23rd (31 means the last day of the month)
 *   'last:4'               the last Thursday of the month
 *   'every:14:2027-01-08'  every two weeks, counted from a known pay date
 */

const ordinal = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const EVERY = { 7: 'Every week', 14: 'Every 2 weeks (fortnightly)', 28: 'Every 4 weeks' };

/**
 * Fills `select` with the choices and adds the date box used by weekly patterns.
 * @param {HTMLSelectElement} select
 * @param {number|string} current
 * @param {(rule: number|string) => void} [onChange] - Called only with a complete rule
 * @returns {{ value: () => number|string|null, set: (rule: number|string) => void }}
 */
export function mountPayDay(select, current, onChange) {
  if (!select._payDay) {
    const group = (label, options) => `<optgroup label="${label}">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</optgroup>`;
    select.innerHTML = group('Same date each month', [...Array.from({ length: 30 }, (_, i) => [i + 1, ordinal(i + 1)]), [31, 'Last day of the month']])
      + group('Same weekday each month', WEEKDAYS.map((d, i) => [`last:${i + 1}`, `Last ${d} of the month`]))
      + group('Every few weeks', Object.entries(EVERY).map(([n, t]) => [`every:${n}`, t]));
    const box = document.createElement('div');
    box.className = 'payday-anchor';
    box.innerHTML = `<label for="${select.id}-date">A pay date you know (your last or next one)</label><input type="date" class="input-field" id="${select.id}-date">`;
    select.after(box);
    const date = box.querySelector('input');
    const value = () => {
      if (!select.value.startsWith('every:')) return select.value.startsWith('last:') ? select.value : Number(select.value);
      return date.value ? `${select.value}:${date.value}` : null;
    };
    const show = () => { box.style.display = select.value.startsWith('every:') ? 'block' : 'none'; };
    const changed = () => { show(); const v = value(); if (v !== null) select._payDay.onChange?.(v); };
    select.onchange = changed;
    date.onchange = changed;
    select._payDay = {
      value,
      set(rule) {
        const every = /^every:(\d+):(.+)$/.exec(rule);
        select.value = every ? `every:${every[1]}` : String(rule);
        if (every) date.value = every[2];
        show();
      },
    };
  }
  select._payDay.onChange = onChange;
  select._payDay.set(current || 23);
  return select._payDay;
}
