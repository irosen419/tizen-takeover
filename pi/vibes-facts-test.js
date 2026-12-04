/*
 * Tests for the Vibes facts (pi/moods/facts.js): every pickable item in
 * pi/moods/moods.json, pi/moods/effects.json and pi/lights/looks.json carries
 * motion, music, sound and lights with valid values, and the catalog passes
 * them on. Run from the repo root with:
 *
 *   node pi/vibes-facts-test.js
 *
 * Reads the data files only: nothing reaches a wall, a lamp or the network.
 * No clock times and no time zones. Prints one line per check, then
 * "N passed, M failed".
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const F = require('./moods/facts');
const C = require('./moods/catalog');
const FX = require('./moods/effects');
const CR = require('./lights/crescendo');
const looksLib = require('./lights/looks');
const ctl = require('./moods/controller');

let passed = 0;
let failed = 0;
const dirs = [];

async function check(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

const cat = C.load(null).catalog;
const fx = FX.load();
const looksFile = JSON.parse(fs.readFileSync(path.join(__dirname, 'lights', 'looks.json'), 'utf8')).looks;
const KINDS = {
  mood: cat.moods,
  effect: fx.data ? fx.data.effects : [],
  preset: fx.data ? fx.data.presets : [],
  builtIn: fx.data ? fx.data.builtIn || [] : [],
  look: looksFile
};
const all = () => [].concat.apply([], Object.keys(KINDS).map((k) => KINDS[k].map((x) => ({ kind: k, item: x }))));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  await check('the three files load and pass their own checks', () => {
    assert.deepStrictEqual(fx.problems, []);
    assert.ok(cat.moods.length > 0 && KINDS.effect.length > 0 && KINDS.look.length > 0);
    assert.deepStrictEqual(C.validate(cat, C.load(null).wall), []);
  });

  await check('every item has all four facts with valid values', () => {
    const bad = [];
    all().forEach(({ kind, item }) => {
      if (!item.facts) bad.push(kind + ' ' + item.id + ' has no facts');
      else F.check(item.facts, kind + ' ' + item.id).forEach((p) => bad.push(p));
      if (item.facts) F.KEYS.forEach((k) => { if (!(k in item.facts)) bad.push(kind + ' ' + item.id + ' facts lack ' + k); });
    });
    assert.deepStrictEqual(bad, []);
  });

  await check('ids are unique within each kind (and wall picks across effects, presets, builtIn)', () => {
    Object.keys(KINDS).forEach((k) => {
      const ids = KINDS[k].map((x) => x.id);
      assert.strictEqual(new Set(ids).size, ids.length, k + ' ids repeat');
    });
    const wall = KINDS.effect.concat(KINDS.preset, KINDS.builtIn).map((x) => x.id);
    assert.strictEqual(new Set(wall).size, wall.length, 'wall pick ids repeat');
  });

  await check('builtIn holds the wall picks drawn in code: Crescendo and Wall sections', () => {
    assert.deepStrictEqual(KINDS.builtIn.map((x) => x.id).sort(), FX.BUILT_IN.slice().sort());
    assert.ok(KINDS.builtIn.some((x) => x.id === CR.CHOICE.id), 'crescendo.js CHOICE id');
  });

  await check('music: true exactly where the code reacts to sound', () => {
    // Moods: the mic moods. Effects: the board's mic effects. Built in: Crescendo (drawn from the Pi's music).
    cat.moods.forEach((m) => assert.strictEqual(m.facts.music, m.needs.mic === true, 'mood ' + m.id));
    KINDS.effect.forEach((e) => assert.strictEqual(e.facts.music, e.mic === true, 'effect ' + e.id));
    KINDS.preset.forEach((e) => assert.strictEqual(e.facts.music, false, 'preset ' + e.id));
    KINDS.builtIn.forEach((e) => assert.strictEqual(e.facts.music, e.id === CR.CHOICE.id, 'builtIn ' + e.id));
    KINDS.look.forEach((l) => assert.strictEqual(l.facts.music, false, 'look ' + l.id));
  });

  await check('sound: 2 = plays its own file (sound.play), 1 = a sound hint, 0 = none; only moods have sound', () => {
    cat.moods.forEach((m) => {
      const want = !m.sound ? 0 : m.sound.play ? 2 : 1;
      assert.strictEqual(m.facts.sound, want, 'mood ' + m.id);
    });
    all().filter((x) => x.kind !== 'mood').forEach(({ kind, item }) => assert.strictEqual(item.facts.sound, 0, kind + ' ' + item.id));
  });

  await check('lights: moods the wall plus the lamp and bars when paired, wall picks the wall, looks the lamp and bars', () => {
    cat.moods.forEach((m) => assert.deepStrictEqual(m.facts.lights, m.govee ? ['wall', 'lamp', 'bars'] : ['wall'], 'mood ' + m.id));
    KINDS.effect.concat(KINDS.preset, KINDS.builtIn).forEach((e) => assert.deepStrictEqual(e.facts.lights, ['wall'], e.id));
    KINDS.look.forEach((l) => assert.deepStrictEqual(l.facts.lights, ['lamp', 'bars'], 'look ' + l.id));
  });

  await check('motion agrees with what the item already says', () => {
    const anim = (id) => (cat.designs[id] && cat.designs[id].pv ? cat.designs[id].pv.anim : null);
    cat.moods.forEach((m) => {
      if (m.still) assert.strictEqual(m.facts.motion, 'still', 'still mood ' + m.id);
      if (m.group === 'timelapse') assert.strictEqual(m.facts.motion, 'timelapse', 'mood ' + m.id);
      if (m.needs.mic) assert.strictEqual(m.facts.motion === 'beat' || m.facts.motion === 'flash', true, 'mic mood ' + m.id);
      // A mood whose vases and halos are all still is still.
      if (m.vases && m.group !== 'timelapse' && [m.vases.design].concat(C.PAINTINGS.map((k) => m.halos && m.halos[k])).filter(Boolean).every((d) => anim(d) === 'still')) {
        assert.strictEqual(m.facts.motion, 'still', 'mood ' + m.id + ' only has still designs');
      }
    });
    KINDS.effect.forEach((e) => { if (e.group === 'sound') assert.strictEqual(e.facts.motion, 'beat', 'effect ' + e.id); });
    KINDS.look.forEach((l) => {
      const m = l.motion || 'still';
      assert.strictEqual(l.facts.motion, m === 'wave' ? 'moving' : m, 'look ' + l.id);
    });
  });

  await check('facts.check refuses bad values', () => {
    const good = { motion: 'still', music: false, sound: 0, lights: ['wall'] };
    assert.deepStrictEqual(F.check(good), []);
    [
      Object.assign({}, good, { motion: 'spin' }),
      Object.assign({}, good, { music: 'yes' }),
      Object.assign({}, good, { sound: 3 }),
      Object.assign({}, good, { lights: [] }),
      Object.assign({}, good, { lights: ['bars', 'wall'] }),
      Object.assign({}, good, { lights: ['wall', 'wall'] }),
      Object.assign({}, good, { extra: 1 }),
      null
    ].forEach((f, i) => assert.ok(F.check(f).length > 0, 'case ' + i));
    const d = JSON.parse(JSON.stringify(fx.data));
    d.effects[0].facts.motion = 'spin';
    assert.ok(FX.validate(d).some((p) => /motion/.test(p)), 'effects.js checks facts');
    const d2 = JSON.parse(JSON.stringify(fx.data));
    d2.builtIn.push({ id: 'nope', name: 'Nope', facts: d2.builtIn[0].facts });
    assert.ok(FX.validate(d2).some((p) => /builtIn nope/.test(p)), 'unknown builtIn refused');
    const c = JSON.parse(JSON.stringify(cat));
    c.moods[0].facts.sound = 5;
    assert.ok(C.validate(c, C.load(null).wall).some((p) => /sound/.test(p)), 'catalog checks facts');
    assert.throws(() => looksLib.check(Object.assign({}, looksFile[0], { facts: { motion: 'x' } })), /facts/);
  });

  await check('consumers read them: built-in looks, mood list, effects list, Lights follow choices', async () => {
    looksLib.BUILT_IN.forEach((l) => assert.ok(same(l.facts, looksFile.filter((x) => x.id === l.id)[0].facts), 'look ' + l.id));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-facts-'));
    dirs.push(dir);
    const c = ctl.createController({ env: { WLED_URL: 'http://127.0.0.1:9' }, dataDir: dir });
    const live = c.resource();
    assert.ok(live.moods.length > 0);
    live.moods.forEach((m) => assert.ok(same(m.facts, C.moodById(cat, m.id).facts), 'mood ' + m.id));
    const ef = c.effects();
    ef.items.forEach((e) => assert.ok(same(e.facts, FX.byId(fx.data, e.id).facts), e.id));
    assert.deepStrictEqual(ef.builtIn.map((x) => x.id), KINDS.builtIn.map((x) => x.id));
    const fc = c.followEffects();
    assert.strictEqual(fc[0].id, CR.CHOICE.id);
    fc.forEach((e) => assert.strictEqual(e.facts && e.facts.music, true, 'follow choice ' + e.id));
    if (c.close) await c.close();
  });

  dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* fine */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
