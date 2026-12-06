/*
 * Tests for the mood sound player (pi/moods/sound-player.js) and the sound
 * list (pi/moods/sounds.json, pi/moods/sounds.js). Run from the repo root:
 *
 *   node pi/moods-sound-test.js
 *
 * The player runs with a pretend hub, pretend files and a pretend pw-play:
 * nothing plays, nothing reaches the bucket. Fake timers, a counter clock.
 * Prints one line per check, then "N passed, M failed".
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SP = require('./moods/sound-player');
const S = require('./moods/sounds');
const C = require('./moods/catalog');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}
const flush = () => new Promise((r) => setImmediate(r));

const STORM = { id: 'storm', name: 'Storm', loop: { file: 'rain.ogg', volume: 0.5 }, hits: { files: ['thunder.ogg'], volume: 0.8, cue: 'thunder', every: [40, 100] } };
const SONG = { id: 'carol', name: 'Carol', once: { file: 'carol.ogg', volume: 0.7 } };

function world(o) {
  const x = o || {};
  const w = {
    clock: 1000, answer: { ok: true, prefix: 'files/mood-sounds/', id: '', since: 0, play: null, events: [], cues: {} },
    have: new Set(x.have || []), bucket: new Set(x.bucket || []), fetched: [], procs: [], reports: [], logs: [], timers: [],
    speaker: x.speaker || 'ok', down: false
  };
  w.play = (file, vol, loop) => {
    const p = { file, vol, loop: !!loop, stopped: false, exit: null };
    p.handle = { stop: () => { p.stopped = true; }, onExit: (fn) => { p.exit = fn; } };
    p.end = () => p.exit && p.exit();
    w.procs.push(p);
    return p.handle;
  };
  w.player = SP.createPlayer({
    ask: () => (w.down ? Promise.reject(new Error('down')) : Promise.resolve(JSON.parse(JSON.stringify(w.answer)))),
    report: (s) => { w.reports.push(s); return Promise.resolve(); },
    files: {
      path: (n) => '/cache/' + n,
      have: (n) => w.have.has(n),
      fetch: (prefix, n) => { w.fetched.push(prefix + n); if (w.failNext) { w.failNext = false; return Promise.reject(new Error('timeout')); } if (w.bucket.has(n)) { w.have.add(n); return Promise.resolve('ok'); } return Promise.resolve('missing'); }
    },
    playLoop: x.gapless ? (file, vol) => w.play(file, vol, true) : undefined,
    play: (file, vol, loop) => w.play(file, vol, loop),
    speaker: () => (w.speakerP ? w.speakerP : Promise.resolve(w.speaker)),
    now: () => w.clock,
    rng: () => 0.5,
    log: (l) => w.logs.push(l),
    timers: {
      setTimeout: (fn, ms) => { const t = { fn, ms }; w.timers.push(t); return t; },
      clearTimeout: (t) => { const i = w.timers.indexOf(t); if (i >= 0) w.timers.splice(i, 1); }
    }
  });
  w.tick = async () => { await w.player.tick(); await flush(); await flush(); await flush(); };
  w.live = () => w.procs.filter((p) => !p.stopped && !p.ended);
  w.runTimer = () => { const t = w.timers.shift(); if (t) t.fn(); return t; };
  return w;
}
const playing = (w, file) => w.procs.filter((p) => p.file === '/cache/' + file && !p.stopped);

async function main() {
  await check('sounds.json is valid; every mood with sound.play names a sound in it; the files are plain names', () => {
    const d = S.load();
    assert.deepStrictEqual(S.check(d), []);
    const cat = C.load(null).catalog;
    const withPlay = cat.moods.filter((m) => m.sound && m.sound.play);
    assert.ok(withPlay.length >= 2);
    withPlay.forEach((m) => assert.ok(S.byId(d, m.sound.play), m.id));
    d.sounds.forEach((s) => S.filesOf(s).forEach((f) => assert.ok(SP.SAFE_NAME.test(f), f)));
    assert.strictEqual(d.prefix, 'files/mood-sounds/');
  });

  await check('sounds check() refuses bad data', () => {
    const bad = (s) => S.check({ v: 1, prefix: 'files/mood-sounds/', sounds: [s] }).length > 0;
    assert.ok(bad({ id: 'x', name: 'X' }), 'neither loop nor once');
    assert.ok(bad({ id: 'x', name: 'X', loop: { file: 'a.ogg', volume: 0.5 }, once: { file: 'b.ogg', volume: 0.5 } }), 'both');
    assert.ok(bad({ id: 'x', name: 'X', loop: { file: '../a.ogg', volume: 0.5 } }), 'a path');
    assert.ok(bad({ id: 'x', name: 'X', loop: { file: 'a.mp3', volume: 0.5 } }), 'mp3');
    assert.ok(bad({ id: 'x', name: 'X', loop: { file: 'a.ogg', volume: 2 } }), 'too loud');
    assert.ok(bad({ id: 'x', name: 'X', once: { file: 'a.ogg', volume: 0.5 }, hits: { files: ['b.ogg'], volume: 0.5, every: [20, 40] } }), 'hits without a loop');
    assert.ok(bad({ id: 'x', name: 'X', loop: { file: 'a.ogg', volume: 0.5 }, hits: { files: ['b.ogg'], volume: 0.5 } }), 'hits need cue or every');
    assert.ok(S.check({ v: 1, prefix: 'https://x/', sounds: [] }).length > 0, 'a web address as prefix');
    assert.deepStrictEqual(S.check({ v: 1, prefix: 'files/mood-sounds/', sounds: [STORM, SONG] }), []);
  });

  await check('a mood with sound: the files are copied once, the loop plays, then plays again when it ends', async () => {
    const w = world({ bucket: ['rain.ogg', 'thunder.ogg'] });
    await w.tick();
    assert.strictEqual(w.procs.length, 0, 'nothing on with no sound');
    assert.deepStrictEqual(w.reports, ['idle']);
    w.answer = Object.assign(w.answer, { id: 'rainforest-storm', since: 5, play: STORM, events: ['thunder'], cues: { thunder: 4 } });
    await w.tick();
    assert.deepStrictEqual(w.fetched, ['files/mood-sounds/rain.ogg', 'files/mood-sounds/thunder.ogg']);
    assert.strictEqual(playing(w, 'rain.ogg').length, 1);
    assert.strictEqual(playing(w, 'rain.ogg')[0].vol, 0.5);
    assert.strictEqual(w.player.state(), 'playing');
    assert.ok(w.logs.indexOf('mood sounds: 2 files copied') >= 0);
    await w.tick();
    assert.strictEqual(w.fetched.length, 2, 'copied only once');
    // The loop ends after a while: it starts again.
    w.clock += 200000;
    playing(w, 'rain.ogg')[0].end();
    playing(w, 'rain.ogg')[0].stopped = true;
    assert.strictEqual(w.timers.length, 1);
    w.runTimer();
    assert.strictEqual(w.procs.filter((p) => p.file === '/cache/rain.ogg').length, 2);
  });

  await check('thunder follows the mood\'s own thunder events; a hub restart (count back to 0) is not a hit', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'rainforest-storm', since: 5, play: STORM, events: ['thunder'], cues: { thunder: 4 } });
    await w.tick();
    assert.strictEqual(playing(w, 'thunder.ogg').length, 0, 'the old count is the base');
    assert.strictEqual(w.timers.length, 0, 'no random clock when the mood has the event');
    w.answer.cues.thunder = 5;
    await w.tick();
    assert.strictEqual(playing(w, 'thunder.ogg').length, 1);
    assert.strictEqual(playing(w, 'thunder.ogg')[0].vol, 0.8);
    w.answer.cues.thunder = 7;
    await w.tick();
    assert.strictEqual(w.procs.filter((p) => p.file === '/cache/thunder.ogg').length, 1, 'one at a time');
    w.procs.filter((p) => p.file === '/cache/thunder.ogg')[0].end();
    w.answer.cues.thunder = 0;
    await w.tick();
    w.answer.cues.thunder = 0;
    await w.tick();
    assert.strictEqual(w.procs.filter((p) => p.file === '/cache/thunder.ogg').length, 1, 'a drop to 0 sets a new base');
    w.answer.cues.thunder = 1;
    await w.tick();
    assert.strictEqual(w.procs.filter((p) => p.file === '/cache/thunder.ogg').length, 2);
  });

  await check('a mood without the event (Thunderstorm): thunder at random times on the timers', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [], cues: {} });
    await w.tick();
    assert.strictEqual(w.timers.length, 1);
    assert.strictEqual(w.timers[0].ms, 70000, 'halfway between 40 and 100 s with rng 0.5');
    w.runTimer();
    assert.strictEqual(playing(w, 'thunder.ogg').length, 1);
    assert.strictEqual(w.timers.length, 1, 'the next one is set');
  });

  await check('another mood, sound off, or the hub gone a minute: everything stops', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [], cues: {} });
    await w.tick();
    const rain = playing(w, 'rain.ogg')[0];
    w.answer = Object.assign(w.answer, { id: '', since: 0, play: null, events: [] });
    await w.tick();
    assert.ok(rain.stopped);
    assert.strictEqual(w.timers.length, 0, 'the thunder clock is gone');
    assert.strictEqual(w.player.state(), 'idle');
    rain.end();
    assert.strictEqual(w.procs.length, 1, 'a stopped loop never starts again');
    // Set again (a new since): plays again.
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 20, play: STORM, events: [] });
    await w.tick();
    assert.strictEqual(playing(w, 'rain.ogg').length, 1);
    w.down = true;
    w.clock += 30000;
    await w.tick();
    assert.strictEqual(playing(w, 'rain.ogg').length, 1, 'a short gap keeps playing');
    w.clock += 31000;
    await w.tick();
    assert.strictEqual(playing(w, 'rain.ogg').length, 0);
    assert.ok(w.logs.indexOf('mood sounds: the hub is not answering, stopped') >= 0);
  });

  await check('a song plays once and the player goes quiet; the lights are the hub\'s business', async () => {
    const w = world({ have: ['carol.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'carol-of-the-bells', since: 3, play: SONG, events: [] });
    await w.tick();
    assert.strictEqual(playing(w, 'carol.ogg').length, 1);
    playing(w, 'carol.ogg')[0].end();
    await w.tick();
    assert.strictEqual(w.procs.length, 1, 'not played again');
    assert.strictEqual(w.player.state(), 'idle');
  });

  await check('a file not in the bucket: missing, tried again after 5 minutes; no speaker: waits', async () => {
    const w = world({ bucket: [] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.strictEqual(w.player.state(), 'missing');
    assert.strictEqual(w.procs.length, 0);
    await w.tick();
    assert.ok(w.reports.indexOf('missing') >= 0, 'reported on the next round');
    assert.strictEqual(w.fetched.length, 1, 'not again at once');
    w.bucket.add('rain.ogg');
    w.bucket.add('thunder.ogg');
    w.clock += 5 * 60 * 1000 + 1;
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing');
    const w2 = world({ have: ['rain.ogg', 'thunder.ogg'], speaker: 'none' });
    w2.answer = Object.assign(w2.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w2.tick();
    assert.strictEqual(w2.player.state(), 'nospeaker');
    assert.strictEqual(w2.procs.length, 0);
    w2.speaker = 'ok';
    w2.clock += 31000;
    await w2.tick();
    assert.strictEqual(w2.player.state(), 'playing');
  });

  await check('crossfade: the loop is shorter by the fade and its end runs straight into its start', async () => {
    const frames = 3000;
    const pcm = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) { const v = Math.round(10000 * Math.sin(i / 20)); pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(-v, i * 4 + 2); }
    const out = SP.crossfade(pcm, 600);
    assert.strictEqual(out.length, (frames - 600) * 4);
    assert.ok(out.subarray(600 * 4).equals(pcm.subarray(600 * 4, (frames - 600) * 4)), 'the middle is untouched');
    const jump = Math.abs(out.readInt16LE(0) - out.readInt16LE(out.length - 4));
    assert.ok(jump <= 600, 'seam ' + jump);
    assert.strictEqual(SP.crossfade(Buffer.alloc(10), 600).length, 8, 'too short to fade');
  });

  // A pretend pw-play for pwLoop: records its arguments and what it is fed.
  function fakeLoopWorld() {
    const EventEmitter = require('events');
    const w = { t: 1000, spawned: [], plain: [], logs: [] };
    w.spawn = (cmd, args) => {
      const p = new EventEmitter();
      p.cmd = cmd;
      p.args = args;
      p.fed = [];
      p.stdin = new EventEmitter();
      p.stdin.write = (b) => { p.fed.push(Buffer.from(b)); return p.fed.length < 3; };
      p.kill = () => {};
      w.spawned.push(p);
      return p;
    };
    w.fallback = (file, vol) => {
      const h = { file, vol, exit: null, stopped: false };
      w.plain.push(h);
      return { stop: () => { h.stopped = true; }, onExit: (fn) => { h.exit = fn; } };
    };
    const pcm = Buffer.alloc(48000 * 4 * 2);
    w.loop = SP.pwLoop((l) => w.logs.push(l), w.fallback, { spawn: w.spawn, decode: () => Promise.resolve(pcm), now: () => w.t });
    return w;
  }

  await check('gapless loop: pw-play gets a WAV stream on stdin, never --raw (Debian 12 pw-play has no --raw)', async () => {
    const w = fakeLoopWorld();
    w.loop('/c/rain.ogg', 0.5);
    await flush();
    assert.strictEqual(w.spawned.length, 1);
    const p = w.spawned[0];
    assert.strictEqual(p.cmd, 'pw-play');
    assert.deepStrictEqual(p.args, ['--volume', '0.5', '-']);
    assert.ok(p.args.every((a) => !/^--(raw|rate|channels|format)/.test(a)), 'only options every pw-play knows');
    const h = p.fed[0];
    assert.strictEqual(h.length, 44);
    assert.strictEqual(h.toString('ascii', 0, 4), 'RIFF');
    assert.strictEqual(h.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.strictEqual(h.readUInt16LE(20), 1, 'PCM');
    assert.strictEqual(h.readUInt16LE(22), 2, 'stereo');
    assert.strictEqual(h.readUInt32LE(24), 48000);
    assert.strictEqual(h.readUInt16LE(34), 16);
    assert.strictEqual(h.toString('ascii', 36, 40), 'data');
    assert.ok(p.fed.length >= 2 && p.fed[1].length > 0, 'sound follows the header');
  });

  await check('gapless loop: a pw-play that dies at once (unknown option) hands over to plain playback, and later loops go plain', async () => {
    const w = fakeLoopWorld();
    let exits = 0;
    const h = w.loop('/c/rain.ogg', 0.5);
    h.onExit(() => { exits++; });
    await flush();
    w.t += 20;
    w.spawned[0].emit('exit', 255);
    assert.strictEqual(w.plain.length, 1, 'plain playback took over');
    assert.strictEqual(w.plain[0].file, '/c/rain.ogg');
    assert.strictEqual(w.plain[0].vol, 0.5);
    assert.strictEqual(exits, 0, 'the sound did not stop');
    assert.strictEqual(h.startedAt(), w.t, 'startedAt is when the plain play began');
    assert.deepStrictEqual(w.logs, ['mood sounds: no gapless loop (pw-play stopped at once), using plain playback']);
    w.t += 200000;
    w.plain[0].exit();
    assert.strictEqual(exits, 1, 'the plain play ending ends the loop');
    w.loop('/c/rain.ogg', 0.5);
    await flush();
    assert.strictEqual(w.spawned.length, 1, 'no second gapless try');
    assert.strictEqual(w.plain.length, 2);
    assert.strictEqual(w.logs.length, 1, 'said once');
  });

  await check('gapless loop: when the plain play dies as fast too (PipeWire not ready), the next loop tries gapless again', async () => {
    const w = fakeLoopWorld();
    w.loop('/c/rain.ogg', 0.5);
    await flush();
    w.spawned[0].emit('exit', 1);
    assert.strictEqual(w.plain.length, 1);
    w.t += 10;
    w.plain[0].exit();
    w.loop('/c/rain.ogg', 0.5);
    await flush();
    assert.strictEqual(w.spawned.length, 2, 'gapless again');
  });

  await check('gapless loop: a pw-play that ends after playing a while just ends (no plain playback), and the next loop is gapless again', async () => {
    const w = fakeLoopWorld();
    let exits = 0;
    const h = w.loop('/c/rain.ogg', 0.5);
    h.onExit(() => { exits++; });
    await flush();
    w.t += 60000;
    w.spawned[0].emit('exit', 1);
    assert.strictEqual(exits, 1);
    assert.strictEqual(w.plain.length, 0);
    w.loop('/c/rain.ogg', 0.5);
    await flush();
    assert.strictEqual(w.spawned.length, 2);
    const s = w.loop('/c/rain.ogg', 0.5);
    await flush();
    s.stop();
    w.spawned[2].emit('exit', null);
    assert.strictEqual(w.plain.length, 0, 'a stop is not a failure');
  });

  await check('gapless loop: the WAV stream it sends is one ffprobe reads as 48 kHz stereo 16-bit', async () => {
    const cp = require('child_process');
    const pcm = Buffer.alloc(48000 * 4);
    const r = cp.spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'csv=p=0', '-'], { input: Buffer.concat([SP.wavHeader(), pcm]) });
    if (r.error && r.error.code === 'ENOENT') { console.log('     (no ffprobe here, skipped)'); return; }
    assert.strictEqual(String(r.stdout).trim(), 'pcm_s16le,48000,2');
  });

  await check('the loop uses playLoop (one process, never respawned) when the player has one; hits use play', async () => {
    const w = world({ bucket: ['rain.ogg', 'thunder.ogg'], gapless: true });
    w.answer = Object.assign(w.answer, { id: 'rainforest-storm', since: 5, play: STORM, events: ['thunder'], cues: { thunder: 4 } });
    await w.tick();
    const rain = playing(w, 'rain.ogg');
    assert.strictEqual(rain.length, 1);
    assert.strictEqual(rain[0].loop, true);
    w.answer.cues.thunder = 5;
    await w.tick();
    assert.strictEqual(playing(w, 'thunder.ogg')[0].loop, false);
    w.clock += 400000;
    await w.tick();
    assert.strictEqual(w.procs.filter((p) => p.file === '/cache/rain.ogg').length, 1, 'no second pass');
    w.answer = Object.assign(w.answer, { id: '', since: 0, play: null, events: [] });
    await w.tick();
    assert.ok(w.procs.every((p) => p.stopped), 'a new mood stops the loop and the thunder');
  });

  await check('a loop that keeps stopping at once: failed after 3 tries, until the next mood', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    for (let i = 0; i < 3; i++) {
      const p = w.procs.filter((x) => x.file === '/cache/rain.ogg').pop();
      p.end();
      const t = w.timers.filter((x) => x.ms === 150)[0];
      if (t) { w.timers.splice(w.timers.indexOf(t), 1); t.fn(); }
    }
    assert.strictEqual(w.player.state(), 'failed');
    assert.strictEqual(w.procs.filter((x) => x.file === '/cache/rain.ogg').length, 3);
  });

  await check('reports: on each change and every 30 s, never more', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    await w.tick();
    await w.tick();
    assert.deepStrictEqual(w.reports, ['idle']);
    w.clock += 30001;
    await w.tick();
    assert.deepStrictEqual(w.reports, ['idle', 'idle']);
  });

  await check('the file store: plain names only, written whole, missing when the bucket has none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-snd-'));
    const objs = { 'files/mood-sounds/rain.ogg': Buffer.from('OggS-test') };
    const st = SP.fileStore(dir, { get: async (k) => objs[k] || null });
    assert.strictEqual(st.have('rain.ogg'), false);
    assert.strictEqual(await st.fetch('files/mood-sounds/', 'rain.ogg'), 'ok');
    assert.strictEqual(st.have('rain.ogg'), true);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'rain.ogg'), 'utf8'), 'OggS-test');
    assert.strictEqual(await st.fetch('files/mood-sounds/', 'nope.ogg'), 'missing');
    assert.strictEqual(await st.fetch('files/mood-sounds/', '../x.ogg'), 'failed');
    assert.strictEqual(await st.fetch('https://evil/', 'rain.ogg'), 'failed');
    assert.strictEqual(await SP.fileStore(dir, null).fetch('files/mood-sounds/', 'x.ogg'), 'missing');
    assert.deepStrictEqual(fs.readdirSync(dir), ['rain.ogg'], 'no temp file left');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check('logs: fixed words and counts only, never a file name', async () => {
    const w = world({ bucket: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.ok(w.logs.length > 0);
    w.logs.forEach((l) => {
      assert.match(l, /^mood sounds: /);
      assert.ok(!/\.ogg|rain|thunder|storm/i.test(l), l);
    });
  });

  await check('sound off then on again before the first start finishes: one rain loop, not two', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    let r1; w.speakerP = new Promise((r) => { r1 = r; });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    w.answer.play = null; await w.tick();
    let r2; w.speakerP = new Promise((r) => { r2 = r; });
    w.answer.play = STORM; await w.tick();
    r1('ok'); await flush(); await flush();
    r2('ok'); await flush(); await flush();
    assert.strictEqual(playing(w, 'rain.ogg').length, 1);
    assert.strictEqual(w.player.state(), 'playing');
  });

  await check('the loop gives up after quick exits: the thunder clock stops too', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.ok(w.timers.some((t) => t.ms >= 10000), 'a thunder timer runs');
    for (let i = 0; i < 3; i++) {
      w.live().filter((p) => p.file === '/cache/rain.ogg').forEach((p) => { p.ended = true; p.end(); });
      const re = w.timers.filter((t) => t.ms < 1000)[0];
      if (re) { w.timers.splice(w.timers.indexOf(re), 1); re.fn(); }
    }
    assert.strictEqual(w.player.state(), 'failed');
    assert.strictEqual(w.timers.length, 0, 'no thunder timer left: ' + w.timers.map((t) => t.ms).join(','));
    assert.strictEqual(w.live().length, 0);
  });

  await check('a failed copy from the bucket is tried again 5 minutes later', async () => {
    const w = world({ bucket: ['rain.ogg', 'thunder.ogg'] });
    w.failNext = true;
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.strictEqual(w.player.state(), 'failed');
    await w.tick();
    assert.strictEqual(w.player.state(), 'failed', 'no retry straight away');
    w.clock += 5 * 60 * 1000 + 1;
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing');
    assert.strictEqual(playing(w, 'rain.ogg').length, 1);
  });

  await check('speaker switched off while playing: the sound stops; a loop returns with the speaker, a song does not', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg', 'carol.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing');
    w.clock += 3000;
    await w.tick(); // a check with the speaker there
    w.speaker = 'none';
    w.clock += 1000;
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing', 'checked only every few seconds');
    w.clock += 2000;
    await w.tick(); // first "no speaker": looked at again in a second
    assert.strictEqual(w.player.state(), 'playing', 'one bad answer is not enough');
    w.clock += 1000;
    await w.tick();
    assert.strictEqual(w.player.state(), 'nospeaker');
    assert.strictEqual(w.live().length, 0, 'everything stopped');
    assert.strictEqual(w.timers.length, 0, 'no thunder scheduled');
    w.speaker = 'ok';
    w.clock += 31000;
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing');
    assert.strictEqual(playing(w, 'rain.ogg').length, 1);
    const w2 = world({ have: ['carol.ogg'] });
    w2.answer = Object.assign(w2.answer, { id: 'carol', since: 3, play: SONG, events: [] });
    await w2.tick();
    w2.speaker = 'none';
    w2.clock += 4000;
    await w2.tick();
    w2.clock += 1000;
    await w2.tick();
    assert.strictEqual(w2.player.state(), 'nospeaker');
    assert.strictEqual(w2.live().length, 0);
    w2.speaker = 'ok';
    w2.clock += 5 * 60 * 1000;
    await w2.tick();
    assert.strictEqual(w2.player.state(), 'nospeaker', 'the song does not start over');
    assert.strictEqual(w2.live().length, 0);
  });

  await check('bluetooth disconnect line: stops only the sound at once; a loop returns, a song does not', async () => {
    const w = world({ have: ['rain.ogg', 'thunder.ogg', 'carol.ogg'] });
    w.answer = Object.assign(w.answer, { id: 'thunderstorm', since: 9, play: STORM, events: [] });
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing');
    assert.strictEqual(w.player.speakerGone(), true);
    assert.strictEqual(w.player.state(), 'nospeaker');
    assert.strictEqual(w.live().length, 0);
    assert.strictEqual(w.timers.length, 0);
    assert.strictEqual(w.player.speakerGone(), false, 'nothing playing: nothing to stop');
    w.clock += 31000;
    await w.tick();
    assert.strictEqual(w.player.state(), 'playing', 'the loop returns with the speaker');
    const w2 = world({ have: ['carol.ogg'] });
    w2.answer = Object.assign(w2.answer, { id: 'carol', since: 3, play: SONG, events: [] });
    await w2.tick();
    assert.strictEqual(w2.player.speakerGone(), true);
    w2.clock += 5 * 60 * 1000;
    await w2.tick();
    assert.strictEqual(w2.player.state(), 'nospeaker', 'the song does not start over');
  });

  await check('btWatcher: only a still-disconnected audio sink counts; a flap, a phone or a failed check do not', async () => {
    const EventEmitter = require('events');
    const run = (infoOut, infoErr, line, sinkOut) => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stdin = new EventEmitter();
      proc.kill = () => {};
      const later = [];
      let gone = 0;
      const w = SP.btWatcher(() => { gone += 1; }, {
        spawn: () => proc,
        execFile: (cmd, args, opt, cb) => { if (cmd === 'wpctl') { cb(null, sinkOut === undefined ? 'node.name = "bluez_output.AA_BB_CC_DD_EE_FF.1"' : sinkOut); return; } assert.strictEqual(args[0], 'info'); cb(infoErr, infoOut); },
        setTimeout: (fn, ms) => { later.push({ fn, ms }); },
        log: () => {}
      });
      proc.stdout.emit('data', Buffer.from(line));
      return { later, gone: () => gone, w, proc };
    };
    const SINK = 'Device AA:BB:CC:DD:EE:FF\n\tConnected: no\n\tUUID: Audio Sink  (0000110b-0000-1000-8000-00805f9b34fb)\n';
    const LINE = '\x1b[0;93m[CHG]\x1b[0m Device AA:BB:CC:DD:EE:FF Connected: no\r\n';
    let r = run(SINK, null, LINE);
    assert.strictEqual(r.later.length, 1);
    assert.strictEqual(r.later[0].ms, 1000, 'a second of grace');
    assert.strictEqual(r.gone(), 0, 'not before the grace');
    r.later[0].fn();
    assert.strictEqual(r.gone(), 1);
    r.w.stop();
    r = run(SINK.replace('Connected: no', 'Connected: yes'), null, LINE);
    r.later[0].fn();
    assert.strictEqual(r.gone(), 0, 'link flapped back');
    r = run('Device X\n\tConnected: no\n\tUUID: Handsfree\n', null, LINE);
    r.later[0].fn();
    assert.strictEqual(r.gone(), 0, 'not an audio sink');
    r = run(SINK, null, LINE, 'node.name = "alsa_output.hdmi"');
    r.later[0].fn();
    assert.strictEqual(r.gone(), 0, 'another output is the default: not this speaker');
    r = run('', new Error('x'), LINE);
    r.later[0].fn();
    assert.strictEqual(r.gone(), 0, 'unsure: left to the slow check');
    r = run(SINK, null, '[CHG] Device AA:BB:CC:DD:EE:FF Connected: yes\n[CHG] Device AA:BB:CC:DD:EE:FF RSSI: -50\n');
    assert.strictEqual(r.later.length, 0, 'other lines are ignored');
    // a line split across two reads
    r = run(SINK, null, '[CHG] Device AA:BB:CC:DD:EE:FF Conn');
    assert.strictEqual(r.later.length, 0);
    r.proc.stdout.emit('data', Buffer.from('ected: no\n'));
    assert.strictEqual(r.later.length, 1);
    // respawn after it exits
    r = run(SINK, null, '');
    r.proc.emit('error', Object.assign(new Error('x'), { code: 'EACCES' }));
    r.proc.emit('exit');
    assert.strictEqual(r.later.length, 1, 'error and exit together respawn once');
    assert.strictEqual(r.later[0].ms, 5000);
  });

  await check('speakerReporter: tells the hub on a change, repeats every 30 s, wpctl "none" twice in a row, retries a failed send', async () => {
    let t = 1000;
    let sp = 'ok';
    let fail = false;
    const sent = [];
    const logs = [];
    const r = SP.speakerReporter({
      now: () => t,
      speaker: () => Promise.resolve(sp),
      send: (st) => { sent.push(st); return fail ? Promise.reject(new Error('hub down')) : Promise.resolve(); },
      log: (l) => logs.push(l)
    });
    await r.check();
    assert.deepStrictEqual(sent, ['ok'], 'the first answer is sent');
    await r.check();
    assert.deepStrictEqual(sent, ['ok'], 'no change: nothing sent');
    sp = 'none';
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok'], 'one "none" (a slow wpctl) is not enough');
    sp = 'ok';
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok']);
    sp = 'none';
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok'], 'the count starts over after an "ok"');
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok', 'gone']);
    t += 5000;
    await r.check();
    assert.strictEqual(sent.length, 2, '"gone" is not sent every check');
    t += 30000;
    await r.check();
    assert.deepStrictEqual(sent.slice(2), ['gone'], '"gone" again after 30 s');
    sp = 'unknown';
    t += 60000;
    await r.check();
    assert.strictEqual(sent.length, 3, 'no wpctl: says nothing');
    sp = 'ok';
    t += 30000;
    await r.check();
    assert.deepStrictEqual(sent.slice(3), ['ok']);
    t += 30000;
    await r.check();
    assert.deepStrictEqual(sent.slice(3), ['ok', 'ok'], '"ok" is repeated too, for a restarted hub');
    sent.splice(3);
    sp = 'none';
    await r.check();
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent.slice(3), ['gone']);
    sent.splice(3);
    sp = 'ok';
    fail = true;
    await r.check();
    assert.deepStrictEqual(sent.slice(3), ['ok']);
    assert.strictEqual(r.told(), '', 'a failed send is forgotten');
    fail = false;
    t += 5000;
    await r.check();
    assert.deepStrictEqual(sent.slice(4), ['ok'], 'tried again');
    const off = 'mood sounds: told the hub the speaker is off';
    const back = 'mood sounds: told the hub the speaker is back';
    assert.deepStrictEqual(logs, [off, back, off, back], 'only changes are logged');
  });

  await check('speakerReporter: the Bluetooth line says gone at once; PipeWire\'s late "still there" is not believed for 20 s', async () => {
    let t = 1000;
    const sent = [];
    const r = SP.speakerReporter({ now: () => t, speaker: () => Promise.resolve('ok'), send: (st) => { sent.push(st); return Promise.resolve(); } });
    await r.check();
    await r.gone();
    assert.deepStrictEqual(sent, ['ok', 'gone']);
    t += 10000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok', 'gone'], 'the speaker is still the default output for a while: not "back"');
    t += 11000;
    await r.check();
    assert.deepStrictEqual(sent, ['ok', 'gone', 'ok'], 'back once the hold is over and the speaker is really there');
  });

  await check('speakerReporter: a Bluetooth "gone" during a slow check is not undone by that check', async () => {
    let t = 1000;
    const sent = [];
    let answer = null;
    const r = SP.speakerReporter({
      now: () => t,
      speaker: () => new Promise((res) => { answer = res; }),
      send: (st) => { sent.push(st); return Promise.resolve(); }
    });
    const c = r.check();
    await r.gone();
    answer('ok');
    await c;
    assert.deepStrictEqual(sent, ['gone']);
  });

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
