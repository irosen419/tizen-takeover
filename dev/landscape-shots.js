/*
 * The phone turned sideways: node dev/landscape-shots.js [outDir] [tag]
 *
 * Starts the real Pi server (pi/server.js, throwaway data, a seeded pantry)
 * and opens the touch app at iPhone landscape sizes (844x390, 932x430) and
 * one portrait phone and one tablet size, with the Moods resource answered by the made-up Pi in
 * dev/moods-test.js. Saves, per size: the Moods view (#/moods) and the
 * Pantry "Usual items" view (#/pantry), English and Spanish. Each file is
 * <tag>-<what>-<size>-<lang>.png in outDir (default the scratch folder
 * dev/shots/landscape). Device scale 2. Needs Playwright.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const hubServer = require('../pi/server');
const { fakePi } = require('./moods-test');

const ROOT = path.join(__dirname, '..');
const OUT = process.argv[2] || path.join(ROOT, 'dev/shots/landscape');
const TAG = process.argv[3] || 'shot';
const SIZES = [[844, 390], [932, 430], [390, 844], [1024, 768]];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-land-'));
  const hub = hubServer.start({ port: 0, token: 'landscape-shots-token-0123456789ab', log: false, dataDir: dataDir, appDir: path.join(ROOT, 'app') });
  await hub.ready;
  const base = 'http://127.0.0.1:' + hub.port;
  const post = (ops) => fetch(base + '/pantry/ops', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-Hub-Touch': '1' }, body: JSON.stringify({ ops: ops })
  }).then((r) => r.json());
  await post([
    { op: 'add', name: 'Chobani Greek yogurt, mixed berry', brand: 'Chobani', qty: 1, location: 'fridge' },
    { op: 'add', name: 'Philadelphia cream cheese', qty: 3, location: 'fridge' },
    { op: 'add', name: 'Café molido tostado oscuro para cafetera de goteo', brand: 'Café Bustelo', qty: 3, location: 'pantry' },
    { op: 'add', name: 'Frozen peas', qty: 4, location: 'freezer' }
  ]);
  const list = hub.pantry.ownedList();
  await post(list.map((p) => ({ op: 'edit', id: p.id, preferredStore: 'Tom Thumb', restockAt: /Chobani/.test(p.name) ? 1 : 1 })));

  const browser = await chromium.launch();
  const saved = [];
  try {
    for (const [w, h] of SIZES) {
      for (const lang of ['en', 'es']) {
        const fake = fakePi({ grow: lang === 'es' });
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
        await ctx.addInitScript((l) => { try { localStorage.setItem('homeHub.lang', l); localStorage.setItem('homeHub.pantry.tab', 'usual'); } catch (e) { /* */ } }, lang);
        // The real /touch/state plus the made-up Pi's moods.
        await ctx.route(base + '/touch/state', async (r) => {
          const res = await r.fetch();
          const j = await res.json();
          j.moods = { rev: 2, data: fake.res };
          r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
        });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const size = w + 'x' + h;

        await page.goto(base + '/app/touch.html#/moods');
        await page.waitForSelector('.mt-hero svg', { timeout: 10000 });
        await page.waitForTimeout(600);
        await page.evaluate(() => { const n = document.querySelector('.mt-root'); if (n) n.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); });
        await page.waitForTimeout(200);
        let f = path.join(OUT, TAG + '-moods-' + size + '-' + lang + '.png');
        await page.screenshot({ path: f });
        saved.push(f);

        await page.goto(base + '/app/touch.html#/pantry');
        await page.waitForSelector('.px-row', { timeout: 10000 });
        await page.waitForTimeout(400);
        await page.evaluate(() => { const n = document.querySelector('.px-list'); if (n) n.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); });
        await page.waitForTimeout(200);
        f = path.join(OUT, TAG + '-pantry-' + size + '-' + lang + '.png');
        await page.screenshot({ path: f });
        saved.push(f);

        const over = await page.evaluate(() => {
          const out = [];
          document.querySelectorAll('.px-row').forEach((row) => {
            const box = (row.closest('.t-pane') || row.closest('.t-body')).getBoundingClientRect();
            row.querySelectorAll('*').forEach((n) => { const r = n.getBoundingClientRect(); if (r.width && r.right > box.right + 1) out.push(n.className); });
            const name = row.querySelector('.px-name');
            if (name && name.getBoundingClientRect().width < 80) out.push('narrow name ' + Math.round(name.getBoundingClientRect().width));
          });
          const past = [].filter.call(document.querySelectorAll('body *'), (n) => n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.className).slice(0, 4);
          return { out: out.slice(0, 6), dev: document.querySelector('.t-app').className, past: past };
        });
        console.log(size + ' ' + lang + ' ' + JSON.stringify(over) + (errors.length ? ' errors: ' + errors.join(' | ') : ''));
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    hub.close && hub.close();
  }
  console.log('saved ' + saved.length + ' to ' + OUT);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
