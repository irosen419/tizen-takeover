/*
 * Pictures of Vibes' one Looks section (every whole-room look, the Wall /
 * Lamp / Bars / Kitchen switches, filters and favourites; pi/roomlooks.js):
 *   node dev/vibes-looks-shots.js --out <folder> [--root <repo>] [--tag before|after] [--scale 2]
 *
 * Per language (en, es): the Vibes panel with Chill on and the focus on it
 * ("panel"), the same at full screen ("full"), full screen on the Favourites
 * filter while picking favourites ("favs"); then a tablet (1280x800, touch)
 * and a phone held sideways (932x430, touch), English only. --root shoots
 * another checkout (main, for "before": its Whole room row and the rows the
 * section replaced). Runs the preview, the Pi's real hub server from this
 * checkout, the made-up Home Assistant (dev/mock-lights.js) and the made-up
 * plant wall (dev/mock-wall.js): never a real light. Port 8095 free.
 */
'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const HERE = path.join(__dirname, '..');
const ROOT = path.resolve(arg('--root') || HERE);
const OUT = path.resolve(arg('--out') || path.join(os.tmpdir(), 'vibes-looks-shots'));
const TAG = arg('--tag') || 'after';
const SCALE = Number(arg('--scale')) || 2;
const mockLights = require(path.join(HERE, 'dev', 'mock-lights'));
const mockWall = require(path.join(HERE, 'dev', 'mock-wall'));
const ambience = require(path.join(HERE, 'pi', 'ambience'));
const TOKEN = 'preview-token-not-a-secret-000000';
const BLOCKED = ['api.open-meteo.com', 'geocoding-api.open-meteo.com', 'ipwho.is', 'get.geojs.io', 'pub-1a6256c9f3df467ba787267fe45d9fee.r2.dev', require(path.join(HERE, 'dev', 'pi-host'))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAIR = [{ widget: 'nowplaying', x: 0, y: 0, w: 4, h: 6 }, { widget: 'ambience', x: 4, y: 0, w: 8, h: 6 }];

function spare() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function until(fn, ms, text) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return; } catch (e) { /* again */ } await sleep(60); }
  throw new Error(text);
}
function api(port, method, route, body) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: port, path: route, method: method, headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => { try { resolve(JSON.parse(out)); } catch (e) { resolve(out); } });
    });
    req.on('error', reject);
    req.end(text);
  });
}

let previewProc = null;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pagePort = await spare();
  const PAGE = 'http://127.0.0.1:' + pagePort;
  const lights = await mockLights.start({});
  const wall = await mockWall.start();
  const preview = previewProc = childProcess.spawn(process.execPath, [path.join(ROOT, 'dev', 'preview.js')], {
    env: Object.assign({}, process.env, { HUB_PAGE_PORT: String(pagePort), HUB_SERVICE_PORT: '8095', HUB_LIVE_PORT: 'off', LIGHTS_MODE: 'off', HUB_SPOTIFY: 'off' }), stdio: 'ignore'
  });
  await until(() => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: pagePort, path: '/', timeout: 500 }, (r) => { r.resume(); resolve(true); }).on('error', () => resolve(false));
  }), 10000, 'the preview did not start');
  const piPort = await spare();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-vibes-looks-'));
  ambience.saveConfig(dir, ambience.validateConfig(JSON.parse(fs.readFileSync(path.join(HERE, 'pi', 'ambience.example.json'), 'utf8'))));
  // The Pi's server from the checkout being shot (main has no parts route).
  const pi = require(path.join(ROOT, 'pi', 'server.js')).start({
    token: TOKEN, port: piPort, host: '127.0.0.1', origins: [PAGE], dataDir: dir, log: false, timezone: 'America/Chicago', allowHttp: true,
    ambienceEnv: { HA_URL: lights.url, HA_TOKEN: lights.token, WLED_URL: lights.wledUrl, KITCHEN_HA_LIGHTS: lights.entities.slice(1, 3).join(',') }, ambience: { timeoutMs: 700 },
    moodsEnv: { WLED_URL: wall.url }, moods: { presetSettleMs: 0, presetPollMs: 5 }
  });
  await pi.ready;
  const browser = await chromium.launch();
  const saved = [];

  const hasFav = fs.readFileSync(path.join(ROOT, 'pi', 'roomlooks.js'), 'utf8').indexOf('setFav') >= 0;
  async function preset() {
    lights.reset();
    lights.set(lights.entities[0], true, 40);
    await api(piPort, 'POST', '/api/vibes/looks', { part: 'kitchen', on: true });
    await api(piPort, 'POST', '/api/vibes/looks', { look: 'chill' });
    if (hasFav) for (const id of ['chill', 'night-light', 'octane', 'gravimeter']) await api(piPort, 'POST', '/api/vibes/looks', { fav: id, on: true });
    if (pi.ambience && pi.ambience.poll) await pi.ambience.poll();
    await sleep(1700);
  }
  async function newPage(o) {
    const context = await browser.newContext(Object.assign({ viewport: o.vp || { width: 1920, height: 1080 }, deviceScaleFactor: SCALE },
      o.touch ? { hasTouch: true, isMobile: true } : {}));
    await context.route('**/*', (route) => (BLOCKED.indexOf(new URL(route.request().url()).hostname) >= 0 ? route.abort() : route.continue()));
    await context.addInitScript((lay) => {
      try {
        localStorage.setItem('homeHub.layout', JSON.stringify(lay));
        localStorage.setItem('homeHub.layoutChoice', JSON.stringify({ id: 'shots', piSig: '' }));
      } catch (e) { /* */ }
    }, PAIR);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('page error: ' + e.message));
    await page.goto(PAGE + '/hub.html?live=' + encodeURIComponent('http://127.0.0.1:' + piPort) + '&motion=fade&clay=off&viz=wash&lang=' + o.lang + (o.touch ? '&as=tablet' : ''));
    await page.waitForSelector('.tile', { state: 'attached' });
    await until(() => page.evaluate(() => window.HUB_LIVE && window.HUB_LIVE.status().state === 'live' && !window.HUB_TEST.busy()), 10000, 'not live');
    await sleep(800);
    await page.evaluate(() => window.HUB_TEST.openPanel('ambience'));
    await until(() => page.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy()), 6000, 'no Vibes panel');
    if (o.full) {
      for (let i = 0; i < 14; i++) {
        const on = await page.evaluate(() => { const f = document.querySelector('#panel .is-focused'); return !!f && !document.querySelector('#panel .panel-body').contains(f); });
        if (on) break;
        await page.keyboard.press('ArrowUp');
        await sleep(90);
      }
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full' && !window.HUB_TEST.busy()), 6000, 'no full screen');
      // Everything off, the Wall switch, the All filter, the first look.
      for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); await sleep(120); }
    }
    await sleep(500);
    const keys = async (list) => { for (const k of list) { await page.keyboard.press(k); await sleep(160); } };
    // The Favourites filter, then Pick favourites, then the first favourite.
    if (o.favs) await keys(['ArrowUp', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter', 'ArrowRight', 'Enter', 'ArrowDown', 'ArrowRight']);
    await sleep(500);
    return page;
  }
  async function save(page, name) {
    await sleep(500);
    const file = path.join(OUT, TAG + '-' + name + '.png');
    await page.screenshot({ path: file });
    saved.push(file);
    console.log(file);
  }

  const SHOTS = [['panel', {}], ['full', { full: true }], ['favs', { full: true, favs: true }],
    ['tablet', { vp: { width: 1280, height: 800 }, touch: true }], ['phone', { vp: { width: 932, height: 430 }, touch: true }]];
  for (const lang of ['en', 'es']) {
    for (const [name, o] of SHOTS) {
      if ((name === 'tablet' || name === 'phone') && lang === 'es') continue;
      if (name === 'favs' && !hasFav) continue;
      await preset();
      const page = await newPage(Object.assign({ lang: lang }, o));
      await save(page, name + '-' + lang);
      await page.context().close();
    }
  }
  await browser.close();
  pi.close && pi.close();
  lights.close && lights.close();
  wall.close && wall.close();
  preview.kill();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* */ }
  console.log(saved.length + ' pictures in ' + OUT);
  process.exit(0);
}
main().catch((e) => { console.error(e); if (previewProc) previewProc.kill(); process.exit(1); });
