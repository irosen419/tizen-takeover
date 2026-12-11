/*
 * Tests for the whole-room looks (pi/roomlooks.js): Night light on the wall,
 * the floor lamp, both bars and the kitchen bulbs, and the four switches that
 * choose which parts a look changes. Fakes first, then a real server with the
 * made-up Home Assistant (dev/mock-lights.js).
 * Run: node pi/roomlooks-test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const rl = require('./roomlooks');

let passed = 0;
let failed = 0;
const queue = [];
function check(name, fn) { queue.push([name, fn]); }

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'roomlooks-')); }

// Fake parts that note every call.
function fakes(o) {
  const x = o || {};
  const calls = [];
  const d = {
    dataDir: x.dataDir === undefined ? tmpDir() : x.dataDir,
    log: (s) => calls.push('log ' + s),
    now: () => 1000,
    onChange: () => calls.push('changed'),
    timers: { setTimeout: (fn) => { calls.push('timer'); return { fn }; }, clearTimeout: () => {} },
    followSet: async (b) => { calls.push('follow ' + JSON.stringify(b)); return { status: 200 }; },
    moods: {
      roomView: () => Object.assign({ configured: x.wall !== false }, x.wallView || {}),
      base: async (w) => { calls.push('wall ' + w); return { result: 'ok' }; },
      set: async (id, opt) => { calls.push('mood ' + id + ' ' + JSON.stringify(opt)); if (x.failWall) throw new Error('no answer'); return { result: 'ok' }; }
    },
    musicLights: {
      settings: () => x.lightsSettings || { on: false, look: '', follow: false },
      roomView: () => x.lightsView || { on: false, look: '' },
      giveWay: async (who) => { calls.push('giveWay ' + who); },
      change: (b, by) => { calls.push('lights ' + JSON.stringify(b) + ' ' + by); if (x.failLights) throw new Error('no'); return {}; }
    },
    ha: {
      configured: x.ha !== false,
      has: (k) => k === 'lamp' || k === 'bars',
      restore: async (k, st) => { calls.push('ha restore ' + k + ' ' + JSON.stringify(st)); return true; },
      service: async (dom, name, body) => { calls.push('ha ' + dom + '.' + name + ' ' + JSON.stringify(body)); return !(x.failKitchen && body.entity_id === x.failKitchen); }
    },
    kitchen: x.kitchen === undefined ? ['light.k2', 'light.k1'] : x.kitchen
  };
  return { d, calls };
}

/* --- pure parts --- */

check('Night light keeps Ian\'s colours', () => {
  const l = rl.lookById('night-light');
  assert.deepStrictEqual([l.name, l.es, l.wall.mood, l.wall.bri], ['Night light', 'Luz nocturna', 'night-light', 30]);
  assert.deepStrictEqual([l.lamp, l.bars], [{ brightness: 2, color: [255, 106, 20] }, { brightness: 2, color: [255, 106, 20] }]);
  assert.deepStrictEqual(l.kitchen, { colors: [[255, 115, 22]], pct: 5, pcts: [5] });
});

check('the catalog: every mood but check is one look, ids unique, each with wall, lamp, bars and kitchen', () => {
  const moods = require('./moods/moods.json').moods;
  assert.strictEqual(rl.MOOD_LOOKS.length, 44);
  assert.strictEqual(rl.LOOKS.length, 64);
  assert.deepStrictEqual(rl.MOOD_LOOKS.map((l) => l.id), moods.map((m) => m.id).filter((id) => id !== 'check'));
  assert.deepStrictEqual(rl.LOOKS.slice(0, 44), rl.MOOD_LOOKS);
  const ids = rl.catalog().map((l) => l.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  rl.MOOD_LOOKS.forEach((l) => {
    assert.ok(l.lamp && l.bars, l.id + ' lamp and bars');
    assert.strictEqual(l.wall.mood, l.id);
    assert.ok(l.kitchen.colors.length >= 1 && l.kitchen.colors.length <= 2, l.id);
  });
  rl.catalog().forEach((c) => ['wall', 'lamp', 'bar1', 'bar2', 'kitchen'].forEach((p) => assert.ok(c.parts[p], c.id + ' ' + p)));
  // The screens' Looks section: every look, small, with how it moves.
  assert.deepStrictEqual(rl.SCREEN_LOOKS.map((l) => l.id), rl.LOOKS.map((l) => l.id));
  rl.SCREEN_LOOKS.forEach((l) => {
    assert.deepStrictEqual(Object.keys(l), ['id', 'name', 'es', 'color', 'sw', 'mo', 'mu', 'k', 'w', 'l'], l.id);
    assert.ok(l.sw.length >= 1 && l.sw.length <= 4 && l.sw.every((c) => /^#[0-9a-f]{6}$/.test(c)), l.id);
    assert.ok(typeof l.mo === 'string' && typeof l.mu === 'boolean' && ['mood', 'effect', 'preset', 'lights'].indexOf(l.k) >= 0 && l.w, l.id);
  });
  const sl = (id) => rl.SCREEN_LOOKS.find((l) => l.id === id);
  assert.deepStrictEqual([sl('night-light').mo, sl('night-light').mu, sl('night-light').w, sl('night-light').l], ['still', false, 'night-light', '']);
  assert.deepStrictEqual([sl('gravimeter').mu, sl('gravimeter').k, sl('aurora-curtains').w, sl('octane').w, sl('octane').l, sl('octane').mo], [true, 'effect', 'aurora', 'colorwaves', 'octane', 'drift']);
  assert.deepStrictEqual([sl('rainforest').l, sl('lake-1').k], ['rainforest', 'preset']);
  // Small enough for the live push.
  assert.ok(JSON.stringify(rl.SCREEN_LOOKS).length < 16000);
});

check('favourites: on and off, kept in the file in catalog order, unknown ids dropped, a log line', () => {
  const f = fakes();
  const dir = tmpDir();
  f.d.dataDir = dir;
  const a = rl.createRoomLooks(f.d);
  assert.deepStrictEqual(a.view().favs, []);
  a.setFav('octane', true);
  a.setFav('chill', true);
  assert.deepStrictEqual(a.view().favs, ['chill', 'octane']);
  // Their names too, for Home Assistant's favourite slots.
  assert.deepStrictEqual(a.view().favNames, [{ id: 'chill', name: 'Chill', es: rl.lookById('chill').es }, { id: 'octane', name: rl.lookById('octane').name, es: rl.lookById('octane').es }]);
  a.setFav('chill', true);   // already: nothing changes
  assert.throws(() => a.setFav('disco', true), /fav must be a look id/);
  assert.throws(() => a.setFav('chill', 'yes'), /on must be true or false/);
  const b = rl.createRoomLooks(Object.assign({}, f.d));
  assert.deepStrictEqual(b.view().favs, ['chill', 'octane']);
  b.setFav('octane', false);
  assert.deepStrictEqual(b.view().favs, ['chill']);
  assert.deepStrictEqual(rl.cleanFavs(['disco', 'chill', 'night-light', 3]), ['night-light', 'chill']);
  assert.deepStrictEqual(rl.checkCommand({ fav: 'chill', on: 'false' }), { fav: 'chill', on: false });
  assert.throws(() => rl.checkCommand({ fav: 'disco', on: true }), /fav must be a look id/);
  // The switches stay as they were in the same file.
  b.setInclude('kitchen', false);
  const saved = JSON.parse(require('fs').readFileSync(require('path').join(dir, rl.FILE), 'utf8'));
  assert.deepStrictEqual([saved.favs, saved.include.kitchen], [['chill'], false]);
  const logs = f.calls.filter((c) => /^log/.test(c));
  assert.deepStrictEqual(logs.slice(0, 2), ['log room looks: octane added to favourites', 'log room looks: chill added to favourites']);
  assert.ok(logs.indexOf('log room looks: octane taken out of favourites') >= 0, logs.join('\n'));
});

check('wall effects and board presets: one look each after the moods, with lamp, bars and kitchen from their colours', () => {
  const fx = require('./moods/effects.json');
  assert.strictEqual(rl.FX_LOOKS.length, 18);
  // Every effect and board preset but Candle (Ian took it out of the looks 12-08; the
  // Pi-drawn Candle flicker mood replaces it) and Breathe (the Pi-drawn Breathe mood
  // takes the effect look's place and id).
  assert.deepStrictEqual(rl.FX_DROP, ['candle']);
  assert.ok(fx.effects.some((e) => e.id === 'candle'));
  assert.strictEqual(rl.lookById('candle'), null);
  assert.deepStrictEqual(rl.FX_LOOKS.map((l) => l.wall.fx), fx.effects.map((e) => e.id).filter((id) => id !== 'candle' && id !== 'breathe').concat(fx.presets.map((e) => e.id)));
  assert.deepStrictEqual(rl.LOOKS.slice(44, 62), rl.FX_LOOKS);
  assert.deepStrictEqual([rl.lookById('breathe').wall, rl.lookById('candle-flicker').wall], [{ mood: 'breathe' }, { mood: 'candle-flicker' }]);
  // The Aurora effect shares the Aurora mood's id: its look is Aurora curtains.
  const ac = rl.lookById('aurora-curtains');
  assert.deepStrictEqual([ac.name, ac.es, ac.wall, ac.kind], ['Aurora curtains', 'Cortinas de aurora', { fx: 'aurora' }, 'effect']);
  assert.strictEqual(rl.lookById('aurora').wall.mood, 'aurora');
  rl.FX_LOOKS.forEach((l) => {
    assert.ok(!l.wall.mood && l.wall.fx, l.id);
    assert.strictEqual(l.sw.length, 3, l.id);
    assert.deepStrictEqual(l.lamp.gradient.map((c) => '#' + c.map((v) => ('0' + v.toString(16)).slice(-2)).join('')), l.sw, l.id);
    assert.deepStrictEqual(l.bars.gradient, l.lamp.gradient, l.id);
    assert.strictEqual(l.lamp.brightness, l.group === 'sound' ? 45 : 35, l.id);
    assert.strictEqual(l.pairId, '', l.id);
    if (l.id !== 'breathe') assert.deepStrictEqual(l.kitchen, { colors: rl.kitchenPick(l.sw), pct: 50, pcts: rl.kitchenPick(l.sw).map(() => 50) }, l.id);
  });
  // Ripple Peak: the effect's color set (ember and ash), still (sound effects move only with Lights follow).
  const rp = rl.lookById('ripple-peak');
  assert.deepStrictEqual([rp.kind, rp.group, rp.motion, rp.sw], ['effect', 'sound', 'still', ['#e2452f', '#f08a2c', '#8d9099']]);
  assert.deepStrictEqual(rp.kitchen.colors, [[226, 69, 47], [240, 138, 44]]);
  // Pacifica keeps its own blues (its swatch); motion follows the wall's.
  assert.deepStrictEqual([rl.lookById('pacifica').sw[0], rl.lookById('pacifica').motion], ['#0c6fa8', 'drift']);
  assert.deepStrictEqual(['twinklefox', 'lighthouse', 'breathe', 'candle-flicker'].map((id) => rl.lookById(id).motion), ['wave', 'wave', 'wave', 'still']);
  // A saved preset: its swatch, drift for a moving lake.
  const lk = rl.lookById('lake-1');
  assert.deepStrictEqual([lk.kind, lk.group, lk.motion, lk.sw[0]], ['preset', 'saved', 'drift', '#2a6fb0']);
  const c = rl.catalog().find((x) => x.id === 'slow-forest');
  assert.deepStrictEqual([c.kind, c.group, c.parts.wall], ['preset', 'saved', { fx: 'slow-forest', kind: 'preset', bri: null, swatches: ['#2f9e55', '#146e32', '#c8ff14'] }]);
  assert.deepStrictEqual(c.parts.lamp.colors[0], '#2f9e55');
  assert.deepStrictEqual(rl.catalog().find((x) => x.id === 'rainforest').kind, undefined);
  // Each passes the hub's command check.
  rl.FX_LOOKS.forEach((l) => assert.deepStrictEqual(rl.checkCommand({ look: l.id }), { look: l.id }));
});

check('an effect look: the wall through the Moods controller\'s fx (no pairing), lamp and bars as one room preset, kitchen from its colours', async () => {
  const f = fakes();
  f.d.moods.fx = async (id, opt) => { f.calls.push('fx ' + id + ' ' + JSON.stringify(opt)); return { ok: true, result: 'ok' }; };
  const a = rl.createRoomLooks(f.d);
  const r = await a.apply('aurora-curtains', 'Home Assistant');
  assert.deepStrictEqual(r, { ok: true, result: 'ok', parts: { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' } });
  const did = f.calls.filter((c) => !/^(changed|log)/.test(c));
  assert.deepStrictEqual(did, [
    'fx aurora {}',
    'lights {"look":"room-aurora-curtains"} Home Assistant',
    'ha light.turn_on {"entity_id":"light.k2","rgb_color":[63,208,138],"brightness_pct":50}',
    'ha light.turn_on {"entity_id":"light.k1","rgb_color":[58,123,213],"brightness_pct":50}'
  ]);
  assert.ok(f.calls.indexOf('log room looks: aurora curtains (ok; wall ok, lamp ok, bars ok, kitchen ok) from Home Assistant') >= 0, f.calls.join('\n'));
  // A refused effect (no microphone on the board): the wall says failed, the rest still goes.
  const g = fakes();
  g.d.moods.fx = async () => { const e = new Error('no mic'); e.status = 409; throw e; };
  const r2 = await rl.createRoomLooks(g.d).apply('ripple-peak');
  assert.deepStrictEqual([r2.result, r2.parts.wall, r2.parts.lamp, r2.parts.kitchen], ['partial', 'failed', 'ok', 'ok']);
  assert.ok(g.calls.indexOf('lights {"look":"room-ripple-peak"} you') >= 0);
  // Wall switched off: the effect is not touched.
  const h = fakes();
  h.d.moods.fx = async () => { h.calls.push('fx'); return { result: 'ok' }; };
  const b = rl.createRoomLooks(h.d);
  b.setInclude('wall', false);
  b.setInclude('bars', false);
  const r3 = await b.apply('lake-2');
  assert.deepStrictEqual(r3.parts, { wall: 'left', bars: 'left', lamp: 'ok', kitchen: 'ok' });
  assert.ok(h.calls.indexOf('fx') < 0 && h.calls.indexOf('lights {"look":"room-lake-2-lamp"} you') >= 0, h.calls.join('\n'));
});

check('Rainforest, Thunderstorm and Chill: one look each; the preset\'s lamp and bars where there is one, old ids still resolve', () => {
  const pre = require('./lights/looks').BUILT_IN;
  ['rainforest', 'thunderstorm'].forEach((id) => {
    const l = rl.lookById(id);
    const p = pre.find((x) => x.id === id);
    assert.deepStrictEqual([l.wall.mood, l.preset, l.lamp, l.bars, l.pairId], [id, id, p.lamp, p.bars, id]);
    assert.strictEqual(rl.catalog().filter((c) => c.id === id).length, 1);
    assert.deepStrictEqual(rl.checkCommand({ look: id }), { look: id });
  });
  assert.strictEqual(rl.lookById('rainforest-storm').preset, 'rainforest');
  // Chill and Chill moving: built-in presets painted by the hub now (no Govee app snapshots), one look each.
  ['chill', 'chill-moving'].forEach((id) => {
    const l = rl.lookById(id);
    const p = pre.find((x) => x.id === id);
    assert.deepStrictEqual([l.wall.mood, l.preset, l.lamp, l.bars, l.pairId, l.motion], [id, id, p.lamp, p.bars, id, p.motion]);
    assert.ok(!l.lamp.snapshot && !l.bars.snapshot, id);
    const c = rl.catalog().find((x) => x.id === id);
    assert.ok(c.parts.lamp.colors.length > 1 && !c.parts.lamp.snapshot, id);
  });
  assert.deepStrictEqual([rl.lookById('chill').motion, rl.lookById('chill-moving').motion], ['still', 'wave']);
  // Chill: blue to magenta up the lamp, the left bar blue and the right bar purple (the wall's halves).
  const ch = rl.catalog().find((x) => x.id === 'chill').parts;
  assert.deepStrictEqual([ch.lamp.colors[0], ch.lamp.colors[6], ch.bar1.colors, ch.bar2.colors], ['#3c3cff', '#dc00dc', ['#3c3cff'], ['#9628d2']]);
  // Chill moving: the Magenta dusk lamp Ian approved (magenta at the bottom, blue at the top).
  assert.deepStrictEqual(pre.find((x) => x.id === 'chill-moving').lamp, { brightness: 48, gradient: [[255, 19, 200], [40, 70, 255]] });
});

check('lamp and bars presets no mood uses (Octane, Warm drift): one look each after the effects, a wall effect in their colours', () => {
  const pre = require('./lights/looks').BUILT_IN;
  assert.deepStrictEqual(rl.PRESET_LOOKS.map((l) => l.id), ['octane', 'warm-drift']);
  assert.deepStrictEqual(rl.LOOKS.slice(62), rl.PRESET_LOOKS);
  // Every built-in preset is a look: through a mood that uses it, or as its own.
  pre.forEach((p) => assert.strictEqual(rl.LOOKS.filter((l) => l.preset === p.id && (l.id === p.id || l.wall.mood)).length >= 1, true, p.id));
  pre.forEach((p) => assert.strictEqual(rl.catalog().filter((c) => c.id === p.id).length, 1, p.id));
  const o = rl.lookById('octane');
  const p = pre.find((x) => x.id === 'octane');
  assert.deepStrictEqual([o.kind, o.group, o.preset, o.pairId, o.lamp, o.bars, o.motion], ['lights', 'lights', 'octane', 'octane', p.lamp, p.bars, 'still']);
  assert.deepStrictEqual(o.wall, { fx: 'colorwaves', colors: 'octane', speed: 24 });
  assert.deepStrictEqual(o.sw, ['#5aff00', '#007814', '#ff9600']);
  assert.deepStrictEqual(o.kitchen, { colors: [[90, 255, 0], [0, 120, 20]], pct: 50, pcts: [50, 50] });
  const w = rl.lookById('warm-drift');
  assert.deepStrictEqual([w.wall, w.motion, w.lamp.palette], [{ fx: 'colorwaves', colors: 'warm-drift', speed: 40 }, 'drift', 'warm-drift']);
  // Their colour sets are in the effects file but not offered in the wall's colour picker.
  const sets = require('./moods/effects.json').colorSets;
  ['octane', 'warm-drift'].forEach((id) => assert.strictEqual(sets.find((x) => x.id === id).pick, false, id));
  const c = rl.catalog().find((x) => x.id === 'warm-drift');
  assert.deepStrictEqual([c.preset, c.kind, c.parts.wall], ['warm-drift', 'lights', { fx: 'colorwaves', kind: 'lights', colors: 'warm-drift', bri: null, swatches: ['#dc781e', '#964187', '#14826e'] }]);
  assert.strictEqual(rl.catalogLines({ catalog: rl.catalog() }).find((x) => /^octane:/.test(x)),
    'octane: Octane (with the octane lamp and bars preset) (the wall effect colorwaves in the octane colors); kitchen #5aff00 and #007814 at 50%');
});

check('a lamp and bars preset look: the wall effect with its colours and speed, the preset itself on the lamp and bars', async () => {
  const f = fakes();
  f.d.moods.fx = async (id, opt) => { f.calls.push('fx ' + id + ' ' + JSON.stringify(opt)); return { ok: true, result: 'ok' }; };
  const r = await rl.createRoomLooks(f.d).apply('octane', 'a screen');
  assert.deepStrictEqual(r, { ok: true, result: 'ok', parts: { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' } });
  const did = f.calls.filter((c) => !/^(changed|log)/.test(c));
  assert.deepStrictEqual(did, [
    'fx colorwaves {"colors":"octane","speed":24}',
    'lights {"look":"octane"} a screen',
    'ha light.turn_on {"entity_id":"light.k2","rgb_color":[90,255,0],"brightness_pct":50}',
    'ha light.turn_on {"entity_id":"light.k1","rgb_color":[0,120,20],"brightness_pct":50}'
  ]);
  assert.ok(f.calls.indexOf('log room looks: octane (ok; wall ok, lamp ok, bars ok, kitchen ok) from a screen') >= 0, f.calls.join('\n'));
  // Bars only: the hidden room preset keeps the lamp.
  const g = fakes();
  g.d.moods.fx = async () => ({ result: 'ok' });
  const b = rl.createRoomLooks(g.d);
  b.setInclude('lamp', false);
  await b.apply('warm-drift');
  assert.ok(g.calls.indexOf('lights {"look":"room-warm-drift-bars"} you') >= 0, g.calls.join('\n'));
});

check('kitchen picker: the colour on most swatches to Kitchen 2, the next distinct to Kitchen 1', () => {
  // Most swatches wins, wherever it is listed.
  assert.deepStrictEqual(rl.kitchenPick(['#00ff00', '#ff0000', '#ff0000', '#0000ff']), [[255, 0, 0], [0, 255, 0]]);
  // A tie: the one listed first; the next tie too.
  assert.deepStrictEqual(rl.kitchenPick(['#3c3cff', '#dc00dc', '#3c3cff', '#dc00dc']), [[60, 60, 255], [220, 0, 220]]);
  assert.deepStrictEqual(rl.kitchenPick(['#112233', '#ff0000', '#00ff00', '#0000ff']), [[17, 34, 51], [255, 0, 0]]);
  // Near-identical swatches are one colour (each group keeps its first swatch).
  assert.deepStrictEqual(rl.kitchenPick(['#ff8000', '#ff8810', '#0000ff', '#ff7a05']), [[255, 128, 0], [0, 0, 255]]);
  assert.deepStrictEqual(rl.kitchenPick(['#ff0000', '#ff1010', '#ff0a0a', '#ff0505']), [[255, 0, 0]]);
  // Just past NEAR: two colours.
  assert.strictEqual(rl.kitchenPick(['#000000', '#000020']).length, 2);
  assert.strictEqual(rl.kitchenPick(['#000000', '#00001e']).length, 1);
  assert.deepStrictEqual(rl.kitchenPick([]), [[255, 255, 255]]);
});

check('kitchen in the catalog: 50%; one-colour looks both bulbs the same; Night light and Chill moving by hand', () => {
  const k = (id) => rl.lookById(id).kitchen;
  assert.deepStrictEqual(k('warm-glow'), { colors: [[255, 169, 87]], pct: 50, pcts: [50] });
  assert.deepStrictEqual(rl.kitchenColors(rl.lookById('warm-glow'), 2), [[255, 169, 87], [255, 169, 87]]);
  assert.deepStrictEqual(k('christmas'), { colors: [[255, 26, 26], [20, 160, 60]], pct: 50, pcts: [50, 50] });
  assert.deepStrictEqual(k('night-light'), { colors: [[255, 115, 22]], pct: 5, pcts: [5] });
  assert.deepStrictEqual(k('chill-moving'), { colors: [[42, 44, 255], [150, 40, 210]], pct: 50, pcts: [50, 50] });
  // The rule gives Chill moving the same pair.
  assert.deepStrictEqual(rl.kitchenPick(require('./moods/moods.json').moods.find((m) => m.id === 'chill-moving').sw), k('chill-moving').colors);
  const c = rl.catalog().find((x) => x.id === 'christmas').parts.kitchen;
  assert.deepStrictEqual(c, { kitchen2: '#ff1a1a', kitchen1: '#14a03c', pct: 50, pct2: 50, pct1: 50 });
  rl.LOOKS.filter((l) => !HAND_SET[l.id] && l.id !== 'night-light').forEach((l) => assert.deepStrictEqual(l.kitchen.pcts, l.kitchen.colors.map(() => 50), l.id));
});

check('standard kitchen amber is 255,120,0 (#ff7800), deeper gold 255,135,0, ember 255,110,10', () => {
  assert.deepStrictEqual([rl.KITCHEN_AMBER, rl.KITCHEN_GOLD, rl.KITCHEN_EMBER], [[255, 120, 0], [255, 135, 0], [255, 110, 10]]);
});

check('the CSS variable --project-amber (app/theme.css, docs/design-tokens.css) equals KITCHEN_AMBER', () => {
  const fs = require('fs');
  const path = require('path');
  const hex = '#' + rl.KITCHEN_AMBER.map((n) => ('0' + n.toString(16)).slice(-2)).join('');
  ['app/theme.css', 'docs/design-tokens.css'].forEach((f) => {
    const m = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').match(/--project-amber:\s*(#[0-9a-fA-F]{6})\s*;/);
    assert.ok(m, f + ' has --project-amber');
    assert.strictEqual(m[1].toLowerCase(), hex, f);
  });
});

// Ian's live review (12-08): [Kitchen 2, Kitchen 1] colour and brightness each.
const HAND_SET = {
  'menorah-lighting': [['#1d4fe0', 50], ['#ff7800', 100]],
  'menorah-glow': [['#ff6e00', 50], ['#1d4fe0', 50]],
  sunset: [['#ff7800', 100], ['#ff6a3d', 50]],
  'golden-hour': [['#ff8700', 50], ['#ff7800', 75]],
  'teal-amber': [['#00bea0', 50], ['#ff7800', 75]],
  'dinner-party': [['#ff7800', 75], ['#ff8700', 50]],
  'candle-glow': [['#ff7800', 75], ['#ff6e0a', 20]],
  breathe: [['#ff7800', 75], ['#ff8700', 50]],
  'candle-flicker': [['#ff7800', 75], ['#ff8700', 50]],
  'movie-night': [['#ff6e0a', 20], ['#ff6e0a', 20]],
  'warm-glow': [['#ffa957', 50], ['#ffa957', 50]]
};

check('kitchen bulbs Ian set on the live bulbs: each bulb its colour and brightness; lamp stays #ff9600 in the Menorah looks', () => {
  Object.keys(HAND_SET).forEach((id) => {
    const c = rl.catalog().find((x) => x.id === id).parts.kitchen;
    const want = HAND_SET[id];
    assert.deepStrictEqual([[c.kitchen2, c.pct2], [c.kitchen1, c.pct1]], want, id);
    assert.strictEqual(c.pct, want[0][1], id);
    const l = rl.lookById(id);
    assert.deepStrictEqual(rl.kitchenPcts(l, 2), [want[0][1], want[1][1]], id);
  });
  ['menorah-lighting', 'menorah-glow'].forEach((id) => assert.deepStrictEqual(rl.lookById(id).lamp.color, [255, 150, 0], id));
});

check('a look sends each kitchen bulb its own brightness (Sunset: main 100%, other 50%)', async () => {
  const f = fakes();
  const r = await rl.createRoomLooks(f.d).apply('sunset');
  assert.ok(r.ok);
  const k = f.calls.filter((c) => c.indexOf('ha light.turn_on') === 0);
  assert.deepStrictEqual(k, [
    'ha light.turn_on ' + JSON.stringify({ entity_id: 'light.k2', rgb_color: [255, 120, 0], brightness_pct: 100 }),
    'ha light.turn_on ' + JSON.stringify({ entity_id: 'light.k1', rgb_color: [255, 106, 61], brightness_pct: 50 })
  ]);
});

check('lamp and bars presets for the store: all pass its check; both, lamp only (bars kept), bars only (lamp kept)', () => {
  const ids = rl.LIGHT_LOOKS.map((l) => l.id);
  assert.strictEqual(ids.length, 64 * 3);
  assert.strictEqual(new Set(ids).size, ids.length);
  const lampOnly = rl.LIGHT_LOOKS.find((l) => l.id === 'room-aurora-lamp');
  assert.deepStrictEqual([lampOnly.bars, lampOnly.motion, lampOnly.lamp.palette], [{ keep: true }, 'drift', 'aurora']);
  assert.deepStrictEqual(rl.LIGHT_LOOKS.find((l) => l.id === 'room-aurora-bars').lamp, { keep: true });
  const a = rl.lookById('aurora');
  assert.deepStrictEqual([rl.lightsIdFor(a, true, true), rl.lightsIdFor(a, true, false), rl.lightsIdFor(a, false, true), rl.lightsIdFor(a, false, false)],
    ['mood-aurora', 'room-aurora-lamp', 'room-aurora-bars', '']);
  // Ids the moods already pair with; Night light's hand values have their own.
  assert.strictEqual(rl.lightsIdFor(rl.lookById('thunderstorm'), true, true), 'thunderstorm');
  assert.strictEqual(rl.lightsIdFor(rl.lookById('night-light'), true, true), 'room-night-light');
  ids.forEach((id) => assert.ok(id.length <= 40, id));
});

check('a one-colour look: every kitchen bulb the same; two colours: first then second', () => {
  assert.deepStrictEqual(rl.kitchenColors(rl.lookById('night-light'), 2), [[255, 115, 22], [255, 115, 22]]);
  assert.deepStrictEqual(rl.kitchenColors({ kitchen: { colors: [[1, 2, 3], [4, 5, 6]] } }, 3), [[1, 2, 3], [4, 5, 6], [1, 2, 3]]);
});

check('KITCHEN_HA_LIGHTS: light ids only, in order, at most four', () => {
  assert.deepStrictEqual(rl.kitchenFromEnv({ KITCHEN_HA_LIGHTS: ' light.a , switch.b,light.c,bad,light.d,light.e,light.f' }), ['light.a', 'light.c', 'light.d', 'light.e']);
  assert.deepStrictEqual(rl.kitchenFromEnv({}), []);
});

check('checkCommand: a look or one switch; anything else refused plainly', () => {
  assert.deepStrictEqual(rl.checkCommand({ look: 'night-light' }), { look: 'night-light' });
  assert.deepStrictEqual(rl.checkCommand({ part: 'kitchen', on: false }), { part: 'kitchen', on: false });
  assert.deepStrictEqual(rl.checkCommand({ part: 'wall', on: 'true' }), { part: 'wall', on: true });
  [null, {}, { look: 'disco' }, { part: 'sofa', on: true }, { part: 'wall', on: 1 }, { look: 'night-light', part: 'wall' }].forEach((b) => {
    assert.throws(() => rl.checkCommand(b), (e) => e.status === 400);
  });
});

/* --- applying a look --- */

check('every part on: the wall mood alone (not paired), lamp, both bars, both kitchen bulbs', async () => {
  const f = fakes();
  const r = await rl.createRoomLooks(f.d).apply('night-light', 'a screen');
  assert.deepStrictEqual(r, { ok: true, result: 'ok', parts: { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' } });
  const did = f.calls.filter((c) => !/^log|^changed/.test(c));
  assert.deepStrictEqual(did, [
    'mood night-light {"pair":false,"keepPair":true,"bri":30}',
    'lights {"look":"room-night-light"} a screen',
    'ha light.turn_on {"entity_id":"light.k2","rgb_color":[255,115,22],"brightness_pct":5}',
    'ha light.turn_on {"entity_id":"light.k1","rgb_color":[255,115,22],"brightness_pct":5}'
  ]);
});

check('a part switched off is left alone; the switches are kept in data/room-looks.json', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('kitchen', false);
  a.setInclude('lamp', false);
  const r = await a.apply('night-light');
  assert.deepStrictEqual(r.parts, { wall: 'ok', lamp: 'left', bars: 'ok', kitchen: 'left' });
  assert.ok(!f.calls.some((c) => /^ha /.test(c)), f.calls.join('\n'));
  // The bars alone: the lamp kept as it is.
  assert.ok(f.calls.indexOf('lights {"look":"room-night-light-bars"} you') >= 0, f.calls.join('\n'));
  // A new start reads them back.
  const b = rl.createRoomLooks(fakes({ dataDir: f.d.dataDir }).d);
  assert.deepStrictEqual(b.view().include, { wall: true, lamp: false, bars: true, kitchen: false });
});

check('every part off: refused, nothing sent', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  rl.PARTS.forEach((p) => a.setInclude(p, false));
  await assert.rejects(a.apply('night-light'), (e) => e.status === 400 && /every part is switched off/.test(e.message));
  assert.ok(!f.calls.some((c) => /^mood|^lights|^ha /.test(c)));
});

check('kitchen not set up (no KITCHEN_HA_LIGHTS): can.kitchen false, skipped, the rest still goes', async () => {
  const f = fakes({ kitchen: [] });
  const a = rl.createRoomLooks(f.d);
  assert.strictEqual(a.view().can.kitchen, false);
  const r = await a.apply('night-light');
  assert.deepStrictEqual([r.result, r.parts.kitchen], ['ok', 'skipped']);
});

check('one part failing: the others still go, result partial; a kitchen bulb failing is partial', async () => {
  const f = fakes({ failWall: true, failKitchen: 'light.k1' });
  const r = await rl.createRoomLooks(f.d).apply('night-light');
  assert.deepStrictEqual([r.result, r.parts.wall, r.parts.lamp, r.parts.bars, r.parts.kitchen], ['partial', 'failed', 'ok', 'ok', 'partial']);
});

check('any look: the mood without its brightness, its own lamp and bars id, kitchen at 50%', async () => {
  const f = fakes();
  const r = await rl.createRoomLooks(f.d).apply('christmas');
  assert.strictEqual(r.result, 'ok');
  const did = f.calls.filter((c) => !/^log|^changed/.test(c));
  assert.deepStrictEqual(did, [
    'mood christmas {"pair":false,"keepPair":true}',
    'lights {"look":"mood-christmas"} you',
    'ha light.turn_on {"entity_id":"light.k2","rgb_color":[255,26,26],"brightness_pct":50}',
    'ha light.turn_on {"entity_id":"light.k1","rgb_color":[20,160,60],"brightness_pct":50}'
  ]);
});

check('Sunrise with wall, lamp and bars: the mood climbs them (paired); lamp only: the end look through the store', async () => {
  let f = fakes();
  let r = await rl.createRoomLooks(f.d).apply('sunrise');
  assert.deepStrictEqual(r.parts, { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' });
  assert.ok(f.calls.indexOf('mood sunrise {"pair":true,"keepPair":true}') >= 0, f.calls.join('\n'));
  assert.ok(!f.calls.some((c) => /^lights/.test(c)));
  f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('bars', false);
  r = await a.apply('sunrise');
  assert.ok(f.calls.indexOf('mood sunrise {"pair":false,"keepPair":true}') >= 0, f.calls.join('\n'));
  assert.ok(f.calls.indexOf('lights {"look":"room-sunrise-lamp"} you') >= 0, f.calls.join('\n'));
});

check('the lights store refusing: lamp and bars failed, the rest still goes', async () => {
  const f = fakes({ failLights: true });
  const r = await rl.createRoomLooks(f.d).apply('rainforest');
  assert.deepStrictEqual([r.result, r.parts.wall, r.parts.lamp, r.parts.bars, r.parts.kitchen], ['partial', 'ok', 'failed', 'failed', 'ok']);
});

check('a second pick while one runs waits and sends nothing more', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  const one = a.apply('night-light');
  const two = a.apply('night-light');
  assert.strictEqual((await one).result, 'ok');
  assert.strictEqual((await two).result, 'busy');
  assert.strictEqual(f.calls.filter((c) => /^mood/.test(c)).length, 1);
});

check('view and lines: names in both languages, the switches, the last look', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('bars', false);
  await a.apply('night-light');
  const v = a.view({ catalog: true });
  assert.strictEqual(a.view().catalog, undefined);
  assert.deepStrictEqual(v.parts.map((p) => p.es), ['Pared', 'Lámpara', 'Barras', 'Cocina']);
  const nl = a.view().looks.find((l) => l.id === 'night-light');
  assert.deepStrictEqual([nl.es, v.last.id, v.last.result, v.busy], ['Luz nocturna', 'night-light', 'ok', false]);
  assert.deepStrictEqual([v.looks, v.catalog.length, v.total, a.view().looks.length], [undefined, 64, 64, 64]);
  a.setFav('night-light', true);
  assert.deepStrictEqual(rl.lines(a.view()), ['Whole-room looks: 64 (./hub vibes looks lists them). They change: Wall, Lamp, Kitchen.', 'Favourites: Night light.', 'Last look: Night light (ok).', 'Room switch: on (./hub vibes room on|off).']);
  assert.deepStrictEqual(rl.lines(rl.createRoomLooks(fakes({ kitchen: [] }).d).view()).slice(0, 2), ['Whole-room looks: 64 (./hub vibes looks lists them). They change: Wall, Lamp, Bars, Kitchen (not set up).', 'Favourites: none yet.']);
  const cl = rl.catalogLines(v);
  assert.strictEqual(cl.length, 64);
  assert.ok(cl.indexOf('sunset: Sunset; kitchen #ff7800 and #ff6a3d at 100% and 50%') >= 0, cl.join('\n'));
  assert.ok(cl.indexOf('movie-night: Movie night; kitchen #ff6e0a at 20%') >= 0, cl.join('\n'));
  assert.ok(cl.indexOf('aurora-curtains: Aurora curtains (the wall effect aurora); kitchen #3fd08a and #3a7bd5 at 50%') >= 0, cl.join('\n'));
  assert.ok(cl.indexOf('lake-1: Lake 1 (the board\'s saved preset lake-1); kitchen #2a6fb0 and #5fb7c9 at 50%') >= 0, cl.join('\n'));
  assert.ok(cl.indexOf('rainforest: Rainforest (with the rainforest lamp and bars preset); kitchen #2f9a52 and #8cc63f at 50%') >= 0, cl.join('\n'));
  assert.ok(cl.indexOf('night-light: Night light; kitchen #ff7316 at 5%') >= 0);
});

check('log lines hold fixed words only (never an entity id)', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('wall', false);
  await a.apply('night-light', 'Home Assistant');
  const logs = f.calls.filter((c) => /^log/.test(c));
  assert.deepStrictEqual(logs, ['log room looks: wall left out', 'log room looks: night light (ok; wall left, lamp ok, bars ok, kitchen ok) from Home Assistant']);
});

/* --- the Room switch --- */

check('Room switch off: music lights and Follow give way, then wall, lamp and bars, every kitchen bulb off (whatever the four switches say)', async () => {
  const f = fakes({ lightsSettings: { on: false, look: 'room-chill', follow: true } });
  const a = rl.createRoomLooks(f.d);
  a.setInclude('kitchen', false);
  const r = await a.power(false, 'Home Assistant');
  assert.deepStrictEqual(r, { ok: true, result: 'ok', parts: { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' } });
  const did = f.calls.filter((c) => !/^log|^changed|^timer/.test(c));
  assert.deepStrictEqual(did, [
    'giveWay alloff',
    'follow {"on":false}',
    'wall off',
    'ha restore lamp {"on":false}',
    'ha restore bars {"on":false}',
    'ha light.turn_off {"entity_id":"light.k2"}',
    'ha light.turn_off {"entity_id":"light.k1"}'
  ]);
  // The lamp and bars get "off" once more a moment later, as Everything off does.
  assert.ok(f.calls.indexOf('timer') >= 0);
  assert.ok(f.calls.indexOf('log room looks: room off (ok; wall ok, lamp ok, bars ok, kitchen ok) from Home Assistant') >= 0, f.calls.join('\n'));
});

check('Room switch on: Night light before any look; then the last look picked, on all four parts, kept over a restart', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  assert.strictEqual(a.view().next, 'night-light');
  assert.strictEqual(a.view().power, 'off');
  a.setInclude('lamp', false);
  const r = await a.power(true, 'a screen');
  assert.strictEqual(r.look, 'night-light');
  // On ignores the four switches: every part comes back.
  assert.deepStrictEqual(r.parts, { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' });
  await a.apply('chill');
  assert.strictEqual(a.view().next, 'chill');
  // The kitchen bulbs a look lit count as on until the Room switch turns them off.
  assert.strictEqual(a.view().power, 'on');
  await a.power(false);
  assert.strictEqual(a.view().power, 'off');
  const b = rl.createRoomLooks(fakes({ dataDir: f.d.dataDir }).d);
  assert.strictEqual(b.view().next, 'chill');
  assert.strictEqual(b.view().power, 'off');
  const f2 = fakes({ dataDir: f.d.dataDir });
  const r2 = await rl.createRoomLooks(f2.d).power(true);
  assert.strictEqual(r2.look, 'chill');
  assert.ok(f2.calls.some((c) => /^mood chill /.test(c)), f2.calls.join('\n'));
});

check('Room switch state: on while the wall or the lamp and bars show anything', () => {
  assert.strictEqual(rl.createRoomLooks(fakes({ wallView: { id: 'rainforest' } }).d).view().power, 'on');
  assert.strictEqual(rl.createRoomLooks(fakes({ wallView: { fx: 'pacifica' } }).d).view().power, 'on');
  assert.strictEqual(rl.createRoomLooks(fakes({ wallView: { id: 'off', wall: 'off' } }).d).view().power, 'off');
  assert.strictEqual(rl.createRoomLooks(fakes({ lightsView: { on: false, look: 'chill' } }).d).view().power, 'on');
  assert.strictEqual(rl.createRoomLooks(fakes({ lightsView: { on: false, look: '', follow: true, followPaused: true } }).d).view().power, 'off');
});

check('Room switch: a failed look is not the one On puts back; the kitchen flag counts only while the kitchen is set up', async () => {
  const f = fakes({ failWall: true, failLights: true, failKitchen: 'light.k2' });
  f.d.kitchen = ['light.k2'];
  const a = rl.createRoomLooks(f.d);
  const r = await a.apply('chill');
  assert.strictEqual(r.result, 'failed');
  assert.strictEqual(a.view().next, 'night-light');
  const g = fakes();
  const b = rl.createRoomLooks(g.d);
  await b.apply('chill');
  assert.strictEqual(b.view().power, 'on');
  const c = rl.createRoomLooks(fakes({ dataDir: g.d.dataDir, kitchen: [] }).d);
  assert.strictEqual(c.view().power, 'off');
});

check('Room switch: the second "off" to the lamp and bars is skipped when something lit them since', async () => {
  const timers = [];
  const f = fakes();
  f.d.timers = { setTimeout: (fn) => { timers.push(fn); return {}; }, clearTimeout: () => {} };
  const a = rl.createRoomLooks(f.d);
  await a.power(false);
  const before = f.calls.filter((c) => /^ha restore/.test(c)).length;
  f.d.musicLights.settings = () => ({ on: false, look: 'chill', follow: false });
  timers.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(f.calls.filter((c) => /^ha restore/.test(c)).length, before);
  f.d.musicLights.settings = () => ({ on: false, look: '', follow: false });
  timers.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(f.calls.filter((c) => /^ha restore/.test(c)).length, before + 2);
});

check('Room switch: kitchen not set up is skipped; a second tap while one runs sends nothing more; checkCommand takes power', async () => {
  const f = fakes({ kitchen: [] });
  const a = rl.createRoomLooks(f.d);
  const p1 = a.power(false);
  const p2 = await a.power(false);
  assert.strictEqual(p2.result, 'busy');
  const r = await p1;
  assert.strictEqual(r.parts.kitchen, 'skipped');
  assert.ok(!f.calls.some((c) => /turn_off/.test(c)));
  assert.deepStrictEqual(rl.checkCommand({ power: false }), { power: false });
  assert.deepStrictEqual(rl.checkCommand({ power: 'true' }), { power: true });
  assert.throws(() => rl.checkCommand({ power: 1 }), (e) => e.status === 400);
  assert.ok(rl.lines(a.view()).some((l) => /^Room switch: off; on puts back Night light/.test(l)), rl.lines(a.view()).join('\n'));
});

/* --- the server --- */

function request(port, method, p, body, origin) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json' };
    if (origin) headers.Origin = origin;
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(t); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, text: t, json: json });
      });
    });
    req.on('error', reject);
    req.end(text);
  });
}

check('server: /vibes/include, /vibes/look and /vibes/fav from a screen, /api/vibes/looks, the "roomlook" command, the live resource', async () => {
  const hubServer = require('./server');
  const mockLights = require('../dev/mock-lights');
  const m = await mockLights.start({});
  const ORIGIN = 'http://tv.example';
  const logs = [];
  const h = hubServer.start({
    token: 'roomlooks-test-token-0123456789', port: 0, host: '127.0.0.1', dataDir: tmpDir(), origins: [ORIGIN],
    log: (s) => logs.push(String(s)),
    ambienceEnv: { HA_URL: m.url, HA_TOKEN: m.token, KITCHEN_HA_LIGHTS: 'light.example_geeni_2,light.example_sengled_2' },
    ambience: { manual: true, timeoutMs: 300 }
  });
  try {
    await h.ready;
    const P = h.port;
    let g = await h.api('GET', '/api/vibes/looks');
    assert.ok(g.body.ok && g.body.roomLooks.can.kitchen === true && g.body.roomLooks.can.wall === false, JSON.stringify(g.body));
    const inc = await request(P, 'POST', '/vibes/include', { part: 'lamp', on: false }, ORIGIN);
    assert.strictEqual(inc.status, 200, inc.text);
    assert.strictEqual(inc.json.roomLooks.include.lamp, false);
    assert.strictEqual((await request(P, 'POST', '/vibes/include', { part: 'sofa', on: false }, ORIGIN)).status, 400);
    const look = await request(P, 'POST', '/vibes/look', { id: 'night-light' }, ORIGIN);
    assert.strictEqual(look.status, 200, look.text);
    assert.deepStrictEqual(look.json.parts, { wall: 'skipped', lamp: 'left', bars: 'ok', kitchen: 'ok' });
    const kit = m.calls.filter((c) => /\/api\/services\/light\/turn_on/.test(c.path) && c.body && /example_(geeni_2|sengled_2)/.test(c.body.entity_id));
    assert.strictEqual(kit.length, 2, JSON.stringify(m.calls.map((c) => c.path)));
    kit.forEach((c) => { assert.deepStrictEqual(c.body.rgb_color, [255, 115, 22]); assert.strictEqual(c.body.brightness_pct, 5); });
    // Home Assistant's command
    const c = await h.api('POST', '/api/command', { type: 'roomlook', data: { part: 'lamp', on: true } });
    assert.ok(c.body.ok && c.body.roomLooks.include.lamp === true, JSON.stringify(c.body));
    assert.strictEqual((await h.api('POST', '/api/command', { type: 'roomlook', data: { look: 'disco' } })).status, 400);
    // The Room switch from a screen and from Home Assistant (its template sends text).
    // A screen's taps are rate-limited (like Ambience): wait for a token when the earlier asks used them up.
    const screenPost = async (route, body) => {
      for (let i = 0; i < 40; i++) {
        const x = await request(P, 'POST', route, body, ORIGIN);
        if (x.status !== 429) return x;
        await new Promise((r) => setTimeout(r, 150));
      }
      throw new Error('still slowed down');
    };
    const off = await screenPost('/vibes/power', { on: false });
    assert.strictEqual(off.status, 200, off.text);
    assert.strictEqual(off.json.parts.kitchen, 'ok');
    assert.strictEqual(off.json.roomLooks.next, 'night-light');
    assert.strictEqual(m.calls.filter((c) => /\/api\/services\/light\/turn_off/.test(c.path) && c.body && /example_(geeni_2|sengled_2)/.test(c.body.entity_id)).length, 2);
    const pon = await h.api('POST', '/api/command', { type: 'roomlook', data: { power: 'true' } });
    assert.ok(pon.body.ok && pon.body.look === 'night-light', JSON.stringify(pon.body));
    assert.strictEqual((await screenPost('/vibes/power', { on: 'maybe' })).status, 400);
    // A favourite from a screen and from Home Assistant (its template sends text).
    const fav = await request(P, 'POST', '/vibes/fav', { id: 'chill', on: true }, ORIGIN);
    assert.strictEqual(fav.status, 200, fav.text);
    assert.deepStrictEqual(fav.json.roomLooks.favs, ['chill']);
    assert.strictEqual((await request(P, 'POST', '/vibes/fav', { id: 'disco', on: true }, ORIGIN)).status, 400);
    // Stars have their own limit: quick presses in a row all go through.
    for (const id of ['rose-glow', 'moonlight', 'greenhouse', 'deep-sea', 'sunset']) assert.strictEqual((await request(P, 'POST', '/vibes/fav', { id: id, on: true }, ORIGIN)).status, 200, id);
    await new Promise((res) => setTimeout(res, 1600));   // the stars' bucket fills again
    for (const id of ['rose-glow', 'moonlight', 'greenhouse', 'deep-sea', 'sunset']) assert.strictEqual((await request(P, 'POST', '/vibes/fav', { id: id, on: false }, ORIGIN)).status, 200, id);
    const hf = await h.api('POST', '/api/command', { type: 'roomlook', data: { fav: 'octane', on: 'true' } });
    assert.deepStrictEqual(hf.body.roomLooks.favs, ['chill', 'octane']);
    // The live "vibes" resource carries the switches a moment later.
    await new Promise((res) => setTimeout(res, 300));
    const live = (await request(P, 'GET', '/live/state')).json.resources.vibes;
    assert.ok(live.data.roomLooks && live.data.roomLooks.include.lamp === true && live.data.roomLooks.last.id === 'night-light', JSON.stringify(live.data.roomLooks));
    assert.deepStrictEqual([live.data.roomLooks.favs, live.data.roomLooks.looks.length], [['chill', 'octane'], 64]);
    assert.strictEqual((await request(P, 'GET', '/api/vibes/looks')).status, 401);
    // No entity id or token in a log line.
    logs.forEach((l) => assert.ok(!/example_|mock-ha-token/.test(l), l));
    assert.ok(logs.some((l) => /room looks: night light \(ok; wall skipped, lamp left, bars ok, kitchen ok\) from a screen/.test(l)), logs.join('\n'));
  } finally {
    await new Promise((res) => h.close(res));
    m.close();
  }
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e)); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
