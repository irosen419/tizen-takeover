/*
 * The Net worth tile: node dev/networth-test.js
 *
 * Runs the real hub in headless Chromium against the real hub server from pi/
 * (dev/awws-harness.js), with the made-up budget sample plus a made-up
 * networth section (NET below). Checks:
 *   - the Pi accepts the section; the Budget layout has Net worth where
 *     Daily room was, and Daily room is in no built-in layout;
 *   - the tile at its sizes (1 column, a strip, 3x2, 4x3, 6x4): figures,
 *     the bars, a row per kind with owed rows in coral, nothing clipped,
 *     no type under 0.85rem;
 *   - loans: a Loans row only when the section has one;
 *   - a negative net is coral;
 *   - the panel: every account under What you have and What you owe, a
 *     folded "N more" row worded by the TV, the note; full screen;
 *   - old data dims and says "as of"; no section says "Waiting for the budget app";
 *   - Checking by month (checkingMonths): "Checking, Dec 3 → Jan 5 +$212"
 *     under the kinds, green up and coral down, the months in the panel;
 *   - Guest mode: every dollar figure blurred, names readable;
 *   - Spanish, and Spanish 25% longer with accents: nothing clipped;
 *   - networth.js is plain ES5, its CSS never animates, and every English
 *     string has a Spanish one.
 * Needs Playwright and port 8095 free. Prints one line per check and
 * "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./awws-harness');

const ROOT = path.join(__dirname, '..');
const SEL = '.cell[data-widget="networth"] .tile-body';
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const FRESH = iso(H.MONDAY - 60000);
const OLD = iso(H.MONDAY - 3 * 3600000);
const SEEN = { 'homeHub.budget.seen.v1': '["a-1042"]' };
const CORAL = 'rgb(179, 38, 30)';
// Made-up figures. Any of these readable in Guest mode is a leaked dollar figure.
const NET = {
  total: 39095.65, checking: 1400.05, savings: 8000.25, investments: 30120.75, cards: 425.4,
  accounts: [
    { label: 'Everyday Checking', kind: 'checking', value: 1400.05 },
    { label: 'High Yield Savings', kind: 'savings', value: 8000.25 },
    { label: 'Roth IRA', kind: 'investment', value: 22000.5 },
    { label: 'Brokerage', kind: 'investment', value: 8120.25 },
    { label: 'Sapphire Reserve', kind: 'card', value: 300.4 },
    { label: '2 more', kind: 'card', value: 125, more: 2 }
  ]
};
// Checking by month: Dec 3 then Jan 5, up $212.
const CHK = { months: [{ date: '2027-01-05', balance: 1362.40 }, { date: '2026-12-03', balance: 1150.40 }] };
const FIGURES = /\$|39,0|39,5|1,40|8,00|30,1|22,0|8,12|425|300|125|212|1,36|1,15/;

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok    ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + name + '\n      ' + (e && e.message ? e.message : e));
  }
}

function assert(ok, text) { if (!ok) throw new Error(text); }

function noErrors(page) {
  const errs = H.errorsOf(page);
  assert(!errs.length, 'console: ' + errs.join(' | '));
}

// Runs before the hub's scripts: every Spanish networth text grows by a
// quarter with accents (placeholders kept whole), as dev/investments-test.js.
function longer() {
  let real;
  Object.defineProperty(window, 'HUB_I18N', {
    configurable: true,
    get: () => real,
    set: (v) => {
      real = v;
      try {
        const es = v.strings.es;
        const extra = 'ÁÉñíóú';
        Object.keys(es).forEach((k) => {
          if (!/^networth\./.test(k)) return;
          const text = es[k];
          const words = text.replace(/\{\w+\}/g, '').match(/[A-Za-zÁÉÍÓÚáéíóúñÑ]{3,}/g);
          if (!words) return;
          let add = Math.ceil(text.length * 0.25);
          let i = 0;
          es[k] = text.replace(/(\{\w+\})|([A-Za-zÁÉÍÓÚáéíóúñÑ]{3,})/g, (all, ph, word) => {
            if (ph || add <= 0) return all;
            const share = Math.max(1, Math.ceil(add / Math.max(1, words.length - i)));
            i++;
            let s = '';
            for (let j = 0; j < share; j++) s += extra.charAt((j + i) % extra.length);
            add -= share;
            return word + s;
          });
          if (/^[A-ZÁÉ]/.test(es[k])) es[k] = '¿' + es[k] + '?';
          else if (es[k].length > 8) es[k] = '¡' + es[k] + '!';
        });
      } catch (e) { /* the test below sees the plain Spanish */ }
    }
  });
}

/* The same page-side inspection as dev/investments-test.js. */
function inspect(args) {
  const sel = args[0];
  const minRem = args[1];
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const out = [];
  const roots = document.querySelectorAll(sel);
  function cuts(cs) { return cs.textOverflow === 'ellipsis' || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') || (cs.webkitMaskImage && cs.webkitMaskImage !== 'none'); }
  function hides(cs) { return cs.overflowX === 'hidden' || cs.overflowY === 'hidden'; }
  function scrolls(cs, el) { return /auto|scroll/.test(cs.overflowY) || /auto|scroll/.test(cs.overflowX) || el.classList.contains('panel-body'); }
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const all = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    for (const el of all) {
      let txt = '';
      for (const n of el.childNodes) if (n.nodeType === 3) txt += n.textContent;
      txt = txt.trim();
      if (!txt) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden') continue;
      const label = '"' + txt.slice(0, 28) + '"';
      const fs = parseFloat(cs.fontSize);
      if (fs < minRem * rem - 0.05) out.push((fs / rem).toFixed(2) + 'rem type: ' + label);
      if (hides(cs) || cuts(cs)) {
        const lh = cs.lineHeight === 'normal' ? 1.2 : parseFloat(cs.lineHeight) / fs;
        if (lh < 1.245) out.push('line height ' + lh.toFixed(2) + ': ' + label);
        if (!cuts(cs) && cs.display !== 'inline' && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
          out.push('cut without an ellipsis: ' + label);
        }
      }
      for (let a = el.parentElement; a && a !== root.parentElement; a = a.parentElement) {
        const acs = getComputedStyle(a);
        if (scrolls(acs, a)) break;
        if (!hides(acs) || cuts(acs)) continue;
        const ar = a.getBoundingClientRect();
        if (r.left < ar.left - 1 || r.right > ar.right + 1 || r.top < ar.top - 1 || r.bottom > ar.bottom + 1) {
          out.push('clipped by .' + String(a.className).split(' ').join('.') + ': ' + label);
          break;
        }
      }
    }
  }
  return out;
}

function layoutOf(w, h) { return [{ widget: 'networth', x: 0, y: 0, w: w, h: h }]; }

function open(env, o) {
  const storage = Object.assign({}, SEEN, o.storage || {});
  if (o.lang) storage['homeHub.lang'] = o.lang;
  return env.newPage({ layout: o.layout || layoutOf(o.w || 4, o.h || 3), storage: storage, config: o.long ? longer : undefined, lang: o.lang });
}

// The whole text under sel, with each Guest mode blur read as its amount.
function text(page, sel) {
  return page.evaluate((s) => {
    const full = (n) => n.nodeType === 3 ? n.nodeValue
      : (n.className === 'guest-blur' ? window.HUB_GUEST.hidden(n) : Array.prototype.map.call(n.childNodes, full).join(''));
    return Array.prototype.map.call(document.querySelectorAll(s), full).join(' | ');
  }, sel);
}

// What a guest can read: the text without the blurs.
function seen(page, sel) {
  return page.evaluate((s) => Array.prototype.map.call(document.querySelectorAll(s), (n) => {
    const c = n.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('.guest-blur'), (b) => b.parentNode.removeChild(b));
    return c.textContent;
  }).join(' | '), sel);
}

function snap(mut, sentAt) {
  const s = H.budgetSample.snapshot({ sentAt: sentAt || FRESH });
  s.networth = JSON.parse(JSON.stringify(NET));
  s.checkingMonths = JSON.parse(JSON.stringify(CHK));
  if (mut) mut(s.networth, s);
  return s;
}

async function sizesClean(env, sizes, o) {
  for (const sz of sizes) {
    const page = await open(env, Object.assign({ w: sz[0], h: sz[1] }, o || {}));
    try {
      const t = await text(page, SEL);
      assert(t.trim(), sz.join('x') + ': blank');
      const p = await page.evaluate(inspect, [SEL, 0.85]);
      assert(!p.length, sz.join('x') + (o && o.long ? ' (longer)' : '') + ': ' + p.slice(0, 4).join('; '));
      noErrors(page);
    } finally { await page.ctx.close(); }
  }
}

async function main() {
  const env = await H.start({});
  try {
    await env.setBudget(snap());

    await check('the Pi accepts the section; Net worth replaces Daily room on the Budget layout', async () => {
      const d = await env.control('GET', '/api/budget');
      const nw = d.data.networth || (d.data.data && d.data.data.networth);
      assert(nw && nw.total === 39095.65 && nw.accounts.length === 6, 'not stored: ' + JSON.stringify(d.data).slice(0, 200));
      const cfg = fs.readFileSync(path.join(ROOT, 'app', 'config.js'), 'utf8');
      const budget = /id: 'budget', name: 'Budget', layout: \[([\s\S]*?)\]/.exec(cfg);
      assert(budget && /widget: 'networth',\s+x: 0, y: 0, w: 4, h: 3/.test(budget[1]), 'Budget layout: ' + (budget && budget[1]));
      assert(!/widget: 'budget-room'/.test(budget[1]), 'Daily room is still on the Budget layout');
      const hub = fs.readFileSync(path.join(ROOT, 'app', 'hub.html'), 'utf8');
      assert(/widgets\/networth\.js/.test(hub) && /widgets\/networth\.css/.test(hub), 'not loaded by hub.html');
      assert(/'networth'/.test(fs.readFileSync(path.join(ROOT, 'app', 'guest.js'), 'utf8')), 'not a Guest mode money widget');
    });

    await check('4x3 (the Budget layout): the net, both bars, a row per kind, cards in coral', async () => {
      const page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        for (const w of ['$39,096', 'net worth', 'Checking', '$1,400', 'Savings', '$8,000', 'Investments', '$30,121', 'Cards', '−$425']) {
          assert(t.indexOf(w) >= 0, 'missing ' + w + ' in: ' + t);
        }
        assert(!/Loans/.test(t), 'a Loans row with no loan');
        const segs = await page.evaluate((s) => document.querySelectorAll(s + ' .nw-bar .nw-seg').length, SEL);
        assert(segs === 3, segs + ' have segments');
        // $425 of $39,521 is about 1%: no owe bar (it would be a stray dot).
        assert(!(await page.evaluate((s) => !!document.querySelector(s + ' .nw-owe'), SEL)), 'an owe bar under 2%');
        const color = await page.evaluate((s) => getComputedStyle(document.querySelectorAll(s + ' .nw-row-val')[3]).color, SEL);
        assert(color === CORAL, 'cards row ' + color);
        const p = await page.evaluate(inspect, [SEL, 0.85]);
        assert(!p.length, p.join('; '));
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('1 column, a strip and 3x2: the net first, "have · owe" where it fits', async () => {
      let page = await open(env, { w: 1, h: 2 });
      try { assert(/\$39,096/.test(await text(page, SEL)), '1 column: ' + await text(page, SEL)); } finally { await page.ctx.close(); }
      page = await open(env, { w: 6, h: 1 });
      try {
        const t = await text(page, SEL);
        assert(/\$39,096/.test(t) && /have \$39,521 · owe \$425/.test(t), 'strip: ' + t);
      } finally { await page.ctx.close(); }
      page = await open(env, { w: 3, h: 2 });
      try {
        const t = await text(page, SEL);
        assert(/\$39,096/.test(t) && /have \$39,521/.test(t), '3x2: ' + t);
      } finally { await page.ctx.close(); }
      await sizesClean(env, [[1, 2], [3, 1], [6, 1], [3, 2], [4, 2], [3, 3], [4, 3], [6, 4]]);
    });

    await check('loans: a Loans row only when sent; a negative net is coral', async () => {
      await env.setBudget(snap((n) => {
        n.loans = 45000; n.total = n.total - 45000;
        n.accounts.push({ label: 'Auto loan', kind: 'loan', value: 45000 });
      }));
      const page = await open(env, { w: 4, h: 4 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/Loans/.test(t) && /−\$45,000/.test(t) && /−\$5,904/.test(t), t);
        const color = await page.evaluate((s) => getComputedStyle(document.querySelector(s + ' .nw-hero-num')).color, SEL);
        assert(color === CORAL, 'negative net ' + color);
        const owe = await page.evaluate((s) => { const f = document.querySelector(s + ' .nw-owe-fill'); return f ? parseFloat(f.style.width) : 0; }, SEL);
        assert(owe === 100, 'owe bar past what you have: ' + owe + '%');
        noErrors(page);
      } finally { await page.ctx.close(); await env.setBudget(snap()); }
    });

    await check('click opens it in place: every account under its side, "2 more" worded by the TV, full screen clean', async () => {
      const page = await open(env, { w: 4, h: 3 });
      try {
        await H.openPanel(page, 'networth');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        for (const w of ['What you have', '$39,521', 'Everyday Checking', 'High Yield Savings', 'Roth IRA', '$22,001', 'Brokerage',
          'What you owe', '−$425', 'Sapphire Reserve', '−$300', '2 more', '−$125', 'Cards include pending charges']) {
          assert(p.indexOf(w) >= 0, 'missing ' + w + ' in: ' + p);
        }
        let bad = await page.evaluate(inspect, ['#panel .panel-body', 1]);
        assert(!bad.length, bad.join('; '));
        await H.fullScreen(page);
        bad = await page.evaluate(inspect, ['#panel .panel-body', 1]);
        assert(!bad.length, 'full screen: ' + bad.join('; '));
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('Checking by month: one line under the kinds at 3x3 and 4x3, green up, coral down; the panel lists the months', async () => {
      for (const sz of [[4, 3], [3, 3]]) {
        const page = await open(env, { w: sz[0], h: sz[1] });
        try {
          const line = await text(page, SEL + ' .nw-chk');
          assert(/Dec 3 → Jan 5/.test(line) && /\+\$212/.test(line), sz.join('x') + ': ' + line);
          const color = await page.evaluate((s) => getComputedStyle(document.querySelector(s + ' .nw-chk-val')).color, SEL);
          assert(color !== await page.evaluate((s) => getComputedStyle(document.querySelector(s + ' .nw-row-val')).color, SEL), 'not coloured');
          assert(await page.evaluate((s) => document.querySelector(s + ' .nw-chk-val').className.indexOf('is-up') >= 0, SEL), 'not up');
          noErrors(page);
        } finally { await page.ctx.close(); }
      }
      await env.setBudget(snap((n, s) => { s.checkingMonths.months[0].balance = 1002.40; }));
      let page = await open(env, { w: 4, h: 3 });
      try {
        const line = await text(page, SEL + ' .nw-chk');
        assert(/−\$148/.test(line), 'down: ' + line);
        assert(await page.evaluate((s) => getComputedStyle(document.querySelector(s + ' .nw-chk-val')).color, SEL) === CORAL, 'down is not coral');
      } finally { await page.ctx.close(); }
      // One month only: no line yet; none at 3x2 or as a strip either.
      await env.setBudget(snap((n, s) => { s.checkingMonths.months.shift(); }));
      page = await open(env, { w: 4, h: 3 });
      try {
        assert(!(await page.evaluate((s) => !!document.querySelector(s + ' .nw-chk'), SEL)), 'a line with one month');
        await H.openPanel(page, 'networth');
        const p = await text(page, '#panel .panel-body');
        assert(/Checking by month/.test(p) && /Dec 3/.test(p) && /after Jan 5/.test(p), 'one month panel: ' + p);
      } finally { await page.ctx.close(); await env.setBudget(snap()); }
      page = await open(env, { w: 4, h: 3 });
      try {
        await H.openPanel(page, 'networth');
        const p = await text(page, '#panel .panel-body');
        assert(/Jan 5\s*\$1,362\s*\+\$212/.test(p) && /Dec 3\s*\$1,150/.test(p), 'panel: ' + p);
        assert(!/of \d paid/.test(p), 'a full month tagged: ' + p);
        noErrors(page);
      } finally { await page.ctx.close(); }
      // Saved before every card was paid: tagged. One month waiting: no "after" date.
      await env.setBudget(snap((n, s) => { s.checkingMonths.months[0].paid = 3; s.checkingMonths.months[0].cards = 4; }));
      page = await open(env, { w: 4, h: 3 });
      try {
        await H.openPanel(page, 'networth');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        assert(/Jan 5\s*3 of 4 paid\s*\$1,362/.test(p), 'partial: ' + p);
      } finally { await page.ctx.close(); }
      await env.setBudget(snap((n, s) => { s.checkingMonths.months.shift(); s.checkingMonths.waiting = { since: '2027-01-05', missing: ['Prime Visa'] }; }));
      page = await open(env, { w: 4, h: 3 });
      try {
        await H.openPanel(page, 'networth');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        assert(/waits until every card is paid/.test(p) && !/after Jan 5/.test(p), 'waiting: ' + p);
        noErrors(page);
      } finally { await page.ctx.close(); await env.setBudget(snap()); }
    });

    await check('old data (3 hours) dims and says "as of"', async () => {
      await env.setBudget(snap(null, OLD));
      const page = await open(env, { w: 4, h: 3 });
      try {
        assert(await page.evaluate((s) => !!document.querySelector(s + ' .nw-tile.is-stale'), SEL), 'not dimmed');
        assert(/as of 7:40 AM/.test(await text(page, '.cell[data-widget="networth"]')), 'no as of');
      } finally { await page.ctx.close(); await env.setBudget(snap()); }
    });

    await check('Guest mode: every dollar figure blurred on the tile and the panel, names readable', async () => {
      for (const sz of [[1, 2], [6, 1], [3, 2], [4, 3]]) {
        const page = await open(env, { w: sz[0], h: sz[1], storage: { 'homeHub.guest.v1': 'on' } });
        try {
          const t = await seen(page, SEL);
          assert(t && !FIGURES.test(t), sz.join('x') + ': ' + t);
          assert(/\$39,096/.test(await text(page, SEL)), sz.join('x') + ': the net is gone');
          noErrors(page);
        } finally { await page.ctx.close(); }
      }
      const page = await open(env, { w: 4, h: 3, storage: { 'homeHub.guest.v1': 'on' } });
      try {
        await H.openPanel(page, 'networth');
        const p = await seen(page, '#panel');
        assert(!FIGURES.test(p) && /Roth IRA/.test(p) && /Sapphire Reserve/.test(p), 'panel: ' + p);
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('Spanish: title and words; amounts stay US; names stay as sent', async () => {
      const page = await open(env, { w: 4, h: 3, lang: 'es' });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/\$39,096/.test(t) && /Cuenta corriente/.test(t) && /Préstamos|Tarjetas/.test(t), t);
        assert((await text(page, '.cell[data-widget="networth"] .tile-title')) === 'Patrimonio neto', 'title');
        await H.openPanel(page, 'networth');
        const p = await text(page, '#panel .panel-body');
        assert(/Lo que tienes/.test(p) && /Lo que debes/.test(p) && /2 más/.test(p) && /Everyday Checking/.test(p), p);
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('Spanish and Spanish 25% longer (with Á ñ ¿ ¡): every size, panel and full screen, nothing clipped', async () => {
      for (const long of [false, true]) {
        await sizesClean(env, [[1, 2], [3, 1], [6, 1], [3, 2], [4, 2], [3, 3], [4, 3], [6, 4]], { lang: 'es', long: long });
        const page = await open(env, { w: 4, h: 3, lang: 'es', long: long });
        try {
          await H.openPanel(page, 'networth');
          let p = await page.evaluate(inspect, ['#panel .panel-body', 1]);
          assert(!p.length, 'panel' + (long ? ' (longer)' : '') + ': ' + p.slice(0, 4).join('; '));
          await H.fullScreen(page);
          p = await page.evaluate(inspect, ['#panel .panel-body', 1]);
          assert(!p.length, 'full screen' + (long ? ' (longer)' : '') + ': ' + p.slice(0, 4).join('; '));
          noErrors(page);
        } finally { await page.ctx.close(); }
      }
    });
  } finally {
    await env.stop();
  }

  const empty = await H.start({ snapshot: false });
  try {
    await empty.setBudget(H.budgetSample.snapshot({ sentAt: FRESH, only: ['room'] }));
    await check('no networth section: "Waiting for the budget app", in English and Spanish, nothing clipped', async () => {
      for (const lang of ['en', 'es']) {
        for (const sz of [[1, 2], [3, 1], [3, 2], [4, 3]]) {
          const page = await open(empty, { w: sz[0], h: sz[1], lang: lang });
          try {
            const t = await text(page, SEL);
            if (sz[0] > 1) assert(lang === 'en' ? /Waiting for the budget app/.test(t) : /Esperando la app de presupuesto/.test(t), lang + ' ' + sz.join('x') + ': ' + t);
            const p = await page.evaluate(inspect, [SEL, 0.85]);
            assert(!p.length, lang + ' ' + sz.join('x') + ': ' + p.join('; '));
            noErrors(page);
          } finally { await page.ctx.close(); }
        }
      }
    });
  } finally {
    await empty.stop();
  }

  await check('networth.js is plain ES5, its CSS never animates, every English string has a Spanish one', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app', 'widgets', 'networth.js'), 'utf8');
    let acorn = null;
    for (const p of ['acorn', '/opt/node-tools/node_modules/acorn', '/usr/local/lib/node_modules_global/acorn']) {
      try { acorn = require(p); break; } catch (e) { /* next */ }
    }
    if (acorn) acorn.parse(src, { ecmaVersion: 5 });
    else assert(!/(^|[^.\w])(let|const|class)\s|=>|`/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'ES2015 syntax');
    assert(!/transition|animation|@keyframes/.test(fs.readFileSync(path.join(ROOT, 'app', 'widgets', 'networth.css'), 'utf8')), 'the stylesheet animates');
    const vm = require('vm');
    const sandbox = { document: { createElement: () => ({}) }, console: console, setTimeout: () => 0 };
    sandbox.window = sandbox;
    vm.runInNewContext(src, sandbox);
    const en = sandbox.HUB_NETWORTH_TEST.STRINGS;
    const i18n = fs.readFileSync(path.join(ROOT, 'app', 'i18n.js'), 'utf8');
    const SAME = ['thousands', 'cash', 'minus', 'sep', 'plus'];
    const miss = [];
    (function walk(o, p) {
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (typeof v === 'string') { if (v && SAME.indexOf(k) < 0 && i18n.indexOf("'networth." + (p ? p + '.' : '') + k + "'") < 0) miss.push((p ? p + '.' : '') + k); }
        else if (!Array.isArray(v) && v && typeof v === 'object') walk(v, (p ? p + '.' : '') + k);
      }
    })(en, '');
    assert(!miss.length, 'no Spanish for: ' + miss.join(', '));
  });
}

main().catch((e) => { failed++; console.log('FAIL  ' + (e && e.stack || e)); }).then(() => {
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
