/*
 * Tests for Moods' controller and wiring: pi/moods/controller.js and its doors
 * in pi/server.js (the /api/moods* routes, POST /api/command { type: "mood" },
 * POST /moods/set, /touch/state), pi/hubctl.js (./hub moods, ./hub ambiance),
 * pi/mailbox.js (moods.*) and the extraLooks option of pi/lights/store.js.
 * Run from the repo root with:
 *
 *   node pi/moods-test.js
 *
 * The real hub server runs in this process against dev/mock-wall.js (a
 * pretend WLED on 127.0.0.1 that records every call), a fake Pi-drawn engine
 * (pi/moods/engine.js createFakeEngine), fake timers, a seeded random and
 * the real looks store in a throwaway folder. Nothing reaches a real wall,
 * Home Assistant or Govee. No clock times or time zones: "today" is passed in
 * as numbers and the controller's clock is a counter.
 * Prints one line per check, then "N passed, M failed".
 */
'use strict';

const http = require('http');
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const hubServer = require('./server');
const hubctl = require('./hubctl');
const mailbox = require('./mailbox');
const storeLib = require('./lights/store');
const C = require('./moods/catalog');
const W = require('./moods/compile');
const R = require('./moods/render');
const E = require('./moods/engine');
const F = require('./moods/forest-render');
const ctl = require('./moods/controller');
const mockWall = require('../dev/mock-wall');

const TOKEN = 'test-token-0123456789abcdef-long-enough';
const ORIGIN = 'http://127.0.0.1:8081';
const TODAY = { y: 2026, m: 12, d: 6 }; // Hanukkah 2026 starts on the evening of 12-04: night 3
let passed = 0;
let failed = 0;
const tmpDirs = [];

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-md-'));
  tmpDirs.push(d);
  return d;
}

async function check(name, fn) {
  if (process.env.MOODS_GREP && name.indexOf(process.env.MOODS_GREP) < 0) return;
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const copy = (o) => JSON.parse(JSON.stringify(o));

function request(port, method, p, o) {
  const opt = o || {};
  return new Promise((resolve, reject) => {
    const text = opt.body === undefined ? '' : JSON.stringify(opt.body);
    const headers = Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }, opt.headers || {});
    if (opt.token) headers.Authorization = 'Bearer ' + opt.token;
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    req.on('error', reject);
    if (text) req.write(text);
    req.end();
  });
}

// Timers the test drives: short waits (the renderer's 300 ms lead) run at once,
// longer ones (director gaps, the end of a dim) wait in .list until run().
function fakeTimers() {
  const list = [];
  return {
    list,
    setTimeout(fn, ms) {
      if (ms <= 500) return { real: setTimeout(fn, 0) };
      const h = { fn, ms };
      list.push(h);
      return h;
    },
    clearTimeout(h) {
      if (!h) return;
      if (h.real) { clearTimeout(h.real); return; }
      const i = list.indexOf(h);
      if (i >= 0) list.splice(i, 1);
    },
    run() { const h = list.shift(); if (h) h.fn(); return h; },
    clear() { list.length = 0; }
  };
}

const cat = C.load(null);
const VISIBLE_N = C.visibleMoods(cat.catalog).length; // 25 themed and vase moods + 14 still ones
const moodBy = (id) => C.moodById(cat.catalog, id);
// The context the controller builds before any probe.
function baseCtx(mood, x) {
  return Object.assign({ catalog: cat.catalog, wall: cat.wall, date: TODAY, fxIds: null, palIds: null, have: { mic: null } }, x || {});
}
const posts = (from) => (w) => w.posts().slice(from);

async function main() {
  const wall = await mockWall.start();
  const timers = fakeTimers();
  let clock = 1000000;
  let fake = null;
  let refuse = false;
  const logs = [];
  const engineFactory = (h) => {
    fake = E.createFakeEngine({ log: h.log, onExit: h.onExit, start: () => (refuse ? { ok: false, why: 'test refusal' } : { ok: true, why: '' }) });
    return fake;
  };
  let rng = F.mulberry32(7);
  let todayNow = TODAY;
  function startHub(dataDir, x) {
    const o = x || {};
    const h = hubServer.start(Object.assign({
      port: 0, token: TOKEN, dataDir, log: (s) => logs.push(String(s)),
      moodsEnv: Object.assign({ WLED_URL: wall.url }, o.env || {}),
      moods: { engine: engineFactory, timers, rng: () => rng(), now: () => clock, today: () => todayNow, presetSettleMs: 0, presetPollMs: 1 }
    }, o.opt || {}));
    return h.ready.then(() => h);
  }
  const stop = (h) => new Promise((r) => h.close(r));
  const dir = tmpDir();
  let h = await startHub(dir);
  const api = (method, p, body) => request(h.port, method, p, { token: TOKEN, body });
  const scr = (method, p, body, headers) => request(h.port, method, p, { body, headers: Object.assign({ Origin: ORIGIN }, headers || {}) });
  const nowOf = async () => (await api('GET', '/api/moods/now')).body;
  const lightsSt = async () => (await api('GET', '/api/lights')).body;
  const stateFile = () => JSON.parse(fs.readFileSync(path.join(dir, 'moods-state.json'), 'utf8'));

  await check('passive: nothing is sent to the wall at start, by status reads or by the screens\' state', async () => {
    assert.strictEqual(wall.calls.length, 0);
    const st = (await api('GET', '/api/moods')).body;
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.configured, true);
    assert.strictEqual(st.now.id, 'off');
    assert.strictEqual(st.moods.length, VISIBLE_N);
    const live = (await scr('GET', '/live/state')).body.resources.moods.data;
    assert.strictEqual(live.state, 'ok');
    assert.strictEqual(live.moods.length, VISIBLE_N);
    assert.ok(!live.moods.some((m) => m.id === 'check'), 'the hidden check mood is not on the rail');
    assert.deepStrictEqual(Object.keys(live).sort(), ['last', 'moods', 'now', 'problem', 'state', 'wall']);
    assert.deepStrictEqual(Object.keys(live.moods[0]).sort(), ['bri', 'desc', 'descEs', 'es', 'facts', 'family', 'group', 'id', 'name', 'param', 'pv', 'sound', 'sw', 'tags']);
    assert.deepStrictEqual(Object.keys(live.wall).sort(), ['geometry', 'leds', 'menorah', 'zones']);
    assert.ok(live.moods.find((m) => m.id === 'rainforest-storm').tags.indexOf('pi') >= 0, 'the forest moods can be drawn by the (fake) engine');
    assert.ok(live.moods.find((m) => m.id === 'santa').tags.indexOf('mic') >= 0);
    assert.ok(live.moods.find((m) => m.id === 'carol-of-the-bells').tags.indexOf('song') >= 0);
    assert.ok(live.moods.find((m) => m.id === 'menorah').param.night);
    assert.deepStrictEqual(live.moods.filter((m) => m.family === 'menorah').map((m) => m.id), ['menorah', 'menorah-glow', 'menorah-lighting', 'menorah-silver'], 'the Menorah family, together on the rail');
    live.moods.filter((m) => m.family === 'menorah').forEach((m) => assert.strictEqual(m.param.night.tonight, 3, m.id + ': tonight\'s night'));
    assert.strictEqual(live.moods.find((m) => m.id === 'christmas').family, null);
    const touch = (await scr('GET', '/touch/state')).body;
    assert.strictEqual(touch.moods.data.moods.length, VISIBLE_N);
    assert.ok(Number.isInteger(touch.moods.rev));
    assert.strictEqual(wall.calls.length, 0);
  });

  await check('dry run: nothing is sent, no state changes, and the exact bodies come back', async () => {
    const r = await api('POST', '/api/moods/set', { id: 'christmas', dry: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.dry, true);
    const want = W.compileWled(moodBy('christmas'), baseCtx(moodBy('christmas'), { briPct: 100 }));
    assert.deepStrictEqual(r.body.plan.wled, want.bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })));
    assert.deepStrictEqual(r.body.plan.reads, [{ method: 'GET', path: '/json/state' }]);
    assert.deepStrictEqual(r.body.plan.budget, want.budget);
    assert.deepStrictEqual(r.body.plan.checks, []);
    assert.strictEqual(r.body.plan.govee.look.id, 'mood-christmas');
    assert.strictEqual(r.body.plan.engine, null, 'christmas is not a forest mood');
    const f = (await api('POST', '/api/moods/set', { id: 'rainforest-storm', dry: true })).body.plan;
    assert.strictEqual(f.engine.kind, 'fake');
    assert.deepStrictEqual(f.engine.env, ['WLED_HOST']);
    assert.deepStrictEqual(f.engine.args, R.forestArgs(R.compileRender(moodBy('rainforest-storm'), baseCtx()), {}, {}));
    assert.ok(!JSON.stringify(f).includes(String(wall.port)) && !JSON.stringify(f).includes('127.0.0.1'), 'never the address');
    assert.deepStrictEqual(f.events, { thunder: { auto: [20, 75] } });
    assert.deepStrictEqual(f.wled.map((x) => x.body), [{ on: true, ps: 2 }, { bri: W.compileWled(moodBy('rainforest-storm'), baseCtx()).bodies[1].bri }]);
    assert.strictEqual(wall.calls.length, 0);
    assert.strictEqual((await nowOf()).id, 'off');
    assert.ok(!fs.existsSync(path.join(dir, 'moods-state.json')) || stateFile().current === null);
  });

  await check('set, then off: a snapshot first, the compiled bodies, then the snapshot put back', async () => {
    const before = wall.state();
    const r = await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.result, 'ok');
    assert.deepStrictEqual(wall.calls.map((c) => c.method + ' ' + c.path), ['GET /json/state', 'POST /json/state']);
    const want = W.compileWled(moodBy('christmas'), baseCtx(moodBy('christmas'), { briPct: 100 }));
    assert.deepStrictEqual(wall.posts(), want.bodies);
    const n = await nowOf();
    assert.strictEqual(n.id, 'christmas');
    assert.strictEqual(n.name, 'Christmas');
    assert.strictEqual(n.path, 'wled-effects');
    assert.strictEqual(n.on, true);
    assert.deepStrictEqual(Object.keys(n).sort(), ['bri', 'id', 'name', 'night', 'on', 'ok', 'pair', 'path', 'since', 'sound', 'stale', 'wall'].sort());
    const saved = stateFile();
    assert.strictEqual(saved.snapshot.ps, 2);
    assert.strictEqual(saved.current.id, 'christmas');
    const live = (await scr('GET', '/live/state')).body.resources.moods.data;
    assert.strictEqual(live.now.id, 'christmas');
    assert.strictEqual(live.last.result, 'ok');
    // Off
    const k = wall.posts().length;
    const off = await api('POST', '/api/moods/off', {});
    assert.strictEqual(off.status, 200);
    assert.strictEqual(off.body.result, 'ok');
    assert.deepStrictEqual(posts(k)(wall), W.restoreBodies(saved.snapshot, cat.wall));
    const after = wall.state();
    assert.strictEqual(after.ps, 2);
    assert.deepStrictEqual(after.seg.map((s) => s.id), before.seg.map((s) => s.id));
    assert.strictEqual(stateFile().snapshot, null);
    assert.strictEqual((await nowOf()).id, 'off');
    // Off again: nothing on, nothing sent.
    const n2 = wall.calls.length;
    const again = await api('POST', '/api/moods/off', {});
    assert.strictEqual(again.body.nothing, true);
    assert.strictEqual(wall.calls.length, n2);
  });

  await check('Wall off and Wall sections: off sends only { on: false }, sections loads preset 3; nothing is put back afterwards', async () => {
    wall.reset();
    // Wall off with nothing on: still turns the wall off (a real off, not "as it was").
    const d = await api('POST', '/api/moods/look', { wall: 'off', dry: true });
    assert.deepStrictEqual(d.body.plan.wled, [{ method: 'POST', path: '/json/state', body: { on: false } }]);
    assert.strictEqual(wall.calls.length, 0, 'a dry run sends nothing');
    let r = await api('POST', '/api/moods/look', { wall: 'off' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.wall, 'off');
    assert.deepStrictEqual(wall.posts(), [{ on: false }]);
    assert.strictEqual(wall.state().on, false);
    let n = await nowOf();
    assert.strictEqual(n.id, 'off');
    assert.strictEqual(n.wall, 'off');
    assert.strictEqual(n.name, 'Wall off');
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.now.wall, 'off');
    // A mood, then Wall off: the mood stops and nothing lights; no snapshot is kept.
    await api('POST', '/api/moods/set', { id: 'christmas', pair: true });
    assert.strictEqual((await lightsSt()).settings.look, 'mood-christmas');
    // A one-off unpaired set (Vibes' Whole room looks, keepPair) leaves the saved pair choice on.
    await h.moods.set('christmas', { pair: false, keepPair: true });
    assert.strictEqual(stateFile().pair, true, 'keepPair: the saved pair choice is kept');
    await api('POST', '/api/moods/set', { id: 'christmas', pair: true });
    assert.strictEqual((await nowOf()).wall, '', 'a mood clears the wall look');
    let k = wall.posts().length;
    r = await api('POST', '/api/moods/look', { wall: 'off' });
    assert.deepStrictEqual(posts(k)(wall), [{ on: false }], 'only off: the old state is never put back');
    assert.strictEqual(wall.state().on, false);
    assert.strictEqual(stateFile().snapshot, null);
    assert.strictEqual(stateFile().current, null);
    assert.strictEqual((await lightsSt()).settings.look, '', 'the paired look is cleared, as Off does');
    // Mood off after Wall off: nothing on, nothing sent.
    const c0 = wall.calls.length;
    assert.strictEqual((await api('POST', '/api/moods/off', {})).body.nothing, true);
    assert.strictEqual(wall.calls.length, c0);
    // Wall sections: the preset, from HA's command and from a screen.
    k = wall.posts().length;
    r = await api('POST', '/api/command', { type: 'mood', data: { wall: 'sections' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(posts(k)(wall), [{ on: true, ps: 3 }]);
    n = await nowOf();
    assert.strictEqual(n.wall, 'sections');
    assert.strictEqual(n.name, 'Wall sections');
    assert.strictEqual(n.on, false, 'no mood is on');
    // A mood over the sections, then Mood off: back to the sections (the new snapshot).
    await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(stateFile().snapshot.ps, 3);
    k = wall.posts().length;
    await api('POST', '/api/moods/off', {});
    assert.strictEqual(wall.state().ps, 3, 'Mood off returns to Wall sections');
    assert.strictEqual((await nowOf()).wall, 'sections', 'and says so');
    // Wall off, a mood, then Mood off: back to off, without selecting a preset (no flash), and says so.
    await api('POST', '/api/moods/look', { wall: 'off' });
    await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(stateFile().snapBase, 'off');
    k = wall.posts().length;
    await api('POST', '/api/moods/off', {});
    assert.ok(!posts(k)(wall).some((b) => b.ps || b.on === true), 'nothing lights on the way back: ' + JSON.stringify(posts(k)(wall)).slice(0, 200));
    assert.strictEqual(wall.state().on, false);
    assert.strictEqual((await nowOf()).wall, 'off');
    // The screens' door.
    k = wall.posts().length;
    r = await scr('POST', '/moods/set', { wall: 'off' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(posts(k)(wall), [{ on: false }]);
    assert.strictEqual(r.body.now.wall, 'off');
    // Refusals: a bad word, or wall with anything else.
    assert.strictEqual((await scr('POST', '/moods/set', { wall: 'on' })).status, 400);
    assert.strictEqual((await scr('POST', '/moods/set', { wall: 'off', id: 'christmas' })).status, 400);
    assert.strictEqual((await api('POST', '/api/command', { type: 'mood', data: { wall: 'off', bri: 40 } })).status, 400);
    assert.strictEqual((await api('POST', '/api/command', { type: 'mood', data: { wall: 'disco' } })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/look', { wall: 'disco' })).status, 400);
    // The one line says it.
    assert.match(hubctl.moodsLine((await api('GET', '/api/moods')).body), /^Moods: none on, the wall turned off \(/);
    await api('POST', '/api/moods/look', { wall: 'sections' });
    assert.match(hubctl.moodsLine((await api('GET', '/api/moods')).body), /^Moods: none on, the wall shows Wall sections \(/);
    await api('POST', '/api/moods/look', { wall: 'off' });
    // The wall look survives a restart.
    await stop(h);
    h = await startHub(dir);
    assert.strictEqual((await nowOf()).wall, 'off');
    // The checks after this one start from a plain "nothing on".
    await stop(h);
    fs.unlinkSync(path.join(dir, 'moods-state.json'));
    h = await startHub(dir);
    assert.strictEqual((await nowOf()).wall, '');
    wall.reset();
  });

  await check('a snapshot survives a hub restart; nothing is sent or started by the restart', async () => {
    wall.reset();
    await api('POST', '/api/moods/set', { id: 'aurora', pair: false });
    const snap = stateFile().snapshot;
    assert.ok(snap && snap.ps === 2);
    await stop(h);
    wall.reset();
    h = await startHub(dir);
    assert.strictEqual(wall.calls.length, 0);
    const n = await nowOf();
    assert.strictEqual(n.id, 'aurora');
    assert.strictEqual(n.path, 'wled-effects');
    assert.strictEqual(timers.list.length, 0, 'no director after a restart');
    const off = await api('POST', '/api/moods/off', {});
    assert.strictEqual(off.status, 200);
    assert.strictEqual(wall.calls[0].method, 'POST', 'no new snapshot: the saved one is put back');
    assert.ok(wall.calls.filter((c) => c.method === 'GET').every((c, i, a) => wall.calls.indexOf(c) > wall.calls.findIndex((x) => x.body && x.body.ps === 2)), 'the only reads wait for the preset');
    assert.deepStrictEqual(wall.posts(), W.restoreBodies(snap, cat.wall));
  });

  await check('brightness: the mood on now changes only bri; another mood keeps it for later; limits', async () => {
    wall.reset();
    await api('POST', '/api/moods/set', { id: 'movie-night', pair: false });
    const k = wall.posts().length;
    const r = await api('POST', '/api/moods/bri', { pct: 40 });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.applied, true);
    assert.deepStrictEqual(posts(k)(wall), [{ bri: Math.round(255 * 40 / 100) }]);
    assert.strictEqual((await nowOf()).bri, 40);
    const later = await api('POST', '/api/moods/bri', { pct: 50, id: 'christmas' });
    assert.strictEqual(later.body.applied, false);
    assert.strictEqual(wall.posts().length, k + 1);
    await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(wall.posts()[wall.posts().length - 1].bri, Math.round(255 * 50 / 100));
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.moods.find((m) => m.id === 'christmas').bri, 50);
    assert.strictEqual((await api('POST', '/api/moods/bri', { pct: 5 })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'christmas', bri: 101 })).status, 400);
    await api('POST', '/api/moods/off', {});
    // No mood on and no id: Warm glow at that brightness (one click lights the wall).
    const st0 = await api('POST', '/api/moods/bri', { pct: 40 });
    assert.strictEqual(st0.status, 200, JSON.stringify(st0.body));
    assert.strictEqual(st0.body.started, 'warm-glow');
    assert.strictEqual(st0.body.applied, true);
    assert.deepStrictEqual([(await nowOf()).id, (await nowOf()).bri], ['warm-glow', 40]);
    assert.strictEqual(hubctl.moodsBriText(st0.body, 40), 'No mood was on, so warm-glow is on at 40%.');
    await api('POST', '/api/moods/off', {});
  });

  await check('Menorah: a given night, and the automatic one from today\'s date (numbers, no clock)', async () => {
    wall.reset();
    const r = await api('POST', '/api/moods/set', { id: 'menorah', night: 5, pair: false });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(wall.posts(), W.compileWled(moodBy('menorah'), baseCtx(null, { briPct: 100, night: 5 })).bodies);
    assert.strictEqual((await nowOf()).night, 5);
    await api('POST', '/api/moods/set', { id: 'menorah', pair: false });
    assert.strictEqual((await nowOf()).night, 5, 'Menorah on again with no night keeps the night picked today');
    await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    await api('POST', '/api/moods/set', { id: 'menorah', pair: false });
    assert.strictEqual((await nowOf()).night, 5, 'a night picked today stays all day, through another mood');
    todayNow = { y: 2026, m: 12, d: 7 };
    await api('POST', '/api/moods/set', { id: 'menorah', pair: false });
    assert.strictEqual((await nowOf()).night, 4, 'the next day: tonight\'s night, never yesterday\'s pick');
    assert.deepStrictEqual(wall.posts()[wall.posts().length - 1], W.compileWled(moodBy('menorah'), baseCtx(null, { date: todayNow, briPct: 100, night: 4 })).bodies[0]);
    todayNow = TODAY;
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'christmas', night: 2 })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'menorah', night: 9 })).status, 400);
    await api('POST', '/api/moods/off', {});
  });

  await check('lamp and bars: a mood sets its look (own or ref), Off clears it, music lights win and are never switched on', async () => {
    wall.reset();
    const r = await api('POST', '/api/moods/set', { id: 'christmas', pair: true });
    assert.strictEqual(r.body.govee, 'set');
    let ls = await lightsSt();
    assert.strictEqual(ls.settings.look, 'mood-christmas');
    assert.strictEqual(ls.settings.on, false);
    assert.ok(!ls.looks.some((l) => /^mood-/.test(l.id)), 'never in the presets list');
    const eng = await api('POST', '/api/lights/engine', { state: 'off', events: [] });
    assert.strictEqual(eng.body.look.id, 'mood-christmas', 'the engine gets the look itself');
    assert.deepStrictEqual(eng.body.look.bars, moodBy('christmas').govee.look.bars);
    const looks = (await scr('GET', '/live/state')).body.resources.lightlooks.data.looks;
    assert.ok(looks.length > 0 && !looks.some((l) => /^mood-/.test(l.id)), 'never in lightlooks');
    await api('POST', '/api/moods/set', { id: 'rainforest' });
    assert.strictEqual((await lightsSt()).settings.look, 'rainforest');
    await api('POST', '/api/moods/off', {});
    assert.strictEqual((await lightsSt()).settings.look, '', 'Off clears the look it set');
    // A look picked by hand after the mood is left alone by Off.
    await api('POST', '/api/moods/set', { id: 'christmas' });
    await api('POST', '/api/lights', { look: 'octane' });
    await api('POST', '/api/moods/off', {});
    assert.strictEqual((await lightsSt()).settings.look, 'octane');
    // Music lights on: skipped, reported, still on.
    await api('POST', '/api/lights', { on: true });
    const m = await api('POST', '/api/moods/set', { id: 'aurora' });
    assert.strictEqual(m.body.govee, 'music');
    assert.strictEqual((await nowOf()).pair, true);
    ls = await lightsSt();
    assert.strictEqual(ls.settings.on, true);
    await api('POST', '/api/lights', { on: false });
    // pair: false is remembered and leaves the lights alone.
    await api('POST', '/api/lights', { look: 'off' });
    const p = await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(p.body.govee, 'off');
    assert.strictEqual((await lightsSt()).settings.look, '');
    assert.strictEqual((await nowOf()).pair, false);
    await api('POST', '/api/moods/set', { id: 'aurora' });
    assert.strictEqual((await lightsSt()).settings.look, '', 'still unpaired');
    await api('POST', '/api/moods/set', { id: 'aurora', pair: true });
    assert.strictEqual((await lightsSt()).settings.look, 'mood-aurora');
    await api('POST', '/api/moods/off', {});
    assert.strictEqual((await lightsSt()).settings.on, false, 'Moods never switches music lights on');
  });

  await check('store: extraLooks are found by id, left out of lookList and screenData (pi/lights/store.js)', () => {
    const d = tmpDir();
    const extra = [{ id: 'mood-x', name: 'X', lamp: { brightness: 10, color: [1, 2, 3] }, bars: { brightness: 10, color: [1, 2, 3] } }];
    const s = storeLib.createStore({ dataDir: d, extraLooks: () => extra });
    assert.strictEqual(s.lookById('mood-x').id, 'mood-x');
    assert.ok(!s.status().looks.some((l) => l.id === 'mood-x'));
    assert.ok(!s.screenData().looks.some((l) => l.id === 'mood-x'));
    s.change({ look: 'mood-x' });
    assert.strictEqual(s.settings().look, 'mood-x');
    assert.strictEqual(s.engineReport({ state: 'off' }).look.id, 'mood-x');
    const plain = storeLib.createStore({ dataDir: tmpDir() });
    assert.throws(() => plain.change({ look: 'mood-x' }), /no preset/);
  });

  await check('director: automatic thunder at seeded random gaps on the hub\'s timers; an outside cue pauses it 5 minutes', async () => {
    wall.reset();
    timers.clear();
    rng = F.mulberry32(11);
    const twin = F.mulberry32(11);
    const gap = () => Math.max(1000, Math.round((20 + twin() * 55) * 1000));
    const r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual(r.body.engine.ok, true);
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    assert.strictEqual(fake.calls.filter((c) => c.fn === 'start').pop().id, 'rainforest-storm');
    fake.calls.length = 0;
    assert.strictEqual(timers.list.length, 1);
    assert.strictEqual(timers.list[0].ms, gap());
    timers.run();
    await sleep(20);
    assert.deepStrictEqual(fake.calls, [{ fn: 'event', name: 'thunder', n: 1 }]);
    assert.strictEqual(timers.list.length, 1);
    assert.strictEqual(timers.list[0].ms, gap());
    // An outside cue goes to the renderer and pauses the automatic ones.
    const ev = await api('POST', '/api/moods/event', { name: 'thunder', n: 3 });
    assert.strictEqual(ev.body.to, 'renderer');
    assert.deepStrictEqual(fake.calls.filter((c) => c.fn === 'event').pop(), { fn: 'event', name: 'thunder', n: 3 });
    timers.run();
    await sleep(20);
    assert.strictEqual(fake.calls.filter((c) => c.fn === 'event').length, 2, 'paused: nothing fired');
    assert.strictEqual(timers.list.length, 1);
    gap();
    clock += ctl.PAUSE_MS + 1;
    timers.run();
    await sleep(20);
    assert.strictEqual(fake.calls.filter((c) => c.fn === 'event').length, 3, 'fires again after 5 minutes');
    assert.strictEqual((await api('POST', '/api/moods/event', { name: 'thunder', n: 7 })).status, 400);
    assert.strictEqual(wall.posts().length, 2, 'only the underlay went to WLED: { ps: 2 } and the brightness');
  });

  await check('renderer exit marks the mood as the effects form; set and off stop the renderer and the director', async () => {
    fake.crash();
    assert.strictEqual((await nowOf()).path, 'wled-effects');
    assert.strictEqual(logs.filter((l) => l.indexOf(E.EXIT_LINE) >= 0).length, 1);
    await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    const stops = fake.calls.filter((c) => c.fn === 'stop').length;
    await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(fake.calls.filter((c) => c.fn === 'stop').length, stops + 1);
    assert.strictEqual(timers.list.length, 0, 'no automatic thunder for christmas');
    await api('POST', '/api/moods/off', {});
  });

  await check('engine start refused: the wall plays the effects form and the reply says so; events then go to WLED', async () => {
    wall.reset();
    timers.clear();
    refuse = true;
    const r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    refuse = false;
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.engine, { ok: false, why: 'test refusal' });
    assert.match(r.body.message, /effects form/);
    assert.strictEqual((await nowOf()).path, 'wled-effects');
    assert.ok(logs.some((l) => /moods: renderer refused/.test(l)));
    // Thunder now dims the Drums segment in WLED, and comes back on the timer.
    const k = wall.posts().length;
    const ev = await api('POST', '/api/moods/event', { name: 'thunder' });
    assert.strictEqual(ev.body.to, 'wall');
    const down = wall.posts()[k];
    assert.strictEqual(down.tt, 3);
    assert.deepStrictEqual(down.seg.map((s) => s.id), [1]);
    assert.ok(down.seg[0].bri < 255);
    const up = timers.list.find((t) => t.ms === ev.body.holdMs);
    assert.ok(up, 'the end of the dim waits on the hub\'s timer');
    timers.list.splice(timers.list.indexOf(up), 1);
    up.fn();
    await sleep(20);
    assert.deepStrictEqual(wall.posts()[k + 1], { tt: 9, seg: [{ id: 1, bri: 255 }] });
    assert.strictEqual((await api('POST', '/api/moods/event', { name: 'thunder', dry: true })).body.plan.wled.length, 2);
    await api('POST', '/api/moods/off', {});
    assert.strictEqual((await api('POST', '/api/moods/event', { name: 'thunder' })).status, 409, 'no mood on');
  });

  await check('the wall not answering: 502, nothing remembered, the resource says error; a refusal says so', async () => {
    wall.reset();
    wall.mode('down');
    const r = await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(r.status, 502);
    assert.strictEqual(r.body.result, 'failed');
    assert.match(r.body.error, /did not answer/);
    assert.strictEqual((await nowOf()).id, 'off');
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.state, 'error');
    wall.mode('failAfter:0');
    const ref = await api('POST', '/api/moods/set', { id: 'christmas', pair: false });
    assert.strictEqual(ref.status, 502);
    assert.match(ref.body.error, /refused/);
    wall.mode('ok');
    const ok = await api('POST', '/api/moods/set', { id: 'menorah', night: 8, pair: false });
    assert.strictEqual(ok.body.result, 'ok');
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.state, 'ok');
    await api('POST', '/api/moods/off', {});
  });

  await check('probe: read-only GETs, counts and mismatches; moved and missing effects change what is sent', async () => {
    wall.reset();
    wall.effects((n) => {
      const tf = n.indexOf('Twinklefox');
      n[tf] = n[tf + 1];
      n[tf + 1] = 'Twinklefox';
      n[n.indexOf('Puddlepeak')] = 'Something else';
      return n;
    });
    const r = await api('POST', '/api/moods/probe', {});
    assert.strictEqual(r.status, 200);
    assert.ok(wall.calls.every((c) => c.method === 'GET'));
    assert.deepStrictEqual(wall.calls.map((c) => c.path), ctl.PROBE_PATHS);
    assert.strictEqual(r.body.read, 5);
    assert.ok(r.body.mismatches.indexOf('effect "Twinklefox" is number 81 here, not 80') >= 0, r.body.mismatches.join(' | '));
    assert.ok(r.body.mismatches.indexOf('effect "Puddlepeak" is missing') >= 0);
    assert.strictEqual(r.body.mic, false);
    assert.strictEqual(r.body.ledMa, 55);
    assert.strictEqual(r.body.realtime, true);
    assert.strictEqual(r.body.counts.segments, 3);
    assert.strictEqual(r.body.gamma, 2.8);
    assert.deepStrictEqual(r.body.notes, []);
    assert.ok(!r.body.mismatches.some((x) => /gamma/.test(x)));
    const dry = (await api('POST', '/api/moods/set', { id: 'rainforest-night', dry: true })).body.plan.wled[0].body;
    assert.ok(dry.seg.some((s) => s.fx === 81) && !dry.seg.some((s) => s.fx === 80), 'Twinklefox by name');
    const storm = (await api('POST', '/api/moods/set', { id: 'santa', dry: true })).body.plan.wled[0].body;
    assert.ok(!storm.seg.some((s) => s.fx === 144), 'no missing mic effect is sent');
    const st = (await api('GET', '/api/moods')).body.probe;
    assert.strictEqual(st.effects, 190);
    assert.ok(hubctl.moodsProbeLines(r.body)[0].indexOf('Read 5 of 5') === 0);
    wall.reset();
  });

  await check('tune and the wall map fix (Pi-only, data/moods-wall.json)', async () => {
    const t = await api('POST', '/api/moods/tune', { id: 'rainforest', cycleSeconds: 65.5, spans: 2 });
    assert.strictEqual(t.status, 200);
    assert.ok(t.body.args.join(' ').indexOf('--cycle 65.5 --spans 2') >= 0);
    assert.deepStrictEqual(stateFile().tune.rainforest, { cycleSeconds: 65.5, spans: 2 });
    const f = (await api('POST', '/api/moods/set', { id: 'rainforest', dry: true })).body.plan.engine.args;
    assert.ok(f.join(' ').indexOf('--cycle 65.5 --spans 2') >= 0);
    assert.strictEqual((await api('POST', '/api/moods/tune', { id: 'santa', spans: 2 })).status, 400, 'only Pi-drawn moods');
    assert.strictEqual((await api('POST', '/api/moods/tune', { id: 'rainforest', gamma: 9 })).status, 400);
    await api('POST', '/api/moods/tune', { id: 'rainforest', cycleSeconds: null, spans: null });
    assert.strictEqual(stateFile().tune.rainforest, undefined);
    const w = await api('POST', '/api/moods/wall', { override: { zones: { vase1: { r: [[9, 15]], sure: true } } } });
    assert.strictEqual(w.status, 200);
    assert.ok(fs.existsSync(path.join(dir, 'moods-wall.json')));
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.wall.zones.vase1.sure, true);
    assert.strictEqual((await api('POST', '/api/moods/wall', { override: { leds: 200 } })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/wall', { override: { zones: { vase1: { r: [[150, 170]], sure: true } } } })).status, 400);
    const back = await api('POST', '/api/moods/wall', { override: null });
    assert.strictEqual(back.body.override, false);
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.moods.data.wall.zones.vase1.sure, false);
  });

  await check('screen door POST /moods/set: saved ids only, never a dry run, other sites refused, rate limited', async () => {
    wall.reset();
    clock += 10000;
    const pre = await request(h.port, 'OPTIONS', '/moods/set', { headers: { Origin: ORIGIN } });
    assert.strictEqual(pre.status, 204);
    assert.match(pre.headers['access-control-allow-methods'], /POST/);
    const ok = await scr('POST', '/moods/set', { id: 'christmas', pair: false, dry: true });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.result, 'ok');
    assert.strictEqual(ok.body.now.id, 'christmas');
    assert.ok(wall.posts().length > 0, 'a screen never gets a dry run');
    clock += 10000;
    assert.strictEqual((await scr('POST', '/moods/set', { id: 'check' })).status, 400, 'the hidden check mood is not for screens');
    assert.strictEqual((await scr('POST', '/moods/set', { id: 'nope' })).status, 400);
    assert.strictEqual((await scr('POST', '/moods/set', { id: 'christmas' }, { Origin: 'https://evil.example' })).status, 403);
    assert.strictEqual((await scr('GET', '/moods/set')).status, 405);
    clock += 10000;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await scr('POST', '/moods/set', { id: 'nope' })).status);
    assert.deepStrictEqual(codes, [400, 400, 400, 429]);
    assert.ok(logs.some((l) => /moods: a screen sent commands too fast/.test(l)));
    clock += 10000;
    const off = await scr('POST', '/moods/set', { off: true });
    assert.strictEqual(off.body.result, 'ok');
    assert.strictEqual(off.body.now.id, 'off');
    wall.mode('down');
    clock += 10000;
    assert.strictEqual((await scr('POST', '/moods/set', { id: 'christmas' })).status, 502);
    wall.mode('ok');
  });

  await check('POST /api/command type mood: handled on the Pi (id, off, bri, event); never sent to screens', async () => {
    wall.reset();
    assert.deepStrictEqual(hubServer.normalizeCommand({ type: 'mood', data: { id: 'christmas', pair: false } }), { type: 'mood', data: { id: 'christmas', pair: false } });
    assert.deepStrictEqual(hubServer.normalizeCommand({ type: 'mood', data: { event: 'thunder' } }).data, { event: 'thunder' });
    assert.deepStrictEqual(hubServer.normalizeCommand({ type: 'mood', data: { bri: 60 } }).data, { bri: 60 });
    ['{}', '{"id":"Christmas"}', '{"bri":5}', '{"id":"off","bri":40}', '{"id":"x","event":"thunder"}', '{"n":2}', '{"id":"x","color":"red"}']
      .forEach((d) => assert.throws(() => hubServer.normalizeCommand({ type: 'mood', data: JSON.parse(d) }), (e) => e.status === 400, d));
    const cmd = (data) => api('POST', '/api/command', { type: 'mood', data });
    const a = await cmd({ id: 'christmas', pair: false });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    assert.strictEqual(a.body.result, 'ok');
    assert.strictEqual(a.body.delivered, undefined);
    assert.strictEqual((await nowOf()).id, 'christmas');
    const b = await cmd({ bri: 60 });
    assert.strictEqual(b.body.applied, true);
    assert.strictEqual((await nowOf()).bri, 60);
    assert.strictEqual((await cmd({ event: 'thunder' })).status, 400, 'christmas has no thunder');
    assert.strictEqual((await cmd({ id: 'nope' })).status, 400);
    const o = await cmd({ id: 'off' });
    assert.strictEqual(o.body.result, 'ok');
    assert.strictEqual((await nowOf()).id, 'off');
    assert.ok(logs.some((l) => /control POST \/api\/command -> 200 mood, ok/.test(l)));
  });

  await check('./hub moods: the one line, list, texts, and a non-zero exit when a command fails (./hub ambiance too)', async () => {
    assert.ok(hubctl.WIDGETS.indexOf('moods') >= 0);
    assert.deepStrictEqual(hubServer.normalizeCommand({ type: 'show', data: { widget: 'moods' } }).data.widget, 'moods');
    const st = (await api('GET', '/api/moods')).body;
    assert.strictEqual(hubctl.moodsLine(st), 'Moods: off, the wall as it was (' + VISIBLE_N + ' moods). Pi-drawn engine: fake, idle.');
    assert.strictEqual(hubctl.moodsLine({ now: { id: 'off' }, configured: false, moods: [] }), 'Moods: not set up (add WLED_URL to pi/.env, then restart the hub).');
    assert.strictEqual(hubctl.moodsLine(null), 'This server does not know Moods yet (it needs an update): run git pull, then restart the hub (hubup).');
    const lines = hubctl.moodsListLines(st.moods);
    assert.strictEqual(lines[0], VISIBLE_N + ' moods (id, name, group, brightness, tags):');
    assert.ok(lines.some((l) => l === '  menorah  Menorah  (wall, 100%, approx, night 1-8)'), lines.join('\n'));
    const run = (args) => new Promise((resolve) => {
      execFile(process.execPath, [path.join(__dirname, 'hubctl.js')].concat(args), {
        env: Object.assign({}, process.env, { HUB_URL: 'http://127.0.0.1:' + h.port, HUB_TOKEN: TOKEN, HUB_WAIT_TRIES: '0' })
      }, (e, out) => resolve({ code: e ? e.code : 0, out: String(out) }));
    });
    let r = await run(['moods']);
    assert.strictEqual(r.code, 0);
    assert.match(r.out, /^Moods: off/);
    r = await run(['ambiance', 'set', 'christmas', '--no-pair']);
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(r.out, 'Christmas is on (effects form; lamp and bars left alone).\n');
    r = await run(['moods', 'set', 'christmas', '--dry-run']);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /^Dry run, nothing sent: 1 change for the wall/);
    assert.ok(JSON.parse(r.out.split('\n').slice(1).join('\n')).wled.length === 1);
    r = await run(['moods', 'bri', '40']);
    assert.strictEqual(r.out, 'Brightness 40%.\n');
    r = await run(['moods', 'set', 'nope']);
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /The server said no: there is no mood with that id/);
    r = await run(['moods', 'event', 'thunder']);
    assert.strictEqual(r.code, 1, 'christmas has no thunder');
    wall.mode('down');
    r = await run(['moods', 'off']);
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /did not answer/);
    wall.mode('ok');
    r = await run(['moods', 'off']);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.out, 'The wall is back to how it was.\n');
    r = await run(['moods', 'frobnicate']);
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /^Use one of: moods/);
  });

  await check('mailbox: moods.status, list, set (dry and real), bri, event, probe, tune, wall, off', async () => {
    wall.reset();
    const mail = async (cmd, args) => {
      const env = mailbox.checkEnvelope('md-test-1', Buffer.from(JSON.stringify({ id: 'md-test-1', created: new Date().toISOString(), cmd, args })), Date.now());
      try {
        return await mailbox.COMMANDS[env.cmd].run(env.args, { call: async (m, r, b) => { const x = await h.api(m, r, b); if (!x.body.ok) { const e = new Error('The server said no: ' + x.body.error + '.'); e.serverSaidNo = true; throw e; } return x.body; } });
      } catch (e) { return { ok: false, message: e.message }; }
    };
    ['moods.status', 'moods.list', 'moods.set', 'moods.off', 'moods.bri', 'moods.night', 'moods.event', 'moods.probe', 'moods.tune', 'moods.wall']
      .forEach((c) => assert.ok(mailbox.COMMANDS[c], c));
    assert.match((await mail('moods.status')).message, /^Moods: off/);
    assert.match((await mail('moods.list')).message, new RegExp('^' + VISIBLE_N + ' moods'));
    const d = await mail('moods.set', { id: 'christmas', dry: true });
    assert.strictEqual(d.data.dry, true);
    assert.strictEqual(wall.calls.length, 0);
    const s = await mail('moods.set', { id: 'christmas', pair: false });
    assert.strictEqual(s.message, 'Christmas is on (effects form; lamp and bars left alone).');
    assert.strictEqual(s.data.result, 'ok');
    assert.strictEqual((await mail('moods.bri', { pct: 60 })).message, 'Brightness 60%.');
    assert.strictEqual((await mail('moods.event', { name: 'thunder' })).ok, false);
    assert.match((await mail('moods.probe')).message, /^Read 5 of 5/);
    assert.match((await mail('moods.tune', { id: 'rainforest', spans: 2 })).message, /^Saved for rainforest: spans 2/);
    assert.match((await mail('moods.tune', { id: 'rainforest', spans: null })).message, /^Back to the defaults/);
    assert.match((await mail('moods.wall', { override: { power: { ledMa: 50 } } })).message, /^Wall map fix saved/);
    assert.match((await mail('moods.wall', { override: null })).message, /^Wall map fix removed/);
    assert.strictEqual((await mail('moods.off')).message, 'The wall is back to how it was.');
    assert.throws(() => mailbox.checkEnvelope('md-test-2', Buffer.from(JSON.stringify({ id: 'md-test-2', created: new Date().toISOString(), cmd: 'moods.set', args: { id: 'x', color: 'red' } })), Date.now()), /does not take/);
    assert.throws(() => mailbox.checkEnvelope('md-test-3', Buffer.from(JSON.stringify({ id: 'md-test-3', created: new Date().toISOString(), cmd: 'moods.bri', args: { pct: 5 } })), Date.now()), /10 to 100/);
  });

  await check('halo picks are gone: a saved pick is ignored and dropped, every door refuses one', async () => {
    await api('POST', '/api/moods/off', {});
    await stop(h);
    // A state file from before (halo picks saved for all three paintings).
    const old = stateFile();
    old.halos = { guitar: 'h-comet', drum: 'dark', mic: 'h-ocean' };
    fs.writeFileSync(path.join(dir, 'moods-state.json'), JSON.stringify(old));
    h = await startHub(dir);
    wall.reset();
    const r = await api('POST', '/api/moods/set', { id: 'dinner-party', pair: false });
    assert.strictEqual(r.body.result, 'ok');
    const m = moodBy('dinner-party');
    assert.deepStrictEqual(wall.posts(), W.compileWled(m, baseCtx(m, { briPct: m.bri })).bodies, 'the mood exactly as it is, no saved halo pick');
    assert.ok(!('halos' in stateFile()), 'the saved picks are dropped at the next save');
    const st = (await api('GET', '/api/moods')).body;
    assert.ok(!('halos' in st) && !('haloDesigns' in st));
    assert.strictEqual((await api('POST', '/api/moods/halo', { guitar: 'h-comet' })).status, 404);
    const c = await api('POST', '/api/command', { type: 'mood', data: { halo: { guitar: 'h-comet' } } });
    assert.strictEqual(c.status, 400);
    assert.match(c.body.error, /halo picks were removed/);
    const sc = await scr('POST', '/moods/set', { halo: { mic: 'h-ocean' } });
    assert.strictEqual(sc.status, 400);
    assert.ok(!mailbox.COMMANDS['moods.halo'] && !mailbox.COMMANDS['moods.halos']);
    assert.throws(() => mailbox.checkEnvelope('md-halo-1', Buffer.from(JSON.stringify({ id: 'md-halo-1', created: new Date().toISOString(), cmd: 'moods.halo', args: { guitar: 'h-comet' } })), Date.now()), /unknown command/);
    await api('POST', '/api/moods/off', {});
  });

  await check('hub close() stops the renderer', async () => {
    wall.reset();
    await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    const stops = fake.calls.filter((c) => c.fn === 'stop').length;
    await stop(h);
    assert.strictEqual(fake.calls.filter((c) => c.fn === 'stop').length, stops + 1);
    h = await startHub(dir);
    assert.strictEqual((await nowOf()).path, 'wled-effects');
    await api('POST', '/api/moods/off', {});
  });

  await check('MOODS_DRY=1: every call answers as a dry run and nothing reaches the wall', async () => {
    const d2 = tmpDir();
    const hd = await startHub(d2, { env: { MOODS_DRY: '1' } });
    wall.reset();
    const a = (m, p, b) => request(hd.port, m, p, { token: TOKEN, body: b });
    const s = await a('POST', '/api/moods/set', { id: 'christmas' });
    assert.strictEqual(s.body.dry, true);
    assert.strictEqual((await a('POST', '/api/moods/off', {})).body.dry, true);
    assert.strictEqual((await a('POST', '/api/moods/probe', {})).body.dry, true);
    assert.strictEqual((await a('GET', '/api/moods')).body.dry, true);
    assert.strictEqual((await a('GET', '/api/moods/now')).body.id, 'off');
    const t = await a('POST', '/api/moods/tune', { id: 'rainforest', spans: 2 });
    assert.strictEqual(t.body.dry, true);
    assert.ok(t.body.args.join(' ').indexOf('--spans 2') >= 0);
    assert.ok(!fs.existsSync(path.join(d2, 'moods-state.json')) || !(JSON.parse(fs.readFileSync(path.join(d2, 'moods-state.json'), 'utf8')).tune || {}).rainforest, 'tune not saved');
    const wl = await a('POST', '/api/moods/wall', { override: { zones: { vase1: { r: [[9, 15]], sure: true } } } });
    assert.strictEqual(wl.body.dry, true);
    assert.ok(!fs.existsSync(path.join(d2, 'moods-wall.json')), 'wall fix not written');
    assert.strictEqual((await a('POST', '/api/moods/wall', { override: null })).body.dry, true);
    assert.strictEqual(wall.calls.length, 0);
    await stop(hd);
  });

  await check('not set up: no WLED_URL answers 409 and the resource says notset; a bad one says so', async () => {
    const hn = await startHub(tmpDir(), { env: { WLED_URL: '' } });
    const a = (m, p, b) => request(hn.port, m, p, { token: TOKEN, body: b });
    assert.strictEqual((await a('POST', '/api/moods/set', { id: 'christmas' })).status, 409);
    const live = (await request(hn.port, 'GET', '/live/state')).body.resources.moods.data;
    assert.strictEqual(live.state, 'notset');
    assert.strictEqual(live.problem, 'nowled');
    assert.strictEqual(live.moods.length, VISIBLE_N, 'the drawing still has its moods');
    await stop(hn);
    const c = ctl.configFromEnv({ WLED_URL: 'ftp://nope', MOODS_ENGINE: 'Forest', MOODS_ENGINE_PORT: '5000', MOODS_DRY: '1' });
    assert.deepStrictEqual(c, { wledUrl: '', wledProblem: 'badurl', engine: 'forest', enginePort: 5000, dry: true });
    assert.strictEqual(ctl.configFromEnv({}).engine, 'none');
    assert.strictEqual(ctl.cleanResource({ rev: 4, data: { nonsense: 1 } }).data.state, 'notset');
  });

  await check('stale: Ambience\'s wall read differing from what was set marks it, only after a new read (controller)', async () => {
    wall.reset();
    let seen = { reachable: true, on: true, bri: 40 };
    let pushed = null;
    const c = ctl.createController({
      env: { WLED_URL: wall.url }, dataDir: tmpDir(), engine: E.createFakeEngine(), timers, rng: F.mulberry32(3), now: () => clock, today: () => TODAY, presetSettleMs: 0, presetPollMs: 1,
      wledSeen: () => seen, put: (d) => { pushed = d; }
    });
    assert.strictEqual(c.start().now.id, 'off');
    assert.strictEqual(pushed, null, 'start pushes nothing');
    await c.set('christmas', { bri: 60, pair: false });
    assert.strictEqual(pushed.now.stale, false, 'the old read does not count');
    seen = { reachable: true, on: true, bri: 153 };
    c.refresh();
    assert.strictEqual(pushed.now.stale, false, 'matches');
    seen = { reachable: true, on: true, bri: 90 };
    c.refresh();
    assert.strictEqual(pushed.now.stale, true, 'brightness changed elsewhere');
    seen = { reachable: true, on: false, bri: 153 };
    c.refresh();
    assert.strictEqual(pushed.now.stale, true, 'switched off elsewhere');
    seen = { reachable: false, on: false, bri: 0 };
    c.refresh();
    assert.strictEqual(pushed.now.stale, false, 'not answering is not stale');
    assert.strictEqual(c.nowFlat().stale, false);
    await c.off({});
    assert.strictEqual(wall.calls.filter((x) => x.method === 'GET').length, 2, 'the snapshot, and one read for the restored preset');
    await c.close();
  });

  /* ---------- review fixes (WP8) ---------- */

  const FAKE_URL = 'http://plant-wall.test';
  // A pretend wall in memory (no socket): records every call; answers GETs.
  function fakeWled(o) {
    const x = o || {};
    const st = { on: true, bri: 128, ps: 2, seg: mockWall.LIVE.map((s) => Object.assign({ on: true, bri: 255 }, s)) };
    const posts = [];
    const calls = [];
    const ok = (json) => Promise.resolve({ status: 200, json });
    const fw = { posts, calls, st, release: null, failNext: 0 };
    fw.request = (method, url, body) => {
      const p = url.slice(FAKE_URL.length);
      calls.push({ method, path: p, body });
      if (method === 'POST' && fw.failNext > 0) { fw.failNext -= 1; return Promise.resolve({ status: 500, json: null }); }
      if (method === 'POST') {
        posts.push(body);
        if (Number.isInteger(body.ps)) st.ps = body.ps;
        if (Array.isArray(body.seg) && body.seg.length) st.ps = -1;
        if (typeof body.bri === 'number') st.bri = body.bri;
        return ok({ success: true });
      }
      if (p === '/json/state' && x.hang && !fw.released) return new Promise((resolve) => { fw.release = () => { fw.released = true; resolve({ status: 200, json: copy(st) }); }; });
      if (p === '/json/state') return ok(copy(st));
      if (p === '/json/cfg') return ok(x.cfg || { hw: { led: { maxpwr: 1000, ledma: 55 } }, light: { gc: { col: 2.8 } }, if: { live: { en: true } } });
      if (p === '/json/info') return ok({ ver: '16.0.1', leds: { count: 164 } });
      return Promise.resolve({ status: 404, json: null });
    };
    return fw;
  }
  const fakeCtl = (fw, extra) => ctl.createController(Object.assign({
    env: { WLED_URL: FAKE_URL }, dataDir: tmpDir(), engine: E.createFakeEngine(), timers: fakeTimers(), rng: F.mulberry32(5),
    now: () => clock, today: () => TODAY, request: fw.request, presetSettleMs: 0, presetPollMs: 1, log: (l) => logs.push(String(l))
  }, extra || {}));

  await check('brightness never tops the power budget: every mood set and dimmed at 10, 50 and 100%; the hidden check mood takes none', async () => {
    const fw = fakeWled();
    const c = fakeCtl(fw);
    c.start();
    const budget = cat.wall.power.budgetMa;
    const ctxFor = (m) => baseCtx(m, { presetBri: 128 }); // the wall's brightness when the snapshot was taken
    let n = 0;
    for (const m of C.visibleMoods(cat.catalog)) {
      for (const pct of [10, 50, 100]) {
        const k = fw.posts.length;
        await c.set(m.id, { bri: pct, pair: false });
        const setBodies = fw.posts.slice(k);
        assert.ok(W.budgetMa(setBodies, ctxFor(m)) <= budget + 0.5, m.id + ' set at ' + pct + '%');
        for (const p2 of [10, 50, 100]) {
          const j = fw.posts.length;
          const r = await c.bri(p2);
          assert.strictEqual(r.applied, true);
          const sent = fw.posts.slice(j);
          assert.deepStrictEqual(sent.map((b) => Object.keys(b)), [['bri']], m.id + ': only the master brightness');
          const ma = W.budgetMa(setBodies.concat(sent), ctxFor(m));
          assert.ok(ma <= budget + 0.5, m.id + ' set ' + pct + '%, then ' + p2 + '%: ' + Math.round(ma) + ' mA');
          n++;
        }
      }
    }
    assert.strictEqual(n, VISIBLE_N * 9);
    await c.set('check', { pair: false });
    assert.ok(W.budgetMa(fw.posts.slice(-1), baseCtx()) <= budget + 0.5);
    const k = fw.posts.length;
    for (const p of [10, 50, 100]) {
      await assert.rejects(c.bri(p), (e) => e.status === 400 && /no brightness control/.test(e.message));
      await assert.rejects(c.bri(p, 'check'), (e) => e.status === 400);
    }
    assert.strictEqual(fw.posts.length, k, 'nothing sent for the check mood');
    await c.close();
  });

  await check('probe: a low bulb current never loosens the budget; the colour gamma is read, compared and its assumption stated', async () => {
    const fw = fakeWled({ cfg: { hw: { led: { maxpwr: 1000, ledma: 30 } }, light: { gc: { bri: 1, col: 2.2, val: 2.2 } }, if: { live: { en: true } } } });
    const c = fakeCtl(fw);
    const r = await c.probe({});
    assert.strictEqual(r.ledMa, 30);
    assert.strictEqual(r.budgetLedMa, 55);
    assert.ok(r.mismatches.some((x) => /bulb current is 30 mA.*budget keeps 55/.test(x)), r.mismatches.join(' | '));
    assert.strictEqual(r.gamma, 2.2);
    assert.ok(r.mismatches.indexOf('the colour gamma is 2.2, the power estimate assumes 2.8') >= 0, r.mismatches.join(' | '));
    assert.deepStrictEqual(r.notes, []);
    const plan = (await c.set('christmas', { dry: true })).plan;
    assert.deepStrictEqual(plan.budget, W.compileWled(moodBy('christmas'), baseCtx(null, { briPct: 100 })).budget, 'budgeted at the map\'s 55 mA');
    assert.ok(hubctl.moodsProbeLines(r)[0].indexOf('colour gamma 2.2') > 0);
    const cases = [[{ hw: {} }, null], [{ light: { gc: { col: true, val: 2.8 } } }, 2.8], [{ light: { gc: { col: 1 } } }, 1], [{ light: { gc: { col: 2.8 } } }, 2.8]];
    for (const [cfg, want] of cases) {
      const f2 = fakeWled({ cfg });
      const r2 = await fakeCtl(f2).probe({});
      assert.strictEqual(r2.gamma, want, JSON.stringify(cfg));
      const gm = r2.mismatches.filter((x) => /gamma/.test(x));
      if (want === null) {
        assert.ok(/colour gamma not read: 2.8/.test(r2.notes[0]), JSON.stringify(r2.notes));
        assert.ok(hubctl.moodsProbeLines(r2).some((l) => /^Note: colour gamma not read/.test(l)));
      } else if (want === 1) assert.deepStrictEqual(gm, ['the colour gamma is off, the power estimate assumes 2.8']);
      else assert.deepStrictEqual(gm, []);
    }
    await c.close();
  });

  await check('Menorah from a screen: tonight\'s night (2026-12-07 = night 4), a stepped night kept by brightness and pairing, list follows the day', async () => {
    let day = { y: 2026, m: 12, d: 7 };
    const fw = fakeWled();
    const c = fakeCtl(fw, { today: () => day });
    c.start();
    const menorahIn = () => c.resource().moods.find((m) => m.id === 'menorah');
    assert.strictEqual(menorahIn().param.night.tonight, 4);
    let a = await c.screenSet({ id: 'menorah' });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    assert.strictEqual(c.nowFlat().night, 4);
    assert.deepStrictEqual(fw.posts.slice(-1), W.compileWled(moodBy('menorah'), baseCtx(null, { date: day, briPct: 100, night: 4 })).bodies);
    a = await c.screenSet({ id: 'menorah', night: 6, step: true });
    assert.strictEqual(c.nowFlat().night, 6);
    let k = fw.posts.length;
    a = await c.screenSet({ id: 'menorah', bri: 50 });
    assert.strictEqual(a.body.applied, true);
    assert.deepStrictEqual(fw.posts.slice(k), [{ bri: 128 }], 'brightness only: not the mood again');
    assert.strictEqual(c.nowFlat().night, 6);
    k = fw.posts.length;
    a = await c.screenSet({ id: 'menorah', pair: false, step: true });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(fw.posts.length, k, 'pairing only: nothing to the wall');
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 6, 'picked again with no night: the night on now');
    assert.strictEqual(c.nowFlat().bri, 50);
    day = { y: 2026, m: 12, d: 8 };
    assert.strictEqual(menorahIn().param.night.tonight, 5, 'the list is built again for the new day');
    await c.screenSet({ off: true });
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 5);
    day = { y: 2026, m: 12, d: 20 };
    await c.screenSet({ id: 'christmas' });
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 8, 'outside Hanukkah: all eight');
    assert.strictEqual((await c.screenSet({ bri: 40 })).body.applied, true, '{ bri } alone: the mood on now');
    await c.screenSet({ off: true });
    const sb = await c.screenSet({ bri: 40 });
    assert.strictEqual(sb.status, 200, '{ bri } alone with nothing on: Warm glow at 40%');
    assert.strictEqual(c.nowFlat().id, 'warm-glow');
    await c.close();
  });

  await check('Menorah lighting: the shamash first, then tonight\'s candles one by one, newest first, every 4 s on the hub\'s timers; brightness kept; off, another set and close stop it', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    const c = fakeCtl(fw, { timers: tm });
    c.start();
    const mood = moodBy('menorah-lighting');
    const step = (k, x) => W.compileWled(mood, baseCtx(null, Object.assign({ briPct: 100, night: 3, lit: k }, x || {}))).bodies;
    const dry = await c.set('menorah-lighting', { dry: true, pair: false });
    assert.deepStrictEqual(dry.plan.sequence, { stepMs: 4000, steps: 3 });
    assert.deepStrictEqual(dry.plan.wled.map((w) => w.body), step(0));
    assert.deepStrictEqual(dry.plan.checks, []);
    assert.strictEqual(fw.posts.length, 0);
    const r = await c.set('menorah-lighting', { pair: false });
    assert.deepStrictEqual(r.sequence, { stepMs: 4000, steps: 3 });
    assert.deepStrictEqual(fw.posts, step(0), 'the shamash alone first');
    assert.strictEqual(c.nowFlat().night, 3);
    assert.strictEqual(tm.list.length, 1);
    assert.strictEqual(tm.list[0].ms, 4000);
    tm.run();
    await sleep(20);
    assert.deepStrictEqual(fw.posts.slice(-1), step(1), 'candle 1 (the rightmost)');
    const candlesOn = (b) => b.seg.filter((sg) => sg.on !== false && cat.wall.menorah.candles.indexOf(sg.start) >= 0 && sg.stop - sg.start === 1).map((sg) => sg.start);
    assert.deepStrictEqual(candlesOn(step(0)[0]), []);
    assert.deepStrictEqual(candlesOn(fw.posts[fw.posts.length - 1]), [cat.wall.menorah.candles[2]], 'night 3: candle 3 (the newest, leftmost of the three) first');
    assert.strictEqual(c.debug().state.current.lit, 1, 'the step the wall has is kept');
    assert.deepStrictEqual(candlesOn(step(3)[0]).sort(), cat.wall.menorah.candles.slice(0, 3).sort());
    // A brightness change between steps: the next steps keep it.
    await c.bri(50);
    const master = fw.posts[fw.posts.length - 1].bri;
    assert.strictEqual(tm.list.length, 1, 'brightness does not stop the lighting');
    tm.run();
    await sleep(20);
    assert.deepStrictEqual(fw.posts.slice(-1), step(2).map((b) => Object.assign({}, b, { bri: master })));
    tm.run();
    await sleep(20);
    assert.deepStrictEqual(fw.posts.slice(-1), step(3).map((b) => Object.assign({}, b, { bri: master })), 'all three: tonight\'s full Menorah');
    assert.strictEqual(tm.list.length, 0, 'then it holds: no more steps');
    assert.ok(logs.some((l) => l === 'moods: all candles lit'));
    // Another set, off and close stop it before the next candle.
    let k = fw.posts.length;
    await c.set('menorah-lighting', { pair: false, night: 8 });
    assert.deepStrictEqual(fw.posts.slice(k), step(0, { night: 8, briPct: 50 }));
    assert.strictEqual(tm.list.length, 1);
    await c.set('christmas', { pair: false });
    assert.strictEqual(tm.list.length, 0, 'another mood: the lighting stops');
    await c.set('menorah-lighting', { pair: false });
    assert.strictEqual(tm.list.length, 1);
    await c.off();
    assert.strictEqual(tm.list.length, 0, 'off: the lighting stops');
    await c.set('menorah-lighting', { pair: false });
    const h1 = tm.list[0];
    await c.close();
    assert.strictEqual(tm.list.length, 0, 'close: the lighting stops');
    k = fw.posts.length;
    h1.fn();
    await sleep(20);
    assert.strictEqual(fw.posts.length, k, 'a step that fires after close sends nothing');
  });

  await check('Menorah lighting: every step passes the checks and the power budget at 10, 50 and 100%, never faster than 3 s', () => {
    const mood = moodBy('menorah-lighting');
    assert.ok(mood.sequence.stepSeconds >= 3);
    [10, 50, 100].forEach((pct) => [1, 8].forEach((night) => {
      const full = W.compileWled(mood, baseCtx(null, { briPct: pct, night }));
      for (let k = 0; k <= night; k++) {
        const ctx = baseCtx(null, { briPct: pct, night, lit: k });
        const comp = W.compileWled(mood, ctx);
        comp.bodies.forEach((b) => assert.deepStrictEqual(W.checkState(b, cat.wall), [], pct + '% night ' + night + ' step ' + k));
        assert.ok(W.budgetMa(comp.bodies, ctx) <= cat.wall.power.budgetMa + 0.5, pct + '% night ' + night + ' step ' + k + ': within the budget');
        assert.strictEqual(comp.bodies[0].bri, full.bodies[0].bri, 'the same master every step');
      }
    }));
  });

  await check('{ night } alone: the Menorah mood on now (Home Assistant\'s Night buttons, ./hub moods night, the mailbox); refused otherwise', async () => {
    const fw = fakeWled();
    const c = fakeCtl(fw);
    c.start();
    assert.deepStrictEqual(hubServer.normalizeCommand({ type: 'mood', data: { night: 5 } }).data, { night: 5 });
    ['{"night":0}', '{"night":9}', '{"night":2.5}', '{"night":3,"bri":40}', '{"night":3,"pair":true}', '{"night":3,"event":"thunder"}']
      .forEach((d) => assert.throws(() => hubServer.normalizeCommand({ type: 'mood', data: JSON.parse(d) }), (e) => e.status === 400, d));
    let a = await c.command({ night: 5 });
    assert.strictEqual(a.status, 409, 'no mood on');
    await c.set('christmas', { pair: false });
    a = await c.command({ night: 5 });
    assert.strictEqual(a.status, 409, 'a non-Menorah mood is on');
    assert.match(a.body.error, /no Menorah mood is on/);
    assert.strictEqual(c.nowFlat().id, 'christmas');
    await c.set('menorah-silver', { pair: false, bri: 60 });
    let k = fw.posts.length;
    a = await c.command({ night: 5 });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    assert.strictEqual(c.nowFlat().id, 'menorah-silver');
    assert.strictEqual(c.nowFlat().night, 5);
    assert.deepStrictEqual(fw.posts.slice(k), W.compileWled(moodBy('menorah-silver'), baseCtx(null, { briPct: 60, night: 5 })).bodies, 'the mood on now again, its brightness kept');
    assert.strictEqual((await c.command({ night: 9 })).status, 400);
    assert.strictEqual((await c.command({ night: 3, bri: 50 })).status, 400);
    k = fw.posts.length;
    const d = await c.http('POST', '/moods/night', { night: 2, dry: true });
    assert.strictEqual(d.status, 200);
    assert.strictEqual(d.body.dry, true);
    assert.strictEqual(fw.posts.length, k, 'dry: nothing sent');
    assert.strictEqual(c.nowFlat().night, 5);
    assert.strictEqual((await c.http('POST', '/moods/night', { night: 2 })).status, 200);
    assert.strictEqual(c.nowFlat().night, 2);
    assert.strictEqual(hubctl.moodsNightText({ result: 'ok' }, 2), 'Night 2 of Hanukkah on the Menorah.');
    assert.ok(mailbox.COMMANDS['moods.night'], 'mailbox moods.night');
    assert.throws(() => mailbox.checkEnvelope('md-test-n', Buffer.from(JSON.stringify({ id: 'md-test-n', created: new Date().toISOString(), cmd: 'moods.night', args: { night: 9 } })), Date.now()), /1 to 8/);
    await c.off();
    assert.strictEqual((await c.command({ night: 4 })).status, 409, 'off: refused');
    await c.close();
  });

  await check('Menorah\'s night by date: tonight\'s each day; a picked night lasts the civil day (bri, pair, re-tap, the family, a restart), never the next', async () => {
    let day = { y: 2026, m: 12, d: 4 };
    const fw = fakeWled();
    const dataDir = tmpDir();
    let c = fakeCtl(fw, { today: () => day, dataDir });
    c.start();
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 1, '12-04: night 1');
    day = { y: 2026, m: 12, d: 5 };
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 2, '12-05: night 2, not yesterday\'s computed night');
    await c.screenSet({ id: 'menorah', night: 6, step: true });
    assert.strictEqual(c.nowFlat().night, 6);
    assert.deepStrictEqual(c.debug().state.nightPicked, { n: 6, date: '2026-12-05', key: 'menorah' });
    await c.screenSet({ id: 'menorah', bri: 50 });
    await c.screenSet({ id: 'menorah', pair: false, step: true });
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 6, 'the picked night survives brightness, pairing and a re-tap');
    await c.screenSet({ id: 'menorah-glow' });
    assert.strictEqual(c.nowFlat().night, 6, 'another Menorah look keeps it (one family)');
    await c.screenSet({ id: 'christmas' });
    await c.screenSet({ id: 'menorah-silver' });
    assert.strictEqual(c.nowFlat().night, 6, 'through another mood, the same day');
    assert.strictEqual((await c.command({ night: 2 })).status, 200, 'HA Night 2');
    await c.screenSet({ id: 'menorah-lighting' });
    assert.strictEqual(c.nowFlat().night, 2, 'a night from HA is a pick too, for the whole family');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'moods-state.json'), 'utf8')).nightPicked, { n: 2, date: '2026-12-05', key: 'menorah' }, 'kept in moods-state.json');
    await c.close();
    c = fakeCtl(fw, { today: () => day, dataDir });
    c.start();
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 2, 'after a restart, the same day');
    day = { y: 2026, m: 12, d: 6 };
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 3, 'the next day: tonight\'s (night 3)');
    await c.screenSet({ id: 'menorah-glow' });
    assert.strictEqual(c.nowFlat().night, 3);
    await c.set('christmas', {});
    const x = await c.set('menorah', { dry: true });
    assert.strictEqual(x.dry, true);
    assert.deepStrictEqual(c.debug().state.nightPicked.date, '2026-12-05', 'a dry run picks nothing');
    await c.close();
  });

  await check('Menorah lighting: a step the wall refuses is tried once more, then every candle at once, then the resource says partial (mock wall)', async () => {
    wall.reset();
    timers.clear();
    const mood = moodBy('menorah-lighting');
    const step = (k) => W.compileWled(mood, baseCtx(null, { briPct: 100, night: 3, lit: k })).bodies;
    const run = async () => { timers.run(); await sleep(30); };
    const lit = () => stateFile().current.lit;
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'menorah-lighting', night: 3, pair: false })).body.result, 'ok');
    assert.strictEqual(lit(), 0);
    // One refusal: the same step again, 4 s later.
    wall.mode('failNext:1');
    await run();
    assert.strictEqual(lit(), 0, 'step 1 refused');
    assert.strictEqual(timers.list.length, 1);
    assert.strictEqual(timers.list[0].ms, 4000, 'the retry waits a full step too');
    await run();
    assert.deepStrictEqual(wall.posts().slice(-1), step(1), 'step 1 on the second try');
    assert.strictEqual(lit(), 1);
    // Two refusals: then the final step, every candle at once.
    wall.mode('failNext:2');
    await run();
    await run();
    assert.strictEqual(lit(), 1);
    assert.strictEqual(timers.list.length, 1);
    await run();
    assert.deepStrictEqual(wall.posts().slice(-1), step(3), 'the last step, all three candles');
    assert.strictEqual(lit(), 3);
    assert.strictEqual(timers.list.length, 0);
    assert.strictEqual(stateFile().last.result, 'ok');
    // Three refusals: partial, said in the resource.
    await api('POST', '/api/moods/set', { id: 'menorah-lighting', night: 3, pair: false });
    wall.mode('failNext:3');
    await run();
    await run();
    await run();
    assert.strictEqual(timers.list.length, 0, 'lighting stopped');
    assert.strictEqual(lit(), 0);
    const live = (await scr('GET', '/live/state')).body.resources.moods.data;
    assert.strictEqual(live.last.result, 'partial');
    assert.strictEqual(live.problem, 'candles');
    assert.strictEqual(live.state, 'ok', 'the wall answers: not an error');
    assert.match(hubctl.moodsLine((await api('GET', '/api/moods')).body), /Not every candle reached the wall/);
    assert.ok(logs.some((l) => / moods: /.test(' ' + l) && l.endsWith('moods: the wall did not take a candle, trying once more')), 'moods: the wall did not take a candle, trying once more');
    assert.ok(logs.some((l) => / moods: /.test(' ' + l) && l.endsWith('moods: the wall did not take a candle again, lighting them all at once')), 'moods: the wall did not take a candle again, lighting them all at once');
    assert.ok(logs.some((l) => / moods: /.test(' ' + l) && l.endsWith('moods: the wall did not take the candles, lighting stopped')), 'moods: the wall did not take the candles, lighting stopped');
    wall.mode('ok');
    await api('POST', '/api/moods/off', {});
  });

  await check('Menorah lighting cut short by a restart: the status says interrupted until the mood is set again; nothing is sent at start', async () => {
    const fw = fakeWled();
    const dataDir = tmpDir();
    const tm = fakeTimers();
    let c = fakeCtl(fw, { dataDir, timers: tm });
    c.start();
    await c.set('menorah-lighting', { pair: false, night: 3 });
    tm.run();
    await sleep(20);
    assert.strictEqual(c.debug().state.current.lit, 1);
    await c.close();
    const k = fw.calls.length;
    c = fakeCtl(fw, { dataDir, timers: tm });
    const res = c.start();
    assert.strictEqual(fw.calls.length, k, 'nothing sent or read at start');
    assert.strictEqual(res.problem, 'interrupted');
    assert.strictEqual(res.state, 'ok', 'the wall answered every step it got');
    assert.match(hubctl.moodsLine(Object.assign({ configured: true }, c.status())), /Candle lighting was interrupted by a restart/);
    assert.ok(logs.some((l) => l === 'moods: candle lighting was interrupted by a restart; set the mood again to finish it'));
    await c.set('menorah-lighting', { pair: false });
    assert.strictEqual(c.resource().problem, '', 'set again: the note goes');
    assert.strictEqual(c.resource().last.result, 'ok');
    await c.close();
  });

  await check('screens see the night a tap lights: today\'s pick for the family on every Menorah card, never yesterday\'s night left on', async () => {
    let day = { y: 2026, m: 12, d: 8 }; // night 5
    const fw = fakeWled();
    const c = fakeCtl(fw, { today: () => day });
    c.start();
    const tonight = (id) => c.resource().moods.find((m) => m.id === id).param.night.tonight;
    // A: pick night 3, Off, then every Menorah card says 3 and Menorah glow lights 3.
    await c.screenSet({ id: 'menorah' });
    await c.screenSet({ id: 'menorah', night: 3, step: true });
    await c.screenSet({ off: true });
    ['menorah', 'menorah-glow', 'menorah-lighting', 'menorah-silver'].forEach((id) => assert.strictEqual(tonight(id), 3, id + ': the night picked today'));
    const pv = c.resource().moods.find((m) => m.id === 'menorah-glow').pv;
    assert.ok(pv, 'the preview is still drawn');
    await c.screenSet({ id: 'menorah-glow' });
    assert.strictEqual(c.nowFlat().night, 3, 'the card and the wall agree');
    // B: Menorah left on overnight with the computed night 6, nothing picked that day.
    await c.screenSet({ off: true });
    day = { y: 2026, m: 12, d: 9 };
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 6);
    assert.strictEqual(tonight('menorah'), 6);
    day = { y: 2026, m: 12, d: 10 };
    assert.strictEqual(tonight('menorah'), 7, 'the next evening the card shows tonight\'s night (the list is built again)');
    assert.strictEqual(c.nowFlat().night, 6, 'now still says what the wall has lit');
    await c.screenSet({ id: 'menorah' });
    assert.strictEqual(c.nowFlat().night, 7, 'and a tap lights what the card showed');
    await c.close();
  });

  await check('Menorah lighting stopped short: "candles" survives a brightness change and a restart (never turned into "interrupted"); a new set clears it', async () => {
    const fw = fakeWled();
    const dataDir = tmpDir();
    const tm = fakeTimers();
    let c = fakeCtl(fw, { dataDir, timers: tm });
    c.start();
    await c.set('menorah-lighting', { pair: false, night: 3 });
    fw.failNext = 3;
    for (let i = 0; i < 3; i++) { tm.run(); await sleep(20); }
    assert.strictEqual(c.resource().problem, 'candles');
    await c.bri(50);
    assert.strictEqual(c.resource().problem, 'candles', 'a brightness change lights no candle: the note stays');
    await c.close();
    const before = logs.filter((l) => /interrupted by a restart/.test(l)).length;
    c = fakeCtl(fw, { dataDir, timers: tm });
    assert.strictEqual(c.start().problem, 'candles', 'after a restart: still candles, not interrupted');
    assert.strictEqual(logs.filter((l) => /interrupted by a restart/.test(l)).length, before);
    await c.set('menorah-lighting', { pair: false });
    assert.strictEqual(c.resource().problem, '');
    // A sequence cut by a restart: interrupted, and a brightness change keeps the note.
    tm.run();
    await sleep(20);
    await c.close();
    c = fakeCtl(fw, { dataDir, timers: tm });
    assert.strictEqual(c.start().problem, 'interrupted');
    await c.bri(40);
    assert.strictEqual(c.resource().problem, 'interrupted', 'brightness does not clear it');
    await c.close();
  });

  await check('./hub moods night: a missing or wrong number says so in plain words (not --night)', async () => {
    const run = (args) => new Promise((resolve) => {
      execFile(process.execPath, [path.join(__dirname, 'hubctl.js')].concat(args), {
        env: Object.assign({}, process.env, { HUB_URL: 'http://127.0.0.1:' + h.port, HUB_TOKEN: TOKEN, HUB_WAIT_TRIES: '0' })
      }, (e, out) => resolve({ code: e ? e.code : 0, out: String(out) }));
    });
    for (const args of [['moods', 'night'], ['moods', 'night', '9'], ['moods', 'night', 'x'], ['moods', 'night', '2.5']]) {
      const r = await run(args);
      assert.strictEqual(r.code, 1, args.join(' '));
      assert.strictEqual(r.out, 'The night must be a whole number from 1 to 8.\n', args.join(' ') + ': ' + r.out);
    }
    const b = await run(['moods', 'bri']);
    assert.strictEqual(b.out, 'The brightness must be a whole number from 10 to 100.\n');
    const r = await run(['moods', 'night', '3']);
    assert.strictEqual(r.code, 1, 'no Menorah mood on');
    assert.match(r.out, /no Menorah mood is on/);
  });

  await check('screen brightness and pairing for the mood on now: no resend, the renderer keeps running', async () => {
    wall.reset();
    timers.clear();
    clock += 10000;
    let r = await scr('POST', '/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    fake.calls.length = 0;
    const dir0 = timers.list.length;
    let k = wall.posts().length;
    clock += 10000;
    r = await scr('POST', '/moods/set', { id: 'rainforest-storm', bri: 40 });
    assert.strictEqual(r.body.applied, true);
    assert.deepStrictEqual(posts(k)(wall).map((b) => Object.keys(b)), [['bri']]);
    k = wall.posts().length;
    clock += 10000;
    r = await scr('POST', '/moods/set', { id: 'rainforest-storm', pair: true, step: true });
    assert.strictEqual(r.body.govee, 'set');
    assert.strictEqual(wall.posts().length, k, 'nothing to the wall');
    assert.strictEqual((await lightsSt()).settings.look, 'rainforest');
    assert.strictEqual((await nowOf()).pair, true);
    assert.deepStrictEqual(fake.calls.filter((c) => c.fn === 'start' || c.fn === 'stop'), [], 'the renderer was not restarted');
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    assert.strictEqual(timers.list.length, dir0, 'the director was not restarted');
    clock += 10000;
    r = await scr('POST', '/moods/set', { id: 'christmas', bri: 30, pair: false });
    assert.strictEqual((await nowOf()).id, 'christmas', 'another mood with a brightness is a full set');
    clock += 10000;
    await scr('POST', '/moods/set', { off: true });
  });

  await check('a failed set or Off after the renderer stopped: the path says effects form, not Pi-drawn', async () => {
    wall.reset();
    timers.clear();
    await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    wall.mode('down');
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'christmas', pair: false })).status, 502);
    let n = await nowOf();
    assert.strictEqual(n.id, 'rainforest-storm');
    assert.strictEqual(n.path, 'wled-effects');
    wall.mode('ok');
    await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual((await nowOf()).path, 'pi-drawn');
    wall.mode('down');
    assert.strictEqual((await api('POST', '/api/moods/off', {})).status, 502);
    n = await nowOf();
    assert.strictEqual(n.path, 'wled-effects');
    assert.strictEqual(stateFile().current.path, 'wled-effects');
    wall.mode('ok');
    await api('POST', '/api/moods/off', {});
  });

  await check('preset race: after { ps } the hub waits for the wall to report the preset before the next body (mock wall lands presets late)', async () => {
    wall.reset();
    wall.presetLag(80);
    // The race is real: sent back to back, the late preset wins over the next body.
    await ctl.request('POST', wall.url + '/json/state', { on: true, ps: 2 });
    await ctl.request('POST', wall.url + '/json/state', { on: false, bri: 40 });
    await sleep(160);
    assert.strictEqual(wall.state().on, true, 'without a wait the preset lands over the brightness');
    wall.reset();
    wall.presetLag(80);
    wall.set({ on: false, bri: 40 });
    const c = ctl.createController({
      env: { WLED_URL: wall.url }, dataDir: tmpDir(), engine: E.createFakeEngine(), rng: F.mulberry32(3), now: () => clock, today: () => TODAY,
      presetSettleMs: 20, presetPollMs: 10, log: (l) => logs.push(String(l))
    });
    await c.set('christmas', { pair: false }); // segments: the wall leaves its preset (ps -1)
    let k = wall.calls.length;
    await c.set('rainforest', { bri: 60, pair: false });
    let seq = wall.calls.slice(k).map((x) => x.method + (x.body && x.body.ps ? ' ps' : x.body && x.body.bri !== undefined ? ' bri' : ''));
    assert.ok(seq.indexOf('POST ps') >= 0 && seq.indexOf('GET') > seq.indexOf('POST ps') && seq.lastIndexOf('POST bri') > seq.indexOf('GET'), seq.join(', '));
    await sleep(150);
    const cap = wall.posts().filter((b) => b.bri !== undefined && b.ps === undefined && !b.seg).pop().bri;
    assert.strictEqual(wall.state().bri, cap, 'the cap stands: it came after the preset landed');
    assert.strictEqual(wall.state().ps, 2);
    await c.set('christmas', { pair: false });
    k = wall.calls.length;
    await c.off({});
    seq = wall.calls.slice(k).map((x) => x.method + (x.body && x.body.ps ? ' ps' : ''));
    // The snapshot was an off wall on preset 2: put back as its segments, the preset never selected (it would light first).
    assert.ok(seq.indexOf('POST ps') < 0, seq.join(', '));
    await sleep(150);
    const s = wall.state();
    assert.strictEqual(s.on, false, 'Off put back "off", after the preset landed');
    assert.strictEqual(s.bri, 40);
    await c.close();
    wall.reset();
  });

  await check('Breathe and Candle flicker are Pi-drawn; Sunrise, Mood off or another mood stop their renderer first', async () => {
    const M = require('./moods/mood-render.js');
    const fw = fakeWled();
    let eng = null;
    const c = fakeCtl(fw, { engine: (hk) => {
      eng = E.createFakeEngine({ log: hk.log, onExit: hk.onExit, can: (plan) => { const why = M.checkPlan(plan); return { ok: !why, why }; } });
      eng.kind = 'mood'; // the general renderer's plans
      return eng;
    } });
    c.start();
    const stopsNow = () => eng.calls.filter((x) => x.fn === 'stop').length;
    const nexts = [['sunrise', () => c.set('sunrise', { pair: false })], ['Mood off', () => c.off({})], ['christmas', () => c.set('christmas', { pair: false })]];
    for (const [what, go] of nexts) {
      for (const id of ['breathe', 'candle-flicker']) {
        await c.set(id, { pair: false });
        assert.strictEqual(c.nowFlat().path, 'pi-drawn', id);
        const before = stopsNow();
        await go();
        assert.strictEqual(stopsNow(), before + 1, id + ' then ' + what + ': the renderer stopped');
        // Christmas is Pi-drawn too: its own renderer starts after Breathe's has stopped.
        if (what === 'christmas') assert.strictEqual(eng.calls[eng.calls.length - 1].id, 'christmas');
        else assert.notStrictEqual(c.nowFlat().path, 'pi-drawn', id + ' then ' + what);
      }
    }
    await c.close();
  });

  await check('close(): a set waiting on the wall or on the renderer\'s lead stops there (no renderer, no director, no timers left)', async () => {
    const fw = fakeWled({ hang: true });
    let eng = null;
    const c = fakeCtl(fw, { engine: (hk) => { eng = E.createFakeEngine({ log: hk.log, onExit: hk.onExit }); return eng; } });
    const p = c.set('rainforest-storm', { pair: false });
    await sleep(10);
    assert.ok(fw.release, 'the snapshot read is waiting');
    await c.close();
    fw.release();
    await assert.rejects(p, (e) => e.status === 503);
    assert.deepStrictEqual(fw.posts, [], 'nothing sent after close');
    assert.ok(!eng.calls.some((x) => x.fn === 'start'));
    assert.strictEqual(c.debug().director, 0);
    // Closed during the 300 ms lead before the renderer starts.
    const held = [];
    const hold = { setTimeout: (fn, ms) => { if (ms === ctl.ENGINE_LEAD_MS) { const h = { fn }; held.push(h); return h; } return setTimeout(fn, 0); }, clearTimeout: (h) => { if (h && !h.fn) clearTimeout(h); } };
    const fw2 = fakeWled();
    let eng2 = null;
    const c2 = fakeCtl(fw2, { timers: hold, engine: (hk) => { eng2 = E.createFakeEngine({ log: hk.log, onExit: hk.onExit }); return eng2; } });
    const p2 = c2.set('rainforest-storm', { pair: false });
    for (let i = 0; i < 50 && !held.length; i++) await sleep(2);
    assert.strictEqual(held.length, 1, 'waiting on the lead');
    await c2.close();
    await assert.rejects(p2, (e) => e.status === 503);
    assert.ok(!eng2.calls.some((x) => x.fn === 'start'), 'the renderer never starts after close');
    assert.strictEqual(c2.debug().director, 0);
  });

  await check('wall map fix through the API: limiter and base refused, a looser budget kept at the file\'s, prototype keys refused', async () => {
    assert.strictEqual((await api('POST', '/api/moods/wall', { override: { power: { limiterMa: 2000 } } })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/wall', { override: { power: { baseMa: 10 } } })).status, 400);
    const r = await api('POST', '/api/moods/wall', { override: { power: { budgetMa: 950, flashMa: 400, ledMa: 20 } } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.clamped, ['budgetMa 800', 'flashMa 250', 'ledMa 55']);
    assert.match(hubctl.moodsWallText(r.body), /Kept at the file's values .*budgetMa 800/);
    const plan = (await api('POST', '/api/moods/set', { id: 'christmas', dry: true })).body.plan;
    assert.ok(plan.budget.ma <= 800);
    const proto = await request(h.port, 'POST', '/api/moods/wall', { token: TOKEN, body: JSON.parse('{"override":{"zones":{"__proto__":{"r":[[0,1]],"sure":true}}}}') });
    assert.strictEqual(proto.status, 400);
    assert.match(proto.body.error, /not allowed/);
    await api('POST', '/api/moods/wall', { override: null });
  });


  await check('a queued brightness or pairing step never turns a mood back on; it is kept for later', async () => {
    const fw = fakeWled();
    const c = fakeCtl(fw);
    c.start();
    await c.screenSet({ id: 'christmas', pair: false });
    let k = fw.posts.length;
    let a = await c.screenSet({ id: 'aurora', bri: 40 });
    assert.strictEqual(a.body.applied, false);
    assert.strictEqual(fw.posts.length, k, 'nothing sent for a mood that is not on');
    assert.strictEqual(c.nowFlat().id, 'christmas');
    assert.strictEqual(c.resource().moods.find((m) => m.id === 'aurora').bri, 40, 'kept for later');
    a = await c.screenSet({ id: 'aurora', pair: true, step: true });
    assert.strictEqual(a.body.applied, false);
    assert.strictEqual(c.nowFlat().id, 'christmas');
    assert.strictEqual(c.nowFlat().pair, true, 'the choice is remembered');
    // A step for the mood on, queued behind Off, lands after Off: still off.
    const p1 = c.screenSet({ off: true });
    const p2 = c.screenSet({ id: 'christmas', bri: 50 });
    const p3 = c.screenSet({ id: 'christmas', pair: false, step: true });
    const p4 = c.screenSet({ id: 'christmas', night: 3, step: true });
    await Promise.all([p1, p2, p3, p4]);
    assert.strictEqual(c.nowFlat().id, 'off');
    assert.strictEqual((await p2).body.applied, false);
    assert.strictEqual((await p3).body.applied, false);
    assert.strictEqual((await p4).body.applied, false);
    assert.strictEqual((await c.screenSet({ id: 'christmas', night: 3, pair: true, step: true })).status, 400, 'a step is one control');
    // Picking a mood with a pairing choice (no step) is a full set.
    await c.screenSet({ id: 'aurora', pair: false });
    assert.strictEqual(c.nowFlat().id, 'aurora');
    await c.screenSet({ off: true });
    k = fw.posts.length;
    await c.screenSet({ id: 'christmas', bri: 60 });
    assert.strictEqual(fw.posts.length, k);
    assert.strictEqual(c.nowFlat().id, 'off');
    await c.close();
  });

  await check('close() during a preset mood\'s wait still sends its brightness cap (the waits are skipped)', async () => {
    const fw = fakeWled();
    const held = [];
    const hold = { setTimeout: (fn, ms) => { if (ms === 5000) { const h = { fn }; held.push(h); return h; } return setTimeout(fn, 0); }, clearTimeout: (h) => { if (h && !h.fn) clearTimeout(h); } };
    const c = fakeCtl(fw, { timers: hold, presetSettleMs: 5000 });
    const p = c.set('rainforest', { bri: 60, pair: false });
    for (let i = 0; i < 50 && !held.length; i++) await sleep(2);
    assert.strictEqual(held.length, 1, 'waiting for the preset');
    assert.deepStrictEqual(fw.posts, [{ on: true, ps: 2 }]);
    await c.close();
    await assert.rejects(p, (e) => e.status === 503);
    const want = W.compileWled(moodBy('rainforest'), baseCtx(null, { briPct: 60, presetBri: 128 })).bodies;
    assert.strictEqual(want.length, 2);
    assert.deepStrictEqual(fw.posts, want, 'the cap went out after the preset');
  });

  await check('an old data/moods-wall.json with limiterMa or baseMa: its power is ignored with a log line, Moods stays on', async () => {
    const d = tmpDir();
    fs.writeFileSync(path.join(d, 'moods-wall.json'), JSON.stringify({ zones: { vase1: { r: [[9, 15]], sure: true } }, power: { limiterMa: 5000, baseMa: 1 } }));
    const mine = [];
    const fw = fakeWled();
    const c = fakeCtl(fw, { dataDir: d, log: (l) => { mine.push(String(l)); logs.push(String(l)); } });
    const r = c.start();
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.wall.zones.vase1.sure, true, 'the zones of the fix are used');
    assert.ok(mine.indexOf('moods: wall override ignored (power keys), the map\'s power budget is used') >= 0, mine.join(' | '));
    const plan = (await c.set('christmas', { dry: true })).plan;
    assert.deepStrictEqual(plan.budget, W.compileWled(moodBy('christmas'), baseCtx(null, { briPct: 100 })).budget);
    // Infinity through the API is refused, never saved as null.
    const inf = await c.http('POST', '/moods/wall', JSON.parse('{"override":{"power":{"budgetMa":1e999}}}'));
    assert.strictEqual(inf.status, 400);
    assert.match(inf.body.error, /number above 0/);
    await c.close();
  });

  await check('Menorah\'s night for today reaches the screens on their next read after the date changes', async () => {
    const tonight = async (p) => (await scr('GET', p)).body;
    let live = await tonight('/live/state');
    assert.strictEqual(live.resources.moods.data.moods.find((m) => m.id === 'menorah').param.night.tonight, 3);
    todayNow = { y: 2026, m: 12, d: 7 };
    live = await tonight('/live/state');
    assert.strictEqual(live.resources.moods.data.moods.find((m) => m.id === 'menorah').param.night.tonight, 4);
    todayNow = { y: 2026, m: 12, d: 8 };
    const touch = await tonight('/touch/state');
    assert.strictEqual(touch.moods.data.moods.find((m) => m.id === 'menorah').param.night.tonight, 5);
    todayNow = TODAY;
    await tonight('/live/state');
  });

  await check('./hub moods texts: refused vs did not answer; a dry run with failed checks counts as a failure', () => {
    const base = { configured: true, moods: [], now: { id: 'off' }, state: 'error' };
    assert.match(hubctl.moodsLine(Object.assign({ problem: 'refused' }, base)), /Last change: the wall refused it\.$/);
    assert.match(hubctl.moodsLine(Object.assign({ problem: 'noanswer' }, base)), /Last change: the wall did not answer\.$/);
    assert.strictEqual(hubctl.moodsDryFailed({ dry: true, ok: false, plan: { checks: ['segment 4: id repeats'] } }), true);
    assert.strictEqual(hubctl.moodsDryFailed({ dry: true, ok: true, plan: { checks: [] } }), false);
    assert.strictEqual(hubctl.moodsDryFailed({ result: 'ok' }), false);
    assert.match(hubctl.moodsTuneText({ dry: true, id: 'rainforest', tune: { spans: 2 } }), /^Dry run, nothing saved/);
  });

  await check('mood sounds: with sound or lights only; sound on/off; the player door; HA, screens, ./hub and mailbox', async () => {
    wall.reset();
    timers.clear();
    clock += 10000;
    await api('POST', '/api/moods/off', {});
    const list = (await api('GET', '/api/moods')).body.moods;
    assert.deepStrictEqual(list.filter((m) => m.sound).map((m) => m.id).sort(), ['rainforest-storm', 'thunderstorm']);
    assert.strictEqual((await api('GET', '/api/moods/sound')).body.play, null, 'nothing plays with no mood on');
    // Lights only by default; with sound when asked.
    let r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false });
    assert.strictEqual(r.body.now.sound, '');
    assert.strictEqual((await api('GET', '/api/moods/sound')).body.play, null);
    clock += 1000;
    r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false, sound: true });
    assert.strictEqual(r.body.now.sound, 'storm');
    assert.strictEqual((await nowOf()).sound, true);
    let sn = (await api('GET', '/api/moods/sound')).body;
    assert.strictEqual(sn.play.id, 'storm');
    assert.strictEqual(sn.id, 'rainforest-storm');
    assert.strictEqual(sn.since, r.body.now.at);
    assert.deepStrictEqual(sn.events, ['thunder']);
    assert.strictEqual(sn.prefix, 'files/mood-sounds/');
    const before = sn.cues.thunder || 0;
    await api('POST', '/api/moods/event', { name: 'thunder', n: 2 });
    assert.strictEqual((await api('GET', '/api/moods/sound')).body.cues.thunder, before + 2, 'the player sees each thunder');
    assert.ok(stateFile().current.sound === 'storm', 'kept in the state file');
    // The same mood again with no word on sound keeps it; sound: false drops it.
    clock += 1000;
    r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false, bri: 60 });
    assert.strictEqual(r.body.now.sound, 'storm');
    assert.strictEqual((await api('GET', '/api/moods/sound')).body.since, sn.since, 'set again: the sound goes on, not from the start');
    r = await api('POST', '/api/moods/set', { id: 'rainforest-storm', pair: false, sound: false });
    assert.strictEqual(r.body.now.sound, '');
    // A mood without a sound refuses one; another mood starts lights only.
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'christmas', sound: true })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/set', { id: 'christmas', sound: 'yes' })).status, 400);
    const d = await api('POST', '/api/moods/set', { id: 'thunderstorm', sound: true, dry: true });
    assert.strictEqual(d.body.plan.sound, 'storm', 'a dry run says it');
    // Sound on and off for the mood on now: the wall is left alone.
    await api('POST', '/api/moods/set', { id: 'thunderstorm', pair: false });
    const n0 = wall.posts().length;
    r = await api('POST', '/api/moods/sound', { on: true });
    assert.strictEqual(r.body.applied, true);
    assert.strictEqual(r.body.now.sound, 'storm');
    const s1 = (await api('GET', '/api/moods/sound')).body.since;
    clock += 1000;
    await api('POST', '/api/moods/sound', { on: false });
    await api('POST', '/api/moods/sound', { on: true });
    assert.ok((await api('GET', '/api/moods/sound')).body.since > s1, 'sound on again is a new start');
    assert.deepStrictEqual((await api('GET', '/api/moods/sound')).body.events, [], 'Thunderstorm has no thunder event: hits come at random');
    assert.strictEqual(wall.posts().length, n0, 'nothing sent to the wall');
    assert.strictEqual((await api('POST', '/api/moods/sound', { on: false })).body.now.sound, '');
    assert.strictEqual((await api('POST', '/api/moods/sound', { on: 1 })).status, 400);
    assert.strictEqual((await api('POST', '/api/moods/sound', { on: true, id: 'rainforest-storm' })).body.applied, false, 'for another mood: ignored');
    // Screens: a step for the mood on now.
    clock += 10000;
    r = await scr('POST', '/moods/set', { id: 'thunderstorm', sound: true, step: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.now.sound, 'storm');
    // Home Assistant's split button.
    clock += 10000;
    r = await api('POST', '/api/command', { type: 'mood', data: { id: 'rainforest-storm', sound: false } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual((await nowOf()).sound, false);
    r = await api('POST', '/api/command', { type: 'mood', data: { id: 'rainforest-storm', sound: true } });
    assert.strictEqual((await nowOf()).sound, true);
    assert.strictEqual((await api('POST', '/api/command', { type: 'mood', data: { id: 'off', sound: true } })).status, 400);
    assert.strictEqual((await api('POST', '/api/command', { type: 'mood', data: { bri: 40, sound: true } })).status, 400);
    // The player's reports, and ./hub's line.
    let st = (await api('GET', '/api/moods')).body;
    assert.deepStrictEqual(st.sound, { on: true, player: 'off' });
    assert.match(hubctl.moodsLine(st), /With sound \(but the sound player is not running on the Pi\)\./);
    assert.strictEqual((await api('POST', '/api/moods/sound/report', { state: 'playing' })).status, 200);
    st = (await api('GET', '/api/moods')).body;
    assert.strictEqual(st.sound.player, 'playing');
    assert.match(hubctl.moodsLine(st), /left alone\. With sound\. /);
    assert.strictEqual((await api('POST', '/api/moods/sound/report', { state: 'loud' })).status, 400);
    await api('POST', '/api/moods/sound/report', { state: 'missing' });
    assert.ok(logs.some((l) => / moods: sound player says missing$/.test(l)));
    assert.ok(!logs.some((l) => /control (GET \/api\/moods\/sound|POST \/api\/moods\/sound\/report) -> 200/.test(l)), 'the player\'s once-a-second calls are not logged');
    clock += 91 * 1000;
    assert.strictEqual((await api('GET', '/api/moods')).body.sound.player, 'off', 'no report for 90 s: not running');
    // Mailbox.
    const mail = async (cmd, args) => {
      const env = mailbox.checkEnvelope('md-test-2', Buffer.from(JSON.stringify({ id: 'md-test-2', created: new Date().toISOString(), cmd, args })), Date.now());
      return mailbox.COMMANDS[env.cmd].run(env.args, { call: async (m, rt, b) => (await h.api(m, rt, b)).body });
    };
    assert.strictEqual((await mail('moods.sound', { on: false })).message, 'Sound off.');
    assert.strictEqual((await nowOf()).sound, false);
    assert.match((await mail('moods.set', { id: 'thunderstorm', sound: true, pair: false })).message, /^Thunderstorm is on \(.*; with sound\)\.$/);
    assert.match(hubctl.moodsListLines(list).join('\n'), /thunderstorm .*sound\)/);
    // Off, Wall off: nothing plays.
    await api('POST', '/api/moods/off', {});
    assert.strictEqual((await api('GET', '/api/moods/sound')).body.play, null);
    assert.strictEqual((await mail('moods.sound', { on: true })).message, 'No mood is on, so nothing changed.');
  });

  await check('Lights follow wall effect button: { on: true, ask: true } asks again and changes nothing; its own effect can be swapped, Ian\'s own wall and follow off give no question', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    await api('POST', '/api/moods/off', {});
    await api('POST', '/api/lights', { follow: false, on: false });
    await pause();
    // Follow off: no question, and nothing switched on.
    let r = await scr('POST', '/lights/follow', { on: true, ask: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.wall, { result: 'off' });
    assert.strictEqual((await lightsSt()).settings.follow, false);
    assert.strictEqual((await lightsSt()).settings.on, false, 'the lamp and bars stay off');
    await pause();
    assert.strictEqual((await scr('POST', '/lights/follow', { on: false, ask: true })).status, 400);
    assert.strictEqual((await scr('POST', '/lights/follow', { on: true, ask: 'yes' })).status, 400);
    assert.strictEqual((await scr('POST', '/lights/follow', { on: true, ask: true, fx: 'juggles' })).status, 400);
    await pause();
    r = await scr('POST', '/lights/follow', { on: true });
    assert.strictEqual(r.body.wall.ask, true);
    r = await scr('POST', '/lights/follow', { on: true, fx: 'juggles' });
    assert.strictEqual((await nowOf()).fx, 'juggles');
    // The lamp and bars gave way since: asking again never switches them back on.
    await api('POST', '/api/lights', { on: false });
    await pause();
    r = await scr('POST', '/lights/follow', { on: true, ask: true });
    assert.strictEqual(r.body.wall.ask, true, 'its own effect can be swapped');
    assert.strictEqual(r.body.wall.effects.length, 9);
    assert.strictEqual((await lightsSt()).settings.on, false, 'asking changed nothing');
    assert.strictEqual((await nowOf()).fx, 'juggles', 'the wall untouched by asking');
    r = await scr('POST', '/lights/follow', { on: true, fx: 'waterfall' });
    assert.strictEqual(r.body.wall.result, 'ok');
    assert.strictEqual((await nowOf()).fx, 'waterfall');
    await pause();
    // Ian's own mood on the wall: no question.
    await api('POST', '/api/moods/fx', { id: 'candle' });
    r = await scr('POST', '/lights/follow', { on: true, ask: true });
    assert.deepStrictEqual(r.body.wall, { ask: false, effects: [], taken: true });
    assert.strictEqual((await nowOf()).fx, 'candle');
    await api('POST', '/api/moods/off', {});
    await api('POST', '/api/lights', { follow: false, on: false });
    await pause();
  });

  await check('Lights follow and the wall: the switch asks only while the wall is free, plays the pick, and its off, ./hub, HA and the speaker end only its own effect', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    await api('POST', '/api/moods/off', {});
    await api('POST', '/api/lights', { follow: false, on: false });
    await pause();
    let r = await scr('POST', '/lights/follow', { on: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.lightlooks.follow, true);
    assert.strictEqual(r.body.wall.ask, true);
    assert.strictEqual(r.body.wall.effects.length, 9);
    assert.strictEqual(r.body.wall.effects[0].id, 'crescendo');
    r = await scr('POST', '/lights/follow', { on: true, fx: 'juggles' });
    assert.deepStrictEqual(r.body.wall, { result: 'ok', fx: 'juggles', sync: 'ok' });
    assert.strictEqual((await nowOf()).fx, 'juggles');
    assert.strictEqual((await lightsSt()).settings.follow, true);
    r = await scr('POST', '/lights/follow', { on: false });
    assert.strictEqual(r.body.wall.result, 'ok');
    assert.strictEqual((await nowOf()).fx, undefined, 'Mood off for its own effect');
    assert.strictEqual((await lightsSt()).settings.follow, false);
    await pause();
    // Ian's own wall: no question, and the switch's off leaves it.
    await api('POST', '/api/moods/fx', { id: 'candle' });
    r = await scr('POST', '/lights/follow', { on: true });
    assert.deepStrictEqual(r.body.wall, { ask: false, effects: [], taken: true });
    r = await scr('POST', '/lights/follow', { on: true, fx: 'juggles' });
    assert.strictEqual(r.body.wall.result, 'taken');
    r = await scr('POST', '/lights/follow', { on: false });
    assert.strictEqual(r.body.wall.result, 'ignored');
    assert.strictEqual((await nowOf()).fx, 'candle');
    // Home Assistant's "Lights follow + <effect>" with the wall in use: nothing changes at all.
    r = await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    assert.strictEqual(r.body.wall.result, 'taken');
    assert.strictEqual(r.body.applied, false);
    assert.strictEqual((await lightsSt()).settings.follow, false, 'follow not switched on');
    assert.strictEqual((await nowOf()).fx, 'candle');
    await api('POST', '/api/moods/off', {});
    await pause();
    assert.strictEqual((await scr('POST', '/lights/follow', { on: false, fx: 'juggles' })).status, 400);
    r = await scr('POST', '/lights/follow', { on: true, fx: 'juggles' });
    assert.strictEqual(r.body.wall.result, 'off', 'a late screen pick does not turn follow back on');
    assert.strictEqual((await lightsSt()).settings.follow, false);
    assert.strictEqual((await nowOf()).fx, undefined);
    await pause();
    assert.strictEqual((await scr('POST', '/lights/follow', { on: true, fx: 'candle' })).status, 400, 'only the sound effects');
    assert.strictEqual((await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'candle' } })).status, 400);
    assert.strictEqual((await lightsSt()).settings.follow, false, 'a refused pick switches nothing on');
    // Home Assistant: { type: "follow" }, and ./hub lights follow off.
    r = await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'waterfall' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual((await nowOf()).fx, 'waterfall');
    await api('POST', '/api/lights', { follow: false });
    for (let i = 0; i < 40 && (await nowOf()).fx; i++) await new Promise((res) => setTimeout(res, 25));
    assert.strictEqual((await nowOf()).fx, undefined, './hub lights follow off ends it');
    // The speaker going away ends it too (after a first word from the player).
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'freqwave' } });
    await api('POST', '/api/speaker', { state: 'ok' });
    await api('POST', '/api/speaker', { state: 'gone' });
    for (let i = 0; i < 40 && (await nowOf()).fx; i++) await new Promise((res) => setTimeout(res, 25));
    assert.strictEqual((await nowOf()).fx, undefined, 'the speaker went away');
    await api('POST', '/api/speaker', { state: 'ok' });
    await api('POST', '/api/lights', { follow: false, on: false });
  });

  await check('Vibes\' plant wall Off is Wall off: the mood ends in Moods too, so Lights follow then asks and plays, and its end leaves the wall off', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    const d2 = tmpDir();
    const logs2 = [];
    const h2 = await startHub(d2, { opt: { ambienceEnv: { WLED_URL: wall.url }, ambience: { manual: true, timeoutMs: 300 }, log: (s) => logs2.push(String(s)) } });
    const api2 = (method, p, body) => request(h2.port, method, p, { token: TOKEN, body });
    const scr2 = (method, p, body) => request(h2.port, method, p, { body, headers: { Origin: ORIGIN } });
    const now2 = async () => (await api2('GET', '/api/moods/now')).body;
    try {
      assert.strictEqual((await api2('POST', '/api/moods/set', { id: 'warm-glow', pair: false })).status, 200);
      assert.strictEqual((await now2()).id, 'warm-glow');
      const r0 = await api2('POST', '/api/ambience/mood', { id: 'off' });
      assert.strictEqual(r0.body.result, 'ok', JSON.stringify(r0.body));
      assert.strictEqual(wall.state().on, false, 'the wall is off');
      let n = await now2();
      assert.deepStrictEqual([n.id, n.wall], ['off', 'off'], 'Moods says Wall off, not the mood');
      assert.ok(logs2.some((l) => / moods: wall turned off$/.test(l)));
      let r = await scr2('POST', '/lights/follow', { on: true });
      assert.strictEqual(r.body.wall.ask, true, JSON.stringify(r.body.wall));
      await pause();
      r = await scr2('POST', '/lights/follow', { on: true, fx: 'juggles' });
      assert.deepStrictEqual(r.body.wall, { result: 'ok', fx: 'juggles', sync: 'ok' });
      assert.strictEqual(wall.state().on, true, 'the wall follows the music');
      await pause();
      r = await scr2('POST', '/lights/follow', { on: false });
      assert.strictEqual(r.body.wall.result, 'ok');
      n = await now2();
      assert.deepStrictEqual([n.fx, n.wall], [undefined, 'off'], 'back to Wall off');
      assert.strictEqual(wall.state().on, false);
      // A non-off Vibes mood still goes straight to the wall.
      assert.strictEqual((await api2('POST', '/api/ambience/mood', { id: 'dim' })).body.result, 'ok');
      assert.strictEqual(wall.state().bri, 40);
    } finally {
      await api2('POST', '/api/lights', { follow: false, on: false });
      await stop(h2);
    }
  });

  await check('Lights follow and wall sync: its effect turns wall sync on and the board to Receive; its end puts back only what it switched', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    const settle = async (fn) => { for (let i = 0; i < 40 && !fn(); i++) await new Promise((res) => setTimeout(res, 25)); };
    await api('POST', '/api/moods/off', {});
    await api('POST', '/api/lights', { follow: false, on: false, wall: false });
    wall.syncMode(0);
    const cfg0 = wall.cfgPosts().length;
    await pause();
    // The switch alone (no effect yet) changes nothing on the board.
    let r = await scr('POST', '/lights/follow', { on: true });
    assert.strictEqual(r.body.wall.ask, true);
    assert.strictEqual((await lightsSt()).settings.wall, false, 'no effect, no wall sync');
    assert.strictEqual(wall.cfgPosts().length, cfg0);
    r = await scr('POST', '/lights/follow', { on: true, fx: 'ripple-peak' });
    assert.deepStrictEqual(r.body.wall, { result: 'ok', fx: 'ripple-peak', sync: 'ok' });
    let ls = (await lightsSt()).settings;
    assert.deepStrictEqual([ls.wall, ls.wallBy], [true, 'follow']);
    assert.strictEqual(wall.syncMode(), 2, 'the board receives');
    assert.deepStrictEqual(wall.cfgPosts().slice(-1)[0], { um: { AudioReactive: { sync: { mode: 2 } } } }, 'only the mode is written');
    // Follow off: Mood off, wall sync off, the board back on its mic.
    await pause();
    r = await scr('POST', '/lights/follow', { on: false });
    assert.strictEqual(r.body.wall.result, 'ok');
    ls = (await lightsSt()).settings;
    assert.deepStrictEqual([ls.wall, ls.wallBy], [false, '']);
    assert.strictEqual(wall.syncMode(), 0, 'the board listens with its mic again');
    // Mood off by hand over follow's effect puts them back too.
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    assert.strictEqual(wall.syncMode(), 2);
    await api('POST', '/api/moods/off', {});
    await settle(() => wall.syncMode() === 0);
    assert.strictEqual(wall.syncMode(), 0, 'Mood off');
    assert.strictEqual((await lightsSt()).settings.wall, false);
    // A mood over it ends it as well.
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    await api('POST', '/api/moods/set', { id: 'warm-glow', pair: false });
    await settle(() => wall.syncMode() === 0);
    assert.strictEqual(wall.syncMode(), 0, 'a mood over it');
    assert.strictEqual((await lightsSt()).settings.wall, false);
    await api('POST', '/api/moods/off', {});
    // Ian's own wall sync is never switched off, and the board then stays on Receive.
    await api('POST', '/api/lights', { wall: true });
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    assert.strictEqual((await lightsSt()).settings.wallBy, '', 'wall sync was already his');
    await api('POST', '/api/command', { type: 'follow', data: { on: false } });
    assert.strictEqual((await lightsSt()).settings.wall, true, 'his wall sync stays on');
    assert.strictEqual(wall.syncMode(), 2, 'and the board keeps receiving for it');
    await api('POST', '/api/lights', { wall: false });
    await settle(() => wall.syncMode() === 0);
    assert.strictEqual(wall.syncMode(), 0, 'his wall sync off: the board back on its mic');
    // A board already on Receive is left on Receive; one changed on its page since is left as it is.
    wall.syncMode(2);
    const before = wall.cfgPosts().length;
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    await api('POST', '/api/command', { type: 'follow', data: { on: false } });
    assert.strictEqual(wall.syncMode(), 2);
    assert.strictEqual(wall.cfgPosts().length, before, 'nothing written');
    wall.syncMode(0);
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'juggles' } });
    wall.syncMode(1);
    await api('POST', '/api/command', { type: 'follow', data: { on: false } });
    assert.strictEqual(wall.syncMode(), 1, 'a mode set on the board since is left');
    // The speaker going away ends it.
    wall.syncMode(0);
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'freqwave' } });
    await api('POST', '/api/speaker', { state: 'ok' });
    await api('POST', '/api/speaker', { state: 'gone' });
    await settle(() => wall.syncMode() === 0);
    assert.strictEqual(wall.syncMode(), 0, 'the speaker went away');
    assert.strictEqual((await lightsSt()).settings.wall, false);
    await api('POST', '/api/speaker', { state: 'ok' });
    await api('POST', '/api/lights', { follow: false, on: false });
    assert.ok(logs.some((l) => / moods: the board hears the Pi's music now \(sound sync receive, for Lights follow\)$/.test(l)));
    assert.ok(logs.some((l) => / music lights: wall sync off, Lights follow's wall effect ended$/.test(l)));
  });

  await check('Lights follow + Crescendo: the engine gets the wall map, no board sound sync; swaps with a board effect both ways; off, Mood off and the speaker end it', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    const settle = async (fn) => { for (let i = 0; i < 40 && !fn(); i++) await new Promise((res) => setTimeout(res, 25)); };
    const engine = () => api('POST', '/api/lights/engine', { state: 'off' });
    const meterGone = async () => { for (let i = 0; i < 40 && (await lightsSt()).settings.meter; i++) await new Promise((res) => setTimeout(res, 25)); };
    await api('POST', '/api/moods/off', {});
    await api('POST', '/api/lights', { follow: false, on: false, wall: false });
    wall.syncMode(0);
    const cfg0 = wall.cfgPosts().length;
    await pause();
    let r = await scr('POST', '/lights/follow', { on: true });
    assert.strictEqual(r.body.wall.effects[0].id, 'crescendo', 'offered first');
    assert.strictEqual((await engine()).body.meter, undefined, 'no map before it is picked');
    r = await scr('POST', '/lights/follow', { on: true, fx: 'crescendo' });
    assert.deepStrictEqual(r.body.wall, { result: 'ok', fx: 'crescendo' });
    let ls = (await lightsSt()).settings;
    assert.deepStrictEqual([ls.meter, ls.wall, ls.wallBy], [true, false, '']);
    assert.strictEqual(wall.cfgPosts().length, cfg0, 'the board\'s sound sync is not touched');
    const m = (await engine()).body.meter;
    assert.ok(m && m.x.length === 164 && m.bri > 0 && m.power.budgetMa > 0, 'the map');
    // Swap to a board effect: Crescendo off, sound sync on; and back.
    await pause();
    r = await scr('POST', '/lights/follow', { on: true, fx: 'juggles' });
    assert.strictEqual(r.body.wall.sync, 'ok');
    ls = (await lightsSt()).settings;
    assert.deepStrictEqual([ls.meter, ls.wall, ls.wallBy], [false, true, 'follow']);
    assert.strictEqual(wall.syncMode(), 2);
    await pause();
    await scr('POST', '/lights/follow', { on: true, fx: 'crescendo' });
    await settle(() => wall.syncMode() === 0);
    ls = (await lightsSt()).settings;
    assert.deepStrictEqual([ls.meter, ls.wall], [true, false]);
    assert.strictEqual(wall.syncMode(), 0, 'the board back on its mic');
    // Follow off ends it; Mood off ends it; the speaker going away ends it.
    await pause();
    await scr('POST', '/lights/follow', { on: false });
    assert.strictEqual((await lightsSt()).settings.meter, false);
    assert.strictEqual((await engine()).body.meter, undefined);
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'crescendo' } });
    assert.strictEqual((await lightsSt()).settings.meter, true, 'Home Assistant\'s Lights follow + Crescendo');
    await api('POST', '/api/moods/off', {});
    await meterGone();
    assert.strictEqual((await lightsSt()).settings.meter, false, 'Mood off');
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'crescendo' } });
    await api('POST', '/api/speaker', { state: 'ok' });
    await api('POST', '/api/speaker', { state: 'gone' });
    await meterGone();
    assert.strictEqual((await lightsSt()).settings.meter, false, 'the speaker went away');
    await api('POST', '/api/speaker', { state: 'ok' });
    // Follow off while the wall does not answer: Mood off fails, but the bar still stops.
    await api('POST', '/api/command', { type: 'follow', data: { on: true, fx: 'crescendo' } });
    assert.strictEqual((await lightsSt()).settings.meter, true);
    wall.mode('down');
    await api('POST', '/api/command', { type: 'follow', data: { on: false } });
    await meterGone();
    assert.strictEqual((await lightsSt()).settings.meter, false, 'follow off, the wall away');
    wall.mode('ok');
    await api('POST', '/api/lights', { follow: false, on: false });
    await api('POST', '/api/moods/off', {});
    assert.ok(logs.some((l) => / music lights: Crescendo on for Lights follow$/.test(l)));
    assert.ok(logs.some((l) => / moods: Crescendo set \(1 of 1 body sent\)$/.test(l)));
  });

  await check('logs: every Moods line starts "moods:" and holds no address, token, mood name or id', () => {
    const strip = (l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, '');
    const lines = logs.map(strip);
    const mine = lines.filter((l) => /mood/i.test(l) && !/^control /.test(l));
    assert.ok(mine.length > 10, mine.length + ' lines');
    mine.forEach((l) => assert.ok(/^moods: /.test(l), l));
    const words = [];
    cat.catalog.moods.filter((m) => m.id !== 'check').forEach((m) => { words.push(m.id, m.name); });
    lines.forEach((l) => {
      assert.ok(l.indexOf(String(wall.port)) < 0 || /listening on port/.test(l), l);
      assert.ok(l.indexOf(TOKEN) < 0, l);
      words.forEach((w) => assert.ok(!new RegExp('\\b' + w.replace(/[-.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(l), w + ' in: ' + l));
    });
  });

  await stop(h);
  await wall.close();
  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* fine */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL (crash) ' + (e && e.stack)); process.exit(1); });
