/*
 * Tests for Crescendo, Lights follow's bar across the plant wall:
 * pi/lights/crescendo.js (the meter and its frames), its place in the music
 * lights engine (pi/lights/engine.js, settings.meter) and store, and the
 * Moods controller's side (followFx('crescendo'), meterMap, Mood off).
 * The server's side (POST /lights/follow, the engine's reply) is in
 * pi/moods-test.js. Run: node pi/crescendo-test.js
 *
 * Fakes only: synthetic sound, dev/mock-wall.js (a pretend WLED on
 * 127.0.0.1), fake capture and sockets. Nothing reaches a real wall. No
 * clock times and no time zones. Prints one line per check, then
 * "N passed, M failed".
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const CR = require('./lights/crescendo');
const engineLib = require('./lights/engine');
const settingsLib = require('./lights/settings');
const storeLib = require('./lights/store');
const C = require('./moods/catalog');
const ctl = require('./moods/controller');
const mockWall = require('../dev/mock-wall');

let passed = 0;
let failed = 0;
const dirs = [];
const cat = C.load(null);

async function check(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}
function tmpDir(seed) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cr-'));
  dirs.push(d);
  if (seed) fs.writeFileSync(path.join(d, ctl.STATE_FILE), JSON.stringify(seed));
  return d;
}

/* ---------- sound ---------- */

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const clip = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
// A held chord: loud but calm.
const chord = (a) => (t) => a * Math.sin(2 * Math.PI * 220 * t) + a * 0.5 * Math.sin(2 * Math.PI * 330 * t);
// Busy: noisy hits eight times a second over a quieter tone.
const busy = (a) => (t) => {
  const ph = (t * 8) % 1;
  return (ph < 0.06 ? a * 2 * (rnd() * 2 - 1) : 0) + a * 0.4 * Math.sin(2 * Math.PI * 220 * t) + (((t * 13) % 1) < 0.1 ? a * 0.3 * (rnd() * 2 - 1) : 0);
};
const silence = () => 0;
let clock = 0;
function blocks(gen, secs) {
  const out = [];
  for (let b = 0; b < Math.round(secs * 100); b++) {
    const s = new Int16Array(160);
    for (let i = 0; i < 160; i++) s[i] = clip(gen(clock + i / 16000));
    clock += 0.01;
    out.push(s);
  }
  return out;
}
function feed(m, gen, secs) { blocks(gen, secs).forEach((b) => m.block(b)); return m.level(); }
const mapOf = (bri) => CR.mapFromWall(cat.wall, C.bulbXY(cat.wall), bri || 153);
const litOf = (buf) => {
  const out = [];
  for (let i = 0; i * 3 + 2 < buf.length - 2; i++) if (buf[2 + i * 3] + buf[3 + i * 3] + buf[4 + i * 3] > 0) out.push(i);
  return out;
};
const maOf = (buf, map) => {
  let part = 0;
  for (let i = 0; i < map.x.length; i++) part += (buf[2 + i * 3] + buf[3 + i * 3] + buf[4 + i * 3]) / 255 * (map.power.ledMa / 3);
  return map.power.baseMa + part * map.bri / 255;
};

async function main() {
  /* ---------- the meter ---------- */

  await check('meter: silence draws nothing and sends nothing; music starts frames, which stop 2 s after it', () => {
    const m = CR.createMeter({});
    const l = feed(m, silence, 2);
    assert.strictEqual(l.fill, 0);
    assert.strictEqual(m.active(), false);
    feed(m, chord(8000), 1);
    assert.strictEqual(m.active(), true);
    feed(m, silence, 1.5);
    assert.strictEqual(m.active(), true, 'the tail');
    feed(m, silence, 1);
    assert.strictEqual(m.active(), false);
    assert.ok(m.level().fill < 0.05, 'the bar has fallen');
  });

  await check('meter: louder reads longer; a quieter passage after a loud one reads shorter', () => {
    const m = CR.createMeter({});
    const loud = feed(m, chord(8000), 6);
    const quiet = feed(m, chord(1500), 3);
    assert.ok(loud.fill > 0.5, JSON.stringify(loud));
    assert.ok(quiet.fill < loud.fill - 0.15, JSON.stringify([loud, quiet]));
    assert.ok(quiet.peak >= quiet.fill);
  });

  await check('meter: at the same loudness, busy and chaotic music fills more than a calm held chord', () => {
    const calm = feed(CR.createMeter({}), chord(8000), 8);
    const wild = feed(CR.createMeter({}), busy(8000), 8);
    assert.ok(calm.chaos < 0.15, JSON.stringify(calm));
    assert.ok(wild.chaos > 0.4, JSON.stringify(wild));
    assert.ok(wild.fill > calm.fill + 0.1, JSON.stringify([calm, wild]));
  });

  await check('map: every lit bulb of the real wall, left to right from 0 to 1; spare bulbs never drawn', () => {
    const map = mapOf(153);
    assert.strictEqual(map.x.length, cat.wall.leds);
    assert.strictEqual(map.x.filter((v) => v >= 0).length, cat.wall.lastLit + 1);
    cat.wall.spare.forEach((k) => assert.strictEqual(map.x[k], -1));
    assert.strictEqual(Math.min.apply(null, map.x.filter((v) => v >= 0)), 0);
    assert.strictEqual(Math.max.apply(null, map.x), 1);
    // The guitar canvas is on the left, the mic canvas on the right.
    const mean = (r) => { let s = 0; for (let i = r[0]; i <= r[1]; i++) s += map.x[i]; return s / (r[1] - r[0] + 1); };
    assert.ok(mean(cat.wall.zones['halo.guitar'].r[0]) < mean(cat.wall.zones['halo.drum'].r[0]));
    assert.ok(mean(cat.wall.zones['halo.drum'].r[0]) < mean(cat.wall.zones['halo.mic'].r[0]));
    assert.deepStrictEqual(map.power, { budgetMa: cat.wall.power.budgetMa, baseMa: cat.wall.power.baseMa, ledMa: cat.wall.power.ledMa });
    assert.ok(CR.cleanMap(JSON.parse(JSON.stringify(map))));
    [null, {}, { x: [], bri: 9, power: map.power }, Object.assign({}, map, { bri: 0 }), Object.assign({}, map, { x: [2] }),
      Object.assign({}, map, { power: { budgetMa: 100, baseMa: 200, ledMa: 55 } })].forEach((m, i) => assert.strictEqual(CR.cleanMap(m), null, String(i)));
  });

  await check('frames: DRGB with a 2 s fallback; the bar fills from the left, never the spare bulbs, inside the power budget', () => {
    const map = mapOf(255);
    const m = CR.createMeter({});
    feed(m, chord(1500), 2);
    const small = m.frame(map);
    assert.strictEqual(small.length, 2 + map.x.length * 3);
    assert.deepStrictEqual([small[0], small[1]], [2, CR.TIMEOUT_S]);
    const lit = litOf(small);
    assert.ok(lit.length > 0 && lit.length < map.x.length, String(lit.length));
    const maxLit = Math.max.apply(null, lit.map((i) => map.x[i]));
    map.x.forEach((x, i) => { if (x >= 0 && x < maxLit - 0.1) assert.ok(lit.indexOf(i) >= 0, 'bulb ' + i + ' left of the head is lit'); });
    feed(m, busy(16000), 6);
    const big = m.frame(map);
    assert.ok(litOf(big).length > lit.length, 'more of the wall');
    cat.wall.spare.forEach((k) => assert.strictEqual(big[2 + k * 3] + big[3 + k * 3] + big[4 + k * 3], 0));
    [small, big].forEach((f) => assert.ok(maOf(f, map) <= cat.wall.power.budgetMa, String(maOf(f, map))));
    // Frames made for a dim board still fit if the board is turned up before the engine hears of it.
    const dim = mapOf(60);
    const f = m.frame(dim);
    assert.ok(maOf(f, Object.assign({}, dim, { bri: 255 })) <= cat.wall.power.budgetMa, 'at full brightness too');
  });

  await check('choice: Crescendo in both languages within the text limits, no dashes, three colours', () => {
    const c = CR.CHOICE;
    assert.strictEqual(c.id, 'crescendo');
    assert.strictEqual(c.name, 'Crescendo');
    assert.ok(c.es && c.desc.length <= 90 && c.descEs.length <= 115);
    assert.ok(c.descEs.length <= Math.ceil(c.desc.length * 1.25) + 20);
    [c.desc, c.descEs].forEach((s) => assert.ok(!/[‐-―−]| - /.test(s), s));
    assert.strictEqual(c.swatch.length, 3);
  });

  /* ---------- the engine ---------- */

  function rig(o) {
    const sent = [];
    const logs = [];
    const cap = { on: false, started: 0 };
    const e = engineLib.createEngine({
      addresses: { lamp: 'x', bars: 'y' }, send: () => {}, now: () => 0, log: (s) => logs.push(s), delayMs: 0,
      capture: { start: () => { cap.on = true; cap.started++; }, stop: () => { cap.on = false; } },
      meter: o && o.noMeter ? null : { send: (b) => sent.push(b) }
    });
    let rev = 1;
    const settings = settingsLib.defaults();
    const hub = (f, meter) => {
      Object.assign(settings, f, { rev: ++rev });
      e.applyHub({ settings: Object.assign({}, settings), song: { bpm: 0 }, meter: meter === undefined ? (settings.meter ? mapOf(153) : null) : meter }, 0);
    };
    const play = (gen, secs) => blocks(gen, secs).forEach((b) => e.block(b));
    return { e, sent, logs, cap, hub, play };
  }

  await check('engine: Crescendo off (the default) neither listens nor draws', () => {
    const r = rig();
    r.hub({});
    r.play(chord(8000), 1);
    assert.strictEqual(r.sent.length, 0);
    assert.strictEqual(r.cap.started, 0);
    assert.deepStrictEqual(r.e.report().meter, { state: 'off', sent: 0 });
  });

  await check('engine: Crescendo on listens with music lights off, draws about 33 frames a second while music plays, then stops', () => {
    const r = rig();
    r.hub({ meter: true });
    assert.strictEqual(r.cap.on, true, 'listens');
    assert.strictEqual(r.e.session.isOn(), false, 'music lights stay off');
    r.play(silence, 1);
    assert.strictEqual(r.sent.length, 0, 'nothing in silence');
    r.play(chord(8000), 3);
    assert.ok(r.sent.length >= 95 && r.sent.length <= 101, String(r.sent.length));
    r.sent.forEach((b) => { assert.strictEqual(b[0], 2); assert.strictEqual(b.length, 2 + 164 * 3); });
    assert.strictEqual(r.e.report().meter.state, 'drawing');
    const n = r.sent.length;
    r.play(silence, 3);
    const after = r.sent.length;
    assert.ok(after > n && after - n <= 68, 'the 2 s tail only: ' + (after - n));
    r.play(silence, 1);
    assert.strictEqual(r.sent.length, after, 'nothing more in silence');
    assert.strictEqual(r.e.report().meter.state, 'waiting');
    assert.ok(r.logs.indexOf('music lights: Crescendo on') >= 0);
  });

  await check('engine: Crescendo off stops the frames at once (no leave packet: the board times out) and stops listening; never without a map or WLED_URL', () => {
    const r = rig();
    r.hub({ meter: true });
    r.play(chord(8000), 1);
    const before = r.sent.length;
    r.hub({ meter: false });
    assert.strictEqual(r.sent.length, before, 'nothing more, not even a leave packet');
    assert.strictEqual(r.cap.on, false);
    assert.ok(r.logs.indexOf('music lights: Crescendo off') >= 0);
    const n = r.sent.length;
    r.play(chord(8000), 1);
    assert.strictEqual(r.sent.length, n);
    const nomap = rig();
    nomap.hub({ meter: true }, null);
    nomap.play(chord(8000), 1);
    assert.strictEqual(nomap.sent.length, 0);
    assert.strictEqual(nomap.e.report().meter.state, 'nomap');
    assert.ok(nomap.logs.some((l) => /hub sent no wall map/.test(l)));
    const none = rig({ noMeter: true });
    none.hub({ meter: true });
    assert.strictEqual(none.e.report().meter.state, 'nowhere');
    assert.strictEqual(none.cap.on, false);
  });

  await check('engine --check: says where Crescendo draws without printing the address', () => {
    const lines = engineLib.check({ WLED_URL: 'http://192.168.9.9', WLED_SYNC_TO: 'multicast' });
    assert.ok(lines.indexOf('Crescendo (Lights follow\'s wall bar): draws on the plant wall in WLED_URL, port 21324') >= 0, lines.join('\n'));
    assert.ok(!lines.join(' ').includes('192.168.9.9'));
  });

  /* ---------- settings and store ---------- */

  await check('settings and store: meter defaults off, is never a person\'s setting, and the engine\'s reply carries the map only while on', () => {
    assert.strictEqual(settingsLib.defaults().meter, false);
    assert.strictEqual(settingsLib.clean({ meter: true }).meter, true);
    assert.strictEqual(settingsLib.clean({ meter: 'yes' }).meter, false);
    assert.throws(() => settingsLib.checkChange({ meter: true }), /not a music lights setting/);
    const logs = [];
    let map = mapOf(153);
    const s = storeLib.createStore({ dataDir: tmpDir(), log: (l) => logs.push(l), meterMap: () => map });
    assert.strictEqual(s.engineReport({}).meter, undefined);
    assert.strictEqual(s.followMeterOn(), true);
    assert.strictEqual(s.followMeterOn(), false);
    assert.deepStrictEqual(s.engineReport({}).meter, map);
    map = null;
    assert.strictEqual(s.engineReport({}).meter, null);
    assert.strictEqual(s.followMeterOff(), true);
    assert.strictEqual(s.followMeterOff(), false);
    assert.deepStrictEqual(logs, ['music lights: Crescendo on for Lights follow', 'music lights: Crescendo off']);
    assert.strictEqual(s.settings().on, false, 'music lights untouched');
  });

  /* ---------- the Moods controller ---------- */

  const wall = await mockWall.start();
  const mk = (dir) => ctl.createController({ env: { WLED_URL: wall.url }, dataDir: dir || tmpDir(), presetSettleMs: 0, presetPollMs: 5 });

  await check('controller: Crescendo is the first Lights follow choice, and still offered when the board\'s mic is off', async () => {
    wall.reset();
    const c = mk();
    const w = c.followWall();
    assert.strictEqual(w.effects[0].id, 'crescendo');
    assert.deepStrictEqual(Object.keys(w.effects[0]).sort(), ['desc', 'descEs', 'es', 'facts', 'id', 'name', 'swatch']);
    await c.close();
    const noMic = mk(tmpDir({ v: 1, probe: { at: 1, mic: false } }));
    assert.deepStrictEqual(noMic.followWall().effects.map((e) => e.id), ['crescendo']);
    await noMic.close();
  });

  await check('controller: follow\'s Crescendo sets the wall dark underneath (snapshot first), gives the engine its map, and Mood off puts the wall back', async () => {
    wall.reset();
    const dir = tmpDir();
    let c = mk(dir);
    assert.strictEqual(c.meterMap(), null);
    const r = await c.followFx('crescendo');
    assert.strictEqual(r.result, 'ok');
    assert.strictEqual(wall.calls[0].method, 'GET', 'the snapshot first');
    const body = wall.posts().slice(-1)[0];
    assert.strictEqual(body.on, true);
    const live = body.seg.filter((s) => s.stop !== 0);
    assert.strictEqual(live.length, cat.wall.live.segments.length);
    live.forEach((s) => { assert.strictEqual(s.fx, 0); assert.deepStrictEqual(s.col, [[0, 0, 0]]); });
    assert.deepStrictEqual([c.nowFlat().fx, c.nowFlat().name], ['crescendo', 'Crescendo']);
    assert.strictEqual(c.followFxId(), 'crescendo');
    assert.strictEqual(c.followActive(), true);
    const map = c.meterMap();
    assert.ok(CR.cleanMap(map));
    assert.strictEqual(map.bri, body.bri);
    // Changed outside the hub (switched off on the board's page): no map, so the engine stops drawing.
    wall.set({ on: false });
    await c.close();
    const seen = { reachable: true, on: true, bri: body.bri };
    const c3 = ctl.createController({ env: { WLED_URL: wall.url }, dataDir: dir, presetSettleMs: 0, presetPollMs: 5, wledSeen: () => seen });
    assert.ok(c3.meterMap(), 'not stale yet');
    seen.on = false;
    assert.strictEqual(c3.meterMap(), null, 'the wall was switched off outside the hub');
    await c3.close();
    wall.set({ on: true });
    c = mk(dir);
    await c.bri(30);
    assert.strictEqual(c.meterMap().bri, wall.posts().slice(-1)[0].bri, 'a brightness change reaches the map');
    assert.ok(c.meterMap().bri < map.bri);
    await c.close();
    const c2 = mk(dir);
    assert.strictEqual(c2.followFxId(), 'crescendo', 'kept across a restart');
    const e = await c2.followEnd();
    assert.strictEqual(e.result, 'ok');
    assert.strictEqual(c2.meterMap(), null);
    assert.strictEqual(c2.nowFlat().wall, '');
    await c2.close();
  });

  await check('controller: Crescendo is never someone\'s own wall effect; swaps with follow\'s board effects both ways; never over Ian\'s wall', async () => {
    wall.reset();
    const c = mk();
    let got = null;
    try { await c.fx('crescendo', {}); } catch (e) { got = e; }
    assert.ok(got && got.status === 409 && /only with Lights follow/.test(got.message));
    await c.followFx('crescendo');
    assert.strictEqual((await c.followFx('juggles')).result, 'ok');
    assert.strictEqual(c.followFxId(), 'juggles');
    assert.strictEqual(c.meterMap(), null);
    assert.strictEqual((await c.followFx('crescendo')).result, 'ok');
    assert.strictEqual(c.followFxId(), 'crescendo');
    await c.off({});
    await c.set('warm-glow', { pair: false });
    assert.strictEqual((await c.followFx('crescendo')).result, 'taken');
    assert.strictEqual(c.nowFlat().id, 'warm-glow');
    await c.off({});
    await c.close();
    const stray = mk(tmpDir({ v: 1, fx: { id: 'crescendo', at: 1, bri: 60, master: 153 } }));
    assert.strictEqual(stray.nowFlat().wall, '', 'a Crescendo not marked as follow\'s is not kept');
    await stray.close();
  });

  await wall.close();
  dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* gone */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
