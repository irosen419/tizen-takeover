/*
 * Before and after pictures of the Main layout's bottom-right tile:
 * node dev/main-lab-shots.js <out dir>
 * (needs Playwright and port 8095 free; deviceScaleFactor 2; made-up figures).
 * Main as saved on the Pi with Daily room (before) and Budget lab in the same
 * 3x3 slot (after), only that tile changed, in English and Spanish, plus the
 * Budget lab tile alone.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./awws-harness');
const out = process.argv[2] || path.join(__dirname, '..', 'shots-main-lab');
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const SEEN = { 'homeHub.budget.seen.v1': '["a-1042"]' };
const REST = [
  { widget: 'today', x: 0, y: 0, w: 3, h: 2 }, { widget: 'weather', x: 0, y: 2, w: 3, h: 2 },
  { widget: 'wotd', x: 0, y: 4, w: 3, h: 1 }, { widget: 'allsounds', x: 0, y: 5, w: 3, h: 1 },
  { widget: 'calendar', x: 3, y: 0, w: 3, h: 3 }, { widget: 'todo', x: 3, y: 3, w: 3, h: 2 },
  { widget: 'entertainment', x: 3, y: 5, w: 3, h: 1 }, { widget: 'awws', x: 6, y: 0, w: 3, h: 3 },
  { widget: 'grocery', x: 6, y: 3, w: 3, h: 2 }, { widget: 'ambience', x: 6, y: 5, w: 3, h: 1 },
  { widget: 'investments', x: 9, y: 0, w: 3, h: 3 }
];
const BEFORE = REST.concat([{ widget: 'budget-room', x: 9, y: 3, w: 3, h: 3 }]);
const AFTER = REST.concat([{ widget: 'budget-lab', x: 9, y: 3, w: 3, h: 3 }]);

async function shot(env, name, layout, o) {
  const storage = Object.assign({}, SEEN, { 'homeHub.lang': o.lang });
  const page = await env.newPage({ layout: layout, storage: storage, scale: 2, lang: o.lang });
  try {
    await H.sleep(700);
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
    await env.setBudget(H.budgetSample.snapshot({ sentAt: iso(H.MONDAY - 60000) }));
    for (const lang of ['en', 'es']) {
      await shot(env, 'before-main-' + lang, BEFORE, { lang: lang });
      await shot(env, 'after-main-' + lang, AFTER, { lang: lang });
      await shot(env, 'before-tile-' + lang, BEFORE, { lang: lang, tile: 'budget-room' });
      await shot(env, 'after-tile-' + lang, AFTER, { lang: lang, tile: 'budget-lab' });
    }
  } finally { await env.stop(); }
})().catch((e) => { console.log(e); process.exit(1); });
