/*
 * Pictures of the Now Playing page's Lights follow switch, next to the
 * Visualizer button: node dev/lights-follow-shots.js --out <folder> [--root <repo>]
 *
 * The expanded page, full screen, and the small card over the visualizer,
 * in English and Spanish, with the switch off and on. --root shoots another
 * checkout (main, for the "before" pictures). Runs the preview, the Pi's real
 * hub server and the Spotify stand-in (dev/mock-spotify.js). Port 8095 free.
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
const ROOT = path.resolve(arg('--root') || path.join(__dirname, '..'));
const mockSpotify = require(path.join(ROOT, 'dev', 'mock-spotify'));
const OUT = path.resolve(arg('--out') || path.join(os.tmpdir(), 'lights-follow-shots'));
const TOKEN = 'preview-token-not-a-secret-000000';
const BLOCKED = ['api.open-meteo.com', 'geocoding-api.open-meteo.com', 'ipwho.is', 'get.geojs.io', 'pub-1a6256c9f3df467ba787267fe45d9fee.r2.dev', require(path.join(ROOT, 'dev', 'pi-host'))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LAYOUT = [{ widget: 'nowplaying', x: 9, y: 2, w: 3, h: 2 }, { widget: 'today', x: 0, y: 0, w: 3, h: 2 },
  { widget: 'weather', x: 9, y: 0, w: 3, h: 2 }, { widget: 'calendar', x: 3, y: 0, w: 3, h: 4 }];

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

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pagePort = await spare();
  const PAGE = 'http://127.0.0.1:' + pagePort;
  const mock = await mockSpotify.start({});
  const preview = childProcess.spawn(process.execPath, [path.join(ROOT, 'dev', 'preview.js')], {
    env: Object.assign({}, process.env, { HUB_PAGE_PORT: String(pagePort), HUB_SERVICE_PORT: '8095', HUB_LIVE_PORT: 'off' }), stdio: 'ignore'
  });
  await until(() => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: pagePort, path: '/', timeout: 500 }, (r) => { r.resume(); resolve(true); }).on('error', () => resolve(false));
  }), 10000, 'the preview did not start');
  const piPort = await spare();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lf-shots-'));
  const server = require(path.join(ROOT, 'pi', 'server.js'));
  const pi = server.start({
    token: TOKEN, port: piPort, host: '127.0.0.1', origins: [PAGE], dataDir: dir, log: false, timezone: 'America/Chicago',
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
  const lightsApi = (body) => new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: piPort, path: '/api/lights', method: 'POST', headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end(text);
  });

  async function shot(name, lang, mode, follow) {
    await lightsApi({ follow: follow, on: false });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    await context.route('**/*', (route) => (BLOCKED.indexOf(new URL(route.request().url()).hostname) >= 0 ? route.abort() : route.continue()));
    await context.addInitScript((lay) => { try { localStorage.setItem('homeHub.layout', JSON.stringify(lay)); } catch (e) { /* */ } }, LAYOUT);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('page error: ' + e.message));
    await page.goto(PAGE + '/hub.html?live=' + encodeURIComponent('http://127.0.0.1:' + piPort) + '&motion=push&clay=off&viz=' + (mode === 'card' ? 'radiant' : 'wash') + '&lang=' + lang);
    await page.waitForSelector('.tile');
    await until(() => page.evaluate(() => { const e = document.querySelector('.np-tile .np-title'); return e && e.textContent.length > 0; }), 8000, 'no song');
    await page.evaluate(() => window.HUB_TEST.openPanel('nowplaying'));
    await until(() => page.evaluate(() => window.HUB_TEST.open() === 'nowplaying' && !window.HUB_TEST.busy() && !!document.querySelector('.np-page .np-title')), 5000, 'no page');
    if (mode !== 'page') {
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full' && !window.HUB_TEST.busy()), 5000, 'no full screen');
      if (mode === 'full') { await page.keyboard.press('Enter'); await sleep(600); }   // hide the visualizer
    }
    await sleep(1800);
    const file = path.join(OUT, name + '.png');
    await page.screenshot({ path: file });
    console.log(file);
    await context.close();
  }

  for (const lang of ['en', 'es']) {
    await shot(lang + '-page-off', lang, 'page', false);
    await shot(lang + '-full-off', lang, 'full', false);
    await shot(lang + '-card-off', lang, 'card', false);
    await shot(lang + '-card-on', lang, 'card', true);
    await shot(lang + '-page-on', lang, 'page', true);
  }
  await browser.close();
  pi.close && pi.close();
  mock.close && mock.close();
  preview.kill();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
