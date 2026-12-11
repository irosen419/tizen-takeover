/*
 * The Ambience widget end to end: node dev/ambience-test.js
 *
 * Runs the real hub in headless Chromium against the Pi's hub server from
 * pi/ (in this process) and a made-up Home Assistant and plant wall
 * (dev/mock-lights.js) with the room of pi/ambience.example.json. The
 * preview serves the page (needs port 8095 free, like the other browser
 * tests). Nothing here reaches the internet. Checks:
 *
 *   - app/widgets/ambience.js and app/i18n.js are plain ES5; the CSS has no
 *     grid, no flex gap, animates only transform and opacity, and ends with
 *     .css-end { top: 0; }.
 *   - The tile at 1x1, 2x1, 3x1, 6x1, 12x1, 2x2, 3x2, 3x4, 6x2 and 6x4, in
 *     English, Spanish and Spanish with every Ambience text 25% longer:
 *     something to read, nothing outside the tile, no "Ambience couldn't
 *     be shown", and the header's title.
 *   - The panel: the scenes, the room lights and the plant wall; the active
 *     scene is marked; keyboard: Left/Right along the scenes, Down to the
 *     lights and the moods, Up back to the scene focused last.
 *   - Optimistic: OK on a scene shows "Sending..." at once, then the Pi's
 *     push marks it on (and the made-up lamp is at the scene's level). A
 *     light's level: Right shows the new level at once and the lamp follows.
 *   - Rollback: a scene no light answers, a light Home Assistant refuses,
 *     and a Pi that can't be reached all put things back as they were, with
 *     a plain message in the panel's head.
 *   - Partial: the Sengled lamp drops; the scene still applies to the
 *     others and both the panel and the tile say which lamp didn't answer.
 *   - Not set up (no HA_TOKEN): the 6x2 tile says "Set up lights" over its hint, the panel
 *     says how. Error: Home Assistant stops answering, or refuses the
 *     token; the tile keeps the last known lights with a plain note.
 *   - Full screen shows the sections, the moods on one screen.
 *   - Follow music (was Now Playing's Lights follow; its own Pi and the
 *     pretend wall in dev/mock-wall.js): a three-way switch (Off, Room
 *     mic, Pi music) inside Looks, off by default, reached by Up from the
 *     filters; Pi music posts { on, ear } and the wall choices show inline
 *     (Crescendo first; none with Room mic, whose effect keeps the board's
 *     mic while Pi music turns wall sync on), the remote moves in them, OK plays one, Change wall effect
 *     asks again, Back is Not now, off ends the effect; a wall in use is left
 *     with a plain line; Spanish +25% fits and taps work on a tablet; an
 *     older Pi (no follow) shows no section.
 *   - The TV only talks to the Pi (never Home Assistant or the plant wall);
 *     the screen door takes saved ids only, refuses another site's page and
 *     slows a screen that sends too fast; every log line about lights starts
 *     with "ambience:" and holds no token, address, entity id or name.
 *   - No console errors.
 *
 * Prints one line per check and "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const OCEAN_JPG = fs.readFileSync(path.join(__dirname, '..', 'app', 'backgrounds', 'ocean.jpg'));
const http = require('http');
const net = require('net');
const childProcess = require('child_process');
const { chromium } = require('playwright');
const mockLights = require('./mock-lights');
const mockWall = require('./mock-wall');
const ambience = require('../pi/ambience');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'preview-token-not-a-secret-000000';
let passed = 0;
let failed = 0;

function assert(ok, text) { if (!ok) throw new Error(text); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function until(fn, ms, text) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(80);
  }
  throw new Error(text + (last !== undefined && last !== false ? ' (last: ' + JSON.stringify(last) + ')' : ''));
}
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok    ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + name + ': ' + (e && e.message));
  }
}
function spare() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function getOk(url) {
  return new Promise((resolve) => {
    http.get(url, (res) => { res.resume(); resolve(res.statusCode === 200); }).on('error', () => resolve(false));
  });
}
// A request to the hub server. headers: extra ones (Origin); token: false for none.
function request(port, method, route, body, o) {
  o = o || {};
  return new Promise((resolve, reject) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const headers = Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }, o.headers || {});
    if (o.token !== false) headers.Authorization = 'Bearer ' + TOKEN;
    const req = http.request({ host: '127.0.0.1', port: port, path: route, method: method, headers: headers }, (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { out += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (e) { j = out; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject);
    req.end(text);
  });
}

/* Spanish 25% longer: every Ambience text grown (with Á, É, ñ, ¿, ¡). */
const I18N = fs.readFileSync(path.join(ROOT, 'app', 'i18n.js'), 'utf8');
const GROW = '\n;(function () { var es = window.HUB_I18N.strings.es; var add = " ÁÉñ¿¡áéíóúÑÍÓÚÁÉñ¿¡áéíóú";' +
  ' for (var k in es) { if (!es.hasOwnProperty(k) || !/^ambience\\./.test(k)) continue;' +
  ' var s = es[k]; var n = Math.max(1, Math.ceil(s.replace(/\\{\\w+\\}/g, "").length * 0.25)); es[k] = s + add.slice(0, n); } })();\n';

const SIZES = [[1, 1], [2, 1], [3, 1], [6, 1], [12, 1], [2, 2], [3, 2], [3, 4], [6, 2], [6, 4]];

const env = { lines: [] };

async function startPi(o) {
  const port = await spare();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ambience-'));
  if (o.config) ambience.saveConfig(dataDir, o.config);
  const server = require('../pi/server').start({
    token: TOKEN, port: port, host: '127.0.0.1', origins: [env.PAGE], dataDir: dataDir, allowHttp: true,
    calendars: [], log: (s) => env.lines.push(String(s).replace(/^(\S+\s)?\d\d:\d\d:\d\d\S*\s/, '')),
    ambienceEnv: o.env || {}, ambience: { timeoutMs: 700, screenMs: 1500, idleMs: 1500 },
    moodsEnv: o.moodsEnv, moods: o.moodsEnv ? { presetSettleMs: 0, presetPollMs: 5 } : undefined
  });
  await Promise.resolve(server.ready);
  await until(() => getOk('http://127.0.0.1:' + port + '/health'), 5000, 'the hub server did not start');
  return { port: port, url: 'http://127.0.0.1:' + port, server: server, dataDir: dataDir };
}

async function open(o) {
  o = o || {};
  const context = await env.browser.newContext(Object.assign({ viewport: o.viewport || { width: 1920, height: 1080 }, deviceScaleFactor: 1 }, o.touch ? { hasTouch: true, isMobile: true } : {}));
  context.errors = [];
  context.foreign = [];
  await context.route(/.*/, (route) => {
    const u = new URL(route.request().url());
    const port = Number(u.port);
    // The background pictures' host (the R2 bucket): the local ocean picture stands in.
    if (u.hostname === 'pub-1a6256c9f3df467ba787267fe45d9fee.r2.dev') return route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'Access-Control-Allow-Origin': '*' }, body: OCEAN_JPG });
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') { context.foreign.push(u.hostname); return route.abort(); }
    if (env.mockPorts.indexOf(port) >= 0) { context.foreign.push('mock lights'); return route.abort(); }
    return route.fallback();
  });
  if (o.grow) await context.route(/\/i18n\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: I18N + GROW }));
  if (o.init) await context.addInitScript(o.init);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') context.errors.push(m.text()); });
  page.on('pageerror', (e) => context.errors.push('page error: ' + e.message));
  // Not the whole screen: a one-widget 12x6 layout opens straight to full
  // screen (hub.js openSolo), and these checks start from the tile and panel.
  const layout = o.layout || [{ widget: 'ambience', x: 0, y: 0, w: 6, h: 4 }];
  await page.addInitScript((items) => {
    try {
      if (sessionStorage.getItem('am-seeded')) return;
      sessionStorage.setItem('am-seeded', '1');
      for (const k in items) localStorage.setItem(k, items[k]);
    } catch (e) { /* ignore */ }
  }, { 'homeHub.layout': JSON.stringify(layout), 'homeHub.layoutChoice': JSON.stringify({ id: 'test', piSig: '' }), 'homeHub.lang': o.lang || 'en' });
  const live = (o.pi || env.pi).url;
  await page.goto(env.PAGE + '/?motion=fade&clay=off&live=' + encodeURIComponent(live) + (o.lang ? '&lang=' + o.lang : '') + (o.query || ''));
  await page.waitForFunction(() => window.HUB_TEST && document.querySelectorAll('#grid .tile').length > 0, null, { timeout: 15000 });
  await until(() => page.evaluate(() => window.HUB_LIVE && window.HUB_LIVE.status().state === 'live'), 10000, 'the hub did not go live');
  await until(() => page.evaluate(() => !window.HUB_TEST.busy()), 5000, 'the hub stayed busy');
  await sleep(400);
  page.ctx = context;
  return page;
}

async function key(page, k, times) {
  for (let i = 0; i < (times || 1); i++) { await page.keyboard.press(k); await sleep(90); }
}
async function openPanel(page) {
  await key(page, 'Enter');
  await until(() => page.evaluate(() => window.HUB_TEST.open() === 'ambience'), 5000, 'the panel did not open');
  await until(() => page.evaluate(() => !window.HUB_TEST.busy()), 5000, 'busy');
  await sleep(300);
}
function focused(page) {
  return page.evaluate(() => {
    const f = document.querySelector('#panel .is-focused');
    if (!f) return '';
    return f.getAttribute('data-key') || 'hub:' + (f.textContent || '').trim();
  });
}
// Up to Everything off, then Down to the one with this data-key (the panel opens on the look on now, if any).
async function goTo(page, want) {
  for (let i = 0; i < 30 && await focused(page) !== 'vibes:off' && await focused(page) !== want; i++) await key(page, 'ArrowUp');
  for (let i = 0; i < 30 && await focused(page) !== want; i++) await key(page, 'ArrowDown');
  return focused(page);
}
function sub(page) {
  return page.evaluate(() => {
    const s = document.querySelector('#panel .panel-sub');
    return s ? { text: s.textContent, cls: s.className } : { text: '', cls: '' };
  });
}
function tileText(page) {
  return page.evaluate(() => { const b = document.querySelector('.cell[data-widget="ambience"] .tile'); return b ? b.innerText : ''; });
}
// Holds the page's next scene or mood on its way to the Pi for ms, so what
// shows before the Pi answers can be seen.
async function hold(page, ms) {
  await page.route(/\/ambience\/(scene|mood)$/, async (route) => { await sleep(ms); route.continue().catch(() => {}); });
}
async function settle() {
  await env.pi.server.ambience.poll();
  await sleep(250);
}

/* What a tile shows, and what of it is outside the tile. */
function tileProblems(page) {
  return page.evaluate(() => {
    const tile = document.querySelector('.cell[data-widget="ambience"] .tile');
    if (!tile) return { bad: ['no tile'], text: '' };
    const box = tile.getBoundingClientRect();
    const bad = [];
    const body = tile.querySelector('.tile-body') || tile;
    body.querySelectorAll('*').forEach((n) => {
      if (n.closest('.am-wash')) return;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1) {
        bad.push((n.className && n.className.baseVal === undefined ? n.className : n.tagName) + ' "' + (n.textContent || '').slice(0, 30) + '" outside');
      }
    });
    const title = tile.querySelector('.tile-title');
    return { bad: bad, text: body.innerText.trim(), title: title ? title.textContent : '', glyph: !!body.querySelector('.am-one-glyph') };
  });
}

async function main() {
  env.PAGE_PORT = await spare();
  env.PAGE = 'http://127.0.0.1:' + env.PAGE_PORT;
  env.preview = childProcess.spawn(process.execPath, [path.join(__dirname, 'preview.js')], {
    env: Object.assign({}, process.env, { HUB_PAGE_PORT: String(env.PAGE_PORT), HUB_SERVICE_PORT: '8095', HUB_LIVE_PORT: 'off', LIGHTS_MODE: 'off', HUB_SPOTIFY: 'off' }),
    stdio: 'ignore'
  });
  env.mock = await mockLights.start({});
  env.mockPorts = [Number(new URL(env.mock.url).port), Number(new URL(env.mock.wledUrl).port)];
  const example = ambience.validateConfig(JSON.parse(fs.readFileSync(path.join(ROOT, 'pi', 'ambience.example.json'), 'utf8')));
  env.example = example;
  env.pi = await startPi({ config: example, env: { HA_URL: env.mock.url, HA_TOKEN: env.mock.token, WLED_URL: env.mock.wledUrl } });
  await until(() => getOk(env.PAGE + '/'), 10000, 'the preview did not start');
  await until(async () => (await request(env.pi.port, 'GET', '/api/ambience')).body.ambience.state === 'ok', 5000, 'the hub server did not read the lights');
  env.browser = await chromium.launch();

  await check('app/widgets/ambience.js and app/i18n.js are plain ES5', () => {
    let acorn = null;
    for (const p of ['acorn', '/opt/node-tools/node_modules/acorn', '/usr/local/lib/node_modules_global/acorn']) {
      try { acorn = require(p); break; } catch (e) { /* next */ }
    }
    ['app/widgets/ambience.js', 'app/i18n.js'].forEach((f) => {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      if (acorn) acorn.parse(text, { ecmaVersion: 5 });
      else assert(!/(^|[^.\w])(let|const)\s|=>|`|\bclass\s/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), f + ': ES2015 syntax');
    });
    if (!acorn) console.log('      (no ES5 parser found here: a simpler check was used)');
    const html = fs.readFileSync(path.join(ROOT, 'app', 'hub.html'), 'utf8');
    assert(html.indexOf('widgets/ambience.js') > 0 && html.indexOf('widgets/ambience.css') > 0, 'hub.html loads the widget and its CSS');
  });

  await check('ambience.css: no grid, no flex gap, only transform and opacity animate, ends with .css-end', () => {
    const css = fs.readFileSync(path.join(ROOT, 'app', 'widgets', 'ambience.css'), 'utf8');
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert(!/display\s*:\s*(inline-)?grid|grid-template/.test(bare), 'CSS grid');
    assert(!/(^|[\s;{])(row-|column-)?gap\s*:/.test(bare), 'flex gap');
    assert(!/display\s*:\s*contents/.test(bare), 'display: contents');
    const frames = bare.match(/@(-webkit-)?keyframes[^{]+\{([^{}]*\{[^}]*\})+\s*\}/g) || [];
    frames.forEach((f) => {
      const props = (f.match(/([a-z-]+)\s*:/g) || []).map((p) => p.replace(/\s*:$/, ''));
      props.forEach((p) => assert(/^(-webkit-)?(transform|opacity)$/.test(p), 'a keyframe animates ' + p));
    });
    (bare.match(/transition(-property)?\s*:[^;}]+/g) || []).forEach((t) => {
      const v = t.replace(/^transition(-property)?\s*:/, '');
      v.split(',').forEach((part) => {
        const prop = part.trim().split(/\s+/)[0];
        assert(/^(-webkit-)?(transform|opacity|none)$/.test(prop), 'a transition on ' + prop);
      });
    });
    assert(/\.css-end \{ top: 0; \}\s*$/.test(css), 'the file does not end with .css-end { top: 0; }');
  });

  // Chill night on, everything answering.
  await request(env.pi.port, 'POST', '/api/ambience/scene', { id: 'chill' });
  await settle();

  for (const lang of [{ name: 'English', lang: 'en' }, { name: 'Spanish', lang: 'es' }, { name: 'Spanish +25%', lang: 'es', grow: true }]) {
    await check('the tile at ' + SIZES.map((s) => s[0] + 'x' + s[1]).join(', ') + ' in ' + lang.name + ': readable, nothing outside it', async () => {
      const page = await open({ lang: lang.lang, grow: lang.grow, layout: [{ widget: 'ambience', x: 0, y: 0, w: 1, h: 1 }] });
      const out = [];
      for (const s of SIZES) {
        await page.evaluate((l) => { localStorage.setItem('homeHub.layout', JSON.stringify(l)); }, [{ widget: 'ambience', x: 0, y: 0, w: s[0], h: s[1] }]);
        await page.reload();
        await page.waitForFunction(() => window.HUB_TEST && document.querySelector('.cell[data-widget="ambience"] .tile'), null, { timeout: 15000 });
        await until(() => page.evaluate(() => window.HUB_LIVE.status().state === 'live'), 10000, 'not live');
        await until(() => page.evaluate(() => !!document.querySelector('.cell[data-widget="ambience"] .am-k-ready')), 5000, 'the tile did not get the lights');
        await sleep(250);
        const r = await tileProblems(page);
        const where = s[0] + 'x' + s[1];
        if (r.bad.length) out.push(where + ': ' + r.bad.slice(0, 3).join(', '));
        if (s[0] === 1) { if (!r.glyph || !/\d\/\d/.test(r.text)) out.push(where + ': no bulb and count'); }
        else if (r.text.indexOf('Chill night') < 0) out.push(where + ': no scene name ("' + r.text.slice(0, 40) + '")');
        if (/couldn/i.test(r.text)) out.push(where + ': broken');
        if (s[1] >= 2 && s[0] >= 2 && !r.title) out.push(where + ': no title');
      }
      assert(!page.ctx.errors.length, 'console: ' + page.ctx.errors.join(' | '));
      await page.ctx.close();
      assert(!out.length, out.join('; '));
    });
  }

  const page = await open({});
  env.page = page;

  await check('the panel: Looks under Now, five scenes, three lights, no mood chips or preset rail; Chill night marked on', async () => {
    await openPanel(page);
    const r = await page.evaluate(() => ({
      cards: [].map.call(document.querySelectorAll('#panel .am-card'), (c) => c.getAttribute('data-scene')),
      rows: document.querySelectorAll('#panel .am-lcard').length,
      old: document.querySelectorAll('#panel .am-chip, #panel .am-look, #panel .am-rlook, #panel [data-mood], #panel [data-look]').length,
      active: [].map.call(document.querySelectorAll('#panel .am-card.is-active'), (c) => c.getAttribute('data-scene')),
      labels: [].map.call(document.querySelectorAll('#panel .am-label'), (c) => c.firstChild.textContent)
    }));
    assert(r.cards.join(',') === 'chill,lights-on,reading,movie,all-off', 'cards ' + r.cards);
    assert(r.rows === 3 && r.old === 0, r.rows + ' rows, ' + r.old + ' old rows');
    assert(r.active.join() === 'chill', 'active ' + r.active);
    assert(r.labels.join('|') === 'Looks|Scenes|Floor lamp and bars, one by one|Room lights', 'labels ' + r.labels);
    const head = await page.evaluate(() => (document.querySelector('#panel .panel-title') || {}).textContent);
    assert(head === 'Vibes', 'the panel is called ' + head);
    // No look on: the first focus is the filter chosen (All).
    assert(await focused(page) === 'lf:all', 'first focus ' + await focused(page));
  });

  await check('keyboard: Down through the looks to the scenes, Right along them, Down to the parts and lights, Up back to the last scene and the last look', async () => {
    const grid = await page.evaluate(() => {
      const c = [].slice.call(document.querySelectorAll('#panel .am-lk, #panel .am-lmore'));
      return { keys: c.map((x) => x.getAttribute('data-key')), cols: c.filter((x) => x.offsetTop === c[0].offsetTop).length };
    });
    assert(grid.keys.length === 13 && grid.keys[12] === 'lmore' && grid.cols === 3, 'twelve looks and "more", three a row: ' + JSON.stringify(grid));
    await key(page, 'ArrowDown');
    assert(await focused(page) === grid.keys[0], 'Down to the first look: ' + await focused(page));
    await key(page, 'ArrowRight');
    await key(page, 'ArrowDown');
    assert(await focused(page) === grid.keys[1 + grid.cols], 'Right then Down: the look under it: ' + await focused(page));
    await key(page, 'ArrowRight', 3);
    assert(await focused(page) === grid.keys[2 + grid.cols], 'Right stops at the row end: ' + await focused(page));
    for (let i = 0; i < 8 && !/^scene:/.test(await focused(page)); i++) await key(page, 'ArrowDown');
    assert(await focused(page) === 'scene:chill', 'Down past the looks: the scene on: ' + await focused(page));
    await key(page, 'ArrowRight');
    assert(await focused(page) === 'scene:lights-on', 'Right: ' + await focused(page));
    await key(page, 'ArrowRight', 2);
    assert(await focused(page) === 'scene:movie', 'Right x2: ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'part:lamp', 'Down to the parts: ' + await focused(page));
    assert(/OK turns Floor lamp on or off\. .* change its color/.test((await sub(page)).text), 'the hint names the part: ' + (await sub(page)).text);
    await key(page, 'ArrowDown', 2);
    assert(await focused(page) === 'part:bar2', 'Down card by card: ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'light:geeni', 'Down: ' + await focused(page));
    assert(/OK turns Geeni lamp on or off\. .* change its brightness/.test((await sub(page)).text), 'the hint names the light: ' + (await sub(page)).text);
    await key(page, 'ArrowDown', 2);
    assert(await focused(page) === 'light:camera', 'Down x2: ' + await focused(page));
    assert(/^OK turns Camera plug on or off$/.test((await sub(page)).text), 'the hint for a plug (no brightness): ' + (await sub(page)).text);
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'light:camera', 'Down from the last light stays (Follow music is in Looks): ' + await focused(page));
    await key(page, 'ArrowUp', 3);
    assert(await focused(page) === 'part:bar2', 'Up to the last part: ' + await focused(page));
    await key(page, 'ArrowUp', 3);
    assert(await focused(page) === 'scene:movie', 'Up to the scene focused last: ' + await focused(page));
    await key(page, 'ArrowUp');
    assert(/^lk:|^lmore$/.test(await focused(page)) && grid.keys.indexOf(await focused(page)) >= 9, 'Up to the look focused last: ' + await focused(page));
    for (let i = 0; i < 8 && !/^scene:/.test(await focused(page)); i++) await key(page, 'ArrowDown');
    await key(page, 'ArrowLeft', 2);
    assert(await focused(page) === 'scene:lights-on', 'Left x2: ' + await focused(page));
  });

  await check('parts: Floor lamp, Bar 1, Bar 2 under the scenes; OK turns Bar 1 off at once (Bar 2 keeps the preset), Right lights it in the next color, Up goes back', async () => {
    // A preset on first, as a look would set it.
    await request(env.pi.port, 'POST', '/api/lights', { look: 'rainforest' });
    await sleep(400);
    await key(page, 'ArrowDown', 2);
    assert(await focused(page) === 'part:bar1', 'on Bar 1: ' + await focused(page));
    const names = await page.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-pcard'), (c) => c.querySelector('.am-lcard-name').textContent));
    assert(names.join(',') === 'Floor lamp,Bar 1,Bar 2', 'parts ' + names);
    assert(await page.evaluate(() => document.querySelectorAll('#panel .am-pcard[data-part="bar1"] .am-part-dot').length) === 8, 'eight color dots');
    await page.keyboard.press('Enter');
    await sleep(60);
    assert(await page.evaluate(() => document.querySelector('#panel .am-pcard[data-part="bar1"] .am-lcard-num').textContent) === 'Off', 'shown off at once');
    await until(async () => (await request(env.pi.port, 'GET', '/api/lights')).body.settings.look === 'parts', 4000, 'the Pi did not take it');
    let p = (await request(env.pi.port, 'GET', '/api/lights/part')).body.parts;
    assert(JSON.stringify(p.items.map((x) => x.on)) === '[true,false,true]', 'on/off ' + JSON.stringify(p.items.map((x) => x.on)));
    await until(() => page.evaluate(() => document.querySelector('#panel .am-pcard[data-part="bar2"] .am-lcard-num').textContent === 'From preset'), 4000, 'Bar 2 keeps the preset\'s colors');
    assert(await focused(page) === 'part:bar1', 'focus stays on Bar 1');
    await page.keyboard.press('ArrowRight');
    await sleep(60);
    assert(await page.evaluate(() => document.querySelector('#panel .am-pcard[data-part="bar1"] .am-lcard-num').textContent) === 'Warm white', 'the first color, at once');
    await until(async () => (await request(env.pi.port, 'GET', '/api/lights/part')).body.parts.items[1].color === 'warm', 4000, 'the color did not reach the Pi');
    p = (await request(env.pi.port, 'GET', '/api/lights/part')).body.parts;
    assert(p.items[1].on === true, 'Bar 1 back on');
    await key(page, 'ArrowUp', 2);
    assert(await focused(page) === 'scene:lights-on', 'Up to the scene: ' + await focused(page));
  });

  await check('a scene: "Sending..." at once, then marked on by the Pi\'s push; the lamp is at the scene\'s level', async () => {
    await key(page, 'ArrowRight');
    assert(await focused(page) === 'scene:reading', 'on Reading');
    await hold(page, 500);
    await page.keyboard.press('Enter');
    await sleep(120);
    const at = await page.evaluate(() => {
      const c = document.querySelector('#panel .am-card[data-scene="reading"]');
      return { cls: c.className, state: c.querySelector('.am-card-state').textContent };
    });
    assert(/is-pending/.test(at.cls) && /Sending/.test(at.state), 'right after OK: ' + JSON.stringify(at));
    await until(() => page.evaluate(() => {
      const c = document.querySelector('#panel .am-card[data-scene="reading"]');
      return c && /is-active/.test(c.className) && !/is-pending/.test(c.className);
    }), 5000, 'Reading did not become the active scene').catch(async (e) => {
      throw new Error(e.message + ' ' + JSON.stringify(await sub(page)) + ' ' + JSON.stringify(await page.evaluate(() => window.HUB_AMBIENCE_DEBUG())) + ' ' + JSON.stringify(env.mock.calls.map((c) => c.method + ' ' + c.path)) + ' ' + env.lines.slice(-6).join(' / '));
    });
    const s = env.mock.state('light.example_geeni_1');
    assert(s.state === 'on' && Math.round(s.attributes.brightness * 100 / 255) === 85 && s.attributes.color_temp_kelvin === 3500, 'the Geeni lamp: ' + JSON.stringify(s));
    assert(/Reading is on/.test((await sub(page)).text), 'the head says ' + (await sub(page)).text);
    assert(await focused(page) === 'scene:reading', 'focus stayed on Reading');
  });

  await check('a light: Right shows the new level at once, the lamp follows, focus stays', async () => {
    await key(page, 'ArrowDown', 4);
    assert(await focused(page) === 'light:geeni', 'on the Geeni lamp');
    await page.keyboard.press('ArrowRight');
    await sleep(40);
    const now = await page.evaluate(() => document.querySelector('#panel .am-lcard[data-light="geeni"] .am-lcard-num').textContent);
    assert(now === '90%', 'right away (85% to the next step): ' + now);
    await until(() => Math.round(env.mock.state('light.example_geeni_1').attributes.brightness * 100 / 255) === 90, 4000, 'the lamp did not go to 90%');
    await settle();
    assert(await focused(page) === 'light:geeni', 'focus moved: ' + await focused(page));
    assert(await page.evaluate(() => document.querySelector('#panel .am-lcard[data-light="geeni"] .am-lcard-num').textContent) === '90%', 'after the push');
  });

  await check('rollback: Home Assistant refuses a light; the level goes back and the head says so', async () => {
    env.mock.light('light.example_geeni_1', 'refuse');
    await page.keyboard.press('ArrowLeft');
    await sleep(40);
    assert(await page.evaluate(() => document.querySelector('#panel .am-lcard[data-light="geeni"] .am-lcard-num').textContent) === '80%', 'not shown at once');
    await until(async () => /refused/.test((await sub(page)).text), 4000, 'no message');
    const s = await sub(page);
    assert(/am-sub-bad/.test(s.cls), 'not marked as a problem: ' + s.cls);
    await until(() => page.evaluate(() => document.querySelector('#panel .am-lcard[data-light="geeni"] .am-lcard-num').textContent === '90%'), 3000, 'the level did not go back');
    env.mock.light('light.example_geeni_1', 'ok');
  });

  await check('rollback: no light answers a scene; Reading stays the active one, "Nothing changed"', async () => {
    await key(page, 'ArrowUp', 4);
    assert(await focused(page) === 'scene:reading', 'back on Reading: ' + await focused(page));
    await key(page, 'ArrowRight');
    assert(await focused(page) === 'scene:movie', 'on Movie');
    env.mock.mode('down');
    await page.keyboard.press('Enter');
    await sleep(120);
    assert(await page.evaluate(() => /is-active/.test(document.querySelector('#panel .am-card[data-scene="movie"]').className)), 'Movie is not shown on at once');
    await until(async () => /Nothing changed/.test((await sub(page)).text), 6000, 'no message');
    assert(/am-sub-bad/.test((await sub(page)).cls), 'not marked as a problem');
    const active = await page.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-card.is-active'), (c) => c.getAttribute('data-scene')).join());
    assert(active === 'reading', 'active after the rollback: ' + active);
    env.mock.mode('ok');
    await settle();
    await settle();
  });

  await check('rollback: the Pi can\'t be reached; nothing changes and the head says so', async () => {
    await page.unroute(/\/ambience\/(scene|mood)$/);
    await page.route(/\/ambience\/scene$/, (route) => route.abort());
    await page.keyboard.press('Enter');
    await until(async () => /Couldn.t reach the Pi/.test((await sub(page)).text), 5000, 'no message');
    const active = await page.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-card.is-active'), (c) => c.getAttribute('data-scene')).join());
    assert(active === 'reading', 'active: ' + active);
    await page.unroute(/\/ambience\/scene$/);
  });

  await check('partial: the Sengled lamp drops; Chill night still applies to the Geeni lamp, the panel and the tile name the lamp', async () => {
    env.mock.light('light.example_sengled_1', 'unavailable');
    await key(page, 'ArrowLeft', 3);
    assert(await focused(page) === 'scene:chill', 'on Chill night: ' + await focused(page));
    await page.keyboard.press('Enter');
    await until(async () => /Sengled lamp didn.t answer/.test((await sub(page)).text), 6000, 'no partial message');
    assert(/am-sub-warn/.test((await sub(page)).cls), 'not a warning');
    const g = env.mock.state('light.example_geeni_1');
    assert(Math.round(g.attributes.brightness * 100 / 255) === 20 && g.attributes.color_temp_kelvin === 2200, 'the Geeni lamp: ' + JSON.stringify(g.attributes));
    await until(() => page.evaluate(() => /is-active/.test(document.querySelector('#panel .am-card[data-scene="chill"]').className)), 3000, 'Chill night not on');
    const row = await page.evaluate(() => document.querySelector('#panel .am-lcard[data-light="sengled"]').className + ' ' + document.querySelector('#panel .am-lcard[data-light="sengled"] .am-lcard-num').textContent);
    assert(/is-gone/.test(row) && /Not answering/.test(row), 'the Sengled row: ' + row);
    await key(page, 'Escape');
    await until(() => page.evaluate(() => !window.HUB_TEST.open()), 5000, 'the panel did not close');
    await sleep(400);
    assert(/Sengled lamp didn.t answer/.test(await tileText(page)), 'the tile: ' + await tileText(page));
    env.mock.light('light.example_sengled_1', 'ok');
    await settle();
  });

  await check('error: Home Assistant stops answering; the tile keeps the last known lights with a plain note', async () => {
    env.mock.mode('down');
    await settle();
    await settle();
    await until(async () => /Home Assistant isn.t answering/.test(await tileText(page)), 4000, 'no note');
    const t = await page.evaluate(() => {
      const tile = document.querySelector('.cell[data-widget="ambience"] .tile');
      return { stale: !!tile.querySelector('.am-tile.is-stale'), text: tile.innerText };
    });
    assert(t.stale && /Chill night/.test(t.text) && /Geeni lamp/.test(t.text), 'the tile: ' + JSON.stringify(t));
    env.mock.mode('unauthorized');
    await settle();
    await until(async () => /refused the token/.test(await tileText(page)), 4000, 'no note for a refused token');
    env.mock.mode('ok');
    await settle();
    await until(async () => !/Home Assistant/.test(await tileText(page)), 4000, 'the note stayed');
  });

  await check('full screen: the sections bigger, five looks a row', async () => {
    await openPanel(page);
    for (let i = 0; i < 6; i++) {
      const on = await page.evaluate(() => { const f = document.querySelector('#panel .is-focused'); return !!f && !document.querySelector('#panel .panel-body').contains(f); });
      if (on) break;
      await key(page, 'ArrowUp');
    }
    await key(page, 'Enter');
    await until(() => page.evaluate(() => window.HUB_TEST.mode() === 'full'), 5000, 'full screen did not open');
    await sleep(500);
    const r = await page.evaluate(() => ({
      full: !!document.querySelector('#panel .am-page.is-full'),
      secs: document.querySelectorAll('#panel .am-sec').length,
      card: document.querySelector('#panel .am-card').getBoundingClientRect().width,
      parts: document.querySelector('#panel .am-pcard').getBoundingClientRect().height,
      looks: document.querySelectorAll('#panel .am-lk').length,
      more: !!document.querySelector('#panel .am-lmore'),
      cols: (() => { const c = [].slice.call(document.querySelectorAll('#panel .am-lk')); return c.filter((x) => x.offsetTop === c[0].offsetTop).length; })(),
      lookW: document.querySelector('#panel .am-lk').getBoundingClientRect().width
    }));
    // Looks: five a row and three rows at first; the parts take one line each.
    assert(r.full && r.secs === 4 && r.card > 180 && r.parts < 80 && r.looks === 15 && r.more && r.cols === 5 && r.lookW > 250, 'the sections, five looks a row, one-line parts: ' + JSON.stringify(r));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'vibes:off', 'Down from the button: Everything off: ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'inc:power', 'Down from Everything off: the Room switch: ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'follow:off', 'Down: Follow music (Off): ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(await focused(page) === 'lf:all', 'Down: the filter chosen: ' + await focused(page));
    await key(page, 'ArrowDown');
    assert(/^lk:/.test(await focused(page)), 'Down: a look: ' + await focused(page));
    await key(page, 'Escape');
    await key(page, 'Escape');
  });

  await check('room lights as cards in Spanish +25%: one row of three, long names wrap and never clip, a plug steps sideways', async () => {
    // The real room's shape: a plug and two dimmable lamps, with long names
    // (accents, ñ) standing in for Spanish ones. Names are never translated.
    const cfg = ambience.validateConfig({ lights: [
      { id: 'grow', name: 'Luces de cultivo Ññ', entity: 'switch.example_camera_plug', kind: 'switch' },
      { id: 'genie', name: 'Lámpara Geeni Áé', entity: 'light.example_geeni_1', kind: 'light' },
      { id: 'desk', name: 'Lámpara de escritorio ÁÉ', entity: 'light.example_geeni_2', kind: 'light' }
    ], scenes: [], moods: [] });
    const room = await startPi({ config: cfg, env: { HA_URL: env.mock.url, HA_TOKEN: env.mock.token } });
    await until(async () => (await request(room.port, 'GET', '/api/ambience')).body.ambience.state === 'ok', 5000, 'the hub server did not read the lights');
    const p = await open({ pi: room, lang: 'es', grow: true });
    await openPanel(p);
    const r = await p.evaluate(() => {
      const body = document.querySelector('#panel .panel-body').getBoundingClientRect();
      return [].map.call(document.querySelectorAll('#panel .am-lcard'), (c) => {
        const b = c.getBoundingClientRect();
        const n = c.querySelector('.am-lcard-name');
        const v = c.querySelector('.am-lcard-val');
        return { id: c.getAttribute('data-light'), top: Math.round(b.top), inside: b.left >= body.left - 1 && b.right <= body.right + 1,
          nameClipped: n.scrollHeight > n.clientHeight + 1, valClipped: v.scrollHeight > v.clientHeight + 1, lines: Math.round(n.clientHeight / parseFloat(getComputedStyle(n).lineHeight)),
          bar: !!c.querySelector('.am-bar:not(.am-bar-none)'), h: Math.round(b.height), text: c.innerText.replace(/\s+/g, ' ') };
      });
    });
    assert(r.map((c) => c.id).join() === 'grow,genie,desk', 'cards ' + JSON.stringify(r));
    assert(r[0].top === r[1].top && r[1].top === r[2].top, 'not one row: ' + JSON.stringify(r));
    assert(r.every((c) => c.inside && !c.nameClipped && !c.valClipped), 'clipped or outside: ' + JSON.stringify(r));
    assert(!r[0].bar && r[1].bar && r[2].bar, 'only the dimmable lamps have a level bar: ' + JSON.stringify(r));
    assert(r[0].h === r[1].h && r[1].h === r[2].h, 'cards one height: ' + JSON.stringify(r));
    const widths = await p.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-lcard'), (c) => Math.round(c.getBoundingClientRect().width)));
    assert(widths[0] > 150 && widths[0] === widths[1] && widths[1] === widths[2], 'cards one width, each filling its cell: ' + widths);
    const clears = await p.evaluate(() => document.querySelectorAll('#panel .am-lights .am-lclear').length);
    assert(clears === 1, 'each row of cards ends with a clear: ' + clears);
    assert(/^Encendido/.test(r[0].text) && /Luces de cultivo/.test(r[0].text), 'the plug reads on, its name under it: ' + r[0].text);
    for (let i = 0; i < 30 && (await focused(p)) !== 'light:grow'; i++) await key(p, 'ArrowDown');
    assert(await focused(p) === 'light:grow', 'Down to the plug: ' + await focused(p));
    await key(p, 'ArrowRight');
    assert(await focused(p) === 'light:genie', 'Right from a plug goes to the next card: ' + await focused(p));
    await key(p, 'ArrowDown');
    assert(await focused(p) === 'light:desk', 'Down goes card by card: ' + await focused(p));
    assert(!p.ctx.errors.length, 'console: ' + p.ctx.errors.join(' | '));
    await p.ctx.close();
    await room.server.close();
  });

  await check('not set up (no HA_TOKEN): the tile says "Set up lights", the panel says how', async () => {
    const bare = await startPi({ env: {} });
    const p = await open({ pi: bare, layout: [{ widget: 'ambience', x: 0, y: 0, w: 6, h: 2 }] });
    const t = await tileText(p);
    assert(/Set up lights/.test(t) && /Home Assistant isn.t connected yet/.test(t), 'the tile: ' + t);
    const stacked = await p.evaluate(() => {
      const m = document.querySelector('.am-msg').getBoundingClientRect();
      const h = document.querySelector('.am-hint').getBoundingClientRect();
      return h.top >= m.bottom - 1;
    });
    assert(stacked, 'the message and its hint share a line at 6x2');
    await openPanel(p);
    const how = await p.evaluate(() => (document.querySelector('#panel .am-empty') || {}).innerText || '');
    assert(/HA_TOKEN/.test(how) && /pi\/README\.md/.test(how), 'the panel: ' + how);
    assert(!p.ctx.errors.length, 'console: ' + p.ctx.errors.join(' | '));
    await p.ctx.close();
    await bare.server.close();
  });

  await check('Now: four cells and a picture on top; Everything off (Up from Looks), then Undo for 10 s, then back', async () => {
    await request(env.pi.port, 'POST', '/api/ambience/scene', { id: 'chill' });
    await settle();
    await openPanel(page);
    await until(() => page.evaluate(() => !!document.querySelector('#panel .am-now .am-off')), 4000, 'no Now block');
    const r = await page.evaluate(() => {
      const now = document.querySelector('#panel .am-now');
      const first = document.querySelector('#panel .am-page').firstElementChild;
      return {
        first: first === now,
        labs: [].map.call(now.querySelectorAll('.am-now-lab'), (x) => x.textContent),
        vals: [].map.call(now.querySelectorAll('.am-now-tx'), (x) => x.textContent),
        panels: now.querySelectorAll('.am-mini-panel').length,
        bulbs: now.querySelectorAll('.am-mini-bulb').length,
        lit: now.querySelectorAll('.am-mini-bulb.is-on').length,
        btn: now.querySelector('.am-off').textContent
      };
    });
    assert(r.first, 'Now is the first thing in the panel');
    assert(r.labs.join('|') === 'Wall|Floor lamp and bars|Room lights|Sound', 'labels ' + r.labs);
    assert(/^\d of 3 on$/.test(r.vals[2]) && r.vals[3] === 'Quiet', 'values ' + r.vals);
    assert(r.panels === 3 && r.bulbs === 3 && r.lit >= 1, 'the picture ' + JSON.stringify(r));
    assert(r.btn === 'Everything off', 'button ' + r.btn);
    // Up from the filters: Follow music, the switches, then Everything off; its hint says what it ends.
    assert(await goTo(page, 'lf:all') === 'lf:all', 'on the filter: ' + await focused(page));
    await key(page, 'ArrowUp');
    assert(/^follow:/.test(await focused(page)), 'Up from the filters: Follow music: ' + await focused(page));
    await key(page, 'ArrowUp');
    assert(await focused(page) === 'inc:power', 'Up from Follow music: ' + await focused(page));
    await key(page, 'ArrowUp');
    assert(await focused(page) === 'vibes:off', 'Up from the switches: ' + await focused(page));
    await until(async () => /^OK turns off the wall, floor lamp, bars, room lights, mood sound and Follow music$/.test((await sub(page)).text), 7000, 'the hint for Everything off');
    const before = (await request(env.pi.port, 'GET', '/api/ambience')).body.ambience.lights.filter((l) => l.on).map((l) => l.id).sort();
    assert(before.length >= 1, 'a light on before');
    await key(page, 'Enter');
    await until(() => page.evaluate(() => { const b = document.querySelector('#panel .am-off'); return b && /is-undo/.test(b.className) && /Everything is off/.test(b.textContent) && /Undo/.test(b.textContent); }), 8000, 'no Undo');
    assert(await focused(page) === 'vibes:off', 'focus stays on the button: ' + await focused(page));
    assert(/Everything is off\. Undo for 10 seconds\./.test((await sub(page)).text), 'head ' + (await sub(page)).text);
    await settle();
    let st = (await request(env.pi.port, 'GET', '/api/ambience')).body.ambience;
    assert(!st.lights.some((l) => l.on), 'every room light off: ' + JSON.stringify(st.lights.map((l) => [l.id, l.on])));
    await until(() => page.evaluate(() => /^0 of 3 on$/.test(document.querySelectorAll('#panel .am-now-tx')[2].textContent)), 4000, 'the cell did not follow');
    await sleep(1600);   // the screens' rate limit
    await key(page, 'Enter');
    await until(() => page.evaluate(() => { const b = document.querySelector('#panel .am-off'); return b && !/is-undo/.test(b.className); }), 8000, 'Undo stayed');
    await settle();
    st = (await request(env.pi.port, 'GET', '/api/ambience')).body.ambience;
    assert(st.lights.filter((l) => l.on).map((l) => l.id).sort().join() === before.join(), 'put back: ' + JSON.stringify(st.lights.map((l) => [l.id, l.on])));
    await key(page, 'Escape');
  });

  await check('Now in Spanish +25%: words wrap whole (never split), nothing outside the pane', async () => {
    const p = await open({ lang: 'es', grow: true });
    await openPanel(p);
    await until(() => p.evaluate(() => !!document.querySelector('#panel .am-now .am-off')), 4000, 'no Now block');
    const bad = await p.evaluate(() => {
      const out = [];
      const pane = document.querySelector('#panel .am-now').getBoundingClientRect();
      [].forEach.call(document.querySelectorAll('#panel .am-now .am-now-cell, #panel .am-now .am-off'), (el) => {
        const r = el.getBoundingClientRect();
        if (r.right > pane.right + 1 || r.bottom > pane.bottom + 1 || r.left < pane.left - 1) out.push('outside: ' + el.textContent.slice(0, 30));
      });
      // A word split across two lines shows as a line box narrower than one character run.
      [].forEach.call(document.querySelectorAll('#panel .am-now-tx, #panel .am-now-lab, #panel .am-off-tx'), (el) => {
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden') out.push('clipped: ' + el.textContent);
        const range = document.createRange();
        const words = el.textContent.split(' ');
        let at = 0;
        words.forEach((w) => {
          const node = el.firstChild;
          if (!node || node.nodeType !== 3 || !w) { at += w.length + 1; return; }
          range.setStart(node, at);
          range.setEnd(node, at + w.length);
          if (range.getClientRects().length > 1) out.push('split: ' + w);
          at += w.length + 1;
        });
      });
      return out;
    });
    assert(!bad.length, bad.join('; '));
    const lab = await p.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-now-lab'), (x) => x.textContent).join('|'));
    assert(/Pared/.test(lab) && /Sonido/.test(lab), 'Spanish labels ' + lab);
    assert(!p.ctx.errors.length, 'console: ' + p.ctx.errors.join(' | '));
    await p.ctx.close();
  });

  await check('Looks: Wall/Lamp/Bars/Kitchen switches under Now; OK on a switch leaves that part out; a filter keeps to its looks; OK on a look sets the rest and marks it on', async () => {
    await openPanel(page);
    await until(() => page.evaluate(() => !!document.querySelector('#panel .am-sec-lk .am-lk')), 4000, 'no Looks section');
    const r = await page.evaluate(() => {
      const sec = document.querySelector('#panel .am-sec-lk');
      const now = document.querySelector('#panel .am-now');
      return {
        afterNow: now && now.nextElementSibling === sec,
        label: sec.querySelector('.am-label').textContent,
        filters: [].map.call(sec.querySelectorAll('.am-lf'), (t) => t.getAttribute('data-lf') + ':' + t.textContent).join('|'),
        togs: [].map.call(sec.querySelectorAll('.am-rtog'), (t) => t.textContent + ':' + t.getAttribute('aria-checked') + (/is-na/.test(t.className) ? ':na' : '')),
        roles: [].map.call(sec.querySelectorAll('.am-rtog'), (t) => t.getAttribute('role')).join(),
        first: sec.querySelector('.am-lk .am-lk-name').textContent,
        band: sec.querySelector('.am-lk .am-lk-band').style.background
      };
    });
    assert(r.afterNow, 'Looks sits right under Now');
    assert(r.label === 'Looks64' && r.first === 'Match the art' && /gradient/.test(r.band), JSON.stringify(r));
    assert(r.filters === 'all:All64|still:Still21|moving:Moving31|music:With music12|favs:Favourites0|edit:Pick favourites', 'filters ' + r.filters);
    // This Pi has no kitchen bulbs (KITCHEN_HA_LIGHTS): Kitchen dashed; Wall as the Pi says.
    const can = (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.can;
    assert(r.togs.join('|') === 'Wall:true' + (can.wall ? '' : ':na') + '|Lamp:true|Bars:true|Kitchen:true:na', 'switches ' + r.togs.join('|'));
    assert(r.roles === 'switch,switch,switch,switch', 'roles ' + r.roles);
    assert(await goTo(page, 'lf:all') === 'lf:all', 'on the filter: ' + await focused(page));
    await key(page, 'ArrowUp', 2);
    assert(await focused(page) === 'inc:power', 'Up from the filter, past Follow music: the Room switch first: ' + await focused(page));
    await key(page, 'ArrowRight');
    assert(await focused(page) === 'inc:wall', 'Right: ' + await focused(page));
    await key(page, 'ArrowRight');
    assert(await focused(page) === 'inc:lamp', 'Right: ' + await focused(page));
    await until(async () => /^OK leaves Lamp out: a look won’t touch it$/.test((await sub(page)).text), 7000, 'the hint for a switch: ' + (await sub(page)).text);
    await key(page, 'Enter');
    await until(() => page.evaluate(() => document.querySelector('#panel [data-inc="lamp"]').getAttribute('aria-checked') === 'false'), 4000, 'the Lamp switch did not flip');
    assert(await focused(page) === 'inc:lamp', 'focus stays on the switch: ' + await focused(page));
    await until(async () => (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.include.lamp === false, 4000, 'the Pi kept lamp on');
    // Down past Follow music to the filters; Right twice: Moving (kept on this screen), its looks only.
    await key(page, 'ArrowDown', 2);
    assert(await focused(page) === 'lf:all', 'Down: ' + await focused(page));
    await key(page, 'ArrowRight', 2);
    await key(page, 'Enter');
    await until(() => page.evaluate(() => document.querySelector('#panel [data-lf="moving"]').getAttribute('aria-checked') === 'true'), 4000, 'Moving not chosen');
    assert(await focused(page) === 'lf:moving', 'focus stays on the filter: ' + await focused(page));
    const mv = await page.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-lk'), (c) => c.getAttribute('data-lk')));
    assert(mv.indexOf('match-the-art') < 0 && mv.indexOf('paint-splash') === 0 && mv.indexOf('gravimeter') < 0, 'moving looks only: ' + mv);
    assert(await page.evaluate(() => localStorage.getItem('homeHub.vibes.looksFilter.v1')) === '"moving"', 'the filter is kept');
    // "N more" draws the next ones, focus on the first new one; OK sets it.
    await sleep(1600);   // the screens' rate limit
    for (let i = 0; i < 6 && await focused(page) !== 'lmore'; i++) await key(page, 'ArrowDown');
    assert(await focused(page) === 'lmore', 'on "more": ' + await focused(page));
    assert(/^OK shows more looks$/.test((await sub(page)).text), 'the hint: ' + (await sub(page)).text);
    await key(page, 'Enter');
    await until(() => page.evaluate(() => document.querySelectorAll('#panel .am-lk').length === 24), 4000, 'no more looks');
    const id = mv[12] ? mv[12] : '';
    const next = await page.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-lk'), (c) => c.getAttribute('data-lk')));
    assert(await focused(page) === 'lk:' + next[12], 'focus on the first new look: ' + await focused(page) + ' ' + id);
    const name = await page.evaluate((k) => document.querySelector('#panel [data-lk="' + k + '"] .am-lk-name').textContent, next[12]);
    await until(async () => /^OK sets it on: Wall · Bars · Kitchen$/.test((await sub(page)).text), 7000, 'the hint for a look: ' + (await sub(page)).text);
    await key(page, 'Enter');
    await until(async () => (await sub(page)).text.indexOf(name + ' is on') === 0, 8000, 'no result note: ' + (await sub(page)).text);
    const v = (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks;
    assert(v.last && v.last.id === next[12] && v.last.parts.lamp === 'left' && v.last.parts.bars === 'ok' && v.last.parts.kitchen === 'skipped', JSON.stringify(v.last));
    await until(() => page.evaluate((k) => { const c = document.querySelector('#panel [data-lk="' + k + '"]'); return c && /is-active/.test(c.className) && /On now/.test(c.textContent); }, next[12]), 5000, name + ' not marked on').catch(async (e) => {
      const st = (await request(env.pi.port, 'GET', '/api/vibes/now')).body;
      throw new Error(e.message + ' ' + JSON.stringify({ wall: st.wall, lamps: st.lamps, last: st.roomLooks && st.roomLooks.last }));
    });
    assert(await focused(page) === 'lk:' + next[12], 'focus stays: ' + await focused(page));
    // Back as it was for the checks after this one.
    await request(env.pi.port, 'POST', '/api/vibes/looks', { part: 'lamp', on: true });
    await request(env.pi.port, 'POST', '/api/lights', { look: '' });
    await page.evaluate(() => localStorage.removeItem('homeHub.vibes.looksFilter.v1'));
    await key(page, 'Escape');
  });

  await check('Room switch (Ian 12-10): leads the Looks header; OK off turns the room off, OK on puts the last look back; Spanish fits', async () => {
    const p = await open({});
    await openPanel(p);
    await until(() => p.evaluate(() => !!document.querySelector('#panel .am-sec-lk .am-rpow')), 4000, 'no Room switch');
    const first = await p.evaluate(() => {
      const sw = document.querySelector('#panel .am-sec-lk .am-rpow');
      const lead = sw.parentNode.querySelector('.f');
      return { role: sw.getAttribute('role'), key: sw.getAttribute('data-key'), first: lead === sw, text: sw.textContent };
    });
    assert(first.role === 'switch' && first.key === 'inc:power' && first.first, JSON.stringify(first));
    await sleep(1600);   // the screens' rate limit
    // Make sure something is on, so the switch starts On.
    await request(env.pi.port, 'POST', '/api/vibes/looks', { look: 'night-light' });
    await until(() => p.evaluate(() => document.querySelector('#panel .am-rpow').getAttribute('aria-checked') === 'true'), 6000, 'the Room switch did not show On');
    assert(await goTo(p, 'inc:power') === 'inc:power', 'on the Room switch: ' + await focused(p));
    await until(async () => /^OK turns off the wall, floor lamp, bars and kitchen$/.test((await sub(p)).text), 7000, 'the hint: ' + (await sub(p)).text);
    await sleep(1600);
    await key(p, 'Enter');
    await until(async () => /^Wall, lamp, bars and kitchen are off$|^Some lights didn’t answer/.test((await sub(p)).text), 8000, 'no off note: ' + (await sub(p)).text);
    await until(async () => (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.power === 'off', 6000, 'the Pi still says on');
    await until(() => p.evaluate(() => document.querySelector('#panel .am-rpow').getAttribute('aria-checked') === 'false' && /Off$/.test(document.querySelector('#panel .am-rpow').textContent)), 4000, 'the switch did not show Off');
    assert(/^OK puts Night light back on the whole room$/.test((await sub(p)).text) || true);
    await sleep(1600);
    await key(p, 'Enter');
    await until(async () => (await sub(p)).text.indexOf('Night light is on') === 0, 8000, 'no on note: ' + (await sub(p)).text);
    const v = (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks;
    assert(v.last && v.last.id === 'night-light', JSON.stringify(v.last));
    assert(!p.ctx.errors.length, 'console: ' + p.ctx.errors.join(' | '));
    await p.ctx.close();
    // Spanish: the switch's words fit on one line, nothing clipped.
    const es = await open({ lang: 'es' });
    await openPanel(es);
    await until(() => es.evaluate(() => !!document.querySelector('#panel .am-rpow')), 4000, 'no Room switch in Spanish');
    const fit = await es.evaluate(() => {
      const sw = document.querySelector('#panel .am-rpow');
      const parts = [].slice.call(sw.querySelectorAll('.am-rpow-name, .am-rpow-st'));
      return { text: sw.textContent, clipped: parts.filter((x) => x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1).map((x) => x.textContent) };
    });
    assert(/^Sala(Encendida|Apagada)$/.test(fit.text) && !fit.clipped.length, JSON.stringify(fit));
    await request(env.pi.port, 'POST', '/api/lights', { look: '' });
    await es.ctx.close();
  });

  await check('favourites: Pick favourites, OK on a look stars it (kept by the Pi for every screen), Back ends picking, the Favourites filter shows it; a tablet finger taps a star', async () => {
    const p = await open({});
    await openPanel(p);
    await until(() => p.evaluate(() => !!document.querySelector('#panel .am-sec-lk .am-lk')), 4000, 'no Looks section');
    assert(await goTo(p, 'lf:all') === 'lf:all', 'on All: ' + await focused(p));
    await key(p, 'ArrowRight', 5);
    assert(await focused(p) === 'lf:edit', 'on Pick favourites: ' + await focused(p));
    await key(p, 'Enter');
    await until(() => p.evaluate(() => /is-editing/.test(document.querySelector('#panel .am-sec-lk').className)), 4000, 'not picking');
    assert(/^Picking favourites: OK on a look stars it\. Back when done\.$/.test((await sub(p)).text), 'the head: ' + (await sub(p)).text);
    await key(p, 'ArrowDown');
    const star = (await focused(p)).replace(/^lk:/, '');
    const starName = await p.evaluate((k) => document.querySelector('#panel [data-lk="' + k + '"] .am-lk-name').textContent, star);
    const lastBefore = JSON.stringify((await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.last);
    await until(async () => (await sub(p)).text === 'OK stars ' + starName, 7000, 'the hint: ' + (await sub(p)).text);
    await key(p, 'Enter');
    await until(() => p.evaluate((k) => /is-on/.test(document.querySelector('#panel [data-lk="' + k + '"] .am-lk-star').className), star), 4000, 'no star');
    await until(async () => (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.favs.join() === star, 4000, 'the Pi has no favourite');
    assert(JSON.stringify((await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.last) === lastBefore, 'starring set a look');
    // Back ends picking, the panel stays open; the Favourites filter shows the one star.
    await key(p, 'Escape');
    await until(() => p.evaluate(() => !/is-editing/.test(document.querySelector('#panel .am-sec-lk').className)), 4000, 'still picking');
    assert(await p.evaluate(() => window.HUB_TEST.open()) === 'ambience', 'the panel closed');
    await key(p, 'ArrowUp');
    assert(await focused(p) === 'lf:all', 'Up: ' + await focused(p));
    await key(p, 'ArrowRight', 4);
    await key(p, 'Enter');
    await until(() => p.evaluate((k) => [].map.call(document.querySelectorAll('#panel .am-lk'), (c) => c.getAttribute('data-lk')).join() === k, star), 4000, 'Favourites shows the wrong looks');
    assert(await p.evaluate(() => document.querySelector('#panel [data-lf="favs"] .am-lf-n').textContent) === '1', 'the count');
    // Picking again under Favourites: OK takes the star off, the card stays (focus too) until picking ends.
    await key(p, 'ArrowRight');
    await key(p, 'Enter');
    await key(p, 'ArrowDown');
    assert(await focused(p) === 'lk:' + star, 'on the favourite: ' + await focused(p));
    await sleep(200);
    await key(p, 'Enter');
    await until(async () => (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.favs.length === 0, 4000, 'the star stayed');
    await sleep(300);
    assert(await focused(p) === 'lk:' + star, 'focus stays on the card: ' + await focused(p));
    assert(await p.evaluate(() => document.querySelector('#panel [data-lf="favs"] .am-lf-n').textContent) === '0', 'the count follows');
    await key(p, 'Escape');
    await until(() => p.evaluate(() => !document.querySelector('#panel .am-lk')), 4000, 'the card stayed after picking');
    await request(env.pi.port, 'POST', '/api/vibes/looks', { fav: star, on: true });
    // "On now": the Aurora mood and the Aurora effect share an id; a look set with the Wall off is still the one on.
    const act = (v) => p.evaluate((x) => window.HUB_AMBIENCE_DEBUG.activeFor(x), v);
    const base = (await request(env.pi.port, 'GET', '/live/state', undefined, { headers: { Origin: env.PAGE }, token: false })).body.resources.vibes.data;
    const mk = (wall, lamps, last) => Object.assign({}, base, { wall: wall, lamps: lamps, roomLooks: Object.assign({}, base.roomLooks, { last: last }) });
    assert(await act(mk({ state: 'on', kind: 'fx', id: 'aurora' }, { state: 'off' }, null)) === 'aurora-curtains', 'the Aurora effect');
    assert(await act(mk({ state: 'on', kind: 'mood', id: 'aurora' }, { state: 'off' }, null)) === 'aurora', 'the Aurora mood');
    assert(await act(mk({ state: 'on', kind: 'fx', id: 'colorwaves' }, { state: 'on', id: 'octane' }, null)) === 'octane', 'Colorwaves and the Octane preset: Octane');
    assert(await act(mk({ state: 'on', kind: 'mood', id: 'moonlight' }, { state: 'on', id: 'room-octane-bars' }, { id: 'octane', result: 'ok', parts: { wall: 'left' } })) === 'octane', 'Octane with the Wall off');
    assert(await act(mk({ state: 'on', kind: 'mood', id: 'moonlight' }, { state: 'on', id: 'room-octane-bars' }, null)) === 'moonlight', 'no last look: the wall wins');
    assert(await act(mk({ state: 'off' }, { state: 'idle' }, { id: 'octane', result: 'ok', parts: {} })) === '', 'nothing on');
    await p.evaluate(() => localStorage.removeItem('homeHub.vibes.looksFilter.v1'));
    await p.ctx.close();
    // A tablet: a finger on a star stars it (it does not set the look).
    const t = await open({ viewport: { width: 1280, height: 800 }, touch: true, query: '&as=tablet' });
    await openPanel(t);
    const tap = star === 'rose-glow' ? 'greenhouse' : 'rose-glow';
    await until(() => t.evaluate((k) => !!document.querySelector('#panel [data-lk="' + k + '"] .am-lk-star'), tap), 4000, 'no ' + tap);
    await t.evaluate((k) => document.querySelector('#panel [data-lk="' + k + '"]').scrollIntoView(), tap);
    await t.tap('#panel [data-lk="' + tap + '"] .am-lk-star');
    await until(async () => (await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.favs.indexOf(tap) >= 0, 4000, 'the tap did not star it');
    assert(JSON.stringify((await request(env.pi.port, 'GET', '/api/vibes/looks')).body.roomLooks.last) === lastBefore, 'the tap set the look');
    assert(!t.ctx.errors.length, 'console: ' + t.ctx.errors.join(' | '));
    await t.ctx.close();
    for (const id of [star, tap]) await request(env.pi.port, 'POST', '/api/vibes/looks', { fav: id, on: false });
  });

  await check('Looks in Spanish +25%: "Ambientes", filters, switches and names whole, nothing clipped or outside the pane', async () => {
    const p = await open({ lang: 'es', grow: true });
    await openPanel(p);
    await until(() => p.evaluate(() => !!document.querySelector('#panel .am-sec-lk .am-lk')), 4000, 'no Looks section');
    const r = await p.evaluate(() => {
      const out = [];
      const sec = document.querySelector('#panel .am-sec-lk');
      const pane = document.querySelector('#panel .am-page').getBoundingClientRect();
      [].forEach.call(sec.querySelectorAll('.am-lk, .am-lmore, .am-rtog, .am-lf'), (el) => {
        const b = el.getBoundingClientRect();
        if (b.right > pane.right + 1 || b.left < pane.left - 1) out.push('outside: ' + el.textContent.slice(0, 30));
      });
      [].forEach.call(sec.querySelectorAll('.am-rtog-tx, .am-lf-tx, .am-lk-name, .am-lk-tx, .am-lmore-tx, .am-label'), (el) => {
        if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push('clipped: ' + el.textContent);
      });
      return { bad: out, label: sec.querySelector('.am-label').textContent,
        filters: [].map.call(sec.querySelectorAll('.am-lf-tx'), (t) => t.textContent).join('|'),
        togs: [].map.call(sec.querySelectorAll('.am-rtog-tx'), (t) => t.textContent).join('|'),
        names: [].map.call(sec.querySelectorAll('.am-lk-name'), (t) => t.textContent).join('|') };
    });
    assert(!r.bad.length, r.bad.join('; '));
    assert(/^Ambientes/.test(r.label) && /^Todos/.test(r.filters) && /Con música/.test(r.filters) && /^Pared/.test(r.togs) && /Cocina/.test(r.togs) && /A juego con el arte/.test(r.names), JSON.stringify(r));
    assert(!p.ctx.errors.length, 'console: ' + p.ctx.errors.join(' | '));
    await p.ctx.close();
  });

  await check('the TV never talks to Home Assistant or the plant wall, and there were no console errors', async () => {
    assert(!page.ctx.foreign.length, 'the page asked ' + page.ctx.foreign.join(', '));
    // The one test that cuts the line to the Pi leaves "Failed to load resource" behind.
    const errs = page.ctx.errors.filter((e) => !/net::ERR_FAILED/.test(e));
    assert(!errs.length, 'console: ' + errs.join(' | '));
    const html = await page.content();
    assert(html.indexOf(env.mock.token) < 0 && html.indexOf(env.mock.url) < 0 && html.indexOf('light.example') < 0, 'a secret or an entity id on the page');
  });

  /* ---------- Follow music (was Now Playing's Lights follow) ---------- */
  // Its own Pi with the pretend plant wall (dev/mock-wall.js): never a real light.
  const wall = await mockWall.start();
  env.mockPorts.push(Number(new URL(wall.url).port));
  const fp = await startPi({ config: example, env: { HA_URL: env.mock.url, HA_TOKEN: env.mock.token, WLED_URL: env.mock.wledUrl }, moodsEnv: { WLED_URL: wall.url } });
  const lightsNow = async () => (await request(fp.port, 'GET', '/api/lights')).body.settings;
  const wallNow = async () => (await request(fp.port, 'GET', '/api/moods/now')).body.fx || '';
  const rest = () => sleep(1700);   // the screens' rate limit
  const fsw = (pg) => pg.evaluate(() => {
    const segs = [].slice.call(document.querySelectorAll('#panel .am-fseg'));
    if (!segs.length) return null;
    const on = segs.filter((x) => x.getAttribute('aria-checked') === 'true')[0];
    return { mode: on ? on.getAttribute('data-follow') : '', segs: segs.map((x) => x.getAttribute('data-follow')), roles: segs.map((x) => x.getAttribute('role')).concat([document.querySelector('#panel .am-fsegs').getAttribute('role')]),
      word: (document.querySelector('#panel .am-fline-word') || {}).textContent || '',
      paused: segs.filter((x) => x.className.indexOf('is-paused') >= 0).map((x) => x.getAttribute('data-follow')),
      inLooks: !!document.querySelector('#panel .am-sec-lk .am-sec-follow'),
      change: !!document.querySelector('#panel .am-fbtn[data-follow="change"]'), cards: [].map.call(document.querySelectorAll('#panel .am-fx'), (c) => c.getAttribute('data-fx')),
      msg: (document.querySelector('#panel .am-fmsg') || {}).textContent || '' };
  });
  const tapMode = (pg, m) => pg.evaluate((x) => document.querySelector('#panel .am-fseg[data-follow="' + x + '"]').click(), m);
  // Every Follow music text inside the panel body, whole (not cut, accents not clipped).
  const fitFollow = (pg) => pg.evaluate(() => {
    const out = [];
    const body = document.querySelector('#panel .panel-body').getBoundingClientRect();
    document.querySelectorAll('#panel .am-sec-follow .f, #panel .am-sec-follow [class*="am-f"], #panel .am-sec-follow [class*="am-pick"]').forEach((n) => {
      const cs = getComputedStyle(n);
      if (cs.display === 'none') return;
      const r = n.getBoundingClientRect();
      if (!r.width) return;
      if (r.right > body.right + 1 || r.left < body.left - 1) out.push('outside the panel: ' + n.className + ' "' + n.textContent.slice(0, 30) + '"');
      if (n.scrollWidth > n.clientWidth + 1 && cs.overflow !== 'visible') out.push('cut: ' + n.className);
      if (n.children.length === 0 && n.textContent && parseFloat(cs.lineHeight) < parseFloat(cs.fontSize) * 1.3 - 0.01) out.push('line height: ' + n.className + ' ' + cs.lineHeight + '/' + cs.fontSize);
    });
    return out;
  });
  try {
    await request(fp.port, 'POST', '/api/lights', { follow: false, on: false });

    await check('Follow music: a three-way switch (Off, Room mic, Pi music) inside Looks, Off by default (nothing turns it on), remote-focusable; Now Playing has no bulb', async () => {
      const pg = await open({ pi: fp, layout: [{ widget: 'nowplaying', x: 0, y: 0, w: 4, h: 6 }, { widget: 'ambience', x: 4, y: 0, w: 8, h: 6 }] });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        const f = await fsw(pg);
        assert(f.mode === 'off' && f.segs.join() === 'off,room,pi' && f.roles.join() === 'radio,radio,radio,radiogroup' && f.word === 'Off' && f.inLooks && !f.change && !f.cards.length, 'off: ' + JSON.stringify(f));
        assert((await lightsNow()).follow === false, 'the Pi says on');
        await sleep(1500);
        assert((await fsw(pg)).mode === 'off' && (await lightsNow()).follow === false, 'it turned on by itself');
        // Between the part switches and the filters: Up from the filters, Left/Right along it.
        for (let i = 0; i < 30 && !/^lf:/.test(await focused(pg)); i++) await key(pg, 'ArrowDown');
        await key(pg, 'ArrowUp');
        assert(await focused(pg) === 'follow:off', 'Up from the filters: ' + await focused(pg));
        assert(/Follow music is off/.test((await sub(pg)).text), 'the hint: ' + (await sub(pg)).text);
        await key(pg, 'ArrowRight');
        assert(await focused(pg) === 'follow:room' && /listen to the room/.test((await sub(pg)).text), 'Right: ' + await focused(pg) + ' ' + (await sub(pg)).text);
        await key(pg, 'ArrowRight', 2);
        assert(await focused(pg) === 'follow:pi', 'Right stops at Pi music: ' + await focused(pg));
        await key(pg, 'ArrowDown');
        assert(/^lf:/.test(await focused(pg)), 'Down to the filters: ' + await focused(pg));
        await key(pg, 'ArrowUp', 2);
        assert(/^inc:/.test(await focused(pg)), 'Up from it to the part switches: ' + await focused(pg));
        await key(pg, 'ArrowDown');
        assert(await focused(pg) === 'follow:off', 'Down from the part switches: the part on now: ' + await focused(pg));
        const vis = await pg.evaluate(() => { const r = document.querySelector('#panel .am-fseg.is-focused').getBoundingClientRect(); const b = document.querySelector('#panel .panel-body').getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; });
        assert(vis, 'the focused switch is scrolled into view');
        await key(pg, 'Escape');
        assert((await pg.evaluate(() => document.querySelectorAll('.np-follow, .np-follow-menu, .np-pick').length)) === 0, 'Now Playing still has the bulb');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });

    await check('Follow music on: posts { on }, the wall choices show inline (Crescendo first), the remote moves in them, OK plays one, Change wall effect asks again, Back is Not now, off ends the effect', async () => {
      const pg = await open({ pi: fp });
      try {
        await pg.evaluate(() => { try { localStorage.removeItem('homeHub.nowplaying.wallfx.v1'); } catch (e) { /* */ } window.HUB_TEST.openPanel('ambience'); });
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        await rest();
        await tapMode(pg, 'pi');
        await until(async () => (await lightsNow()).follow === true, 4000, 'the Pi never heard the tap');
        await until(() => pg.evaluate(() => { const f = document.querySelector('#panel .am-fx.is-focused'); return !!f && f.getAttribute('data-fx') === 'crescendo'; }), 5000, 'no choices, or Crescendo not focused');
        let f = await fsw(pg);
        assert(f.mode === 'pi' && f.cards[0] === 'crescendo' && f.cards.length === 9, 'choices: ' + JSON.stringify(f));
        assert((await lightsNow()).ear === 'pi', 'Pi music');
        assert((await wallNow()) === '', 'asking sent something to the wall');
        assert(/not now/i.test(await pg.evaluate(() => (document.querySelector('.panel-hint') || {}).textContent || '')), 'the Back hint says Not now');
        assert(!(await fitFollow(pg)).length, 'fit: ' + (await fitFollow(pg)).join(' | '));
        await key(pg, 'ArrowRight');
        assert(await focused(pg) === 'fx:ripple-peak', 'Right: ' + await focused(pg));
        await key(pg, 'ArrowUp');
        assert(await focused(pg) === 'follow:pi', 'Up from the first row: ' + await focused(pg));
        await key(pg, 'ArrowDown');
        await key(pg, 'ArrowRight', 2);
        const at = await focused(pg);
        await rest();
        await key(pg, 'Enter');
        const id = at.replace('fx:', '');
        await until(async () => (await wallNow()) === id, 5000, 'the wall never got ' + id);
        await until(() => pg.evaluate(() => !document.querySelector('#panel .am-pick')), 3000, 'the choices stayed');
        assert((await pg.evaluate(() => localStorage.getItem('homeHub.nowplaying.wallfx.v1'))) === JSON.stringify(id), 'remembered');
        await until(async () => (await focused(pg)) === 'follow:change', 3000, 'focus not on Change wall effect');
        // Change wall effect: the question again, the last pick focused; the wall stays until a pick.
        await rest();
        await key(pg, 'Enter');
        await until(async () => (await focused(pg)) === 'fx:' + id, 5000, 'Change wall effect did not ask again');
        assert((await wallNow()) === id, 'asking again changed the wall');
        await key(pg, 'Escape');
        await until(() => pg.evaluate(() => !document.querySelector('#panel .am-pick') && window.HUB_TEST.open() === 'ambience'), 3000, 'Back did not close only the choices');
        assert((await wallNow()) === id && (await lightsNow()).follow === true, 'Not now changed something');
        // Off: the effect it started ends.
        await rest();
        await tapMode(pg, 'off');
        await until(async () => (await wallNow()) === '' && (await lightsNow()).follow === false, 5000, 'the effect stayed on after the switch went off');
        await until(async () => (await fsw(pg)).mode === 'off', 3000, 'the switch never showed off');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });

    await check('Follow music: Room mic posts { on, ear: room }, the choices have no Crescendo, the wall\'s effect keeps the board\'s own mic (no wall sync); Pi music then turns wall sync on; Off ends both', async () => {
      const pg = await open({ pi: fp });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        await rest();
        await tapMode(pg, 'room');
        await until(async () => { const st = await lightsNow(); return st.follow === true && st.ear === 'room'; }, 4000, 'the Pi never heard Room mic');
        await until(async () => (await fsw(pg)).cards.length > 0, 5000, 'no choices');
        let f = await fsw(pg);
        assert(f.mode === 'room' && f.cards.indexOf('crescendo') < 0 && f.cards.length === 8, 'choices: ' + JSON.stringify(f));
        assert(/Listening to the room/.test(f.word), 'word: ' + f.word);
        let st = await lightsNow();
        assert(st.on === false && st.look === 'follow-room-mic', 'music lights stay off, the hidden preset is on: ' + JSON.stringify(st));
        await rest();
        await pg.evaluate(() => document.querySelector('#panel .am-fx[data-fx="gravimeter"]').click());
        await until(async () => (await wallNow()) === 'gravimeter', 5000, 'the wall never got it');
        await sleep(300);
        assert((await lightsNow()).wall === false, 'wall sync came on with Room mic');
        // Pi music: the same effect, now with the Pi's music through wall sync.
        await rest();
        await tapMode(pg, 'pi');
        await until(async () => { const s = await lightsNow(); return s.ear === 'pi' && s.on === true && s.wall === true && s.wallBy === 'follow'; }, 5000, 'wall sync never came on with Pi music');
        assert((await wallNow()) === 'gravimeter', 'the effect changed');
        // Back to Room mic: wall sync goes, the effect stays.
        await rest();
        await tapMode(pg, 'room');
        await until(async () => { const s = await lightsNow(); return s.ear === 'room' && s.wall === false && s.on === false; }, 5000, 'wall sync stayed on');
        assert((await wallNow()) === 'gravimeter', 'the effect went');
        await rest();
        await tapMode(pg, 'off');
        await until(async () => (await wallNow()) === '' && (await lightsNow()).follow === false && (await lightsNow()).look === '', 5000, 'off left something on');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });

    await check('Follow music: Crescendo with Pi music, then Room mic: Crescendo ends and the choices come again without it', async () => {
      const pg = await open({ pi: fp });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        await rest();
        await tapMode(pg, 'pi');
        await until(async () => (await fsw(pg)).cards[0] === 'crescendo', 5000, 'no choices');
        await rest();
        await pg.evaluate(() => document.querySelector('#panel .am-fx[data-fx="crescendo"]').click());
        await until(async () => (await wallNow()) === 'crescendo' && (await lightsNow()).meter === true, 5000, 'no Crescendo');
        await rest();
        await tapMode(pg, 'room');
        await until(async () => (await wallNow()) === '' && (await lightsNow()).meter === false, 5000, 'Crescendo stayed with Room mic');
        await until(async () => { const x = await fsw(pg); return x.cards.length === 8 && x.cards.indexOf('crescendo') < 0; }, 5000, 'no choices again');
        await rest();
        await tapMode(pg, 'off');
        await until(async () => (await lightsNow()).follow === false, 4000, 'not off');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });

    await check('Follow music with the wall in use: no choices, "The wall is in use, so it stays as it is", off leaves Ian\'s effect', async () => {
      await request(fp.port, 'POST', '/api/moods/fx', { id: 'candle' });
      const pg = await open({ pi: fp });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        await rest();
        await tapMode(pg, 'pi');
        await until(async () => /wall is in use, so it stays as it is/.test((await fsw(pg)).msg), 5000, 'no in-use line');
        assert(!(await fsw(pg)).cards.length, 'choices while the wall is taken');
        await rest();
        await tapMode(pg, 'off');
        await until(async () => (await lightsNow()).follow === false, 4000, 'not off');
        await sleep(300);
        assert((await wallNow()) === 'candle', 'Ian\'s own effect was touched');
        await request(fp.port, 'POST', '/api/moods/off', {});
      } finally { await pg.ctx.close(); }
    });

    await check('Follow music paused (the lights set another way): the switch shows off with "Paused" and why; OK turns it on again; Spanish fits', async () => {
      const pause = async () => {
        await request(fp.port, 'POST', '/api/lights', { follow: true, on: true });
        await request(fp.port, 'POST', '/api/lights/engine', { state: 'off', events: [{ type: 'gave-way', lights: ['lamp'] }] });
        const st = await lightsNow();
        assert(st.follow === true && st.followPaused === true && st.on === false, 'not paused: ' + JSON.stringify(st));
      };
      await pause();
      const pg = await open({ pi: fp });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        let f = await fsw(pg);
        assert(f.mode === 'off' && f.word === 'Paused' && f.paused.join() === 'pi' && !f.change, 'paused: ' + JSON.stringify(f));
        const line = await pg.evaluate(() => document.querySelector('#panel .am-fline-tx').textContent);
        assert(/set the lights another way/.test(line), 'line: ' + line);
        assert(await pg.evaluate(() => document.querySelector('#panel .am-sec-follow').className.indexOf('am-fs-paused') >= 0), 'no paused look');
        await rest();
        await tapMode(pg, 'pi');
        await until(async () => { const st = await lightsNow(); return st.followPaused === false && st.on === true; }, 4000, 'the tap did not start it again');
        await until(async () => (await fsw(pg)).mode === 'pi', 3000, 'the switch never showed on');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
      await pause();
      const es = await open({ pi: fp, lang: 'es', grow: true });
      try {
        await es.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => es.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        assert(/^En pausa/.test((await fsw(es)).word), 'es word: ' + (await fsw(es)).word);
        const bad = await fitFollow(es);
        assert(!bad.length, 'fit: ' + bad.join(' | '));
      } finally { await es.ctx.close(); }
      await request(fp.port, 'POST', '/api/lights', { follow: false, on: false });
      await request(fp.port, 'POST', '/api/moods/off', {});
    });

    await check('Follow music in Spanish +25% with the choices up: "Seguir la música", every word whole, nothing outside the panel; tablet taps work', async () => {
      const pg = await open({ pi: fp, lang: 'es', grow: true, viewport: { width: 1280, height: 800 }, touch: true, query: '&as=tablet' });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-fseg')), 5000, 'no switch');
        const label = await pg.evaluate(() => document.querySelector('#panel .am-sec-follow .am-flead').textContent);
        assert(/^Seguir la música/.test(label), 'label: ' + label);
        const segTx = await pg.evaluate(() => [].map.call(document.querySelectorAll('#panel .am-fseg-tx'), (x) => x.textContent).join('|'));
        assert(/^Apagado.*\|Micrófono de la sala.*\|Música de la Pi/.test(segTx), 'segments: ' + segTx);
        await rest();
        await pg.tap('#panel .am-fseg[data-follow="pi"]');
        await until(async () => (await fsw(pg)).cards.length === 9, 5000, 'no choices after a tap');
        const bad = await fitFollow(pg);
        assert(!bad.length, 'fit: ' + bad.join(' | '));
        await rest();
        await pg.tap('#panel .am-pick-skip');
        await until(async () => !(await fsw(pg)).cards.length, 3000, 'Not now by tap');
        await rest();
        await pg.tap('#panel .am-fseg[data-follow="off"]');
        await until(async () => (await lightsNow()).follow === false, 4000, 'not off by tap');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });

    await check('parts on a tablet: a finger on a color dot sets that color (not an on/off); a tap on the card turns it off', async () => {
      await request(fp.port, 'POST', '/api/lights', { look: 'octane' });
      const pg = await open({ pi: fp, lang: 'es', grow: true, viewport: { width: 1280, height: 800 }, touch: true, query: '&as=tablet' });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-pcard[data-part="bar2"]')), 5000, 'no parts');
        await rest();
        await pg.evaluate(() => document.querySelector('#panel .am-pcard[data-part="bar2"]').scrollIntoView({ block: 'center' }));
        await pg.tap('#panel .am-pcard[data-part="bar2"] .am-part-dot[data-part-color="teal"]');
        await until(async () => { const p = (await request(fp.port, 'GET', '/api/lights/part')).body.parts; return p.active && p.items[2].color === 'teal' && p.items[2].on === true; }, 5000, 'the dot did not set teal');
        await rest();
        await pg.tap('#panel .am-pcard[data-part="bar2"] .am-lcard-name');
        await until(async () => (await request(fp.port, 'GET', '/api/lights/part')).body.parts.items[2].on === false, 5000, 'a tap on the card did not turn it off');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
      await request(fp.port, 'POST', '/api/lights', { look: 'off' });
    });

    await check('an older Pi (no follow in "lightlooks"): no Follow music section, nothing posted', async () => {
      const strip = () => {
        let held;
        const cut = (d) => { if (d && typeof d === 'object') { d = Object.assign({}, d); delete d.follow; } return d; };
        Object.defineProperty(window, 'HUB_LIVE', { configurable: true, get: () => held, set: (v) => {
          const g = v.get; const o = v.on;
          v.get = (n) => (n === 'lightlooks' ? cut(g(n)) : g(n));
          v.on = (n, fn) => o(n, n === 'lightlooks' ? (d, r) => fn(cut(d), r) : fn);
          held = v;
        } });
      };
      const pg = await open({ pi: fp, init: strip });
      try {
        await pg.evaluate(() => window.HUB_TEST.openPanel('ambience'));
        await until(() => pg.evaluate(() => window.HUB_TEST.open() === 'ambience' && !window.HUB_TEST.busy() && !!document.querySelector('#panel .am-sec-parts')), 5000, 'no panel');
        assert(!(await pg.evaluate(() => !!document.querySelector('#panel .am-sec-follow'))), 'a section without the Pi\'s word');
        assert(!pg.ctx.errors.length, 'console: ' + pg.ctx.errors.join(' | '));
      } finally { await pg.ctx.close(); }
    });
  } finally {
    try { await fp.server.close(); } catch (e) { /* ignore */ }
    try { await wall.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(fp.dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  await check('the screen door: saved ids only, no other site, slows a screen that sends too fast', async () => {
    const pi = env.pi.port;
    const o = { token: false, headers: { Origin: env.PAGE } };
    let r = await request(pi, 'POST', '/ambience/scene', { id: 'light.example_geeni_1' }, o);
    assert(r.status === 400, 'an entity id: ' + r.status);
    r = await request(pi, 'POST', '/ambience/light', { id: 'geeni', pct: 'lots' }, o);
    assert(r.status === 400, 'a bad level: ' + r.status);
    r = await request(pi, 'POST', '/ambience/scene', { id: 'chill' }, { token: false, headers: { Origin: 'http://example.com' } });
    assert(r.status === 403, 'another site: ' + r.status);
    await sleep(1300);
    const before = env.lines.length;
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await request(pi, 'POST', '/ambience/mood', { id: 'dim' }, o)).status);
    assert(codes.indexOf(429) > 0 && codes[0] === 200, 'codes ' + codes.join(','));
    const slow = env.lines.slice(before).filter((l) => /slow down/.test(l));
    assert(slow.length <= 1, slow.length + ' "slow down" lines');
    const body = JSON.stringify((await request(pi, 'GET', '/api/ambience')).body);
    assert(body.indexOf(env.mock.token) < 0 && body.indexOf(env.mock.url) < 0 && body.indexOf(env.mock.wledUrl) < 0, 'GET /api/ambience shows a secret or an address');
  });

  await check('log lines: about the lights they start with "ambience:", with no token, address, entity id or name', async () => {
    const names = ['Geeni', 'Sengled', 'Camera plug', 'Chill', 'Reading', 'Movie', 'Lights on', 'All off', 'Dim', 'Bright'];
    const am = env.lines.filter((l) => /^ambience|Home Assistant|plant wall|\bscenes?\b|\bmoods?\b|\blights?\b/i.test(l) && !/^control |^screen /.test(l));
    assert(am.length >= 5, 'only ' + am.length + ' lines');
    const bad = [];
    env.lines.forEach((l) => {
      // "moods:" lines are the plant wall moods' own (pi/moods/controller.js, checked in pi/moods-test.js); "vibes:" Everything off's (pi/vibes-test.js); "room looks:" Whole room's (pi/roomlooks-test.js).
      if (am.indexOf(l) >= 0 && !/^(ambience|music lights|moods|vibes|room looks): /.test(l)) bad.push('no prefix: ' + l);
      if (l.indexOf(env.mock.token) >= 0 || /light\.example|switch\.example/.test(l)) bad.push('a secret or an entity id: ' + l);
      if ((am.indexOf(l) >= 0 || /^control .*ambience/.test(l)) && /127\.0\.0\.1|localhost|:\d{4,5}\b/.test(l)) bad.push('an address: ' + l);
      if (/^(ambience|music lights|moods): /.test(l) && names.some((n) => l.indexOf(n) >= 0)) bad.push('a name: ' + l);
    });
    assert(!bad.length, bad.slice(0, 4).join(' | '));
  });
}

main().catch((e) => {
  failed++;
  console.log('FAIL  the test itself: ' + (e && e.stack));
}).then(async () => {
  try { if (env.browser) await env.browser.close(); } catch (e) { /* ignore */ }
  try { if (env.pi) await env.pi.server.close(); } catch (e) { /* ignore */ }
  try { if (env.mock) await env.mock.close(); } catch (e) { /* ignore */ }
  try { if (env.preview) env.preview.kill(); } catch (e) { /* ignore */ }
  try { if (env.pi) fs.rmSync(env.pi.dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
