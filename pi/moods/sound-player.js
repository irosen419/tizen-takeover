#!/usr/bin/env node
/*
 * The mood sound player: plays a mood's sound on the Pi's speaker when the
 * mood was started "with sound" (the right half of a split mood button in
 * Home Assistant, the sound switch on the TV and phone, ./hub moods set
 * <id> --sound). The sounds are listed in pi/moods/sounds.json.
 *
 * Runs on the Pi itself, not in Docker (it needs the Pi's audio), as the
 * systemd user unit mood-sounds (pi/moods/mood-sounds.service), like the
 * music lights engine. Once a second it asks the hub over 127.0.0.1 what to
 * play (GET /api/moods/sound) and tells it what it does (POST
 * /api/moods/sound/report). It never touches the audio services.
 *
 *   loop   played again and again while the mood is on, with no gap: one
 *          long-running pw-play is fed raw sound whose end fades into its
 *          start (ffmpeg decodes the file once per start). Without ffmpeg it
 *          falls back to one pw-play per pass, with a short gap
 *   once   played one time (a song); the mood's lights stay on after it
 *   hits   short sounds over the loop: one for each of the mood's own events
 *          (Rainforest storm's thunder: the bulbs dim, the thunder follows),
 *          or at random times for a mood without that event (Thunderstorm,
 *          whose own sound-reactive bursts then follow the board's mic)
 *   Another mood, Mood off, Wall off or sound off: stops within a second.
 *   The speaker switched off: stops about a second later (bluetoothctl's
 *   disconnect line, double-checked), or within a few seconds by the slow check.
 *   The hub not answering for a minute: stops.
 *
 * It also tells the hub when the speaker goes or comes back (POST
 * /api/speaker), sound playing or not: the hub then pauses Spotify on Home
 * Hub and switches music lights off. Gone = the Bluetooth disconnect line
 * above, or PipeWire's default output turning into its dummy one (checked
 * every 5 s, twice in a row). Back is only said once the dummy output is gone again, and not
 * in the first 20 s after a disconnect line (PipeWire is that slow to drop
 * the speaker). Nothing resumes when it is back.
 *
 * Files: copied once from the private mailbox bucket (HUB_MAILBOX_* in
 * pi/.env, the folder in sounds.json's prefix) into
 * ~/.cache/home-hub/mood-sounds/ (MOOD_SOUNDS_DIR to change it). A file not
 * in the bucket: the report says "missing" and it tries again in 5 minutes.
 *
 * Settings (pi/.env, next to this folder): HUB_TOKEN, HUB_PORT (the hub);
 * HUB_MAILBOX_ENDPOINT, HUB_MAILBOX_BUCKET, HUB_MAILBOX_ACCESS_KEY_ID,
 * HUB_MAILBOX_SECRET_ACCESS_KEY (the files); MOOD_SOUNDS_DIR (optional).
 *
 *   node pi/moods/sound-player.js           run (what the unit does)
 *   node pi/moods/sound-player.js --check   say what is set up, then exit
 *
 * Logs a few plain lines with fixed words and counts only: never a file
 * name, a song, an address or a key. Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const childProcess = require('child_process');

const ENV_FILE = path.join(__dirname, '..', '.env');
const ASK_EVERY_MS = 1000;
const REPORT_EVERY_MS = 30 * 1000;
const HUB_LOST_MS = 60 * 1000;
const MISSING_RETRY_MS = 5 * 60 * 1000;
const RESPAWN_MS = 150;
const FAST_EXIT_MS = 2000;      // a loop that ends sooner than this...
const FAST_EXITS_MAX = 3;       // ...this many times in a row: failed (until the next mood)
const SPEAKER_RECHECK_MS = 30 * 1000;
const SPEAKER_WATCH_MS = 3 * 1000; // while playing: is the speaker still there?
const BT_GRACE_MS = 1000;       // a Bluetooth "disconnected" must still be true this much later
const BT_RESPAWN_MS = 5000;
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const SPEAKER_TELL_EVERY_MS = 5 * 1000;   // how often the hub hears about the speaker...
const SPEAKER_AGAIN_MS = 30 * 1000;      // ...and hears it again this often (the hub forgets a "gone" after 90 s)
const SPEAKER_HOLD_MS = 20 * 1000;        // after the disconnect line, wpctl's "still there" is not believed

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

/*
 * The player, with the outside world passed in so tests can drive it:
 *   o.ask()            -> Promise<the GET /api/moods/sound answer>
 *   o.report(state)    -> Promise (POST /api/moods/sound/report)
 *   o.files            { have(name) -> bool, fetch(prefix, name) -> Promise<'ok' | 'missing'> , path(name) }
 *   o.play(file, vol)  -> { stop(), onExit(fn) }  (pw-play)
 *   o.playLoop(file, vol) -> the same, for a gapless loop (default: o.play)
 *   o.speaker()        -> Promise<'ok' | 'none' | 'unknown'>
 *   o.now(), o.timers { setTimeout, clearTimeout }, o.rng(), o.log(line)
 * tick() does one round (the unit calls it once a second); stopAll() at exit.
 */
function createPlayer(o) {
  const now = o.now || Date.now;
  const timers = o.timers || { setTimeout, clearTimeout };
  const rng = o.rng || Math.random;
  const log = o.log || (() => {});
  let key = '';          // what plays now: mood id + since + sound id. A player restart
                         // starts the sound again (a `once` song too: none is set yet)
  let gen = 0;           // bumped by every stop, so old callbacks do nothing
  let state = 'idle';
  let reported = '';
  let reportedAt = 0;
  let lastOkAt = now();
  let loopProc = null;
  let hitProc = null;
  let onceProc = null;
  let hitTimer = null;
  let cueBase = null;    // cues[cue] when the sound started
  let fastExits = 0;
  let retryAt = 0;       // missing files or no speaker: try again from then
  let busy = false;
  let watchedAt = 0;
  let goneOnce = false;  // the last watch check found no speaker
  let lastLoop = false;  // the sound now playing is a loop (it returns with the speaker)

  function setState(s) {
    if (s === state) return;
    state = s;
    if (s === 'playing') log('mood sounds: playing');
    else if (s === 'missing') log('mood sounds: a file is not in the bucket yet');
    else if (s === 'nospeaker') log('mood sounds: no speaker connected, waiting');
    else if (s === 'failed') log('mood sounds: the player keeps stopping, given up until the next mood');
  }

  function stopAll() {
    gen += 1;
    [loopProc, hitProc, onceProc].forEach((p) => { if (p) { try { p.stop(); } catch (e) { /* gone */ } } });
    loopProc = null;
    hitProc = null;
    onceProc = null;
    if (hitTimer) { timers.clearTimeout(hitTimer); hitTimer = null; }
    cueBase = null;
    fastExits = 0;
  }

  function startLoop(snd, g) {
    const started = now();
    const p = (o.playLoop || o.play)(o.files.path(snd.loop.file), snd.loop.volume);
    loopProc = p;
    p.onExit(() => {
      if (g !== gen || loopProc !== p) return;
      loopProc = null;
      // A gapless loop reports when pw-play really began, so decoding time
      // does not hide a pw-play that dies at once.
      const began = p.startedAt && p.startedAt() ? p.startedAt() : started;
      fastExits = now() - began < FAST_EXIT_MS ? fastExits + 1 : 0;
      // Given up: stop the hits too, so thunder never plays over silence.
      if (fastExits >= FAST_EXITS_MAX) { stopAll(); setState('failed'); return; }
      const h = timers.setTimeout(() => { if (g === gen) startLoop(snd, g); }, RESPAWN_MS);
      if (h && h.unref) h.unref();
    });
  }

  function playHit(snd, g) {
    if (g !== gen || hitProc) return; // one at a time
    const list = snd.hits.files;
    const f = list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
    const p = o.play(o.files.path(f), snd.hits.volume);
    hitProc = p;
    p.onExit(() => { if (hitProc === p) hitProc = null; });
  }

  function scheduleHit(snd, g) {
    const e = snd.hits.every;
    const ms = Math.round((e[0] + rng() * (e[1] - e[0])) * 1000);
    hitTimer = timers.setTimeout(() => {
      hitTimer = null;
      if (g !== gen) return;
      playHit(snd, g);
      scheduleHit(snd, g);
    }, ms);
    if (hitTimer && hitTimer.unref) hitTimer.unref();
  }

  // The hits follow the mood's event when it has one, else the random clock.
  const followsCue = (snd, ans) => !!(snd.hits && snd.hits.cue && (ans.events || []).indexOf(snd.hits.cue) >= 0);

  function start(snd, ans) {
    const g = gen;
    lastLoop = !!snd.loop;
    if (snd.loop) startLoop(snd, g);
    if (snd.once) {
      const p = o.play(o.files.path(snd.once.file), snd.once.volume);
      onceProc = p;
      p.onExit(() => { if (onceProc === p) { onceProc = null; if (g === gen) setState('idle'); } });
    }
    if (snd.hits) {
      if (followsCue(snd, ans)) cueBase = (ans.cues && ans.cues[snd.hits.cue]) || 0;
      else if (snd.hits.every) scheduleHit(snd, g);
    }
    setState('playing');
  }

  // A sound turned off and on again quickly keeps its key, so each prepare
  // also checks gen: stopAll bumps it, and an older prepare then does nothing.
  async function prepare(snd, ans, k) {
    const g = gen;
    const stale = () => k !== key || g !== gen;
    const sp = await o.speaker().catch(() => 'unknown');
    if (stale()) return;
    if (sp === 'none') { setState('nospeaker'); retryAt = now() + SPEAKER_RECHECK_MS; return; }
    const need = filesOf(snd).filter((f) => !o.files.have(f));
    if (need.length) {
      setState('loading');
      for (let i = 0; i < need.length; i++) {
        let r = 'missing';
        try { r = await o.files.fetch(ans.prefix, need[i]); } catch (e) { r = 'failed'; }
        if (stale()) return;
        if (r !== 'ok') {
          setState(r === 'missing' ? 'missing' : 'failed');
          retryAt = now() + MISSING_RETRY_MS;
          return;
        }
      }
      log('mood sounds: ' + need.length + (need.length === 1 ? ' file' : ' files') + ' copied');
      if (stale()) return;
    }
    start(snd, ans);
  }

  function maybeReport() {
    if (state === reported && now() - reportedAt < REPORT_EVERY_MS) return;
    reported = state;
    reportedAt = now();
    Promise.resolve().then(() => o.report(state)).catch(() => { reportedAt = 0; });
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      let ans = null;
      try { ans = await o.ask(); } catch (e) { ans = null; }
      if (!isObj(ans) || ans.ok !== true) {
        if (now() - lastOkAt > HUB_LOST_MS && key) {
          log('mood sounds: the hub is not answering, stopped');
          stopAll();
          key = '';
          setState('idle');
        }
        return;
      }
      lastOkAt = now();
      const snd = isObj(ans.play) ? ans.play : null;
      const k = snd ? ans.id + '|' + ans.since + '|' + snd.id : '';
      let changed = false;
      if (k !== key) {
        changed = true;
        goneOnce = false;
        stopAll();
        key = k;
        retryAt = 0;
        if (!snd) { setState('idle'); maybeReport(); return; }
        prepare(snd, ans, k).catch(() => { if (k === key) setState('failed'); });
      } else if (snd && (state === 'missing' || state === 'nospeaker' || state === 'failed') && retryAt && now() >= retryAt) {
        // retryAt is set only by a missing file, a failed copy or no speaker,
        // never by the loop giving up, so that one waits for the next mood.
        retryAt = 0;
        prepare(snd, ans, k).catch(() => { if (k === key) setState('failed'); });
      } else if (snd && state === 'playing' && cueBase !== null && followsCue(snd, ans)) {
        const n = (ans.cues && ans.cues[snd.hits.cue]) || 0;
        if (n > cueBase) playHit(snd, gen); // one hit, even for several events at once
        cueBase = n; // a hub restart counts from 0 again: that is a new base, not a hit
      }
      if (snd && !changed && k === key && state === 'playing' && now() - watchedAt >= SPEAKER_WATCH_MS) {
        watchedAt = now();
        // The speaker was switched off or dropped: PipeWire falls back to its
        // dummy output and the sound would play into nothing. Stop it. A loop
        // starts again when the speaker returns (the mood is still on); a song
        // does not start over.
        const g = gen;
        const sp = await o.speaker().catch(() => 'unknown');
        if (sp !== 'none') goneOnce = false;
        else if (g === gen && k === key && state === 'playing' && !goneOnce) {
          // One bad answer (wpctl slow, PipeWire restarting) is not enough:
          // look again in a second.
          goneOnce = true;
          watchedAt = now() - SPEAKER_WATCH_MS + 1000;
        } else if (g === gen && k === key && state === 'playing') {
          goneOnce = false;
          stopAll();
          setState('nospeaker');
          retryAt = snd.loop ? now() + SPEAKER_RECHECK_MS : 0;
        }
      }
      maybeReport();
    } finally {
      busy = false;
    }
  }

  // The Bluetooth link told us the speaker is gone (btWatcher, about a second
  // after the switch-off; PipeWire keeps the default output for ~10 s). Stops
  // only the sound, the same as the slow check does. The mood's lights and
  // state are not this player's: it never touches them.
  function speakerGone() {
    if (state !== 'playing') return false;
    stopAll();
    goneOnce = false;
    setState('nospeaker');
    retryAt = lastLoop ? now() + SPEAKER_RECHECK_MS : 0;
    return true;
  }

  return { tick, stopAll, speakerGone, state: () => state, key: () => key };
}

/*
 * Tells the hub whether the speaker is there (POST /api/speaker):
 *   o.speaker()  -> Promise<'ok' | 'none' | 'unknown'> (speakerCheck)
 *   o.send(state) -> Promise ('gone' | 'ok')
 *   o.now(), o.log(line)
 * check() runs every few seconds; gone() when the Bluetooth link dropped.
 * A change is sent at once, and the same again every 30 s (a restarted hub
 * learns it soon); a failed send is tried again on the next check. wpctl's
 * "no speaker" counts only twice in a row (one slow or failed wpctl call
 * must not pause a song); the Bluetooth line counts at once. 'unknown' (no
 * wpctl) says nothing.
 */
function speakerReporter(o) {
  const now = o.now || Date.now;
  const log = o.log || (() => {});
  let told = '';        // what the hub last heard ('' = nothing yet, or the send failed)
  let toldAt = 0;
  let holdUntil = 0;
  let busy = false;
  let noneOnce = false;  // the last wpctl check said "no speaker"

  function tell(st) {
    if (st === told && now() - toldAt < SPEAKER_AGAIN_MS) return Promise.resolve(false);
    const was = told;
    told = st;
    toldAt = now();
    if (st !== was && was) log('mood sounds: told the hub the speaker is ' + (st === 'gone' ? 'off' : 'back'));
    return Promise.resolve().then(() => o.send(st)).then(() => true, () => {
      if (told === st) told = ''; // try again next time
      return false;
    });
  }

  async function check() {
    if (busy) return false;
    busy = true;
    try {
      const sp = await o.speaker().catch(() => 'unknown');
      if (sp === 'unknown') return false;
      if (sp === 'none' && told !== 'gone' && !noneOnce) { noneOnce = true; return false; }
      noneOnce = sp === 'none';
      if (sp === 'ok' && now() < holdUntil) return false;
      return await tell(sp === 'none' ? 'gone' : 'ok');
    } finally {
      busy = false;
    }
  }

  function gone() {
    holdUntil = now() + SPEAKER_HOLD_MS;
    return tell('gone');
  }

  return { check, gone, told: () => told };
}

function filesOf(s) {
  const out = [];
  if (s.loop) out.push(s.loop.file);
  if (s.once) out.push(s.once.file);
  if (s.hits) s.hits.files.forEach((f) => { if (out.indexOf(f) < 0) out.push(f); });
  return out;
}

/* ---------- the real world ---------- */

function parseEnv(text) {
  const out = {};
  String(text || '').split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t || t[0] === '#') return;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(t);
    if (!m) return;
    let v = m[2];
    if ((v[0] === '"' || v[0] === "'") && v.length >= 2 && v[v.length - 1] === v[0]) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  });
  return out;
}

function readEnv(file) {
  let env = {};
  try { env = parseEnv(fs.readFileSync(file || ENV_FILE, 'utf8')); } catch (e) { /* no .env */ }
  ['HUB_TOKEN', 'HUB_PORT', 'HUB_MAILBOX_ENDPOINT', 'HUB_MAILBOX_BUCKET', 'HUB_MAILBOX_ACCESS_KEY_ID', 'HUB_MAILBOX_SECRET_ACCESS_KEY', 'MOOD_SOUNDS_DIR']
    .forEach((k) => { if (process.env[k]) env[k] = process.env[k]; });
  return env;
}

function hubCall(env, method, route, body) {
  const port = parseInt(env.HUB_PORT, 10) || 8097;
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const headers = { Authorization: 'Bearer ' + env.HUB_TOKEN };
  if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: route, timeout: 3000, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error('hub answered ' + res.statusCode)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('hub answer unreadable')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('hub did not answer')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,79}\.(ogg|wav|flac)$/;

function fileStore(dir, s3) {
  return {
    path: (name) => path.join(dir, name),
    have: (name) => {
      if (!SAFE_NAME.test(name)) return false;
      try { return fs.statSync(path.join(dir, name)).size > 0; } catch (e) { return false; }
    },
    fetch: async (prefix, name) => {
      if (!SAFE_NAME.test(name) || !/^[a-z0-9][a-z0-9/-]{0,60}\/$/.test(String(prefix || ''))) return 'failed';
      if (!s3) return 'missing';
      const buf = await s3.get(prefix + name, MAX_FILE_BYTES);
      if (!buf || !buf.length) return 'missing';
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, '.' + name + '.tmp-' + process.pid);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, path.join(dir, name));
      return 'ok';
    }
  };
}

const LOOP_RATE = 48000;
const LOOP_FRAME = 4;          // 16-bit stereo
const LOOP_FADE_S = 3;         // the end fades into the start over this long
const LOOP_CHUNK = 64 * 1024;
const LOOP_MAX_BYTES = 120 * 1024 * 1024; // about 10 minutes; a longer file plays the plain way

/*
 * Makes raw 16-bit stereo sound loop with no seam: the first `fade` frames
 * are blended with the last `fade` frames, and the last `fade` frames are
 * dropped. The end of the result then runs straight into its start.
 * Returns the input unchanged when it is too short to fade.
 */
function crossfade(pcm, fadeFrames) {
  const frames = Math.floor(pcm.length / LOOP_FRAME);
  const f = Math.min(fadeFrames, Math.floor(frames / 3));
  if (f < 1) return pcm.subarray(0, frames * LOOP_FRAME);
  const outFrames = frames - f;
  const out = Buffer.alloc(outFrames * LOOP_FRAME);
  pcm.copy(out, 0, 0, outFrames * LOOP_FRAME);
  for (let i = 0; i < f; i++) {
    const t = (i + 0.5) / f;
    const up = Math.sin(t * Math.PI / 2);    // the start comes in
    const down = Math.cos(t * Math.PI / 2);  // the tail goes out (equal power: no dip on rain)
    for (let c = 0; c < 2; c++) {
      const a = i * LOOP_FRAME + c * 2;
      const b = (outFrames + i) * LOOP_FRAME + c * 2;
      const v = Math.round(pcm.readInt16LE(a) * up + pcm.readInt16LE(b) * down);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, v)), a);
    }
  }
  return out;
}

// ffmpeg turns the file into raw sound in memory (about 40 MB for 3.5 minutes).
function decodePcm(file, onProc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let proc;
    try {
      proc = childProcess.spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-f', 's16le', '-acodec', 'pcm_s16le', '-ar', String(LOOP_RATE), '-ac', '2', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { reject(e); return; }
    onProc(proc);
    proc.stdout.on('data', (c) => {
      size += c.length;
      if (size > LOOP_MAX_BYTES) { chunks.length = 0; try { proc.kill('SIGTERM'); } catch (e) { /* gone */ } return; }
      chunks.push(c);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      const buf = size > LOOP_MAX_BYTES ? Buffer.alloc(0) : Buffer.concat(chunks);
      chunks.length = 0;
      if (code === 0 && buf.length >= LOOP_FRAME * LOOP_RATE) resolve(buf); else reject(new Error('decode failed'));
    });
  });
}

/*
 * A WAV header for a stream with no end: both sizes are the largest a WAV can
 * say (about 6 hours of 48 kHz stereo). pw-play reads WAV from stdin ("-")
 * through libsndfile on every PipeWire version; its `--raw` option is newer
 * than Debian 12's PipeWire, which refuses it and exits at once.
 */
function wavHeader() {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(0xFFFFFFFF, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);                       // PCM
  h.writeUInt16LE(2, 22);                       // stereo
  h.writeUInt32LE(LOOP_RATE, 24);
  h.writeUInt32LE(LOOP_RATE * LOOP_FRAME, 28);  // bytes a second
  h.writeUInt16LE(LOOP_FRAME, 32);
  h.writeUInt16LE(16, 34);                      // bits
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(0xFFFFFFFF, 40);
  return h;
}

// A loop with no gap: one pw-play reads a WAV stream from a pipe and is fed
// the same crossfaded loop for as long as it runs. Same handle as pwPlay's.
// A pw-play that fails within LOOP_DIES_MS (an option it does not know, a
// stream it cannot read) hands over to plain playback at once, and every
// later loop plays the plain way until the unit restarts (unless the plain
// play dies as fast too: then PipeWire was the problem).
// `d` lets tests drive it: spawn, decode, now.
const LOOP_DIES_MS = 3000;
function pwLoop(log, fallback, d) {
  const dd = d || {};
  const spawn = dd.spawn || childProcess.spawn;
  const decode = dd.decode || decodePcm;
  const clock = dd.now || Date.now;
  let said = false;
  let broken = false;      // the gapless pw-play failed once: plain from now on
  return function playLoop(file, volume) {
    if (broken) return fallback(file, volume);
    let exitFn = () => {};
    let ended = false;
    let stopped = false;
    let dec = null;
    let player = null;
    let began = 0;
    let inner = null;      // the plain pw-play used when the gapless one is not usable
    const end = () => { if (!ended) { ended = true; exitFn(); } };
    const useFallback = (why) => {
      if (stopped || inner || ended) return;
      if (!said) { said = true; log('mood sounds: no gapless loop (' + why + '), using plain playback'); }
      began = clock();
      const at = began;
      inner = fallback(file, volume);
      // The plain play failing as fast means PipeWire itself was not ready,
      // not the gapless way: try gapless again next time.
      inner.onExit(() => { if (clock() - at < LOOP_DIES_MS) broken = false; end(); });
    };
    decode(file, (p) => { dec = p; }).then((pcm) => {
      if (stopped) return;
      const loop = crossfade(pcm, LOOP_FADE_S * LOOP_RATE);
      try {
        player = spawn('pw-play', ['--volume', String(volume), '-'], { stdio: ['pipe', 'ignore', 'ignore'] });
      } catch (e) { broken = true; useFallback('cannot start pw-play'); return; }
      began = clock();
      let gone = false;
      const died = (code) => {
        if (gone) return;
        gone = true;
        if (!stopped && code !== 0 && clock() - began < LOOP_DIES_MS) {
          broken = true;
          useFallback('pw-play stopped at once');
        } else end();
      };
      player.on('error', () => died(-1));
      player.on('exit', (code) => died(code));
      player.stdin.on('error', () => { /* pw-play ended */ });
      let at = 0;
      const pump = () => {
        while (!stopped && !gone) {
          const chunk = loop.subarray(at, Math.min(loop.length, at + LOOP_CHUNK));
          at = (at + chunk.length) % loop.length;
          if (!player.stdin.write(chunk)) { player.stdin.once('drain', pump); return; }
        }
      };
      if (player.stdin.write(wavHeader())) pump(); else player.stdin.once('drain', pump);
    }, (e) => useFallback(e && e.code === 'ENOENT' ? 'ffmpeg not installed' : 'could not decode'));
    return {
      stop: () => {
        stopped = true;
        [dec, player].forEach((p) => { if (p) { try { p.kill('SIGTERM'); } catch (e) { /* gone */ } } });
        if (inner) inner.stop();
      },
      onExit: (fn) => { exitFn = fn; },
      startedAt: () => began
    };
  };
}

function pwPlay(log) {
  let said = false;
  return function play(file, volume) {
    let proc = null;
    let exitFn = () => {};
    let ended = false;
    const end = () => { if (!ended) { ended = true; exitFn(); } };
    try {
      proc = childProcess.spawn('pw-play', ['--volume', String(volume), file], { stdio: 'ignore' });
      proc.on('error', (e) => {
        if (!said) { said = true; log('mood sounds: cannot start pw-play (' + (e && e.code) + ')'); }
        end();
      });
      proc.on('exit', end);
    } catch (e) {
      if (!said) { said = true; log('mood sounds: cannot start pw-play (' + (e && e.code) + ')'); }
      setTimeout(end, 0);
    }
    return {
      stop: () => { if (proc) { try { proc.kill('SIGTERM'); } catch (e) { /* gone */ } } },
      onExit: (fn) => { exitFn = fn; }
    };
  };
}

// Is the default output a real speaker? 'none' only when PipeWire says the
// default sink is its dummy one; 'unknown' when wpctl is not there.
function speakerCheck() {
  return new Promise((resolve) => {
    childProcess.execFile('wpctl', ['inspect', '@DEFAULT_AUDIO_SINK@'], { timeout: 3000 }, (err, out) => {
      if (err) { resolve(err.code === 'ENOENT' ? 'unknown' : 'none'); return; }
      const t = String(out || '');
      resolve(/auto_null|Dummy Output/i.test(t) ? 'none' : 'ok');
    });
  });
}

/*
 * A fast signal that the speaker is gone: `bluetoothctl` (BlueZ) prints
 * "[CHG] Device <address> Connected: no" the moment the link drops, about a
 * second after the speaker is switched off, while PipeWire keeps the speaker
 * as its default output for around ten more seconds. On such a line, wait a
 * second (a link that flaps back must not stop the sound), then ask
 * `bluetoothctl info <address>`: only a device that is still not connected and
 * is an audio sink (a speaker, not a phone or a mouse) counts, and only when
 * it is the one PipeWire's default output names (wpctl inspect). Then onGone().
 * The slow wpctl check in the player stays as the safety net. Nothing here
 * reaches the audio services, and it logs fixed words only (never an address).
 * `d` can be passed in so tests can drive it: spawn, execFile, setTimeout, log.
 */
const BT_GONE = /\[CHG\] Device ([0-9A-Fa-f:]{17}) Connected: no\b/;
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;

function btWatcher(onGone, d) {
  const dd = d || {};
  const spawn = dd.spawn || childProcess.spawn;
  const execFile = dd.execFile || childProcess.execFile;
  const later = dd.setTimeout || setTimeout;
  const log = dd.log || (() => {});
  let proc = null;
  let off = false;
  let said = false;
  let wait = BT_RESPAWN_MS;
  let lineBuffered = true; // stdbuf -oL keeps bluetoothctl from holding its lines back on a pipe

  // Only the speaker PipeWire plays to counts: another Bluetooth speaker or
  // headphones dropping must not stop the sound. wpctl not answering: unsure,
  // so the slow check decides.
  function isOutput(addr, cb) {
    execFile('wpctl', ['inspect', '@DEFAULT_AUDIO_SINK@'], { timeout: 3000 }, (err, out) => {
      if (err) { cb(false); return; }
      const t = String(out || '').toUpperCase();
      cb(t.indexOf(addr.toUpperCase()) >= 0 || t.indexOf(addr.toUpperCase().replace(/:/g, '_')) >= 0);
    });
  }

  function verify(addr) {
    later(() => {
      if (off) return;
      execFile('bluetoothctl', ['info', addr], { timeout: 3000 }, (err, out) => {
        if (off || err) return; // unsure: the slow check will still catch it
        const t = String(out || '');
        if (/Connected:\s*no/i.test(t) && /Audio Sink|0000110b-/i.test(t)) {
          isOutput(addr, (yes) => { if (yes && !off) onGone(); });
        }
      });
    }, BT_GRACE_MS);
  }

  function start() {
    if (off || proc) return;
    let buf = '';
    let p;
    try {
      p = lineBuffered ? spawn('stdbuf', ['-oL', 'bluetoothctl'], { stdio: ['pipe', 'pipe', 'ignore'] })
        : spawn('bluetoothctl', [], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) { return; }
    proc = p;
    let done = false;
    const over = (e) => {
      if (done) return;
      done = true;
      if (proc === p) proc = null;
      if (e && e.code === 'ENOENT' && lineBuffered) { lineBuffered = false; later(start, 0); return; }
      if (e && e.code === 'ENOENT') { if (!said) { said = true; log('mood sounds: no bluetoothctl, the speaker is only watched slowly'); } return; }
      if (!said) { said = true; log('mood sounds: the Bluetooth watcher stopped, trying again'); }
      later(start, wait);
      wait = Math.min(wait * 2, 60000);
    };
    p.on('error', over);
    p.on('exit', () => over(null));
    if (p.stdin) p.stdin.on('error', () => { /* gone */ });
    p.stdout.on('data', (c) => {
      wait = BT_RESPAWN_MS;
      buf += String(c).replace(ANSI, '');
      if (buf.length > 20000) buf = buf.slice(-2000);
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop();
      lines.forEach((line) => {
        const m = BT_GONE.exec(line);
        if (m) verify(m[1]);
      });
    });
  }

  start();
  return { stop: () => { off = true; if (proc) { try { proc.kill('SIGTERM'); } catch (e) { /* gone */ } } } };
}

function main(argv) {
  const env = readEnv();
  const log = (line) => console.log(line);
  const dir = env.MOOD_SOUNDS_DIR || path.join(os.homedir(), '.cache', 'home-hub', 'mood-sounds');
  let s3 = null;
  let mailboxProblem = '';
  try {
    const mb = require('../mailbox');
    const cfg = mb.configFromEnv(env);
    if (cfg.configured) s3 = mb.createS3({ url: cfg.url, bucket: cfg.bucket, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: 'auto', timeoutMs: 120000 });
    else mailboxProblem = cfg.problem || 'not set up';
  } catch (e) { mailboxProblem = 'could not be read'; }
  if (argv.indexOf('--check') >= 0) {
    console.log('hub token: ' + (env.HUB_TOKEN ? 'set' : 'MISSING') + ', port ' + (parseInt(env.HUB_PORT, 10) || 8097));
    console.log('mailbox (for the files): ' + (s3 ? 'set' : mailboxProblem));
    let n = 0;
    try { n = fs.readdirSync(dir).filter((f) => SAFE_NAME.test(f)).length; } catch (e) { n = 0; }
    console.log('cache: ' + n + (n === 1 ? ' file' : ' files'));
    speakerCheck().then((s) => console.log('speaker: ' + (s === 'ok' ? 'connected' : s === 'none' ? 'not connected (Dummy Output)' : 'unknown (no wpctl)')));
    return;
  }
  if (!env.HUB_TOKEN) { log('mood sounds: no HUB_TOKEN in pi/.env, stopped'); process.exit(1); }
  if (!s3) log('mood sounds: the mailbox is not set up (' + mailboxProblem + '), only files already in the cache play');
  const play = pwPlay(log);
  const player = createPlayer({
    ask: () => hubCall(env, 'GET', '/api/moods/sound'),
    report: (state) => hubCall(env, 'POST', '/api/moods/sound/report', { state }),
    files: fileStore(dir, s3),
    play,
    playLoop: pwLoop(log, play),
    speaker: speakerCheck,
    log
  });
  log('mood sounds: started');
  const speaker = speakerReporter({
    speaker: speakerCheck,
    send: (state) => hubCall(env, 'POST', '/api/speaker', { state }),
    log
  });
  const bt = btWatcher(() => {
    if (player.speakerGone()) log('mood sounds: the speaker disconnected, stopped');
    speaker.gone();
  }, { log });
  const timer = setInterval(() => { player.tick(); }, ASK_EVERY_MS);
  const speakerTimer = setInterval(() => { speaker.check(); }, SPEAKER_TELL_EVERY_MS);
  speaker.check();
  const quit = () => { clearInterval(timer); clearInterval(speakerTimer); bt.stop(); player.stopAll(); setTimeout(() => process.exit(0), 100); };
  process.on('SIGTERM', quit);
  process.on('SIGINT', quit);
}

module.exports = { createPlayer, btWatcher, speakerReporter, crossfade, pwLoop, wavHeader, parseEnv, fileStore, filesOf, SAFE_NAME };

if (require.main === module) main(process.argv.slice(2));
