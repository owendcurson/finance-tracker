// Run with: node tests/themes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../modules/themes.js', import.meta.url), 'utf8');
const T = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const id = (pref, when) => T.resolveTheme(pref, when).id;

test('automatic follows the window in local time', () => {
  assert.equal(id('auto', at(2026, 12, 25, 23, 59)), 'standard');
  assert.equal(id('auto', at(2026, 12, 26, 0, 0)), 'nye');
  assert.equal(id('auto', at(2026, 12, 31)), 'nye');
  assert.equal(id('auto', at(2027, 1, 2, 23, 59)), 'nye');
  assert.equal(id('auto', at(2027, 1, 3, 0, 0)), 'standard');
});

test('an explicit choice always wins', () => {
  for (const when of [at(2026, 12, 1), at(2026, 12, 31), at(2027, 6, 1)]) {
    assert.equal(id('standard', when), 'standard');
    assert.equal(id('nye', when), 'nye');
  }
  assert.equal(id('nonsense', at(2026, 12, 31)), 'nye', 'an unknown choice behaves like automatic');
});

test('the early script in the page agrees with the registry', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script id="season-boot">([\s\S]*?)<\/script>/)[1];
  for (const pref of [null, 'auto', 'standard', 'nye']) {
    for (const when of [at(2026, 12, 25), at(2026, 12, 26, 0, 0), at(2027, 1, 2, 23, 59), at(2027, 1, 3, 0, 0)]) {
      let season = 'standard';
      vm.runInNewContext(script, {
        Date: class extends Date { constructor(...a) { super(...(a.length ? a : [when.getTime()])); } },
        localStorage: { getItem: () => pref },
        document: { documentElement: { setAttribute: (n, v) => { season = v; } }, querySelector: () => null },
      });
      assert.equal(season, id(pref || 'auto', when), `${pref} ${when.toDateString()}`);
    }
  }
});

test('every seasonal theme has a stylesheet', () => {
  for (const t of T.THEMES.filter(t => t.from)) assert.ok(readFileSync(new URL('../' + t.css, import.meta.url)).length);
});
