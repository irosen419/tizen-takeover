/*
 * Pictures of Checking by month (app/widgets/checking.js) and the Net worth
 * tile's new line: node dev/checking-shots.js <out dir>
 * (needs Playwright and port 8095 free; deviceScaleFactor 2; made-up figures
 * only).
 * Saves, in English and Spanish: the Budget layout before and after (only
 * Spending narrows and the new tile joins); the new tile with a rise, a fall
 * and one month (what it shows until Jan 5); the panel; Net worth on Main
 * before and after; Guest mode.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./awws-harness');
const out = process.argv[2] || path.join(__dirname, '..', 'shots-checking');
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const SEEN = { 'homeHub.budget.seen.v1': '["a-1042"]' };
const BEFORE = [
  { widget: 'networth', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'spending', x: 4, y: 0, w: 8, h: 3 },
  { widget: 'budget-lab', x: 0, y: 3, w: 4, h: 3 },
  { widget: 'budget-card', x: 4, y: 3, w: 4, h: 3 },
  { widget: 'budget-goals', x: 8, y: 3, w: 4, h: 3 }
];
const AFTER = [
  { widget: 'networth', x: 0, y: 0, w: 4, h: 3 },
  { widget: 'spending', x: 4, y: 0, w: 4, h: 3 },
  { widget: 'checking', x: 8, y: 0, w: 4, h: 3 },
  { widget: 'budget-lab', x: 0, y: 3, w: 4, h: 3 },
  { widget: 'budget-card', x: 4, y: 3, w: 4, h: 3 },
  { widget: 'budget-goals', x: 8, y: 3, w: 4, h: 3 }
];
const MAIN = [
  { widget: 'networth', x: 9, y: 0, w: 3, h: 3 },
  { widget: 'budget-lab', x: 9, y: 3, w: 3, h: 3 }
];
const NET = {
  total: 38731.65, checking: 1150.40, savings: 8000.25, investments: 30120.75, cards: 425.4,
  accounts: [
    { label: 'Everyday Checking', kind: 'checking', value: 1150.40 },
    { label: 'High Yield Savings', kind: 'savings', value: 8000.25 },
    { label: 'Roth IRA', kind: 'investment', value: 30120.75 },
    { label: 'Sapphire Reserve', kind: 'card', value: 425.4 }
  ]
};
const UP = { months: [
  { date: '2027-05-04', balance: 1871.4 }, { date: '2027-04-02', balance: 1602.9 }, { date: '2027-03-02', balance: 1688.2 },
  { date: '2027-02-02', balance: 1395.75 }, { date: '2027-01-05', balance: 1362.40 }, { date: '2026-12-03', balance: 1150.40 }] };
const DOWN = { months: [{ date: '2027-01-05', balance: 1002.40 }, { date: '2026-12-03', balance: 1150.40 }] };
const ONE = { months: [{ date: '2026-12-03', balance: 1150.40 }] };

async function shot(env, name, layout, o) {
  const storage = Object.assign({}, SEEN, o.guest ? { 'homeHub.guest.v1': 'on' } : {});
  if (o.lang) storage['homeHub.lang'] = o.lang;
  const page = await env.newPage({ layout: layout, storage: storage, scale: 2, lang: o.lang });
  try {
    await H.sleep(600);
    if (o.panel) { await H.openPanel(page, o.panel); await H.sleep(400); }
    if (o.tile) {
      const box = await page.evaluate((w) => {
        const r = document.querySelector('.cell[data-widget="' + w + '"]').getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      }, o.tile);
      const pad = 24;
      await page.screenshot({ path: path.join(out, name + '.png'),
        clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 } });
    } else {
      await page.screenshot({ path: path.join(out, name + '.png') });
    }
  } finally { await page.ctx.close(); }
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const env = await H.start({});
  const set = async (chk) => {
    const s = H.budgetSample.snapshot({ sentAt: iso(H.MONDAY - 60000) });
    s.networth = NET;
    if (chk) s.checkingMonths = chk;
    await env.setBudget(s);
  };
  try {
    for (const lang of ['en', 'es']) {
      await set(null);
      await shot(env, 'before-layout-' + lang, BEFORE, { lang });
      await shot(env, 'before-main-networth-' + lang, MAIN, { lang, tile: 'networth' });
      await set(UP);
      await shot(env, 'after-layout-' + lang, AFTER, { lang });
      await shot(env, 'after-tile-up-' + lang, AFTER, { lang, tile: 'checking' });
      await shot(env, 'after-main-networth-' + lang, MAIN, { lang, tile: 'networth' });
      await shot(env, 'after-panel-' + lang, AFTER, { lang, panel: 'checking' });
      await set(DOWN);
      await shot(env, 'after-tile-down-' + lang, AFTER, { lang, tile: 'checking' });
      await shot(env, 'after-main-networth-down-' + lang, MAIN, { lang, tile: 'networth' });
      await set(ONE);
      await shot(env, 'after-tile-first-' + lang, AFTER, { lang, tile: 'checking' });
    }
    await set(UP);
    await shot(env, 'after-tile-guest-en', AFTER, { guest: true, tile: 'checking' });
  } finally { await env.stop(); }
})().catch((e) => { console.log(e); process.exit(1); });
