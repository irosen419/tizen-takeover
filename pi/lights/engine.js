#!/usr/bin/env node
/*
 * The music light engine: the Govee lamp and light bars follow the sound the
 * Pi plays (phone over Bluetooth, Spotify, anything going to the speaker).
 *
 * Runs on the Pi itself, not in Docker (it needs the Pi's audio), as the
 * systemd user unit music-lights (pi/lights/music-lights.service). It knows
 * nothing about songs or screens: the hub server keeps the settings
 * (./hub lights, the mailbox's lights.* commands) and the engine asks for
 * them once a second over 127.0.0.1, reporting what it is doing in the same
 * call. When the hub is down it keeps its last settings.
 *
 *   On      saves how each light is (Home Assistant), fades in, follows the music
 *   quiet   between songs: holds the palette and dims to a calm glow
 *   quiet 15 min (setting; can be never)   turns itself Off, puts the lights back
 *   Off     fades out, puts the lights back
 *   a light set another way (Govee app, voice, a scene, the hub's own
 *   Ambience)   gives way at once: Off, that light is left as it was set,
 *   the others are put back. A light switched off (Alexa, the Govee app)
 *   is kept off: while On the engine asks Home Assistant to poll the lights
 *   (at most every 10 s) and Govee's cloud for power (as for a moving preset,
 *   below: switched on in the cloud at the start, one off read holds that
 *   light's frames and it is read again soon), and on giving way sends
 *   that light "off" twice at once and once more half a second later, so a
 *   frame already on its way cannot light it again; it is not put back (the
 *   hub is told: gave-way with off)
 *   a paired preset (looks.js)   painted once (or drifting slowly) while
 *   music lights are off; music lights On pause it, and when they stop the
 *   preset is painted again instead of putting back what was saved. A light
 *   then set another way ends the preset (the hub is told).
 *   a moving preset's light switched off another way (Alexa, the Govee app)
 *   stops the preset and is left off: the engine's next frame would light it
 *   again, so while one moves the engine asks Home Assistant to poll the
 *   lights (Home Assistant takes it at most every 10 s) and Govee's cloud
 *   (GOVEE_API_KEY) whether each light is on, one light every
 *   CLOUD_POWER_EVERY_MS. An off must read twice in a row: after the first,
 *   that light gets no frames (they would light it again and the cloud
 *   would see it on) and is read again CLOUD_CONFIRM_MS later; on again, its
 *   frames carry on. So it can take up to about half a minute. The cloud
 *   only knows a light is on when the cloud switched it on, so at the start
 *   a moving preset switches its LAN-painted lights on there too
 *   (cloud.turn); without that, Alexa's off could never be seen.
 *   after a restart (a deploy, a reboot) a moving preset reads the lights
 *   first (Home Assistant, else Govee's cloud): one seen off means the preset
 *   was switched off while the engine was away, so it is not carried on and
 *   the hub is told (look-changed with off); nothing is sent. Lights that
 *   cannot be read count as on (the preset carries on, as before).
 *
 * Listening: pw-record on the default output's monitor (16 kHz mono, 20 ms
 * buffers so beats arrive on time rather than in 100 ms bursts). Only
 * while On. If it fails (the speaker dropped) it waits and tries again every
 * 30 s; it never touches the audio services.
 *
 * Settings (pi/.env, next to this folder): HUB_TOKEN, HUB_PORT (the hub);
 * GOVEE_LAMP_IP, GOVEE_BARS_IP (LAN Control on in Govee Home); HA_TOKEN,
 * HA_URL, LIGHTS_HA_LAMP, LIGHTS_HA_BARS (save, put back, notice changes;
 * see ha.js); LIGHTS_DELAY_MS 0-1000 (default 0: lights wait this long, to
 * line up with the Bluetooth speaker); LIGHTS_WATCH full|color|power|off.
 *
 * Wall sync (wledsync.js, setting wall, ./hub lights wall on|off, off by
 * default): while on, the engine listens even with the lamp and bars off and
 * sends the plant wall WLED audio sync packets, so the wall's own sound moods
 * follow the Pi's music instead of the board's mic. Sent only while there is
 * sound, to the board in WLED_URL (or WLED_SYNC_TO=multicast: 239.0.0.1),
 * port 11988 (WLED_SYNC_PORT), after LIGHTS_DELAY_MS like the lights.
 *
 *   node pi/lights/engine.js            run (what the unit does)
 *   node pi/lights/engine.js --check    say what is set up, then exit
 *
 * Logs a few plain lines: states and counts only, never a song, an address
 * or an entity id. Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const dgram = require('dgram');
const childProcess = require('child_process');
const govee = require('./govee');
const look = require('./look');
const sessionLib = require('./session');
const settingsLib = require('./settings');
const haLib = require('./ha');
const looksLib = require('./looks');
const cloudLib = require('./govee-cloud');
const wledsync = require('./wledsync');
const crescendo = require('./crescendo');
const dns = require('dns');

const ENV_FILE = path.join(__dirname, '..', '.env');
const HUB_EVERY_MS = 1000;
const WATCH_EVERY_MS = 3000;
const WATCH_SETTLE_MS = 5000;
const COLOR_REPEATS = 3;               // a new color must hold for 3 checks (~9 s)
const CAPTURE_RETRY_MS = 30000;
const START_BRIGHTNESS = 55;            // the demo's device brightness
const LOOK_SEND_MS = [250, 1000];       // a preset's colors go out twice (UDP can drop one)
const CLOUD_POWER_EVERY_MS = 15000;     // a moving preset: one light's power read from Govee's cloud, taking turns (at most 5,760 a day)
const CLOUD_CONFIRM_MS = 3000;          // a light read off once: read again this soon (it gets no frames meanwhile)
const CLOUD_SETTLE_MS = 10000;          // after the cloud took a light's "on": an off read begun sooner is not believed
const AFTER_OFF_MS = 60000;             // after a switch-off stopped a preset: watch the other light this long
const CLOUD_IDLE_EVERY_MS = 5 * 60000;  // the cloud answered nothing CLOUD_NULLS times in a row: ask this seldom
const CLOUD_NULLS = 4;
const HA_REFRESH_EVERY_MS = 10000;      // Home Assistant runs a requested poll at most every 10 s anyway
const OFF_AGAIN_MS = 500;               // music lights gave way to a switch-off: "off" once more after this (a frame in flight)
const CAPTURE_CMD = ['pw-record', '-P', '{ stream.capture.sink=true }', '--rate', String(look.RATE), '--channels', '1', '--format', 's16', '--latency', '20ms', '-'];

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
  return Object.assign(env, pickEnv(process.env));
}

function pickEnv(e) {
  const out = {};
  ['HUB_TOKEN', 'HUB_PORT', 'GOVEE_LAMP_IP', 'GOVEE_BARS_IP', 'HA_TOKEN', 'HA_URL', 'LIGHTS_HA_LAMP', 'LIGHTS_HA_BARS',
    'SOUNDLIGHTS_HA_LAMP', 'LIGHTS_DELAY_MS', 'LIGHTS_WATCH', 'WLED_URL', 'WLED_SYNC_TO', 'WLED_SYNC_PORT'].forEach((k) => { if (e[k]) out[k] = e[k]; });
  return out;
}

function delayFromEnv(env) {
  const n = parseInt(env.LIGHTS_DELAY_MS, 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(1000, n)) : 0;
}

// Strips a WAV header if the capture starts with one.
function createWavSkip() {
  let buf = Buffer.alloc(0);
  let done = false;
  return function push(data) {
    if (done) return data;
    buf = Buffer.concat([buf, data]);
    if (buf.length < 4) return Buffer.alloc(0);
    if (buf.toString('latin1', 0, 4) !== 'RIFF') { done = true; const o = buf; buf = null; return o; }
    let i = 12;
    while (i + 8 <= buf.length) {
      const id = buf.toString('latin1', i, i + 4);
      const size = buf.readUInt32LE(i + 4);
      if (id === 'data') { done = true; const o = buf.slice(i + 8); buf = null; return o; }
      i += 8 + size + (size & 1);
    }
    if (buf.length > 65536) { done = true; const o = buf.slice(44); buf = null; return o; }
    return Buffer.alloc(0);
  };
}

/*
 * The engine itself, with everything outside passed in so tests can drive it:
 *   o.addresses  { lamp: '...', bars: '...' } (only the lights to drive)
 *   o.send(key, buffer)          one UDP message to that light
 *   o.ha                         from ha.createHa (or a stand-in)
 *   o.now()                      milliseconds
 *   o.log(line)
 *   o.capture  { start(onData), stop() }  raw s16 PCM chunks
 *   o.delayMs                    0-1000
 *   o.wall  { send(buffer) }     the plant wall's audio sync (leave out: not set up)
 *   o.meter { send(buffer) }     the plant wall's realtime frames, for Crescendo (leave out: not set up)
 */
const OFF_EVENTS = ['quiet', 'gave-way', 'no-lights'];

function createEngine(o) {
  const keys = Object.keys(govee.LIGHTS).filter((k) => o.addresses && o.addresses[k]);
  const log = o.log || (() => {});
  const now = o.now || Date.now;
  const ha = o.ha || { configured: false, has: () => false, snapshot: async () => null, restore: async () => false, fingerprint: () => '', watch: 'off' };
  let settings = settingsLib.defaults();
  const session = sessionLib.createSession();
  const pal = () => settingsLib.paletteById(settings.palette).colors;
  const lk = look.createLook({ palette: pal(), vibrancy: settings.vibrancy, beat: settings.beat });
  let saved = {};
  let baseline = {};
  let armColor = {};
  let armBright = {};
  let colorHold = {};
  const why = {};
  let sentColors = {};                   // per light: colors sent lately (the color check)
  let watchFrom = 0;
  let restoreKeys = keys.slice();
  let lastSent = {};
  let events = [];
  let gen = 0;                           // goes up whenever sending must stop (delayed frames check it)
  let snapping = Promise.resolve();      // the start's snapshots
  let restoring = Promise.resolve();     // the last put-back
  let capturing = false;
  let captureState = 'off';
  let pcm = Buffer.alloc(0);
  let soundInFrame = false;
  let lastBlockAt = 0;
  let lastFrame = { state: 'off', gain: 0, rest: 1 };
  let watching = false;
  let skip = null;
  let lookDef = null;                    // the preset the hub says is on (checked by the hub)
  let looking = null;                    // a preset being shown: { def, at, start, step, last, base, bright }
  let paintedAt = -1;                    // settings.lookAt of the preset last painted
  let afterOff = null;                   // after a switch-off ended a preset: { until, keys, base, cloudOn }
  let cloudAt = -Infinity;               // the last cloud power read
  let cloudTurn = 0;                     // whose turn it is
  let cloudNulls = 0;                    // cloud reads in a row with no answer
  let cloudOffOnce = '';                 // a light the cloud read off once (read again next, to be sure)
  let haRefreshAt = -Infinity;
  let firstReply = true;                 // the hub's first answer since the engine started
  let resuming = Promise.resolve();      // a restart's read of the lights before a moving preset carries on
  let musicCloudOn = {};                 // music lights: lights the cloud has shown on since they started
  let musicLeftOff = {};                 // music lights ended: lights they left off (gave way, put back off)
  let offAgain = null;                   // music lights gave way to a switch-off: { at, keys } to send "off" once more
  let restoringNow = false;              // a put-back (or a preset after music) is on its way
  const cloud = o.cloud || { configured: false, fire: async () => false, music: async () => false, snapshotNames: async () => ({}) };
  let snapshotNames = {};                // per light: the Govee app snapshots it has (names)
  const wallOut = o.wall && typeof o.wall.send === 'function' ? o.wall : null;
  const wall = wallOut ? wledsync.createSender({
    rate: look.RATE, block: look.BLOCK, now: now,
    send: (buf) => { if (o.delayMs > 0) setTimeout(() => { if (wallOn()) wallOut.send(buf); }, o.delayMs); else wallOut.send(buf); },
    sendNow: (buf) => wallOut.send(buf)
  }) : null;
  let shutDown = false;                  // shutdown() ran: nothing more goes to the wall
  const wallOn = () => !!(wall && settings.wall && !shutDown);
  // Crescendo (crescendo.js): Lights follow's bar across the wall, drawn here
  // while settings.meter is on and the hub sent the wall's map.
  const meterOut = o.meter && typeof o.meter.send === 'function' ? o.meter : null;
  const meter = meterOut ? crescendo.createMeter({ rate: look.RATE, block: look.BLOCK }) : null;
  let meterMap = null;
  let meterLive = false;                 // frames are going to the wall now
  let meterSent = 0;
  let meterSaid = false;                 // "asked for but cannot draw" said once
  const meterOn = () => !!(meter && settings.meter && meterMap && !shutDown);
  const listening = () => session.isOn() || wallOn() || meterOn();

  // An off the engine decided itself (quiet, gave way) that the hub has not
  // confirmed yet: until it has, an "on" in the settings is stale.
  const offPending = () => events.some((e) => OFF_EVENTS.indexOf(e.type) >= 0);
  const raise = (e) => events.push(Object.assign({ rev: settings.rev }, e));

  function report() {
    const f = lk.features();
    return {
      state: session.isOn() ? lastFrame.state : 'off',
      sound: !!f.sound,
      bpm: f.bpm || 0,
      beat: f.confidence || 0,
      vibe: Math.round(f.vibe * 100) / 100,
      quietFor: Math.round(session.quietFor(now()) / 1000),
      capture: captureState,
      lights: keys.slice(),
      ha: ha.configured,
      look: looking ? looking.def.id : '',
      snapshots: snapshotNames,
      wall: wallState(),
      meter: meterState(),
      events: events.slice()
    };
  }

  // off | nowhere (on, but no WLED_URL) | deaf (cannot hear) | waiting | sending
  function wallState() {
    const st = !settings.wall ? 'off' : !wall ? 'nowhere' : captureState === 'down' ? 'deaf' : wall.sending() ? 'sending' : 'waiting';
    return { state: st, sent: wall ? wall.sent() : 0 };
  }

  // off | nowhere (on, but no WLED_URL) | nomap (the hub sent no wall map) | deaf | waiting | drawing
  function meterState() {
    const st = !settings.meter ? 'off' : !meter ? 'nowhere' : !meterMap ? 'nomap' : captureState === 'down' ? 'deaf' : meterLive ? 'drawing' : 'waiting';
    return { state: st, sent: meterSent };
  }

  // No more frames: the board falls back after its 1 s timeout (no leave
  // packet, which would cut into a Pi-drawn mood that took the wall over).
  function meterStop() {
    meterLive = false;
  }

  // Listen while music lights, wall sync or Crescendo need the sound; else stop.
  function syncWall(prevWall, prevMeter) {
    if (settings.wall !== prevWall && wall) log('music lights: wall sync ' + (settings.wall ? 'on' : 'off'));
    else if (settings.wall !== prevWall && settings.wall) log('music lights: wall sync on, but the plant wall is not set up (WLED_URL)');
    if (wall && prevWall && !settings.wall) wall.hush();
    const nowMeter = meterOn();
    if (nowMeter !== prevMeter) {
      log('music lights: Crescendo ' + (nowMeter ? 'on' : 'off'));
      if (!nowMeter) meterStop();
      if (nowMeter && meter) meter.reset();
    } else if (settings.meter && !nowMeter && !shutDown && !meterSaid) {
      meterSaid = true;
      log(meter ? 'music lights: Crescendo asked for, but the hub sent no wall map' : 'music lights: Crescendo asked for, but the plant wall is not set up (WLED_URL)');
    }
    if (!settings.meter) meterSaid = false;
    if (wallOn() || nowMeter) startCapture();
    else if (!session.isOn()) stopCapture();
  }

  // The hub's answer to a report: settings and the song's tempo.
  // sentEvents: how many events that report carried (the hub has them now).
  function applyHub(reply, sentEvents) {
    if (!reply || !reply.settings) return;
    const prevWall = settings.wall;
    const prevMeter = meterOn();
    try {
      applySettings(reply, sentEvents);
      meterMap = settings.meter ? crescendo.cleanMap(reply.meter) : null;
    } finally { syncWall(prevWall, prevMeter); }
  }

  function applySettings(reply, sentEvents) {
    events = events.slice(sentEvents || 0);
    const s = settingsLib.clean(reply.settings);
    lookDef = s.look && reply.look && reply.look.id === s.look ? reply.look : null;
    const prev = settings;
    settings = s;
    lk.setSongBpm(reply.song && reply.song.bpm);
    if (s.palette !== prev.palette) lk.setPalette(pal());
    lk.setDials(s.vibrancy, s.beat);
    session.setQuietMin(s.quietMin);
    // Room mic's preset ended with nothing after it while follow went off or
    // paused (Follow off, Everything off, the Room switch): the lamp and bars
    // leave Govee's music mode by switching off (as Pi music's off). Keyed on
    // the settings, so it also works after a restart (nothing "looking" then).
    // Not when the engine ended it itself (a light changed outside: that
    // light is the person's now; one switched off took the other with it).
    const ROOM = looksLib.ROOM_MIC;
    if (prev.look === ROOM.id && !s.look && (!s.follow || s.followPaused) && roomEndedAt !== prev.lookAt) {
      const off = keys.filter((k) => ROOM[k] && ROOM[k].music);
      off.forEach((k) => { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); });
      if (off.length) log('music lights: Room mic off, ' + names(off) + ' switched off');
    }
    if (!s.look && looking) stopLook();
    if (s.on) {
      if (offPending()) return;
      if (!session.isOn()) start();
      else if (session.state() === 'stopping') { session.on(now()); restoreKeys = keys.slice(); }
      return;
    }
    if (!session.isOn()) {
      if (firstReply && lookDef && !restoringNow) {
        // Just restarted (a deploy, a reboot): the lights still show the
        // preset, or something set since. Don't paint over them; a moving
        // preset just carries on moving.
        firstReply = false;
        paintedAt = s.lookAt;
        if (lookDef.motion !== 'still') resumeAfterRestart(lookDef, s.lookAt);
        return;
      }
      firstReply = false;
      if (lookDef && s.lookAt !== paintedAt && !restoringNow) paintLook();
      return;
    }
    firstReply = false;
    if (s.offReason === 'look' && lookDef) {
      // A preset picked while music played: stop at once and paint it.
      log('music lights: off (a preset was picked)');
      session.drop();
      gen++;
      finish([], true);
      return;
    }
    if (session.state() === 'stopping' && s.offReason !== 'gave-way') return;
    if (s.offReason === 'gave-way') {
      const hub = s.gaveWay.indexOf('hub') >= 0;
      restoreKeys = hub ? [] : keys.filter((k) => s.gaveWay.indexOf(k) < 0);
      log('music lights: off (the lights were set another way)');
      // At once, no fade: a fade would paint over what was just set.
      session.drop();
      gen++;
      finish(restoreKeys);
      return;
    }
    restoreKeys = keys.slice();
    log('music lights: off');
    session.off(now(), true);
  }

  function start() {
    if (!keys.length) { log('music lights: no light addresses set (GOVEE_LAMP_IP, GOVEE_BARS_IP)'); raise({ type: 'no-lights' }); return; }
    stopLook();
    session.on(now());
    gen++;
    const myGen = gen;
    saved = {};
    baseline = {};
    armColor = {};
    armBright = {};
    colorHold = {};
    sentColors = {};
    musicCloudOn = {};
    musicLeftOff = {};
    cloudOffOnce = '';
    offAgain = null;
    keys.forEach((k) => remember(k, [[47, 181, 163]]));
    lastSent = {};
    restoreKeys = keys.slice();
    watchFrom = Infinity;
    log('music lights: on');
    // Let a put-back still on its way finish first, so it is not saved as "how the lights were".
    snapping = restoring.then(() => Promise.all(keys.map((k) => ha.snapshot(k).then((st) => {
      if (st && st.available) saved[k] = st;
    })))).then(() => {
      if (gen !== myGen || !session.isOn()) return;
      keys.forEach((k) => {
        o.send(k, govee.turn(true));
        o.send(k, govee.colorwc([47, 181, 163]));      // leaves any music mode, as the demo does
        o.send(k, govee.brightness(START_BRIGHTNESS));
      });
      watchFrom = now() + WATCH_SETTLE_MS;
      musicSeesOn(myGen);
    });
    startCapture();
  }

  // Music lights: switch the lights on in Govee's cloud too (as a moving
  // preset does, cloudSeesOn). Frames go over the LAN, which the cloud never
  // hears of, so without this it reads them off all along and Alexa's off
  // could never be seen (cloudOff believes an off only after an on).
  function musicSeesOn(myGen) {
    if (!cloudCan() || typeof cloud.turn !== 'function') return;
    const mine = () => gen === myGen && session.isOn() && session.state() !== 'stopping';
    keys.forEach((k) => {
      cloud.turn(k, true, mine).then((ok) => {
        if (!ok) return;
        if (mine()) { if (musicCloudOn[k] !== true) musicCloudOn[k] = { from: now() + CLOUD_SETTLE_MS }; return; }
        // Music lights ended while the "on" was on its way, leaving this
        // light off: the cloud's on may have landed after that, so off again.
        if (session.isOn()) return;
        const L = looking && looking.def[k];
        if (looking && lit(looking.def, k)) return;      // a preset painted since lights it
        if (L && !L.keep ? L.off : musicLeftOff[k]) { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); }
      }).catch(() => {});
    });
  }

  function startCapture() {
    if (capturing || !o.capture) return;
    capturing = true;
    captureState = 'starting';
    skip = createWavSkip();
    o.capture.start((chunk) => {
      if (chunk === null) {
        if (captureState !== 'down') log('music lights: listening stopped; trying again every 30 s');
        captureState = 'down';
        if (wall) wall.hush();
        meterLive = false;               // the board falls back by itself
        return;
      }
      if (captureState === 'down') log('music lights: listening again');
      captureState = 'ok';
      data(chunk);
    });
  }

  function stopCapture() {
    if (!capturing) return;
    capturing = false;
    captureState = 'off';
    pcm = Buffer.alloc(0);
    if (o.capture) o.capture.stop();
  }

  function data(chunk) {
    const d = skip ? skip(chunk) : chunk;
    if (!d.length) return;
    pcm = pcm.length ? Buffer.concat([pcm, d]) : d;
    const bytes = look.BLOCK * 2;
    while (pcm.length >= bytes) {
      const b = new Int16Array(look.BLOCK);
      for (let i = 0; i < look.BLOCK; i++) b[i] = pcm.readInt16LE(i * 2);
      pcm = pcm.slice(bytes);
      block(b);
    }
  }

  // One 10 ms block (tests call this straight).
  function block(samples) {
    lastBlockAt = now();
    const due = lk.block(samples);
    const sound = lk.features().sound;
    if (sound) soundInFrame = true;
    if (wallOn()) wall.block(samples, sound);
    if (meterOn()) meterBlock(samples);
    if (due) frame();
  }

  // Crescendo: a frame every 30 ms while there is sound (and 2 s after);
  // then nothing, and the board falls back to what is under it.
  function meterBlock(samples) {
    if (!meter.block(samples)) return;
    if (!meter.active()) { meterLive = false; return; }
    const buf = meter.frame(meterMap);
    meterLive = true;
    meterSent++;
    if (o.delayMs > 0) setTimeout(() => { if (meterOn()) meterOut.send(buf); }, o.delayMs);
    else meterOut.send(buf);
  }

  // No sound arriving (capture down or starting): keep time moving.
  function idle() {
    if (offAgain && now() >= offAgain.at) {
      offAgain.keys.forEach((k) => o.send(k, govee.turn(false)));
      offAgain = null;
    }
    if (!session.isOn()) { lookTick(); return; }
    if (now() - lastBlockAt < 300) return;
    const silent = new Int16Array(look.BLOCK);
    for (let i = 0; i < 0.1 / look.BLOCK_S; i++) block(silent);
  }

  function frame() {
    if (!session.isOn()) { soundInFrame = false; return; }
    const r = session.tick(now(), soundInFrame);
    soundInFrame = false;
    lastFrame = r;
    if (r.events.indexOf('quiet') >= 0) {
      const m = settings.quietMin;
      log('music lights: off after ' + m + ' quiet minute' + (m === 1 ? '' : 's'));
      raise({ type: 'quiet' });
      restoreKeys = keys.slice();
    }
    if (r.events.indexOf('end') >= 0) { gen++; finish(r.restore ? restoreKeys : [], true); return; }
    const cols = lk.render(r.gain, r.rest);
    const myGen = gen;
    keys.forEach((k) => {
      const c = cols[k];
      // Read off once by the cloud: no frames until it is read again (a frame
      // would light it, and the cloud would never see the off twice).
      if (k === cloudOffOnce) { delete lastSent[k]; return; }
      const sig = JSON.stringify(c);
      if (lastSent[k] === sig) return;
      lastSent[k] = sig;
      remember(k, c);
      const msgs = govee.sectionMessages(c);
      const go = () => { if (gen === myGen) msgs.forEach((m) => o.send(k, m)); };
      if (o.delayMs > 0) setTimeout(go, o.delayMs); else go();
    });
  }

  // Keep the last 400 distinct colors sent to a light.
  function remember(k, cols) {
    const list = sentColors[k] || (sentColors[k] = []);
    cols.forEach((c) => {
      if (Math.max(c[0], c[1], c[2]) < 30) return;
      const key = c.join(',');
      if (list.some((x) => x.join(',') === key)) return;
      list.push(c.slice());
      if (list.length > 400) list.shift();
    });
  }

  // Stop sending and put these lights back (after the start's snapshots, if
  // they are still coming). withLook: when a preset is on, paint it instead.
  function finish(putBack, withLook) {
    if (!wallOn() && !meterOn()) stopCapture();
    restoringNow = true;
    restoring = snapping.then(() => {
      if (withLook && lookDef && settings.look === lookDef.id && !session.isOn()) {
        paintLook();
        log('music lights: preset painted again');
        // A light the preset leaves as it is (a Vibes parts look) is put back
        // from its saved state, else switched off: never left on a music frame.
        const kept = keys.filter((k) => lookDef[k] && lookDef[k].keep);
        kept.filter((k) => !saved[k]).forEach((k) => { musicLeftOff[k] = true; o.send(k, govee.turn(false)); });
        kept.forEach((k) => { if (saved[k] && saved[k].on === false) musicLeftOff[k] = true; });
        return Promise.all(kept.filter((k) => saved[k]).map((k) => ha.restore(k, saved[k]))).then(() => 0);
      }
      const list = putBack.filter((k) => saved[k]);
      const missing = putBack.filter((k) => !saved[k]);
      // Without a saved state (no Home Assistant) the light is switched off,
      // as the demo did, rather than left on the last music color.
      missing.forEach((k) => { musicLeftOff[k] = true; o.send(k, govee.turn(false)); });
      list.forEach((k) => { if (saved[k].on === false) musicLeftOff[k] = true; });
      if (!putBack.length) return 0;
      return Promise.all(list.map((k) => ha.restore(k, saved[k]))).then((r) => {
        const n = r.filter(Boolean).length;
        log('music lights: lights put back (' + n + ' of ' + list.length + ')' + (missing.length ? ', ' + missing.length + ' switched off' : ''));
        return n;
      });
    }).catch(() => 0).then((n) => { restoringNow = false; return n; });
    return restoring;
  }

  /* ---------- paired presets ---------- */

  // Paint the preset the hub says is on: power, brightness, then the section
  // colors (twice, a moment apart). A drifting one keeps updating in lookTick.
  // resume: only start moving again (after a restart), sending no setup.
  function paintLook(resume) {
    if (!lookDef || !keys.length || session.isOn()) return;
    gen++;
    paintedAt = settings.lookAt;
    const first = looksLib.resolve(lookDef, 0);
    const want = {};
    keys.forEach((k) => { want[k] = first[k].brightness; });
    looking = { def: lookDef, at: settings.lookAt, start: now(), step: resume ? LOOK_SEND_MS.length : 0, last: {}, base: {}, bright: {}, cloudOn: {}, want: want, watchFrom: now() + WATCH_SETTLE_MS };
    afterOff = null;
    offAgain = null;
    cloudOffOnce = '';
    const mine = looking;
    cloudSeesOn(mine, first);
    if (resume) return;
    keys.forEach((k) => {
      // The Vibes parts look (parts.js): a light switched off, or left as it is.
      if (first[k].keep) return;
      if (first[k].off) { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); return; }
      o.send(k, govee.turn(true));
      if (first[k].snapshot || first[k].music) {
        // The Govee app's own scene, or Govee's music mode (Follow music:
        // Room mic), through the cloud (rate-limited there).
        const b = first[k].brightness;
        const sent = first[k].music ? cloud.music(k, () => looking === mine) : cloud.fire(k, first[k].snapshot, () => looking === mine);
        sent.then((ok) => {
          if (looking !== mine) return;
          if (ok && b) o.send(k, govee.brightness(b));
          // The cloud can be slow: notice outside changes only once it has landed.
          mine.watchFrom = now() + WATCH_SETTLE_MS;
          delete mine.base[k];
        });
        return;
      }
      // Leaves any scene or music mode (a lit section, not a bar shown dark).
      o.send(k, govee.colorwc(first[k].colors.find((c) => Math.max(c[0], c[1], c[2]) > 0) || first[k].colors[0]));
      o.send(k, govee.brightness(first[k].brightness));
    });
  }

  // A moving preset: switch its LAN-painted lights on in Govee's cloud too.
  // The cloud only learns a light is on from its own commands (frames over
  // the LAN do not tell it), and an off is only believed after the cloud has
  // seen that light on. A light the cloud took is counted as seen on.
  function cloudSeesOn(mine, first) {
    if (mine.def.motion === 'still' || !cloudCan() || typeof cloud.turn !== 'function') return;
    keys.forEach((k) => {
      if (!lit(mine.def, k) || !first[k].colors) return;   // a snapshot or music light: the cloud sent it
      cloud.turn(k, true, () => looking === mine).then((ok) => {
        if (!ok) return;
        if (looking === mine) { if (mine.cloudOn[k] !== true) mine.cloudOn[k] = { from: now() + CLOUD_SETTLE_MS }; return; }
        // A newer look switched this light off while the "on" was on its
        // way: the cloud's on may have landed after it, so off again.
        if (looking && looking.def[k] && looking.def[k].off) { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); }
      }).catch(() => {});
    });
  }

  // Just restarted with a moving preset on: read the lights before it moves
  // again (its frames would light a light switched off while the engine was
  // away). Unknown counts as on.
  function resumeAfterRestart(def, at) {
    resuming = readPowers(keys.filter((k) => lit(def, k))).then((offs) => {
      if (!lookDef || lookDef.id !== def.id || settings.lookAt !== at || session.isOn() || looking) return;
      if (offs.length) {
        log('music lights: preset not carried on after a restart (' + names(offs) + ' off); left off');
        raise({ type: 'look-changed', lookAt: at, lights: offs.slice(), off: offs.slice() });
        return;
      }
      paintLook(true);
      log('music lights: preset carried on after a restart');
    }).catch(() => {});
    return resuming;
  }

  // The lights read definitely off now: Home Assistant (after asking it to
  // poll), else Govee's cloud for a light Home Assistant has no answer for.
  async function readPowers(list) {
    const offs = [];
    if (ha.configured) { try { await haRefresh(list); } catch (e) { /* read what it has */ } }
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      let st = null;
      if (ha.configured && ha.has(k)) { try { st = await ha.snapshot(k); } catch (e) { st = null; } }
      if (st && st.available) { if (!st.on) offs.push(k); continue; }
      if (!cloudCan()) continue;
      let on = null;
      try { cloudAt = now(); on = await cloud.power(k); } catch (e) { on = null; }
      if (on === false) offs.push(k);
    }
    return offs;
  }

  // Does this preset run Govee's music mode on any light (looks.ROOM_MIC)?
  function musicLook(def) {
    return !!def && keys.some((k) => def[k] && def[k].music);
  }
  let roomEndedAt = -1;   // the lookAt of a Room mic preset this engine ended itself (an outside change)

  // Does this preset light k (not switched off or left alone by a parts look)?
  function lit(def, k) {
    const L = def && def[k];
    return !(L && (L.off || L.keep));
  }

  function stopLook() {
    looking = null;
    afterOff = null;
  }

  function sendLookColors(force) {
    const r = looksLib.resolve(looking.def, now() - looking.start);
    keys.forEach((k) => {
      if (!r[k].colors) return;                      // a snapshot light
      // Read off once by the cloud: no frames until it is read again (a frame
      // would light it, and the cloud would never see the off twice).
      if (k === cloudOffOnce) { delete looking.last[k]; return; }
      const sig = JSON.stringify(r[k].colors);
      if (!force && looking.last[k] === sig) return;
      looking.last[k] = sig;
      govee.sectionMessages(r[k].colors).forEach((m) => o.send(k, m));
    });
  }

  // Every 100 ms while music lights are off (the main loop's idle timer).
  function lookTick() {
    if (!looking) return;
    const t = now() - looking.start;
    if (looking.step < LOOK_SEND_MS.length) {
      if (t >= LOOK_SEND_MS[looking.step]) { looking.step++; sendLookColors(true); }
      return;
    }
    const every = looksLib.UPDATE_MS[looking.def.motion] || 0;
    if (every && t - (looking.lastDrift || 0) >= every) {
      looking.lastDrift = t;
      sendLookColors(false);
    }
  }

  // While a preset shows: was a light set another way (power, effect, white,
  // brightness more than ~10%)? Then the preset has ended; tell the hub. A
  // light switched off ends it too, and is kept off (switchedOff).
  async function watchLook() {
    if (watching) return [];
    if (!looking) return afterOff ? watchAfterOff() : [];
    if (now() < looking.watchFrom) return [];
    const moving = looking.def.motion !== 'still';
    const haOn = ha.watch !== 'off';
    if (!haOn && !(moving && cloudCan())) return [];
    watching = true;
    const mine = looking;
    const changed = [];
    const offs = [];
    try {
      // A moving preset lights a switched-off light again on its next frame,
      // so Home Assistant's 30 s poll would never see the off: ask for one now.
      if (haOn && moving) await haRefresh(keys);
      for (let i = 0; haOn && i < keys.length; i++) {
        const k = keys[i];
        if (!ha.has(k) || !lit(mine.def, k)) continue;
        const st = await ha.snapshot(k);
        if (!st || !st.available) continue;
        if (mine.base[k] === undefined) {
          // Noted only once Home Assistant shows the preset (on, at its
          // brightness), so a late read of the old state is not a change.
          const w = mine.want[k];
          if (st.on && (!w || st.brightness === null || Math.abs(st.brightness - Math.round(w * 2.55)) <= haLib.BRIGHTNESS_MARGIN)) {
            mine.base[k] = ha.fingerprint(st);
            mine.bright[k] = st.brightness;
          }
          continue;
        }
        if (!st.on) offs.push(k);
        // Govee's music mode moves on its own: only an off counts there.
        else if (mine.def[k] && mine.def[k].music) continue;
        else if (mine.base[k] !== ha.fingerprint(st) || haLib.brightnessMoved(mine.bright[k], st.brightness)) changed.push(k);
      }
      if (moving) {
        const k = await cloudOff(mine.cloudOn, keys.filter((x) => lit(mine.def, x)));
        if (k && offs.indexOf(k) < 0) offs.push(k);
      }
    } finally {
      watching = false;
    }
    if (looking !== mine || session.isOn()) return [];
    if (offs.length) return switchedOff(mine, offs, changed);
    if (changed.length) {
      log('music lights: preset ended (' + names(changed) + ' set another way)');
      raise({ type: 'look-changed', lookAt: mine.at, lights: changed });
      if (musicLook(mine.def)) roomEndedAt = mine.at;
      stopLook();
    }
    return changed;
  }

  const names = (list) => list.map((k) => govee.LIGHTS[k].name.toLowerCase()).join(', ');
  const cloudCan = () => !!(cloud.configured && typeof cloud.power === 'function');

  // One light's power from Govee's cloud, taking turns, at most every
  // CLOUD_POWER_EVERY_MS. Returns that light when it is off after the cloud
  // showed it on (an off from outside: the engine itself only switches a
  // light on there, cloudSeesOn), else ''. seenOn[k]: true (read on), or
  // { from } (the cloud took the engine's "on": off reads begun before
  // from may be the cloud catching up, and are not believed).
  async function cloudOff(seenOn, list) {
    const confirming = !!cloudOffOnce && list.indexOf(cloudOffOnce) >= 0;
    const every = confirming ? CLOUD_CONFIRM_MS : cloudNulls >= CLOUD_NULLS ? CLOUD_IDLE_EVERY_MS : CLOUD_POWER_EVERY_MS;
    if (!cloudCan() || !list.length || now() - cloudAt < every) return '';
    const askedAt = now();
    cloudAt = askedAt;
    // A light read off once is read again next; else take turns.
    const k = list.indexOf(cloudOffOnce) >= 0 ? cloudOffOnce : list[cloudTurn++ % list.length];
    const g0 = gen;
    const on = await cloud.power(k);
    cloudNulls = on === null ? cloudNulls + 1 : 0;
    // Music lights or a preset started or stopped while it was asked: the
    // answer belongs to what showed before (it must not hold a light now).
    if (gen !== g0) return '';
    // On, or no answer (offline, slowing down, the day's reads used up): a
    // held light gets its frames again rather than stay frozen.
    if (on !== false && cloudOffOnce === k) cloudOffOnce = '';
    if (on === true) seenOn[k] = true;
    if (on !== false) return '';
    // Off, but the cloud never showed (or took) it on, or took the "on" only
    // just now: not believed, and a held light gets its frames again.
    if (!seenOn[k] || (seenOn[k] !== true && askedAt < seenOn[k].from)) { if (cloudOffOnce === k) cloudOffOnce = ''; return ''; }
    if (cloudOffOnce !== k) { cloudOffOnce = k; return ''; }   // once could be the cloud catching up late
    cloudOffOnce = '';
    return k;
  }

  async function haRefresh(list) {
    if (typeof ha.refresh !== 'function' || now() - haRefreshAt < HA_REFRESH_EVERY_MS) return;
    haRefreshAt = now();
    await ha.refresh(list);
  }

  // Lights of a showing preset were switched off another way: stop the
  // preset, keep those lights off (a frame may already have lit them again),
  // tell the hub, then watch the other light for a minute (Alexa's "turn off
  // the lights" reaches the two lights a moment apart).
  function switchedOff(mine, offs, changed) {
    // Room mic: one light switched off outside takes the other out of music mode too (off).
    if (musicLook(mine.def)) keys.forEach((k) => { if (mine.def[k] && mine.def[k].music && offs.indexOf(k) < 0 && changed.indexOf(k) < 0) offs.push(k); });
    log('music lights: preset stopped (' + names(offs) + ' switched off another way); left off');
    offs.forEach((k) => { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); });
    const lights = offs.concat(changed.filter((k) => offs.indexOf(k) < 0));
    raise({ type: 'look-changed', lookAt: mine.at, lights: lights, off: offs.slice() });
    if (musicLook(mine.def)) roomEndedAt = mine.at;
    stopLook();
    const rest = keys.filter((k) => lights.indexOf(k) < 0);
    if (rest.length) afterOff = { until: now() + AFTER_OFF_MS, keys: rest, base: mine.base, cloudOn: mine.cloudOn };
    return lights;
  }

  async function watchAfterOff() {
    const a = afterOff;
    if (now() > a.until) { afterOff = null; return []; }
    watching = true;
    const offs = [];
    try {
      if (ha.watch !== 'off') {
        await haRefresh(a.keys);
        for (let i = 0; i < a.keys.length; i++) {
          const k = a.keys[i];
          if (!ha.has(k) || a.base[k] === undefined) continue;     // Home Assistant never showed it on
          const st = await ha.snapshot(k);
          if (st && st.available && !st.on) offs.push(k);
        }
      }
      const k = await cloudOff(a.cloudOn, a.keys);
      if (k && offs.indexOf(k) < 0) offs.push(k);
    } finally {
      watching = false;
    }
    if (afterOff !== a || session.isOn() || !offs.length) return [];
    log('music lights: ' + names(offs) + ' switched off too; left off');
    offs.forEach((k) => { o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); });
    a.keys = a.keys.filter((k) => offs.indexOf(k) < 0);
    if (!a.keys.length) afterOff = null;
    return offs;
  }

  // Every few seconds while On: was a light set another way? Armed only once
  // Home Assistant shows the engine's own start (on, brightness 55%), so a
  // late poll of the old state is never taken for a change.
  async function watch() {
    if (!session.isOn() && (looking || afterOff)) return watchLook();
    const haOn = ha.watch !== 'off';
    if (watching || (!haOn && !cloudCan()) || !session.isOn() || session.state() === 'stopping' || now() < watchFrom) return [];
    watching = true;
    const myGen = gen;
    const changed = [];
    const offs = [];                                     // of changed: the lights switched off
    try {
      // The next frame lights a switched-off light again, so Home Assistant's
      // 30 s poll may never see the off: ask for one now (at most every 10 s).
      if (haOn) await haRefresh(keys);
      for (let i = 0; haOn && i < keys.length; i++) {
        const k = keys[i];
        if (!ha.has(k)) continue;
        const st = await ha.snapshot(k);
        if (!st || !st.available) continue;              // a light dropping off for a moment is not a change
        if (baseline[k] === undefined) {
          if (looksStarted(st)) { baseline[k] = ha.fingerprint(st); armBright[k] = st.brightness; armColor[k] = st.rgb ? [st.rgb] : []; }
          continue;
        }
        if (!st.on) { changed.push(k); offs.push(k); why[k] = 'power or effect'; continue; }
        if (baseline[k] !== ha.fingerprint(st)) { changed.push(k); why[k] = 'power or effect'; continue; }
        if (haLib.brightnessMoved(armBright[k], st.brightness)) { changed.push(k); why[k] = 'brightness'; continue; }
        // A color alone counts only when it is none the engine sent, not the
        // one Home Assistant showed at the start (a stale read-back), and it
        // reads the same on COLOR_REPEATS checks in a row: while the engine
        // draws, the read-back keeps moving.
        const odd = ha.watch === 'color' && st.colorMode !== 'color_temp' && Array.isArray(st.rgb) &&
          !haLib.colorIsOurs(st.rgb, sentColors[k]) && !haLib.colorIsOurs(st.rgb, armColor[k]);
        const sig = odd ? st.rgb.map((v) => Math.round(v)).join(',') : '';
        if (!odd) { colorHold[k] = null; continue; }
        if (colorHold[k] && colorHold[k].sig === sig) colorHold[k].n++;
        else colorHold[k] = { sig: sig, n: 1 };
        if (colorHold[k].n >= COLOR_REPEATS) { changed.push(k); why[k] = 'color'; }
      }
      // Govee's cloud: on to off read twice in a row (the engine never
      // switches a light off while On, so that off came from outside).
      if (gen === myGen && session.isOn()) {
        const k = await cloudOff(musicCloudOn, keys);
        if (k && offs.indexOf(k) < 0) {
          offs.push(k);
          if (changed.indexOf(k) < 0) { changed.push(k); why[k] = 'power'; }
        }
      }
    } finally {
      watching = false;
    }
    if (changed.length && gen === myGen && session.isOn() && session.state() !== 'stopping') giveWay(changed, offs);
    return changed;
  }

  function looksStarted(st) {
    return st.on && (st.brightness === null || Math.abs(st.brightness - Math.round(START_BRIGHTNESS * 2.55)) <= 8);
  }

  // offs: of changed, the lights switched off. They are kept off: "off" now
  // (twice, UDP can drop one) and once more in idle() a moment later, after
  // any frame already on its way; never put back.
  function giveWay(changed, offs) {
    session.drop();
    gen++;
    const off = (offs || []).filter((k) => changed.indexOf(k) >= 0);
    log('music lights: gave way (' + changed.map((k) => govee.LIGHTS[k].name.toLowerCase() + ': ' + (why[k] || 'changed')).join(', ') + ')');
    if (off.length) {
      off.forEach((k) => { musicLeftOff[k] = true; o.send(k, govee.turn(false)); o.send(k, govee.turn(false)); });
      offAgain = { at: now() + OFF_AGAIN_MS, keys: off.slice() };
      log('music lights: ' + names(off) + ' left off');
    }
    const e = { type: 'gave-way', lights: changed };
    if (off.length) e.off = off.slice();
    raise(e);
    return finish(keys.filter((k) => changed.indexOf(k) < 0), false);
  }

  // Stop now (shutting down): put everything back, no fade.
  function shutdown() {
    gen++;
    shutDown = true;
    if (wall) wall.hush();
    meterStop();
    if (!session.isOn()) { stopCapture(); return restoring; }
    session.drop();
    const done = finish(restoreKeys);
    stopCapture();
    return done;
  }

  return {
    keys: keys,
    report: report,
    applyHub: applyHub,
    pendingEvents: () => events.length,
    lookTick: lookTick,
    setSnapshotNames: (n) => { snapshotNames = n && typeof n === 'object' ? n : {}; },
    looking: () => (looking ? { id: looking.def.id, at: looking.at, motion: looking.def.motion } : null),
    block: block,
    data: data,
    idle: idle,
    watch: watch,
    shutdown: shutdown,
    session: session,
    settings: () => settings,
    settled: () => Promise.all([snapping, restoring, resuming]),
    captureFailed: () => { capturing = false; captureState = 'down'; },
    wantsCapture: () => listening() && !capturing,
    restartCapture: () => { if (listening()) startCapture(); },
    wallState: wallState,
    meterState: meterState,
    meterLevel: () => (meter ? meter.level() : null)
  };
}

/* ---------- the real world: hub, UDP, pw-record ---------- */

function hubExchange(env, body) {
  const port = parseInt(env.HUB_PORT, 10) || 8097;
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: port, method: 'POST', path: '/api/lights/engine', timeout: 3000,
      headers: { Authorization: 'Bearer ' + env.HUB_TOKEN, 'Content-Type': 'application/json', 'Content-Length': data.length }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error('hub answered ' + res.statusCode)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('hub answer unreadable')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('hub did not answer')));
    req.on('error', reject);
    req.end(data);
  });
}

function pwCapture(log) {
  let proc = null;
  return {
    start(onData) {
      try {
        proc = childProcess.spawn(CAPTURE_CMD[0], CAPTURE_CMD.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] });
      } catch (e) {
        log('music lights: cannot start listening (' + (e && e.code) + ')');
        onData(null);
        return;
      }
      const p = proc;
      p.on('error', (e) => { log('music lights: cannot start listening (' + (e && e.code) + ')'); onData(null); });
      p.stdout.on('data', (c) => onData(c));
      p.on('exit', () => { if (proc === p) { proc = null; onData(null); } });
    },
    stop() {
      const p = proc;
      proc = null;
      if (p) { try { p.kill('SIGTERM'); } catch (e) { /* already gone */ } }
    }
  };
}

/*
 * The plant wall's audio sync socket. Finds the board's address from
 * WLED_URL (again every 10 minutes, as .local names can move) and only ever
 * sends to a home network address or WLED's multicast group. Never logs the
 * address. Returns { send, close, problem }.
 */
function wallSocket(env, log, frames) {
  // frames: Crescendo's realtime frames (WLED's port 21324), always to the
  // board itself (WLED_SYNC_TO is only for audio sync).
  const target = wledsync.targetFromEnv(frames ? Object.assign({}, env, { WLED_SYNC_TO: '' }) : env);
  const p = frames ? { port: crescendo.PORT } : wledsync.portFromEnv(env);
  if (target.problem || p.problem) return { problem: target.problem || p.problem };
  const port = p.port;
  const what = frames ? 'Crescendo' : 'wall sync';
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => { /* the board is away; nothing to do */ });
  let ip = '';
  let said = '';
  const tell = (line) => { if (line !== said) { said = line; log(line); } };
  const resolve = () => {
    if (target.multicast) { ip = target.host; return; }
    dns.lookup(target.host, { family: 4 }, (err, addr) => {
      if (err || !wledsync.isLanAddress(addr)) {
        ip = '';
        tell(err ? 'music lights: ' + what + ' cannot find the plant wall (WLED_URL)' : 'music lights: ' + what + ' refused, WLED_URL is not a home network address');
        return;
      }
      ip = addr;
      tell('music lights: ' + what + ' knows where the plant wall is');
    });
  };
  sock.bind(0, () => {
    if (target.multicast) { try { sock.setMulticastTTL(1); } catch (e) { /* stays on this network anyway */ } }
  });
  resolve();
  const timer = target.multicast ? null : setInterval(resolve, 10 * 60 * 1000);
  return {
    problem: '',
    send: (buf) => { if (!ip) return; try { sock.send(buf, port, ip); } catch (e) { /* never let a send stop the lights */ } },
    close: () => { if (timer) clearInterval(timer); try { sock.close(); } catch (e) { /* closed */ } }
  };
}

function check(env) {
  const addr = govee.addressesFromEnv(env);
  const haCfg = haLib.configFromEnv(env, govee.LIGHTS);
  const lines = [];
  Object.keys(govee.LIGHTS).forEach((k) => {
    const L = govee.LIGHTS[k];
    lines.push(L.name + ': ' + (addr[k] ? 'address set' : 'no address (' + L.env + ')') +
      (haCfg.configured && haCfg.entities[k] ? ', Home Assistant entity set' : ', no Home Assistant entity (' + L.haEnv[0] + ')'));
  });
  lines.push('Home Assistant: ' + (haCfg.configured ? 'token set' : 'no HA_TOKEN: lights are switched off at the end instead of put back'));
  lines.push('Hub token: ' + (env.HUB_TOKEN ? 'set' : 'missing (run ./hub token)'));
  lines.push('Delay: ' + delayFromEnv(env) + ' ms; noticing changes: ' + haCfg.watch);
  const wt = wledsync.targetFromEnv(env);
  const wp = wledsync.portFromEnv(env);
  const wprob = wt.problem || wp.problem;
  lines.push('Wall sync: ' + (wprob ? 'not set up (' + wprob + ')' : (wt.multicast ? 'sends to WLED\'s multicast group' : 'sends to the plant wall in WLED_URL') + ', port ' + wp.port));
  const mt = wledsync.targetFromEnv(Object.assign({}, env, { WLED_SYNC_TO: '' }));
  lines.push('Crescendo (Lights follow\'s wall bar): ' + (mt.problem ? 'not set up (' + mt.problem + ')' : 'draws on the plant wall in WLED_URL, port ' + crescendo.PORT));
  lines.push('Govee snapshots: ' + (String(env.GOVEE_API_KEY || '').trim() ? 'GOVEE_API_KEY set' : 'no GOVEE_API_KEY (presets that fire Govee app snapshots will not work)'));
  return lines;
}

function main(argv) {
  const env = readEnv();
  const log = (s) => process.stdout.write(s + '\n');
  if (argv.indexOf('--check') >= 0) { check(env).forEach(log); return; }
  if (!env.HUB_TOKEN) { log('music lights: no HUB_TOKEN in pi/.env; waiting is pointless, stopping'); process.exitCode = 1; return; }
  const addresses = govee.addressesFromEnv(env);
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => { /* a send to an absent light; nothing to do */ });
  const ha = haLib.createHa(haLib.configFromEnv(env, govee.LIGHTS));
  const capture = pwCapture(log);
  const cloud = cloudLib.createCloud({ key: env.GOVEE_API_KEY, log: log });
  const wallSock = wallSocket(env, log);
  const meterSock = wallSocket(env, log, true);
  const engine = createEngine({
    wall: wallSock.problem ? null : wallSock,
    meter: meterSock.problem ? null : meterSock,
    addresses: addresses,
    send: (k, buf) => sock.send(buf, govee.PORT, addresses[k]),
    ha: ha, log: log, capture: capture, delayMs: delayFromEnv(env), cloud: cloud
  });
  // The Govee app snapshots each light has (names only), for ./hub lights snapshots.
  const readSnapshots = () => { if (cloud.configured) cloud.snapshotNames(false).then((n) => engine.setSnapshotNames(n)).catch(() => {}); };
  log('music lights: engine started (' + (engine.keys.length ? engine.keys.join(', ') : 'no lights set') + '; Home Assistant ' + (ha.configured ? 'on' : 'off') + ')');

  let hubOk = null;
  let busy = false;
  const toHub = () => {
    if (busy) return;
    busy = true;
    const body = engine.report();
    const n = body.events.length;
    hubExchange(env, body).then((r) => {
      if (hubOk === false) log('music lights: hub reachable again');
      hubOk = true;
      engine.applyHub(r, n);
    }).catch(() => {
      if (hubOk !== false) log('music lights: cannot reach the hub; keeping the last settings');
      hubOk = false;
    }).then(() => { busy = false; });
  };
  let lastRetry = 0;
  const timers = [
    setInterval(toHub, HUB_EVERY_MS),
    setInterval(() => engine.idle(), 100),
    setInterval(() => { engine.watch().catch(() => {}); }, WATCH_EVERY_MS),
    setInterval(readSnapshots, cloudLib.LIST_EVERY_MS),
    setInterval(() => {
      if (engine.report().capture === 'down' && Date.now() - lastRetry > CAPTURE_RETRY_MS) {
        lastRetry = Date.now();
        capture.stop();
        engine.captureFailed();
        engine.restartCapture();
      }
    }, 1000)
  ];
  toHub();
  readSnapshots();
  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    timers.forEach(clearInterval);
    const t = setTimeout(() => process.exit(code), 5000);
    engine.shutdown().catch(() => {}).then(() => { clearTimeout(t); sock.close(); if (wallSock.close) wallSock.close(); if (meterSock.close) meterSock.close(); log('music lights: engine stopped'); process.exit(code); });
  };
  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
  process.on('uncaughtException', (e) => { log('music lights: crashed (' + (e && e.message) + '); putting the lights back'); stop(1); });
}

module.exports = {
  CAPTURE_CMD: CAPTURE_CMD,
  WATCH_EVERY_MS: WATCH_EVERY_MS,
  WATCH_SETTLE_MS: WATCH_SETTLE_MS,
  CLOUD_POWER_EVERY_MS: CLOUD_POWER_EVERY_MS,
  CLOUD_CONFIRM_MS: CLOUD_CONFIRM_MS,
  CLOUD_SETTLE_MS: CLOUD_SETTLE_MS,
  AFTER_OFF_MS: AFTER_OFF_MS,
  HA_REFRESH_EVERY_MS: HA_REFRESH_EVERY_MS,
  OFF_AGAIN_MS: OFF_AGAIN_MS,
  CLOUD_IDLE_EVERY_MS: CLOUD_IDLE_EVERY_MS,
  parseEnv: parseEnv,
  delayFromEnv: delayFromEnv,
  createWavSkip: createWavSkip,
  createEngine: createEngine,
  check: check
};

if (require.main === module) main(process.argv.slice(2));
