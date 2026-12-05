/*
 * Tests for the Sunrise time lapse: pi/moods/sunrise.js (frames, colours,
 * power, the lamp and bars' looks), its controller timing (pi/moods/controller.js,
 * on fake timers and a counter clock: no real time, no time zone), the catalog
 * rules and ./hub's lines. Nothing reaches a real wall, Home Assistant or Govee.
 *
 *   node pi/moods-sunrise-test.js
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const C = require('./moods/catalog');
const W = require('./moods/compile');
const S = require('./moods/sunrise');
const ctl = require('./moods/controller');
const hubctl = require('./hubctl');
const looksLib = require('./lights/looks');

let passed = 0;
let failed = 0;
const tmpDirs = [];
const TODAY = { y: 2026, m: 3, d: 10 };
const URL0 = 'http://wall.test';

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
async function settle() { for (let i = 0; i < 20; i++) await tick(); }

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sun-'));
  tmpDirs.push(d);
  return d;
}

// Timers the test drives: short waits (a preset settling, under 1 s) run at
// once; frames wait in .list until run().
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
    run() { const h = list.shift(); if (h) h.fn(); return h; }
  };
}

function fakeWled() {
  const st = { on: true, bri: 128, ps: 2, seg: [{ id: 0, start: 0, stop: 50 }] };
  const fw = { posts: [], failNext: 0, st };
  fw.request = (method, url, body) => {
    const p = url.slice(URL0.length);
    if (method === 'POST' && fw.failNext > 0) { fw.failNext -= 1; return Promise.resolve({ status: 500, json: null }); }
    if (method === 'POST') { fw.posts.push(body); return Promise.resolve({ status: 200, json: { success: true } }); }
    if (p === '/json/state') return Promise.resolve({ status: 200, json: JSON.parse(JSON.stringify(st)) });
    if (p === '/json/effects') return Promise.resolve({ status: 200, json: ['Solid', 'Ripple Peak', 'Gravimeter'] });
    if (p === '/json/palettes') return Promise.resolve({ status: 200, json: ['Default', '* Colors 1&2'] });
    return Promise.resolve({ status: 404, json: null });
  };
  return fw;
}

// The music lights store, as far as Moods uses it.
function fakeLights(x) {
  const o = x || {};
  const s = { on: !!o.on, look: '' };
  const looks = { get: null };
  const lt = {
    changes: [],
    settings: () => ({ on: s.on, look: s.look }),
    change(b) {
      if (b.look && !(looks.get && looks.get().some((l) => l.id === b.look))) throw new Error('no such look');
      lt.changes.push(b.look);
      s.look = b.look;
    },
    lookById: () => null,
    setOn(v) { s.on = v; },
    looks
  };
  return lt;
}

const cat = C.load(null);
const mood = C.moodById(cat.catalog, 'sunrise');
const q = mood.sequence;
const N = S.steps(q);
const ctxAt = (pct) => ({ catalog: cat.catalog, wall: cat.wall, date: TODAY, fxIds: null, palIds: null, have: { mic: null }, briPct: pct });

async function main() {
  await check('the catalog: Sunrise is the Time lapse group\'s one mood, 15 minutes, a frame every 10 s, lamp and bars at 11', () => {
    assert.ok(mood, 'sunrise is in moods.json');
    assert.strictEqual(mood.group, 'timelapse');
    assert.deepStrictEqual(cat.catalog.moods.filter((m) => m.group === 'timelapse').map((m) => m.id), ['sunrise']);
    assert.strictEqual(q.minutes, 15);
    assert.strictEqual(q.goveeAt, 11);
    assert.strictEqual(N, 90);
    assert.deepStrictEqual(S.check(q), []);
    assert.ok(mood.es && mood.descEs && /á/.test(mood.descEs), 'Spanish with its accents');
  });

  await check('the catalog refuses a broken sunrise or a timelapse mood without one', () => {
    const bad = (f) => {
      const c = JSON.parse(JSON.stringify(cat.catalog));
      f(C.moodById(c, 'sunrise'), c);
      return C.validate(c, cat.wall);
    };
    assert.deepStrictEqual(bad(() => {}), []);
    assert.ok(bad((m) => { m.sequence.minutes = 2; }).some((p) => /minutes must be 5 to 60/.test(p)));
    assert.ok(bad((m) => { m.sequence.stepSeconds = 30; }).some((p) => /stepSeconds/.test(p)));
    assert.ok(bad((m) => { m.sequence.goveeAt = 15; }).some((p) => /goveeAt/.test(p)));
    assert.ok(bad((m) => { m.sequence.colors = [[0, '#ff0000'], [0.5, '#00ff00']]; }).some((p) => /end at 1/.test(p)));
    assert.ok(bad((m) => { m.halos.drum = 'h-warm'; }).some((p) => /follow the vases/.test(p)));
    assert.ok(bad((m) => { delete m.sequence; }).some((p) => /timelapse group holds/.test(p)));
    assert.ok(bad((m) => { m.group = 'wall'; }).some((p) => /timelapse group holds/.test(p)));
    assert.ok(bad((m) => { m.render = { type: 'pi-drawn', engine: 'mood', fps: 30, maxMa: 800 }; }).some((p) => /wled-effects/.test(p)));
  });

  await check('frames: very dim deep red at the start, warm gold at full at the end, never darker on the way up', () => {
    const f0 = S.frame(mood, ctxAt(100), 0);
    const fN = S.frame(mood, ctxAt(100), N);
    assert.strictEqual(f0.color, '#ff1e00');
    assert.strictEqual(fN.color, '#ffb46b');
    // Rising from the bottom lights only the lowest row at first, so its master starts a touch higher.
    assert.ok(f0.bri <= Math.round(255 * 0.07), 'starts very dim: ' + f0.bri);
    assert.strictEqual(fN.bri, 255, 'ends at the mood\'s full master');
    let prev = 0;
    for (let k = 0; k <= N; k++) {
      const f = S.frame(mood, ctxAt(100), k);
      assert.ok(f.bri >= prev, 'frame ' + k + ' not darker');
      prev = f.bri;
    }
    // Half way through the time it is still well under half: dawn is slow first.
    assert.ok(S.frame(mood, ctxAt(100), N / 2).bri < 255 * 0.35);
  });

  await check('every frame passes the safety checks and stays within the wall\'s power budget, at 10, 50 and 100%', () => {
    [10, 50, 100].forEach((pct) => {
      for (let k = 0; k <= N; k++) {
        const ctx = ctxAt(pct);
        const f = S.frame(mood, ctx, k);
        assert.deepStrictEqual(W.checkState(f.full, cat.wall), [], pct + '% frame ' + k + ' full');
        assert.deepStrictEqual(W.checkState(f.delta, cat.wall), [], pct + '% frame ' + k + ' delta');
        assert.ok(W.budgetMa(f.full, ctx) <= cat.wall.power.budgetMa + 0.5, pct + '% frame ' + k + ': ' + W.budgetMa(f.full, ctx) + ' mA');
        assert.ok(f.bri <= W.masterOf(pct), 'never above the mood\'s own master');
        const H = S.horizon(q, cat.wall, k / N);
        const rising = q.rise && H < S.heights(cat.wall).hi + q.rise.edge;
        if (rising) assert.strictEqual(f.delta.tt, 0, 'a rising frame lands at once: its segment ids move');
        else assert.ok(f.delta.tt > 0 && f.delta.tt <= 255);
        assert.ok(f.delta.transition === undefined, 'a one-off transition (tt), not the board\'s default');
      }
    });
  });

  await check('rising: the lowest row first, then up the wall by real height; lit bulbs stay lit; the glow band is the first red, dimmer', () => {
    assert.deepStrictEqual(q.rise, { minutes: 10, edge: 3, sky: '#0a1450', dawn: '#a8326e', dawnDepth: 4 });
    const h = S.heights(cat.wall);
    const hex = (c) => '#' + c.map((v) => ('0' + v.toString(16)).slice(-2)).join('');
    const skyish = (s) => [q.rise.sky, q.rise.dawn].indexOf(hex(s.col[0])) >= 0;
    // The bulbs the sun has reached (the sky and dawn bands are not).
    const litOf = (f) => {
      const out = {};
      f.full.seg.filter((s) => s.stop && !skyish(s)).forEach((s) => { for (let i = s.start; i < s.stop; i++) out[i] = s; });
      return out;
    };
    const anyOf = (f) => {
      const out = {};
      f.full.seg.filter((s) => s.stop).forEach((s) => { for (let i = s.start; i < s.stop; i++) out[i] = s; });
      return out;
    };
    const first = litOf(S.frame(mood, ctxAt(100), 0));
    const ids = Object.keys(first);
    assert.ok(ids.length > 0, 'the set is not a dark wall');
    ids.forEach((i) => assert.ok(h.y[i] <= h.lo + 1, 'only the lowest row at the start: bulb ' + i + ' at ' + h.y[i]));
    let prev = first;
    const riseFrames = Math.round(N * q.rise.minutes / q.minutes);
    for (let k = 1; k <= N; k++) {
      const f = S.frame(mood, ctxAt(100), k);
      const lit = litOf(f);
      Object.keys(prev).forEach((i) => assert.ok(lit[i], 'frame ' + k + ': bulb ' + i + ' went dark again'));
      const H = S.horizon(q, cat.wall, k / N);
      Object.keys(lit).forEach((i) => assert.ok(h.y[i] <= H + 1e-9, 'frame ' + k + ': bulb ' + i + ' above the horizon'));
      assert.ok(f.full.seg.filter((s) => s.stop).length <= cat.wall.live.maxSegments, 'frame ' + k + ' fits the wall\'s segments');
      if (k < riseFrames) {
        // Above the horizon: the night sky, with the dawn band just over it.
        const sky = f.full.seg.filter((s) => s.stop && hex(s.col[0]) === q.rise.sky);
        if (H < h.hi - q.rise.dawnDepth - 1) assert.ok(sky.length > 0, 'frame ' + k + ': a night sky above');
        sky.forEach((s) => { for (let i = s.start; i < s.stop; i++) assert.ok(h.y[i] > H, 'sky only above the horizon'); });
        f.full.seg.filter((s) => s.stop && hex(s.col[0]) === q.rise.dawn).forEach((s) => {
          for (let i = s.start; i < s.stop; i++) assert.ok(h.y[i] > H && h.y[i] - H < q.rise.dawnDepth + 1e-9, 'dawn just over the horizon');
        });
        assert.strictEqual(Object.keys(anyOf(f)).length, Object.keys(anyOf(S.frame(mood, ctxAt(100), N))).length, 'every bulb shows something');
      }
      if (k === Math.round(riseFrames / 2)) {
        const ys = Object.keys(lit).map((i) => h.y[i]);
        assert.ok(Math.max(...ys) < h.hi - 5, 'half way up at half the rise');
        const glow = f.full.seg.filter((s) => s.stop && s.col && s.col[0].join() === '255,30,0');
        assert.ok(glow.length > 0, 'a glow band in the first red');
      }
      prev = lit;
    }
    const whole = litOf(S.frame(mood, ctxAt(100), riseFrames));
    const flat = Object.assign({}, q);
    delete flat.rise;
    const all = litOf(S.frame(Object.assign({}, mood, { sequence: flat }), ctxAt(100), riseFrames));
    assert.deepStrictEqual(Object.keys(whole).sort(), Object.keys(all).sort(), 'the whole wall lit once the rise is done');
  });

  await check('rise is checked: { minutes, edge }, minutes within the sunrise, edge 0 to 12', () => {
    const base = JSON.parse(JSON.stringify(q));
    assert.deepStrictEqual(S.check(base), []);
    const without = Object.assign({}, base); delete without.rise;
    assert.deepStrictEqual(S.check(Object.assign({}, base, { rise: { minutes: 10, edge: 4 } })), [], 'sky and dawn are optional (dark above)');
    assert.ok(S.check(Object.assign({}, base, { rise: Object.assign({}, base.rise, { sky: 'blue' }) })).some((p) => /sky/.test(p)));
    assert.deepStrictEqual(S.check(without), []);
    assert.ok(S.check(Object.assign({}, base, { rise: { minutes: 20, edge: 4 } })).some((p) => /rise minutes/.test(p)));
    assert.ok(S.check(Object.assign({}, base, { rise: { minutes: 10, edge: 40 } })).some((p) => /edge/.test(p)));
    assert.ok(S.check(Object.assign({}, base, { rise: { minutes: 10 } })).some((p) => /rise is/.test(p)));
  });

  await check('the lamp and bars: nothing before minute 11, then fade in over a minute in the wall\'s colour, the mood\'s own look at the end', () => {
    const from = S.goveeFrom(q);
    assert.strictEqual(from, 66, 'minute 11 = frame 66');
    for (let k = 0; k < from; k++) assert.strictEqual(S.goveeLook(mood, k), null);
    const first = S.goveeLook(mood, from);
    assert.strictEqual(first.lamp.brightness, 1, 'comes on at the lowest');
    assert.deepStrictEqual(first.lamp.color, [255, 151, 57]);
    const looks = S.looks(mood);
    assert.strictEqual(looks.length, (N - from) / S.GOVEE_EVERY + 1);
    let prev = 0;
    looks.forEach((l) => {
      looksLib.check(l, 'sunrise look');
      assert.ok(l.lamp.brightness >= prev);
      prev = l.lamp.brightness;
      assert.ok(/^mood-sunrise-g\d+$/.test(l.id));
    });
    assert.deepStrictEqual(S.goveeLook(mood, N).lamp, mood.govee.look.lamp);
    assert.deepStrictEqual(S.goveeLook(mood, N).bars, mood.govee.look.bars);
  });

  await check('controller: frame 0 at once, then a frame every 10 s timed from the set; lamp and bars join at 11 min; done at 15', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    const lt = fakeLights();
    let clock = 5000000;
    const logs = [];
    const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: lt, log: (l) => logs.push(l) });
    lt.looks.get = c.looks;
    c.start();
    const dry = await c.set('sunrise', { dry: true });
    assert.strictEqual(dry.plan.sequence.kind, 'sunrise');
    assert.strictEqual(dry.plan.sequence.steps, N);
    assert.ok(dry.plan.sequence.maxMa <= cat.wall.power.budgetMa);
    assert.strictEqual(dry.plan.govee.later[0].minute, 11);
    assert.deepStrictEqual(dry.plan.checks, []);
    assert.strictEqual(fw.posts.length, 0, 'a dry run sends nothing');
    assert.match(hubctl.moodsDryText ? hubctl.moodsDryText(dry) : '', /lamp and bars join at minute 11/);

    const r = await c.set('sunrise');
    assert.strictEqual(r.result, 'ok');
    assert.strictEqual(r.govee, 'later');
    assert.deepStrictEqual(fw.posts, [S.frame(mood, ctxAt(100), 0).full], 'frame 0 alone');
    assert.deepStrictEqual(lt.changes, [], 'the lamp and bars wait');
    assert.strictEqual(tm.list.length, 1);
    assert.strictEqual(tm.list[0].ms, 10000);
    // A slow answer does not stretch the climb: frame k is due at set + k * 10 s.
    for (let k = 1; k <= N; k++) {
      clock += k === 1 ? 10400 : 10000;
      const h = tm.run();
      assert.ok(h, 'frame ' + k + ' scheduled');
      await settle();
      assert.deepStrictEqual(fw.posts[fw.posts.length - 1], S.frame(mood, ctxAt(100), k).delta, 'frame ' + k);
      if (k < N) assert.ok(tm.list[0].ms <= 10000 && tm.list[0].ms >= 9500, 'next in about 10 s: ' + tm.list[0].ms);
      if (k === 65) assert.deepStrictEqual(lt.changes, [], 'still no lamp and bars at frame 65');
      if (k === 66) assert.deepStrictEqual(lt.changes, ['mood-sunrise-g66'], 'minute 11: they join');
    }
    assert.strictEqual(tm.list.length, 0, 'then it holds: no more frames');
    assert.strictEqual(lt.changes[lt.changes.length - 1], 'mood-sunrise-g90');
    assert.strictEqual(lt.changes.length, 13);
    assert.ok(logs.indexOf('moods: time lapse finished') >= 0);
    assert.ok(logs.indexOf('moods: lamp and bars joined the time lapse') >= 0);
    assert.strictEqual(c.status().sunrise, null, 'done');
    assert.strictEqual(c.debug().state.current.sun.done, true);
    // Mood off clears the lamp and bars' look it left.
    await c.off();
    assert.strictEqual(lt.settings().look, '');
    await c.close();
  });

  await check('controller: Mood off, Wall off, another mood, a wall effect and close all stop it; nothing more is sent', async () => {
    const stops = [
      ['Mood off', (c) => c.off()],
      ['Wall off', (c) => c.base('off')],
      ['another mood', (c) => c.set('warm-glow', { pair: false })],
      ['a wall effect', (c) => c.fx('ripple-peak', {})],
      ['close', (c) => c.close()]
    ];
    for (const [what, stop] of stops) {
      const fw = fakeWled();
      const tm = fakeTimers();
      let clock = 1000;
      const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
      c.start();
      await c.set('sunrise', { pair: false });
      clock += 10000; tm.run(); await settle();
      const h = tm.list[0];
      assert.ok(h, what + ': running');
      await stop(c);
      assert.strictEqual(tm.list.indexOf(h), -1, what + ': the next frame is cancelled');
      const n = fw.posts.length;
      clock += 10000; h.fn(); await settle();
      assert.strictEqual(fw.posts.length, n, what + ': a frame that fires late sends nothing');
      if (what !== 'close') { assert.strictEqual(c.status().sunrise, null, what); await c.close(); }
    }
  });

  await check('controller: a brightness change moves the end of the climb, sent at the frame it is on; pairing off keeps the lamp and bars out', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    const lt = fakeLights();
    let clock = 1000;
    const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: lt });
    lt.looks.get = c.looks;
    c.start();
    await c.set('sunrise', { pair: false });
    for (let k = 1; k <= 30; k++) { clock += 10000; tm.run(); await settle(); }
    await c.bri(50);
    assert.deepStrictEqual(fw.posts[fw.posts.length - 1], { bri: S.frame(mood, ctxAt(50), 30).bri }, 'frame 30 at 50%');
    assert.strictEqual(tm.list.length, 1, 'brightness does not stop the climb');
    for (let k = 31; k <= N; k++) { clock += 10000; tm.run(); await settle(); }
    assert.deepStrictEqual(fw.posts[fw.posts.length - 1], S.frame(mood, ctxAt(50), N).delta, 'ends at 50%');
    assert.strictEqual(fw.posts[fw.posts.length - 1].bri, W.masterOf(50));
    assert.deepStrictEqual(lt.changes, [], 'pairing off: the lamp and bars left alone');
    await c.close();
  });

  await check('controller: music lights on keeps the lamp and bars out; pairing switched on part way joins at the frame it is on', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    const lt = fakeLights({ on: true });
    let clock = 1000;
    const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: lt });
    lt.looks.get = c.looks;
    c.start();
    const r = await c.set('sunrise');
    assert.strictEqual(r.govee, 'music');
    for (let k = 1; k <= 70; k++) { clock += 10000; tm.run(); await settle(); }
    assert.deepStrictEqual(lt.changes, [], 'music lights on: nothing given');
    lt.setOn(false);
    for (let k = 71; k <= 72; k++) { clock += 10000; tm.run(); await settle(); }
    assert.deepStrictEqual(lt.changes, ['mood-sunrise-g72'], 'music off: they join at the next change');
    await c.close();
    // Pairing off at the set, on at frame 40 (before minute 11): they wait, then join.
    const fw2 = fakeWled();
    const tm2 = fakeTimers();
    const lt2 = fakeLights();
    const c2 = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm2, now: () => clock, today: () => TODAY, request: fw2.request, lights: lt2 });
    lt2.looks.get = c2.looks;
    c2.start();
    await c2.set('sunrise', { pair: false });
    for (let k = 1; k <= 40; k++) { clock += 10000; tm2.run(); await settle(); }
    await c2.screenSet({ id: 'sunrise', pair: true, step: true });
    assert.deepStrictEqual(lt2.changes, [], 'before minute 11: nothing yet');
    for (let k = 41; k <= 66; k++) { clock += 10000; tm2.run(); await settle(); }
    assert.deepStrictEqual(lt2.changes, ['mood-sunrise-g66']);
    // Pairing switched on after minute 11 takes the look of the frame it is on.
    await c2.screenSet({ id: 'sunrise', pair: false, step: true });
    for (let k = 67; k <= 71; k++) { clock += 10000; tm2.run(); await settle(); }
    assert.deepStrictEqual(lt2.changes, ['mood-sunrise-g66'], 'pairing off: left alone');
    await c2.screenSet({ id: 'sunrise', pair: true, step: true });
    assert.deepStrictEqual(lt2.changes, ['mood-sunrise-g66', 'mood-sunrise-g70']);
    await c2.close();
  });

  await check('controller: the lamp or bars switched on or off since the start are left alone at minute 11; unchanged (or not known) they join', async () => {
    const run = async (lamps, flip) => {
      const fw = fakeWled();
      const tm = fakeTimers();
      const lt = fakeLights();
      const logs = [];
      let clock = 1000;
      let reads = 0;
      const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: lt, log: (l) => logs.push(l),
        lampsOn: () => { reads += 1; return lamps ? Promise.resolve(Object.assign({}, lamps)) : Promise.reject(new Error('no HA')); } });
      lt.looks.get = c.looks;
      c.start();
      await c.set('sunrise');
      await settle();
      if (flip) flip(lamps);
      for (let k = 1; k <= 72; k++) { clock += 10000; tm.run(); await settle(); }
      await c.close();
      return { changes: lt.changes, logs, reads };
    };
    let r = await run({ lamp: false, bars: false });
    assert.deepStrictEqual(r.changes.slice(0, 2), ['mood-sunrise-g66', 'mood-sunrise-g68'], 'unchanged: they join at minute 11 as before');
    assert.strictEqual(r.reads, 2, 'read at the start and once before joining');
    r = await run({ lamp: true, bars: true }, (l) => { l.lamp = false; });
    assert.deepStrictEqual(r.changes, [], 'the lamp switched off after it started: both left alone');
    assert.ok(r.logs.indexOf('moods: lamp or bars switched on or off since the time lapse started, it leaves them alone') >= 0);
    r = await run({ lamp: false, bars: false }, (l) => { l.bars = true; });
    assert.deepStrictEqual(r.changes, [], 'switched on another way: left alone too');
    r = await run({ lamp: null, bars: false }, (l) => { l.lamp = true; });
    assert.deepStrictEqual(r.changes.slice(0, 1), ['mood-sunrise-g66'], 'not known at the start: no check for that light');
    r = await run(null);
    assert.deepStrictEqual(r.changes.slice(0, 1), ['mood-sunrise-g66'], 'Home Assistant not answering: as before');
  });

  await check('controller: three frames in a row not taken stop it (problem "sunrise"); one missed frame is made up by the next', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    let clock = 1000;
    const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
    c.start();
    await c.set('sunrise', { pair: false });
    fw.failNext = 1;
    clock += 10000; tm.run(); await settle();
    assert.strictEqual(tm.list.length, 1, 'one miss: it goes on');
    clock += 10000; tm.run(); await settle();
    assert.deepStrictEqual(fw.posts[fw.posts.length - 1], S.frame(mood, ctxAt(100), 2).delta);
    fw.failNext = 3;
    for (let i = 0; i < 3; i++) { clock += 10000; tm.run(); await settle(); }
    assert.strictEqual(tm.list.length, 0, 'three misses: stopped');
    assert.strictEqual(c.status().problem, 'sunrise');
    assert.match(hubctl.moodsLine(c.status()), /stopped part way/);
    await c.close();
  });

  await check('review fixes: a stop the wall does not answer ends the climb; the lamp and bars set another way are left alone; a missed last frame is tried again', async () => {
    // A Mood off the wall does not take: no frames left, and it no longer says it climbs.
    {
      const fw = fakeWled();
      const tm = fakeTimers();
      let clock = 1000;
      const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
      c.start();
      await c.set('sunrise', { pair: false });
      clock += 10000; tm.run(); await settle();
      fw.failNext = 5;
      await assert.rejects(() => c.off(), /did not take|did not answer|refused/);
      assert.strictEqual(tm.list.length, 0);
      assert.strictEqual(c.status().sunrise, null, 'not shown as climbing');
      await c.close();
    }
    // The lamp and bars picked another way after they joined: never painted over.
    {
      const fw = fakeWled();
      const tm = fakeTimers();
      const lt = fakeLights();
      let clock = 1000;
      const logs = [];
      const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: lt, log: (l) => logs.push(l) });
      lt.looks.get = () => c.looks().concat([{ id: 'chill' }]);
      c.start();
      await c.set('sunrise');
      for (let k = 1; k <= 68; k++) { clock += 10000; tm.run(); await settle(); }
      assert.deepStrictEqual(lt.changes, ['mood-sunrise-g66', 'mood-sunrise-g68']);
      lt.change({ look: 'chill' });
      for (let k = 69; k <= N; k++) { clock += 10000; tm.run(); await settle(); }
      assert.deepStrictEqual(lt.changes, ['mood-sunrise-g66', 'mood-sunrise-g68', 'chill'], 'left alone');
      assert.ok(logs.indexOf('moods: lamp and bars were set another way, the time lapse leaves them alone') >= 0);
      assert.strictEqual(fw.posts[fw.posts.length - 1].bri, 255, 'the wall still climbs to the end');
      await c.close();
    }
    // The last frame missed once: sent again a step later, then done.
    {
      const fw = fakeWled();
      const tm = fakeTimers();
      let clock = 1000;
      const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
      c.start();
      await c.set('sunrise', { pair: false });
      for (let k = 1; k < N; k++) { clock += 10000; tm.run(); await settle(); }
      fw.failNext = 1;
      clock += 10000; tm.run(); await settle();
      assert.strictEqual(tm.list.length, 1, 'tried again');
      assert.strictEqual(tm.list[0].ms, 10000);
      clock += 10000; tm.run(); await settle();
      assert.deepStrictEqual(fw.posts[fw.posts.length - 1], S.frame(mood, ctxAt(100), N).delta);
      assert.strictEqual(c.debug().state.current.sun.done, true);
      await c.close();
    }
  });

  await check('a restart part way sends nothing and says the sunrise stopped; set again starts over', async () => {
    const dir = tmpDir();
    const fw = fakeWled();
    const tm = fakeTimers();
    let clock = 1000;
    const mk = () => ctl.createController({ env: { WLED_URL: URL0 }, dataDir: dir, timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
    const c = mk();
    c.start();
    await c.set('sunrise', { pair: false });
    for (let k = 1; k <= 5; k++) { clock += 10000; tm.run(); await settle(); }
    await c.close();
    const n = fw.posts.length;
    const logs = [];
    const c2 = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: dir, timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights(), log: (l) => logs.push(l) });
    c2.start();
    assert.strictEqual(fw.posts.length, n, 'nothing sent at start');
    assert.strictEqual(tm.list.length, 0);
    assert.strictEqual(c2.status().problem, 'sunrise');
    assert.ok(logs.indexOf('moods: the time lapse was interrupted by a restart; set it again to start over') >= 0);
    await c2.set('sunrise', { pair: false });
    assert.strictEqual(c2.status().problem, '');
    assert.strictEqual(c2.status().sunrise.frame, 0);
    await c2.close();
  });

  await check('./hub lines: the set says when it is full and how to stop it; status shows the frame', async () => {
    const fw = fakeWled();
    const tm = fakeTimers();
    let clock = 1000;
    const c = ctl.createController({ env: { WLED_URL: URL0 }, dataDir: tmpDir(), timers: tm, now: () => clock, today: () => TODAY, request: fw.request, lights: fakeLights() });
    c.start();
    const r = await c.set('sunrise');
    assert.strictEqual(hubctl.moodsSetText(r, 'Sunrise'), 'Sunrise has started: very dim now, full in 15 minutes (lamp and bars join part way). Mood off or Wall off stops it.');
    clock += 10000; tm.run(); await settle();
    assert.match(hubctl.moodsLine(Object.assign(c.status(), { now: Object.assign({ name: 'Sunrise' }, c.status().now) })), /Sunrise frame 1 of 90/);
    await c.close();
  });

  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* fine */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL (crash) ' + (e && e.stack)); process.exit(1); });
