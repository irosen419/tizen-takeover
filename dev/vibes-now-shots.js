/*
 * Pictures of Now and Everything off at the top of the Vibes panel:
 *   node dev/vibes-now-shots.js --out <folder> [--root <repo>] [--tag before|after] [--scale 2]
 *
 * Per language (en, es): the panel with a mood on the wall and a room light
 * on ("on"), right after Everything off with Undo offered ("off", after
 * only), and the same at full screen. Then a tablet (1280x800, touch) and a
 * phone held sideways (932x430, touch). --root shoots another checkout (main,
 * for the "before" pictures, which have no Now: files are named <tag>-<name>.png).
 * Runs the preview, the Pi's real hub server from this checkout, the made-up
 * Home Assistant (dev/mock-lights.js) and the pretend plant wall
 * (dev/mock-wall.js): never a real light. Port 8095 free.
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
const OUT = path.resolve(arg('--out') || path.join(os.tmpdir(), 'vibes-now-shots'));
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-vibes-now-'));
  ambience.saveConfig(dir, ambience.validateConfig(JSON.parse(fs.readFileSync(path.join(HERE, 'pi', 'ambience.example.json'), 'utf8'))));
  const pi = require(path.join(HERE, 'pi', 'server.js')).start({
    token: TOKEN, port: piPort, host: '127.0.0.1', origins: [PAGE], dataDir: dir, log: false, timezone: 'America/Chicago', allowHttp: true,
    ambienceEnv: { HA_URL: lights.url, HA_TOKEN: lights.token, WLED_URL: lights.wledUrl }, ambience: { timeoutMs: 700 },
    moodsEnv: { WLED_URL: wall.url }, moods: { presetSettleMs: 0, presetPollMs: 5 }
  });
  await pi.ready;
  const browser = await chromium.launch();
  const saved = [];

  async function roomOn() {
    await api(piPort, 'POST', '/api/moods/set', { id: 'aurora', pair: false });
    lights.reset();
    lights.set(lights.entities[0], true, 40);
    if (pi.ambience && pi.ambience.poll) await pi.ambience.poll();
    await sleep(1700);   // the screens' rate limit, and the "vibes" push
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
      await page.evaluate(() => window.HUB_TEST.setMode ? window.HUB_TEST.setMode('full') : null);
      if ((await page.evaluate(() => window.HUB_TEST.mode())) !== 'full') {
        for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
        await page.keyboard.press('Enter');
      }
      await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full' && !window.HUB_TEST.busy()), 6000, 'no full screen');
    }
    await sleep(600);
    return page;
  }
  async function save(page, name) {
    await sleep(500);
    const file = path.join(OUT, TAG + '-' + name + '.png');
    await page.screenshot({ path: file });
    saved.push(file);
    console.log(file);
  }
  async function allOff(page, touch) {
    if (!(await page.evaluate(() => !!document.querySelector('#panel .am-off')))) return false;
    if (touch) await page.tap('#panel .am-off'); else await page.evaluate(() => document.querySelector('#panel .am-off').click());
    await until(() => page.evaluate(() => !!document.querySelector('#panel .am-off.is-undo')), 8000, 'no Undo');
    await sleep(300);
    return true;
  }

  const SHOTS = [['panel', {}], ['full', { full: true }], ['tablet', { vp: { width: 1280, height: 800 }, touch: true }], ['phone', { vp: { width: 932, height: 430 }, touch: true }]];
  for (const lang of ['en', 'es']) {
    for (const [name, o] of SHOTS) {
      await roomOn();
      const page = await newPage(Object.assign({ lang: lang }, o));
      await save(page, name + '-on-' + lang);
      if ((name === 'panel' || name === 'phone') && await allOff(page, o.touch)) await save(page, name + '-off-' + lang);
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
