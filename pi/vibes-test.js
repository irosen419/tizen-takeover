/*
 * Tests for Vibes' Now and Everything off (pi/vibes.js), with fake parts.
 * Run: node pi/vibes-test.js
 * The server's routes (/vibes/off, /api/vibes/*, the "vibes" command and the
 * live resource) are checked at the end against a real server with fakes.
 */
'use strict';

const assert = require('assert');
const vibes = require('./vibes');

let passed = 0;
let failed = 0;
const queue = [];
function check(name, fn) { queue.push([name, fn]); }

const MOODS = { moods: [
  { id: 'aurora', name: 'Aurora', es: 'Aurora', sw: ['#19e3a0', '#2fa8e0'], facts: { motion: 'breathe', music: false, sound: 0, lights: ['wall', 'lamp', 'bars'] } },
  { id: 'thunderstorm', name: 'Thunderstorm', es: 'Tormenta', sw: ['#24479a'], facts: { motion: 'twinkle', music: true, sound: 2, lights: ['wall', 'lamp', 'bars'] } }
] };
const EFFECTS = { items: [{ id: 'gravimeter', name: 'Gravimeter', es: 'Gravímetro', swatch: ['#ff9a3a'], facts: { motion: 'beat', music: true, sound: 0, lights: ['wall'] } }],
  builtIn: [{ id: 'sections', name: 'Wall sections', facts: { motion: 'still', music: false, sound: 0, lights: ['wall'] } }] };
const CRES = { id: 'crescendo', name: 'Crescendo', es: 'Crescendo', swatch: ['#e2452f'] };
const LOOKS = [{ id: 'warm-drift', name: 'Warm drift', es: 'Deriva cálida', motion: 'drift', lamp: [[255, 154, 58]], bars: [] }];
const OFF_LAMPS = { on: false, look: '', lookBy: 'preset', offReason: '', gaveWay: [], follow: false, engine: { running: true, state: 'off' } };

function src(over) {
  return Object.assign({
    wall: { configured: true, id: 'off', wall: '', fx: '' }, moods: MOODS, effects: EFFECTS, crescendo: CRES,
    wallSeen: { reachable: true, on: false }, lamps: OFF_LAMPS, looks: LOOKS,
    room: { state: 'ok', lights: [{ id: 'desk', on: false, reachable: true }, { id: 'geeni', on: false, reachable: true }, { id: 'grow', kind: 'switch', on: false, reachable: true }] },
    sound: { mood: false }, spotify: { connected: true, active: false, status: '' }
  }, over || {});
}

/* --- now() --- */

check('nothing on: every cell off, any false', () => {
  const n = vibes.now(src());
  assert.strictEqual(n.wall.state, 'off');
  assert.strictEqual(n.lamps.state, 'idle');
  assert.deepStrictEqual(n.room, { on: 0, of: 2, gone: 0, away: false });
  assert.strictEqual(n.sound.state, 'quiet');
  assert.strictEqual(n.any, false);
  assert.strictEqual(n.undo, null);
});

check('a mood: its names, motion, colour; the lamp and bars show the mood too', () => {
  const n = vibes.now(src({ wall: { configured: true, id: 'aurora', wall: '', fx: '' }, lamps: Object.assign({}, OFF_LAMPS, { look: 'mood-aurora', lookBy: 'mood' }) }));
  assert.deepStrictEqual([n.wall.state, n.wall.kind, n.wall.name, n.wall.es, n.wall.motion, n.wall.by, n.wall.color], ['on', 'mood', 'Aurora', 'Aurora', 'breathe', 'mood', '#19e3a0']);
  assert.deepStrictEqual([n.lamps.state, n.lamps.kind, n.lamps.name, n.lamps.by], ['on', 'mood', 'Aurora', 'mood']);
  assert.strictEqual(n.any, true);
});

check('a mood with its own sound: Sound names the mood', () => {
  const n = vibes.now(src({ wall: { configured: true, id: 'thunderstorm', wall: '', fx: '' }, sound: { mood: true } }));
  assert.deepStrictEqual([n.sound.state, n.sound.name, n.sound.es], ['mood', 'Thunderstorm', 'Tormenta']);
});

check('a wall effect, Follow music\'s Crescendo, Wall sections, a Vibes chip', () => {
  let n = vibes.now(src({ wall: { configured: true, id: 'off', wall: 'fx:gravimeter', fx: 'gravimeter', by: '' } }));
  assert.deepStrictEqual([n.wall.kind, n.wall.name, n.wall.es, n.wall.by, n.wall.motion], ['fx', 'Gravimeter', 'Gravímetro', 'fx', 'beat']);
  n = vibes.now(src({ wall: { configured: true, id: 'off', wall: 'fx:crescendo', fx: 'crescendo', by: 'follow' } }));
  assert.deepStrictEqual([n.wall.name, n.wall.by, n.wall.color], ['Crescendo', 'follow', '#e2452f']);
  n = vibes.now(src({ wall: { configured: true, id: 'off', wall: 'sections', fx: '' } }));
  assert.deepStrictEqual([n.wall.kind, n.wall.name, n.wall.es, n.wall.motion], ['sections', 'Wall sections', 'Secciones de la pared', 'still']);
  n = vibes.now(src({ wall: { configured: true, id: 'off', wall: '', fx: '', raw: true }, chip: { name: 'Dim' } }));
  assert.deepStrictEqual([n.wall.kind, n.wall.name, n.wall.by], ['chip', 'Dim', 'vibes']);
});

check('wall: not set up, not answering, changed outside', () => {
  assert.strictEqual(vibes.now(src({ wall: { configured: false } })).wall.state, 'none');
  assert.strictEqual(vibes.now(src({ wallSeen: { reachable: false, on: false } })).wall.state, 'gone');
  const n = vibes.now(src({ wall: { configured: true, id: 'off', outside: true } }));
  assert.strictEqual(n.wall.state, 'outside');
  assert.strictEqual(n.any, true);
});

check('lamp and bars: a preset, music lights, Follow music and waiting, changed outside, off', () => {
  let n = vibes.now(src({ lamps: Object.assign({}, OFF_LAMPS, { look: 'warm-drift' }) }));
  assert.deepStrictEqual([n.lamps.state, n.lamps.kind, n.lamps.name, n.lamps.es, n.lamps.motion, n.lamps.color], ['on', 'preset', 'Warm drift', 'Deriva cálida', 'drift', '#ff9a3a']);
  n = vibes.now(src({ lamps: Object.assign({}, OFF_LAMPS, { on: true, engine: { running: true, state: 'on' } }) }));
  assert.strictEqual(n.lamps.state, 'music');
  n = vibes.now(src({ lamps: Object.assign({}, OFF_LAMPS, { on: true, follow: true, engine: { running: true, state: 'quiet' } }) }));
  assert.strictEqual(n.lamps.state, 'waiting');
  assert.strictEqual(n.follow, true);
  n = vibes.now(src({ lamps: Object.assign({}, OFF_LAMPS, { offReason: 'gave-way', gaveWay: ['lamp'] }) }));
  assert.strictEqual(n.lamps.state, 'outside');
  n = vibes.now(src({ lamps: Object.assign({}, OFF_LAMPS, { offReason: 'you' }) }));
  assert.strictEqual(n.lamps.state, 'off');
});

check('room lights: on counts only answering ones; Home Assistant away says so', () => {
  const n = vibes.now(src({ room: { state: 'error', lights: [{ id: 'a', on: true, reachable: true }, { id: 'b', on: true, reachable: false }] } }));
  assert.deepStrictEqual(n.room, { on: 1, of: 2, gone: 1, away: true });
});

check('Spotify playing on Home Hub', () => {
  assert.strictEqual(vibes.now(src({ spotify: { connected: true, active: true, status: 'playing' } })).sound.state, 'spotify');
  assert.strictEqual(vibes.now(src({ spotify: { connected: true, active: true, status: 'paused' } })).sound.state, 'quiet');
});

check('lines(): one per part, plain words, no ids', () => {
  const ls = vibes.lines(vibes.now(src({ wall: { configured: true, id: 'aurora', wall: '', fx: '' } })));
  assert.strictEqual(ls.length, 6);
  assert.ok(/^Wall: Aurora \(breathe, mood\)\.$/.test(ls[1]), ls[1]);
  assert.strictEqual(ls[3], 'Room lights: 0 of 2 on.');
  assert.deepStrictEqual(vibes.lines(null), ['Vibes: the server does not know this yet (update the Pi).']);
});

check('emptyData() is what now() of nothing set up looks like', () => {
  const e = vibes.emptyData();
  assert.deepStrictEqual(Object.keys(e).sort(), Object.keys(vibes.now({})).sort());
});

/* --- Everything off and Undo, with fakes --- */

function fakes(o) {
  const calls = [];
  const st = Object.assign({ wall: { configured: true, id: 'aurora', wall: '', fx: '', bri: 60 }, sound: true, lights: { on: false, look: '', follow: false },
    room: [{ id: 'desk', on: true, pct: 40, reachable: true }, { id: 'grow', kind: 'switch', on: true, pct: 100, reachable: true }, { id: 'geeni', on: false, reachable: true }] }, o || {});
  const timers = { list: [], setTimeout(fn, ms) { const h = { fn, ms }; this.list.push(h); return h; }, clearTimeout(h) { this.list = this.list.filter((x) => x !== h); } };
  let t = 1000;
  const d = {
    log: (l) => calls.push('log ' + l), now: () => t, timers,
    moods: {
      roomView: () => Object.assign({}, st.wall), nowFlat: () => ({ sound: st.sound }),
      base: async (w) => { calls.push('wall ' + w); st.wall = { configured: true, id: 'off', wall: w, fx: '' }; return { result: 'ok' }; },
      set: async (id, x) => { calls.push('mood ' + id + ' ' + JSON.stringify(x)); return { result: 'ok' }; },
      fx: async (id, x) => { calls.push('fx ' + id + ' ' + JSON.stringify(x)); return { result: 'ok' }; }
    },
    musicLights: {
      settings: () => st.lights, roomView: () => ({ lookBy: st.lookBy || 'preset' }),
      giveWay: async (w) => { calls.push('giveWay ' + w); st.lights = Object.assign({}, st.lights, { on: false, look: '' }); return true; },
      change: (b) => { calls.push('change ' + JSON.stringify(b)); }
    },
    lights: {
      status: () => ({ lights: st.room, wled: { mood: st.chip || null } }),
      setLight: async (id, w) => { calls.push('light ' + id + ' ' + JSON.stringify(w)); if (st.failLight === id) return { result: 'failed' }; return { result: 'ok' }; },
      applyMood: async (id) => { calls.push('chip ' + id); return { result: 'ok' }; }
    },
    lightsHa: { configured: true, has: () => true, restore: async (k, s) => { calls.push('ha ' + k + ' ' + JSON.stringify(s)); return true; } },
    followSet: async (b) => { calls.push('follow ' + JSON.stringify(b)); return { status: 200, body: { ok: true } }; },
    wallChip: () => st.chip || '',
    onChange: () => calls.push('changed')
  };
  return { d, calls, st, timers, tick: (ms) => { t += ms; } };
}

check('Everything off: music, wall, lamp and bars (twice), every room light on; Undo kept', async () => {
  const f = fakes();
  const v = vibes.createVibes(f.d);
  const r = await v.allOff('test');
  assert.strictEqual(r.result, 'ok');
  const acts = f.calls.filter((c) => !/^log|^changed/.test(c));
  assert.deepStrictEqual(acts, ['wall off', 'ha lamp {"on":false}', 'ha bars {"on":false}', 'light desk {"on":false}']);
  // Plugs (Grow Lights, humidifier) are never part of Everything off.
  assert.ok(!f.calls.some((c) => /^light grow/.test(c)));
  assert.ok(f.calls.some((c) => /^log vibes: everything off \(ok; /.test(c)));
  assert.ok(f.calls.indexOf('changed') >= 0);
  assert.strictEqual(v.undoUntil(), 1000 + vibes.UNDO_MS);
  // the lamp and bars get "off" once more a moment later
  const again = f.timers.list.find((h) => h.ms === vibes.RESEND_MS);
  assert.ok(again);
  again.fn();
  await new Promise((res) => setImmediate(res));
  assert.strictEqual(f.calls.filter((c) => c === 'ha lamp {"on":false}').length, 2);
});

check('Everything off with music lights and Follow music on: give way first, then follow off, then the wall', async () => {
  const f = fakes({ lights: { on: true, look: '', follow: true }, wall: { configured: true, id: 'off', wall: 'fx:crescendo', fx: 'crescendo', by: 'follow' }, sound: false });
  const v = vibes.createVibes(f.d);
  await v.allOff();
  const acts = f.calls.filter((c) => /^(giveWay|follow|wall)/.test(c));
  assert.deepStrictEqual(acts, ['giveWay alloff', 'follow {"on":false}', 'wall off']);
});

check('Undo puts back the lights at their level, the mood with its sound', async () => {
  const f = fakes();
  const v = vibes.createVibes(f.d);
  await v.allOff();
  f.calls.length = 0;
  f.tick(5000);
  const r = await v.undo('test');
  assert.strictEqual(r.result, 'ok');
  const acts = f.calls.filter((c) => !/^log|^changed/.test(c));
  assert.deepStrictEqual(acts, ['light desk {"on":true,"pct":40}', 'mood aurora {"bri":60,"sound":true}']);
  assert.strictEqual(v.undoUntil(), 0);
  assert.strictEqual((await v.undo()).result, 'expired');
});

check('Undo: a preset, music lights, Follow music with its effect, a wall effect, Wall sections, a chip', async () => {
  const cases = [
    [{ lights: { on: false, look: 'warm-drift', follow: false }, wall: { configured: true, id: 'off', wall: '', fx: '' } }, ['change {"look":"warm-drift"}']],
    [{ lights: { on: true, look: '', follow: false }, wall: { configured: true, id: 'off', wall: '', fx: '' } }, ['change {"on":true}']],
    [{ lights: { on: true, look: '', follow: true }, wall: { configured: true, id: 'off', fx: 'gravimeter', by: 'follow' } }, ['follow {"on":true,"ear":"pi"}', 'follow {"on":true,"fx":"gravimeter"}']],
    [{ wall: { configured: true, id: 'off', fx: 'gravimeter', by: '', bri: 40 } }, ['fx gravimeter {"bri":40}']],
    [{ wall: { configured: true, id: 'off', wall: 'sections', fx: '' } }, ['wall sections']],
    [{ wall: { configured: true, id: 'off', wall: '', fx: '', raw: true }, chip: 'dim' }, ['chip dim']]
  ];
  for (const [o, want] of cases) {
    const f = fakes(Object.assign({ room: [], sound: false }, o));
    const v = vibes.createVibes(f.d);
    await v.allOff();
    f.calls.length = 0;
    await v.undo();
    assert.deepStrictEqual(f.calls.filter((c) => /^(change |follow|fx|wall|chip|mood)/.test(c)), want, JSON.stringify(o));
  }
});

check('Undo of Follow music: on first, then its effect; a wall that did not take it is partial', async () => {
  const f = fakes({ room: [], sound: false, lights: { on: true, look: '', follow: true }, wall: { configured: true, id: 'off', fx: 'gravimeter', by: 'follow' } });
  f.d.followSet = async (b) => { f.calls.push('follow ' + JSON.stringify(b)); return { status: 200, body: { ok: true, wall: { result: b.fx ? 'off' : 'ok' } } }; };
  const v = vibes.createVibes(f.d);
  await v.allOff();
  const r = await v.undo();
  assert.strictEqual(r.parts.lamps, 'partial');
});

check('A second Everything off while Undo is open keeps what the first turned off', async () => {
  const f = fakes({ sound: false });
  const v = vibes.createVibes(f.d);
  await v.allOff();
  // everything is off now; the second press finds nothing on
  f.st.room = f.st.room.map((l) => Object.assign({}, l, { on: false }));
  f.tick(3000);
  await v.allOff();
  f.calls.length = 0;
  await v.undo();
  const back = f.calls.filter((c) => /^(light|mood)/.test(c));
  assert.deepStrictEqual(back, ['light desk {"on":true,"pct":40}', 'mood aurora {"bri":60,"sound":false}']);
});

check('The floor lamp and bars lit outside the hub are read first and put back on Undo', async () => {
  const f = fakes({ room: [], sound: false, wall: { configured: true, id: 'off', wall: '', fx: '' } });
  const lit = { on: true, brightness: 120, rgb: [255, 0, 0] };
  f.d.lightsHa.snapshot = async (k) => (k === 'lamp' ? lit : { on: false });
  const v = vibes.createVibes(f.d);
  await v.allOff();
  f.calls.length = 0;
  await v.undo();
  assert.deepStrictEqual(f.calls.filter((c) => /^ha /.test(c)), ['ha lamp ' + JSON.stringify(lit)]);
});

check('A wall effect comes back with its color set', async () => {
  const f = fakes({ room: [], sound: false, wall: { configured: true, id: 'off', fx: 'ripple', by: '', bri: 50 } });
  f.d.moods.status = () => ({ fx: { on: 'ripple', colors: 'ocean' } });
  const v = vibes.createVibes(f.d);
  await v.allOff();
  f.calls.length = 0;
  await v.undo();
  assert.deepStrictEqual(f.calls.filter((c) => /^fx/.test(c)), ['fx ripple {"colors":"ocean","bri":50}']);
});

check('Now after Everything off: the floor lamp and bars read Off, not Not in use', () => {
  const n = vibes.now({ wall: { configured: true, id: 'off' }, lamps: { on: false, look: '', offReason: 'gave-way', gaveWay: ['alloff'], follow: false, engine: {} }, room: { lights: [] } });
  assert.strictEqual(n.lamps.state, 'off');
});

check('A paused Follow music is turned off but not put back, and Now does not count it', async () => {
  const f = fakes({ room: [], sound: false, lights: { on: false, look: '', follow: true, followPaused: true }, wall: { configured: true, id: 'off', wall: '', fx: '' } });
  const v = vibes.createVibes(f.d);
  await v.allOff();
  assert.ok(f.calls.indexOf('follow {"on":false}') >= 0);
  f.calls.length = 0;
  await v.undo();
  assert.deepStrictEqual(f.calls.filter((c) => /^follow/.test(c)), []);
  assert.strictEqual(vibes.now({ lamps: { on: false, follow: true, followPaused: true, engine: {} } }).follow, false);
});

check('Undo after its time: nothing put back', async () => {
  const f = fakes();
  const v = vibes.createVibes(f.d);
  await v.allOff();
  f.calls.length = 0;
  f.tick(vibes.UNDO_MS + 1);
  assert.strictEqual((await v.undo()).result, 'expired');
  assert.deepStrictEqual(f.calls.filter((c) => !/^log|^changed/.test(c)), []);
});

check('one part failing: the rest still goes off, result partial', async () => {
  const f = fakes({ failLight: 'desk', room: [{ id: 'desk', on: true, pct: 40, reachable: true }, { id: 'bulb', on: true, pct: 50, reachable: true }] });
  f.d.moods.base = async () => { throw new Error('no answer'); };
  const v = vibes.createVibes(f.d);
  const r = await v.allOff();
  assert.strictEqual(r.result, 'partial');
  assert.strictEqual(r.parts.wall, 'failed');
  assert.strictEqual(r.parts.room, 'partial');
  assert.ok(f.calls.indexOf('light bulb {"on":false}') >= 0);
});

check('a second Everything off while one runs waits and changes nothing more', async () => {
  const f = fakes();
  const v = vibes.createVibes(f.d);
  const a = v.allOff();
  const b = v.allOff();
  assert.strictEqual((await a).result, 'ok');
  assert.strictEqual((await b).result, 'busy');
  assert.strictEqual(f.calls.filter((c) => c === 'wall off').length, 1);
});

check('no wall set up, no Home Assistant for the lamp and bars: those parts are skipped', async () => {
  const f = fakes({ wall: { configured: false }, room: [] });
  f.d.lightsHa = { configured: false, has: () => false };
  const v = vibes.createVibes(f.d);
  const r = await v.allOff();
  assert.deepStrictEqual([r.result, r.parts.wall, r.parts.lamps], ['ok', 'skipped', 'skipped']);
});

check('log lines hold fixed words and counts only', async () => {
  const f = fakes({ chip: 'secret-id' });
  const v = vibes.createVibes(f.d);
  await v.allOff('a screen');
  await v.undo('a screen');
  f.calls.filter((c) => /^log/.test(c)).forEach((l) => {
    assert.ok(!/desk|grow|aurora|secret/.test(l), l);
  });
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e)); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
