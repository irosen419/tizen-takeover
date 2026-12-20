/*
 * Tests for music lights (pi/lights/): the shared Govee config, the music
 * look with made-up audio, On/Off and quiet, giving way when a light is set
 * another way, and the hub's settings, ./hub lights and mailbox commands.
 * Run from the repo root with:
 *
 *   node pi/lights-test.js
 *
 * No real light, Home Assistant or sound card: audio is made here (click
 * tracks at a known tempo, silence, a loud jump), lights are a list of the
 * messages that would have gone out. Time is a counter starting at 0, so no
 * clock time or time zone matters. Prints one line per check.
 */
'use strict';

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const govee = require('./lights/govee');
const look = require('./lights/look');
const sessionLib = require('./lights/session');
const settingsLib = require('./lights/settings');
const haLib = require('./lights/ha');
const engineLib = require('./lights/engine');
const storeLib = require('./lights/store');
const looksLib = require('./lights/looks');
const partsLib = require('./lights/parts');
const cloudLib = require('./lights/govee-cloud');
const hubServer = require('./server');
const hubctl = require('./hubctl');
const mailbox = require('./mailbox');
const mockLights = require('../dev/mock-lights');

const TOKEN = 'test-token-0123456789abcdef-long-enough';
let passed = 0;
let failed = 0;
const tmpDirs = [];

async function check(name, fn) {
  if (process.env.LIGHTS_GREP && name.indexOf(process.env.LIGHTS_GREP) < 0) return;
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lights-'));
  tmpDirs.push(d);
  return d;
}

/* ---------- made-up audio ---------- */

// A steady seeded noise (mulberry32) so runs are the same every time.
function rng(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PER_S = look.RATE / look.BLOCK;      // blocks a second

// Blocks of 10 ms: a bed of noise with a 40 ms click on every beat; o.hat
// adds a softer click on the off-beats (eighth notes), o.accent makes beat 1
// of 4 louder, o.start shifts where the first beat falls (samples).
function clickTrack(bpm, seconds, o) {
  const opt = o || {};
  const r = rng(opt.seed || 7);
  const bed = opt.bed === undefined ? 900 : opt.bed;
  const click = opt.click || 14000;
  const n = Math.round(seconds * look.RATE);
  const every = (60 / bpm) * look.RATE;
  const clickLen = Math.round(0.04 * look.RATE);
  const start = opt.start || 0;
  const out = [];
  for (let b = 0; b * look.BLOCK < n; b++) {
    const blk = new Int16Array(look.BLOCK);
    for (let i = 0; i < look.BLOCK; i++) {
      const t = b * look.BLOCK + i + start;
      const inBeat = t % every;
      let v = (r() * 2 - 1) * bed;
      if (inBeat < clickLen) v += (r() * 2 - 1) * click * (opt.accent && Math.floor(t / every) % 4 === 0 ? 1.6 : 1);
      if (opt.hat && Math.abs(inBeat - every / 2) < clickLen / 2) v += (r() * 2 - 1) * opt.hat;
      blk[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
    }
    out.push(blk);
  }
  return out;
}

function noise(seconds, amp, seed) {
  const r = rng(seed || 5);
  const out = [];
  for (let b = 0; b < Math.round(seconds * PER_S); b++) {
    const blk = new Int16Array(look.BLOCK);
    for (let i = 0; i < look.BLOCK; i++) blk[i] = Math.round((r() * 2 - 1) * amp * (0.6 + 0.4 * Math.sin(b / 37)));
    out.push(blk);
  }
  return out;
}

function silence(seconds) {
  const out = [];
  for (let i = 0; i < Math.round(seconds * PER_S); i++) out.push(new Int16Array(look.BLOCK));
  return out;
}

function sat(c) { return look.richness(c); }

// Feed blocks; note the block index of every new pulse.
function pulsesOf(l, blocks) {
  const at = [];
  let seen = l.features().pulses;
  blocks.forEach((b, i) => {
    if (l.block(b)) l.render(1, 0);
    const n = l.features().pulses;
    if (n > seen) { at.push(i); seen = n; }
  });
  return at;
}

// How far (ms) a block index sits from the nearest beat of the track.
function offBeatMs(i, bpm, start) {
  const t = i * look.BLOCK + (start || 0);
  const every = (60 / bpm) * look.RATE;
  let d = t % every;
  if (d > every / 2) d -= every;
  return (d / look.RATE) * 1000;
}

/* ---------- a stand-in Home Assistant ---------- */

function fakeHa(initial, slowMs) {
  const states = JSON.parse(JSON.stringify(initial));
  const calls = [];
  return {
    states: states,
    calls: calls,
    configured: true,
    watch: 'full',
    has: (k) => !!states[k],
    snapshot: async (k) => {
      const copy = states[k] ? JSON.parse(JSON.stringify(states[k])) : null;
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      return copy;
    },
    restore: async (k, s) => { calls.push({ k: k, s: s }); states[k] = JSON.parse(JSON.stringify(s)); return true; },
    refreshes: [],
    refresh: async function (list) { this.refreshes.push(list.slice()); return true; },
    notes: [],
    notify: async function (id, title, message) { this.notes.push({ id: id, title: title, message: message }); return true; },
    fingerprint: (s) => haLib.fingerprint(s, 'full')
  };
}

const LAMP_BEFORE = { on: true, available: true, brightness: 120, colorMode: 'color_temp', rgb: null, kelvin: 2700, effect: null };
const BARS_BEFORE = { on: false, available: true, brightness: null, colorMode: null, rgb: null, kelvin: null, effect: null };

// An engine with a pretend clock, pretend lights and a pretend HA.
function rig(o) {
  const opt = o || {};
  const t = { now: 0 };
  const sent = [];
  const logs = [];
  const ha = opt.ha === undefined ? fakeHa({ lamp: LAMP_BEFORE, bars: BARS_BEFORE }) : opt.ha;
  const e = engineLib.createEngine({
    addresses: opt.addresses || { lamp: 'x', bars: 'y' },
    send: (k, buf) => {
      const msg = JSON.parse(buf.toString()).msg;
      sent.push({ k: k, t: t.now, msg: msg });
      // Home Assistant sees the engine's own start (its next poll of the light).
      if (ha && ha.states && ha.states[k] && msg.cmd === 'brightness') {
        ha.states[k] = { on: true, available: true, brightness: Math.round(msg.data.value * 2.55), colorMode: 'rgb', rgb: [47, 181, 163], kelvin: null, effect: null };
      }
    },
    ha: ha, now: () => t.now, log: (s) => logs.push(s), capture: null, delayMs: opt.delayMs || 0
  });
  let rev = 1;
  const settings = Object.assign(settingsLib.defaults(), opt.settings || {});
  const hub = (fields) => {
    Object.assign(settings, fields, { rev: ++rev });
    e.applyHub({ settings: Object.assign({}, settings), song: { bpm: 0 } }, 0);
  };
  const feed = async (blocks) => {
    for (const b of blocks) { t.now += 1000 / PER_S; e.block(b); }
    await new Promise((r) => setImmediate(r));
    await e.settled();
  };
  const types = () => e.report().events.map((x) => x.type);
  return { t: t, sent: sent, logs: logs, ha: ha, e: e, hub: hub, feed: feed, settings: settings, types: types };
}

async function main() {
  /* ---------- govee.js ---------- */

  await check('govee: a section frame is 20 bytes, ptReal 33 05 15 01, color, mask, XOR last', () => {
    const b = Buffer.from(govee.segmentFrame([10, 20, 30], [0, 2, 9]), 'base64');
    assert.strictEqual(b.length, 20);
    assert.deepStrictEqual([...b.slice(0, 7)], [0x33, 0x05, 0x15, 0x01, 10, 20, 30]);
    assert.strictEqual(b[12], 0b00000101);
    assert.strictEqual(b[13], 0b00000010);
    let x = 0;
    for (let i = 0; i < 19; i++) x ^= b[i];
    assert.strictEqual(b[19], x);
  });

  await check('govee: same colors share a frame, at most 6 frames a message', () => {
    const same = govee.sectionMessages(new Array(12).fill([30, 60, 90]));
    assert.strictEqual(same.length, 1);
    assert.strictEqual(JSON.parse(same[0]).msg.data.command.length, 1);
    const all = govee.sectionMessages(Array.from({ length: 12 }, (_, i) => [i * 6, 0, 0]));
    assert.strictEqual(all.length, 2);
    all.forEach((m) => assert.ok(JSON.parse(m).msg.data.command.length <= 6));
    assert.strictEqual(JSON.parse(all[0]).msg.cmd, 'ptReal');
  });

  await check('govee: geometry is lamp 7, bars 12 (two bars of 6); no address in the file', () => {
    assert.strictEqual(govee.LIGHTS.lamp.sections, 7);
    assert.strictEqual(govee.LIGHTS.bars.sections, 12);
    assert.deepStrictEqual(govee.PATHS.bars.slice().sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i));
    const src = fs.readFileSync(path.join(__dirname, 'lights', 'govee.js'), 'utf8');
    assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(src), 'an IP address in govee.js');
    assert.deepStrictEqual(govee.addressesFromEnv({ GOVEE_LAMP_IP: '10.0.0.5', GOVEE_BARS_IP: 'not an ip!' }), { lamp: '10.0.0.5' });
  });

  /* ---------- palettes and settings ---------- */

  await check('palettes: eight, Warm drift is the default, no color reads white', () => {
    const p = settingsLib.PALETTES;
    assert.strictEqual(p.palettes.length, 8);
    assert.strictEqual(p.default, 'warm-drift');
    assert.deepStrictEqual(settingsLib.paletteById('warm-drift').colors, [[220, 120, 30], [200, 70, 55], [150, 65, 135], [20, 130, 110]]);
    p.palettes.forEach((pal) => pal.colors.forEach((c) => assert.ok(sat(c) >= 0.5, pal.id + ' ' + c + ' is too pale')));
    p.palettes.forEach((pal) => assert.ok(pal.es && pal.name, 'Spanish name for ' + pal.id));
  });

  await check('settings: defaults 15 quiet minutes, Groove; checkChange refuses bad values in plain words', () => {
    const d = settingsLib.defaults();
    assert.strictEqual(d.quietMin, 15);
    assert.strictEqual(settingsLib.presetOf(d), 'groove');
    assert.deepStrictEqual(settingsLib.checkChange({ preset: 'party' }), { vibrancy: 'high', beat: 'high' });
    assert.deepStrictEqual(settingsLib.checkChange({ quietMin: 'never' }), { quietMin: 0 });
    assert.throws(() => settingsLib.checkChange({ beat: 'loud' }), /beat must be low, medium or high/);
    assert.throws(() => settingsLib.checkChange({ tempo: 3 }), /not a music lights setting/);
    assert.throws(() => settingsLib.checkChange({ quietMin: 9999 }), /quietMin/);
    assert.throws(() => settingsLib.checkChange({}), /nothing to change/);
    assert.strictEqual(settingsLib.clean({ vibrancy: 'x', quietMin: -1, on: 'yes' }).vibrancy, 'medium');
  });

  /* ---------- the look, with made-up audio ---------- */

  await check('tempo: 120, 100, 90 and 140 BPM click tracks read right (within 2) after 10 s', () => {
    [120, 100, 90, 140].forEach((bpm, k) => {
      const l = look.createLook({ palette: settingsLib.paletteById('warm-drift').colors });
      clickTrack(bpm, 10, { seed: k + 3, bed: 2500 }).forEach((b) => l.block(b));
      assert.ok(Math.abs(l.features().bpm - bpm) <= 2, bpm + ' heard as ' + l.features().bpm);
      assert.ok(l.features().sound);
    });
  });

  await check('beat lock: once settled, every pulse lands within 30 ms of a beat (Medium: one a beat)', () => {
    [[120, 3000], [96, 11000], [132, 500]].forEach(([bpm, start]) => {
      const l = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]], beat: 'medium' });
      const at = pulsesOf(l, clickTrack(bpm, 16, { start: start, bed: 2000 })).filter((i) => i > 8 * PER_S);
      const worst = Math.max.apply(null, at.map((i) => Math.abs(offBeatMs(i, bpm, start))));
      assert.ok(worst <= 30, bpm + ' BPM: a pulse ' + Math.round(worst) + ' ms off the beat');
      const perS = at.length / 8;
      assert.ok(Math.abs(perS - bpm / 60) <= 0.15, bpm + ' BPM: ' + perS.toFixed(2) + ' pulses a second');
    });
  });

  await check('beat lock: the song\'s own tempo wins when listening agrees, and fills in before it settles', () => {
    const l = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]] });
    l.setSongBpm(60);
    clickTrack(121, 10).forEach((b) => l.block(b));
    assert.ok(Math.abs(l.features().bpm - 120) <= 1, 'double of the song\'s 60: ' + l.features().bpm);
    const m = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]] });
    m.setSongBpm(118);
    silence(4).concat(clickTrack(118, 1)).forEach((b) => m.block(b));
    assert.strictEqual(m.features().bpm, 118);
  });

  await check('Beat dial is density: Low once a bar, Medium every beat, High adds the eighth notes', () => {
    const rate = (beat, o) => {
      const l = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]], beat: beat });
      return pulsesOf(l, clickTrack(120, 16, o)).filter((i) => i > 8 * PER_S).length / 8;
    };
    const hats = { hat: 6000, accent: true, bed: 1500 };
    const lo = rate('low', hats), mid = rate('medium', hats), hi = rate('high', hats);
    assert.ok(Math.abs(lo - 0.5) <= 0.15, 'low ' + lo);
    assert.ok(Math.abs(mid - 2) <= 0.15, 'medium ' + mid);
    assert.ok(Math.abs(hi - 4) <= 0.3, 'high ' + hi);
    const plain = rate('high', { accent: true });
    assert.ok(Math.abs(plain - 2) <= 0.15, 'high with no eighth notes in the song stays on the beat: ' + plain);
  });

  await check('no steady beat (noise, a pad): no pulses, only the overall mood moves', () => {
    const l = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]], beat: 'high' });
    let mx = 0;
    noise(16, 5000).forEach((b, i) => { l.block(b); if (i > 8 * PER_S) mx = Math.max(mx, l.features().pulse); });
    assert.ok(l.features().confidence < 0.2, 'confidence ' + l.features().confidence);
    assert.ok(mx < 0.15, 'pulse reached ' + mx.toFixed(2));
  });

  await check('sections: a quiet verse then a loud chorus lifts brightness within 3 s and counts a new section', () => {
    const pal = settingsLib.paletteById('warm-drift').colors;
    const l = look.createLook({ palette: pal, vibrancy: 'medium', beat: 'low' });
    const level = () => { const o = l.render(1, 0); return o.lamp.concat(o.bars).reduce((a, c) => a + Math.max.apply(null, c), 0) / 19; };
    clickTrack(110, 20, { click: 3000, bed: 400 }).forEach((b) => l.block(b));
    const verse = level();
    const before = l.features().sections;
    clickTrack(110, 3, { click: 16000, bed: 5000, seed: 9 }).forEach((b) => l.block(b));
    const chorus = level();
    assert.ok(chorus > verse * 1.4, 'verse ' + verse.toFixed(0) + ', chorus ' + chorus.toFixed(0));
    assert.strictEqual(l.features().sections, before + 1, 'a new section');
    clickTrack(110, 12, { click: 3000, bed: 400, seed: 4 }).forEach((b) => l.block(b));
    assert.ok(level() < chorus, 'back to the verse calms down');
  });

  await check('limits: no color reads white, at any dial, palette or loudness', () => {
    let worst = 1;
    settingsLib.PALETTES.palettes.forEach((p) => {
      settingsLib.LEVELS.forEach((v) => settingsLib.LEVELS.forEach((bt) => {
        const l = look.createLook({ palette: p.colors, vibrancy: v, beat: bt });
        clickTrack(150, 6, { click: 30000, bed: 4000, hat: 9000 }).concat(silence(2)).forEach((b) => {
          if (!l.block(b)) return;
          const out = l.render(1, 0);
          // Very dim colors cannot read white; there the rounding to steps of 6 decides.
          out.lamp.concat(out.bars).forEach((c) => { if (Math.max.apply(null, c) >= 60) worst = Math.min(worst, sat(c)); });
        });
      }));
    });
    assert.ok(worst >= look.MIN_RICH, 'palest color has saturation ' + worst.toFixed(2));
  });

  await check('limits: a beat changes brightness only, never the color', () => {
    const pal = settingsLib.paletteById('sunset').colors;
    const a = look.createLook({ palette: pal, vibrancy: 'medium', beat: 'high' });
    const b = look.createLook({ palette: pal, vibrancy: 'medium', beat: 'low' });
    let n = 0, worst = 0;
    clickTrack(110, 10, { hat: 5000 }).forEach((blk) => {
      const due = a.block(blk); b.block(blk);
      if (!due) return;
      const x = a.render(1, 0), y = b.render(1, 0);
      x.lamp.forEach((c, i) => {
        const d = y.lamp[i];
        if (Math.max.apply(null, c) < 60 || Math.max.apply(null, d) < 60 || Math.max.apply(null, c) >= 250) return;
        let dh = Math.abs(look.hueOf(c) - look.hueOf(d));
        if (dh > 180) dh = 360 - dh;
        worst = Math.max(worst, dh);
        n++;
      });
    });
    assert.ok(n > 100);
    assert.ok(worst <= 12, 'hue moved ' + worst.toFixed(1) + ' degrees with the beat');
  });

  await check('limits: a pulse fades over more than 150 ms; eighth notes stop above 150 BPM', () => {
    const l = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]], beat: 'medium' });
    let peak = 0, peakAt = -1, later = -1;
    clickTrack(120, 10).forEach((b, i) => {
      l.block(b);
      const p = l.features().pulse;
      if (i > 8 * PER_S && peakAt < 0 && p > 0.5) { peak = p; peakAt = i; }
      if (peakAt >= 0 && i === peakAt + Math.round(0.15 * PER_S)) later = p;
    });
    assert.ok(peakAt > 0, 'a pulse');
    assert.ok(later > 0.25 * peak, 'faded too fast: ' + later.toFixed(2) + ' of ' + peak.toFixed(2));
    const fast = look.createLook({ palette: [[200, 60, 20], [20, 120, 100]], beat: 'high' });
    const at = pulsesOf(fast, clickTrack(170, 14, { hat: 8000 })).filter((i) => i > 8 * PER_S);
    assert.ok(at.length / 6 <= 170 / 60 + 0.2, (at.length / 6).toFixed(2) + ' pulses a second at 170 BPM');
  });

  await check('dials: Low stays dim, High reaches brighter', () => {
    const pal = settingsLib.paletteById('warm-drift').colors;
    const peakOf = (v) => {
      const l = look.createLook({ palette: pal, vibrancy: v, beat: 'medium' });
      let mx = 0;
      clickTrack(140, 12, { click: 20000, bed: 3000 }).forEach((b) => {
        if (!l.block(b)) return;
        l.render(1, 0).lamp.forEach((c) => { mx = Math.max(mx, Math.max.apply(null, c)); });
      });
      return mx;
    };
    const lo = peakOf('low'), mid = peakOf('medium'), hi = peakOf('high');
    assert.ok(lo < mid && mid <= hi, [lo, mid, hi].join(' < '));
    assert.ok(lo <= 255 * 0.55, 'Low reached ' + lo);
  });

  await check('High beat: the pulse travels up the lamp (bottom first)', () => {
    const l = look.createLook({ palette: [[200, 60, 20], [200, 60, 20]], vibrancy: 'medium', beat: 'high' });
    let checked = 0, seen = 0, fresh = false;
    clickTrack(100, 12).forEach((b, i) => {
      const due = l.block(b);
      if (l.features().pulses > seen) { seen = l.features().pulses; fresh = true; }
      if (due && fresh && i > 8 * PER_S) {
        fresh = false;
        const lamp = l.render(1, 0).lamp;
        assert.ok(Math.max.apply(null, lamp[0]) > Math.max.apply(null, lamp[6]), 'bottom lit before top');
        checked++;
      }
    });
    assert.ok(checked > 0);
  });

  /* ---------- session: On, Off and quiet ---------- */

  await check('session: On fades in; quiet between songs dims; 15 quiet minutes turns it off and puts back', () => {
    const s = sessionLib.createSession();
    s.setQuietMin(15);
    assert.deepStrictEqual(s.on(0), ['begin']);
    let r = s.tick(500, false);
    assert.ok(r.gain > 0 && r.gain < 1);
    let t = 0;
    for (; t < 30000; t += 100) r = s.tick(t, true);
    assert.strictEqual(r.state, 'playing');
    assert.ok(r.rest < 0.05);
    for (; t < 35000; t += 100) r = s.tick(t, false);
    assert.strictEqual(r.state, 'between');
    assert.ok(r.rest > 0.3 && r.rest < 1, 'dims slowly: ' + r.rest);
    for (; t < 60000; t += 100) r = s.tick(t, false);
    assert.strictEqual(r.state, 'resting');
    for (; t < 30000 + 15 * 60000 - 1000; t += 1000) { r = s.tick(t, false); assert.deepStrictEqual(r.events, []); }
    let ev = [];
    for (; t < 30000 + 15 * 60000 + 5000; t += 100) ev = ev.concat(s.tick(t, false).events);
    assert.deepStrictEqual(ev, ['quiet', 'end']);
    assert.strictEqual(s.state(), 'off');
  });

  await check('session: music back fades up within a second; a short gap is not quiet; never = stays on', () => {
    const s = sessionLib.createSession();
    s.setQuietMin(0);
    s.on(0);
    let t = 0, r;
    for (; t < 60000; t += 100) r = s.tick(t, false);
    assert.ok(r.rest > 0.99);
    for (; t < 61000 + 800 + 100; t += 100) r = s.tick(t, true);
    assert.ok(r.rest < 0.01, 'rest ' + r.rest);
    r = s.tick(t += 100, false); r = s.tick(t += 100, false);
    assert.strictEqual(r.state, 'playing', 'a 0.2 s gap is still music');
    for (t += 100; t < 4 * 3600000; t += 5000) assert.deepStrictEqual(s.tick(t, false).events, []);
    assert.ok(s.isOn());
  });

  /* ---------- engine: settings, quiet, giving way ---------- */

  await check('engine: On saves the lights, takes them over, follows the music; Off fades and puts them back', async () => {
    const g = rig();
    g.hub({ on: true });
    await g.feed(clickTrack(120, 4));
    assert.ok(g.logs.indexOf('music lights: on') >= 0);
    assert.ok(g.sent.some((m) => m.msg.cmd === 'turn' && m.msg.data.value === 1));
    assert.ok(g.sent.some((m) => m.msg.cmd === 'ptReal' && m.k === 'lamp'));
    assert.ok(g.sent.some((m) => m.msg.cmd === 'ptReal' && m.k === 'bars'));
    const perSecond = g.sent.filter((m) => m.k === 'lamp' && m.msg.cmd === 'ptReal' && m.t > 2000 && m.t <= 3000).length;
    assert.ok(perSecond <= 10 * 2, perSecond + ' lamp messages in a second');
    g.hub({ on: false, offReason: 'you' });
    await g.feed(silence(2));
    assert.deepStrictEqual(g.ha.calls.map((c) => c.k).sort(), ['bars', 'lamp']);
    assert.deepStrictEqual(g.ha.states.lamp, LAMP_BEFORE);
    assert.ok(g.logs.indexOf('music lights: lights put back (2 of 2)') >= 0, g.logs.join(' | '));
    assert.strictEqual(g.e.report().state, 'off');
  });

  await check('engine: quiet for the set minutes turns off, tells the hub once, and is not restarted by the old "on"', async () => {
    const g = rig({ settings: { quietMin: 1 } });
    g.hub({ on: true });
    await g.feed(clickTrack(120, 3));
    await g.feed(silence(63));
    assert.ok(g.logs.indexOf('music lights: off after 1 quiet minute') >= 0, g.logs.join(' | '));
    assert.deepStrictEqual(g.types(), ['quiet']);
    assert.strictEqual(g.e.report().events[0].rev, g.settings.rev, 'the event carries the rev it was raised at');
    assert.strictEqual(g.ha.calls.length, 2);
    // The hub has not taken the event yet and still says on, even at a newer rev (a palette change): stays off.
    g.e.applyHub({ settings: Object.assign({}, g.settings), song: {} }, 0);
    g.e.applyHub({ settings: Object.assign({}, g.settings, { palette: 'sunset', rev: g.settings.rev + 5 }), song: {} }, 0);
    await g.feed(silence(1));
    assert.strictEqual(g.e.session.state(), 'off');
    // The hub takes it and answers off.
    g.e.applyHub({ settings: Object.assign({}, g.settings, { on: false, offReason: 'quiet', rev: g.settings.rev + 6 }), song: {} }, 1);
    assert.strictEqual(g.e.report().events.length, 0, 'event cleared once the hub took it');
    g.hub({ on: true, rev: 0 });
    assert.ok(g.e.session.isOn(), 'switching on again works');
  });

  await check('engine: a light set another way (Govee app, voice, HA) makes it give way: that light left alone, the other put back', async () => {
    const g = rig();
    g.hub({ on: true });
    await g.feed(clickTrack(120, 2));
    await g.e.watch();                                   // too soon: start commands still settling
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.feed(clickTrack(120, 1));
    assert.deepStrictEqual(await g.e.watch(), []);       // notes how they are (Home Assistant shows the start)
    assert.deepStrictEqual(await g.e.watch(), []);       // nothing changed
    const keep = g.ha.states.bars;
    g.ha.states.bars = { on: false, available: false, brightness: null, colorMode: null, rgb: null, kelvin: null, effect: null };
    assert.deepStrictEqual(await g.e.watch(), [], 'a light dropping off for a moment is not a change');
    g.ha.states.bars = keep;
    // While sections are drawn, Home Assistant reads back odd or engine colors: not a change.
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { rgb: [6, 0, 0] });
    assert.deepStrictEqual(await g.e.watch(), [], 'a near-black read-back is ours');
    const lastLamp = g.sent.filter((x) => x.k === 'lamp' && x.msg.cmd === 'ptReal').pop();
    const fb = Buffer.from(lastLamp.msg.data.command[0], 'base64');
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { rgb: [fb[4], fb[5], fb[6]].map((v) => Math.min(255, v * 2)) });
    assert.deepStrictEqual(await g.e.watch(), [], 'a color the engine sent (any brightness) is ours');
    assert.ok(g.e.session.isOn());
    // Home Assistant's brightness read-back drifts a few steps: not a change.
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { brightness: 132 });
    assert.deepStrictEqual(await g.e.watch(), [], 'brightness 140 read back as 132 is ours');
    // By default a color alone is never a change (the read-back wanders).
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { rgb: [54, 114, 138] });
    for (let i = 0; i < 4; i++) assert.deepStrictEqual(await g.e.watch(), [], 'a wandering color is not a change');
    // With LIGHTS_WATCH=color: same brightness, a color the engine never sent: Ian picked it in the Govee app.
    g.ha.watch = 'color';
    const mine = { on: true, available: true, brightness: 140, colorMode: 'rgb', rgb: [0, 0, 255], kelvin: null, effect: null };
    g.ha.states.lamp = mine;                              // Ian picks blue in the Govee app
    const before = g.sent.length;
    assert.deepStrictEqual(await g.e.watch(), [], 'a new color must hold first');
    assert.deepStrictEqual(await g.e.watch(), []);
    assert.deepStrictEqual(await g.e.watch(), ['lamp'], 'held for 3 checks: Ian set it');
    assert.strictEqual(g.e.session.state(), 'off');
    assert.deepStrictEqual(g.ha.calls.map((c) => c.k), ['bars'], 'only the bars are put back');
    assert.deepStrictEqual(g.ha.states.lamp, mine, 'the lamp keeps what Ian set');
    await g.feed(clickTrack(120, 2));
    assert.ok(!g.sent.slice(before).some((m) => m.k === 'lamp'), 'nothing more sent to the lamp');
    assert.deepStrictEqual(g.e.report().events.map((x) => [x.type, x.lights]), [['gave-way', ['lamp']]]);
    assert.ok(g.logs.indexOf('music lights: gave way (floor lamp: color)') >= 0, g.logs.join(' | '));
  });

  await check('engine: the hub\'s own scene or light gives way with nothing put back', async () => {
    const g = rig();
    g.hub({ on: true });
    await g.feed(clickTrack(120, 2));
    g.hub({ on: false, offReason: 'gave-way', gaveWay: ['hub'] });
    await g.feed(silence(2));
    assert.strictEqual(g.e.session.state(), 'off');
    assert.deepStrictEqual(g.ha.calls, []);
  });

  await check('engine: palette and dials change live; no addresses means nothing starts', async () => {
    const g = rig();
    g.hub({ on: true, palette: 'ocean', vibrancy: 'low', beat: 'low' });
    await g.feed(clickTrack(120, 3));
    const last = g.sent.filter((m) => m.msg.cmd === 'ptReal').pop();
    const b = Buffer.from(last.msg.data.command[0], 'base64');
    assert.ok(b[6] >= b[4], 'ocean leans blue, not amber');
    const n = rig({ addresses: {} });
    n.hub({ on: true });
    assert.strictEqual(n.e.session.isOn(), false);
    assert.deepStrictEqual(n.types(), ['no-lights']);
  });

  await check('engine: without Home Assistant, Off switches the lights off rather than leaving music colors', async () => {
    const g = rig({ ha: null });
    g.hub({ on: true });
    await g.feed(clickTrack(120, 2));
    g.hub({ on: false, offReason: 'you' });
    await g.feed(silence(2));
    const offs = g.sent.filter((m) => m.msg.cmd === 'turn' && m.msg.data.value === 0).map((m) => m.k).sort();
    assert.deepStrictEqual(offs, ['bars', 'lamp']);
  });

  await check('engine: a late Home Assistant poll of the old state is not taken for a change', async () => {
    const ha = fakeHa({ lamp: LAMP_BEFORE, bars: BARS_BEFORE });
    const g = rig({ ha: ha });
    g.hub({ on: true });
    await g.feed(clickTrack(120, 1));
    ha.states.lamp = LAMP_BEFORE;                          // HA has not polled the lamp since the start
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.feed(clickTrack(120, 1));
    assert.deepStrictEqual(await g.e.watch(), []);
    ha.states.lamp = { on: true, available: true, brightness: 140, colorMode: 'rgb', rgb: [47, 181, 163], kelvin: null, effect: null };
    assert.deepStrictEqual(await g.e.watch(), [], 'now it arms');
    assert.ok(g.e.session.isOn());
  });

  await check('engine: frames waiting on the speaker delay are dropped once it gives way', async () => {
    const g = rig({ delayMs: 40 });
    g.hub({ on: true });
    await g.feed(clickTrack(120, 2));
    g.hub({ on: false, offReason: 'gave-way', gaveWay: ['hub'] });
    const at = g.sent.length;
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(!g.sent.slice(at).some((m) => m.msg.cmd === 'ptReal'), 'a delayed frame landed after giving way');
  });

  await check('engine: Off right after On waits for the saved state, then puts it back (not switched off)', async () => {
    const g = rig({ ha: fakeHa({ lamp: LAMP_BEFORE, bars: BARS_BEFORE }, 40) });
    g.hub({ on: true });
    const s = g.e.shutdown();
    await s;
    await g.e.settled();
    assert.deepStrictEqual(g.ha.states.lamp, LAMP_BEFORE);
    assert.ok(!g.sent.some((m) => m.msg.cmd === 'turn' && m.msg.data.value === 0 && m.k === 'lamp'));
  });

  await check('engine: a WAV header from the capture is skipped', () => {
    const skip = engineLib.createWavSkip();
    const hdr = Buffer.alloc(44);
    hdr.write('RIFF', 0, 'latin1'); hdr.write('WAVE', 8, 'latin1'); hdr.write('fmt ', 12, 'latin1');
    hdr.writeUInt32LE(16, 16); hdr.write('data', 36, 'latin1');
    const pcm = Buffer.from([1, 2, 3, 4]);
    assert.deepStrictEqual([...skip(Buffer.concat([hdr, pcm]))], [1, 2, 3, 4]);
    assert.deepStrictEqual([...skip(Buffer.from([5]))], [5]);
  });

  await check('ha: restore puts back color temp, color or off; entity ids only from .env, never invented', () => {
    assert.deepStrictEqual(haLib.restoreCall('light.a', LAMP_BEFORE), { service: 'turn_on', body: { entity_id: 'light.a', brightness: 120, color_temp_kelvin: 2700 } });
    assert.deepStrictEqual(haLib.restoreCall('light.a', BARS_BEFORE).service, 'turn_off');
    const c = haLib.configFromEnv({ HA_TOKEN: 't', SOUNDLIGHTS_HA_LAMP: 'light.lamp_1', LIGHTS_HA_BARS: 'not an id' }, govee.LIGHTS);
    assert.deepStrictEqual(c.entities, { lamp: 'light.lamp_1' });
    assert.strictEqual(haLib.configFromEnv({ LIGHTS_WATCH: 'power' }, govee.LIGHTS).watch, 'power');
    assert.strictEqual(haLib.configFromEnv({ LIGHTS_WATCH: 'color' }, govee.LIGHTS).watch, 'color');
    assert.strictEqual(haLib.brightnessMoved(140, 132), false, 'read-back drift');
    assert.strictEqual(haLib.brightnessMoved(140, 60), true, 'dimmed in the app');
    const a = haLib.readState({ state: 'on', attributes: { rgb_color: [1, 2, 3], brightness: 9, color_mode: 'rgb' } });
    const b = Object.assign({}, a, { rgb: [9, 9, 9] });
    assert.strictEqual(haLib.fingerprint(a, 'power'), haLib.fingerprint(b, 'power'));
    assert.strictEqual(haLib.fingerprint(a, 'full'), haLib.fingerprint(b, 'full'), 'the color is checked on its own');
    assert.notStrictEqual(haLib.fingerprint(a, 'full'), haLib.fingerprint(Object.assign({}, a, { colorMode: 'color_temp', kelvin: 3000 }), 'full'));
    assert.strictEqual(haLib.colorIsOurs([6, 0, 0], []), true, 'dim read-back');
    assert.strictEqual(haLib.colorIsOurs([220, 120, 30], [[110, 60, 15]]), true, 'same mix, other brightness');
    assert.strictEqual(haLib.colorIsOurs([0, 0, 255], [[110, 60, 15]]), false);
  });

  /* ---------- the hub: store, routes, ./hub, mailbox ---------- */

  await check('store: settings saved to data/lights.json; the engine report answers settings and the song tempo', () => {
    const dir = tmpDir();
    let bpm = 0;
    const st = storeLib.createStore({ dataDir: dir, songBpm: () => bpm });
    st.change({ on: true, preset: 'chill' });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'lights.json'), 'utf8'));
    assert.strictEqual(saved.on, true);
    assert.strictEqual(saved.vibrancy, 'low');
    bpm = 121.4;
    const r = st.engineReport({ state: 'playing', lights: ['lamp', 'bars', 'evil'], events: [] });
    assert.strictEqual(r.song.bpm, 121);
    assert.strictEqual(r.settings.on, true);
    assert.deepStrictEqual(st.status().engine.lights, ['lamp', 'bars']);
    st.engineReport({ events: [{ type: 'quiet' }] });
    assert.strictEqual(st.settings().offReason, 'quiet');
    assert.strictEqual(storeLib.createStore({ dataDir: dir }).settings().on, false, 'kept across a restart');
  });

  await check('store: Lights follow\'s wall sync is marked as its own, undone only while still its own, and never set by a person', () => {
    const dir = tmpDir();
    const st = storeLib.createStore({ dataDir: dir });
    assert.strictEqual(st.settings().wallBy, '');
    assert.strictEqual(st.followWallOn(), true);
    assert.deepStrictEqual([st.settings().wall, st.settings().wallBy], [true, 'follow']);
    assert.strictEqual(st.followWallOn(), false, 'already on');
    assert.strictEqual(storeLib.createStore({ dataDir: dir }).settings().wallBy, 'follow', 'kept across a restart');
    assert.strictEqual(st.followWallOff(), true);
    assert.deepStrictEqual([st.settings().wall, st.settings().wallBy], [false, '']);
    assert.strictEqual(st.followWallOff(), false, 'nothing to undo');
    // A person's switch is theirs.
    st.change({ wall: true });
    assert.strictEqual(st.followWallOn(), false);
    assert.strictEqual(st.followWallOff(), false, 'his wall sync stays on');
    assert.strictEqual(st.settings().wall, true);
    st.change({ wall: false });
    st.followWallOn();
    st.change({ wall: true });
    assert.strictEqual(st.settings().wallBy, '', 'switched by hand while follow had it: his now');
    assert.strictEqual(st.followWallOff(), false);
    assert.throws(() => st.change({ wallBy: 'follow' }), /400|not|unknown|only/i);
    assert.strictEqual(settingsLib.clean({ wall: false, wallBy: 'follow' }).wallBy, '', 'no mark without wall sync');
  });

  await check('store: extraLooks (Moods\' own looks) are picked by id and painted, never listed', () => {
    const extra = [{ id: 'mood-test', name: 'Test', lamp: { brightness: 20, color: [255, 0, 0] }, bars: { brightness: 20, color: [0, 0, 255] } }];
    const st = storeLib.createStore({ dataDir: tmpDir(), extraLooks: () => extra });
    st.change({ on: true });
    st.change({ look: 'mood-test' });
    assert.strictEqual(st.settings().look, 'mood-test');
    assert.strictEqual(st.settings().on, false, 'a preset wins over music lights, as before');
    assert.deepStrictEqual(st.engineReport({ state: 'off' }).look, extra[0]);
    assert.ok(!st.status().looks.some((l) => l.id === 'mood-test'));
    assert.ok(!st.screenData().looks.some((l) => l.id === 'mood-test'));
    assert.strictEqual(st.screenData().looks.length, storeLib.createStore({ dataDir: tmpDir() }).screenData().looks.length);
    assert.throws(() => storeLib.createStore({ dataDir: tmpDir() }).change({ look: 'mood-test' }), /no preset/);
  });

  await check('store: an event raised before the latest switch on is ignored (a resend cannot turn a new session off)', () => {
    const st = storeLib.createStore({ dataDir: tmpDir() });
    st.change({ on: true });
    const old = st.settings().rev;
    st.engineReport({ events: [{ type: 'quiet', rev: old }] });
    assert.strictEqual(st.settings().on, false);
    st.change({ on: true });
    st.engineReport({ events: [{ type: 'quiet', rev: old }] });
    assert.strictEqual(st.settings().on, true, 'the resent quiet was ignored');
  });

  await check('store: giveWay waits for the engine to report off (or gives up), and is instant without an engine', async () => {
    const st = storeLib.createStore({ dataDir: tmpDir() });
    assert.strictEqual(await st.giveWay('hub'), false);
    st.change({ on: true });
    assert.strictEqual(await st.giveWay('hub'), true, 'no engine running: at once');
    st.change({ on: true });
    st.engineReport({ state: 'playing', events: [] });
    let done = false;
    const p = st.giveWay('hub', 1000).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(done, false, 'waits while the engine still plays');
    st.engineReport({ state: 'off', events: [] });
    await p;
    assert.strictEqual(done, true);
  });

  await check('store: giving way only when on; the engine\'s gave-way names the light', async () => {
    const st = storeLib.createStore({ dataDir: tmpDir() });
    assert.strictEqual(await st.giveWay('hub'), false);
    st.change({ on: true });
    st.engineReport({ events: [{ type: 'gave-way', lights: ['bars'] }] });
    assert.deepStrictEqual([st.settings().on, st.settings().offReason, st.settings().gaveWay], [false, 'gave-way', ['bars']]);
    st.change({ on: true });
    assert.deepStrictEqual([st.settings().offReason, st.settings().gaveWay], ['', []]);
  });

  await check('store: a give-way pauses Lights follow; Spotify starts leave the lights alone until follow or music lights are switched on again', async () => {
    const dir = tmpDir();
    const notes = [];
    const logs = [];
    const st = storeLib.createStore({ dataDir: dir, onFollowPause: (p) => notes.push(p), log: (l) => logs.push(l) });
    st.followSwitch(true);
    assert.deepStrictEqual([st.settings().follow, st.settings().on, st.settings().followPaused], [true, true, false]);
    // The engine noticed the bars set another way (Govee app, voice, HA).
    st.engineReport({ events: [{ type: 'gave-way', lights: ['bars'] }] });
    assert.deepStrictEqual([st.settings().on, st.settings().follow, st.settings().followPaused], [false, true, true]);
    assert.deepStrictEqual(notes, [true]);
    assert.ok(logs.indexOf('music lights: Lights follow paused, the lights were set another way') >= 0);
    assert.strictEqual(st.screenData().followPaused, true);
    assert.strictEqual(st.roomView().followPaused, true);
    assert.strictEqual(storeLib.createStore({ dataDir: dir }).settings().followPaused, true, 'kept across a restart');
    // Pause and resume Spotify: nothing switches on over the change.
    assert.strictEqual(st.followStart(), false);
    assert.strictEqual(st.settings().on, false);
    assert.ok(logs.some((l) => /Spotify started, Lights follow is paused/.test(l)));
    // Flipping the switch again (TV or HA) clears it and starts now.
    st.followSwitch(true);
    assert.deepStrictEqual([st.settings().on, st.settings().followPaused], [true, false]);
    assert.deepStrictEqual(notes, [true, false]);
    // The hub's own give-way (an Ambience scene with the lamp) pauses too, and
    // so does one while music lights wait between songs (follow armed, off).
    await st.giveWay('hub');
    assert.strictEqual(st.settings().followPaused, true);
    st.change({ follow: true });
    assert.strictEqual(st.settings().followPaused, false, './hub lights follow on clears it');
    st.engineReport({ events: [{ type: 'quiet' }] });
    assert.deepStrictEqual([st.settings().on, st.settings().followPaused], [false, false], 'a quiet stop is not a pause');
    assert.strictEqual(await st.giveWay('hub'), false);
    assert.strictEqual(st.settings().followPaused, true, 'armed between songs: paused');
    st.change({ on: true });
    assert.strictEqual(st.settings().followPaused, false, 'music lights on clears it');
    // Speaker gone is not a pause; follow off clears it for good.
    st.speakerGone();
    assert.strictEqual(st.settings().followPaused, false);
    st.engineReport({ events: [] });
    await st.giveWay('hub');
    st.followSwitch(false);
    assert.deepStrictEqual([st.settings().follow, st.settings().followPaused], [false, false]);
    assert.strictEqual(st.followStart(), false);
    await st.giveWay('hub');
    assert.strictEqual(st.settings().followPaused, false, 'follow off: never paused');
    assert.strictEqual(settingsLib.clean({ follow: false, followPaused: true }).followPaused, false);
    assert.throws(() => st.change({ followPaused: false }), /not a music lights setting/);
  });

  await check('store: a preset picked by a person pauses Lights follow; a mood\'s own look (Sunrise) does not; a preset ended another way does', () => {
    const extra = [{ id: 'mood-test', name: 'Test', lamp: { brightness: 20, color: [255, 0, 0] }, bars: { brightness: 20, color: [0, 0, 255] } }];
    const st = storeLib.createStore({ dataDir: tmpDir(), extraLooks: () => extra });
    st.change({ follow: true });
    st.change({ look: 'mood-test' }, 'mood');
    assert.strictEqual(st.settings().followPaused, false, 'Sunrise\'s look');
    // That look changed another way (the engine saw it): the lights are someone else's now.
    st.engineReport({ events: [{ type: 'look-changed', lookAt: st.settings().lookAt }] });
    assert.deepStrictEqual([st.settings().look, st.settings().followPaused], ['', true]);
    st.change({ follow: true });
    const id = st.screenData().looks[0].id;
    st.change({ look: id });
    assert.strictEqual(st.settings().followPaused, true, 'his own preset');
    assert.strictEqual(st.followStart(), false);
    assert.strictEqual(st.settings().look, id, 'the preset stays');
  });

  /* ---------- paired presets (looks.js) ---------- */

  const DUSK_LAMP = [[255, 19, 200], [230, 20, 240], [180, 30, 255], [140, 40, 255], [100, 50, 255], [60, 60, 255], [40, 70, 255]];
  // Magenta presets live on the Pi (they fire Ian's Govee snapshots), so
  // the tests bring LAN-only ones of their own.
  const LOCAL = {
    'magenta-dusk': looksLib.check({ id: 'magenta-dusk', name: 'Magenta dusk', lamp: { brightness: 48, gradient: DUSK_LAMP }, bars: { brightness: 48, color: [255, 19, 247] } }),
    'magenta-wave': looksLib.check({ id: 'magenta-wave', name: 'Magenta wave', motion: 'wave', lamp: { brightness: 48, gradient: DUSK_LAMP }, bars: { brightness: 48, gradient: [[255, 19, 247], [200, 25, 255], [255, 19, 247]] } })
  };
  const lookById = (id) => LOCAL[id] || looksLib.BUILT_IN.find((l) => l.id === id);
  // Hand the rig's engine settings plus the preset the hub would send.
  const hubLook = (g, fields, def) => {
    // The engine's first hub answer (no preset yet), as when it starts.
    if (!g.started) { g.started = true; g.e.applyHub({ settings: Object.assign({}, g.settings), look: null, song: { bpm: 0 } }, 0); }
    Object.assign(g.settings, fields, { rev: g.settings.rev + 1 });
    if (fields.look) g.settings.lookAt = g.settings.rev;
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: g.settings.look ? (def || lookById(g.settings.look)) : null, song: { bpm: 0 } }, 0);
  };
  const tick = async (g, ms) => { for (let i = 0; i < ms / 100; i++) { g.t.now += 100; g.e.idle(); } await new Promise((r) => setImmediate(r)); await g.e.settled(); };
  const ptReals = (g, k, from) => g.sent.filter((x) => x.k === k && x.msg.cmd === 'ptReal' && x.t >= (from || 0));
  // The colors one light shows after these messages (by section).
  const shown = (msgs, n) => {
    const out = new Array(n).fill(null);
    msgs.forEach((x) => x.msg.data.command.forEach((f) => {
      const b = Buffer.from(f, 'base64');
      const mask = b[12] | (b[13] << 8);
      for (let i = 0; i < n; i++) if (mask & (1 << i)) out[i] = [b[4], b[5], b[6]];
    }));
    return out;
  };

  await check('looks: built-ins check out; a gradient lamp reads bottom to top (Magenta dusk) with solid magenta bars', () => {
    assert.ok(looksLib.BUILT_IN.length >= 4);
    ['octane', 'rainforest', 'thunderstorm', 'warm-drift'].forEach((id) => assert.ok(looksLib.BUILT_IN.find((l) => l.id === id), id));
    looksLib.BUILT_IN.forEach((l) => assert.ok(l.name && l.es, 'Spanish name for ' + l.id));
    const r = looksLib.resolve(lookById('magenta-dusk'), 0);
    assert.deepStrictEqual(r.lamp.colors, DUSK_LAMP);
    assert.deepStrictEqual(r.bars.colors, new Array(12).fill([255, 19, 247]));
    assert.deepStrictEqual([r.lamp.brightness, r.bars.brightness], [48, 48]);
    // Octane: gold at the top of both bars (sections 0 and 6), emerald at the bottom.
    const o = looksLib.resolve(lookById('octane'), 0);
    assert.deepStrictEqual([o.bars.colors[0], o.bars.colors[6], o.bars.colors[5]], [[255, 150, 0], [255, 150, 0], [0, 120, 20]]);
    assert.deepStrictEqual(o.lamp.colors[0], [0, 120, 20]);
    assert.deepStrictEqual(o.lamp.colors[6], [255, 150, 0]);
  });

  await check('looks: drift and wave move the colors along the lamp without new colors; checks refuse bad presets plainly', () => {
    const w = lookById('magenta-wave');
    const w0 = looksLib.resolve(w, 0).lamp.colors;
    const w1 = looksLib.resolve(w, looksLib.WAVE_PERIOD_MS / 4).lamp.colors;
    assert.notDeepStrictEqual(w0, w1);
    assert.deepStrictEqual(looksLib.resolve(w, looksLib.WAVE_PERIOD_MS).lamp.colors, w0, 'one wave is 17 s');
    assert.notDeepStrictEqual(w0[0], w0[3], 'each section is behind the one before');
    [w0, w1].forEach((cols) => cols.forEach((c) => c.forEach((v) => assert.strictEqual(v % 2, 0, 'rounded to even steps'))));
    const d = looksLib.check({ id: 'd', name: 'D', motion: 'drift', lamp: lookById('magenta-dusk').lamp, bars: { brightness: 40, color: [255, 19, 247] } });
    const a = looksLib.resolve(d, 0).lamp.colors;
    const b = looksLib.resolve(d, looksLib.DRIFT_PERIOD_MS / 4).lamp.colors;
    assert.notDeepStrictEqual(a, b, 'a quarter period later the lamp has moved');
    const inRange = (c) => c[0] >= 40 && c[0] <= 255 && c[2] >= 200;
    [a, b, w0, w1].forEach((cols) => cols.forEach((c) => assert.ok(inRange(c), c + ' is not a pink-purple-blue')));
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { brightness: 50 }, bars: { brightness: 50, color: [1, 2, 3] } }), /exactly one of/);
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { brightness: 0, color: [1, 2, 3] }, bars: { brightness: 50, color: [1, 2, 3] } }), /brightness must be 1-100/);
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { brightness: 5, sections: [[1, 2, 3]] }, bars: { brightness: 50, color: [1, 2, 3] } }), /sections must be 7/);
    assert.throws(() => looksLib.check({ id: 'Bad id', name: 'X' }), /id must be/);
    assert.strictEqual(looksLib.idFromName('Café rosado!'), 'my-cafe-rosado');
    const saved = looksLib.fromStates('Pink', { lamp: { on: true, available: true, brightness: 122, rgb: [255, 19, 247] }, bars: { on: true, available: true, brightness: 122, rgb: [255, 19, 247] } });
    assert.deepStrictEqual([saved.id, saved.lamp.brightness, saved.lamp.color], ['my-pink', 48, [255, 19, 247]]);
    assert.throws(() => looksLib.fromStates('Pink', { lamp: { on: false, available: true }, bars: { on: true, available: true } }), /floor lamp is off/);
  });

  /* ---------- Vibes parts (parts.js) ---------- */

  await check('parts: a change is checked plainly; colors by id, #hex or [r, g, b]', () => {
    assert.deepStrictEqual(partsLib.checkChange({ part: 'bar1', on: false }), { part: 'bar1', on: false });
    assert.deepStrictEqual(partsLib.checkChange({ part: 'bar2', color: 'teal' }).color, [0, 200, 170]);
    assert.deepStrictEqual(partsLib.checkChange({ part: 'lamp', color: '#ff8800' }).color, [255, 136, 0]);
    assert.deepStrictEqual(partsLib.checkChange({ part: 'lamp', color: [1, 2, 3], level: 30 }), { part: 'lamp', color: [1, 2, 3], level: 30 });
    assert.throws(() => partsLib.checkChange({ part: 'bar3', on: true }), /part must be lamp, bar1, bar2/);
    assert.throws(() => partsLib.checkChange({ part: 'bar1' }), /say what to change/);
    assert.throws(() => partsLib.checkChange({ part: 'bar1', color: 'mauve' }), /color must be/);
    assert.throws(() => partsLib.checkChange({ part: 'bar1', level: 0 }), /level must be/);
    assert.throws(() => partsLib.checkChange({ part: 'bar1', on: true, x: 1 }), /"x" is not a part setting/);
  });

  await check('parts: seeded from a preset, Bar 1 off leaves Bar 2 in the preset\'s colors and the lamp as it was; the look checks out', () => {
    const dusk = looksLib.resolve(lookById('magenta-dusk'), 0);
    const p = partsLib.apply(partsLib.seed(dusk, null, null), { part: 'bar1', on: false });
    const look = looksLib.check(partsLib.toLook(p));
    assert.deepStrictEqual(look.lamp.sections, dusk.lamp.colors);
    assert.deepStrictEqual(look.bars.sections.slice(0, 6), new Array(6).fill([0, 0, 0]));
    assert.deepStrictEqual(look.bars.sections.slice(6), dusk.bars.colors.slice(6));
    // Bar 2 off too: the bars device goes off; the lamp off as well: nothing lit.
    const p2 = partsLib.apply(p, { part: 'bar2', on: false });
    assert.deepStrictEqual(partsLib.toLook(p2).bars, { off: true });
    const p3 = partsLib.apply(p2, { part: 'lamp', on: false });
    assert.deepStrictEqual(partsLib.toLook(p3).lamp, { off: true });
    assert.strictEqual(partsLib.anyOn(p3), false);
    // Seeding from the parts look itself keeps a dark bar off.
    const again = partsLib.seed(looksLib.resolve(partsLib.toLook(p), 0), null, null);
    assert.deepStrictEqual([again.bar1.on, again.bar2.on, again.lamp.on], [false, true, true]);
  });

  await check('parts: with no preset on the lamp is left alone and the other bar keeps Home Assistant\'s color; levels share one bars brightness', () => {
    const seeded = partsLib.seed(null, null, { available: true, on: true, rgb: [10, 20, 30], brightness: 128 });
    const p = partsLib.apply(seeded, { part: 'bar1', color: 'red', level: 80 });
    const look = partsLib.toLook(p);
    assert.deepStrictEqual(look.lamp, { keep: true });
    assert.strictEqual(look.bars.brightness, 80);
    assert.deepStrictEqual(look.bars.sections[0], [255, 40, 20]);
    // Bar 2 at 50% of the bars' 80: its colors dimmed by 50/80.
    assert.deepStrictEqual(look.bars.sections[6], [6, 13, 19]);
    // Bars unknown (no Home Assistant): the other bar is dark, not a guess.
    const q = partsLib.toLook(partsLib.apply(partsLib.seed(null, null, null), { part: 'bar2', color: 'blue' }));
    assert.deepStrictEqual(q.bars.sections[0], [0, 0, 0]);
    assert.deepStrictEqual(q.bars.sections[11], [42, 44, 255]);
    const v = partsLib.view(p, true);
    assert.deepStrictEqual(v.items.map((x) => [x.id, x.on, x.color]), [['lamp', null, 'warm'], ['bar1', true, 'red'], ['bar2', true, '']]);
    assert.strictEqual(partsLib.view(p, false).items[1].on, null, 'not the look on now: on/off not known');
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { off: true, brightness: 4 }, bars: { keep: true } }), /"off" must be true and alone/);
  });

  await check('engine: a parts look switches a light off (twice), leaves a kept one alone, paints Bar 2 with Bar 1 dark, and watches only the lit light', async () => {
    const g = rig();
    const p = partsLib.apply(partsLib.seed(null, null, { available: true, on: true, rgb: [0, 200, 170], brightness: 102 }), { part: 'bar1', on: false });
    const def = partsLib.toLook(partsLib.apply(p, { part: 'lamp', on: false }));
    hubLook(g, { look: 'parts' }, def);
    const setup = g.sent.filter((x) => x.t === 0).map((x) => x.k + ':' + x.msg.cmd + (x.msg.cmd === 'turn' ? x.msg.data.value : ''));
    assert.deepStrictEqual(setup, ['lamp:turn0', 'lamp:turn0', 'bars:turn1', 'bars:colorwc', 'bars:brightness']);
    await tick(g, 1200);
    assert.strictEqual(ptReals(g, 'lamp').length, 0);
    const bars = shown(ptReals(g, 'bars'), 12);
    assert.deepStrictEqual(bars.slice(0, 6), new Array(6).fill([0, 0, 0]));
    assert.deepStrictEqual(bars.slice(6), new Array(6).fill([0, 200, 170]));
    // The lamp reads off in Home Assistant (as it should): not a change.
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();
    assert.deepStrictEqual(await g.e.watch(), []);
    assert.ok(g.e.looking(), 'the look goes on');
    // A kept lamp: nothing sent to it at all.
    const g2 = rig();
    hubLook(g2, { look: 'parts' }, partsLib.toLook(partsLib.apply(partsLib.seed(null, null, null), { part: 'bar2', color: 'pink' })));
    await tick(g2, 1200);
    assert.strictEqual(g2.sent.filter((x) => x.k === 'lamp').length, 0);
  });

  await check('engine: a part changed while music lights play: the bars painted, the lamp (left as it is) put back from its saved state, not left on a music frame', async () => {
    const g = rig();
    hubLook(g, { on: true });
    await g.feed(clickTrack(120, 3));
    const def = partsLib.toLook(partsLib.apply(partsLib.seed(null, null, null), { part: 'bar1', color: 'teal' }));
    assert.deepStrictEqual(def.lamp, { keep: true });
    hubLook(g, { on: false, offReason: 'look', look: 'parts' }, def);
    await g.e.settled();
    await tick(g, 1200);
    assert.ok(g.ha.calls.some((c) => c.k === 'lamp'), 'the lamp put back: ' + JSON.stringify(g.ha.calls));
    assert.ok(!g.ha.calls.some((c) => c.k === 'bars'), 'the bars are the look\'s');
    assert.deepStrictEqual(shown(ptReals(g, 'bars', g.t.now - 1200), 12)[0], [0, 200, 170]);
  });

  await check('engine: a preset paints both lights (power, brightness, then section colors twice), nothing put back', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-dusk' });
    const setup = g.sent.filter((x) => x.t === 0).map((x) => x.k + ':' + x.msg.cmd);
    assert.deepStrictEqual(setup, ['lamp:turn', 'lamp:colorwc', 'lamp:brightness', 'bars:turn', 'bars:colorwc', 'bars:brightness']);
    assert.strictEqual(g.sent.find((x) => x.k === 'lamp' && x.msg.cmd === 'brightness').msg.data.value, 48);
    await tick(g, 1200);
    assert.deepStrictEqual(shown(ptReals(g, 'lamp'), 7), DUSK_LAMP);
    assert.deepStrictEqual(shown(ptReals(g, 'bars'), 12), new Array(12).fill([255, 19, 247]));
    const n = ptReals(g, 'lamp').length;
    assert.ok(n >= 2, 'sent twice');
    await tick(g, 3000);
    assert.strictEqual(ptReals(g, 'lamp').length, n, 'a still preset is not resent over and over');
    assert.deepStrictEqual(g.ha.calls, []);
    // The same settings resent do not paint again; a new pick of the same preset does.
    const before = g.sent.length;
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: lookById('magenta-dusk'), song: { bpm: 0 } }, 0);
    assert.strictEqual(g.sent.length, before);
    hubLook(g, { look: 'magenta-dusk' });
    assert.ok(g.sent.length > before);
  });

  await check('engine: a wave preset keeps moving (ten updates a second at most); clearing it stops sending', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    const t0 = g.t.now;
    await tick(g, 10000);
    const n = ptReals(g, 'lamp', t0 + 1).length;
    assert.ok(n >= 30 && n <= 10 * 10 * 2, n + ' lamp messages in 10 s');
    hubLook(g, { look: '' });
    const t1 = g.t.now;
    await tick(g, 3000);
    assert.strictEqual(ptReals(g, 'lamp', t1 + 1).length, 0);
  });

  await check('engine: music lights pause a preset and paint it again when they stop (not the saved state)', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-dusk' });
    await tick(g, 1200);
    hubLook(g, { on: true });
    await g.feed(clickTrack(120, 3));
    assert.notStrictEqual(g.e.session.state(), 'off');
    const t0 = g.t.now;
    hubLook(g, { on: false, offReason: 'you' });
    await g.feed(silence(2));
    await tick(g, 1200);
    assert.strictEqual(g.e.session.state(), 'off');
    assert.deepStrictEqual(g.ha.calls, [], 'nothing put back from Home Assistant');
    assert.ok(g.logs.indexOf('music lights: preset painted again') >= 0, g.logs.join(' | '));
    assert.deepStrictEqual(shown(ptReals(g, 'lamp', t0), 7), DUSK_LAMP);
  });

  await check('engine: a preset picked while music plays stops it at once (no fade) and paints the preset', async () => {
    const g = rig();
    hubLook(g, { on: true });
    await g.feed(clickTrack(120, 3));
    hubLook(g, { on: false, offReason: 'look', look: 'octane' });
    assert.strictEqual(g.e.session.state(), 'off', 'no fade');
    await g.e.settled();
    const t0 = g.t.now;
    await tick(g, 1200);
    assert.deepStrictEqual(g.ha.calls, []);
    const o = looksLib.resolve(lookById('octane'), 0);
    assert.deepStrictEqual(shown(ptReals(g, 'bars', t0), 12), o.bars.colors);
  });

  await check('engine: a light set another way ends the preset and tells the hub (look-changed)', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-dusk' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();                       // notes the preset's state
    assert.deepStrictEqual(await g.e.watch(), []);
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { brightness: 250 });
    assert.deepStrictEqual(await g.e.watch(), ['lamp']);
    const ev = g.e.report().events.find((x) => x.type === 'look-changed');
    assert.ok(ev && ev.lookAt === g.settings.lookAt);
    assert.strictEqual(g.e.looking(), null);
  });

  await check('engine: after a restart a still preset is not painted over the lights; a moving one carries on', async () => {
    const g = rig();
    g.started = true;
    Object.assign(g.settings, { look: 'octane', lookAt: 7, rev: 8 });
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: lookById('octane'), song: { bpm: 0 } }, 0);
    await tick(g, 3000);
    assert.strictEqual(g.sent.length, 0, 'nothing sent');
    const w = rig();
    w.started = true;
    w.ha.states.bars = Object.assign({}, LAMP_BEFORE);        // both lights read on (showing the preset)
    Object.assign(w.settings, { look: 'magenta-wave', lookAt: 7, rev: 8 });
    w.e.applyHub({ settings: Object.assign({}, w.settings), look: lookById('magenta-wave'), song: { bpm: 0 } }, 0);
    await w.e.settled();                     // the lights are read first
    await tick(w, 2000);
    assert.ok(!w.sent.some((x) => x.msg.cmd === 'turn' || x.msg.cmd === 'brightness'), 'no setup sent');
    assert.ok(ptReals(w, 'lamp').length >= 5, 'the wave carries on');
  });

  // The engine's first hub answer after a restart, with a moving preset on.
  const restartWith = (g, id) => {
    g.started = true;
    Object.assign(g.settings, { look: id, lookAt: 7, rev: 8 });
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: lookById(id), song: { bpm: 0 } }, 0);
    return g.e.settled();                    // the lights are read first
  };

  await check('engine: after a restart a moving preset whose light was switched off meanwhile is not carried on; the hub is told, nothing sent', async () => {
    const g = rig();
    g.ha.states.bars = Object.assign({}, LAMP_BEFORE);
    g.ha.states.lamp = Object.assign({}, LAMP_BEFORE, { on: false });
    await restartWith(g, 'magenta-wave');
    await tick(g, 3000);
    assert.strictEqual(g.sent.length, 0, 'nothing sent');
    assert.strictEqual(g.e.looking(), null);
    assert.ok(g.ha.refreshes.length >= 1, 'Home Assistant asked to poll first');
    const ev = g.e.report().events.find((x) => x.type === 'look-changed');
    assert.deepStrictEqual([ev.lookAt, ev.lights, ev.off], [7, ['lamp'], ['lamp']]);
    assert.ok(g.logs.indexOf('music lights: preset not carried on after a restart (floor lamp off); left off') >= 0, g.logs.join(' | '));
    assert.ok(g.logs.indexOf('music lights: preset carried on after a restart') < 0);
    // The hub's next answer still names the preset (it has not taken the event yet): still nothing.
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: lookById('magenta-wave'), song: { bpm: 0 } }, 0);
    await tick(g, 2000);
    assert.strictEqual(g.sent.length, 0);
  });

  await check('engine: after a restart a moving preset carries on when the lights cannot be read (Home Assistant unavailable or not set up)', async () => {
    const off = { on: false, available: false, brightness: null, colorMode: null, rgb: null, kelvin: null, effect: null };
    const g = rig();
    g.ha.states.lamp = Object.assign({}, off);
    g.ha.states.bars = Object.assign({}, off);
    await restartWith(g, 'magenta-wave');
    await tick(g, 2000);
    assert.ok(ptReals(g, 'lamp').length >= 5, 'unavailable counts as on: the wave carries on');
    assert.ok(g.logs.indexOf('music lights: preset carried on after a restart') >= 0, g.logs.join(' | '));
    const n = rig({ ha: null });
    await restartWith(n, 'magenta-wave');
    await tick(n, 2000);
    assert.ok(ptReals(n, 'lamp').length >= 5, 'no Home Assistant: carries on as before');
    assert.ok(!n.sent.some((x) => x.msg.cmd === 'turn' || x.msg.cmd === 'brightness'), 'no setup sent');
  });

  await check('engine: a slow Home Assistant read of the old state right after a preset is not taken for a change', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-dusk' });
    await tick(g, 1200);
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { brightness: 200 });   // still the old, brighter state
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { brightness: 122 });   // now it shows 48%
    assert.deepStrictEqual(await g.e.watch(), []);
    assert.deepStrictEqual(await g.e.watch(), []);
    assert.ok(g.e.looking(), 'the preset is still on');
  });

  // An engine whose Govee cloud says whether each light is on (power).
  // extra: more of the cloud (turn); relight: a frame (ptReal) lights the
  // light again, as Home Assistant reads it (the real lamp does that).
  const cloudRig = (power, haWatch, extra, relight) => {
    const g = rig();
    if (haWatch) g.ha.watch = haWatch;
    g.cloudCalls = [];
    g.e = engineLib.createEngine({
      addresses: { lamp: 'x', bars: 'y' },
      send: (k, buf) => {
        const msg = JSON.parse(buf.toString()).msg;
        g.sent.push({ k: k, t: g.t.now, msg: msg });
        if (g.ha.states[k] && msg.cmd === 'brightness') g.ha.states[k] = { on: true, available: true, brightness: Math.round(msg.data.value * 2.55), colorMode: 'rgb', rgb: [47, 181, 163], kelvin: null, effect: null };
        if (relight && g.ha.states[k] && msg.cmd === 'ptReal') g.ha.states[k] = Object.assign({}, g.ha.states[k], { on: true });
      },
      ha: g.ha, now: () => g.t.now, log: (s) => g.logs.push(s), capture: null, delayMs: 0,
      cloud: Object.assign({ configured: true, fire: async () => true, snapshotNames: async () => ({}), power: async (k) => { g.cloudCalls.push({ k: k, t: g.t.now }); return power[k]; } }, extra || {})
    });
    return g;
  };
  const turnsOff = (g, k, from) => g.sent.filter((x) => x.k === k && x.msg.cmd === 'turn' && x.msg.data.value === 0 && x.t >= (from || 0)).length;
  // Watch every 3 s for ms, as the engine's timer does, frames in between.
  const watchFor = async (g, ms) => { for (let t = 0; t < ms; t += engineLib.WATCH_EVERY_MS) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); } };

  await check('engine: a moving preset\'s light switched off another way (Home Assistant) stops the preset and stays off; the other light follows within a minute', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();                       // notes the preset's state
    assert.ok(g.ha.refreshes.length >= 1, 'Home Assistant asked to poll the lights');
    assert.deepStrictEqual(g.ha.refreshes[0].sort(), ['bars', 'lamp']);
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });   // Alexa: lamp off
    const t0 = g.t.now;
    assert.deepStrictEqual(await g.e.watch(), ['lamp']);
    assert.strictEqual(g.e.looking(), null, 'preset stopped');
    assert.ok(turnsOff(g, 'lamp', t0) >= 1, 'the lamp is sent off (a frame may have lit it again)');
    assert.strictEqual(turnsOff(g, 'bars', t0), 0, 'the bars are left alone');
    const ev = g.e.report().events.find((x) => x.type === 'look-changed');
    assert.deepStrictEqual([ev.lookAt, ev.lights, ev.off], [g.settings.lookAt, ['lamp'], ['lamp']]);
    assert.ok(g.logs.indexOf('music lights: preset stopped (floor lamp switched off another way); left off') >= 0, g.logs.join(' | '));
    const t1 = g.t.now;
    await tick(g, 5000);
    assert.strictEqual(ptReals(g, 'lamp', t1).length + ptReals(g, 'bars', t1).length, 0, 'no more frames');
    // The bars go off a moment later (a group "lights off"): kept off too.
    g.ha.states.bars = Object.assign({}, g.ha.states.bars, { on: false });
    assert.deepStrictEqual(await g.e.watch(), ['bars']);
    assert.ok(turnsOff(g, 'bars', t1) >= 1);
    assert.ok(g.logs.indexOf('music lights: light bars switched off too; left off') >= 0, g.logs.join(' | '));
    // Nothing repaints when the hub's answer still names the old preset.
    g.e.applyHub({ settings: Object.assign({}, g.settings), look: lookById('magenta-wave'), song: { bpm: 0 } }, 0);
    const t2 = g.t.now;
    await tick(g, 3000);
    assert.strictEqual(ptReals(g, 'lamp', t2).length, 0);
  });

  await check('engine: after a switch-off stopped a preset, the other light left on is not touched, and the watch ends after a minute', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });
    await g.e.watch();
    const t0 = g.t.now;
    await watchFor(g, engineLib.AFTER_OFF_MS + 6000);
    assert.strictEqual(turnsOff(g, 'bars', t0), 0);
    const n = g.ha.refreshes.length;
    g.ha.states.bars = Object.assign({}, g.ha.states.bars, { on: false });
    assert.deepStrictEqual(await g.e.watch(), [], 'past the minute: nothing more');
    assert.strictEqual(g.ha.refreshes.length, n, 'no more polls asked for');
  });

  await check('engine: Govee\'s cloud seeing a moving preset\'s light go from on to off stops it; one cloud read every 15 s, taking turns', async () => {
    const power = { lamp: true, bars: true };
    const g = cloudRig(power, 'off');        // Home Assistant noticing off: the cloud alone
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 30000);
    assert.ok(g.e.looking(), 'still on');
    assert.ok(g.cloudCalls.length >= 2 && g.cloudCalls.length <= 3, g.cloudCalls.length + ' cloud reads in 30 s');
    assert.deepStrictEqual(g.cloudCalls.slice(0, 2).map((c) => c.k), ['lamp', 'bars']);
    for (let i = 1; i < g.cloudCalls.length; i++) assert.ok(g.cloudCalls[i].t - g.cloudCalls[i - 1].t >= engineLib.CLOUD_POWER_EVERY_MS);
    assert.deepStrictEqual(g.ha.refreshes, [], 'Home Assistant noticing is off: no polls asked for');
    power.bars = false;                      // the Govee app: bars off
    const nb = g.cloudCalls.length;
    await watchFor(g, 18000);
    assert.ok(g.e.looking(), 'one off read is not enough (the cloud may be catching up)');
    await watchFor(g, 30000);
    const after = g.cloudCalls.slice(nb).map((c) => c.k);
    assert.deepStrictEqual(after.slice(after.indexOf('bars'), after.indexOf('bars') + 2), ['bars', 'bars'], 'an off read is checked again on the same light');
    assert.strictEqual(g.e.looking(), null);
    assert.ok(turnsOff(g, 'bars') >= 1);
    assert.strictEqual(turnsOff(g, 'lamp'), 0);
    assert.deepStrictEqual(g.e.report().events.find((x) => x.type === 'look-changed').off, ['bars']);
  });

  await check('engine: the cloud saying off without ever saying on (it missed the preset\'s own turn on) stops nothing; a still preset asks nothing', async () => {
    const g = cloudRig({ lamp: false, bars: false }, 'off');
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 45000);
    assert.ok(g.e.looking(), 'the preset carries on');
    assert.strictEqual(turnsOff(g, 'lamp') + turnsOff(g, 'bars'), 0);
    const s = cloudRig({ lamp: true, bars: true });
    hubLook(s, { look: 'magenta-dusk' });
    await tick(s, 1200);
    s.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(s, 30000);
    assert.deepStrictEqual([s.cloudCalls.length, s.ha.refreshes.length], [0, 0], 'a still preset is never relit, so nothing extra is asked');
    // A still preset's light switched off still ends it (and is left off).
    s.ha.states.lamp = Object.assign({}, s.ha.states.lamp, { on: false });
    assert.deepStrictEqual(await s.e.watch(), ['lamp']);
    assert.strictEqual(s.e.looking(), null);
  });

  // Govee's cloud as it really is: it knows only what went through it (the
  // preset's LAN frames never tell it), so it starts out reading off.
  const realCloud = (haWatch) => {
    const power = { lamp: false, bars: false };
    const turns = [];
    const g = cloudRig(power, haWatch, { turn: async (k, on, still) => { turns.push({ k: k, on: on, still: still }); if (still && !still()) return false; power[k] = on; return true; } }, true);
    g.power = power;
    g.turns = turns;
    return g;
  };

  await check('engine: Alexa\'s off during a moving preset: the cloud is told on at the start, one off read holds the lamp\'s frames, a second read soon after stops the preset and leaves the lamp off', async () => {
    const g = realCloud();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    assert.deepStrictEqual(g.turns.map((x) => x.k + ':' + x.on).sort(), ['bars:true', 'lamp:true'], 'both LAN-painted lights switched on in the cloud');
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 20000);
    assert.ok(g.e.looking(), 'still on');
    g.power.lamp = false;                    // Alexa: the floor lamp off (through Govee's cloud)
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });
    const t0 = g.t.now;
    let heldAt = -1;
    for (let t = 0; t < 40000 && g.e.looking(); t += engineLib.WATCH_EVERY_MS) {
      await tick(g, engineLib.WATCH_EVERY_MS);
      await g.e.watch();
      if (heldAt < 0 && g.cloudCalls.some((c) => c.k === 'lamp' && c.t >= t0)) heldAt = g.t.now;
    }
    assert.strictEqual(g.e.looking(), null, 'preset stopped');
    assert.ok(g.t.now - t0 <= 2 * engineLib.CLOUD_POWER_EVERY_MS + engineLib.CLOUD_CONFIRM_MS + engineLib.WATCH_EVERY_MS, 'stopped within ' + (g.t.now - t0) + ' ms');
    const reads = g.cloudCalls.filter((c) => c.k === 'lamp' && c.t >= t0);
    assert.strictEqual(reads.length, 2, 'two reads of the lamp');
    assert.ok(reads[1].t - reads[0].t <= engineLib.CLOUD_CONFIRM_MS + engineLib.WATCH_EVERY_MS, 'the second read came soon: ' + (reads[1].t - reads[0].t) + ' ms');
    assert.strictEqual(ptReals(g, 'lamp', reads[0].t + 1).length, 0, 'no frames to the lamp after the first off read');
    assert.ok(ptReals(g, 'bars', reads[0].t + 1).length > 0, 'the bars kept moving meanwhile');
    assert.ok(turnsOff(g, 'lamp', t0) >= 1, 'the lamp is sent off');
    assert.strictEqual(turnsOff(g, 'bars', t0), 0, 'the bars are left alone');
    assert.ok(g.logs.indexOf('music lights: preset stopped (floor lamp switched off another way); left off') >= 0, g.logs.join(' | '));
    assert.deepStrictEqual(g.e.report().events.find((x) => x.type === 'look-changed').off, ['lamp']);
    const t1 = g.t.now + 1;                  // a frame sent in the same moment as the stop is not after it
    await tick(g, 5000);
    assert.strictEqual(ptReals(g, 'lamp', t1).length + ptReals(g, 'bars', t1).length, 0, 'no more frames');
  });

  await check('engine: a moving preset\'s frames light Home Assistant\'s lamp again, but the held frames let its poll see the off too', async () => {
    const g = realCloud('on');
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 20000);
    g.power.lamp = false;
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });
    await tick(g, 200);                      // the next frames light it again
    assert.strictEqual(g.ha.states.lamp.on, true, 'Home Assistant reads it on again');
    await watchFor(g, 40000);
    assert.strictEqual(g.e.looking(), null, 'preset stopped');
    assert.ok(turnsOff(g, 'lamp') >= 1);
  });

  await check('engine: one off read from a cloud catching up late holds the light only a moment; on again, its frames carry on', async () => {
    const g = realCloud();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 20000);
    const n = g.cloudCalls.length;
    g.power.lamp = false;
    let t = 0;
    while (g.cloudCalls.slice(n).every((c) => c.k !== 'lamp') && t < 40000) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); t += engineLib.WATCH_EVERY_MS; }
    g.power.lamp = true;                     // the next read: on after all
    const t0 = g.t.now;
    await watchFor(g, 10000);
    assert.ok(g.e.looking(), 'the preset carries on');
    assert.ok(ptReals(g, 'lamp', t0 + engineLib.CLOUD_CONFIRM_MS).length > 0, 'frames to the lamp again');
    assert.strictEqual(turnsOff(g, 'lamp'), 0);
  });

  await check('engine: a held light whose second cloud read has no answer gets its frames again (never left frozen)', async () => {
    const g = realCloud();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 20000);
    const n = g.cloudCalls.length;
    g.power.lamp = false;
    let t = 0;
    while (g.cloudCalls.slice(n).every((c) => c.k !== 'lamp') && t < 40000) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); t += engineLib.WATCH_EVERY_MS; }
    g.power.lamp = null;                     // offline, slowing down or the day's reads used up
    const t0 = g.t.now;
    await watchFor(g, 10000);
    assert.ok(g.e.looking(), 'the preset carries on');
    assert.ok(ptReals(g, 'lamp', t0 + engineLib.CLOUD_CONFIRM_MS).length > 0, 'frames to the lamp again');
    assert.strictEqual(turnsOff(g, 'lamp'), 0);
  });

  await check('engine: off reads begun soon after the cloud took the preset\'s "on" (the cloud catching up) are not believed', async () => {
    const power = { lamp: false, bars: false };
    const g = cloudRig(power, 'off', { turn: async () => true }, true);   // took it, but still reads off for now
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    const t0 = g.t.now;
    await watchFor(g, engineLib.CLOUD_SETTLE_MS - engineLib.WATCH_SETTLE_MS - 1200);
    assert.ok(g.cloudCalls.length >= 1, 'the cloud was read');
    power.lamp = true;
    power.bars = true;
    await watchFor(g, 30000);
    assert.ok(g.e.looking(), 'the preset carries on');
    assert.ok(ptReals(g, 'lamp', t0).length > 0 && ptReals(g, 'bars', t0).length > 0, 'frames kept going');
    assert.strictEqual(turnsOff(g, 'lamp') + turnsOff(g, 'bars'), 0);
  });

  await check('engine: the cloud\'s "on" landing after a newer look switched that light off sends it off again', async () => {
    const power = { lamp: false, bars: false };
    let land = null;
    const g = cloudRig(power, 'off', { turn: (k, on, still) => new Promise((r) => { if (k === 'lamp') land = () => r(true); else r(false); }) }, true);
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 200);
    hubLook(g, { look: 'lamp-off' }, looksLib.check({ id: 'lamp-off', name: 'Lamp off', lamp: { off: true }, bars: { brightness: 40, color: [255, 120, 0] } }));
    const n = turnsOff(g, 'lamp');            // the new look's own off
    assert.ok(n >= 1);
    land();
    await tick(g, 200);
    assert.ok(turnsOff(g, 'lamp') > n, 'the lamp is sent off again');
  });

  await check('engine: a still preset switches nothing on in the cloud; a preset stopped before the cloud call drops it', async () => {
    const g = realCloud();
    hubLook(g, { look: 'magenta-dusk' });
    await tick(g, 1200);
    assert.deepStrictEqual(g.turns, [], 'still: nothing');
    const m = realCloud();
    hubLook(m, { look: 'magenta-wave' });
    hubLook(m, { look: '' });
    assert.ok(m.turns.length === 2 && m.turns.every((x) => x.still() === false), 'stopped: the cloud calls are dropped');
  });

  await check('engine: music lights switched on after a switch-off stopped a preset end the after-off watch', async () => {
    const g = rig();
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await g.e.watch();
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });
    await g.e.watch();
    hubLook(g, { on: true });
    const t0 = g.t.now;
    g.ha.states.bars = Object.assign({}, g.ha.states.bars, { on: false });
    await g.e.watch();
    assert.strictEqual(turnsOff(g, 'bars', t0), 0);
  });

  await check('engine: a cloud that answers nothing is asked only every 5 minutes; Home Assistant polls are asked at most every 10 s', async () => {
    const g = cloudRig({ lamp: null, bars: null });
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 4 * 60000);
    assert.ok(g.cloudCalls.length >= 4 && g.cloudCalls.length <= 5, g.cloudCalls.length + ' cloud reads in 4 minutes');
    const r = g.ha.refreshes.length;
    assert.ok(r >= 18 && r <= 25, r + ' Home Assistant polls in 4 minutes (watched every 3 s, so every 12 s)');
  });

  await check('engine: a snapshot still waiting to be fired is dropped once its preset has stopped', async () => {
    const g = rig();
    const asked = [];
    g.e = engineLib.createEngine({
      addresses: { lamp: 'x', bars: 'y' }, send: (k, buf) => g.sent.push({ k: k, t: g.t.now, msg: JSON.parse(buf.toString()).msg }),
      ha: g.ha, now: () => g.t.now, log: (s) => g.logs.push(s), capture: null, delayMs: 0,
      cloud: { configured: true, fire: async (k, n, still) => { asked.push(still); return true; }, snapshotNames: async () => ({}) }
    });
    hubLook(g, { look: 'my-chill' }, looksLib.check({ id: 'my-chill', name: 'Chill', lamp: { snapshot: 'A' }, bars: { snapshot: 'B' } }));
    await tick(g, 500);
    assert.ok(asked.length === 2 && asked.every((f) => typeof f === 'function' && f() === true));
    hubLook(g, { look: '' });
    assert.ok(asked.every((f) => f() === false));
  });

  await check('engine: after a restart Govee\'s cloud answers for a light Home Assistant cannot read; off there keeps the preset stopped', async () => {
    const g = cloudRig({ lamp: true, bars: false });
    g.ha.states.lamp = Object.assign({}, LAMP_BEFORE);
    delete g.ha.states.bars;                 // Home Assistant has no entity for the bars
    await restartWith(g, 'magenta-wave');
    await tick(g, 2000);
    assert.deepStrictEqual(g.cloudCalls.map((c) => c.k), ['bars']);
    assert.strictEqual(g.sent.length, 0);
    assert.deepStrictEqual(g.e.report().events.find((x) => x.type === 'look-changed').off, ['bars']);
  });

  // Music lights on and settled (Home Assistant has seen the start), for the rig's own engine (g.e).
  const musicOn = async (g) => {
    hubLook(g, { on: true });
    const feedE = async (blocks) => { for (const b of blocks) { g.t.now += 1000 / PER_S; g.e.block(b); } await new Promise((r) => setImmediate(r)); await g.e.settled(); };
    await feedE(clickTrack(120, 2));
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await feedE(clickTrack(120, 1));
    return feedE;
  };
  const sinceOff = (g, k) => { const i = g.sent.findIndex((x) => x.k === k && x.msg.cmd === 'turn' && x.msg.data.value === 0); return i < 0 ? [] : g.sent.slice(i).filter((x) => x.k === k); };

  await check('engine: music lights on and a light switched off another way (Home Assistant): gives way, keeps it off after the last frame, the other light put back', async () => {
    const g = rig();
    const feedE = await musicOn(g);
    assert.deepStrictEqual(await g.e.watch(), []);       // notes how they are
    assert.ok(g.ha.refreshes.length >= 1, 'Home Assistant asked to poll the lights while music lights are on');
    assert.ok(g.sent.some((x) => x.k === 'lamp' && x.msg.cmd === 'ptReal'), 'frames were going to the lamp');
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });   // Alexa: lamp off
    assert.deepStrictEqual(await g.e.watch(), ['lamp']);
    assert.strictEqual(g.e.session.state(), 'off');
    const after = sinceOff(g, 'lamp');
    assert.deepStrictEqual(after.map((x) => x.msg.cmd), ['turn', 'turn'], 'off twice, after the last frame');
    await feedE(clickTrack(120, 2));                     // sound goes on: no frame relights it
    await tick(g, 1000);
    const lamp = sinceOff(g, 'lamp');
    assert.deepStrictEqual(lamp.map((x) => x.msg.cmd + ':' + x.msg.data.value), ['turn:0', 'turn:0', 'turn:0'], 'only offs, the third half a second later');
    assert.ok(lamp[2].t - lamp[0].t >= engineLib.OFF_AGAIN_MS);
    assert.deepStrictEqual(g.ha.calls.map((c) => c.k), ['bars'], 'only the bars are put back');
    const ev = g.e.report().events.find((x) => x.type === 'gave-way');
    assert.deepStrictEqual([ev.lights, ev.off], [['lamp'], ['lamp']]);
    assert.ok(g.logs.indexOf('music lights: gave way (floor lamp: power or effect)') >= 0, g.logs.join(' | '));
    assert.ok(g.logs.indexOf('music lights: floor lamp left off') >= 0, g.logs.join(' | '));
  });

  await check('engine: music lights on and Govee\'s cloud reading a light off twice (Home Assistant noticing off): gives way and keeps it off', async () => {
    const power = { lamp: true, bars: true };
    const g = cloudRig(power, 'off');
    await musicOn(g);
    await watchFor(g, 30000);
    assert.notStrictEqual(g.e.session.state(), 'off', 'both read on: still on');
    assert.ok(g.cloudCalls.length >= 2);
    power.lamp = false;
    await watchFor(g, 45000);
    assert.strictEqual(g.e.session.state(), 'off');
    const lamp = sinceOff(g, 'lamp');
    assert.ok(lamp.length >= 3 && lamp.every((x) => x.msg.cmd === 'turn' && x.msg.data.value === 0), 'only offs after the first');
    assert.strictEqual(turnsOff(g, 'bars'), 0);
    assert.deepStrictEqual(g.ha.calls.map((c) => c.k), ['bars']);
    const ev = g.e.report().events.find((x) => x.type === 'gave-way');
    assert.deepStrictEqual([ev.lights, ev.off], [['lamp'], ['lamp']]);
    assert.ok(g.logs.indexOf('music lights: gave way (floor lamp: power)') >= 0, g.logs.join(' | '));
    assert.deepStrictEqual(g.ha.refreshes, [], 'Home Assistant noticing is off: no polls asked for');
  });

  await check('engine: Alexa\'s off during music lights: the cloud is told on at the start, one off read holds the lamp\'s frames, a second read soon after gives way and leaves the lamp off', async () => {
    const g = realCloud('off');              // the cloud alone (Home Assistant noticing off)
    await musicOn(g);
    assert.deepStrictEqual(g.turns.map((x) => x.k + ':' + x.on).sort(), ['bars:true', 'lamp:true'], 'both lights switched on in the cloud');
    await watchFor(g, 30000);
    assert.notStrictEqual(g.e.session.state(), 'off', 'both read on: still on');
    g.power.lamp = false;                    // Alexa: the floor lamp off (through Govee's cloud)
    const t0 = g.t.now;
    for (let t = 0; t < 45000 && g.e.session.state() !== 'off'; t += engineLib.WATCH_EVERY_MS) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); }
    assert.strictEqual(g.e.session.state(), 'off', 'gave way');
    await tick(g, 1000);
    assert.ok(g.t.now - t0 <= 2 * engineLib.CLOUD_POWER_EVERY_MS + engineLib.CLOUD_CONFIRM_MS + engineLib.WATCH_EVERY_MS, 'within ' + (g.t.now - t0) + ' ms');
    const reads = g.cloudCalls.filter((c) => c.k === 'lamp' && c.t >= t0);
    assert.strictEqual(reads.length, 2, 'two reads of the lamp');
    assert.ok(reads[1].t - reads[0].t <= engineLib.CLOUD_CONFIRM_MS + engineLib.WATCH_EVERY_MS, 'the second read came soon: ' + (reads[1].t - reads[0].t) + ' ms');
    assert.strictEqual(ptReals(g, 'lamp', reads[0].t + 1).length, 0, 'no frames to the lamp after the first off read');
    assert.ok(ptReals(g, 'bars', reads[0].t + 1).length > 0, 'the bars kept following meanwhile');
    assert.ok(turnsOff(g, 'lamp', t0) >= 3, 'the lamp is sent off (twice, then once more)');
    assert.strictEqual(turnsOff(g, 'bars', t0), 0, 'the bars are put back, not switched off');
    const ev = g.e.report().events.find((x) => x.type === 'gave-way');
    assert.deepStrictEqual([ev.lights, ev.off], [['lamp'], ['lamp']]);
    assert.ok(g.logs.indexOf('music lights: gave way (floor lamp: power)') >= 0, g.logs.join(' | '));
  });

  await check('engine: music lights: one off read from a cloud catching up late holds the lamp only a moment; on again, its frames carry on', async () => {
    const g = realCloud('off');
    await musicOn(g);
    await watchFor(g, 30000);
    const n = g.cloudCalls.length;
    g.power.lamp = false;
    let t = 0;
    while (g.cloudCalls.slice(n).every((c) => c.k !== 'lamp') && t < 40000) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); t += engineLib.WATCH_EVERY_MS; }
    g.power.lamp = true;                     // the next read: on after all
    const t0 = g.t.now;
    await watchFor(g, 10000);
    assert.notStrictEqual(g.e.session.state(), 'off', 'music lights carry on');
    assert.ok(ptReals(g, 'lamp', t0 + engineLib.CLOUD_CONFIRM_MS).length > 0, 'frames to the lamp again');
    assert.strictEqual(turnsOff(g, 'lamp'), 0);
  });

  await check('engine: music lights: a held lamp whose second cloud read has no answer gets its frames again (never left frozen)', async () => {
    const g = realCloud('off');
    await musicOn(g);
    await watchFor(g, 30000);
    const n = g.cloudCalls.length;
    g.power.lamp = false;
    let t = 0;
    while (g.cloudCalls.slice(n).every((c) => c.k !== 'lamp') && t < 40000) { await tick(g, engineLib.WATCH_EVERY_MS); await g.e.watch(); t += engineLib.WATCH_EVERY_MS; }
    g.power.lamp = null;                     // offline, slowing down or the day's reads used up
    const t0 = g.t.now;
    await watchFor(g, 10000);
    assert.notStrictEqual(g.e.session.state(), 'off', 'music lights carry on');
    assert.ok(ptReals(g, 'lamp', t0 + engineLib.CLOUD_CONFIRM_MS).length > 0, 'frames to the lamp again');
    assert.strictEqual(turnsOff(g, 'lamp'), 0);
  });

  await check('engine: a preset\'s cloud read answering after music lights started holds no light for them', async () => {
    const power = { lamp: true, bars: true };
    let answer = null;
    let slow = false;
    const g = cloudRig(power, 'off', { turn: async () => true, power: async (k) => { g.cloudCalls.push({ k: k, t: g.t.now }); return slow ? new Promise((r) => { answer = () => r(false); }) : power[k]; } }, true);
    hubLook(g, { look: 'magenta-wave' });
    await tick(g, 1200);
    g.t.now += engineLib.WATCH_SETTLE_MS;
    await watchFor(g, 40000);                // both read on
    assert.ok(g.e.looking());
    slow = true;
    let w = null;
    for (let i = 0; i < 10 && !answer; i++) { await tick(g, engineLib.WATCH_EVERY_MS); w = g.e.watch(); await new Promise((r) => setImmediate(r)); }
    await new Promise((r) => setImmediate(r));
    assert.ok(answer, 'the cloud was asked');
    hubLook(g, { look: '', on: true });      // music lights on meanwhile
    answer();
    await w;
    await g.e.settled();
    const t0 = g.t.now;
    for (let i = 0; i < 20; i++) { g.t.now += 100; g.e.idle(); }
    assert.ok(ptReals(g, 'lamp', t0 + 1).length > 0 && ptReals(g, 'bars', t0 + 1).length > 0, 'frames to both lights');
  });

  await check('engine: music lights: off reads begun soon after the cloud took the "on" (the cloud catching up) are not believed', async () => {
    const power = { lamp: false, bars: false };
    const g = cloudRig(power, 'off', { turn: async () => true }, true);   // took it, but still reads off for now
    await musicOn(g);
    const t0 = g.t.now;
    await watchFor(g, engineLib.CLOUD_SETTLE_MS - engineLib.WATCH_SETTLE_MS - 1000);
    assert.ok(g.cloudCalls.length >= 1, 'the cloud was read');
    power.lamp = true;
    power.bars = true;
    await watchFor(g, 30000);
    assert.notStrictEqual(g.e.session.state(), 'off', 'music lights carry on');
    assert.ok(ptReals(g, 'lamp', t0).length > 0 && ptReals(g, 'bars', t0).length > 0, 'frames kept going');
    assert.strictEqual(turnsOff(g, 'lamp') + turnsOff(g, 'bars'), 0);
  });

  await check('engine: music lights: the cloud\'s "on" landing after they gave way with the lamp left off sends it off again; the bars put back are left alone; a stopped start drops its cloud calls', async () => {
    const power = { lamp: false, bars: false };
    const land = {};
    const asked = [];
    const g = cloudRig(power, undefined, { turn: (k, on, still) => new Promise((r) => { asked.push(still); land[k] = () => r(true); }) }, false);
    g.ha.states.bars = Object.assign({}, LAMP_BEFORE);  // the bars were on before (put back on)
    await musicOn(g);
    assert.deepStrictEqual(Object.keys(land).sort(), ['bars', 'lamp']);
    assert.deepStrictEqual(await g.e.watch(), []);       // notes how they are
    g.ha.states.lamp = Object.assign({}, g.ha.states.lamp, { on: false });   // Alexa: lamp off (Home Assistant sees it)
    assert.deepStrictEqual(await g.e.watch(), ['lamp']);
    await tick(g, 1000);
    assert.ok(asked.every((still) => still() === false), 'gave way: still() says stop');
    const nl = turnsOff(g, 'lamp');
    const nb = turnsOff(g, 'bars');
    land.lamp();
    land.bars();
    await tick(g, 200);
    assert.ok(turnsOff(g, 'lamp') > nl, 'the lamp is sent off again');
    assert.strictEqual(turnsOff(g, 'bars'), nb, 'the bars (put back on) are left alone');
  });

  await check('cloud: a failed device list is not read again for a minute; power reads stop at the daily cap', async () => {
    const t = { now: 100000 };
    let gets = 0;
    let fail = true;
    const c = cloudLib.createCloud({
      key: 'k', now: () => t.now, log: () => {},
      http: async (m) => {
        if (m === 'GET') { gets++; if (fail) throw new Error('Govee answered 401'); return { data: [{ sku: 'H6076', device: 'AA:BB', capabilities: [] }] }; }
        return { payload: { capabilities: [{ instance: 'powerSwitch', state: { value: 1 } }] } };
      }
    });
    assert.strictEqual(await c.power('lamp'), null);
    t.now += 15000;
    assert.strictEqual(await c.power('lamp'), null);
    assert.strictEqual(gets, 1, 'not read again within the minute');
    fail = false;
    t.now += 60000;
    assert.strictEqual(await c.power('lamp'), true);
    for (let i = 1; i < cloudLib.POWER_PER_DAY; i++) await c.power('lamp');
    assert.strictEqual(await c.power('lamp'), null, 'over the daily cap');
    t.now += 24 * 3600 * 1000;
    assert.strictEqual(await c.power('lamp'), true, 'a new day');
  });

  await check('cloud: power reads powerSwitch (offline is unknown); a 429 stops the reads for 10 minutes', async () => {
    assert.strictEqual(cloudLib.readPower({ payload: { capabilities: [{ type: 'devices.capabilities.on_off', instance: 'powerSwitch', state: { value: 0 } }] } }), false);
    assert.strictEqual(cloudLib.readPower({ payload: { capabilities: [{ instance: 'online', state: { value: true } }, { instance: 'powerSwitch', state: { value: 1 } }] } }), true);
    assert.strictEqual(cloudLib.readPower({ payload: { capabilities: [{ instance: 'online', state: { value: false } }, { instance: 'powerSwitch', state: { value: 0 } }] } }), null);
    assert.strictEqual(cloudLib.readPower(null), null);
    const t = { now: 100000 };
    const calls = [];
    let slow = false;
    const logs = [];
    const c = cloudLib.createCloud({
      key: 'k', now: () => t.now, log: (s) => logs.push(s),
      http: async (m, p, b) => {
        calls.push({ m: m, p: p, b: b });
        if (m === 'GET') return { data: [{ sku: 'H6076', device: 'AA:BB', capabilities: [] }, { sku: 'H6056', device: 'CC:DD', capabilities: [] }] };
        if (slow) throw new Error('Govee says slow down');
        return { payload: { capabilities: [{ instance: 'powerSwitch', state: { value: 1 } }] } };
      }
    });
    assert.strictEqual(await c.power('lamp'), true);
    const st = calls.find((x) => x.p === '/router/api/v1/device/state');
    assert.deepStrictEqual(st.b.payload, { sku: 'H6076', device: 'AA:BB' });
    slow = true;
    assert.strictEqual(await c.power('lamp'), null);
    assert.ok(logs.some((l) => /slow down/.test(l)));
    const n = calls.length;
    t.now += cloudLib.SLOW_DOWN_MS - 1000;
    assert.strictEqual(await c.power('bars'), null);
    assert.strictEqual(calls.length, n, 'nothing asked while slowing down');
    slow = false;
    t.now += 2000;
    assert.strictEqual(await c.power('bars'), true);
    assert.strictEqual(await cloudLib.createCloud({ key: '' }).power('lamp'), null);
  });

  await check('store: a switch-off from the engine ends the preset with its own log line', async () => {
    const logs = [];
    const st = storeLib.createStore({ dataDir: tmpDir(), log: (s) => logs.push(s) });
    st.change({ look: 'octane' });
    st.engineReport({ events: [{ type: 'look-changed', lookAt: st.settings().lookAt, lights: ['lamp'], off: ['lamp'] }] });
    assert.strictEqual(st.settings().look, '');
    assert.ok(logs.indexOf('music lights: preset stopped, a light was switched off another way') >= 0, logs.join(' | '));
  });

  await check('store: picking a preset turns music lights off (reason look), unknown ids refused; a scene or the engine ends it', async () => {
    const st = storeLib.createStore({ dataDir: tmpDir() });
    st.change({ on: true });
    const r = st.change({ look: 'octane' });
    assert.deepStrictEqual([r.settings.on, r.settings.offReason, r.settings.look, r.settings.lookAt], [false, 'look', 'octane', r.settings.rev]);
    assert.throws(() => st.change({ look: 'nope' }), /no preset "nope"/);
    assert.deepStrictEqual(settingsLib.checkChange({ look: 'off' }), { look: '' }, 'Home Assistant sends "off"');
    assert.deepStrictEqual(settingsLib.checkChange({ look: 'none' }), { look: '' });
    assert.strictEqual(st.engineReport({}).look.id, 'octane');
    st.change({ on: true });
    assert.strictEqual(st.settings().look, 'octane', 'music on pauses the preset, it is kept');
    st.change({ on: false });
    assert.strictEqual(st.settings().look, 'octane');
    assert.strictEqual(await st.giveWay('hub'), false);
    assert.strictEqual(st.settings().look, '', 'an Ambience scene ends the preset');
    st.change({ look: 'rainforest' });
    st.engineReport({ events: [{ type: 'look-changed', lookAt: st.settings().lookAt - 1 }] });
    assert.strictEqual(st.settings().look, 'rainforest', 'news about an older pick is ignored');
    st.engineReport({ events: [{ type: 'look-changed', lookAt: st.settings().lookAt }] });
    assert.strictEqual(st.settings().look, '');
    assert.deepStrictEqual(Object.keys(st.screenData()), ['looks', 'on', 'music', 'follow', 'ear', 'followPaused', 'parts']);
  });

  await check('store: saved presets kept in data/lights-looks.json; built-in names protected; forget', () => {
    const dir = tmpDir();
    const st = storeLib.createStore({ dataDir: dir });
    const look = looksLib.fromStates('Pink', { lamp: { on: true, available: true, brightness: 122, rgb: [255, 19, 247] }, bars: { on: true, available: true, brightness: 122, rgb: [255, 19, 247] } });
    st.saveLook(look);
    const again = storeLib.createStore({ dataDir: dir });
    assert.ok(again.lookById('my-pink') && again.lookById('my-pink').saved);
    assert.throws(() => again.forgetLook('octane'), /built-in presets cannot be forgotten/);
    again.change({ look: 'my-pink' });
    again.forgetLook('my-pink');
    assert.strictEqual(again.settings().look, '');
    assert.strictEqual(storeLib.createStore({ dataDir: dir }).lookById('my-pink'), null);
  });

  await check('store: saved Chill and Chill moving (the old snapshot presets) give way to the built-in ones painted by the hub', () => {
    const dir = tmpDir();
    const old = [
      { id: 'chill', name: 'Chill', lamp: { snapshot: 'Lamp scene' }, bars: { snapshot: 'Bars scene' } },
      { id: 'chill-moving', name: 'Chill moving', motion: 'wave', lamp: { brightness: 48, gradient: [[255, 19, 200], [40, 70, 255]] }, bars: { snapshot: 'Bars scene' } },
      { id: 'my-pink', name: 'Pink', lamp: { brightness: 48, color: [255, 19, 247] }, bars: { brightness: 48, color: [255, 19, 247] } }
    ];
    fs.writeFileSync(path.join(dir, looksLib.SAVED_FILE), JSON.stringify({ v: 1, looks: old }));
    const lines = [];
    const st = storeLib.createStore({ dataDir: dir, log: (x) => lines.push(x) });
    assert.deepStrictEqual(lines, ['music lights: 2 saved presets replaced by the built-in ones']);
    ['chill', 'chill-moving'].forEach((id) => {
      const l = st.lookById(id);
      assert.ok(!l.saved && !l.lamp.snapshot && !l.bars.snapshot, id);
      assert.strictEqual(st.screenData().looks.filter((x) => x.id === id).length, 1, id);
    });
    assert.ok(st.lookById('my-pink').saved);
    assert.deepStrictEqual(looksLib.BUILT_IN.map((l) => l.id), ['octane', 'rainforest', 'thunderstorm', 'warm-drift', 'chill', 'chill-moving']);
    // Nothing in the repo's built-in presets fires a Govee app snapshot.
    looksLib.BUILT_IN.forEach((l) => assert.ok(!l.lamp.snapshot && !l.bars.snapshot, l.id));
  });

  const logs = [];
  const m = await mockLights.start({});
  const HA = fakeHa({ lamp: { on: true, available: true, brightness: 122, colorMode: 'rgb', rgb: [255, 19, 247], kelvin: null, effect: null }, bars: { on: true, available: true, brightness: 122, colorMode: 'rgb', rgb: [255, 19, 247], kelvin: null, effect: null } });
  const EXAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'ambience.example.json'), 'utf8'));
  const h = hubServer.start({
    token: TOKEN, port: 0, host: '127.0.0.1', dataDir: tmpDir(), origins: ['http://127.0.0.1:8081'],
    log: (s) => logs.push(String(s)), ambience: { manual: true, timeoutMs: 300 },
    // Pretend the "geeni" light in the example is the Govee lamp.
    ambienceEnv: { HA_URL: m.url, HA_TOKEN: m.token, WLED_URL: m.wledUrl, LIGHTS_HA_LAMP: 'light.example_geeni_1' },
    lightsHa: HA
  });
  await h.ready;
  await h.api('POST', '/api/ambience/config', { config: EXAMPLE });
  const api = (m, r, b) => h.api(m, r, b).then((x) => x.body);

  await check('server: GET/POST /api/lights, engine report, Ambience scene turns music lights off (gave way)', async () => {
    const st = await api('GET', '/api/lights');
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.settings.on, false);
    assert.strictEqual(st.engine.running, false);
    assert.strictEqual(st.palettes.length, 8);
    const on = await api('POST', '/api/lights', { on: true, palette: 'sunset' });
    assert.strictEqual(on.settings.on, true);
    const bad = await h.api('POST', '/api/lights', { beat: 'max' });
    assert.strictEqual(bad.status, 400);
    const rep = await api('POST', '/api/lights/engine', { state: 'playing', lights: ['lamp'], ha: true, bpm: 120, events: [] });
    assert.strictEqual(rep.settings.palette, 'sunset');
    assert.strictEqual((await api('GET', '/api/lights')).engine.running, true);
    await h.api('POST', '/api/ambience/scene', { id: 'nope' });
    assert.strictEqual((await api('GET', '/api/lights')).settings.on, true, 'an unknown scene changes nothing');
    await h.api('POST', '/api/ambience/light', { id: 'camera', on: true });
    assert.strictEqual((await api('GET', '/api/lights')).settings.on, true, 'a light that is not the lamp or bars: music lights stay on');
    // The engine is running and playing: the scene waits until it reports off.
    const t0 = Date.now();
    const scene = h.api('POST', '/api/ambience/scene', { id: 'chill' });
    await new Promise((r) => setTimeout(r, 50));
    await api('POST', '/api/lights/engine', { state: 'off', events: [] });
    await scene;
    assert.ok(Date.now() - t0 < 2000, 'answered as soon as the engine stopped');
    const after = await api('GET', '/api/lights');
    assert.deepStrictEqual([after.settings.on, after.settings.offReason, after.settings.gaveWay], [false, 'gave-way', ['hub']]);
  });

  await check('./hub lights text: status, change and palettes read plainly', async () => {
    await api('POST', '/api/lights', { on: true, preset: 'groove', palette: 'warm-drift', quietMin: 15 });
    await api('POST', '/api/lights/engine', { state: 'resting', lights: ['lamp', 'bars'], ha: true, bpm: 0, events: [] });
    const lines = hubctl.lightsStatusLines(await api('GET', '/api/lights'));
    assert.deepStrictEqual(lines, [
      'Music lights: on, quiet, holding a calm glow (Warm drift, Groove: Vibrancy medium, Beat medium).',
      'Engine: running, drives the lamp and the light bars.',
      'Turns itself off after 15 quiet minutes and puts the lights back.',
      'Follow Spotify: off (./hub lights follow on: music lights switch on when Spotify starts on Home Hub).',
      'Wall sync: off (the plant wall listens with its own mic).'
    ]);
    const off = await api('POST', '/api/lights', { on: false });
    assert.strictEqual(hubctl.lightsChangeText(off, { on: false }), 'Music lights off (Warm drift, Groove: Vibrancy medium, Beat medium).');
    assert.strictEqual(hubctl.lightsChangeText(await api('POST', '/api/lights', { preset: 'groove' }), { preset: 'groove' }),
      'Music lights off (Warm drift, Groove: Vibrancy medium, Beat medium). Saved; still off: ./hub lights on starts them.');
    await api('POST', '/api/lights', { on: true });
    await api('POST', '/api/lights/engine', { events: [{ type: 'gave-way', lights: ['lamp'] }] });
    assert.strictEqual(hubctl.lightsStatusLines(await api('GET', '/api/lights'))[0],
      'Music lights: off: the lamp set another way, left as set (Warm drift, Groove: Vibrancy medium, Beat medium).');
    const pl = hubctl.lightsPaletteLines(await api('GET', '/api/lights'));
    assert.strictEqual(pl[0], 'warm-drift  Warm drift  (current)');
  });

  await check('mailbox: lights.on, lights.set (quiet "never"), lights.status; bad args refused before running', async () => {
    const mail = async (cmd, args) => {
      const env = mailbox.checkEnvelope('lt-test-1', Buffer.from(JSON.stringify({ id: 'lt-test-1', created: new Date().toISOString(), cmd: cmd, args: args })), Date.now());
      return mailbox.COMMANDS[env.cmd].run(env.args, { call: async (m, r, b) => { const x = await h.api(m, r, b); if (!x.body.ok) throw new Error(x.body.error); return x.body; } });
    };
    const r = await mail('lights.set', { preset: 'party', quiet: 'never', palette: 'aurora' });
    assert.match(r.message, /^Music lights off \(Aurora, Party: Vibrancy high, Beat high\)\. Saved; still off/);
    assert.strictEqual(r.data.settings.quietMin, 0);
    assert.match((await mail('lights.on')).message, /^Music lights on/);
    assert.match((await mail('lights.status')).message, /Never turns itself off\./);
    assert.throws(() => mailbox.checkEnvelope('lt-test-2', Buffer.from(JSON.stringify({ id: 'lt-test-2', created: new Date().toISOString(), cmd: 'lights.set', args: { beat: 'max' } })), Date.now()), /beat/);
    assert.throws(() => mailbox.checkEnvelope('lt-test-3', Buffer.from(JSON.stringify({ id: 'lt-test-3', created: new Date().toISOString(), cmd: 'lights.set', args: {} })), Date.now()), /say what to set/);
  });

  // A screen's call (the TV or phone: no token), over real HTTP.
  const scr = (method, p, body) => new Promise((resolve, reject) => {
    const http = require('http');
    const text = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: h.port, method: method, path: p, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject);
    req.end(text);
  });

  await check('server: presets through /api/lights, save and forget, the screens\' /lights/look and lightlooks resource', async () => {
    await api('POST', '/api/lights', { on: false });
    const st0 = await scr('GET', '/live/state');
    assert.ok(st0.body.resources.lightlooks.data.looks.some((l) => l.id === 'octane'));
    const picked = await api('POST', '/api/lights', { look: 'octane' });
    assert.strictEqual(picked.settings.look, 'octane');
    assert.strictEqual(hubctl.lightsLookText(picked, 'octane').indexOf('Octane on the lamp and light bars'), 0);
    assert.strictEqual((await h.api('POST', '/api/lights', { look: 'nope' })).status, 400);
    const sv = await api('POST', '/api/lights/looks', { save: 'Pink evening' });
    assert.strictEqual(hubctl.lightsSavedText(sv), 'Saved "Pink evening" (lamp 48%, bars 48%, one color each); ./hub lights preset my-pink-evening sets it.');
    const lines = hubctl.lightsLookLines(await api('GET', '/api/lights'));
    assert.ok(lines.indexOf('octane  Octane  (on)') >= 0, lines.join(' | '));
    assert.ok(lines.indexOf('my-pink-evening  Pink evening  (saved)') >= 0);
    // The TV picks one (no token), and the resource follows.
    const tv = await scr('POST', '/lights/look', { id: 'my-pink-evening' });
    assert.strictEqual(tv.status, 200, JSON.stringify(tv.body));
    assert.strictEqual(tv.body.lightlooks.on, 'my-pink-evening');
    assert.strictEqual((await scr('POST', '/lights/look', { id: 'nope' })).status, 400);
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.lightlooks.data.on, 'my-pink-evening');
    assert.strictEqual((await h.api('POST', '/api/lights/looks', { forget: 'octane' })).status, 400);
    await api('POST', '/api/lights/looks', { forget: 'my-pink-evening' });
    assert.strictEqual((await api('GET', '/api/lights')).settings.look, '');
  });

  await check('server: Vibes parts through /api/lights/part, the screens\' /lights/part, Home Assistant\'s command, ./hub and the mailbox words', async () => {
    await api('POST', '/api/lights', { look: 'octane' });
    await new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    const tv = await scr('POST', '/lights/part', { part: 'bar1', on: false });
    assert.strictEqual(tv.status, 200, JSON.stringify(tv.body));
    assert.strictEqual(tv.body.lightlooks.on, 'parts');
    assert.strictEqual(tv.body.parts.active, true);
    assert.deepStrictEqual(tv.body.parts.items.map((x) => x.on), [true, false, true]);
    const st = await api('GET', '/api/lights');
    assert.strictEqual(st.settings.look, 'parts');
    assert.ok(!st.looks.some((l) => l.id === 'parts'), 'never listed as a preset');
    assert.strictEqual((await scr('POST', '/lights/part', { part: 'bar9', on: true })).status, 400);
    const ha = await api('POST', '/api/command', { type: 'part', data: { part: 'bar2', color: [42, 44, 255], level: 60 } });
    assert.strictEqual(ha.parts.items[2].color, 'blue');
    assert.strictEqual(ha.parts.items[2].level, 60);
    assert.strictEqual((await h.api('POST', '/api/command', { type: 'part', data: { part: 'bar2' } })).status, 400);
    const got = await api('GET', '/api/lights/part');
    const lines = hubctl.lightsPartsLines(got.parts);
    assert.strictEqual(lines[0], 'The floor lamp and bars are set part by part (Custom):');
    assert.ok(lines.indexOf('  bar1  Bar 1: off') >= 0, lines.join(' | '));
    assert.ok(lines.indexOf('  bar2  Bar 2: on, blue, 60%') >= 0, lines.join(' | '));
    assert.strictEqual(hubctl.lightsPartText(got.parts, 'bar2'), 'Bar 2: on, blue, 60%.');
    assert.deepStrictEqual(hubctl.partArgs(['bar1', '40%']), { part: 'bar1', level: 40 });
    assert.deepStrictEqual(hubctl.partArgs(['lamp', 'off']), { part: 'lamp', on: false });
    assert.deepStrictEqual(hubctl.partArgs(['bar2', 'Teal']), { part: 'bar2', color: 'teal' });
    // The Now line names it Custom; another preset ends it (on/off then not known).
    const now = await api('GET', '/api/vibes/now');
    assert.strictEqual(now.lamps.kind, 'parts');
    assert.deepStrictEqual([now.lamps.name, now.lamps.es], ['Custom', 'Personalizado']);
    await api('POST', '/api/lights', { look: 'octane' });
    assert.strictEqual((await api('GET', '/api/lights/part')).parts.active, false);
    await api('POST', '/api/lights', { look: 'off' });
  });

  await check('server: the Now Playing Lights follow switch (/lights/follow) sets follow and music lights together, and the resource says so', async () => {
    await api('POST', '/api/lights', { on: false, follow: false });
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.lightlooks.data.follow, false);
    await new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit: a burst of 3, one more each 400 ms
    const on = await scr('POST', '/lights/follow', { on: true });
    assert.strictEqual(on.status, 200, JSON.stringify(on.body));
    assert.strictEqual(on.body.lightlooks.follow, true);
    assert.strictEqual(on.body.lightlooks.music, true);
    let st = await api('GET', '/api/lights');
    assert.strictEqual(st.settings.follow, true);
    assert.strictEqual(st.settings.on, true);
    assert.strictEqual((await scr('GET', '/live/state')).body.resources.lightlooks.data.follow, true);
    assert.strictEqual((await scr('POST', '/lights/follow', { on: 'yes' })).status, 400);
    const off = await scr('POST', '/lights/follow', { on: false });
    assert.strictEqual(off.status, 200);
    assert.strictEqual(off.body.lightlooks.follow, false);
    st = await api('GET', '/api/lights');
    assert.strictEqual(st.settings.on, false);
    assert.strictEqual(st.settings.offReason, 'you');
  });

  await check('server: a give-way pauses Lights follow: the screens and ./hub say Paused, Home Assistant gets a note; the switch on again clears both', async () => {
    await api('POST', '/api/lights', { on: false, follow: false });
    await new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    await scr('POST', '/lights/follow', { on: true });
    await api('POST', '/api/lights/engine', { state: 'playing', events: [] });
    await api('POST', '/api/lights/engine', { state: 'off', events: [{ type: 'gave-way', lights: ['lamp'] }] });
    const looks = (await scr('GET', '/live/state')).body.resources.lightlooks.data;
    assert.deepStrictEqual([looks.follow, looks.followPaused, looks.music], [true, true, false]);
    const st = await api('GET', '/api/lights');
    assert.match(hubctl.lightsStatusLines(st).join('\n'), /Follow Spotify: paused/);
    const n = HA.notes[HA.notes.length - 1];
    assert.deepStrictEqual([n.id, n.title], ['home_hub_lights_follow_paused', 'Lights follow is paused']);
    assert.ok(!/light\.|192\.168/.test(n.message), 'no entity ids or addresses');
    // An Ambience scene with the lamp while follow waits between songs keeps it paused (and pauses an armed one).
    await scr('POST', '/lights/follow', { on: true });
    await api('POST', '/api/lights', { on: false });
    assert.strictEqual((await api('GET', '/api/lights')).settings.followPaused, false);
    await h.api('POST', '/api/ambience/scene', { id: 'chill' });
    assert.strictEqual((await api('GET', '/api/lights')).settings.followPaused, true, 'armed, music off: a scene with the lamp pauses it');
    // The switch on again: going, the note gone.
    const on = await scr('POST', '/lights/follow', { on: true });
    assert.deepStrictEqual([on.body.lightlooks.followPaused, on.body.lightlooks.music], [false, true]);
    const gone = HA.notes.filter((x) => x.id === 'home_hub_lights_follow_paused');
    assert.strictEqual(gone[gone.length - 1].message, null, 'note dismissed');
    await api('POST', '/api/lights', { on: false, follow: false });
  });

  await check('server: /lights/follow with ear: Room mic sets the hidden preset (no music lights), offers no Crescendo, refuses it; Pi music again; Home Assistant\'s "follow" takes ear', async () => {
    await api('POST', '/api/lights', { on: false, follow: false });
    await new Promise((r) => setTimeout(r, 1300));   // the screens' rate limit
    const room = await scr('POST', '/lights/follow', { on: true, ear: 'room' });
    assert.strictEqual(room.status, 200, JSON.stringify(room.body));
    assert.deepStrictEqual([room.body.lightlooks.follow, room.body.lightlooks.ear, room.body.lightlooks.music], [true, 'room', false]);
    let st = await api('GET', '/api/lights');
    assert.deepStrictEqual([st.settings.look, st.settings.on], [looksLib.ROOM_MIC.id, false]);
    if (room.body.wall && Array.isArray(room.body.wall.effects)) assert.ok(!room.body.wall.effects.some((e) => e.id === 'crescendo'), 'no Crescendo with Room mic');
    assert.strictEqual((await scr('POST', '/lights/follow', { on: true, fx: 'crescendo' })).status, 400, 'Crescendo needs the Pi\'s music');
    assert.strictEqual((await scr('POST', '/lights/follow', { on: true, ear: 'mic' })).status, 400);
    await new Promise((r) => setTimeout(r, 1300));
    assert.strictEqual((await scr('POST', '/lights/follow', { on: false, ear: 'room' })).status, 400, 'ear goes with on');
    const pi = await scr('POST', '/lights/follow', { on: true, ear: 'pi' });
    assert.deepStrictEqual([pi.body.lightlooks.ear, pi.body.lightlooks.music], ['pi', true]);
    st = await api('GET', '/api/lights');
    assert.strictEqual(st.settings.look, '');
    // Home Assistant's command.
    const c = await h.api('POST', '/api/command', { type: 'follow', data: { on: true, ear: 'room' } });
    assert.strictEqual(c.status, 200, JSON.stringify(c.body));
    assert.strictEqual((await api('GET', '/api/lights')).settings.ear, 'room');
    assert.strictEqual((await h.api('POST', '/api/command', { type: 'follow', data: { on: false, ear: 'room' } })).status, 400);
    assert.match(hubctl.lightsStatusLines(await api('GET', '/api/lights')).join('\n'), /Follow music: Room mic/);
    // Vibes Now says so.
    const now = (await h.api('GET', '/api/vibes/now')).body;
    assert.deepStrictEqual([now.follow, now.ear, now.lamps.state, now.lamps.ear], [true, 'room', 'follow', 'room']);
    await new Promise((r) => setTimeout(r, 1300));
    await scr('POST', '/lights/follow', { on: false });
    assert.deepStrictEqual([(await api('GET', '/api/lights')).settings.follow, (await api('GET', '/api/lights')).settings.look], [false, '']);
    await api('POST', '/api/lights', { on: false, follow: false });
  });

  /* ---------- Govee app snapshots (govee-cloud.js) ---------- */

  const DEVICES = { code: 200, data: [
    { sku: 'H6076', device: 'AA:BB', capabilities: [{ type: 'devices.capabilities.dynamic_scene', instance: 'snapshot', parameters: { options: [{ name: 'Chill magenta and blue', value: 101 }] } }] },
    { sku: 'H6056', device: 'CC:DD', capabilities: [{ type: 'devices.capabilities.dynamic_scene', instance: 'snapshot', parameters: { options: [{ name: 'Chill purple and blue', value: 202 }] } }] },
    { sku: 'H9999', device: 'EE:FF', capabilities: [] }
  ] };
  const CHILL = { id: 'my-chill', name: 'Chill', lamp: { snapshot: 'Chill magenta and blue' }, bars: { snapshot: 'Chill purple and blue' } };
  const CHILL_MOVING = { id: 'my-chill-moving', name: 'Chill moving', motion: 'wave',
    lamp: { brightness: 48, gradient: [[255, 19, 200], [230, 20, 240], [180, 30, 255], [140, 40, 255], [100, 50, 255], [60, 60, 255], [40, 70, 255]] }, bars: { snapshot: 'Chill purple and blue' } };

  await check('cloud: snapshots found by light model and name; calls to one light kept 6.5 s apart; a newer call replaces a waiting one', async () => {
    const calls = [];
    const t = { now: 100000 };
    const waits = [];
    const c = cloudLib.createCloud({
      key: 'k', now: () => t.now,
      wait: (ms) => { waits.push(ms); t.now += ms; return Promise.resolve(); },
      http: async (m, p, b) => { calls.push({ m: m, p: p, b: b }); return m === 'GET' ? DEVICES : { code: 200 }; }
    });
    assert.deepStrictEqual(await c.snapshotNames(), { lamp: ['Chill magenta and blue'], bars: ['Chill purple and blue'] });
    assert.strictEqual(await c.fire('bars', 'chill PURPLE and blue'), true);
    const ctl = calls.find((x) => x.m === 'POST');
    assert.deepStrictEqual(ctl.b.payload, { sku: 'H6056', device: 'CC:DD', capability: { type: 'devices.capabilities.dynamic_scene', instance: 'snapshot', value: 202 } });
    assert.strictEqual(await c.fire('bars', 'Chill purple and blue'), true);
    assert.ok(waits[0] >= 6000, 'waited ' + waits[0]);
    assert.strictEqual(await c.fire('lamp', 'Nope'), false, 'an unknown name');
    assert.strictEqual(calls.filter((x) => x.m === 'GET').length, 2, 'an unknown name reads the list again once');
    const noKey = cloudLib.createCloud({ key: '', log: () => {} });
    assert.strictEqual(await noKey.fire('lamp', 'x'), false);
  });

  await check('looks + engine: a snapshot preset fires both snapshots in the cloud; Chill moving waves the lamp under the bars\' snapshot', async () => {
    const chill = looksLib.check(CHILL);
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { snapshot: '' }, bars: { snapshot: 'a' } }), /snapshot must be/);
    const fired = [];
    const mk = () => {
      const g = rig();
      g.e = engineLib.createEngine({
        addresses: { lamp: 'x', bars: 'y' }, send: (k, buf) => g.sent.push({ k: k, t: g.t.now, msg: JSON.parse(buf.toString()).msg }),
        ha: g.ha, now: () => g.t.now, log: (s) => g.logs.push(s), capture: null, delayMs: 0,
        cloud: { configured: true, fire: async (k, n) => { fired.push(k + ':' + n); return true; }, snapshotNames: async () => ({}) }
      });
      return g;
    };
    const g = mk();
    hubLook(g, { look: 'my-chill' }, chill);
    await tick(g, 1500);
    assert.deepStrictEqual(fired, ['lamp:Chill magenta and blue', 'bars:Chill purple and blue']);
    assert.strictEqual(ptReals(g, 'lamp').length + ptReals(g, 'bars').length, 0, 'no section colors over a snapshot');
    assert.ok(!g.sent.some((x) => x.msg.cmd === 'colorwc'), 'colorwc would leave the snapshot');
    fired.length = 0;
    const g2 = mk();
    hubLook(g2, { look: 'my-chill-moving' }, looksLib.check(CHILL_MOVING));
    await tick(g2, 1200);
    const t0 = g2.t.now;
    await tick(g2, 6000);
    assert.deepStrictEqual(fired, ['bars:Chill purple and blue']);
    assert.ok(ptReals(g2, 'lamp', t0 + 1).length >= 20, 'the lamp waves');
    assert.strictEqual(ptReals(g2, 'bars').length, 0);
  });

  /* ---------- Follow music: Room mic (Govee's music mode, looks.ROOM_MIC) ---------- */

  const MUSIC_CAP = (modes, extra) => ({ type: 'devices.capabilities.music_setting', instance: 'musicMode', parameters: { dataType: 'STRUCT', fields: [
    { fieldName: 'musicMode', dataType: 'ENUM', options: modes }, { fieldName: 'sensitivity', dataType: 'INTEGER', range: { min: 0, max: 100 } }
  ].concat(extra || []) } });
  const MUSIC_DEVICES = { code: 200, data: [
    { sku: 'H6076', device: 'AA:BB', capabilities: [MUSIC_CAP([{ name: 'Energic', value: 5 }, { name: 'Rhythm', value: 3 }], [{ fieldName: 'autoColor', options: [{ name: 'on', value: 1 }, { name: 'off', value: 0 }] }, { fieldName: 'rgb', dataType: 'INTEGER' }])] },
    { sku: 'H6056', device: 'CC:DD', capabilities: [MUSIC_CAP([{ name: 'Spectrum', value: 6 }, { name: 'Rolling', value: 4 }])] }
  ] };

  await check('cloud: turn() switches one light on in the cloud (powerSwitch), its own queue, 6.5 s apart from that light\'s last call', async () => {
    const calls = [];
    const t = { now: 100000 };
    const waits = [];
    const c = cloudLib.createCloud({
      key: 'k', now: () => t.now, log: () => {},
      wait: (ms) => { waits.push(ms); t.now += ms; return Promise.resolve(); },
      http: async (m, p, b) => { calls.push({ m: m, p: p, b: b }); return m === 'GET' ? DEVICES : { code: 200 }; }
    });
    assert.strictEqual(await c.turn('lamp', true), true);
    const ctl = calls.find((x) => x.m === 'POST');
    assert.deepStrictEqual(ctl.b.payload, { sku: 'H6076', device: 'AA:BB', capability: { type: 'devices.capabilities.on_off', instance: 'powerSwitch', value: 1 } });
    assert.strictEqual(await c.fire('lamp', 'Chill magenta and blue'), true);
    assert.ok(waits[0] >= 6000, 'waited ' + waits[0]);
    assert.strictEqual(await c.turn('lamp', true, () => false), false, 'dropped when the preset stopped');
    assert.strictEqual(await cloudLib.createCloud({ key: '', log: () => {} }).turn('lamp', true), false);
  });

  await check('cloud: Room mic\'s music mode: Rhythm first (else the light\'s first mode), sensitivity 100, warm amber with autoColor off where the light takes a colour; none: false', async () => {
    const calls = [];
    const t = { now: 100000 };
    const logs2 = [];
    const c = cloudLib.createCloud({
      key: 'k', now: () => t.now, log: (s) => logs2.push(s), wait: (ms) => { t.now += ms; return Promise.resolve(); },
      http: async (m, p, b) => { calls.push({ m: m, p: p, b: b }); return m === 'GET' ? MUSIC_DEVICES : { code: 200 }; }
    });
    assert.strictEqual(await c.music('lamp'), true);
    assert.strictEqual(await c.music('bars'), true);
    const posts = calls.filter((x) => x.m === 'POST').map((x) => x.b.payload);
    assert.deepStrictEqual(posts[0], { sku: 'H6076', device: 'AA:BB', capability: { type: 'devices.capabilities.music_setting', instance: 'musicMode', value: { musicMode: 3, sensitivity: 100, rgb: cloudLib.MUSIC_RGB, autoColor: 0 } } });
    assert.deepStrictEqual(posts[1].capability.value, { musicMode: 6, sensitivity: 100 }, 'no Rhythm, no colour field: its first mode');
    assert.strictEqual(cloudLib.MUSIC_RGB, 0xff7800, 'the project amber 255,120,0');
    const none = cloudLib.createCloud({ key: 'k', log: (s) => logs2.push(s), now: () => t.now, wait: async () => {}, http: async (m) => (m === 'GET' ? DEVICES : { code: 200 }) });
    assert.strictEqual(await none.music('lamp'), false);
    assert.ok(logs2.some((l) => /floor lamp has no music mode/.test(l)) && !logs2.some((l) => /AA:BB|H6076/.test(l)), logs2.join(' | '));
    assert.strictEqual(await cloudLib.createCloud({ key: '', log: () => {} }).music('lamp'), false);
  });

  await check('looks + engine: Room mic turns both lights on and sets music mode through the cloud (no colours sent); only an off ends it; Follow off switches them off', async () => {
    assert.strictEqual(looksLib.BUILT_IN.some((l) => l.id === looksLib.ROOM_MIC.id), false, 'hidden: not a listed preset');
    assert.throws(() => looksLib.check({ id: 'x', name: 'X', lamp: { music: 1 }, bars: { music: true } }), /music must be true/);
    const asked = [];
    const g = rig();
    g.e = engineLib.createEngine({
      addresses: { lamp: 'x', bars: 'y' }, send: (k, buf) => g.sent.push({ k: k, t: g.t.now, msg: JSON.parse(buf.toString()).msg }),
      ha: g.ha, now: () => g.t.now, log: (s) => g.logs.push(s), capture: null, delayMs: 0,
      cloud: { configured: true, fire: async () => false, music: async (k) => { asked.push(k); return true; }, snapshotNames: async () => ({}) }
    });
    hubLook(g, { look: looksLib.ROOM_MIC.id, follow: true, ear: 'room' }, looksLib.ROOM_MIC);
    await tick(g, 1500);
    assert.deepStrictEqual(asked, ['lamp', 'bars']);
    assert.ok(['lamp', 'bars'].every((k) => g.sent.some((x) => x.k === k && x.msg.cmd === 'turn' && x.msg.data.value === 1)), 'switched on first');
    assert.ok(!g.sent.some((x) => x.msg.cmd === 'colorwc' || x.msg.cmd === 'ptReal'), 'colours would leave music mode');
    // Follow off: the preset ends and both lights go off.
    const n = g.sent.length;
    hubLook(g, { look: '', follow: false });
    await tick(g, 300);
    const offs = g.sent.slice(n).filter((x) => x.msg.cmd === 'turn' && x.msg.data.value === 0).map((x) => x.k);
    assert.ok(offs.indexOf('lamp') >= 0 && offs.indexOf('bars') >= 0, 'off: ' + JSON.stringify(offs));
    assert.ok(g.logs.some((l) => /Room mic off, floor lamp, light bars switched off/.test(l)), g.logs.join(' | '));
    // Another preset after Room mic (paused): no off.
    const g2 = rig();
    g2.e = engineLib.createEngine({ addresses: { lamp: 'x', bars: 'y' }, send: (k, buf) => g2.sent.push({ k: k, t: g2.t.now, msg: JSON.parse(buf.toString()).msg }), ha: g2.ha, now: () => g2.t.now, log: () => {}, capture: null, delayMs: 0,
      cloud: { configured: true, fire: async () => false, music: async () => true, snapshotNames: async () => ({}) } });
    hubLook(g2, { look: looksLib.ROOM_MIC.id, follow: true, ear: 'room' }, looksLib.ROOM_MIC);
    await tick(g2, 1500);
    const n2 = g2.sent.length;
    hubLook(g2, { look: 'octane', followPaused: true });
    await tick(g2, 1500);
    assert.ok(!g2.sent.slice(n2).some((x) => x.msg.cmd === 'turn' && x.msg.data.value === 0), 'a new preset is not an off');
    // Just restarted with Room mic on (nothing painted, nothing "looking"), then Off: both go off.
    const g3 = rig();
    g3.e = engineLib.createEngine({ addresses: { lamp: 'x', bars: 'y' }, send: (k, buf) => g3.sent.push({ k: k, t: g3.t.now, msg: JSON.parse(buf.toString()).msg }), ha: g3.ha, now: () => g3.t.now, log: () => {}, capture: null, delayMs: 0,
      cloud: { configured: true, fire: async () => false, music: async () => { throw new Error('repainted after a restart'); }, snapshotNames: async () => ({}) } });
    g3.started = true;
    Object.assign(g3.settings, { look: looksLib.ROOM_MIC.id, lookAt: 5, rev: 5, follow: true, ear: 'room' });
    g3.e.applyHub({ settings: Object.assign({}, g3.settings), look: looksLib.ROOM_MIC, song: { bpm: 0 } }, 0);
    await tick(g3, 500);
    const n3 = g3.sent.length;
    // Everything off: the preset ends first (follow paused), then follow off.
    hubLook(g3, { look: '', followPaused: true });
    await tick(g3, 300);
    hubLook(g3, { follow: false, followPaused: false });
    await tick(g3, 300);
    const offs3 = g3.sent.slice(n3).filter((x) => x.msg.cmd === 'turn' && x.msg.data.value === 0).map((x) => x.k);
    assert.deepStrictEqual(offs3, ['lamp', 'lamp', 'bars', 'bars'], 'after a restart: ' + JSON.stringify(offs3));
  });

  await check('store: Follow music with Room mic: hidden preset on, music lights off, Spotify starts nothing; Pi music again ends the preset and starts music lights; off ends it', () => {
    const st = storeLib.createStore({ dataDir: tmpDir() });
    assert.strictEqual(st.settings().ear, 'pi', 'Pi music by default');
    st.change({ on: true });
    let r = st.followSwitch(true, 'room');
    assert.deepStrictEqual([r.settings.follow, r.settings.ear, r.settings.on, r.settings.offReason, r.settings.look], [true, 'room', false, 'look', looksLib.ROOM_MIC.id]);
    assert.strictEqual(st.engineReport({}).look.id, looksLib.ROOM_MIC.id);
    assert.strictEqual(st.followStart(), false, 'Spotify starting switches nothing on with Room mic');
    assert.strictEqual(st.screenData().ear, 'room');
    assert.ok(!st.screenData().looks.some((l) => l.id === looksLib.ROOM_MIC.id), 'never listed');
    assert.strictEqual(st.roomView().lookBy, 'preset');
    // Left out, the ear stays.
    r = st.followSwitch(true);
    assert.strictEqual(r.settings.ear, 'room');
    r = st.followSwitch(true, 'pi');
    assert.deepStrictEqual([r.settings.ear, r.settings.on, r.settings.look], ['pi', true, '']);
    st.followSwitch(true, 'room');
    r = st.followSwitch(false);
    assert.deepStrictEqual([r.settings.follow, r.settings.ear, r.settings.look, r.settings.on], [false, 'room', '', false], 'off ends the preset, keeps the ear');
    // A preset picked over Room mic pauses follow; ./hub lights follow off ends Room mic's preset.
    st.followSwitch(true, 'room');
    st.change({ look: 'octane' });
    assert.deepStrictEqual([st.settings().followPaused, st.settings().look], [true, 'octane']);
    st.followSwitch(true, 'room');
    st.change({ follow: false });
    assert.strictEqual(st.settings().look, '');
    // ./hub lights follow on with Room mic as the ear: Room mic's preset comes back too.
    st.change({ follow: true });
    assert.deepStrictEqual([st.settings().follow, st.settings().look, st.settings().on], [true, looksLib.ROOM_MIC.id, false]);
    assert.throws(() => st.followSwitch(true, 'mic'), /"ear" is "pi" or "room"/);
  });

  await check('server + ./hub: add a snapshot preset, list snapshots from the engine report; the screens see no colors for it', async () => {
    await api('POST', '/api/lights/engine', { state: 'off', lights: ['lamp', 'bars'], ha: true, events: [], snapshots: { lamp: ['Chill magenta and blue'], bars: ['Chill purple and blue'] } });
    assert.deepStrictEqual(hubctl.lightsSnapshotLines(await api('GET', '/api/lights')), ['Floor lamp: "Chill magenta and blue"', 'Light bars: "Chill purple and blue"']);
    const r = await api('POST', '/api/lights/looks', { add: CHILL });
    assert.strictEqual(hubctl.lightsSavedText(r), 'Saved "Chill" (lamp Govee snapshot "Chill magenta and blue", bars Govee snapshot "Chill purple and blue"); ./hub lights preset my-chill sets it.');
    const l = (await scr('GET', '/live/state')).body.resources.lightlooks.data.looks.find((x) => x.id === 'my-chill');
    assert.deepStrictEqual([l.lamp, l.bars], [null, null]);
    assert.strictEqual((await h.api('POST', '/api/lights/looks', { add: { id: 'octane', name: 'Octane', lamp: { snapshot: 'a' }, bars: { snapshot: 'b' } } })).status, 400);
    assert.strictEqual((await h.api('POST', '/api/lights/looks', { add: { id: 'x' } })).status, 400);
    await api('POST', '/api/lights/looks', { forget: 'my-chill' });
  });

  await check('mailbox: lights.presets, lights.preset (off clears), refused without an id', async () => {
    const mail = async (cmd, args) => {
      const env = mailbox.checkEnvelope('lp-test-1', Buffer.from(JSON.stringify({ id: 'lp-test-1', created: new Date().toISOString(), cmd: cmd, args: args })), Date.now());
      return mailbox.COMMANDS[env.cmd].run(env.args, { call: async (mm, r, b) => { const x = await h.api(mm, r, b); if (!x.body.ok) throw new Error(x.body.error); return x.body; } });
    };
    assert.match((await mail('lights.presets')).message, /octane {2}Octane/);
    assert.match((await mail('lights.preset', { id: 'rainforest' })).message, /^Rainforest on the lamp and light bars/);
    assert.strictEqual((await mail('lights.preset', { id: 'off' })).message, 'Preset off; the lights stay as they are.');
    assert.throws(() => mailbox.checkEnvelope('lp-test-2', Buffer.from(JSON.stringify({ id: 'lp-test-2', created: new Date().toISOString(), cmd: 'lights.preset', args: {} })), Date.now()), /id/);
  });

  await check('server log: the engine\'s once-a-second report is never logged; changes are, without names', async () => {
    const before = logs.length;
    for (let i = 0; i < 5; i++) await new Promise((resolve) => {
      const http = require('http');
      const body = JSON.stringify({ state: 'playing', events: [] });
      const req = http.request({ host: '127.0.0.1', port: h.port, method: 'POST', path: '/api/lights/engine', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => { res.resume(); res.on('end', resolve); });
      req.end(body);
    });
    assert.ok(!logs.slice(before).some((l) => /lights\/engine/.test(l)), logs.slice(before).join(' | '));
    assert.ok(logs.some((l) => /music lights: switched on/.test(l)));
  });

  await new Promise((r) => h.close(r));
  await m.close();
  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* fine */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL (crash) ' + (e && e.stack)); process.exit(1); });
