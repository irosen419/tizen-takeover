/*
 * Tests for sync PR B, "the wall gets one door and a watcher":
 * pi/moods/controller.js raw() (Vibes' wall looks through the Moods
 * controller), the watcher (reads the board while the hub holds the wall and
 * lets go when it was changed outside the hub), the read at start, the room
 * readout's "outside" (pi/room.js) and pi/ambience.js's wallState hook.
 *
 *   node pi/moods-watch-test.js
 *
 * A pretend board in this file applies every body the hub posts, like WLED
 * does (a preset brings its own on and brightness). Fake timers and a counter
 * clock: no real time, no time zone. Nothing reaches a real wall, Home
 * Assistant or Govee.
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const ctl = require('./moods/controller');
const E = require('./moods/engine');
const room = require('./room');
const ambience = require('./ambience');

let passed = 0;
let failed = 0;
const tmpDirs = [];
const TODAY = { y: 2026, m: 3, d: 10 };
const URL0 = 'http://wall.test';
const WATCH = 4321; // the watcher's interval here (found in the timer list by it)

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n     ') : e));
  }
}

const tick = () => new Promise((r) => setImmediate(r));
async function settle() { for (let i = 0; i < 30; i++) await tick(); }
const copy = (o) => JSON.parse(JSON.stringify(o));

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-watch-'));
  tmpDirs.push(d);
  return d;
}

// Short waits (a preset settling) run at once; longer ones wait in .list.
function fakeTimers() {
  const list = [];
  return {
    list,
    setTimeout(fn, ms) {
      if (ms < 1000) return { real: setTimeout(fn, 0) };
      const h = { fn, ms };
      list.push(h);
      return h;
    },
    clearTimeout(h) {
      if (h && h.real) { clearTimeout(h.real); return; }
      const i = list.indexOf(h);
      if (i >= 0) list.splice(i, 1);
    },
    watches: () => list.filter((h) => h.ms === WATCH).length,
    // Runs the watcher's next read; false when none is waiting.
    runWatch() {
      const h = list.filter((x) => x.ms === WATCH)[0];
      if (!h) return false;
      list.splice(list.indexOf(h), 1);
      h.fn();
      return true;
    },
    runOther() {
      const h = list.filter((x) => x.ms !== WATCH)[0];
      if (!h) return false;
      list.splice(list.indexOf(h), 1);
      h.fn();
      return true;
    }
  };
}

// A pretend WLED: posts change its state as the board would.
const PRESETS = { 2: { on: true, bri: 200, fx: 9 }, 3: { on: true, bri: 77, fx: 0 }, 4: { on: true, bri: 150, fx: 65 } };
function fakeBoard() {
  const b = {
    st: { on: true, bri: 128, ps: -1, pl: -1, mainseg: 0, seg: [{ id: 0, fx: 0 }, { id: 1, fx: 0 }, { id: 2, fx: 0 }] },
    posts: [], gets: 0, down: false,
    presets: PRESETS,
    gate: null   // a promise: the next read of /json/state waits for it, then answers what the board shows then
  };
  const segOf = (id) => { let g = b.st.seg.filter((s) => s.id === id)[0]; if (!g) { g = { id, fx: 0 }; b.st.seg.push(g); } return g; };
  function apply(body) {
    if (Number.isInteger(body.ps)) {
      const p = b.presets[body.ps] || { on: true, bri: 100, fx: 0 };
      b.st.ps = body.ps;
      b.st.on = p.on;
      b.st.bri = p.bri;
      b.st.pl = p.pl ? body.ps : -1;
      b.st.seg.forEach((g) => { g.fx = p.fx; });
      return;
    }
    if (body.on !== undefined) b.st.on = body.on;
    if (body.bri !== undefined) { b.st.bri = body.bri; if (body.bri === 0) b.st.on = false; }
    if (Array.isArray(body.seg)) {
      body.seg.forEach((s, i) => {
        const g = segOf(Number.isInteger(s.id) ? s.id : i);
        if (s.fx !== undefined) g.fx = s.fx;
        if (s.pal !== undefined) g.pal = s.pal;
        if (Array.isArray(s.col)) g.col = s.col.map((c) => c.slice());
      });
    }
    b.st.ps = -1;
    if (Array.isArray(body.seg)) b.st.pl = -1; // a brightness alone leaves a playlist running
  }
  b.request = (method, url, body) => {
    const p = url.slice(URL0.length);
    if (b.down) return Promise.reject(Object.assign(new Error('network'), { kind: 'network' }));
    if (method === 'POST') {
      b.posts.push({ p, body: copy(body) });
      if (p === '/json/state') apply(body);
      return Promise.resolve({ status: 200, json: { success: true } });
    }
    if (p === '/json/state') {
      b.gets += 1;
      if (b.gate) { const g = b.gate; b.gate = null; return g.then(() => ({ status: 200, json: copy(b.st) })); }
      return Promise.resolve({ status: 200, json: copy(b.st) });
    }
    if (p === '/json/effects') return Promise.resolve({ status: 200, json: ['Solid', 'Ripple Peak', 'Gravimeter'] });
    if (p === '/json/palettes') return Promise.resolve({ status: 200, json: ['Default'] });
    if (p === '/json/cfg') return Promise.resolve({ status: 200, json: { um: {} } });
    if (p === '/presets.json') return Promise.resolve({ status: 200, json: {} });
    return Promise.resolve({ status: 404, json: null });
  };
  b.statePosts = () => b.posts.filter((x) => x.p === '/json/state').length;
  return b;
}

// The music lights store, as far as Moods uses it.
function fakeLights() {
  const s = { on: false, look: '' };
  return {
    changes: [],
    settings: () => ({ on: s.on, look: s.look }),
    change(x) { this.changes.push(x.look); s.look = x.look; },
    lookById: (id) => ({ id })
  };
}

function make(x) {
  const o = x || {};
  const board = o.board || fakeBoard();
  const timers = o.timers || fakeTimers();
  const clock = o.clock || { t: 1000000 };
  const logs = [];
  const puts = [];
  const c = ctl.createController(Object.assign({
    env: { WLED_URL: URL0 }, dataDir: o.dataDir || null, log: (s) => logs.push(String(s)), now: () => clock.t,
    request: board.request, timers, rng: () => 0.5, put: (d) => puts.push(d), today: () => TODAY,
    lights: o.lights || null, watchMs: WATCH, watchSettleMs: 2000, presetSettleMs: 0, presetPollMs: 1,
    engine: o.engine || null
  }, o.opt || {}));
  return { c, board, timers, clock, logs, puts };
}

// Past the settle after the hub's own write, then the watcher's read.
async function watchNow(h) {
  h.clock.t += 10000;
  const ran = h.timers.runWatch();
  await settle();
  return ran;
}

async function main() {
  await check('no watcher timer while nothing is held, one while a mood is on, none after close()', async () => {
    const h = make();
    h.c.start();
    await settle();
    assert.strictEqual(h.timers.watches(), 0, 'nothing held at start');
    assert.strictEqual(h.board.gets, 0, 'no read at start when nothing is held');
    await h.c.set('warm-glow', {});
    assert.strictEqual(h.timers.watches(), 1);
    await h.c.off({});
    await settle();
    assert.strictEqual(h.timers.watches(), 0, 'Mood off: nothing held, no timer');
    await h.c.set('warm-glow', {});
    assert.strictEqual(h.timers.watches(), 1);
    await h.c.close();
    assert.strictEqual(h.timers.watches(), 0, 'closed: no timer');
    assert.strictEqual(h.timers.runWatch(), false);
  });

  await check('own writes never let go: a mood, a brightness change, a preset that reports its own brightness', async () => {
    const h = make();
    h.c.start();
    await h.c.set('warm-glow', { bri: 50 });
    for (let i = 0; i < 3; i++) assert.ok(await watchNow(h), 'the watcher keeps reading');
    await h.c.bri(80);
    assert.ok(await watchNow(h));
    // rainforest is a preset mood (no renderer here): the preset brings bri 200, the hub caps it.
    await h.c.set('rainforest', {});
    assert.ok(await watchNow(h));
    await h.c.base('sections', {});
    assert.ok(await watchNow(h));
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.nowFlat().wall, 'sections');
    await h.c.base('off', {});
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.nowFlat().wall, 'off');
    assert.ok(!h.logs.some((l) => /let go|outside the hub/.test(l)), h.logs.join('\n'));
    assert.ok(h.board.gets >= 7, 'it did read');
    await h.c.close();
  });

  await check('no read while a change waits in the queue or just after the hub\'s own write; a write during a read drops it', async () => {
    const h = make();
    h.c.start();
    await h.c.set('warm-glow', {});
    const g0 = h.board.gets;
    assert.strictEqual(await h.c.watch(), 'skip', 'inside the settle after the set');
    h.clock.t += 10000;
    const p = h.c.bri(60);           // queued, not finished
    assert.strictEqual(await h.c.watch(), 'skip', 'a change in flight');
    await p;
    assert.strictEqual(h.board.gets, g0, 'no read was made');
    h.clock.t += 10000;
    h.board.st.bri = 5;               // an outside change ...
    const r = h.c.watch();
    await h.c.bri(70);                // ... that the hub's own write overtakes
    assert.strictEqual(await r, 'skip');
    assert.ok(h.c.nowFlat().on, 'still held');
    await h.c.close();
  });

  await check('outside off lets go: the mood is forgotten, nothing is sent, the room says outside', async () => {
    const lights = fakeLights();
    const h = make({ lights });
    h.c.start();
    await h.c.set('christmas', {});
    assert.ok(h.c.debug().state.snapshot, 'a snapshot is held');
    const posts = h.board.statePosts();
    h.board.st.on = false;           // the board's own page, a button, Home Assistant
    assert.ok(await watchNow(h));
    const s = h.c.debug().state;
    assert.deepStrictEqual([s.current, s.fx, s.base, s.snapshot, s.snapBase, s.raw], [null, null, null, null, null, null]);
    assert.ok(s.outside && s.outside.at > 0);
    assert.strictEqual(h.board.statePosts(), posts, 'nothing sent on letting go');
    assert.ok(h.logs.some((l) => l === 'moods: the wall was changed outside the hub (on); let go'), h.logs.join('\n'));
    assert.ok(h.logs.every((l) => /^moods: /.test(l)));
    assert.strictEqual(h.timers.watches(), 0, 'nothing held: the watcher stops');
    const v = h.c.roomView();
    assert.strictEqual(v.outside, true);
    const r = room.build({ wall: v, wallSeen: { reachable: true, on: false, bri: 0, at: h.clock.t } }, h.clock.t);
    assert.deepStrictEqual([r.wall.holder, r.wall.match, r.wall.wanted], ['outside', null, null]);
    assert.ok(/changed outside the hub/.test(r.wall.note));
    // Mood off now has nothing to put back (the old snapshot is gone).
    const off = await h.c.off({});
    assert.strictEqual(off.nothing, true);
    assert.strictEqual(h.board.statePosts(), posts);
    assert.strictEqual(h.c.nowFlat().stale, false, 'stale still computes');
    await h.c.close();
  });

  await check('an outside brightness, preset or effect change lets go', async () => {
    for (const change of [(st) => { st.bri = 20; }, (st) => { st.ps = 6; }, (st) => { st.seg[0].fx = 42; }]) {
      const h = make();
      h.c.start();
      await h.c.set('christmas', {});
      assert.ok(await watchNow(h));
      const posts = h.board.statePosts();
      change(h.board.st);
      assert.ok(await watchNow(h));
      assert.strictEqual(h.c.debug().state.current, null, h.logs.join('\n'));
      assert.strictEqual(h.c.roomView().outside, true);
      assert.strictEqual(h.board.statePosts(), posts);
      await h.c.close();
    }
  });

  await check('a wall that does not answer is not an outside change', async () => {
    const h = make();
    h.c.start();
    await h.c.set('christmas', {});
    h.board.down = true;
    assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.current, 'still held');
    assert.strictEqual(h.timers.watches(), 1, 'reads again later');
    await h.c.close();
  });

  await check('Sunrise: its own frames never let go; an outside off stops it and sends nothing more', async () => {
    const h = make();
    h.c.start();
    await h.c.set('sunrise', {});
    for (let k = 0; k < 8; k++) {
      assert.ok(h.timers.runOther(), 'a frame');
      await settle();
      assert.ok(await watchNow(h));
    }
    assert.ok(h.c.status().sunrise, 'still climbing');
    assert.ok(!h.logs.some((l) => /let go/.test(l)));
    const posts = h.board.statePosts();
    h.board.st.on = false;
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.debug().state.current, null);
    assert.strictEqual(h.c.debug().director, 0, 'no frame waits');
    assert.strictEqual(h.timers.list.length, 0, 'no timer at all');
    assert.strictEqual(h.board.statePosts(), posts);
    await h.c.close();
  });

  await check('a Pi-drawn mood: the renderer\'s own preset and brightness never let go; an outside off stops it and its thunder', async () => {
    let fake = null;
    const h = make({ engine: (hk) => { fake = E.createFakeEngine({ onExit: hk.onExit }); return fake; } });
    h.c.start();
    await h.c.set('rainforest-storm', {});
    assert.strictEqual(h.c.nowFlat().path, 'pi-drawn');
    assert.ok(h.c.debug().director > 0, 'automatic thunder waits');
    // The renderer selects preset 2 itself and streams (realtime) at its own brightness.
    Object.assign(h.board.st, { ps: 2, bri: 33, live: true });
    h.board.st.seg[0].fx = 9;
    assert.ok(await watchNow(h));
    assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.current, 'still held');
    const posts = h.board.statePosts();
    h.board.st.on = false;
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.debug().state.current, null);
    assert.strictEqual(h.c.debug().director, 0);
    assert.ok(fake.calls.some((x) => x.fn === 'stop'), 'the renderer stopped');
    assert.strictEqual(h.board.statePosts(), posts);
    await h.c.close();
  });

  await check('Lights follow\'s Crescendo: an outside off ends it as the stale path does, nothing re-armed', async () => {
    const h = make({ lights: fakeLights() });
    h.c.start();
    const r = await h.c.followFx('crescendo');
    assert.strictEqual(r.result, 'ok');
    assert.strictEqual(h.c.followFxId(), 'crescendo');
    h.board.st.live = true;
    h.board.st.bri = 250;            // the engine's frames: drawn, not compared
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.followFxId(), 'crescendo');
    const posts = h.board.statePosts();
    h.board.st.on = false;
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.followFxId(), '');
    assert.strictEqual(h.c.followActive(), false);
    assert.strictEqual(h.c.followTaken(), false);
    assert.strictEqual(h.board.statePosts(), posts);
    assert.strictEqual(h.timers.list.length, 0);
    await h.c.close();
  });

  await check('a Vibes look through the one door: the mood, its snapshot and its paired look end; checks refuse a bad body', async () => {
    const lights = fakeLights();
    const h = make({ lights });
    h.c.start();
    await h.c.set('christmas', {});
    assert.ok(h.c.debug().state.snapshot);
    const r = await h.c.raw({ on: true, bri: 90 }, {});
    assert.strictEqual(r.result, 'ok');
    const s = h.c.debug().state;
    assert.deepStrictEqual([s.current, s.fx, s.snapshot, s.base], [null, null, null, null]);
    assert.ok(s.raw);
    assert.deepStrictEqual(h.board.posts.slice(-1)[0].body, { on: true, bri: 90 });
    assert.strictEqual(h.c.nowFlat().name, 'Vibes look');
    assert.strictEqual(h.c.roomView().raw, true);
    assert.strictEqual(room.build({ wall: h.c.roomView(), wallSeen: null }, h.clock.t).wall.holder, 'hub');
    assert.ok(await watchNow(h), 'a Vibes look is watched');
    assert.ok(h.c.debug().state.raw, 'its own write matches');
    const n = h.board.statePosts();
    const off = await h.c.off({});
    assert.strictEqual(off.nothing, true, 'Mood off puts back no old snapshot');
    assert.strictEqual(h.board.statePosts(), n);
    // Only what pi/ambience.js would refuse too (item 1 below has what passes).
    for (const b of [{ on: true, tt: 5 }, { bri: 300 }, { seg: [{ id: 40, fx: 1 }] }, { seg: [{ start: 0, stop: 900 }] }, { ps: 251 }, {}]) {
      await assert.rejects(h.c.raw(b, {}), (e) => !!e.checks, JSON.stringify(b));
    }
    assert.strictEqual(h.board.statePosts(), n, 'nothing sent');
    h.board.st.bri = 10;
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.debug().state.raw, null, 'changed outside: let go of the Vibes look too');
    await h.c.close();
  });

  await check('Vibes (ambience.js): a chip goes through wallState, its off through wallOff, in order; null sends it as before', async () => {
    const h = make();
    h.c.start();
    await h.c.set('christmas', {});
    const dir = tmpDir();
    const calls = [];
    const am = ambience.createController({
      env: { configured: false, wledUrl: 'http://127.0.0.1:1' }, dataDir: dir, manual: true, now: () => h.clock.t, log: () => {},
      publish: () => {}, current: () => null, timeoutMs: 200,
      wallOff: () => { calls.push('off'); return h.c.base('off', {}).then(() => 'ok'); },
      wallState: (body) => { calls.push('state'); return h.c.raw(body, {}).then(() => 'ok', (e) => (e.checks ? 'refused' : null)); }
    });
    const a = am.applyMood('dim');
    const b = am.applyMood('off');
    assert.strictEqual((await a).result, 'ok');
    assert.strictEqual((await b).result, 'ok');
    assert.deepStrictEqual(calls, ['state', 'off']);
    assert.deepStrictEqual(h.board.posts.filter((x) => x.p === '/json/state').slice(-2).map((x) => x.body), [{ on: true, bri: 40 }, { on: false }]);
    assert.strictEqual(h.c.nowFlat().wall, 'off');
    assert.strictEqual(h.c.debug().state.snapshot, null);
    // A server with no moods controller answers null: sent here, as before (nothing listens, so no answer).
    const am2 = ambience.createController({
      env: { configured: false, wledUrl: 'http://127.0.0.1:1' }, dataDir: dir, manual: true, now: () => h.clock.t, log: () => {},
      publish: () => {}, current: () => null, timeoutMs: 200, wallState: () => null
    });
    assert.strictEqual((await am2.applyMood('dim')).result, 'no-answer');
    am.close && am.close();
    am2.close && am2.close();
    await h.c.close();
  });

  await check('restart: a held wall is read once first; a mismatch forgets it with nothing sent, a match keeps it', async () => {
    const dir = tmpDir();
    const board = fakeBoard();
    const clock = { t: 1000000 };
    const a = make({ dataDir: dir, board, clock });
    a.c.start();
    await a.c.set('christmas', {});
    await a.c.close();
    // Match: kept, and the watcher goes on.
    let b = make({ dataDir: dir, board, clock });
    const posts = board.statePosts();
    const g0 = board.gets;
    b.c.start();
    await settle();
    assert.strictEqual(board.gets, g0 + 1, 'one read at start');
    assert.strictEqual(b.c.nowFlat().id, 'christmas');
    assert.strictEqual(b.timers.watches(), 1);
    await b.c.close();
    // Changed while the hub was away: forgotten, nothing sent.
    board.st.bri = 3;
    b = make({ dataDir: dir, board, clock });
    b.c.start();
    await settle();
    assert.strictEqual(b.c.nowFlat().id, 'off');
    assert.strictEqual(b.c.roomView().outside, true);
    assert.strictEqual(b.c.debug().state.snapshot, null, 'Mood off will not put back an old snapshot');
    assert.ok(b.logs.some((l) => /changed while the hub was away/.test(l)));
    assert.strictEqual(board.statePosts(), posts, 'nothing sent');
    assert.strictEqual(b.timers.list.length, 0);
    await b.c.close();
    // The forgetting was saved.
    const c2 = make({ dataDir: dir, board, clock });
    c2.c.start();
    await settle();
    assert.strictEqual(c2.c.roomView().outside, true);
    await c2.c.close();
  });

  await check('restart part way up a sunrise: never resumed; an outside off forgets it', async () => {
    const dir = tmpDir();
    const board = fakeBoard();
    const clock = { t: 1000000 };
    const a = make({ dataDir: dir, board, clock });
    a.c.start();
    await a.c.set('sunrise', {});
    for (let k = 0; k < 3; k++) { assert.ok(a.timers.runOther()); await settle(); clock.t += 10000; }
    await a.c.close();
    const posts = board.statePosts();
    let b = make({ dataDir: dir, board, clock });
    b.c.start();
    await settle();
    assert.strictEqual(b.c.nowFlat().id, 'sunrise', 'on and close enough: kept');
    assert.strictEqual(b.c.resource().problem, 'sunrise', 'says it was interrupted');
    assert.strictEqual(b.timers.list.filter((x) => x.ms !== WATCH).length, 0, 'no frame waits');
    await b.c.close();
    board.st.on = false;
    b = make({ dataDir: dir, board, clock });
    b.c.start();
    await settle();
    assert.strictEqual(b.c.nowFlat().id, 'off');
    assert.strictEqual(board.statePosts(), posts);
    await b.c.close();
  });

  await check('1. Vibes chip bodies pi/ambience.js accepts pass the one door: no segment id, RGBW, presets past 6, ps -1, ps with seg', async () => {
    const h = make();
    h.c.start();
    const cases = [
      [{ on: true, seg: [{ fx: 3 }, { fx: 4 }] }, { on: true, seg: [{ id: 0, fx: 3 }, { id: 1, fx: 4 }] }],
      [{ on: true, seg: [{ id: 0, col: [[255, 120, 0, 40]] }] }, null],
      [{ on: true, ps: 12 }, null],
      [{ on: true, bri: 90, ps: -1 }, null],
      [{ ps: 4, seg: [{ id: 0, bri: 200 }] }, null],
      [{ on: true, bri: 255, transition: 7, seg: [{ col: [[1, 2, 3], [4, 5, 6, 7]], pal: 3, sx: 1, ix: 2, on: true, bri: 9 }] },
        { on: true, bri: 255, transition: 7, seg: [{ id: 0, col: [[1, 2, 3], [4, 5, 6, 7]], pal: 3, sx: 1, ix: 2, on: true, bri: 9 }] }]
    ];
    for (const [body, sent] of cases) {
      // pi/ambience.js itself accepts it as a Vibes mood.
      ambience.validateConfig({ moods: [{ id: 'm', name: 'M', state: copy(body) }] });
      const n = h.board.statePosts();
      assert.strictEqual(await ctl.doorAnswer(h.c.raw(copy(body), {})), 'ok', JSON.stringify(body));
      assert.strictEqual(h.board.statePosts(), n + 1, 'sent');
      assert.deepStrictEqual(h.board.posts.slice(-1)[0].body, sent || body);
      assert.ok(h.c.debug().state.raw);
    }
    // The checks still hold: a refused body is 'refused' at the door, never sent.
    assert.strictEqual(await ctl.doorAnswer(h.c.raw({ seg: [{ fx: 1 }, { id: 0, fx: 2 }], ps: 0 }, {})), 'ok', 'a repeated id and ps 0 pass, as Vibes allows');
    const n = h.board.statePosts();
    assert.strictEqual(await ctl.doorAnswer(h.c.raw({ seg: [{ col: [[1, 2]] }] }, {})), 'refused');
    assert.strictEqual(await ctl.doorAnswer(h.c.raw({ seg: new Array(17).fill(0).map(() => ({ fx: 0 })) }, {})), 'refused');
    assert.strictEqual(h.board.statePosts(), n);
    await h.c.close();
  });

  await check('2. a playlist, nightlight or realtime the hub did not start lets go; its own (a preset playlist, the renderer\'s grace) does not', async () => {
    for (const [what, set] of [['playlist', (st) => { st.pl = 3; st.ps = 5; }], ['nightlight', (st) => { st.nl = { on: true }; }], ['realtime', (st) => { st.live = true; }]]) {
      const h = make();
      h.c.start();
      await h.c.set('christmas', {});
      assert.ok(await watchNow(h));
      const posts = h.board.statePosts();
      set(h.board.st);
      assert.ok(await watchNow(h));
      assert.strictEqual(h.c.debug().state.current, null, what);
      assert.ok(h.logs.some((l) => l === 'moods: the wall was changed outside the hub (' + what + '); let go'), h.logs.join('\n'));
      assert.strictEqual(h.board.statePosts(), posts);
      await h.c.close();
    }
    // A preset the hub loaded starts a playlist of its own: its steps (other presets, brightness) are the hub's.
    const board = fakeBoard();
    board.presets = Object.assign({}, PRESETS, { 2: { on: true, bri: 200, fx: 9, pl: true } });
    const h = make({ board });
    h.c.start();
    await h.c.set('rainforest', {});
    assert.ok(board.st.pl >= 0, 'the board runs a playlist');
    assert.ok(await watchNow(h));
    Object.assign(board.st, { ps: 5, bri: 140 });
    board.st.seg[0].fx = 30;
    assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.current, 'its own playlist: kept');
    assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.current);
    await h.c.close();
    // The renderer stops (another mood): realtime for a few seconds after is still its own; later it is not.
    let fake = null;
    const h2 = make({ engine: (hk) => { fake = E.createFakeEngine({ onExit: hk.onExit }); return fake; } });
    h2.c.start();
    await h2.c.set('rainforest-storm', {});
    h2.board.st.live = true;
    assert.ok(await watchNow(h2));
    await h2.c.set('christmas', {});
    assert.ok(fake.calls.some((x) => x.fn === 'stop'));
    h2.clock.t += 3000;
    assert.ok(h2.timers.runWatch());
    await settle();
    assert.strictEqual(h2.c.nowFlat().id, 'christmas', 'realtime within the grace: kept');
    h2.clock.t += 10000;
    assert.ok(h2.timers.runWatch());
    await settle();
    assert.strictEqual(h2.c.debug().state.current, null, 'still realtime long after: something else streams');
    assert.ok(h2.logs.some((l) => /outside the hub \(realtime\)/.test(l)));
    await h2.c.close();
  });

  await check('3. an outside palette or colour change lets go; a colour read back a little off does not', async () => {
    const look = { on: true, bri: 90, seg: [{ id: 0, fx: 0, pal: 5, col: [[200, 40, 10]] }] };
    for (const [what, change, gone] of [
      ['palette', (g) => { g.pal = 6; }, true],
      ['colour', (g) => { g.col = [[20, 40, 200]]; }, true],
      ['colour', (g) => { g.col = [[203, 38, 10, 0]]; }, false]
    ]) {
      const h = make();
      h.c.start();
      await h.c.raw(copy(look), {});
      assert.ok(await watchNow(h));
      assert.ok(h.c.debug().state.raw, 'its own look matches');
      change(h.board.st.seg[0]);
      assert.ok(await watchNow(h));
      assert.strictEqual(!h.c.debug().state.raw, gone, what + ' ' + JSON.stringify(h.board.st.seg[0]));
      if (gone) assert.ok(h.logs.some((l) => l === 'moods: the wall was changed outside the hub (' + what + '); let go'), h.logs.join('\n'));
      await h.c.close();
    }
    // A mood's own colours and palettes match as sent.
    const h = make();
    h.c.start();
    await h.c.set('christmas', {});
    for (let i = 0; i < 2; i++) assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.current, h.logs.join('\n'));
    await h.c.close();
  });

  await check('4. restart part way up a sunrise: loose until the first read that answers, then strict', async () => {
    const dir = tmpDir();
    const board = fakeBoard();
    const clock = { t: 1000000 };
    const a = make({ dataDir: dir, board, clock });
    a.c.start();
    await a.c.set('sunrise', {});
    for (let k = 0; k < 3; k++) { assert.ok(a.timers.runOther()); await settle(); clock.t += 10000; }
    await a.c.close();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, ctl.STATE_FILE), 'utf8')).want || {};
    board.down = true;
    const b = make({ dataDir: dir, board, clock });
    b.c.start();
    await settle();
    assert.ok(b.logs.some((l) => /did not answer at start/.test(l)));
    board.down = false;
    // The frame the board shows is well past the one saved.
    board.st.bri = (Number.isInteger(saved.bri) ? saved.bri : 128) + 60;
    assert.ok(await watchNow(b));
    assert.strictEqual(b.c.nowFlat().id, 'sunrise', 'first read that answers: only on/off counts');
    board.st.bri -= 40;
    assert.ok(await watchNow(b));
    assert.strictEqual(b.c.nowFlat().id, 'off', 'after it: strict again');
    assert.ok(b.logs.some((l) => /outside the hub \(bri\)/.test(l)));
    await b.c.close();
  });

  await check('5. a read never lets go of what the hub took up meanwhile without a write (followFx after an outside off)', async () => {
    let seen = null;
    const h = make({ lights: fakeLights(), opt: { wledSeen: () => seen } });
    h.c.start();
    await h.c.set('christmas', {});
    seen = { reachable: true, on: false, bri: 0 };   // Ambience's own read: switched off outside
    h.clock.t += 10000;
    let open = null;
    h.board.gate = new Promise((r) => { open = r; });
    const w = h.c.watch();                         // the watcher's read waits on the board
    await settle();
    h.board.down = true;                           // Crescendo's own read fails: nothing is written
    await assert.rejects(h.c.followFx('crescendo'));
    assert.strictEqual(h.c.debug().state.base, 'off', 'forgotten as Wall off, no write');
    h.board.down = false;
    Object.assign(h.board.st, { on: true, bri: 20 });
    open();
    assert.strictEqual(await w, 'skip', 'what it held moved during the read');
    assert.strictEqual(h.c.debug().state.base, 'off', 'the Wall off is kept');
    assert.ok(!h.logs.some((l) => /let go/.test(l)), h.logs.join('\n'));
    await h.c.close();
  });

  await check('6. the door\'s answers: null only when Moods has no wall or a dry run; closing is no-answer, never sent raw', async () => {
    const h = make();
    h.c.start();
    const n = h.board.statePosts();
    const p = h.c.raw({ on: true, bri: 50 }, {});
    h.c.close();
    assert.strictEqual(await ctl.doorAnswer(p), 'no-answer');
    assert.strictEqual(h.board.statePosts(), n, 'nothing sent while closing');
    const none = make({ opt: { env: { WLED_URL: '' } } });
    none.c.start();
    assert.strictEqual(await ctl.doorAnswer(none.c.raw({ on: true }, {})), null, 'not set up: sent the old way');
    assert.strictEqual(await ctl.doorAnswer(none.c.base('off', {})), null);
    await none.c.close();
    const d = make();
    d.c.start();
    assert.strictEqual(await ctl.doorAnswer(d.c.raw({ on: true }, { dry: true })), null, 'a dry run');
    assert.strictEqual(await ctl.doorAnswer(d.c.raw({ on: 'yes' }, {})), 'refused');
    d.board.down = true;
    assert.strictEqual(await ctl.doorAnswer(d.c.raw({ on: true }, {})), 'no-answer');
    // Wall off falls back to the raw send unless the wall itself refused or did not answer.
    assert.strictEqual(await ctl.doorAnswer(Promise.reject(Object.assign(new Error('closing'), { status: 503 })), { off: true }), null, 'off while closing is sent raw');
    assert.strictEqual(await ctl.doorAnswer(Promise.reject(Object.assign(new Error('the wall refused'), { status: 502 })), { off: true }), 'refused');
    await d.c.close();
    // Through ambience: closing answers no-answer, so the chip is not sent raw.
    const e = make();
    e.c.start();
    e.c.close();
    const am = ambience.createController({
      env: { configured: false, wledUrl: 'http://127.0.0.1:1' }, dataDir: tmpDir(), manual: true, now: () => e.clock.t, log: () => {},
      publish: () => {}, current: () => null, timeoutMs: 200,
      wallState: (body) => ctl.doorAnswer(e.c.raw(body, {}))
    });
    assert.strictEqual((await am.applyMood('dim')).result, 'no-answer');
    am.close && am.close();
  });

  await check('7. a chip with on true and bri 0 (WLED turns off) is the hub\'s own off, not an outside change', async () => {
    const h = make();
    h.c.start();
    await h.c.raw({ on: true, bri: 0 }, {});
    assert.strictEqual(h.board.st.on, false, 'the board reports off');
    assert.strictEqual(h.c.debug().state.want.on, false);
    for (let i = 0; i < 2; i++) assert.ok(await watchNow(h));
    assert.ok(h.c.debug().state.raw, 'kept');
    h.board.st.on = true;                            // turned on outside
    assert.ok(await watchNow(h));
    assert.strictEqual(h.c.debug().state.raw, null);
    await h.c.close();
  });

  await check('older tests: with their own timers and no watchMs the watcher is off', async () => {
    const h = make({ opt: { watchMs: undefined } });
    h.c.start();
    await h.c.set('warm-glow', {});
    assert.strictEqual(h.timers.list.length, 0);
    await h.c.close();
  });

  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* gone */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
