/*
 * Tests for the wall effects (pi/moods/effects.json and effects.js, compileEffect in
 * compile.js, the controller's fx command and its doors). Run: node pi/moods-fx-test.js
 *
 * Fakes only: dev/mock-wall.js is a pretend WLED on 127.0.0.1 that records every
 * call. Nothing reaches a real wall, Home Assistant or Govee. No clock times and
 * no time zones. Prints one line per check, then "N passed, M failed".
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const mockWall = require('../dev/mock-wall');
const ctl = require('./moods/controller');
const FX = require('./moods/effects');
const W = require('./moods/compile');
const C = require('./moods/catalog');
const hubctl = require('./hubctl');
const mailbox = require('./mailbox');

let passed = 0;
let failed = 0;
const dirs = [];
const cat = C.load(null);
const fx = FX.load().data;

async function check(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

function tmpDir(seed) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-fx-'));
  dirs.push(d);
  if (seed) fs.writeFileSync(path.join(d, ctl.STATE_FILE), JSON.stringify(seed));
  return d;
}
const mk = (w, dir, extra) => ctl.createController(Object.assign({ env: { WLED_URL: w.url }, dataDir: dir || tmpDir(), presetSettleMs: 0, presetPollMs: 5 }, extra || {}));
const expectFail = async (p, status, words) => {
  let got = null;
  try { await p; } catch (e) { got = e; }
  assert.ok(got, 'it should have been refused');
  assert.strictEqual(got.status, status, 'status: ' + (got && got.message));
  if (words) assert.ok(got.message.indexOf(words) >= 0, 'message: ' + got.message);
};
const bodies = (w) => w.posts();

async function main() {
  const wall = await mockWall.start();
  const live = cat.wall.live;

  await check('effects.json: 16 effects (8 for sound), 4 saved presets, checked data', () => {
    assert.deepStrictEqual(FX.load().problems, []);
    assert.strictEqual(fx.effects.length, 16);
    assert.strictEqual(fx.effects.filter((e) => e.mic).length, 8);
    assert.strictEqual(fx.effects.filter((e) => e.group === 'sound').length, 8);
    assert.strictEqual(fx.presets.length, 4);
    ['Ripple Peak', 'Gravimeter', 'Puddlepeak', 'Juggles', 'Midnoise', 'Noisemeter', 'Freqwave', 'Waterfall', 'Aurora', 'Pacifica', 'Colorwaves', 'Twinklefox', 'Candle', 'Fairytwinkle', 'Lighthouse', 'Breathe']
      .forEach((n) => assert.ok(fx.effects.some((e) => e.fx === n), n));
    assert.ok(fx.colorSets.some((c) => c.id === 'ember-ash' && c.col.length === 3), 'the reds, oranges and grays set');
    assert.deepStrictEqual(fx.presets.map((p) => p.preset), ['Slow forest', 'Deep sea shimmer', 'Lake 1', 'Lake 2']);
  });

  await check('effects.json: a bad file is refused (dash, too long, unknown color set, sound without mic)', () => {
    const bad = JSON.parse(JSON.stringify(fx));
    bad.effects[0].name = 'Ripple - Peak';
    bad.effects[1].descEs = 'x'.repeat(116);
    bad.effects[2].colors = 'nope';
    bad.effects[3].mic = false;
    bad.effects[4].sx = 300;
    const p = FX.validate(bad);
    assert.ok(p.some((m) => /dash/.test(m)) && p.some((m) => /over 115/.test(m)) && p.some((m) => /not a color set/.test(m)) && p.some((m) => /not marked mic/.test(m)) && p.some((m) => /sx and ix/.test(m)), p.join(' | '));
  });

  await check('wall.json: selectPresets are not protected ones; checkState allows exactly those', () => {
    assert.deepStrictEqual(live.selectPresets, [4, 5, 6]);
    assert.deepStrictEqual(W.checkState({ on: true, ps: 5 }, cat.wall), []);
    assert.ok(W.checkState({ on: true, ps: 7 }, cat.wall).length > 0);
    assert.ok(W.checkState({ on: true, ps: 0 }, cat.wall).length > 0);
  });

  await check('compileEffect: live segments only, every other id deleted, inside the power budget, flash capped', () => {
    const ctx = { catalog: cat.catalog, wall: cat.wall, briPct: 100 };
    const e = FX.byId(fx, 'ripple-peak');
    const c = FX.pickColors(fx, e, null);
    const r = W.compileEffect({ fxId: 148, palId: null, col: c.col, peak: c.peak, sx: 128, ix: 128, flash: true }, ctx);
    const b = r.bodies[0];
    assert.deepStrictEqual(W.checkState(b, cat.wall), []);
    assert.strictEqual(b.seg.length, 32);
    live.segments.forEach((s) => { const g = b.seg[s.id]; assert.ok(g.start === s.start && g.stop === s.stop && g.fx === 148 && g.col.length === 3 && g.col[0].length === 3); });
    for (let i = 3; i < 32; i++) assert.deepStrictEqual(b.seg[i], { id: i, stop: 0 });
    assert.ok(r.budget.ma <= cat.wall.power.budgetMa + 1, 'ma ' + r.budget.ma);
    assert.ok(r.budget.flash < 1, 'a flash effect is capped to the flash budget: ' + JSON.stringify(r.budget));
    const g = FX.byId(fx, 'gravimeter');
    const gc = FX.pickColors(fx, g, 'ember-ash');
    const r2 = W.compileEffect({ fxId: 132, palId: 3, col: gc.col, peak: gc.peak, sx: 128, ix: 128, flash: false }, ctx);
    assert.ok(r2.budget.scale < 1 && r2.budget.ma <= cat.wall.power.budgetMa + 1, 'a bright wall is scaled into the budget: ' + JSON.stringify(r2.budget));
    assert.strictEqual(r2.bodies[0].seg[0].pal, 3);
    Object.keys(b.seg[0]).forEach((k) => assert.ok(W.SEG_KEYS.indexOf(k) >= 0, 'key ' + k));
    const dim = W.compileEffect({ fxId: 148, palId: null, col: c.col, peak: c.peak, sx: 128, ix: 128, flash: true }, Object.assign({}, ctx, { briPct: 50 })).bodies[0];
    assert.strictEqual(dim.bri, 128);
  });

  await check('fx: names resolved on the board, a snapshot first, safe bodies, color and palette by name', async () => {
    wall.reset();
    const c = mk(wall);
    const r = await c.fx('gravimeter', {});
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.result, 'ok');
    const paths = wall.calls.map((x) => x.method + ' ' + x.path);
    assert.ok(paths.indexOf('GET /json/state') >= 0 && paths.indexOf('GET /json/state') < paths.findIndex((x) => /^POST/.test(x)), 'snapshot before the first change');
    assert.ok(paths.indexOf('GET /json/effects') >= 0 && paths.indexOf('GET /json/palettes') >= 0);
    const ps = bodies(wall);
    assert.strictEqual(ps.length, 1);
    assert.deepStrictEqual(W.checkState(ps[0], cat.wall), []);
    const names = await (await fetch(wall.url + '/json/effects')).json();
    const pals = await (await fetch(wall.url + '/json/palettes')).json();
    assert.strictEqual(names[ps[0].seg[0].fx], 'Gravimeter');
    assert.strictEqual(pals[ps[0].seg[0].pal], '* Colors 1&2');
    assert.strictEqual(ps[0].bri, 128);
    assert.ok(r.budget.ma > 0 && r.budget.ma <= cat.wall.power.budgetMa + 1);
    await c.close();
  });

  await check('fx: moves with the board (an effect number that changed is found by name)', async () => {
    wall.reset();
    wall.effects((n) => { const i = n.indexOf('Candle'); n[i] = 'FX moved'; n[170] = 'Candle'; return n; });
    const c = mk(wall);
    await c.fx('candle', {});
    assert.strictEqual(bodies(wall)[0].seg[0].fx, 170);
    wall.reset();
    await c.close();
  });

  await check('fx: now shows it (wall fx:<id>, name), the TV still sees no mood, and a restart keeps it', async () => {
    wall.reset();
    const dir = tmpDir();
    const c = mk(wall, dir);
    await c.fx('ripple-peak', {});
    const n = c.nowFlat();
    assert.strictEqual(n.wall, 'fx:ripple-peak');
    assert.strictEqual(n.fx, 'ripple-peak');
    assert.strictEqual(n.name, 'Ripple Peak');
    assert.strictEqual(n.id, 'off');
    assert.strictEqual(n.on, false);
    assert.strictEqual(c.resource().now.wall, 'fx:ripple-peak');
    assert.strictEqual(c.status().fx.on, 'ripple-peak');
    assert.strictEqual(c.status().fx.items.length, 20);
    assert.strictEqual(c.status().fx.colorSets.length, 9);
    await c.close();
    const c2 = mk(wall, dir);
    assert.strictEqual(c2.nowFlat().wall, 'fx:ripple-peak', 'kept across a restart');
    await c2.close();
  });

  await check('fx: a color set, speed, strength and brightness change the effect on now and keep the rest', async () => {
    wall.reset();
    const c = mk(wall);
    await c.fx('ripple-peak', { bri: 70 });
    await c.fx(null, { colors: 'forest' });
    let b = bodies(wall).slice(-1)[0];
    assert.strictEqual(b.bri, Math.round(255 * 0.7));
    assert.deepStrictEqual(b.seg[0].col[0], C.hexToRgb('#2f9e55'));
    await c.fx(null, { speed: 200, strength: 60 });
    b = bodies(wall).slice(-1)[0];
    assert.ok(b.seg[0].sx === 200 && b.seg[0].ix === 60 && b.seg[0].col[0][1] === 0x9e);
    await c.bri(30, null, {});
    b = bodies(wall).slice(-1)[0];
    assert.ok(b.bri === Math.round(255 * 0.3) && b.seg[0].sx === 200, 'a brightness is the effect\'s while no mood is on');
    assert.strictEqual(c.nowFlat().wall, 'fx:ripple-peak');
    await c.close();
  });

  await check('fx: refused with a plain reason, nothing sent', async () => {
    wall.reset();
    const c = mk(wall);
    await expectFail(c.fx('no-such', {}), 400, 'no wall effect');
    await expectFail(c.fx('pacifica', { colors: 'forest' }), 400, 'own colors');
    await expectFail(c.fx('ripple-peak', { colors: 'nope' }), 400, 'color set');
    await expectFail(c.fx('ripple-peak', { bri: 5 }), 400, '10 to 100');
    await expectFail(c.fx('ripple-peak', { speed: 300 }), 400, '0 to 255');
    await expectFail(c.fx('lake-1', { colors: 'forest' }), 400, 'only a brightness');
    await expectFail(c.fx(null, { colors: 'forest' }), 409, 'no wall effect is on');
    assert.strictEqual(wall.calls.length, 0);
    await c.close();
  });

  await check('fx: the board lacks the effect or the preset, or has no microphone: refused, nothing changed', async () => {
    wall.reset();
    wall.effects((n) => n.map((x) => (x === 'Aurora' ? 'Something else' : x)));
    const c = mk(wall);
    await expectFail(c.fx('aurora', {}), 409, 'no effect called Aurora');
    assert.strictEqual(wall.posts().length, 0);
    assert.strictEqual((c.nowFlat().fx || ''), '');
    await c.close();
    wall.reset();
    const noMic = mk(wall, tmpDir({ v: 1, probe: { at: 1, mic: false } }));
    await expectFail(noMic.fx('gravimeter', {}), 409, 'no microphone');
    await noMic.fx('candle', {});
    assert.strictEqual(noMic.nowFlat().fx, 'candle', 'a calm effect needs none');
    await noMic.close();
  });

  await check('fx: the board does not answer: 502, the wall unchanged, no effect remembered', async () => {
    wall.reset();
    wall.mode('down');
    const c = mk(wall, undefined, { timeoutMs: 300 });
    await expectFail(c.fx('candle', {}), 502);
    assert.strictEqual((c.nowFlat().fx || ''), '');
    wall.reset();
    await c.close();
  });

  await check('fx: a saved preset is only selected by name; brightness capped to the power budget by its colors; never written', async () => {
    wall.reset();
    const c = mk(wall);
    const ctx = { catalog: cat.catalog, wall: cat.wall };
    const capOf = (id) => W.peakCap(FX.presetPeak(FX.byId(fx, id)), ctx);
    await c.fx('lake-1', {});
    let ps = bodies(wall);
    assert.deepStrictEqual(ps[0], { on: true, ps: 5 }, 'by name on the board: Lake 1 is preset 5');
    assert.deepStrictEqual(ps[1], { bri: capOf('lake-1') }, 'its own brightness (90) is over the budget: capped');
    wall.reset();
    await c.fx('deep-sea-shimmer', {});
    ps = bodies(wall);
    assert.strictEqual(ps[0].ps, 4);
    assert.strictEqual(ps[1].bri, capOf('deep-sea-shimmer'));
    wall.reset();
    await c.fx('lake-2', { bri: 5 + 75 });
    ps = bodies(wall);
    assert.strictEqual(ps[ps.length - 1].bri, Math.min(Math.round(255 * 0.8), capOf('lake-2')));
    assert.strictEqual(c.nowFlat().wall, 'fx:lake-2');
    assert.strictEqual(c.nowFlat().name, 'Lake 2');
    const m = c.resource().now;
    assert.ok(m.bri === 80 && c.debug().state.fx.master === ps[ps.length - 1].bri);
    wall.calls.forEach((x) => assert.ok(x.method === 'GET' || x.path === '/json/state', 'only reads and /json/state: ' + x.method + ' ' + x.path));
    await c.close();
  });

  await check('fx: a saved preset whose brightness cap the board refuses turns the wall off, partial', async () => {
    wall.reset();
    const c = mk(wall, undefined, { timeoutMs: 300 });
    wall.mode('failAfter:1');
    const r = await c.fx('lake-1', {});
    assert.strictEqual(r.result, 'partial');
    assert.ok(wall.calls.some((x) => x.method === 'POST' && x.body && x.body.on === false), 'the wall is turned off, not left uncapped');
    wall.reset();
    await c.close();
  });

  await check('fx: a restart with a color set that is gone does not break a brightness change', async () => {
    wall.reset();
    const dir = tmpDir();
    const c = mk(wall, dir);
    await c.fx('ripple-peak', { colors: 'forest' });
    await c.close();
    const f = path.join(dir, ctl.STATE_FILE);
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    raw.fx.colors = 'removed-set';
    fs.writeFileSync(f, JSON.stringify(raw));
    const c2 = mk(wall, dir);
    const r = await c2.bri(40, null, {});
    assert.strictEqual(r.ok, true);
    await c2.close();
  });

  await check('server: the Home Assistant command takes fx, colors, speed and strength and refuses bad mixes', () => {
    const srv = require('./server');
    const ok = (d) => srv.normalizeCommand({ type: 'mood', data: d }).data;
    assert.deepStrictEqual(ok({ fx: 'candle' }), { fx: 'candle' });
    assert.deepStrictEqual(ok({ fx: 'candle', colors: 'forest', bri: 40, speed: 10, strength: 20 }), { fx: 'candle', colors: 'forest', bri: 40, speed: 10, strength: 20 });
    assert.deepStrictEqual(ok({ colors: 'forest' }), { colors: 'forest' });
    assert.deepStrictEqual(ok({ speed: 0 }), { speed: 0 });
    ['{"fx":"candle","id":"warm-glow"}', '{"fx":"Candle!"}', '{"colors":"forest","id":"warm-glow"}', '{"fx":"candle","night":3}', '{"speed":300}', '{"fx":"candle","dry":true}']
      .forEach((j) => assert.throws(() => ok(JSON.parse(j)), /./, j));
  });

  await check('fx: a saved preset the board does not have is refused', async () => {
    wall.reset();
    const c = mk(wall);
    const rename = fx.presets[2].preset;
    // The pretend board has them all; ask for one by an id whose name is not on it.
    const real = FX.byId;
    assert.ok(rename === 'Lake 1');
    const ctrl = ctl.createController({ env: { WLED_URL: wall.url }, dataDir: tmpDir(), presetSettleMs: 0, presetPollMs: 5,
      request: (m, u, b, t) => ctl.request(m, u, b, t).then((r) => (/presets\.json$/.test(u) ? { status: 200, json: { 0: {}, 4: { n: 'Other' } } } : r)) });
    await expectFail(ctrl.fx('lake-1', {}), 409, 'no saved preset called Lake 1');
    assert.ok(real);
    await c.close();
    await ctrl.close();
  });

  await check('Mood off puts the wall back from the snapshot; a mood, Wall off or Wall sections end the effect', async () => {
    wall.reset();
    const c = mk(wall);
    await c.fx('candle', {});
    const o = await c.off({});
    assert.strictEqual(o.result, 'ok');
    assert.strictEqual((c.nowFlat().fx || ''), '');
    assert.strictEqual(c.nowFlat().wall, '');
    const last = bodies(wall).slice(-2);
    assert.deepStrictEqual(last[0], { on: true, ps: 2 }, 'the snapshot was the live preset 2');
    assert.strictEqual(wall.state().ps, 2);
    await c.fx('candle', {});
    await c.set('warm-glow', { pair: false });
    assert.strictEqual((c.nowFlat().fx || ''), '');
    assert.strictEqual(c.nowFlat().id, 'warm-glow');
    await c.fx('candle', {});
    await c.base('off', {});
    assert.strictEqual(c.nowFlat().wall, 'off');
    assert.strictEqual((c.nowFlat().fx || ''), '');
    await c.fx('candle', {});
    await c.base('sections', {});
    assert.strictEqual(c.nowFlat().wall, 'sections');
    await c.close();
  });

  await check('an effect after a mood takes no new snapshot, and Mood off still returns to the first one', async () => {
    wall.reset();
    const c = mk(wall);
    await c.set('warm-glow', { pair: false });
    const reads = wall.calls.filter((x) => x.method === 'GET' && x.path === '/json/state').length;
    await c.fx('aurora', {});
    assert.strictEqual(wall.calls.filter((x) => x.method === 'GET' && x.path === '/json/state').length, reads);
    await c.off({});
    assert.strictEqual(wall.state().ps, 2);
    await c.close();
  });

  await check('dry run: sends nothing; plans the read, the bodies once names are known (a probe)', async () => {
    wall.reset();
    const c = mk(wall);
    const r = await c.fx('candle', { dry: true });
    assert.strictEqual(wall.calls.length, 0);
    assert.ok(r.dry && r.plan.resolved === false && r.plan.reads.some((x) => x.path === '/json/effects'));
    await c.probe({});
    const n = wall.calls.length;
    const r2 = await c.fx('candle', { dry: true });
    assert.strictEqual(wall.calls.length, n, 'a dry run reads nothing either');
    assert.strictEqual(r2.plan.resolved, true);
    assert.strictEqual(r2.plan.wled.length, 1);
    assert.deepStrictEqual(r2.plan.checks, []);
    const p = await c.fx('lake-1', { dry: true });
    assert.ok(p.plan.cap && p.plan.reads.some((x) => x.path === '/presets.json'));
    assert.strictEqual((c.nowFlat().fx || ''), '');
    await c.close();
  });

  await check('doors: HA command {fx}, {colors}, POST /moods/fx, and the lamp and bars are left alone', async () => {
    wall.reset();
    const changes = [];
    const lights = { settings: () => ({ on: false, look: '' }), change: (x) => changes.push(x), lookById: () => null };
    const c = mk(wall, undefined, { lights });
    let a = await c.command({ fx: 'candle', bri: 60 });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.body.fx.id, 'candle');
    a = await c.command({ colors: 'ember-ash' });
    assert.strictEqual(a.status, 200);
    a = await c.command({ fx: 'candle', id: 'warm-glow' });
    assert.strictEqual(a.status, 400);
    a = await c.http('POST', '/moods/fx', { id: 'aurora', speed: 10 });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.body.now.wall, 'fx:aurora');
    a = await c.http('POST', '/moods/fx', { id: 'nope' });
    assert.strictEqual(a.status, 400);
    assert.deepStrictEqual(changes, [], 'no lamp and bars pairing');
    assert.ok(c.effects().items.length === 20);
    await c.close();
  });

  await check('Lights follow: asks only while the wall is free; offers Crescendo, then the 8 sound effects, with both languages', async () => {
    wall.reset();
    const c = mk(wall);
    const w = c.followWall();
    assert.strictEqual(w.ask, true);
    assert.strictEqual(w.taken, false);
    assert.deepStrictEqual(w.effects.map((e) => e.id), ['crescendo', 'ripple-peak', 'gravimeter', 'puddlepeak', 'juggles', 'midnoise', 'noisemeter', 'freqwave', 'waterfall']);
    w.effects.forEach((e) => assert.ok(e.name && e.es && e.desc && e.descEs && e.swatch.length === 3, e.id));
    assert.strictEqual(wall.calls.length, 0, 'asking sends nothing to the wall');
    await c.set('warm-glow', { pair: false });
    assert.deepStrictEqual(c.followWall(), { ask: false, effects: [], taken: true }, 'a mood is on');
    await c.off({});
    await c.fx('candle', {});
    assert.strictEqual(c.followWall().ask, false, 'an effect is on');
    await c.base('sections', {});
    assert.strictEqual(c.followWall().ask, false, 'Wall sections is on');
    await c.base('off', {});
    assert.strictEqual(c.followWall().ask, true, 'Wall off counts as free');
    await c.close();
    const none = ctl.createController({ env: {}, dataDir: tmpDir() });
    assert.strictEqual(none.followWall().ask, false, 'no wall set up');
    await none.close();
  });

  await check('Lights follow: the picked effect plays (marked as follow\'s), a restart keeps the mark, and its end is Mood off', async () => {
    wall.reset();
    const dir = tmpDir();
    const c = mk(wall, dir);
    const r = await c.followFx('juggles');
    assert.strictEqual(r.result, 'ok');
    assert.strictEqual(c.nowFlat().fx, 'juggles');
    assert.strictEqual(c.debug().state.fx.by, 'follow');
    await c.fx(null, { bri: 60 });
    assert.strictEqual(c.debug().state.fx.by, 'follow', 'a change to the same effect keeps the mark');
    assert.strictEqual((await c.followFx('waterfall')).result, 'ok', 'follow may swap its own effect');
    assert.strictEqual(c.nowFlat().fx, 'waterfall');
    assert.strictEqual(c.debug().state.fx.by, 'follow');
    await c.close();
    const c2 = mk(wall, dir);
    assert.strictEqual(c2.debug().state.fx.by, 'follow', 'kept across a restart');
    const e = await c2.followEnd();
    assert.strictEqual(e.result, 'ok');
    assert.strictEqual(c2.nowFlat().fx || '', '');
    assert.strictEqual(wall.state().ps, 2, 'the wall is back as it was');
    await c2.close();
  });

  await check('Lights follow: never touches Ian\'s own wall (a pick made since, or one before), refuses a non-sound effect', async () => {
    wall.reset();
    const c = mk(wall);
    await c.followFx('gravimeter');
    await c.fx('candle', {});
    const posts = bodies(wall).length;
    assert.strictEqual((await c.followEnd()).result, 'ignored', 'another effect picked since');
    assert.strictEqual(bodies(wall).length, posts, 'nothing sent');
    assert.strictEqual(c.nowFlat().fx, 'candle');
    assert.strictEqual((await c.followFx('waterfall')).result, 'taken', 'the wall is taken by then');
    assert.strictEqual(c.nowFlat().fx, 'candle');
    await c.off({});
    await c.followFx('gravimeter');
    await c.set('warm-glow', { pair: false });
    assert.strictEqual((await c.followEnd()).result, 'ignored', 'a mood since');
    assert.strictEqual(c.nowFlat().id, 'warm-glow');
    await c.off({});
    await c.followFx('juggles');
    await c.fx('juggles', {});
    assert.strictEqual(c.debug().state.fx.by, '', 'the same effect asked for by name is Ian\'s own pick');
    assert.strictEqual((await c.followEnd()).result, 'ignored');
    assert.strictEqual(c.nowFlat().fx, 'juggles');
    await expectFail(c.followFx('candle'), 400, 'sound effects');
    await expectFail(c.followFx('lake-1'), 400, 'sound effects');
    await c.close();
  });

  await check('Lights follow\'s board ear: Receive only while its effect is on, read back, the old mode kept across a restart and put back once; wall sync by hand keeps it; no AudioReactive, no answer, dry run', async () => {
    wall.reset();
    const dir = tmpDir();
    const logs = [];
    const lightsSet = { wall: false };
    const lights = { settings: () => lightsSet };
    const c = mk(wall, dir, { log: (l) => logs.push(l), lights });
    assert.strictEqual((await c.followSyncOff()).result, 'ignored', 'nothing owed');
    assert.strictEqual(wall.calls.length, 0, 'and nothing asked');
    assert.strictEqual((await c.followSyncOn()).result, 'ended', 'no follow effect on: nothing set');
    assert.strictEqual(wall.calls.length, 0);
    await c.followFx('juggles');
    wall.syncMode(0);
    assert.strictEqual((await c.followSyncOn()).result, 'ok');
    assert.strictEqual(wall.syncMode(), 2);
    assert.strictEqual(c.syncOwed(), true);
    assert.strictEqual((await c.followSyncOn()).result, 'already', 'a second time: already on Receive');
    assert.strictEqual(c.debug().state.sync.was, 0, 'still the first mode');
    await c.close();
    const c2 = mk(wall, dir, { lights });
    assert.strictEqual(c2.syncOwed(), true, 'kept across a restart');
    // Wall sync on by hand: kept owed, put back once it is off.
    lightsSet.wall = true;
    assert.strictEqual((await c2.followSyncOff()).result, 'kept');
    assert.strictEqual(wall.syncMode(), 2);
    lightsSet.wall = false;
    // No answer: kept owed, tried again later.
    wall.mode('down');
    assert.strictEqual((await c2.followSyncOff()).result, 'failed');
    assert.strictEqual(c2.syncOwed(), true);
    wall.mode('ok');
    assert.strictEqual((await c2.followSyncOff()).result, 'ok');
    assert.strictEqual(wall.syncMode(), 0);
    assert.strictEqual(c2.syncOwed(), false);
    assert.strictEqual((await c2.followSyncOff()).result, 'ignored', 'put back once');
    // A board on Receive before follow: nothing written, nothing owed.
    wall.syncMode(2);
    const n = wall.cfgPosts().length;
    assert.strictEqual((await c2.followSyncOn()).result, 'already');
    assert.strictEqual(c2.syncOwed(), false);
    assert.strictEqual(wall.cfgPosts().length, n);
    // A board that refuses the write.
    wall.syncMode(0);
    wall.mode('refuse');
    assert.strictEqual((await c2.followSyncOn()).result, 'failed');
    assert.strictEqual(c2.syncOwed(), false);
    wall.mode('ok');
    // A mode changed on the board since: left, and forgotten.
    await c2.followSyncOn();
    wall.syncMode(1);
    assert.strictEqual((await c2.followSyncOff()).result, 'left');
    assert.strictEqual(wall.syncMode(), 1);
    assert.strictEqual(c2.syncOwed(), false);
    await c2.close();
    // A board without AudioReactive.
    wall.reset();
    wall.syncMode(null);
    const c3 = mk(wall);
    await c3.followFx('juggles');
    assert.strictEqual((await c3.followSyncOn()).result, 'nosync');
    assert.strictEqual(wall.cfgPosts().length, 0);
    await c3.close();
    // Dry run and no wall: nothing sent.
    wall.reset();
    const c4 = ctl.createController({ env: { WLED_URL: wall.url, MOODS_DRY: '1' }, dataDir: tmpDir() });
    assert.strictEqual((await c4.followSyncOn()).result, 'dry');
    assert.strictEqual(wall.calls.length, 0);
    await c4.close();
    const c5 = ctl.createController({ env: {}, dataDir: tmpDir() });
    assert.strictEqual((await c5.followSyncOn()).result, 'notset');
    await c5.close();
    assert.ok(logs.length > 0 && logs.every((l) => /^moods: /.test(l) && l.indexOf(String(wall.port)) < 0), logs.join(' | '));
  });

  await check('Lights follow: followActive is true only while its own effect is on', async () => {
    wall.reset();
    const c = mk(wall);
    assert.strictEqual(c.followActive(), false);
    await c.followFx('juggles');
    assert.strictEqual(c.followActive(), true);
    await c.fx('candle', {});
    assert.strictEqual(c.followActive(), false, 'another effect over it');
    await c.off({});
    await c.followFx('juggles');
    await c.followEnd();
    assert.strictEqual(c.followActive(), false, 'ended');
    await c.close();
  });

  await check('Lights follow: a wall changed outside the hub since (stale) is left alone and loses the mark', async () => {
    wall.reset();
    let seen = null;
    const c = mk(wall, null, { wledSeen: () => seen });
    seen = { reachable: true, on: true, bri: 128 };
    await c.followFx('midnoise');
    seen = { reachable: true, on: false, bri: 128 };   // turned off on the board's own page
    const posts = bodies(wall).length;
    assert.strictEqual((await c.followEnd()).result, 'ignored');
    assert.strictEqual(bodies(wall).length, posts, 'nothing sent');
    assert.strictEqual(c.debug().state.fx.by, '');
    await c.close();
  });

  await check('Lights follow: a mood the hub holds on a wall switched off outside it counts as free; the pick forgets the mood, and its end leaves the wall off', async () => {
    wall.reset();
    let seen = null;
    const c = mk(wall, null, { wledSeen: () => seen });
    seen = { reachable: true, on: true, bri: 128 };
    await c.set('warm-glow', { pair: false });
    assert.strictEqual(c.followWall().ask, false, 'the mood is on');
    seen = { reachable: true, on: true, bri: 60 };   // dimmed outside: still in use
    assert.strictEqual(c.followWall().ask, false, 'on but changed is still taken');
    seen = { reachable: true, on: false, bri: 60 };   // switched off outside the hub
    wall.set({ on: false });
    assert.strictEqual(c.followWall().ask, true);
    assert.strictEqual(c.followTaken(), false);
    assert.strictEqual((await c.followFx('juggles')).result, 'ok');
    assert.strictEqual(c.debug().state.current, null, 'the held mood is gone');
    assert.strictEqual(c.debug().state.fx.by, 'follow');
    seen = { reachable: true, on: true, bri: c.debug().state.fx.master };
    assert.strictEqual((await c.followEnd()).result, 'ok');
    assert.strictEqual(c.nowFlat().wall, 'off', 'Mood off returns to the wall as it was: off');
    const last = bodies(wall)[bodies(wall).length - 1];
    assert.strictEqual(last.on, false, JSON.stringify(last));
    await c.close();
  });

  await check('Home Assistant notification: create and dismiss through persistent_notification; off without a token', async () => {
    const calls = [];
    const haLib = require('./lights/ha');
    const h = haLib.createHa({ configured: true, url: 'http://ha.test', token: 't', entities: {}, watch: 'full' }, { http: async (m, u, b) => { calls.push([m, u, b]); return []; } });
    assert.strictEqual(await h.notify('home_hub_lights_follow', 'T', 'M'), true);
    assert.strictEqual(await h.notify('home_hub_lights_follow', '', null), true);
    assert.deepStrictEqual(calls, [
      ['POST', 'http://ha.test/api/services/persistent_notification/create', { notification_id: 'home_hub_lights_follow', title: 'T', message: 'M' }],
      ['POST', 'http://ha.test/api/services/persistent_notification/dismiss', { notification_id: 'home_hub_lights_follow' }]]);
    assert.strictEqual(await haLib.createHa({ configured: false }).notify('x', 'T', 'M'), false);
  });

  await check('server: the Home Assistant follow command takes { on } and { on: true, fx } only', () => {
    const srv = require('./server');
    const ok = (d) => srv.normalizeCommand({ type: 'follow', data: d }).data;
    assert.deepStrictEqual(ok({ on: true }), { on: true });
    assert.deepStrictEqual(ok({ on: false }), { on: false });
    assert.deepStrictEqual(ok({ on: true, fx: 'juggles' }), { on: true, fx: 'juggles' });
    ['{}', '{"on":"yes"}', '{"on":false,"fx":"juggles"}', '{"on":true,"fx":"Jug!"}', '{"on":true,"id":"x"}']
      .forEach((j) => assert.throws(() => ok(JSON.parse(j)), /./, j));
  });

  await check('hubctl and the mailbox: the fx lines, the command and its arguments', () => {
    assert.strictEqual(typeof hubctl.moodsFxText, 'function');
    assert.ok(mailbox.COMMANDS['moods.fx'], 'moods.fx');
    assert.deepStrictEqual(Object.keys(mailbox.COMMANDS['moods.fx'].args).sort(), ['bri', 'colors', 'dry', 'id', 'speed', 'strength']);
  });

  await wall.close();
  dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* gone */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
