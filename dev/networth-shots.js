/*
 * Before and after pictures of the Budget layout's top-left tile:
 * node dev/networth-shots.js <out dir>
 * (needs Playwright and port 8095 free; deviceScaleFactor 2; made-up figures).
 * Saves, in English and Spanish: the whole Budget layout with Daily room
 * (before) and with Net worth in its place (after), only that tile changed;
 * the Net worth tile alone; the panel opened in place; and Guest mode.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./awws-harness');
const out = process.argv[2] || path.join(__dirname, '..', 'shots-networth');
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const SEEN = { 'homeHub.budget.seen.v1': '["a-1042"]' };
const REST = [
  { widget: 'spending', x: 4, y: 0, w: 8, h: 3 },
  { widget: 'budget-lab', x: 0, y: 3, w: 4, h: 3 },
  { widget: 'budget-card', x: 4, y: 3, w: 4, h: 3 },
  { widget: 'budget-goals', x: 8, y: 3, w: 4, h: 3 }
];
const BEFORE = [{ widget: 'budget-room', x: 0, y: 0, w: 4, h: 3 }].concat(REST);
const AFTER = [{ widget: 'networth', x: 0, y: 0, w: 4, h: 3 }].concat(REST);
const NET = {
  total: 39095.65, checking: 1400.05, savings: 8000.25, investments: 30120.75, cards: 425.4,
  accounts: [
    { label: 'Everyday Checking', kind: 'checking', value: 1400.05 },
    { label: 'High Yield Savings', kind: 'savings', value: 8000.25 },
    { label: 'Roth IRA', kind: 'investment', value: 22000.5 },
    { label: 'Brokerage', kind: 'investment', value: 8120.25 },
    { label: 'Sapphire Reserve', kind: 'card', value: 300.4 },
    { label: 'Freedom', kind: 'card', value: 125 }
  ]
};

async function shot(env, name, layout, o) {
  o = o || {};
  const storage = Object.assign({}, SEEN, o.guest ? { 'homeHub.guest.v1': 'on' } : {});
  if (o.lang) storage['homeHub.lang'] = o.lang;
  const page = await env.newPage({ layout: layout, storage: storage, scale: 2, lang: o.lang });
  try {
    await H.sleep(500);
    if (o.panel) { await H.openPanel(page, 'networth'); await H.sleep(400); }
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
  try {
    const s = H.budgetSample.snapshot({ sentAt: iso(H.MONDAY - 60000) });
    s.networth = NET;
    await env.setBudget(s);
    for (const lang of ['en', 'es']) {
      await shot(env, 'before-layout-' + lang, BEFORE, { lang: lang });
      await shot(env, 'after-layout-' + lang, AFTER, { lang: lang });
      await shot(env, 'before-tile-' + lang, BEFORE, { lang: lang, tile: 'budget-room' });
      await shot(env, 'after-tile-' + lang, AFTER, { lang: lang, tile: 'networth' });
      await shot(env, 'after-panel-' + lang, AFTER, { lang: lang, panel: true });
    }
    await shot(env, 'after-tile-guest-en', AFTER, { guest: true, tile: 'networth' });
  } finally { await env.stop(); }
})().catch((e) => { console.log(e); process.exit(1); });
