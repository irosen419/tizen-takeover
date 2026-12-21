/*
 * Pictures of the Budget lab goal box with today live, before and after:
 *   node dev/budget-today-shots.js --out <folder> --prefix <before|after> [--scale 2]
 *
 * The made-up sample month of dev/budget-sample.js (goals $75 then $60),
 * clock Monday 16 November 2026, yesterday (Nov 15) over at $81. Cases, each
 * in English and Spanish (<prefix>-<case>-<en|es>.png):
 *   under   $23 spent so far today
 *   over    $84 spent so far today
 * Then the full screen's goal line for the under case (<prefix>-panel-<lang>).
 * Needs Playwright and port 8095 free. Every figure is made up.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./awws-harness');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const OUT = path.resolve(arg('--out') || 'budget-today');
const PREFIX = arg('--prefix') || 'after';
const SCALE = Number(arg('--scale') || 2);
const FRESH = new Date(H.MONDAY - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
const GOALS = JSON.stringify(H.budgetSample.SPENDING_GOALS);

function open(env, lang) {
  return env.newPage({ layout: [{ widget: 'budget-lab', x: 0, y: 0, w: 4, h: 3 }], scale: SCALE, motion: 'fade',
    config: H.budgetSample.spendingHook,
    storage: { 'homeHub.lang': lang, 'homeHub.budget.seen.v1': '["a-1042"]', 'spending-test-goals': GOALS } });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const env = await H.start({});
  try {
    for (const c of [{ name: 'under', spent: 23.4 }, { name: 'over', spent: 84.1 }]) {
      const snap = H.budgetSample.snapshot({ sentAt: FRESH, trend: true, payday: true });
      snap.pace.days.forEach((d) => { if (d.date === '2026-11-15') d.spent = 81.2; });
      snap.lab.spentToday = c.spent;
      await env.setBudget(snap);
      for (const lang of ['en', 'es']) {
        const page = await open(env, lang);
        try {
          await H.sleep(1200);
          const tile = await page.$('.cell[data-widget="budget-lab"] .tile');
          const file = path.join(OUT, PREFIX + '-' + c.name + '-' + lang + '.png');
          await tile.screenshot({ path: file });
          console.log(file);
          if (c.name === 'under') {
            await H.openPanel(page, 'budget-lab');
            await H.sleep(1500);
            const sum = await page.$('#panel .bl-gsum');
            if (sum) {
              const f2 = path.join(OUT, PREFIX + '-panel-' + lang + '.png');
              await sum.screenshot({ path: f2 });
              console.log(f2);
            }
          }
        } finally { await page.ctx.close(); }
      }
    }
  } finally { await env.stop(); }
}

main().catch((e) => { console.error(e); process.exit(1); });
