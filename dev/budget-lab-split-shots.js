/*
 * Pictures of Budget lab's Put it somewhere (row 7) at full screen, for the
 * movable split:
 *   node dev/budget-lab-split-shots.js --out <folder> --prefix <before|after> [--langs en,es] [--scale 1]
 *
 * Shots (<prefix>-<shot>-<lang>.png), each the Put it somewhere box:
 *   main      the cap moved $120 under the calculated one (Left on the cap),
 *             so it frees more than the split: in "after" the savings row
 *             has focus and Unassigned shows what is left
 *   unassigned  ("after" only) AWWS moved down $50: Unassigned grows
 *   small     ("after" only) the calculated cap, which frees nothing: the
 *             split needs more than the pool, Fit cap to my split
 *   guest     ("after" only) Guest mode: the figures blurred, nothing moves
 * The figures are made up. Dates are fixed in the script, never the zone.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./awws-harness');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const OUT = path.resolve(arg('--out') || 'budget-lab-split-shots');
const PREFIX = arg('--prefix') || 'after';
const SCALE = Number(arg('--scale') || 1);
const LANGS = (arg('--langs') || 'en,es').split(',');
const AT = Date.parse('2026-11-21T16:00:00Z');
const FRESH = new Date(AT - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
const LAYOUT = [{ widget: 'budget-lab', x: 0, y: 0, w: 4, h: 3 }, { widget: 'budget-room', x: 4, y: 0, w: 4, h: 3 }];

function snapshot() {
  const s = H.budgetSample.snapshot({ sentAt: FRESH });
  s.lab = { asOf: FRESH, room: 2000, spentToday: 0, daysLeft: 10, cardDate: '2026-12-01', monthDay: 21,
    split: [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150 }, { key: 'buffer', amount: 350 }] };
  s.merchants = { asOf: FRESH, month: '2026-11', combined: 300, items: [
    { label: 'Hilltop Grocer', mtd: 210.4, count: 6 }, { label: 'Quick Bites Delivery', mtd: 88.5, count: 4 }] };
  s.alerts = { asOf: FRESH, items: [] };
  delete s.runway;
  return s;
}

async function focusKey(page, key) {
  for (let i = 0; i < 30; i++) {
    const k = await page.evaluate(() => { const f = document.querySelector('#panel .is-focused'); return f ? f.getAttribute('data-key') : null; });
    if (k === key) return true;
    await H.key(page, 'ArrowDown');
  }
  return false;
}

async function shoot(page, file) {
  await page.evaluate(() => { const d = document.querySelector('#panel .bl-dest'); if (d) d.scrollIntoView({ block: 'center' }); });
  await H.sleep(300);
  const box = await page.evaluate(() => {
    const r = document.querySelector('#panel .bl-dest').getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  const pad = 12;
  await page.screenshot({ path: file, clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad } });
  console.log(file);
}

async function openLab(page) {
  await H.sleep(1000);
  await H.openPanel(page, 'budget-lab');
  if (await page.evaluate(() => window.HUB_TEST.mode()) !== 'full') await H.fullScreen(page);
  await H.sleep(600);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const env = await H.start({ at: AT, snapshot: false, calendars: false });
  const name = (shot, lang) => path.join(OUT, PREFIX + '-' + shot + '-' + lang + '.png');
  try {
    await env.setBudget(snapshot());
    for (const lang of LANGS) {
      const storage = { 'homeHub.lang': lang, 'homeHub.budget.seen.v1': '[]' };
      let page = await env.newPage({ layout: LAYOUT, scale: SCALE, storage: storage });
      try {
        await openLab(page);
        if (PREFIX !== 'before') await shoot(page, name('small', lang));
        // The page's clock stands still, so each press is $1: $200 down to $80.
        await focusKey(page, 'cap');
        for (let i = 0; i < 120; i++) await page.keyboard.press('ArrowLeft');
        await H.sleep(300);
        if (PREFIX !== 'before') await focusKey(page, 'split-savings');
        await shoot(page, name('main', lang));
        if (PREFIX !== 'before') {
          await focusKey(page, 'split-awws');
          for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
          await H.sleep(300);
          await shoot(page, name('unassigned', lang));
        }
      } finally { await page.ctx.close(); }
      if (PREFIX === 'before') continue;
      page = await env.newPage({ layout: LAYOUT, scale: SCALE, storage: Object.assign({ 'homeHub.guest.v1': 'on' }, storage) });
      try {
        await openLab(page);
        await focusKey(page, 'cap');
        for (let i = 0; i < 120; i++) await page.keyboard.press('ArrowLeft');
        await focusKey(page, 'split-savings');
        await H.key(page, 'ArrowRight', 3);
        await H.sleep(300);
        await shoot(page, name('guest', lang));
      } finally { await page.ctx.close(); }
    }
  } finally {
    await env.stop();
  }
}

main().catch((e) => { console.log('FAIL  ' + (e && e.stack || e)); process.exit(1); });
