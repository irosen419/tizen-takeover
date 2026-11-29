/*
 * Tests for wall sync (pi/lights/wledsync.js and its place in the music
 * lights engine): the WLED audio sync v2 packet, the 16 bands, the sound gate,
 * the rate limit, the address checks, the setting, ./hub and mailbox words,
 * and real UDP packets caught by a fake listener on 127.0.0.1.
 *
 *   node pi/wledsync-test.js
 *
 * No WLED board, no sound card: audio is made here (sines, kick drums,
 * silence). Time is a counter from 0, so no clock time or time zone matters.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const ws = require('./lights/wledsync');
const look = require('./lights/look');
const engineLib = require('./lights/engine');
const settingsLib = require('./lights/settings');
const storeLib = require('./lights/store');
const hubctl = require('./hubctl');
const mailbox = require('./mailbox');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

const RATE = look.RATE;
const BLOCK = look.BLOCK;

// Blocks of s16 samples: f(i) gives sample i (from the start of the sound).
function blocks(seconds, f) {
  const out = [];
  const n = Math.round(seconds * RATE / BLOCK);
  for (let b = 0; b < n; b++) {
    const a = new Int16Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) a[i] = Math.max(-32768, Math.min(32767, Math.round(f(b * BLOCK + i))));
    out.push(a);
  }
  return out;
}
const sine = (hz, amp) => (i) => amp * Math.sin(2 * Math.PI * hz * i / RATE);
const silence = (s) => blocks(s, () => 0);
// A kick drum every beat: a 55 Hz thump that dies in ~120 ms, over a quiet pad.
const kicks = (bpm, amp) => (i) => {
  const t = i / RATE;
  const since = t % (60 / bpm);
  return amp * Math.exp(-since / 0.04) * Math.sin(2 * Math.PI * 55 * since) + 1500 * Math.sin(2 * Math.PI * 440 * t);
};

function frames(bl) {
  const a = ws.createAnalyzer({ rate: RATE, block: BLOCK });
  return bl.map((b) => a.block(b)).filter(Boolean);
}
const last = (arr) => arr[arr.length - 1];

// A sender on a pretend clock that steps 10 ms a block.
function senderRig() {
  const t = { now: 0 };
  const out = [];
  const s = ws.createSender({ rate: RATE, block: BLOCK, now: () => t.now, send: (b) => out.push({ t: t.now, b: b }) });
  const feed = (bl, sound) => bl.forEach((b) => { t.now += 10; s.block(b, sound); });
  return { t: t, out: out, s: s, feed: feed };
}

async function main() {
  /* ---------- the packet ---------- */

  await check('packet: 44 bytes, "00002\\0" header, fields at WLED\'s offsets, little endian', () => {
    const b = ws.packet({ sampleRaw: 100.5, sampleSmth: 80.25, samplePeak: 1, fft: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 255], zeroCrossings: 300, magnitude: 512, majorPeak: 1000 }, 7);
    assert.strictEqual(b.length, 44);
    assert.strictEqual(b.toString('latin1', 0, 6), '00002\0');
    assert.deepStrictEqual([b[6], b[7]], [0, 0]);
    assert.strictEqual(b.readFloatLE(8), 100.5);
    assert.strictEqual(b.readFloatLE(12), 80.25);
    assert.strictEqual(b[16], 1);
    assert.strictEqual(b[17], 7);
    assert.strictEqual(b[18], 0);
    assert.strictEqual(b[33], 255);
    assert.strictEqual(b.readUInt16LE(34), 300);
    assert.strictEqual(b.readFloatLE(36), 512);
    assert.strictEqual(b.readFloatLE(40), 1000);
  });

  await check('packet: values clamped (bands 0-255, loudness 0-255, peak frequency 1-11025), counter wraps', () => {
    const p = ws.parsePacket(ws.packet({ sampleRaw: 900, sampleSmth: -4, fft: [300, -2], magnitude: 5000, majorPeak: 0 }, 256 + 3));
    assert.strictEqual(p.sampleRaw, 255);
    assert.strictEqual(p.sampleSmth, 0);
    assert.strictEqual(p.fft[0], 255);
    assert.strictEqual(p.fft[1], 0);
    assert.strictEqual(p.magnitude, 1020);
    assert.strictEqual(p.majorPeak, 1);
    assert.strictEqual(p.counter, 3);
    assert.strictEqual(ws.parsePacket(Buffer.alloc(44)), null);
  });

  /* ---------- the analyzer ---------- */

  await check('bands: WLED\'s 16, each at least one bin, inside the Pi\'s 8 kHz', () => {
    const bins = ws.bandBins(RATE, ws.FFT_N);
    assert.strictEqual(bins.length, 16);
    bins.forEach((b, i) => { assert.ok(b[1] > b[0], 'band ' + i); assert.ok(b[1] <= ws.FFT_N / 2); });
    for (let i = 1; i < 16; i++) assert.ok(bins[i][0] >= bins[i - 1][0]);
  });

  await check('analyzer: one frame per 20 ms (two 10 ms blocks)', () => {
    assert.strictEqual(frames(blocks(1, sine(440, 8000))).length, 50);
  });

  await check('analyzer: a 1 kHz tone peaks near 1 kHz, in band 7 (818-1120 Hz), highs dark', () => {
    const f = last(frames(blocks(0.5, sine(1000, 8000))));
    assert.ok(Math.abs(f.majorPeak - 1000) <= 32, 'peak ' + f.majorPeak);
    const best = f.fft.indexOf(Math.max.apply(null, f.fft));
    assert.strictEqual(best, 7, 'bands ' + f.fft.join(','));
    assert.ok(f.fft[7] >= 240, 'band 7 ' + f.fft[7]);
    assert.ok(f.fft[0] < 60 && f.fft[15] < 60, f.fft.join(','));
    assert.ok(f.magnitude > 900);
  });

  await check('analyzer: bass lights the low bands, a 5 kHz tone the high ones', () => {
    const lo = last(frames(blocks(0.5, sine(70, 8000))));
    const hi = last(frames(blocks(0.5, sine(5000, 8000))));
    assert.ok(lo.fft[0] > 200 && lo.fft[12] < 40, lo.fft.join(','));
    assert.ok(hi.fft[14] > 200 && hi.fft[1] < 40, hi.fft.join(','));
  });

  await check('analyzer: silence reads 0 everywhere; a quiet hiss is not boosted to full', () => {
    const f = last(frames(silence(0.5)));
    assert.strictEqual(f.sampleRaw, 0);
    assert.ok(f.fft.every((v) => v === 0), f.fft.join(','));
    let seed = 7;
    const hiss = last(frames(blocks(1, () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff - 0.5) * 60; })));
    assert.ok(Math.max.apply(null, hiss.fft) < 40, hiss.fft.join(','));
    assert.ok(hiss.sampleRaw < 40, 'raw ' + hiss.sampleRaw);
  });

  await check('analyzer: loud music reads loud; sampleSmth follows sampleRaw more slowly', () => {
    const fs1 = frames(silence(0.3).concat(blocks(1, sine(300, 12000))));
    const onset = fs1.findIndex((f) => f.sampleRaw > 200);
    assert.ok(onset >= 0);
    assert.ok(fs1[onset].sampleSmth < fs1[onset].sampleRaw);
    assert.ok(last(fs1).sampleSmth > 200);
  });

  await check('analyzer: kick drums at 120 BPM give one peak per beat, no more', () => {
    const fs1 = frames(blocks(4, kicks(120, 20000)));
    const peaks = fs1.filter((f) => f.samplePeak).length;
    assert.ok(peaks >= 7 && peaks <= 9, peaks + ' peaks in 4 s');
    // A steady tone: its start may count as a hit, nothing after.
    const steady = frames(blocks(4, sine(440, 8000))).slice(10).filter((f) => f.samplePeak).length;
    assert.strictEqual(steady, 0, 'a steady tone has no hits after it starts');
  });

  /* ---------- the sender: gate and rate ---------- */

  await check('sender: nothing while there is no sound, even with the setting on', () => {
    const r = senderRig();
    r.feed(silence(3), false);
    assert.strictEqual(r.out.length, 0);
    assert.strictEqual(r.s.sending(), false);
  });

  await check('sender: 50 packets a second while music plays, counter going up by one', () => {
    const r = senderRig();
    r.feed(blocks(2, sine(440, 8000)), true);
    assert.ok(r.out.length >= 98 && r.out.length <= 100, r.out.length);
    const c = r.out.map((x) => ws.parsePacket(x.b).counter);
    for (let i = 1; i < c.length; i++) assert.strictEqual(c[i], (c[i - 1] + 1) & 255);
    assert.strictEqual(r.s.sending(), true);
  });

  await check('sender: keeps going 1 s after the music stops (effects settle), then stops', () => {
    const r = senderRig();
    r.feed(blocks(1, sine(440, 8000)), true);
    const stopAt = r.t.now;
    r.feed(silence(3), false);
    const after = r.out.filter((x) => x.t > stopAt);
    assert.ok(after.length >= 45 && after.length <= 51, after.length);
    assert.ok(last(after).t - stopAt <= ws.TAIL_MS);
    assert.strictEqual(r.s.sending(), false);
    assert.ok(ws.parsePacket(last(after).b).sampleRaw < 5, 'the last packets are quiet');
  });

  await check('sender: never more than 50 a second plus a burst of 5, even if blocks pile up', () => {
    const r = senderRig();
    blocks(1, sine(440, 8000)).forEach((b) => { r.t.now += 1; r.s.block(b, true); });   // 100 blocks in 100 ms
    assert.ok(r.out.length <= ws.BURST + 6, r.out.length);
    const r2 = senderRig();
    blocks(10, sine(440, 8000)).forEach((b, i) => { if (i % 8 === 0) r2.t.now += 80; r2.s.block(b, true); });
    assert.ok(r2.out.length <= 10 * ws.RATE_PER_S + ws.BURST, r2.out.length);
  });

  await check('sender: sound handed over in 80 ms chunks still sends every frame (about 50 a second)', () => {
    const r = senderRig();
    blocks(4, sine(440, 8000)).forEach((b, i) => { if (i % 8 === 0) r.t.now += 80; r.s.block(b, true); });
    assert.ok(r.out.length >= 195 && r.out.length <= 200, r.out.length);
  });

  await check('sender: a clock that steps back does not stall it', () => {
    const r = senderRig();
    r.feed(blocks(0.5, sine(440, 8000)), true);
    r.t.now -= 60000;
    const n = r.out.length;
    r.feed(blocks(0.5, sine(440, 8000)), true);
    assert.ok(r.out.length - n >= 20, String(r.out.length - n));
  });

  await check('sender: hush ends the tail at once with two silent packets; the next start counts from 0', () => {
    const r = senderRig();
    r.feed(blocks(0.5, sine(440, 8000)), true);
    assert.strictEqual(ws.parsePacket(r.out[0].b).counter, 0, 'the first packet carries 0');
    const n = r.out.length;
    r.s.hush();
    assert.strictEqual(r.out.length, n + 2);
    r.out.slice(n).forEach((x) => { const p = ws.parsePacket(x.b); assert.strictEqual(p.sampleRaw, 0); assert.ok(p.fft.every((v) => v === 0)); });
    r.s.hush();
    assert.strictEqual(r.out.length, n + 2, 'nothing more when nothing was sent since');
    r.feed(silence(1), false);
    assert.strictEqual(r.out.length, n + 2);
    r.feed(blocks(0.2, sine(440, 8000)), true);
    assert.strictEqual(ws.parsePacket(r.out[n + 2].b).counter, 0);
  });

  await check('sender: "sending" ends when frames stop arriving', () => {
    const r = senderRig();
    r.feed(blocks(0.5, sine(440, 8000)), true);
    assert.strictEqual(r.s.sending(), true);
    r.t.now += 2000;
    assert.strictEqual(r.s.sending(), false);
  });

  /* ---------- where it sends ---------- */

  await check('target: the board in WLED_URL; multicast on request; plain reasons without the value', () => {
    assert.deepStrictEqual(ws.targetFromEnv({ WLED_URL: 'http://plant-wall.local' }), { host: 'plant-wall.local', multicast: false });
    assert.deepStrictEqual(ws.targetFromEnv({ WLED_URL: 'http://plant-wall.local', WLED_SYNC_TO: 'multicast' }), { host: '239.0.0.1', multicast: true });
    assert.deepStrictEqual(ws.targetFromEnv({}), { problem: 'no WLED_URL in pi/.env' });
    assert.deepStrictEqual(ws.targetFromEnv({ WLED_URL: 'secret-thing' }), { problem: 'WLED_URL does not look right' });
    assert.deepStrictEqual(ws.targetFromEnv({ WLED_URL: 'http://x.local', WLED_SYNC_TO: 'everywhere' }), { problem: 'WLED_SYNC_TO must be board or multicast' });
  });

  await check('target: only home network addresses (and 239.0.0.1) are ever used', () => {
    ['10.1.2.3', '172.16.0.9', '172.31.255.1', '192.168.50.7', '239.0.0.1'].forEach((a) => assert.ok(ws.isLanAddress(a), a));
    ['8.8.8.8', '172.32.0.1', '127.0.0.1', '100.64.0.1', '169.254.1.1', '239.0.0.2', '255.255.255.255', 'x', '', '192.168.1.300'].forEach((a) => assert.ok(!ws.isLanAddress(a), a));
  });

  await check('port: 11988 by default; only 1-65535', () => {
    assert.deepStrictEqual(ws.portFromEnv({}), { port: 11988 });
    assert.deepStrictEqual(ws.portFromEnv({ WLED_SYNC_PORT: '21324' }), { port: 21324 });
    ['70000', '-5', '0', 'abc', '1.5'].forEach((v) => assert.ok(ws.portFromEnv({ WLED_SYNC_PORT: v }).problem, v));
    assert.match(engineLib.check({ WLED_URL: 'http://plant-wall.local', WLED_SYNC_PORT: '70000' }).find((x) => /^Wall sync/.test(x)), /not set up \(WLED_SYNC_PORT/);
  });

  await check('source: no IP address but the multicast group, no secrets', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lights', 'wledsync.js'), 'utf8');
    const ips = (src.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || []).filter((x) => x !== '239.0.0.1');
    assert.deepStrictEqual(ips, []);
  });

  /* ---------- the engine ---------- */

  function engineRig(o) {
    const t = { now: 0 };
    const govee = [];
    const wall = [];
    const logs = [];
    const cap = { started: 0, stopped: 0, on: false };
    const e = engineLib.createEngine({
      addresses: { lamp: 'x', bars: 'y' },
      send: (k) => govee.push(k),
      now: () => t.now, log: (s) => logs.push(s), delayMs: 0,
      capture: { start: () => { cap.started++; cap.on = true; }, stop: () => { cap.stopped++; cap.on = false; } },
      wall: o && o.noWall ? null : { send: (b) => wall.push(b) }
    });
    let rev = 1;
    const settings = settingsLib.defaults();
    const hub = (f) => { Object.assign(settings, f, { rev: ++rev }); e.applyHub({ settings: Object.assign({}, settings), song: { bpm: 0 } }, 0); };
    const feed = (bl) => bl.forEach((b) => { t.now += 10; e.block(b); });
    return { t: t, govee: govee, wall: wall, logs: logs, cap: cap, e: e, hub: hub, feed: feed };
  }

  await check('engine: wall sync off (the default) sends nothing and does not listen', () => {
    const r = engineRig();
    r.hub({});
    r.feed(blocks(1, sine(440, 8000)));
    assert.strictEqual(r.wall.length, 0);
    assert.strictEqual(r.cap.started, 0);
    assert.deepStrictEqual(r.e.report().wall, { state: 'off', sent: 0 });
  });

  await check('engine: wall sync on listens with the lamp and bars off, sends while music plays, never touches the Govee lights', () => {
    const r = engineRig();
    r.hub({ wall: true });
    assert.strictEqual(r.cap.on, true);
    assert.ok(r.logs.indexOf('music lights: wall sync on') >= 0, r.logs.join(' | '));
    r.feed(silence(1));
    assert.strictEqual(r.wall.length, 0, 'silence sends nothing');
    assert.strictEqual(r.e.report().wall.state, 'waiting');
    r.feed(blocks(1, sine(440, 8000)));
    assert.ok(r.wall.length >= 45, r.wall.length);
    assert.strictEqual(r.e.report().wall.state, 'sending');
    assert.strictEqual(r.govee.length, 0);
    assert.strictEqual(r.e.session.isOn(), false);
  });

  await check('engine: wall sync off again stops listening (music lights off) and sending', () => {
    const r = engineRig();
    r.hub({ wall: true });
    r.feed(blocks(0.5, sine(440, 8000)));
    r.hub({ wall: false });
    const n = r.wall.length;
    assert.strictEqual(r.cap.on, false);
    r.feed(blocks(0.5, sine(440, 8000)));
    assert.strictEqual(r.wall.length, n);
    assert.ok(r.logs.indexOf('music lights: wall sync off') >= 0);
  });

  await check('engine: music lights stopping keeps listening while wall sync is on', () => {
    const r = engineRig();
    r.hub({ wall: true, on: true });
    r.hub({ on: false, offReason: 'you' });
    r.t.now += 5000;
    r.feed(blocks(0.5, sine(440, 8000)));
    assert.strictEqual(r.cap.on, true);
    assert.ok(r.wall.length > 0);
  });

  await check('engine: wall sync off sends the closing silence at once', () => {
    const r = engineRig();
    r.hub({ wall: true });
    r.feed(blocks(0.5, sine(440, 8000)));
    const n = r.wall.length;
    r.hub({ wall: false });
    assert.strictEqual(r.wall.length, n + 2);
    assert.strictEqual(ws.parsePacket(last(r.wall)).sampleRaw, 0);
  });

  await check('engine: shutting down with music lights and wall sync on stops listening and sending', async () => {
    const r = engineRig();
    r.hub({ wall: true, on: true });
    r.feed(blocks(0.5, sine(440, 8000)));
    await r.e.shutdown();
    assert.strictEqual(r.cap.on, false);
    const n = r.wall.length;
    r.feed(blocks(0.5, sine(440, 8000)));
    assert.strictEqual(r.wall.length, n);
  });

  await check('engine: a light delay holds packets back; any still waiting when wall sync goes off are dropped', async () => {
    const wall = [];
    const t = { now: 0 };
    const e = engineLib.createEngine({ addresses: {}, send: () => {}, now: () => t.now, log: () => {}, delayMs: 30,
      capture: { start: () => {}, stop: () => {} }, wall: { send: (b) => wall.push(b) } });
    const set = (w, rev) => e.applyHub({ settings: Object.assign(settingsLib.defaults(), { wall: w, rev: rev }), song: { bpm: 0 } }, 0);
    set(true, 2);
    blocks(0.2, sine(440, 8000)).forEach((b) => { t.now += 10; e.block(b); });
    assert.strictEqual(wall.length, 0, 'nothing yet: delayed');
    await new Promise((res) => setTimeout(res, 60));
    const n = wall.length;
    assert.ok(n >= 8, String(n));
    blocks(0.2, sine(440, 8000)).forEach((b) => { t.now += 10; e.block(b); });
    set(false, 3);
    const afterOff = wall.length;
    await new Promise((res) => setTimeout(res, 60));
    assert.strictEqual(wall.length, afterOff, 'delayed packets dropped after off');
  });

  await check('engine: wall sync on without WLED_URL says so and sends nothing', () => {
    const r = engineRig({ noWall: true });
    r.hub({ wall: true });
    assert.strictEqual(r.e.report().wall.state, 'nowhere');
    assert.strictEqual(r.cap.on, false);
    assert.ok(r.logs.some((l) => /not set up \(WLED_URL\)/.test(l)));
  });

  await check('engine: real UDP: a fake WLED listener on 127.0.0.1 gets valid v2 packets', async () => {
    const listener = dgram.createSocket('udp4');
    const got = [];
    listener.on('message', (m) => got.push(m));
    await new Promise((res) => listener.bind(0, '127.0.0.1', res));
    const port = listener.address().port;
    const out = dgram.createSocket('udp4');
    const t = { now: 0 };
    const e = engineLib.createEngine({
      addresses: {}, send: () => {}, now: () => t.now, log: () => {}, capture: { start: () => {}, stop: () => {} },
      wall: { send: (b) => out.send(b, port, '127.0.0.1') }
    });
    e.applyHub({ settings: Object.assign(settingsLib.defaults(), { wall: true, rev: 2 }), song: { bpm: 0 } }, 0);
    blocks(0.5, kicks(120, 20000)).forEach((b) => { t.now += 10; e.block(b); });
    await new Promise((res) => setTimeout(res, 200));
    out.close(); listener.close();
    assert.ok(got.length >= 20, got.length + ' packets');
    got.forEach((m) => { assert.strictEqual(m.length, 44); assert.ok(ws.parsePacket(m)); });
    assert.ok(got.some((m) => ws.parsePacket(m).fft.slice(0, 3).some((v) => v > 100)), 'bass shows');
  });

  await check('engine --check: says where wall sync sends without printing the address', () => {
    const lines = engineLib.check({ WLED_URL: 'http://192.168.9.9' });
    const l = lines.find((x) => /^Wall sync/.test(x));
    assert.strictEqual(l, 'Wall sync: sends to the plant wall in WLED_URL, port 11988');
    assert.ok(!lines.join(' ').includes('192.168.9.9'));
    assert.strictEqual(engineLib.check({}).find((x) => /^Wall sync/.test(x)), 'Wall sync: not set up (no WLED_URL in pi/.env)');
  });

  /* ---------- the setting, ./hub and the mailbox ---------- */

  await check('settings: wall defaults to false, takes only true or false, survives clean()', () => {
    assert.strictEqual(settingsLib.defaults().wall, false);
    assert.deepStrictEqual(settingsLib.checkChange({ wall: true }), { wall: true });
    assert.throws(() => settingsLib.checkChange({ wall: 'yes' }), /wall must be true or false/);
    assert.strictEqual(settingsLib.clean({ wall: true }).wall, true);
    assert.strictEqual(settingsLib.clean({ wall: 1 }).wall, false);
  });

  await check('store: wall on alone leaves music lights alone, is kept, logs one plain line', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallsync-'));
    const logs = [];
    const st = storeLib.createStore({ dataDir: dir, log: (s) => logs.push(s) });
    const r = st.change({ wall: true });
    assert.strictEqual(r.settings.wall, true);
    assert.strictEqual(r.settings.on, false);
    assert.deepStrictEqual(logs, ['music lights: wall sync switched on']);
    assert.strictEqual(storeLib.createStore({ dataDir: dir }).settings().wall, true, 'kept across a restart');
    const rep = st.engineReport({ state: 'off', wall: { state: 'sending', sent: 12 } });
    assert.strictEqual(rep.settings.wall, true);
    assert.deepStrictEqual(st.status().engine.wall, { state: 'sending', sent: 12 });
    st.engineReport({ state: 'off', wall: { state: 'nonsense', sent: -1 } });
    assert.deepStrictEqual(st.status().engine.wall, { state: 'off', sent: 0 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check('./hub words: status line and the reply to wall on/off', () => {
    const base = { settings: Object.assign(settingsLib.defaults(), { wall: true }), palettes: [], looks: [], preset: 'groove' };
    const status = (wall, running) => hubctl.lightsStatusLines(Object.assign({}, base, { engine: running ? { running: true, lights: [], ha: true, wall: wall } : { running: false, seenAgo: 3 } }));
    assert.strictEqual(last(status({ state: 'sending', sent: 5 }, true)), 'Wall sync: on, sending the music to the plant wall.');
    assert.strictEqual(last(status({ state: 'waiting', sent: 0 }, true)), 'Wall sync: on, waiting for music.');
    assert.strictEqual(last(status(null, false)), 'Wall sync: on, but the engine is not running.');
    const off = hubctl.lightsStatusLines(Object.assign({}, base, { settings: settingsLib.defaults(), engine: { running: false } }));
    assert.strictEqual(last(off), 'Wall sync: off (the plant wall listens with its own mic).');
    assert.match(hubctl.lightsChangeText(Object.assign({}, base, { engine: { running: true } }), { wall: true }), /^Wall sync on: the plant wall's sound moods follow the Pi's music/);
    assert.match(hubctl.lightsChangeText(Object.assign({}, base, { settings: settingsLib.defaults(), engine: { running: true } }), { wall: false }), /^Wall sync off/);
  });

  await check('mailbox: lights.set takes wall true/false, refuses anything else', async () => {
    const env = (args, id) => mailbox.checkEnvelope(id, Buffer.from(JSON.stringify({ id: id, created: new Date().toISOString(), cmd: 'lights.set', args: args })), Date.now());
    const ok = env({ wall: true }, 'ws-test-1');
    let body = null;
    const r = await mailbox.COMMANDS['lights.set'].run(ok.args, { call: async (m, route, b) => { body = b; return { settings: Object.assign(settingsLib.defaults(), { wall: true }), engine: { running: true }, palettes: [] }; } });
    assert.deepStrictEqual(body, { wall: true });
    assert.match(r.message, /^Wall sync on/);
    assert.throws(() => env({ wall: 'on' }, 'ws-test-2'), /wall/);
  });

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL (crash) ' + (e && e.stack)); process.exit(1); });
