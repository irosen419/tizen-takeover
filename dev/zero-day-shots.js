/*
 * Pictures of the $0 day marks (gold dot on Budget lab's day dots, gold star
 * on the daily bar charts), for before and after comparisons:
 *   node dev/zero-day-shots.js --out <folder> --prefix <before|after>
 *
 * Made-up figures (dev/budget-sample.js spendingDays, goals $75 then $60),
 * with Nov 4 and Nov 12 at $0. Clock Monday 16 November 2026. Saves, in
 * English and Spanish: the Budget lab tile at 3x1, 3x2 and 4x3, the Spending
 * tile at 3x2, 4x3 and 8x3, the Budget lab panel's graph, the Spending
 * Trend page, and both in Guest mode (English). Needs Playwright and port
 * 8095 free. Nothing reaches the internet.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./awws-harness');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const OUT = path.resolve(arg('--out') || 'zero-day');
const PREFIX = arg('--prefix') || 'after';
const GOALS = JSON.stringify(H.budgetSample.SPENDING_GOALS);
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

function storage(o) {
  const s = { 'homeHub.budget.seen.v1': '["a-1042"]', 'spending-test-goals': GOALS };
  if (o.guest) s['homeHub.guest.v1'] = 'on';
  if (o.lang) s['homeHub.lang'] = o.lang;
  return s;
}

function open(env, widget, w, h, o) {
  return env.newPage({ layout: [{ widget: widget, x: 0, y: 0, w: w, h: h }], storage: storage(o), scale: 2,
    lang: o.lang, config: H.budgetSample.spendingHook, motion: 'fade' });
}

async function tile(env, widget, w, h, o) {
  const page = await open(env, widget, w, h, o);
  try {
    await H.sleep(1800);
    const el = await page.$('.cell[data-widget="' + widget + '"] .tile');
    const file = path.join(OUT, PREFIX + '-' + widget + '-' + w + 'x' + h + '-' + (o.guest ? 'guest' : o.lang) + '.png');
    await el.screenshot({ path: file });
    console.log(file);
  } finally { await page.ctx.close(); }
}

async function panel(env, widget, o, name) {
  const page = await open(env, widget, 4, 3, o);
  try {
    await H.openPanel(page, widget);
    await H.sleep(2600);
    let clip = null;
    if (widget === 'budget-lab') {
      // The graph section only: scroll it into view and frame it.
      clip = await page.evaluate(() => {
        const s = document.querySelector('.bl-gg-sec');
        if (!s) return null;
        s.scrollIntoView({ block: 'center' });
        const r = s.getBoundingClientRect();
        return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: r.width + 32, height: r.height + 32 };
      });
      await H.sleep(400);
      if (clip) clip = await page.evaluate(() => {
        const r = document.querySelector('.bl-gg-sec').getBoundingClientRect();
        return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: r.width + 32, height: r.height + 32 };
      });
    }
    const file = path.join(OUT, PREFIX + '-' + name + '.png');
    await page.screenshot(clip ? { path: file, clip: clip } : { path: file });
    console.log(file);
  } finally { await page.ctx.close(); }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const env = await H.start({});
  try {
    const snap = H.budgetSample.snapshot({ sentAt: iso(H.MONDAY - 60000), trend: true, payday: true });
    snap.pace.days.forEach((d) => { if (d.date === '2026-11-04') d.spent = 0; });
    await env.setBudget(snap);
    for (const lang of ['en', 'es']) {
      const o = { lang };
      await tile(env, 'budget-lab', 3, 1, o);
      await tile(env, 'budget-lab', 3, 2, o);
      await tile(env, 'budget-lab', 4, 3, o);
      await tile(env, 'spending', 3, 2, o);
      await tile(env, 'spending', 4, 3, o);
      await tile(env, 'spending', 8, 3, o);
      await panel(env, 'budget-lab', o, 'budget-lab-graph-' + lang);
      await panel(env, 'spending', o, 'spending-page-' + lang);
    }
    await panel(env, 'budget-lab', { lang: 'en', guest: true }, 'budget-lab-graph-guest');
    await panel(env, 'spending', { lang: 'en', guest: true }, 'spending-page-guest');
    await tile(env, 'budget-lab', 4, 3, { lang: 'en', guest: true });
    await tile(env, 'spending', 4, 3, { lang: 'en', guest: true });
  } finally { await env.stop(); }
})().catch((e) => { console.log(e); process.exit(1); });
