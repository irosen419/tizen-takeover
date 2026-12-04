/*
 * Checking by month (app/widgets/checking.js, app/checking-math.js):
 * node dev/checking-test.js
 *
 * Runs the real hub in headless Chromium against the real hub server from pi/
 * (dev/awws-harness.js), with the made-up budget sample plus a made-up
 * checkingMonths section. Checks:
 *   - the snapshot day rule on fixed dates (the owner's, no clock, no time
 *     zone), the next day, and derive (oldest first, changes, bad rows);
 *   - the Pi accepts the section; the Budget layout has the tile at 8,0 4x3
 *     beside a 4-wide Spending;
 *   - the tile: the change signed, green up and coral down, both dates, a bar
 *     per month with the newest figure; one month: the balance and the next
 *     date; 1 column, a strip; nothing clipped, no type under 0.85rem;
 *   - the panel: every month, its balance and change, the rule; full screen;
 *   - estimated past months: only six calendar months, quiet dashed bars, a
 *     key, an "Estimate" tag, the big figure stays on the real month;
 *   - Guest mode blurs every dollar figure;
 *   - Spanish and Spanish 25% longer with accents: nothing clipped;
 *   - no section: "Waiting for the budget app";
 *   - plain ES5, CSS never animates, every English string has a Spanish one.
 * Needs Playwright and port 8095 free. Prints one line per check and
 * "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('./awws-harness');

const ROOT = path.join(__dirname, '..');
const SEL = '.cell[data-widget="checking"] .tile-body';
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const FRESH = iso(H.MONDAY - 60000);
const SEEN = { 'homeHub.budget.seen.v1': '["a-1042"]' };
const CORAL = 'rgb(179, 38, 30)';
// Made-up figures except the first real month. Any readable in Guest mode leaks.
const UP = { months: [
  { date: '2027-04-02', balance: 1602.9 }, { date: '2027-03-02', balance: 1688.2 }, { date: '2027-02-02', balance: 1395.75 },
  { date: '2027-01-05', balance: 1362.40 }, { date: '2026-12-03', balance: 1150.40 }] };
 // Made-up: one real month and estimated months before it (the oldest outside the six).
const EST = { months: [{ date: '2026-12-03', balance: 1150.40 }].concat([
  ['2026-11-03', 2210.5], ['2026-10-02', 980], ['2026-09-02', 1720], ['2026-08-04', 2540], ['2026-07-02', 1990], ['2026-06-02', 1500]
].map((r) => ({ date: r[0], balance: r[1], estimate: true }))) };
const FIGURES = /\$|1,60|1,68|1,39|1,36|1,15|85\b|292|148|212/;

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
          if (!/^(checking|networth)\./.test(k)) return;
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

function layoutOf(w, h) { return [{ widget: 'checking', x: 0, y: 0, w: w, h: h }]; }

function open(env, o) {
  const storage = Object.assign({}, SEEN, o.storage || {});
  if (o.lang) storage['homeHub.lang'] = o.lang;
  return env.newPage({ layout: o.layout || layoutOf(o.w || 4, o.h || 3), storage: storage, config: o.long ? longer : undefined, lang: o.lang });
}

function text(page, sel) {
  return page.evaluate((s) => {
    const full = (n) => n.nodeType === 3 ? n.nodeValue
      : (n.className === 'guest-blur' ? window.HUB_GUEST.hidden(n) : Array.prototype.map.call(n.childNodes, full).join(''));
    return Array.prototype.map.call(document.querySelectorAll(s), full).join(' | ');
  }, sel);
}

function seen(page, sel) {
  return page.evaluate((s) => Array.prototype.map.call(document.querySelectorAll(s), (n) => {
    const c = n.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('.guest-blur'), (b) => b.parentNode.removeChild(b));
    return c.textContent;
  }).join(' | '), sel);
}

function snap(chk) {
  const s = H.budgetSample.snapshot({ sentAt: FRESH });
  s.checkingMonths = JSON.parse(JSON.stringify(chk || UP));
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

function math() {
  const box = { console: console };
  box.window = box;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'checking-math.js'), 'utf8'), box);
  return box.HUB_CHECKING;
}

function ymd(day) { return new Date(day * 86400000).toISOString().slice(0, 10); }

async function main() {
  await check('snapshot day: the 2nd, or the first Tuesday after a Friday, Saturday or Sunday 1st (the owner\'s dates)', () => {
    const M = math();
    const want = { '2026-12': '2026-12-02', '2027-1': '2027-01-05', '2027-2': '2027-02-02', '2027-3': '2027-03-02', '2027-4': '2027-04-02',
      '2027-5': '2027-05-04', '2027-6': '2027-06-02', '2027-7': '2027-07-02', '2027-8': '2027-08-03', '2026-7': '2026-07-02' };
    Object.keys(want).forEach((k) => {
      const p = k.split('-');
      assert(ymd(M.snapshotDay(+p[0], +p[1])) === want[k], k + ': ' + ymd(M.snapshotDay(+p[0], +p[1])));
    });
    assert(ymd(M.nextDay(M.dayOf('2026-12-03'))) === '2027-01-05', 'next after Dec 3');
    assert(ymd(M.nextDay(M.dayOf('2027-02-02'))) === '2027-02-02', 'the day itself counts');
    assert(ymd(M.nextDay(M.dayOf('2027-12-05'))) === '2028-01-04', 'over the year');
  });

  await check('derive: oldest first, changes in cents, bad rows and repeats skipped, one month has no change', () => {
    const M = math();
    const d = M.derive(UP);
    assert(d.months.length === 5 && d.months[0].date === '2026-12-03' && d.months[0].change === null, 'order');
    assert(d.months[1].change === 212 && d.months[4].change === -85.3, 'changes: ' + d.months.map((m) => m.change));
    assert(d.latest.change === -85.3 && ymd(d.latest.from) === '2027-03-02' && ymd(d.latest.to) === '2027-04-02', 'latest');
    const odd = M.derive({ months: [{ date: '2027-02-30', balance: 1 }, { date: '2027-01-05', balance: 'x' }, { date: '2026-12-03', balance: 5 }, { date: '2026-12-03', balance: 6 }] });
    assert(odd.months.length === 1 && odd.latest === null, 'odd rows: ' + JSON.stringify(odd));
    assert(M.derive(null) === null && M.derive({ months: [] }) === null && M.derive({ months: 'x' }) === null, 'empty');
  });

  await check('derive: a month saved before every card was paid, and a waiting month only when newer than the newest', () => {
    const M = math();
    const d = M.derive({ months: [{ date: '2027-01-05', balance: 9, paid: 3, cards: 4 }, { date: '2026-12-03', balance: 5, paid: 4, cards: 4 }],
      waiting: { since: '2027-02-02', missing: ['Prime Visa', 7, ''], cap: '2027-02-10' } });
    assert(d.months[1].partial.paid === 3 && d.months[1].partial.of === 4 && d.months[0].partial === null, 'partial: ' + JSON.stringify(d.months));
    assert(d.waiting && ymd(d.waiting.since) === '2027-02-02' && d.waiting.missing.join() === 'Prime Visa' && ymd(d.waiting.cap) === '2027-02-10', JSON.stringify(d.waiting));
    assert(M.derive({ months: UP.months, waiting: { since: '2027-04-02', missing: ['A'] } }).waiting === null, 'not newer');
    assert(M.derive(UP).waiting === null && M.derive({ months: UP.months, waiting: { since: '2027-05-04', missing: [] } }).waiting === null, 'none');
  });

  await check('derive: estimates kept and flagged, six calendar months only, no big change against an estimate', () => {
    const M = math();
    const d = M.derive(EST);
    assert(d.months.length === 6 && d.months[0].date === '2026-07-02' && d.months[5].date === '2026-12-03', 'window: ' + d.months.map((m) => m.date));
    assert(d.months[0].estimate === true && d.months[5].estimate === false && d.months[0].change === 490, 'flags/changes: ' + JSON.stringify(d.months[0]));
    assert(d.latest === null, 'latest against an estimate');
    const j = M.derive({ months: [{ date: '2027-01-05', balance: 1362.4 }].concat(EST.months) });
    assert(j.months.length === 6 && j.months[0].date === '2026-08-04' && j.latest && j.latest.change === 212, 'January: ' + JSON.stringify(j.latest));
    assert(M.derive(UP).months.every((m) => m.estimate === false), 'no flag means real');
    const late = M.derive({ months: [7, 6, 5, 4, 3, 2].map((k, i) => ({ date: '2027-0' + k + '-02', balance: 100 + i })).concat([{ date: '2027-01-05', balance: 50, estimate: true }]) });
    assert(late.months.length === 6 && late.months[0].prevEstimate === true && late.months[1].prevEstimate === false, 'hidden estimate: ' + JSON.stringify(late.months[0]));
    const onlyEst = M.derive({ months: EST.months.slice(1) });
    assert(onlyEst.latest === null && onlyEst.months[5].estimate === true, 'only estimates');
  });

  const env = await H.start({});
  try {
    await env.setBudget(snap());

    await check('the Pi accepts the section; the Budget layout has it at 8,0 4x3 beside a 4-wide Spending', async () => {
      const d = await env.control('GET', '/api/budget');
      const c = d.data.checkingMonths || (d.data.data && d.data.data.checkingMonths);
      assert(c && c.months.length === 5, 'not stored: ' + JSON.stringify(d.data).slice(0, 200));
      const cfg = fs.readFileSync(path.join(ROOT, 'app', 'config.js'), 'utf8');
      const budget = /id: 'budget', name: 'Budget', layout: \[([\s\S]*?)\]/.exec(cfg);
      assert(budget && /widget: 'checking',\s+x: 8, y: 0, w: 4, h: 3/.test(budget[1]) && /widget: 'spending',\s+x: 4, y: 0, w: 4, h: 3/.test(budget[1]), 'Budget layout');
      const hub = fs.readFileSync(path.join(ROOT, 'app', 'hub.html'), 'utf8');
      assert(/checking-math\.js[\s\S]*widgets\/networth\.js[\s\S]*widgets\/checking\.js/.test(hub) && /widgets\/checking\.css/.test(hub), 'not loaded by hub.html');
      assert(/'checking'/.test(fs.readFileSync(path.join(ROOT, 'app', 'guest.js'), 'utf8')), 'not a Guest mode money widget');
    });

    await check('the tile: the change signed and coloured, both dates, a bar per month, the newest figure', async () => {
      let page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/−\$85/.test(t) && /Mar 2 → Apr 2/.test(t) && /\$1,603/.test(t), t);
        assert(await page.evaluate((s) => document.querySelectorAll(s + ' .ck-bar').length, SEL) === 5, 'bars');
        assert(await page.evaluate((s) => getComputedStyle(document.querySelector(s + ' .ck-hero-num')).color, SEL) === CORAL, 'down is not coral');
        noErrors(page);
      } finally { await page.ctx.close(); }
      await env.setBudget(snap({ months: UP.months.slice(3) }));
      page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/\+\$212/.test(t) && /Dec 3 → Jan 5/.test(t), t);
        assert(await page.evaluate((s) => document.querySelector(s + ' .ck-hero-num').className.indexOf('is-up') >= 0, SEL), 'not up');
      } finally { await page.ctx.close(); }
      await env.setBudget(snap({ months: UP.months.slice(4) }));
      page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/\$1,150/.test(t) && /Saved Dec 3/.test(t) && /Next Jan 5/.test(t), 'one month: ' + t);
      } finally { await page.ctx.close(); await env.setBudget(snap()); }
    });

    await check('waiting on cards: a line under the change, the panel says when it saves anyway; a month saved before every card was paid is tagged', async () => {
      const W = { months: [Object.assign({ paid: 3, cards: 4 }, UP.months[3]), UP.months[4]],
        waiting: { since: '2027-02-02', missing: ['Prime Visa'], cap: '2027-02-10' } };
      await env.setBudget(snap(W));
      let page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/Waiting on Prime Visa · checks 8 PM/.test(t) && /\+\$212/.test(t), t);
        await H.openPanel(page, 'checking');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        assert(/Still waiting on Prime Visa/.test(p) && /saves anyway on Feb 10/.test(p), p);
        assert(/Jan 5\s*3 of 4 paid\s*\$1,362/.test(p) && /before every card was paid/.test(p) && !/Next Feb/.test(p), p);
        await H.fullScreen(page);
        const q = await page.evaluate(inspect, ['#panel .panel-body', 1]);
        assert(!q.length, q.slice(0, 4).join('; '));
        noErrors(page);
      } finally { await page.ctx.close(); }
      // One month, waiting on two: no "Next" date, both cards named.
      await env.setBudget(snap({ months: [UP.months[4]], waiting: { since: '2027-01-05', missing: ['Freedom', 'Prime Visa'] } }));
      page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/Waiting on Freedom and Prime Visa/.test(t) && !/Next Jan 5/.test(t), t);
      } finally { await page.ctx.close(); }
      await env.setBudget(snap(W));
      await sizesClean(env, [[3, 2], [3, 3], [4, 3], [6, 4]]);
      await sizesClean(env, [[3, 2], [3, 3], [4, 3], [6, 4]], { lang: 'es', long: true });
      await env.setBudget(snap());
    });

    await check('estimated months: dashed bars and a key, the real month big; panel tags them; Spanish and longer clean', async () => {
      await env.setBudget(snap(EST));
      const d = await env.control('GET', '/api/budget');
      const c = d.data.checkingMonths || (d.data.data && d.data.data.checkingMonths);
      assert(c && c.months[1].estimate === true && c.months[0].estimate === undefined, 'Pi: ' + JSON.stringify(c && c.months.slice(0, 2)));
      const page = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(page, SEL)).replace(/\s+/g, ' ');
        assert(/\$1,150/.test(t) && /Saved Dec 3/.test(t) && /Dashed/.test(t), t);
        const n = await page.evaluate((s) => [document.querySelectorAll(s + ' .ck-bar').length, document.querySelectorAll(s + ' .ck-bar.is-est').length], SEL);
        assert(n[0] === 6 && n[1] === 5, 'bars: ' + n);
        await H.openPanel(page, 'checking');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        assert(/Nov 3\s*Estimate\s*\$2,211/.test(p) && /Dec 3\s*\$1,150/.test(p) && /not saved on the day/.test(p) && !/Jun 2/.test(p), p);
        noErrors(page);
      } finally { await page.ctx.close(); }
      await sizesClean(env, [[1, 2], [6, 1], [3, 2], [3, 3], [4, 3], [6, 4]]);
      await sizesClean(env, [[3, 2], [3, 3], [4, 3], [6, 4]], { lang: 'es', long: true });
      // Newest is an estimate (December still waiting): never "Saved".
      await env.setBudget(snap({ months: EST.months.slice(1) }));
      const p2 = await open(env, { w: 4, h: 3 });
      try {
        const t = (await text(p2, SEL)).replace(/\s+/g, ' ');
        assert(/Estimate for Nov 3/.test(t) && !/Saved/.test(t), t);
      } finally { await p2.ctx.close(); }
      await env.setBudget(snap());
    });

    await check('1 column, a strip, 3x2, 3x3, 4x3, 6x4 in English: nothing clipped', async () => {
      await sizesClean(env, [[1, 2], [3, 1], [6, 1], [3, 2], [3, 3], [4, 3], [6, 4]]);
    });

    await check('the panel: every month newest first with its change, the next date and the rule; full screen clean', async () => {
      const page = await open(env, { w: 4, h: 3 });
      try {
        await H.openPanel(page, 'checking');
        const p = (await text(page, '#panel .panel-body')).replace(/\s+/g, ' ');
        assert(/Apr 2\s*\$1,603\s*−\$85/.test(p) && /Jan 5\s*\$1,362\s*\+\$212/.test(p) && /Dec 3\s*\$1,150/.test(p), p);
        assert(/first Tuesday/.test(p), 'no rule');
        await H.fullScreen(page);
        const q = await page.evaluate(inspect, ['#panel .panel-body', 1]);
        assert(!q.length, q.slice(0, 4).join('; '));
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('Guest mode: every dollar figure blurred on the tile and the panel', async () => {
      for (const sz of [[1, 2], [6, 1], [4, 3]]) {
        const page = await open(env, { w: sz[0], h: sz[1], storage: { 'homeHub.guest.v1': 'on' } });
        try {
          const t = await seen(page, SEL);
          assert(!FIGURES.test(t), sz.join('x') + ': ' + t);
        } finally { await page.ctx.close(); }
      }
      const page = await open(env, { w: 4, h: 3, storage: { 'homeHub.guest.v1': 'on' } });
      try {
        await H.openPanel(page, 'checking');
        const p = await seen(page, '#panel');
        assert(!FIGURES.test(p), 'panel: ' + p);
        noErrors(page);
      } finally { await page.ctx.close(); }
    });

    await check('Spanish and Spanish 25% longer (with Á ñ ¿ ¡): every size, panel and full screen, nothing clipped', async () => {
      for (const long of [false, true]) {
        await sizesClean(env, [[1, 2], [3, 1], [6, 1], [3, 2], [3, 3], [4, 3], [6, 4]], { lang: 'es', long: long });
        const page = await open(env, { w: 4, h: 3, lang: 'es', long: long });
        try {
          if (!long) assert((await text(page, '.cell[data-widget="checking"] .tile-title')) === 'Cuenta corriente por mes', 'title');
          await H.openPanel(page, 'checking');
          let p = await page.evaluate(inspect, ['#panel .panel-body', 1]);
          assert(!p.length, 'panel' + (long ? ' (longer)' : '') + ': ' + p.slice(0, 4).join('; '));
          await H.fullScreen(page);
          p = await page.evaluate(inspect, ['#panel .panel-body', 1]);
          assert(!p.length, 'full screen' + (long ? ' (longer)' : '') + ': ' + p.slice(0, 4).join('; '));
          noErrors(page);
        } finally { await page.ctx.close(); }
      }
      await env.setBudget(snap({ months: UP.months.slice(4) }));
      await sizesClean(env, [[3, 2], [3, 3], [4, 3]], { lang: 'es', long: true });
      await env.setBudget(snap());
    });
  } finally {
    await env.stop();
  }

  const empty = await H.start({ snapshot: false });
  try {
    await empty.setBudget(H.budgetSample.snapshot({ sentAt: FRESH, only: ['room'] }));
    await check('no checkingMonths section: "Waiting for the budget app", in English and Spanish, nothing clipped', async () => {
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

  await check('checking.js and checking-math.js are plain ES5, the CSS never animates, every English string has a Spanish one', () => {
    let acorn = null;
    for (const p of ['acorn', '/opt/node-tools/node_modules/acorn', '/usr/local/lib/node_modules_global/acorn']) {
      try { acorn = require(p); break; } catch (e) { /* next */ }
    }
    let src = '';
    for (const f of ['widgets/checking.js', 'checking-math.js']) {
      src = fs.readFileSync(path.join(ROOT, 'app', f), 'utf8');
      if (acorn) acorn.parse(src, { ecmaVersion: 5 });
      else assert(!/(^|[^.\w])(let|const|class)\s|=>|`/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), f + ': ES2015 syntax');
    }
    src = fs.readFileSync(path.join(ROOT, 'app', 'widgets', 'checking.js'), 'utf8');
    assert(!/transition|animation|@keyframes/.test(fs.readFileSync(path.join(ROOT, 'app', 'widgets', 'checking.css'), 'utf8')), 'the stylesheet animates');
    const sandbox = { document: { createElement: () => ({}) }, console: console, setTimeout: () => 0 };
    sandbox.window = sandbox;
    vm.runInNewContext(src, sandbox);
    const en = sandbox.HUB_CHECKING_TEST.STRINGS;
    const i18n = fs.readFileSync(path.join(ROOT, 'app', 'i18n.js'), 'utf8');
    const SAME = ['thousands', 'cash', 'minus', 'plus'];
    const miss = [];
    (function walk(o, p) {
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (typeof v === 'string') { if (v && SAME.indexOf(k) < 0 && i18n.indexOf("'checking." + (p ? p + '.' : '') + k + "'") < 0) miss.push((p ? p + '.' : '') + k); }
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
