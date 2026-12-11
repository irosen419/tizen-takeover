/*
 * Pictures of Follow music in Vibes (it was Now Playing's Lights follow bulb)
 * and the one lights test layout:
 *   node dev/vibes-follow-shots.js --out <folder> [--root <repo>] [--tag before|after] [--scale 2]
 *
 * Per language (en, es): Now Playing's expanded page and full screen (the
 * bulb is gone after), Vibes' panel at Follow music with it off, on (Pi
 * music) with the wall choices inline, and on after a pick, Room mic with
 * its choices (the three-way switch only), full screen with the choices,
 * and the "Vibes test" layout as config.js has it. Then a tablet
 * (1280x800, ?as=tablet, touch) and a phone held sideways (932x430, touch)
 * with the choices. --root shoots another checkout (main, for the "before"
 * pictures; files are named <tag>-<name>.png). Runs the preview, the Pi's
 * real hub server, the Spotify stand-in (dev/mock-spotify.js), the made-up
 * Home Assistant (dev/mock-lights.js) and the pretend plant wall
 * (dev/mock-wall.js): never a real light. Port 8095 free.
 */
'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const vm = require('vm');
const path = require('path');
const childProcess = require('child_process');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const HERE = path.join(__dirname, '..');
const ROOT = path.resolve(arg('--root') || HERE);
const OUT = path.resolve(arg('--out') || path.join(os.tmpdir(), 'vibes-follow-shots'));
const TAG = arg('--tag') || 'after';
const SCALE = Number(arg('--scale')) || 2;
// The stand-ins and the Pi come from this checkout (no Pi change between the two).
const mockSpotify = require(path.join(HERE, 'dev', 'mock-spotify'));
const mockLights = require(path.join(HERE, 'dev', 'mock-lights'));
const mockWall = require(path.join(HERE, 'dev', 'mock-wall'));
const ambience = require(path.join(HERE, 'pi', 'ambience'));
const TOKEN = 'preview-token-not-a-secret-000000';
const BLOCKED = ['api.open-meteo.com', 'geocoding-api.open-meteo.com', 'ipwho.is', 'get.geojs.io', 'pub-1a6256c9f3df467ba787267fe45d9fee.r2.dev', require(path.join(HERE, 'dev', 'pi-host'))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The same tiles before and after, so only Follow music differs.
const PAIR = [{ widget: 'nowplaying', x: 0, y: 0, w: 4, h: 6 }, { widget: 'ambience', x: 4, y: 0, w: 8, h: 6 }];
const NP_LAYOUT = [{ widget: 'nowplaying', x: 9, y: 2, w: 3, h: 2 }, { widget: 'today', x: 0, y: 0, w: 3, h: 2 },
  { widget: 'weather', x: 9, y: 0, w: 3, h: 2 }, { widget: 'calendar', x: 3, y: 0, w: 3, h: 4 }];

function testLayout() {
  const box = { window: {} };
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'config.js'), 'utf8') + ';this.C = HUB_CONFIG;', box);
  return box.C.layouts.filter((l) => l.id === 'ambience-test')[0].layout;
}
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

let previewProc = null;   // killed on a failure too, so port 8095 is free again

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pagePort = await spare();
  const PAGE = 'http://127.0.0.1:' + pagePort;
  const mock = await mockSpotify.start({});
  const lights = await mockLights.start({});
  const wall = await mockWall.start();
  const preview = previewProc = childProcess.spawn(process.execPath, [path.join(ROOT, 'dev', 'preview.js')], {
    env: Object.assign({}, process.env, { HUB_PAGE_PORT: String(pagePort), HUB_SERVICE_PORT: '8095', HUB_LIVE_PORT: 'off', LIGHTS_MODE: 'off', HUB_SPOTIFY: 'off' }), stdio: 'ignore'
  });
  await until(() => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: pagePort, path: '/', timeout: 500 }, (r) => { r.resume(); resolve(true); }).on('error', () => resolve(false));
  }), 10000, 'the preview did not start');
  const piPort = await spare();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-vibes-shots-'));
  ambience.saveConfig(dir, ambience.validateConfig(JSON.parse(fs.readFileSync(path.join(HERE, 'pi', 'ambience.example.json'), 'utf8'))));
  const pi = require(path.join(HERE, 'pi', 'server.js')).start({
    token: TOKEN, port: piPort, host: '127.0.0.1', origins: [PAGE], dataDir: dir, log: false, timezone: 'America/Chicago', allowHttp: true,
    ambienceEnv: { HA_URL: lights.url, HA_TOKEN: lights.token, WLED_URL: lights.wledUrl }, ambience: { timeoutMs: 700 },
    moodsEnv: { WLED_URL: wall.url }, moods: { presetSettleMs: 0, presetPollMs: 5 },
    spotifyEnv: { SPOTIFY_CLIENT_ID: mock.clientId, SPOTIFY_CLIENT_SECRET: mock.clientSecret, SPOTIFY_REDIRECT_URI: 'http://127.0.0.1:' + piPort + '/spotify/callback' },
    spotify: { accounts: mock.url, api: mock.url, vibe: mock.url, allowHttp: true, playMs: 400, idleMs: 400, awayMs: 400 }
  });
  await pi.ready;
  const l = pi.spotify.loginUrl();
  await new Promise((resolve, reject) => http.get(l.url, (res) => { res.resume(); pi.spotify.finishLogin(res.headers.location).then(resolve, reject); }).on('error', reject));
  mock.play(1);
  mock.set('playing');
  await pi.spotify.poll();
  const browser = await chromium.launch();
  const saved = [];

  async function newPage(o) {
    await api(piPort, 'POST', '/api/lights', { follow: false, on: false });
    await api(piPort, 'POST', '/api/moods/off', {});
    await sleep(1700);   // the screens' rate limit
    const context = await browser.newContext(Object.assign({ viewport: o.vp || { width: 1920, height: 1080 }, deviceScaleFactor: SCALE },
      o.touch ? { hasTouch: true, isMobile: true } : {}));
    await context.route('**/*', (route) => (BLOCKED.indexOf(new URL(route.request().url()).hostname) >= 0 ? route.abort() : route.continue()));
    await context.addInitScript((lay) => {
      try {
        localStorage.setItem('homeHub.layout', JSON.stringify(lay));
        localStorage.setItem('homeHub.layoutChoice', JSON.stringify({ id: 'shots', piSig: '' }));
        localStorage.removeItem('homeHub.nowplaying.wallfx.v1');
      } catch (e) { /* */ }
    }, o.layout);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('page error: ' + e.message));
    await page.goto(PAGE + '/hub.html?live=' + encodeURIComponent('http://127.0.0.1:' + piPort) + '&motion=fade&clay=off&viz=wash&lang=' + o.lang + (o.touch ? '&as=tablet' : ''));
    await page.waitForSelector('.tile', { state: 'attached' });
    await until(() => page.evaluate(() => window.HUB_LIVE && window.HUB_LIVE.status().state === 'live' && !window.HUB_TEST.busy()), 10000, 'not live');
    await sleep(800);
    return page;
  }
  async function save(page, name) {
    await sleep(700);
    const file = path.join(OUT, TAG + '-' + name + '.png');
    await page.screenshot({ path: file });
    saved.push(file);
    console.log(file);
  }
  async function openVibes(page) {
    await page.evaluate(() => window.HUB_TEST.openPanel('ambience'));
    await until(() => page.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy()), 6000, 'no Vibes panel');
    await sleep(500);
  }
  // Scrolls the panel so Follow music (or, before, the end of the panel) shows.
  async function toFollow(page) {
    await page.evaluate(() => {
      const b = document.querySelector('#panel .panel-body');
      const s = document.querySelector('#panel .am-sec-follow');
      if (!b) return;
      if (s) b.scrollTop += s.getBoundingClientRect().top - b.getBoundingClientRect().top - 24;
      else b.scrollTop = b.scrollHeight;
    });
    await sleep(200);
  }
  // Follow music on: Pi music on the three-way switch (after), else the old switch (before).
  async function tapFollow(page, touch, mode) {
    const sel = await page.evaluate((m) => (document.querySelector('#panel .am-fseg') ? '#panel .am-fseg[data-follow="' + m + '"]' : document.querySelector('#panel .am-fsw') ? '#panel .am-fsw' : ''), mode || 'pi');
    if (!sel || (mode === 'room' && sel.indexOf('room') < 0)) return false;
    if (touch) await page.tap(sel); else await page.evaluate((s) => document.querySelector(s).click(), sel);
    await until(() => page.evaluate(() => document.querySelectorAll('#panel .am-fx').length > 0), 6000, 'no choices');
    await sleep(300);
    return true;
  }

  for (const lang of ['en', 'es']) {
    // Now Playing: the page and full screen (visualizer hidden).
    for (const mode of ['page', 'full']) {
      const page = await newPage({ lang: lang, layout: NP_LAYOUT });
      await until(() => page.evaluate(() => { const e = document.querySelector('.np-tile .np-title'); return e && e.textContent.length > 0; }), 8000, 'no song');
      await page.evaluate(() => window.HUB_TEST.openPanel('nowplaying'));
      await until(() => page.evaluate(() => window.HUB_TEST.open() === 'nowplaying' && !window.HUB_TEST.busy() && !!document.querySelector('.np-page .np-title')), 5000, 'no page');
      if (mode === 'full') {
        await page.keyboard.press('Enter');
        await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full' && !window.HUB_TEST.busy()), 5000, 'no full screen');
        await page.keyboard.press('Enter');   // hide the visualizer
      }
      await sleep(1500);
      await save(page, 'nowplaying-' + mode + '-' + lang);
      await page.context().close();
    }
    // Vibes: Follow music off, on with the choices, on after a pick.
    {
      const page = await newPage({ lang: lang, layout: PAIR });
      await openVibes(page);
      await toFollow(page);
      await save(page, 'vibes-off-' + lang);
      if (await tapFollow(page)) {
        await toFollow(page);
        await save(page, 'vibes-choices-' + lang);
        await sleep(1700);
        await page.keyboard.press('Enter');   // Crescendo has the focus
        await until(() => page.evaluate(() => !document.querySelector('#panel .am-pick')), 6000, 'the choices stayed');
        await toFollow(page);
        await save(page, 'vibes-on-' + lang);
      }
      await page.context().close();
    }
    // Vibes: Room mic (after only): the choices without Crescendo.
    {
      const page = await newPage({ lang: lang, layout: PAIR });
      await openVibes(page);
      if (await tapFollow(page, false, 'room')) {
        await toFollow(page);
        await save(page, 'vibes-room-' + lang);
      }
      await page.context().close();
    }
    // Vibes full screen with the choices.
    {
      const page = await newPage({ lang: lang, layout: PAIR });
      await openVibes(page);
      await page.evaluate(() => window.HUB_TEST.setMode ? window.HUB_TEST.setMode('full') : null);
      if ((await page.evaluate(() => window.HUB_TEST.mode())) !== 'full') {
        // Up to the Full screen button, then OK.
        for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
        await page.keyboard.press('Enter');
      }
      await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full' && !window.HUB_TEST.busy()), 6000, 'no full screen');
      await sleep(500);
      await tapFollow(page);
      await toFollow(page);
      await save(page, 'vibes-full-choices-' + lang);
      await page.context().close();
    }
    // The test layout, as config.js has it.
    {
      const page = await newPage({ lang: lang, layout: testLayout() });
      await sleep(1500);
      if (await page.evaluate(() => !!window.HUB_TEST.open())) await sleep(800);   // a one-tile layout opens by itself
      await save(page, 'layout-' + lang);
      await page.context().close();
    }
  }
  // A tablet and a phone held sideways, with the choices (touch).
  for (const [name, vp] of [['tablet', { width: 1280, height: 800 }], ['phone', { width: 932, height: 430 }]]) {
    for (const lang of ['en', 'es']) {
      const page = await newPage({ lang: lang, layout: PAIR, vp: vp, touch: true });
      await openVibes(page);
      await tapFollow(page, true);
      await toFollow(page);
      await save(page, name + '-' + lang);
      await page.context().close();
    }
  }
  await api(piPort, 'POST', '/api/lights', { follow: false, on: false });
  await browser.close();
  pi.close && pi.close();
  mock.close && mock.close();
  lights.close && lights.close();
  wall.close && wall.close();
  preview.kill();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* */ }
  console.log(saved.length + ' pictures in ' + OUT);
  process.exit(0);
}
main().catch((e) => { console.error(e); if (previewProc) previewProc.kill(); process.exit(1); });
