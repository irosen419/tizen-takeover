/*
 * $0 spend days in gold: node dev/zero-day-test.js
 *
 * The real hub in headless Chromium (dev/awws-harness.js) with the made-up
 * month of dev/budget-sample.js (spendingDays, $0 on Oct 20, 29, 31 and
 * Nov 12; goals $75 then $60), Nov 4 also set to $0, clock Monday Nov 16.
 * Checks:
 *   - Budget lab tile: the day dots for Nov 4 and Nov 12 (and only those)
 *     are gold (is-zero), still green underneath (is-under);
 *   - today is never gold: with today's figure at $0 in the data, no star
 *     or bar is drawn for it, and its Budget lab dot is the live ring
 *     (lab.spentToday so far), not a finished $0 day;
 *   - Spending tile and Trend page: a gold star per $0 day in place of the
 *     old dot, its lowest point just above the baseline, never below it;
 *   - Budget lab panel graph: a gold star per $0 day, no bar for it;
 *   - Guest mode: <html> has hub-guest; the dots go back to green and the
 *     stars to the plain bar grey (nothing extra shown);
 *   - the gold is not the amber or the green (computed colours).
 * Needs Playwright and port 8095 free. Prints one line per check and
 * "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const H = require('./awws-harness');

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const GOALS = JSON.stringify(H.budgetSample.SPENDING_GOALS);
let passed = 0;
let failed = 0;

async function check(name, fn) {
  try { await fn(); passed++; console.log('ok    ' + name); } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + (e && e.message ? e.message : e)); }
}
function assert(ok, text) { if (!ok) throw new Error(text); }

function open(env, widget, w, h, o) {
  o = o || {};
  const s = { 'homeHub.budget.seen.v1': '["a-1042"]', 'spending-test-goals': GOALS };
  if (o.guest) s['homeHub.guest.v1'] = 'on';
  return env.newPage({ layout: [{ widget: widget, x: 0, y: 0, w: w, h: h }], storage: s, config: H.budgetSample.spendingHook, motion: 'fade' });
}

function pips() {
  return Array.prototype.map.call(document.querySelectorAll('.cell[data-widget="budget-lab"] .bl-gpip'), (n) => ({
    cls: n.className, bg: getComputedStyle(n).backgroundColor }));
}

function stars(sel) {
  const svg = document.querySelector(sel + ' .spd-svg');
  const base = Number(svg.querySelector('.spd-base').getAttribute('y1'));
  return Array.prototype.map.call(svg.querySelectorAll('.spd-zero'), (n) => {
    const b = n.getBBox();
    return { cls: n.getAttribute('class'), tag: n.tagName, bottom: b.y + b.height, base: base, fill: getComputedStyle(n).fill };
  });
}

async function main() {
  const env = await H.start({});
  try {
    const snap = H.budgetSample.snapshot({ sentAt: iso(H.MONDAY - 60000), trend: true, payday: true });
    snap.pace.days.forEach((d) => { if (d.date === '2026-11-04') d.spent = 0; });
    // Today ($0 so far) in the data: it must not be marked.
    // (the Pi keeps at most 31 days: the oldest makes room)
    snap.pace.days.shift();
    snap.pace.days.push({ date: '2026-11-16', spent: 0 });
    await env.setBudget(snap);

    let gold = null;
    await check('Budget lab tile: gold dots on the $0 days only', async () => {
      const page = await open(env, 'budget-lab', 4, 3);
      try {
        await H.sleep(1200);
        const p = await page.evaluate(pips);
        assert(p.length === 14, 'dots: ' + p.length);
        const z = p.map((d, i) => /is-zero/.test(d.cls) ? i : -1).filter((i) => i >= 0);
        // 14 dots, Nov 3 to Nov 15 and today live: Nov 4 is index 1, Nov 12 index 9.
        assert(z.join() === '1,9', 'gold at ' + z.join());
        assert(/is-under/.test(p[1].cls) && /is-under/.test(p[9].cls), 'still judged under');
        // Today ($0 so far) is a live ring, never gold: the day is not over.
        assert(/is-live/.test(p[13].cls) && !/is-zero/.test(p[13].cls), 'today: ' + p[13].cls);
        gold = p[1].bg;
        assert(gold !== p[0].bg && gold !== p[4].bg, 'gold same as green or coral: ' + gold);
        assert(!H.errorsOf(page).length, H.errorsOf(page).join(' | '));
      } finally { await page.ctx.close(); }
    });

    await check('Spending tile and Trend page: stars above the baseline, today unmarked', async () => {
      const page = await open(env, 'spending', 4, 3);
      try {
        await H.sleep(1500);
        let s = await page.evaluate(stars, '.cell[data-widget="spending"]');
        assert(s.length === 2, 'tile stars: ' + s.length);
        s.forEach((x) => assert(x.tag === 'path' && /is-star/.test(x.cls) && x.bottom < x.base && x.bottom > x.base - 12, JSON.stringify(x)));
        await H.openPanel(page, 'spending');
        await H.sleep(2200);
        s = await page.evaluate(stars, '#panel');
        assert(s.length === 5, 'page stars: ' + s.length);
        s.forEach((x) => assert(x.bottom < x.base && x.bottom > x.base - 16, JSON.stringify(x)));
        const amber = await page.evaluate(() => { const c = document.querySelector('#panel .spd-cap'); return c ? getComputedStyle(c).stroke : null; });
        assert(s[0].fill !== amber, 'gold same as the amber cap: ' + amber);
        const last = await page.evaluate(() => document.querySelectorAll('#panel .spd-day').length);
        assert(last === 30, 'days drawn (Oct 16 dropped, today never): ' + last + ' (today must not be one)');
      } finally { await page.ctx.close(); }
    });

    await check('Budget lab graph: a star, no bar, for each $0 day', async () => {
      const page = await open(env, 'budget-lab', 4, 3);
      try {
        await H.openPanel(page, 'budget-lab');
        await H.sleep(1500);
        const g = await page.evaluate(() => {
          const box = document.querySelector('#panel .bl-gg');
          const base = box.querySelector('.bl-gg-base').getBoundingClientRect().top;
          return { stars: Array.prototype.map.call(box.querySelectorAll('.bl-gg-star path'), (p) => p.getBoundingClientRect().bottom - base),
            bars: box.querySelectorAll('.bl-gg-bar').length };
        });
        assert(g.stars.length === 5, 'stars: ' + g.stars.length);
        assert(g.bars === 25, 'bars: ' + g.bars);
        g.stars.forEach((d) => assert(d < 0 && d > -16, 'star bottom vs baseline: ' + d));
      } finally { await page.ctx.close(); }
    });

    await check('Guest mode: plain dots and grey stars', async () => {
      let page = await open(env, 'budget-lab', 4, 3, { guest: true });
      try {
        await H.sleep(1200);
        assert(await page.evaluate(() => document.documentElement.classList.contains('hub-guest')), 'no hub-guest class');
        const p = await page.evaluate(pips);
        assert(p[1].bg === p[0].bg && p[1].bg !== gold, 'guest dot: ' + p[1].bg);
        await page.evaluate(() => window.HUB_GUEST.set(false));
        assert(!(await page.evaluate(() => document.documentElement.classList.contains('hub-guest'))), 'class left on');
        assert((await page.evaluate(pips))[1].bg === gold, 'gold back after Guest off');
      } finally { await page.ctx.close(); }
      page = await open(env, 'spending', 4, 3, { guest: true });
      try {
        await H.sleep(1500);
        const s = await page.evaluate(stars, '.cell[data-widget="spending"]');
        const bar = await page.evaluate(() => getComputedStyle(document.querySelector('.cell[data-widget="spending"] .spd-bar')).fill);
        assert(s.length && s[0].fill === bar, 'guest star ' + (s[0] && s[0].fill) + ' vs bar ' + bar);
      } finally { await page.ctx.close(); }
    });
  } finally { await env.stop(); }
}

main().catch((e) => { failed++; console.log('FAIL  ' + (e && e.stack || e)); }).then(() => {
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
