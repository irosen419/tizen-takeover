/*
 * Pictures of Budget lab's Put it somewhere, before and after the movable
 * lines, with made-up figures (room $2,150 over 10 days, the cap moved to
 * $100 a day, so $1,150 is freed and the lines ask $1,000):
 *   node dev/budget-lab-split-shots.js --out <folder> [--scale 2] [--langs en,es] [--tablet]
 *
 * Shots: dest-<lang> (the section on the TV, focus on Savings when it can
 * take focus), dest-tablet-<lang> with --tablet. Run it in a checkout of
 * main for the before pictures.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./awws-harness');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const OUT = path.resolve(arg('--out') || 'budget-lab-split-shots');
const SCALE = Number(arg('--scale') || 2);
const LANGS = (arg('--langs') || 'en,es').split(',');
const TABLET = args.indexOf('--tablet') >= 0;
const AT = Date.parse('2026-11-21T16:00:00Z');
const FRESH = new Date(AT - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
const LAYOUT = [{ widget: 'budget-lab', x: 0, y: 0, w: 4, h: 3 }, { widget: 'budget-room', x: 4, y: 0, w: 4, h: 3 }];

function snapshot() {
  return {
    v: 1, sentAt: FRESH,
    lab: { asOf: FRESH, room: 2150, spentToday: 0, daysLeft: 10, cardDate: '2026-12-01', monthDay: 21,
      split: [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150 }, { key: 'buffer', amount: 350 }] },
    pace: { asOf: FRESH, days: [{ date: '2026-11-19', spent: 52, cap: 90 }, { date: '2026-11-20', spent: 61, cap: 90 }] }
  };
}

function capNow(page) { return page.evaluate(() => window.HUB_BUDGET_LAB_TEST.result().cap); }

// The cap down to $100 with Left: held presses speed up, then single ones.
async function capTo(page, want) {
  for (let i = 0; i < 200 && (await capNow(page)) > want + 30; i++) await H.key(page, 'ArrowLeft');
  for (let i = 0; i < 80 && (await capNow(page)) > want; i++) { await H.sleep(300); await H.key(page, 'ArrowLeft'); }
  for (let i = 0; i < 80 && (await capNow(page)) < want; i++) { await H.sleep(300); await H.key(page, 'ArrowRight'); }
}

async function shot(page, name) {
  const clip = await page.evaluate(() => {
    const n = document.querySelector('#panel .bl-dest');
    n.scrollIntoView({ block: 'center' });
    const r = n.getBoundingClientRect();
    return { x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8), width: r.width + 16, height: r.height + 16 };
  });
  await H.sleep(200);
  const file = path.join(OUT, name + '.png');
  await page.screenshot({ path: file, clip: clip });
  console.log(file);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const env = await H.start({ at: AT, snapshot: false, calendars: false });
  try {
    await env.setBudget(snapshot());
    for (const lang of LANGS) {
      for (const tablet of TABLET ? [false, true] : [false]) {
        const page = await env.newPage({ layout: LAYOUT, lang: lang, touch: tablet, query: tablet ? 'as=tablet' : undefined, scale: SCALE,
          storage: { 'homeHub.lang': lang, 'homeHub.budget.seen.v1': '[]' } });
        try {
          await H.sleep(800);
          await H.openPanel(page, 'budget-lab');
          if (await page.evaluate(() => window.HUB_TEST.mode()) !== 'full') await H.fullScreen(page);
          await H.sleep(300);
          await capTo(page, 100);
          // Focus on Savings, where the lines can take focus.
          for (let i = 0; i < 12; i++) {
            const k = await page.evaluate(() => { const f = document.querySelector('#panel .is-focused'); return f ? f.getAttribute('data-key') : null; });
            if (k === 'split-savings' || !(await page.evaluate(() => !!document.querySelector('#panel .bl-split')))) break;
            await H.key(page, 'ArrowDown');
          }
          await shot(page, 'dest-' + (tablet ? 'tablet-' : '') + lang);
        } finally { await page.ctx.close(); }
      }
    }
  } finally { await env.stop(); }
}

main().catch((e) => { console.log(e && e.stack || e); process.exit(1); });
