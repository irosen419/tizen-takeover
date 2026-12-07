'use strict';
/*
 * Moods controller (plan section 4.2): the one place that talks to the plant
 * wall's WLED for Moods, pairs the lamp and bars, starts the Pi-drawn
 * renderer and times the auto events. The server, ./hub moods and the
 * mailbox are thin doors onto http() below.
 *

 * Wall effects (pi/moods/effects.json, effects.js): fx(id, { colors, bri, speed, strength, dry }) plays one
 * of the board's own effects, or selects one of its saved presets (never
 * writes one), on the wall's live segments only; names are looked up on the
 * board. Same compile safety, flash cap, snapshot and Mood off as a mood; the
 * lamp and bars are left alone. now.wall is "fx:<id>" while one is on.
 * Lights follow (the Now Playing switch, HA's Follow music): followWall() ->
 * { ask, effects, taken } (the board's sound effects, offered only while no
 * mood, effect or Wall sections is on); followFx(id) plays one, marked as
 * Lights follow's (st.fx.by "follow"), only if the wall is still free;
 * followEnd() is Mood off for that effect alone, never for Ian's own pick.
 * The board's ear for it: followSyncOn() sets the board's AudioReactive sound
 * sync to Receive (POST /json/cfg, um.AudioReactive.sync.mode 2), so the
 * effect hears the Pi's music (wall sync) and not its own mic, which barely
 * hears the speaker; the mode it had is kept (st.sync.was). followSyncOff()
 * puts that mode back, only if follow changed it and the board still says
 * Receive. A board already on Receive is left alone both ways.
 * Crescendo (pi/lights/crescendo.js) is one more Lights follow choice, drawn
 * by the music lights engine, not the board: followFx('crescendo') sets the
 * wall dark (Solid, black) at the effect's brightness, with the same snapshot
 * and Mood off, and st.fx { id: 'crescendo', by: 'follow' }; meterMap() is the
 * map the engine draws with (where each bulb sits left to right, the board's
 * brightness, the power budget). It never plays outside Lights follow.
 *   createController({ env, dataDir, log, now, request, engine, lights, wledSeen,
 *                      timers, rng, put, current, today, timeoutMs })
 *     -> { start (-> the resource, to hold without a push), close, refresh, status, nowFlat, roomView (room readout), list, set(id, opts), off(opts),
 *          base('off' | 'sections', opts) (Wall off: WLED off; Wall sections: the sections preset),
 *          raw(body, opts) (a Vibes wall look: one raw WLED body through the one door), watch() (one watcher read, for tests),
 *          bri(pct, id, opts), night(n, opts) (the Menorah mood on now), event(name, n, opts), probe(opts), tune(id, t), wall(override),
 *          looks, screenAllowed, screenSet(body), command(data), http(method, sub, body),
 *          resource, debug }
 *
 *   env       WLED_URL (the same setting Ambience reads, cleaned the same way),
 *             MOODS_ENGINE none (default) | forest | mood, MOODS_ENGINE_PORT (4810),
 *             MOODS_DRY=1 (never send anything: every call answers as a dry run)
 *   request   (method, url, body, timeoutMs) -> Promise<{ status, json }>; rejects on
 *             no answer. Default: a small http request with a 4 s timeout.
 *   engine    an engine (pi/moods/engine.js shape), or a function (hooks) -> engine
 *             where hooks = { log, now, timers, onExit }. Default: createEngine from env.
 *   lights    the music lights store (pi/lights/store.js): settings(), change(), lookById()
 *   wledSeen  () -> { reachable, on, bri } | null: what Ambience's own 10 s read saw
 *   lampsOn   () -> Promise<{ lamp, bars } | null>: whether each is on now (true/false,
 *             null not known), read from Home Assistant. Sunrise reads it when it
 *             starts and again before the lamp and bars join: one switched on or
 *             off in between is left alone (sync audit fix D). Default: none (no check).
 *   timers    { setTimeout, clearTimeout } (fake ones in tests); rng () -> [0, 1)
 *   put(data) publish the live resource "moods"; current() -> the resource held now
 *   today     () -> { y, m, d } for Menorah's automatic night (default: the Pi's date)
 *   watchMs, watchSettleMs  the watcher: a read every watchMs (5000; 0 off) while the
 *             hub holds the wall, none within watchSettleMs (3000) of its own write
 *   presetSettleMs, presetPollMs  after a body that selects a preset (ps), wait
 *             presetSettleMs (700), then read /json/state every presetPollMs (200)
 *             until it reports that preset (at most about 2 s), before the next body
 *
 * Menorah lighting (mood.sequence light-candles): the set sends the shamash
 * alone, then the director lights tonight's candles one by one, the newest
 * first, as the blessing is said (night 3: candle 3, then 2, then 1), every
 * stepSeconds (at least 3 s), and they stay lit with their flicker. The
 * candles stand from the right; the newest is the leftmost of tonight's.
 *
 * Sunrise (mood.sequence sunrise, the Time lapse group; pi/moods/sunrise.js):
 * the set sends frame 0 (very dim, deep red), then the director sends one
 * frame every stepSeconds, timed from the set (server side, so closing a
 * screen changes nothing), up to warm gold at full; from goveeAt minutes the
 * lamp and bars follow (unless pairing is off, music lights are on, or either
 * was switched on or off another way since the sunrise started). A
 * brightness change moves the end of the climb. Mood off, Wall off, a wall
 * effect or another mood end it (stopDirector). st.current.sun.k is the frame
 * the wall has; a restart part way says so (problem "sunrise") and sends nothing.
 *
 * One door (sync PR B): Vibes' wall chips and scene wall parts come here as a
 * raw WLED body (raw(body), from pi/ambience.js through the server's wallState
 * hook): whatever was on stops, its own checks run (rawBody: what pi/ambience.js
 * accepts, with a segment without id taken as its place in the list as WLED
 * does), the body is sent, the mood, effect, snapshot and base are dropped (as
 * Wall off does) and st.raw says a Vibes look holds the wall.
 *
 * The watcher: every POST to /json/state the hub makes updates st.want, what
 * the board should report (on, bri, ps, the fx, palette and first colour of
 * each segment; a field the hub cannot know, such as what a preset brings, is
 * left out and taken from the next read; bri 0 means off). While the hub holds
 * the wall (a mood, an effect, Wall off or sections, a Vibes look) it reads
 * /json/state every watchMs (5 s) and compares. No read while a queued change
 * runs or for watchSettleMs after the hub's own write; a read that a write or
 * any change of what the hub holds overtook is dropped. While the hub draws on
 * the wall itself (the Pi-drawn renderer, Crescendo, realtime for a few seconds
 * after they stop, a playlist or nightlight that a preset the hub loaded
 * started) only on/off is compared; realtime, a playlist or a nightlight the
 * hub did not start is an outside change. Seen different: the hub lets go
 * (letGo): it stops everything it runs, forgets what it held, marks the wall
 * held outside (st.outside) and sends no lights command (Lights follow may
 * still tidy the board's sound-sync setting, /json/cfg). At start a held wall
 * is read once first and forgotten the same way when it no longer matches
 * (part way up a sunrise only on/off counts until a read answers).
 * watchMs 0 turns the watcher off; with timers given and no watchMs (the older
 * tests) it is off too.
 *
 * Passive: nothing is sent to WLED until a person sets a mood or runs a probe.
 * The first mood takes a snapshot of /json/state; Off puts it back
 * (restoreBodies) and forgets it. State lives in data/moods-state.json.
 * Every log line starts "moods:" and holds fixed words and counts only: never
 * an address, a token or a mood's name or id.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const C = require('./catalog');
const W = require('./compile');
const R = require('./render');
const P = require('./preview');
const E = require('./engine');
const SOUNDS = require('./sounds');
const FX = require('./effects');
const FACTS = require('./facts');
const CR = require('../lights/crescendo');
const SUN = require('./sunrise');
const ambience = require('../ambience');

const STATE_FILE = 'moods-state.json';
const REQUEST_MS = 4000;
const MAX_REPLY = 512 * 1024;
const SYNC_RECEIVE = 2;   // WLED AudioReactive sound sync mode: 0 off (own mic), 1 send, 2 receive
const RATE_BURST = 3;
const RATE_EVERY_MS = 400;
const PAUSE_MS = 5 * 60 * 1000;
const ENGINE_LEAD_MS = 300;
const PRESET_SETTLE_MS = 700;
const PRESET_POLL_MS = 200;
const PRESET_WAIT_MAX_MS = 2000;
const LIGHT_STEP_MIN_MS = 3000; // Menorah lighting: never a candle faster than this
// WLED's colour gamma that the power estimate and forest-render assume.
const GAMMA = 2.8;
// With no mood on, a brightness lights the wall with this still mood
// (one click does something; earlier, it only changed a mood already on).
const START_MOOD = 'warm-glow';
// Per-painting halo picks were removed (2026-11-29): moods are whole-wall presets.
// The wall's own looks, outside the moods: 'off' (WLED off, nothing lit) and
// 'sections' (WLED preset wall.live.sectionsPreset, "Wall sections").
const BASES = ['off', 'sections'];
const HALO_GONE = 'halo picks were removed; moods light the whole wall as they are';
const BRI_MIN = 10;
const BRI_MAX = 100;
const MAX_N = 6;
const STALE_BRI = 3;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EVENT_RE = /^[a-z][a-z0-9-]{0,31}$/;
const PROBE_PATHS = ['/json/info', '/json/effects', '/json/palettes', '/json/cfg', '/json/state'];
const RESULTS = ['ok', 'partial', 'failed'];
// Wall effects (the board's own effects, pi/moods/effects.json): speed and
// strength are WLED's own 0-255 knobs; a brightness change keeps both.
const FX_KEYS = ['colors', 'bri', 'speed', 'strength', 'dry'];
// Crescendo's brightness when Lights follow starts it (percent; the power budget still caps each frame).
const CRESCENDO_BRI = 60;
const TUNE_KEYS = ['cycleSeconds', 'spans', 'gamma'];
// The mood sound player on the Pi host (pi/moods/sound-player.js) reports
// what it does; no report for this long and it counts as not running.
const PLAYER_STATES = ['idle', 'loading', 'playing', 'missing', 'nospeaker', 'failed'];
const PLAYER_STALE_MS = 90 * 1000;
// The watcher (one door, sync PR B): a read of the board this often while the
// hub holds the wall, never sooner than the settle after the hub's own write.
const WATCH_MS = 5000;
const WATCH_SETTLE_MS = 3000;
// After the hub's own drawing (the renderer, Crescendo) stops, the board stays
// in realtime until its own timeout: realtime seen this soon after is still the hub's.
const DRAW_GRACE_MS = 8000;
// A colour read back from the board may differ from the one sent by this much per channel.
const COL_TOL = 6;
// A Vibes wall look (raw()): the keys a chip, a scene's wall part or ./hub
// ambience mood may send (as pi/ambience.js checks them), and at most this many segments.
const RAW_TOP = ['on', 'bri', 'ps', 'transition', 'seg'];
const RAW_SEG = ['id', 'on', 'bri', 'col', 'fx', 'sx', 'ix', 'pal'];
const RAW_MAX_SEG = 16;

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const isByte = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
const copy = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const PLURALS = { body: 'bodies', mismatch: 'mismatches' };
const plural = (n, w) => n + ' ' + (n === 1 ? w : (PLURALS[w] || w + 's'));

function err(status, msg, extra) {
  return Object.assign(new Error(msg), { status }, extra || {});
}
const bad = (msg) => err(400, msg);

/* ---------- settings ---------- */

function configFromEnv(env) {
  const e = env || {};
  const a = ambience.configFromEnv({ WLED_URL: e.WLED_URL });
  const kind = String(e.MOODS_ENGINE || '').trim().toLowerCase();
  const port = Number(String(e.MOODS_ENGINE_PORT || '').trim());
  return {
    wledUrl: a.wledUrl || '',
    wledProblem: a.wledProblem ? 'badurl' : '',
    engine: ['forest', 'mood'].indexOf(kind) >= 0 ? kind : 'none',
    enginePort: Number.isInteger(port) && port > 1024 && port < 65536 ? port : E.DEFAULT_PORT,
    dry: String(e.MOODS_DRY || '').trim() === '1'
  };
}

/* ---------- a small web request (the pattern of pi/ambience.js) ---------- */

function request(method, url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(Object.assign(new Error('network'), { kind: 'network' })); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: 'application/json' };
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
    let finished = false;
    const fail = (kind) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(Object.assign(new Error(kind), { kind }));
    };
    const timer = setTimeout(() => { fail('timeout'); try { req.destroy(); } catch (e) { /* gone */ } }, timeoutMs || REQUEST_MS);
    const req = lib.request(u, { method, headers }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_REPLY) { res.destroy(); fail('reply'); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json });
      });
      res.on('error', () => fail('network'));
    });
    req.on('error', () => fail('network'));
    if (data) req.write(data);
    req.end();
  });
}

/* ---------- the live resource when nothing is known yet ---------- */

function offNow(pair) {
  return { id: 'off', bri: null, path: null, approx: [], night: null, pair: pair !== false, govee: '', stale: false, at: 0, sound: '' };
}

function notsetData() {
  return { state: 'notset', problem: 'nowled', now: offNow(true), moods: [], wall: null, last: null };
}

// A resource from a state file: kept only when it still looks like one (the
// controller rebuilds it as the server starts anyway).
function cleanResource(r) {
  const rev = isObj(r) && Number.isInteger(r.rev) && r.rev >= 0 ? r.rev : 0;
  const d = isObj(r) ? r.data : null;
  if (!isObj(d) || ['ok', 'notset', 'error'].indexOf(d.state) < 0 || !isObj(d.now) || !Array.isArray(d.moods)) return { rev, data: notsetData() };
  return {
    rev,
    data: {
      state: d.state, problem: typeof d.problem === 'string' ? d.problem.slice(0, 20) : '',
      now: d.now, moods: d.moods, wall: isObj(d.wall) ? d.wall : null,
      last: isObj(d.last) && RESULTS.indexOf(d.last.result) >= 0 ? { result: d.last.result, at: Number(d.last.at) || 0 } : null
    }
  };
}

/* ---------- the state file ---------- */

function emptyState() {
  return { v: 1, current: null, briByMood: {}, pair: true, tune: {}, snapshot: null, probe: null, last: null, offAt: 0, nightPicked: null, base: null, snapBase: null, fx: null, sync: null, raw: null, want: null, outside: null };
}

// What the board should report after the hub's own writes: { on?, bri?, ps?, fx? }
// (fx: segment id -> effect). A missing field is not known (taken from the next read).
function cleanWant(w) {
  if (!isObj(w)) return null;
  const o = {};
  if (typeof w.on === 'boolean') o.on = w.on;
  if (isByte(w.bri)) o.bri = w.bri;
  if (Number.isInteger(w.ps) && w.ps >= -1 && w.ps <= 250) o.ps = w.ps;
  const segKey = (k) => /^\d{1,2}$/.test(k) && Number(k) <= 31;
  if (isObj(w.fx)) {
    o.fx = {};
    Object.keys(w.fx).forEach((k) => { if (segKey(k) && isByte(w.fx[k])) o.fx[k] = w.fx[k]; });
  }
  if (isObj(w.pal)) {
    o.pal = {};
    Object.keys(w.pal).forEach((k) => { if (segKey(k) && isByte(w.pal[k])) o.pal[k] = w.pal[k]; });
  }
  if (isObj(w.col)) {
    o.col = {};
    Object.keys(w.col).forEach((k) => { if (segKey(k) && isColour(w.col[k])) o.col[k] = w.col[k].slice(); });
  }
  // pl / nl: a preset the hub loaded started a board playlist / nightlight (its own
  // drawing); learn: not known yet, the first read after that preset says.
  ['pl', 'nl', 'learn'].forEach((k) => { if (typeof w[k] === 'boolean') o[k] = w[k]; });
  return o;
}

const isColour = (c) => Array.isArray(c) && (c.length === 3 || c.length === 4) && c.every(isByte);

// A Vibes wall look as WLED would take it: a segment without an id is the
// segment at its place in the list (WLED does the same), colours [r, g, b] or
// [r, g, b, w], a preset 1-250 (or -1, none), ps together with seg allowed.
// -> { body, checks } (checks: what is wrong; nothing is sent when there is any).
function rawBody(input) {
  const checks = [];
  const p = (m) => checks.push(m);
  if (!isObj(input)) return { body: null, checks: ['send a WLED state body'] };
  const body = {};
  Object.keys(input).forEach((k) => { if (RAW_TOP.indexOf(k) < 0) p('key "' + String(k).slice(0, 24) + '" may not be sent'); });
  if (input.on !== undefined) { if (typeof input.on !== 'boolean') p('on must be true or false'); else body.on = input.on; }
  ['bri', 'transition'].forEach((k) => { if (input[k] !== undefined) { if (!isByte(input[k])) p(k + ' must be 0 to 255'); else body[k] = input[k]; } });
  if (input.ps !== undefined) {
    if (!Number.isInteger(input.ps) || !(input.ps >= -1 && input.ps <= 250)) p('ps must be -1 to 250');
    else body.ps = input.ps;
  }
  if (input.seg !== undefined) {
    if (!Array.isArray(input.seg)) p('seg must be a list');
    else if (input.seg.length > RAW_MAX_SEG) p('more than ' + RAW_MAX_SEG + ' segments');
    else {
      const ids = {};
      body.seg = input.seg.map((g, i) => {
        const at = 'segment ' + i + ': ';
        if (!isObj(g)) { p(at + 'not an object'); return null; }
        Object.keys(g).forEach((k) => { if (RAW_SEG.indexOf(k) < 0) p(at + 'key "' + String(k).slice(0, 24) + '" may not be sent'); });
        const o = {};
        const id = g.id === undefined ? i : g.id;
        if (!Number.isInteger(id) || id < 0 || id > 31) p(at + 'id must be 0 to 31');
        else { ids[id] = true; o.id = id; } // a repeated id goes through, as Vibes' own check allows
        if (g.on !== undefined) { if (typeof g.on !== 'boolean') p(at + 'on must be true or false'); else o.on = g.on; }
        ['bri', 'fx', 'sx', 'ix', 'pal'].forEach((k) => { if (g[k] !== undefined) { if (!isByte(g[k])) p(at + k + ' must be 0 to 255'); else o[k] = g[k]; } });
        if (g.col !== undefined) {
          if (!Array.isArray(g.col) || g.col.length > 3) p(at + 'col must hold at most 3 colours');
          else if (!g.col.every(isColour)) p(at + 'each colour is [r, g, b] or [r, g, b, w], 0 to 255');
          else o.col = g.col.map((c) => c.slice());
        }
        return o;
      });
    }
  }
  if (!checks.length && !Object.keys(body).length) p('the wall look is empty');
  return { body: checks.length ? null : body, checks };
}

function cleanSnapshot(s) {
  if (!isObj(s)) return null;
  const o = {};
  if (typeof s.on === 'boolean') o.on = s.on;
  if (isByte(s.bri)) o.bri = s.bri;
  if (Number.isInteger(s.ps)) o.ps = s.ps;
  if (Array.isArray(s.seg)) o.seg = copy(s.seg.filter(isObj).slice(0, 32));
  return o;
}

function loadState(file) {
  const st = emptyState();
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return st; }
  if (!isObj(raw)) return st;
  const c = raw.current;
  if (isObj(c) && typeof c.id === 'string' && ID_RE.test(c.id)) {
    st.current = {
      id: c.id, at: Number(c.at) || 0, path: c.path === 'pi-drawn' ? 'pi-drawn' : 'wled-effects',
      bri: Number.isInteger(c.bri) ? c.bri : null, night: Number.isInteger(c.night) ? c.night : null,
      master: isByte(c.master) ? c.master : null, look: typeof c.look === 'string' ? c.look : '',
      govee: typeof c.govee === 'string' ? c.govee : '', approx: Array.isArray(c.approx) ? c.approx.filter((x) => typeof x === 'string') : []
    };
    if (Number.isInteger(c.lit) && c.lit >= 0 && c.lit <= 8) st.current.lit = c.lit;
    if (c.lightStop === 'candles' || c.lightStop === 'interrupted' || c.lightStop === 'sunrise') st.current.lightStop = c.lightStop;
    if (isObj(c.sun) && Number.isInteger(c.sun.k) && c.sun.k >= 0) st.current.sun = { k: c.sun.k, done: c.sun.done === true };
    if (typeof c.sound === 'string' && ID_RE.test(c.sound)) st.current.sound = c.sound;
    if (st.current.sound && Number(c.soundAt) > 0) st.current.soundAt = Number(c.soundAt);
  }
  const f = raw.fx;
  if (!st.current && isObj(f) && typeof f.id === 'string' && ID_RE.test(f.id)) {
    st.fx = {
      id: f.id, at: Number(f.at) || 0, bri: Number.isInteger(f.bri) ? f.bri : null, master: isByte(f.master) ? f.master : null,
      colors: typeof f.colors === 'string' && ID_RE.test(f.colors) ? f.colors : '', look: typeof f.look === 'string' ? f.look : '',
      speed: isByte(f.speed) ? f.speed : null, strength: isByte(f.strength) ? f.strength : null, approx: Array.isArray(f.approx) ? f.approx.filter((x) => typeof x === 'string') : [],
      by: f.by === 'follow' ? 'follow' : ''
    };
  }
  const np = raw.nightPicked;
  if (isObj(np) && Number.isInteger(np.n) && np.n >= 1 && np.n <= 8 && typeof np.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(np.date) &&
    typeof np.key === 'string' && ID_RE.test(np.key)) st.nightPicked = { n: np.n, date: np.date, key: np.key };
  if (isObj(raw.briByMood)) Object.keys(raw.briByMood).forEach((k) => { const v = raw.briByMood[k]; if (ID_RE.test(k) && Number.isInteger(v) && v >= BRI_MIN && v <= BRI_MAX) st.briByMood[k] = v; });
  // raw.halos (per-painting halo picks, removed 2026-11-29) is ignored and dropped at the next save.
  if (typeof raw.pair === 'boolean') st.pair = raw.pair;
  if (isObj(raw.tune)) Object.keys(raw.tune).forEach((k) => { if (ID_RE.test(k) && isObj(raw.tune[k])) st.tune[k] = raw.tune[k]; });
  st.snapshot = cleanSnapshot(raw.snapshot);
  if (isObj(raw.probe)) st.probe = raw.probe;
  if (isObj(raw.last) && RESULTS.indexOf(raw.last.result) >= 0) st.last = { result: raw.last.result, at: Number(raw.last.at) || 0, why: typeof raw.last.why === 'string' ? raw.last.why : '' };
  st.offAt = Number(raw.offAt) || 0;
  if (isObj(raw.sync) && Number.isInteger(raw.sync.was) && raw.sync.was >= 0 && raw.sync.was <= 255) st.sync = { was: raw.sync.was };
  if (!st.current && BASES.indexOf(raw.base) >= 0) st.base = raw.base;
  if (st.snapshot && BASES.indexOf(raw.snapBase) >= 0) st.snapBase = raw.snapBase;
  if (!st.current && !st.fx && !st.base && isObj(raw.raw)) st.raw = { at: Number(raw.raw.at) || 0 };
  st.want = cleanWant(raw.want);
  if (isObj(raw.outside)) st.outside = { at: Number(raw.outside.at) || 0 };
  return st;
}

/* ---------- the controller ---------- */

function createController(opts) {
  const o = opts || {};
  const cfg = configFromEnv(o.env);
  const log = typeof o.log === 'function' ? o.log : () => {};
  const now = typeof o.now === 'function' ? () => +o.now() : Date.now;
  const timers = o.timers || { setTimeout, clearTimeout };
  const rng = typeof o.rng === 'function' ? o.rng : Math.random;
  const req = typeof o.request === 'function' ? o.request : request;
  const timeoutMs = o.timeoutMs || REQUEST_MS;
  const lights = o.lights || null;
  const wledSeen = typeof o.wledSeen === 'function' ? o.wledSeen : () => null;
  const put = typeof o.put === 'function' ? o.put : () => {};
  const current = typeof o.current === 'function' ? o.current : () => null;
  const today = typeof o.today === 'function' ? o.today : () => { const d = new Date(now()); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; };
  const settleMs = Number.isFinite(o.presetSettleMs) && o.presetSettleMs >= 0 ? o.presetSettleMs : PRESET_SETTLE_MS;
  const pollMs = Number.isFinite(o.presetPollMs) && o.presetPollMs > 0 ? o.presetPollMs : PRESET_POLL_MS;
  const dataDir = o.dataDir || null;
  const stateFile = dataDir ? path.join(dataDir, STATE_FILE) : null;
  // The watcher: off with 0, and off by default when the caller brings its own timers.
  const watchMs = Number.isFinite(o.watchMs) && o.watchMs >= 0 ? o.watchMs : (o.timers ? 0 : WATCH_MS);
  const watchSettle = Number.isFinite(o.watchSettleMs) && o.watchSettleMs >= 0 ? o.watchSettleMs : WATCH_SETTLE_MS;

  let catalog = null;
  let wallMap = null;
  let catProblem = '';
  let st = stateFile ? loadState(stateFile) : emptyState();
  // Menorah lighting cut short by a restart: say so until the mood is set again
  // (nothing is sent: the hub stays passive at start).
  // Only a sequence that was still going: not one that had already stopped
  // short (lightStop 'candles') or whose set did not fully land.
  if (st.current && Number.isInteger(st.current.lit) && Number.isInteger(st.current.night) && st.current.lit < st.current.night &&
    !st.current.lightStop && (!st.last || st.last.result === 'ok')) {
    st.current.lightStop = 'interrupted';
    log('moods: candle lighting was interrupted by a restart; set the mood again to finish it');
  }
  if (st.current && isObj(st.current.sun) && !st.current.sun.done && !st.current.lightStop) {
    st.current.lightStop = 'sunrise';
    log('moods: the time lapse was interrupted by a restart; set it again to start over');
  }
  let closed = false;
  let chain = Promise.resolve();
  let dirGen = 0;
  const dirHandles = new Set();
  const upHandles = new Set();
  let pausedUntil = 0;
  let seenAtSet = null;
  let lastSig = '';
  let listCache = null;
  let listDay = '';
  const waits = new Map(); // handle -> resolve, so close() can end every wait
  let looksCache = null;
  let tokens = RATE_BURST;
  let tokensAt = now();
  let slowLogged = false;
  const cues = {}; // event name -> how many fired since the hub started (the sound player's thunder follows it)
  let player = null; // { state, at }: the sound player's last report
  let busy = 0;        // queued calls not finished yet (the watcher does not read meanwhile)
  let writeSeq = 0;    // the hub's own writes to /json/state, counted
  let lastWriteAt = -Infinity;
  let watchH = null;   // the watcher's next read
  let restartCheck = false; // start() reads a held wall once before believing it
  let restartLoose = false; // after a restart part way up a sunrise: only on/off counts until a read answers
  let drawnUntil = -Infinity; // realtime seen before this is the hub's own drawing (the grace after it stops)

  function loadCatalog() {
    try {
      const l = C.load(dataDir);
      catalog = l.catalog;
      wallMap = l.wall;
      catProblem = '';
      if (l.ignored && l.ignored.indexOf('power') >= 0) log('moods: wall override ignored (power keys), the map\'s power budget is used');
    } catch (e) {
      catalog = null;
      wallMap = null;
      catProblem = 'catalog';
    }
    listCache = null;
    looksCache = null;
  }
  loadCatalog();

  // The board's own effects and saved presets the hub may play (effects.json).
  let fxData = null;
  let fxProblem = '';
  function loadEffects() {
    const l = FX.load();
    fxData = l.data;
    fxProblem = l.data ? '' : 'effects';
  }
  loadEffects();

  // The sound a mood plays "with sound" (sounds.json), or null.
  let soundData = null;
  try { soundData = SOUNDS.load(); } catch (e) { soundData = null; }
  function soundOf(mood) {
    const id = mood && mood.sound && mood.sound.play;
    return id && soundData ? SOUNDS.byId(soundData, id) : null;
  }

  // After a restart the renderer is gone (it was the hub's child): the wall
  // plays the effects form. Nothing is started by itself.
  if (st.current && (!catalog || !C.moodById(catalog, st.current.id))) st.current = null;
  if (st.fx && st.fx.id === CR.CHOICE.id ? st.fx.by !== 'follow' : st.fx && (!fxData || !FX.byId(fxData, st.fx.id))) st.fx = null;
  if (st.fx && st.fx.colors && !FX.colorSetOf(fxData, st.fx.colors)) st.fx.colors = '';
  if (st.current) st.fx = null;
  if (st.current) st.current.path = 'wled-effects';
  if (st.current && st.current.sound) {
    const so = soundOf(C.moodById(catalog, st.current.id));
    if (!so || so.id !== st.current.sound) delete st.current.sound;
  }

  const hooks = {
    log, now, timers,
    onExit: () => {
      drawnUntil = now() + DRAW_GRACE_MS;
      if (st.current && st.current.path === 'pi-drawn') {
        st.current.path = 'wled-effects';
        save();
        push();
      }
    }
  };
  let engine;
  if (typeof o.engine === 'function') engine = o.engine(hooks);
  else if (o.engine && typeof o.engine === 'object') engine = o.engine;
  else engine = E.createEngine({ kind: cfg.engine, wledHost: E.hostFromUrl(cfg.wledUrl), controlPort: cfg.enginePort, log, now, timers, onExit: hooks.onExit });
  const engineOn = () => !!engine && engine.kind !== 'none';
  // Is this plan for the engine that runs here? (The fake one stands in for the forest.)
  const engineFor = (plan) => !!plan && engineOn() && plan.engine === (engine.kind === 'fake' ? 'forest' : engine.kind);

  /* --- small helpers --- */

  function queue(fn) {
    busy += 1;
    const p = chain.then(() => fn()).then((v) => { busy -= 1; return v; }, (e) => { busy -= 1; throw e; });
    chain = p.then(() => {}, () => {});
    return p;
  }

  // A timer that never keeps the process alive and that close() ends at once.
  function later(fn, ms) {
    const h = timers.setTimeout(fn, ms);
    if (h && typeof h.unref === 'function') h.unref();
    return h;
  }

  function wait(ms) {
    if (closed) return Promise.resolve();
    return new Promise((resolve) => {
      const h = later(() => { waits.delete(h); resolve(); }, ms);
      waits.set(h, resolve);
    });
  }

  // After an await: nothing more happens once the hub is closing.
  function alive() {
    if (closed) throw err(503, 'the hub is shutting down; set the mood again once it is back');
  }

  function save() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = stateFile + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1) + '\n');
      fs.renameSync(tmp, stateFile);
    } catch (e) {
      log('moods: could not save the state file');
    }
  }

  function needWall() {
    // notSetUp: the one door's hooks (pi/server.js) send the look the old way then.
    if (catProblem) throw err(503, 'the moods catalog could not be read on the Pi (pi/moods/moods.json, wall.json or data/moods-wall.json)', { notSetUp: true });
    if (!cfg.wledUrl) {
      throw err(409, cfg.wledProblem ? 'WLED_URL in pi/.env does not look right (it is like http://plant-wall.local)'
        : 'the plant wall is not set up on the Pi (WLED_URL in pi/.env)', { notSetUp: true });
    }
  }

  function moodOf(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw bad('send a mood id, like christmas (./hub moods list)');
    const m = C.moodById(catalog, id);
    if (!m) throw bad('there is no mood with that id (./hub moods list)');
    return m;
  }

  function briArg(v, what) {
    if (!Number.isInteger(v) || v < BRI_MIN || v > BRI_MAX) throw bad('"' + (what || 'bri') + '" must be a whole number from ' + BRI_MIN + ' to ' + BRI_MAX);
    return v;
  }

  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const dayKey = (d) => (d && Number.isInteger(d.y) ? d.y + '-' + pad2(d.m) + '-' + pad2(d.d) : '');
  // Menorah moods share a picked night: the family's id (else the mood's own).
  const nightKey = (mood) => mood.family || mood.id;
  // The night a person picked today for this mood's family, else 0.
  function pickedToday(mood) {
    const pk = st.nightPicked;
    const p = mood.param && mood.param.night;
    return p && pk && pk.key === nightKey(mood) && pk.date === dayKey(today()) && pk.n >= p.min && pk.n <= p.max ? pk.n : 0;
  }

  const isPreset = (mood) => !!(mood && mood.wled && Number.isInteger(mood.wled.preset));

  function ctxFor(mood, extra) {
    const x = extra || {};
    const pr = st.probe || {};
    const ctx = {
      catalog, wall: wallMap, date: today(),
      fxIds: Array.isArray(pr.fx) ? pr.fx : null,
      palIds: Array.isArray(pr.pal) ? pr.pal : null,
      have: { mic: typeof pr.mic === 'boolean' ? pr.mic : null }
    };
    // A bulb current the probe read only ever tightens the budget: never below the map's.
    if (typeof pr.ledMa === 'number' && pr.ledMa > 0) ctx.ledMa = Math.max(pr.ledMa, wallMap.power.ledMa);
    if (typeof x.briPct === 'number') ctx.briPct = x.briPct;
    if (Number.isInteger(x.night)) ctx.night = x.night;
    const snap = st.snapshot;
    if (isPreset(mood) && snap && snap.ps === mood.wled.preset) {
      if (isByte(snap.bri)) ctx.presetBri = snap.bri;
      if (Array.isArray(snap.seg)) {
        ctx.segBri = {};
        snap.seg.forEach((s) => { if (Number.isInteger(s.id) && isByte(s.bri)) ctx.segBri[s.id] = s.bri; });
      }
    }
    return ctx;
  }

  // The master brightness a body list sends last (null: the preset's own).
  function masterOf(bodies) {
    let m = null;
    bodies.forEach((b) => { if (isByte(b.bri)) m = b.bri; });
    return m;
  }

  // Menorah lighting's steps (mood.sequence light-candles): step k is tonight's
  // full layout with the first k candles lit (k = 0: the shamash alone), so the
  // power scale never changes between steps. null for every other mood.
  function lightingOf(mood, ctx) {
    const q = mood.sequence;
    if (!q || q.kind !== 'light-candles' || !mood.param || !mood.param.night) return null;
    const night = W.nightOf(mood, ctx);
    if (!Number.isInteger(night) || night < 1) return null;
    const steps = [];
    for (let k = 0; k <= night; k++) steps.push(W.compileWled(mood, Object.assign({}, ctx, { lit: k })).bodies);
    return { stepMs: Math.max(LIGHT_STEP_MIN_MS, Math.round(q.stepSeconds * 1000)), steps };
  }

  function checksOf(bodies) {
    let out = [];
    bodies.forEach((b) => { out = out.concat(W.checkState(b, wallMap)); });
    return out;
  }

  // One call to the wall. Never rejects: { ok, status, json, why } where why
  // is noanswer, refused or reply.
  function wled(method, p, body) {
    const own = method === 'POST' && p === '/json/state';
    if (own) { writeSeq += 1; lastWriteAt = now(); }
    return req(method, cfg.wledUrl + p, body, timeoutMs).then((r) => {
      if (!r || r.status < 200 || r.status >= 300) return { ok: false, why: 'refused' };
      if (method === 'GET' && (r.json === null || typeof r.json !== 'object')) return { ok: false, why: 'reply' };
      return { ok: true, json: r.json };
    }, () => ({ ok: false, why: 'noanswer' })).then((res) => {
      if (own) { writeSeq += 1; lastWriteAt = now(); noteWrite(body, res); }
      return res;
    });
  }

  // The hub's own write, into st.want (what the board should report). A body
  // that selects a preset brings the preset's own on, bri and effects: those
  // are not known until the next read. A write with no answer may or may not
  // have landed: its fields are not known either. A refused one changed nothing.
  function noteWrite(body, res) {
    if (!isObj(body) || (!res.ok && res.why === 'refused')) return;
    if (res.ok) restartLoose = false;
    const w = st.want || (st.want = {});
    if (Number.isInteger(body.ps) && body.ps >= 0) {
      // What the preset brings (on, bri, effects, colours, a playlist or
      // nightlight of its own) is learnt from the next read.
      st.want = res.ok ? { ps: body.ps, learn: true } : {};
      st.outside = res.ok ? null : st.outside;
      return;
    }
    delete w.ps; // the board may drop its preset number after any change
    ['on', 'bri'].forEach((k) => { if (body[k] !== undefined) { if (res.ok) w[k] = body[k]; else delete w[k]; } });
    // Brightness 0 turns WLED off (it reports on false and its last brightness).
    if (body.bri === 0 && body.on !== false) { delete w.bri; if (res.ok) w.on = false; else delete w.on; }
    if (Array.isArray(body.seg)) {
      const drop = (id) => ['fx', 'pal', 'col'].forEach((k) => { if (w[k]) delete w[k][id]; });
      body.seg.forEach((g, i) => {
        if (!isObj(g)) return;
        const id = String(Number.isInteger(g.id) ? g.id : i);
        if (g.stop === 0) { drop(id); return; }
        ['fx', 'pal'].forEach((k) => {
          if (g[k] === undefined) return;
          if (res.ok && isByte(g[k])) { w[k] = w[k] || {}; w[k][id] = g[k]; } else if (w[k]) delete w[k][id];
        });
        if (g.col !== undefined) {
          const c0 = Array.isArray(g.col) ? g.col[0] : null;
          if (res.ok && isColour(c0)) { w.col = w.col || {}; w.col[id] = c0.slice(); } else if (w.col) delete w.col[id];
        }
      });
    }
    if (res.ok) st.outside = null;
  }

  // WLED loads a preset a moment after it answers, and the load brings the
  // preset's own on and bri. So after a body that selects one, and before the
  // next body: wait, then read the state until it reports that preset (about
  // 2 s at most; a wall that does not say goes on after the wait).
  async function presetLanded(n) {
    await wait(settleMs);
    if (closed) return false;
    const tries = Math.max(1, Math.ceil(Math.max(0, PRESET_WAIT_MAX_MS - settleMs) / pollMs));
    for (let i = 0; i < tries; i++) {
      const r = await wled('GET', '/json/state');
      if (closed) return false;
      if (!r.ok) return false;
      if (r.json.ps === n) return true;
      await wait(pollMs);
    }
    log('moods: the preset did not report in time, going on');
    return false;
  }

  // POSTs the bodies in order; stops at the first that fails. A sequence once
  // started is sent to the end even when the hub closes meanwhile (the waits
  // are skipped then), so a preset mood cut short still gets its brightness cap.
  async function sendAll(bodies) {
    for (let i = 0; i < bodies.length; i++) {
      const r = await wled('POST', '/json/state', bodies[i]);
      if (!r.ok) {
        log(r.why === 'refused' ? 'moods: the wall refused a change' : 'moods: the wall did not answer');
        return { n: i, why: r.why };
      }
      if (Number.isInteger(bodies[i].ps) && i < bodies.length - 1) await presetLanded(bodies[i].ps);
    }
    return { n: bodies.length, why: '' };
  }

  function wallFailed(why, what) {
    st.last = { result: 'failed', at: now(), why: why || 'noanswer' };
    save();
    push();
    const words = why === 'refused' ? 'The wall refused the change.' : 'The wall did not answer.';
    return err(502, words + ' ' + what, { result: 'failed' });
  }

  /* --- the renderer and the director --- */

  function engineBusy() {
    if (!engineOn()) return false;
    const s = engine.status();
    return !!(s.running || (s.state && s.state !== 'off'));
  }

  function stopDirector() {
    dirGen += 1;
    dirHandles.forEach((h) => timers.clearTimeout(h));
    dirHandles.clear();
  }

  async function stopActive() {
    stopDirector();
    // Crescendo is drawn by the music-lights engine; the board stays in realtime a moment after its last packet.
    if (st.fx && st.fx.id === CR.CHOICE.id) drawnUntil = now() + DRAW_GRACE_MS;
    // A sunrise on its way up has no frames left to come: whatever follows (a
    // new mood, Off, or the wall not answering them) it no longer climbs.
    if (sunRunning()) st.current.lightStop = 'sunrise';
    upHandles.forEach((h) => timers.clearTimeout(h));
    upHandles.clear();
    if (engineBusy()) {
      await engine.stop().catch(() => ({ ok: false }));
      drawnUntil = now() + DRAW_GRACE_MS;
      log('moods: renderer stopped');
    }
    // A stop we asked for: the wall is on its own effects from here, even when
    // the set or Off that asked for it then fails.
    if (st.current && st.current.path === 'pi-drawn') st.current.path = 'wled-effects';
  }

  function startDirector(mood) {
    stopDirector();
    const gen = dirGen;
    const evs = (mood.render && mood.render.events) || {};
    const next = (name, a) => {
      const gap = Math.max(1000, Math.round((a[0] + rng() * (a[1] - a[0])) * 1000));
      const h = later(() => {
        dirHandles.delete(h);
        if (closed || gen !== dirGen || !st.current || st.current.id !== mood.id) return;
        if (now() < pausedUntil) { next(name, a); return; }
        queue(() => (gen === dirGen ? fire(mood, name, 1, false) : null)).catch(() => {
          log('moods: an automatic event could not be sent');
        }).then(() => { if (gen === dirGen && !closed) next(name, a); });
      }, gap);
      dirHandles.add(h);
    };
    Object.keys(evs).forEach((name) => {
      const a = evs[name] && evs[name].auto;
      if (Array.isArray(a) && a.length === 2 && a[1] >= a[0] && a[0] > 0) next(name, a);
    });
  }

  // Menorah lighting: the candles come on one step at a time (never faster than
  // LIGHT_STEP_MIN_MS), through the queue. Off, close, another set or a night
  // step end it (stopDirector). A brightness change since the set is kept:
  // each step sends the master brightness on now. A step the wall does not take
  // is tried once more a step later; failing again, the last step (every
  // candle) is sent once; failing too, the resource says partial.
  // st.current.lit is the step the wall has, kept in the state file.
  function startLighting(mood, light) {
    const gen = dirGen;
    const last = light.steps.length - 1;
    const live = () => !closed && gen === dirGen && !!st.current && st.current.id === mood.id;
    const run = (k, kind) => {
      const h = later(() => {
        dirHandles.delete(h);
        if (!live()) return;
        let n = light.steps[k].length;
        queue(() => {
          if (!live()) return null;
          const master = isByte(st.current.master) ? st.current.master : null;
          const bodies = light.steps[k].map((b) => (master !== null && isByte(b.bri) ? Object.assign({}, b, { bri: master }) : b));
          n = bodies.length;
          return sendAll(bodies);
        }).then((r) => r, () => ({ n: -1 })).then((r) => {
          if (!r || !live()) return;
          if (r.n === n) {
            st.current.lit = k;
            save();
            if (k >= last) log('moods: all candles lit');
            else run(k + 1, 'step');
            return;
          }
          if (kind === 'step') { log('moods: the wall did not take a candle, trying once more'); run(k, 'retry'); return; }
          if (kind === 'retry' && k < last) { log('moods: the wall did not take a candle again, lighting them all at once'); run(last, 'final'); return; }
          log('moods: the wall did not take the candles, lighting stopped');
          st.current.lightStop = 'candles';
          st.last = { result: 'partial', at: now(), why: 'candles' };
          save();
          push();
        });
      }, light.stepMs);
      dirHandles.add(h);
    };
    if (last >= 1) run(1, 'step');
  }

  // Sunrise: is one on its way up now?
  function sunRunning() {
    const c = st.current;
    return !!(c && isObj(c.sun) && !c.sun.done && !c.lightStop);
  }

  // The lamp and bars' look for frame k: the last one given at or before k (null before they join).
  function sunLookAt(mood, k) {
    for (let j = Math.min(k, SUN.steps(mood.sequence)); j >= 0; j--) {
      const l = SUN.goveeLook(mood, j);
      if (l) return l;
    }
    return null;
  }

  // Sunrise: whether the lamp and bars were on when it started (opt.lampsOn),
  // to check before they join. In memory only: after a restart no check.
  let sunLamps = null;   // { at, start: { lamp, bars } | null, checking }
  function sunLampsRead(at) {
    sunLamps = null;
    if (typeof o.lampsOn !== 'function') return;
    const mine = { at: at, start: null, checking: false };
    sunLamps = mine;
    Promise.resolve().then(() => o.lampsOn()).then((r) => { if (sunLamps === mine) mine.start = r || null; }, () => {});
  }
  // Was the lamp or the bars switched on or off between a and b? (Not known counts as no.)
  function lampsMoved(a, b) {
    return ['lamp', 'bars'].some((key) => a && b && typeof a[key] === 'boolean' && typeof b[key] === 'boolean' && a[key] !== b[key]);
  }

  // The lamp and bars for frame k, when they change there: given the look,
  // unless pairing is off for this mood, music lights are on, or (before
  // they first join) either was switched on or off another way since the
  // sunrise started.
  function sunGovee(mood, k) {
    const cur = st.current;
    const l = SUN.goveeLook(mood, k);
    if (!l || !lights || cur.govee === 'off' || cur.govee === 'none' || cur.govee === 'failed') return;
    // Set another way since they joined (a preset, Ambience, the Govee app): left alone from now on.
    if (cur.govee === 'set' && cur.look && lights.settings().look !== cur.look) {
      cur.govee = 'off';
      cur.look = '';
      log('moods: lamp and bars were set another way, the time lapse leaves them alone');
      return;
    }
    if (lights.settings().on) {
      if (cur.govee !== 'music') log('moods: lamp and bars left alone, music lights are on');
      cur.govee = 'music';
      return;
    }
    // Before they first join: switched on or off another way since the start? Left alone.
    const sl = sunLamps;
    if (cur.govee !== 'set' && sl && sl.at === cur.at && sl.start) {
      if (sl.checking) return;
      sl.checking = true;
      const gen = dirGen;
      Promise.resolve().then(() => o.lampsOn()).then((r) => r, () => null).then((r) => {
        sl.checking = false;
        if (closed || gen !== dirGen || sunLamps !== sl || st.current !== cur || !sunRunning()) return;
        const was = sl.start;
        sl.start = null;   // checked once; from here on as before
        if (lampsMoved(was, r)) {
          cur.govee = 'off';
          log('moods: lamp or bars switched on or off since the time lapse started, it leaves them alone');
          save();
          push();
          return;
        }
        sunGovee(mood, k);
      });
      return;
    }
    try {
      lights.change({ look: l.id }, 'mood');
      if (cur.govee !== 'set') log('moods: lamp and bars joined the time lapse');
      cur.look = l.id;
      cur.govee = 'set';
    } catch (e) {
      cur.govee = 'failed';
      log('moods: lamp and bars could not join the time lapse');
    }
  }

  // Sunrise: frame k is sent at set + k steps (timed from the set, so a slow
  // answer never stretches the climb), through the queue. A frame the wall
  // does not take is left: the next one carries every colour and the master
  // again. Three in a row not taken stop it (problem "sunrise").
  function startSunrise(mood) {
    const gen = dirGen;
    const q = mood.sequence;
    const last = SUN.steps(q);
    const t0 = st.current.at;
    sunLampsRead(t0);
    const live = () => !closed && gen === dirGen && !!st.current && st.current.id === mood.id && sunRunning();
    let misses = 0;
    const run = (k, retryMs) => {
      const h = later(() => {
        dirHandles.delete(h);
        if (!live()) return;
        let f = null;
        queue(() => {
          if (!live()) return null;
          f = SUN.frame(mood, ctxFor(mood, { briPct: st.current.bri }), k);
          if (checksOf([f.delta]).length) return { ok: false, why: 'checks' };
          return wled('POST', '/json/state', f.delta);
        }).then((r) => r, () => ({ ok: false })).then((r) => {
          if (!r || !live()) return;
          if (r.ok) {
            misses = 0;
            st.current.sun.k = k;
            st.current.master = f.bri;
          } else {
            misses += 1;
            log(r.why === 'checks' ? 'moods: a time lapse frame did not pass the safety checks' : 'moods: the wall did not take a time lapse frame');
            if (misses >= 3) {
              log('moods: the wall did not take the time lapse, it stopped');
              st.current.lightStop = 'sunrise';
              st.last = { result: 'partial', at: now(), why: 'sunrise' };
              save();
              push();
              return;
            }
            // The last frame not taken: tried again a step later (no next frame makes it up).
            if (k >= last) { run(k, SUN.stepMs(q)); return; }
          }
          sunGovee(mood, k);
          if (k >= last) {
            st.current.sun.done = true;
            log('moods: time lapse finished');
            save();
            push();
            return;
          }
          // The state file every minute (the frame only shows on ./hub; a restart stops it anyway).
          if (k % 6 === 0) save();
          run(k + 1);
        });
      }, retryMs || Math.max(0, t0 + k * SUN.stepMs(q) - now()));
      dirHandles.add(h);
    };
    if (last >= 1) run(1);
  }

  // One event: to the renderer when it runs, else the effects form to WLED.
  async function fire(mood, name, n, dry) {
    if (engineBusy() && engine.status().running) {
      if (dry) return { ok: true, dry: true, plan: { engine: { event: name, n } } };
      const r = await engine.event(name, n).catch(() => ({ ok: false }));
      if (r && r.ok) {
        log('moods: event cue sent to the renderer');
        cues[name] = (cues[name] || 0) + n;
        return { ok: true, result: 'ok', to: 'renderer', n };
      }
    }
    const cur = st.current || {};
    const eb = W.eventBodies(mood, name, ctxFor(mood, { briPct: cur.bri, night: cur.night }), rng);
    if (!eb) throw bad('this mood has no effects form for that event');
    const checks = checksOf([eb.down, eb.up]);
    if (checks.length) throw err(500, 'the event did not pass the safety checks; nothing was sent', { checks });
    if (dry) return { ok: true, dry: true, plan: { wled: [eb.down, eb.up].map((b) => ({ method: 'POST', path: '/json/state', body: b })), holdMs: eb.holdMs } };
    const r = await wled('POST', '/json/state', eb.down);
    if (!r.ok) {
      log(r.why === 'refused' ? 'moods: the wall refused an event' : 'moods: the wall did not answer an event');
      throw err(502, 'The wall did not take the event.', { result: 'failed' });
    }
    const gen = dirGen;
    const h = later(() => {
      upHandles.delete(h);
      if (closed) return;
      // Off, Wall off or another mood since the dim (stopDirector moved dirGen): no end sent.
      queue(() => (gen === dirGen ? wled('POST', '/json/state', eb.up) : { ok: true })).then((u) => {
        if (!u.ok) log('moods: the wall did not take the end of an event');
      });
    }, eb.holdMs);
    upHandles.add(h);
    cues[name] = (cues[name] || 0) + 1;
    log('moods: event dim sent to the wall');
    return { ok: true, result: 'ok', to: 'wall', n: 1, holdMs: eb.holdMs };
  }

  /* --- what the screens see --- */

  function lookOfMood(mood) {
    const g = C.goveeLook(mood);
    if (!g) return null;
    if (g.ref) return { id: g.ref, look: (lights && lights.lookById(g.ref)) || { id: g.ref } };
    return { id: g.id, look: g };
  }

  // The full looks of the moods that carry their own (id "mood-<id>"), for
  // the music lights store's extraLooks: found by id, never listed.
  function looks() {
    if (looksCache) return looksCache;
    const looksLib = require('../lights/looks');
    const out = [];
    (catalog ? catalog.moods : []).forEach((m) => {
      const g = C.goveeLook(m);
      if (!g || g.ref) return;
      try { out.push(looksLib.check(g, 'mood look')); } catch (e) { /* the data test catches these */ }
      // A sunrise's lamp and bars climb through looks of their own.
      SUN.looks(m).forEach((l) => {
        try { out.push(looksLib.check(l, 'sunrise look')); } catch (e) { /* the sunrise test catches these */ }
      });
    });
    looksCache = out;
    return out;
  }

  function tagsOf(mood, comp) {
    const t = [];
    const needs = mood.needs || {};
    if (needs.mic) t.push('mic');
    if (needs.song) t.push('song');
    if (mood.render && mood.render.type === 'pi-drawn' && engineOn()) {
      try {
        const plan = R.compileRender(mood, ctxFor(mood));
        if (engineFor(plan) && engine.can(plan).ok) t.push('pi');
      } catch (e) { /* not drawable */ }
    }
    if (comp && comp.approx.some((a) => a !== 'mic-unverified')) t.push('approx');
    return t;
  }

  // The list the screens draw. Menorah's preview and its night follow the day
  // and the night picked today, so the list is built again when either changes.
  function moodList() {
    const day = JSON.stringify([today(), st.nightPicked]);
    if (listCache && day === listDay) return listCache;
    if (!catalog) return [];
    listDay = day;
    listCache = C.visibleMoods(catalog).map((m) => {
      const ctx = ctxFor(m, { night: pickedToday(m) || undefined });
      let comp = null;
      let pv = null;
      try { comp = W.compileWled(m, ctx); } catch (e) { comp = null; }
      try { pv = P.previewOf(m, ctx); } catch (e) { pv = null; }
      const param = m.param ? copy(m.param) : null;
      // What a tap lights: the night picked today for the family, else tonight's
      // (8 outside Hanukkah). Screens show it on every Menorah card.
      if (param && param.night) param.night.tonight = pickedToday(m) || W.nightOf(m, ctx);
      return {
        id: m.id, name: m.name, es: m.es, desc: m.desc, descEs: m.descEs, group: m.group, sw: (m.sw || []).slice(0, 4),
        bri: m.bri, tags: tagsOf(m, comp), param, pv, family: m.family || null, sound: !!soundOf(m),
        facts: FACTS.copy(m.facts)
      };
    });
    return listCache;
  }

  function wallView() {
    if (!wallMap) return null;
    const zones = {};
    Object.keys(wallMap.zones).forEach((k) => { zones[k] = { r: copy(wallMap.zones[k].r), sure: wallMap.zones[k].sure !== false }; });
    return { leds: wallMap.leds, zones, menorah: { candles: copy(wallMap.menorah.candles), shamash: copy(wallMap.menorah.shamash) }, geometry: copy(wallMap.geometry) };
  }

  function stale() {
    const c = st.current || st.fx;
    if (!c) return false;
    // A sunrise on its way up changes the wall every few seconds itself.
    if (sunRunning()) return false;
    const seen = wledSeen();
    if (!seen || !seen.reachable) return false;
    if (JSON.stringify(seen) === seenAtSet) return false; // no read since the mood was set
    if (seen.on === false) return true;
    return c.master != null && typeof seen.bri === 'number' && Math.abs(seen.bri - c.master) > STALE_BRI;
  }

  /* --- the watcher: is the wall still what the hub sent? --- */

  // The hub holds the wall: a mood, a wall effect, Wall off or sections, a Vibes look.
  function held() { return !!(st.current || st.fx || st.base || st.raw); }
  const watchOn = () => watchMs > 0 && !!cfg.wledUrl && !catProblem && !cfg.dry;

  // What to compare when st.want says nothing yet (a state file from before it).
  function wantNow() {
    if (st.want) return st.want;
    if (st.base === 'off') return { on: false };
    if (st.current || st.fx || st.base) {
      const m = (st.current || st.fx || {}).master;
      return isByte(m) && !(st.current && st.current.path === 'pi-drawn') ? { on: true, bri: m } : { on: true };
    }
    return {};
  }

  // The hub draws on the wall itself now (the renderer, a Pi-drawn mood, Crescendo).
  function hubDraws() {
    const d = engineBusy() || !!(st.current && st.current.path === 'pi-drawn') || !!(st.fx && st.fx.id === CR.CHOICE.id);
    if (d) drawnUntil = now() + DRAW_GRACE_MS;
    return d;
  }

  // Something draws on the wall by itself now: 'own' when the hub started it
  // (its renderer or Crescendo, realtime within the grace after they stop, a
  // playlist or nightlight that a preset the hub loaded started); then only
  // on/off says anything. 'realtime' | 'playlist' | 'nightlight' when something
  // outside the hub started it (the WLED app, Home Assistant, LedFx, xLights): an
  // outside change. '' when nothing draws by itself.
  function drawing(seen, w) {
    if (hubDraws()) return 'own';
    if (seen.live === true) return now() < drawnUntil ? 'own' : 'realtime';
    if (Number.isInteger(seen.pl) && seen.pl >= 0) return w.pl === true ? 'own' : 'playlist';
    if (isObj(seen.nl) && seen.nl.on === true) return w.nl === true ? 'own' : 'nightlight';
    return '';
  }

  // The first colour of a segment as the board reports it, against the one sent.
  function colourDiffers(a, b) {
    if (!isColour(a) || !isColour(b)) return false;
    for (let i = 0; i < 3; i++) if (Math.abs(a[i] - b[i]) > COL_TOL) return true;
    return a.length === 4 && b.length === 4 && Math.abs(a[3] - b[3]) > COL_TOL;
  }

  // A read of /json/state against what the hub sent. '' when it matches (a field
  // not known yet is taken from the read), else what differs: on, bri, preset,
  // effect, palette, colour, or something outside drawing (realtime, playlist, nightlight).
  // loose: only on/off counts (after a restart part way up a sunrise).
  function differs(seen, loose) {
    if (!isObj(seen) || typeof seen.on !== 'boolean') return '';
    const w = st.want ? st.want : (st.want = Object.assign({}, wantNow()));
    if (typeof w.on === 'boolean') { if (seen.on !== w.on) return 'on'; } else w.on = seen.on;
    const segs = Array.isArray(seen.seg) ? seen.seg.filter(isObj) : [];
    const mid = Number.isInteger(seen.mainseg) ? seen.mainseg : (segs[0] && Number.isInteger(segs[0].id) ? segs[0].id : 0);
    const main = segs.filter((g) => g.id === mid)[0] || null;
    const k = String(mid);
    const take = () => {
      if (isByte(seen.bri)) w.bri = seen.bri;
      if (Number.isInteger(seen.ps)) w.ps = seen.ps;
      if (main && isByte(main.fx)) { w.fx = w.fx || {}; w.fx[k] = main.fx; }
      if (main && isByte(main.pal)) { w.pal = w.pal || {}; w.pal[k] = main.pal; }
      if (main && Array.isArray(main.col) && isColour(main.col[0])) { w.col = w.col || {}; w.col[k] = main.col[0].slice(); }
    };
    // Off: the board reports the last brightness it had, and nothing else shows.
    if (seen.on === false) return '';
    // The first read after a preset the hub loaded: did it start a playlist or nightlight of its own?
    if (w.learn) {
      w.pl = Number.isInteger(seen.pl) && seen.pl >= 0;
      w.nl = isObj(seen.nl) && seen.nl.on === true;
      delete w.learn;
    }
    if (loose) { take(); return ''; }
    const dr = drawing(seen, w);
    if (dr === 'own') { take(); return ''; }
    if (dr) return dr;
    let d = '';
    if (isByte(seen.bri)) { if (isByte(w.bri)) { if (Math.abs(seen.bri - w.bri) > STALE_BRI) d = d || 'bri'; } else w.bri = seen.bri; }
    // Only a preset number the hub did not load counts (-1 means none, which any change may bring).
    if (Number.isInteger(seen.ps)) { if (Number.isInteger(w.ps) && seen.ps > 0 && seen.ps !== w.ps) d = d || 'preset'; else if (!Number.isInteger(w.ps) || seen.ps <= 0) w.ps = seen.ps; }
    if (main && isByte(main.fx)) {
      if (w.fx && isByte(w.fx[k])) { if (main.fx !== w.fx[k]) d = d || 'effect'; } else { w.fx = w.fx || {}; w.fx[k] = main.fx; }
    }
    if (main && isByte(main.pal)) {
      if (w.pal && isByte(w.pal[k])) { if (main.pal !== w.pal[k]) d = d || 'palette'; } else { w.pal = w.pal || {}; w.pal[k] = main.pal; }
    }
    const c0 = main && Array.isArray(main.col) ? main.col[0] : null;
    if (isColour(c0)) {
      if (w.col && isColour(w.col[k])) { if (colourDiffers(c0, w.col[k])) d = d || 'colour'; } else { w.col = w.col || {}; w.col[k] = c0.slice(); }
    }
    return d;
  }

  // What the hub holds, as one word: it moves whenever current, fx, base or raw
  // change (a new mood, effect or look carries a new time), also without a
  // write to the board (followFx's "switched off outside" forgetting). A read
  // started under one generation never lets go of another.
  function heldGen() {
    const at = (x) => (x ? [x.id || '', x.at || 0] : null);
    return JSON.stringify([at(st.current), at(st.fx), st.base || '', st.raw ? st.raw.at || 0 : null, st.offAt || 0]);
  }

  // The wall was changed outside the hub: let go, never fight. Everything the
  // hub runs on the wall stops, what it held is forgotten, no lights command is
  // sent to the board (/json/state), and nothing turns it back on by itself.
  async function letGo(why, restart) {
    const cur = st.current || st.fx;
    const clearLook = !!(cur && cur.look && lights && lights.settings().look === cur.look);
    await stopActive();
    if (clearLook) {
      try { lights.change({ look: '' }); log('moods: lamp and bars preset cleared'); } catch (e) { log('moods: lamp and bars preset could not be cleared'); }
    }
    st.current = null;
    st.fx = null;
    st.base = null;
    st.raw = null;
    st.snapshot = null;
    st.snapBase = null;
    st.want = null;
    st.outside = { at: now() };
    st.offAt = now();
    save();
    push();
    log(restart ? 'moods: the wall changed while the hub was away (' + why + '); what it held is forgotten'
      : 'moods: the wall was changed outside the hub (' + why + '); let go');
    return { ok: true, result: 'let-go', why };
  }

  // One look at the board. Skipped while a change is queued, just after the
  // hub's own write, and dropped when a write overtook it; a wall that does not
  // answer says nothing (it is not an outside change).
  async function watchOnce() {
    if (closed || !held() || busy > 0 || now() - lastWriteAt < watchSettle) return 'skip';
    const seq = writeSeq;
    const gen = heldGen();
    const r = await wled('GET', '/json/state');
    const moved = () => closed || !held() || seq !== writeSeq || gen !== heldGen();
    if (busy > 0 || moved()) return 'skip';
    if (!r.ok) return 'noanswer';
    // After a restart part way up a sunrise, loose until the first read that answers.
    const loose = restartLoose;
    restartLoose = false;
    const d = differs(r.json, loose);
    if (!d) return 'same';
    return queue(() => (moved() ? 'skip' : letGo(d, false).then(() => 'let-go')));
  }

  function watchSync() {
    if (closed || !watchOn() || !held()) {
      if (watchH) { timers.clearTimeout(watchH); watchH = null; }
      return;
    }
    if (watchH || restartCheck) return;
    watchH = later(() => {
      watchH = null;
      watchOnce().catch(() => 'skip').then(() => watchSync());
    }, watchMs);
  }

  // At start: a held wall is read once before it is believed. Nothing is sent.
  function checkAfterRestart() {
    restartCheck = true;
    return queue(async () => {
      if (closed || !held()) return 'nothing';
      const r = await wled('GET', '/json/state');
      if (closed || !held()) return 'nothing';
      // Part way up a sunrise the saved frame may be behind (saved every 6th
      // frame): only on/off counts, until the first read that answers.
      restartLoose = !!(st.current && isObj(st.current.sun));
      if (!r.ok) { log('moods: the wall did not answer at start; what the hub held is kept for now'); return 'noanswer'; }
      const d = differs(r.json, restartLoose);
      restartLoose = false;
      if (!d) { save(); return 'same'; }
      await letGo(d, true);
      return 'let-go';
    }).catch(() => 'skip').finally(() => { restartCheck = false; watchSync(); });
  }

  function nowOf() {
    const c = st.current;
    const f = st.fx;
    // A wall effect: no mood is on (id stays "off", so a screen that does not know
    // effects yet shows no mood); wall says "fx:<id>" and fx is the id alone.
    if (!c && f) return { id: 'off', bri: f.bri, path: 'wled-effects', approx: f.approx.slice(), night: null, pair: st.pair, govee: '', stale: stale(), at: f.at, sound: '', wall: 'fx:' + f.id, fx: f.id };
    if (!c) return Object.assign(offNow(st.pair), { at: st.offAt || 0 }, st.base ? { wall: st.base } : {});
    return { id: c.id, bri: c.bri, path: c.path, approx: c.approx.slice(), night: c.night, pair: st.pair, govee: c.govee, stale: stale(), at: c.at, sound: c.sound || '' };
  }

  function build() {
    let state = 'ok';
    let problem = '';
    if (catProblem) { state = 'error'; problem = catProblem; } else if (!cfg.wledUrl) { state = 'notset'; problem = cfg.wledProblem || 'nowled'; } else if (st.last && st.last.result === 'failed') { state = 'error'; problem = st.last.why || 'noanswer'; } else if (st.current && st.current.lightStop) problem = st.current.lightStop; // Menorah lighting stopped short (a brightness change keeps it)
    const moods = moodList().map((m) => Object.assign({}, m, { bri: st.briByMood[m.id] || m.bri }));
    return { state, problem, now: nowOf(), moods, wall: wallView(), last: st.last ? { result: st.last.result, at: st.last.at } : null };
  }

  function push() {
    if (closed) return false;
    watchSync();
    const next = build();
    const sig = JSON.stringify(next);
    if (sig === lastSig) return false;
    let held = '';
    try { held = JSON.stringify(current()); } catch (e) { held = ''; }
    lastSig = sig;
    if (held === sig) return false;
    try { put(next); } catch (e) { /* the server logged it */ }
    return true;
  }

  /* --- the calls --- */

  // A sunrise's frames for a set: the first body, the safety checks of every
  // frame, and what a dry run shows (a few frames and when the lamp and bars join).
  function sunPlan(mood, ctx) {
    const q = mood.sequence;
    const n = SUN.steps(q);
    let checks = [];
    let first = null;
    let firstBri = null;
    let maxMa = 0;
    const samples = [];
    const perMin = 60 / q.stepSeconds;
    for (let k = 0; k <= n; k++) {
      const f = SUN.frame(mood, ctx, k);
      if (k === 0) { first = f.full; firstBri = f.bri; }
      checks = checks.concat(checksOf(k === 0 ? [f.full] : [f.delta]));
      maxMa = Math.max(maxMa, Math.round(W.budgetMa(f.full, ctx)));
      if (k % (perMin * 5) === 0 || k === SUN.goveeFrom(q) || k === n) samples.push({ minute: Math.round(k / perMin * 10) / 10, bri: f.bri, color: f.color });
    }
    const govee = [];
    for (let k = 0; k <= n; k++) {
      const l = SUN.goveeLook(mood, k);
      if (l && (govee.length === 0 || k === n)) govee.push({ minute: Math.round(k / perMin * 10) / 10, lamp: l.lamp, bars: l.bars });
    }
    return {
      first, firstBri, checks,
      dry: { kind: 'sunrise', minutes: q.minutes, stepMs: SUN.stepMs(q), steps: n, maxMa, budgetMa: wallMap.power.budgetMa, frames: samples, govee }
    };
  }

  async function doSet(id, opt) {
    needWall();
    const mood = moodOf(id);
    const x = opt || {};
    if (x.bri !== undefined && x.bri !== null) briArg(x.bri);
    if (x.night !== undefined && x.night !== null) {
      const p = mood.param && mood.param.night;
      if (!p) throw bad('only Menorah takes a night');
      if (!Number.isInteger(x.night) || x.night < p.min || x.night > p.max) throw bad('"night" must be a whole number from ' + p.min + ' to ' + p.max);
    }
    if (x.pair !== undefined && x.pair !== null && typeof x.pair !== 'boolean') throw bad('"pair" must be true or false');
    if (x.sound !== undefined && x.sound !== null && typeof x.sound !== 'boolean') throw bad('"sound" must be true or false');
    const snd = soundOf(mood);
    if (x.sound === true && !snd) throw bad('this mood has no sound yet');
    // With sound: as asked; not said: kept when the same mood is set again
    // (a night or brightness step), else none. A tap with no choice is lights only.
    let soundId = '';
    if (x.sound === true) soundId = snd.id;
    else if ((x.sound === undefined || x.sound === null) && snd && st.current && st.current.id === mood.id && st.current.sound === snd.id) soundId = snd.id;
    const dry = x.dry === true || cfg.dry;
    const pct = Number.isInteger(x.bri) ? x.bri : (st.briByMood[mood.id] || mood.bri);
    // Menorah's night: as sent; else the night a person picked today for this
    // family (screens send it only when stepped; HA, ./hub and the mailbox too),
    // on the same civil date only; else tonight's (nightFor), else 8 (compile's
    // nightOf does those two). A computed night is never carried to another day.
    let night = Number.isInteger(x.night) ? x.night : undefined;
    if (night === undefined) night = pickedToday(mood) || undefined;
    const ctx = ctxFor(mood, { briPct: pct, night });
    const comp = W.compileWled(mood, ctx);
    const light = lightingOf(mood, ctx);
    const sun = SUN.isSunrise(mood) ? sunPlan(mood, ctx) : null;
    const first = light ? light.steps[0] : sun ? [sun.first] : comp.bodies;
    let checks = checksOf(comp.bodies);
    if (light) light.steps.forEach((b) => { checks = checks.concat(checksOf(b)); });
    if (sun) checks = checks.concat(sun.checks);
    const plan = mood.render && mood.render.type === 'pi-drawn' ? R.compileRender(mood, ctx) : null;
    const can = engineFor(plan) ? engine.can(plan) : null;
    const tune = st.tune[mood.id] || {};
    const pairOn = typeof x.pair === 'boolean' ? x.pair : st.pair;
    let govee = { word: 'off' };
    if (pairOn) {
      const lk = lookOfMood(mood);
      if (!lk || !lights) govee = { word: 'none' };
      else if (lights.settings().on) govee = { word: 'music' };
      else if (sun) govee = { word: 'later' }; // they join part way (sunGovee)
      else govee = { word: 'set', id: lk.id, look: lk.look };
    }
    const events = {};
    const evs = (mood.render && mood.render.events) || {};
    Object.keys(evs).forEach((k) => { if (Array.isArray(evs[k].auto)) events[k] = { auto: evs[k].auto.slice() }; });

    if (dry) {
      log('moods: dry run, nothing sent');
      return {
        ok: checks.length === 0, dry: true,
        plan: {
          wled: first.map((b) => ({ method: 'POST', path: '/json/state', body: b })),
          sequence: light ? { stepMs: light.stepMs, steps: light.steps.length - 1 } : sun ? sun.dry : null,
          reads: st.snapshot ? [] : [{ method: 'GET', path: '/json/state' }],
          govee: govee.word === 'set' ? { look: govee.look } : govee.word === 'music' ? { skip: 'music' } : govee.word === 'later' ? { later: sun.dry.govee } : null,
          engine: can ? (can.ok ? { kind: engine.kind, args: engine.argsFor(plan, tune), env: ['WLED_HOST'] } : { kind: engine.kind, refused: can.why }) : null,
          events, budget: comp.budget, checks, approx: comp.approx, sound: soundId || null
        }
      };
    }
    if (checks.length) {
      log('moods: a mood did not pass the safety checks, nothing sent');
      throw err(500, 'the mood did not pass the safety checks; nothing was sent', { checks });
    }

    alive();
    if (!st.snapshot) {
      const r = await wled('GET', '/json/state');
      alive();
      if (!r.ok) throw wallFailed(r.why, 'Nothing changed.');
      st.snapshot = cleanSnapshot(r.json);
      st.snapBase = st.base; // the wall look the snapshot holds, for Mood off to say again
      log('moods: snapshot taken (' + plural((st.snapshot.seg || []).length, 'segment') + ')');
      save();
    }
    await stopActive();
    alive();
    const sent = await sendAll(first);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, 'Nothing changed.');
    const result = sent.n === first.length ? 'ok' : 'partial';

    let gWord = govee.word;
    if (gWord === 'set') {
      try {
        lights.change({ look: govee.id }, 'mood');
        log('moods: lamp and bars paired');
      } catch (e) {
        gWord = 'failed';
        log('moods: lamp and bars could not be paired');
      }
    } else if (gWord === 'music') {
      log('moods: lamp and bars left alone, music lights are on');
    }
    // keepPair: a one-off pairing (Vibes' Whole room looks) that leaves the saved choice as it is.
    if (typeof x.pair === 'boolean' && x.keepPair !== true) st.pair = x.pair;
    if (Number.isInteger(x.bri)) st.briByMood[mood.id] = x.bri;
    if (Number.isInteger(x.night)) st.nightPicked = { n: x.night, date: dayKey(today()), key: nightKey(mood) };

    let pathWord = 'wled-effects';
    let engineOut = null;
    if (can && !can.ok) engineOut = { ok: false, why: can.why };
    if (result === 'ok' && can && can.ok) {
      await wait(ENGINE_LEAD_MS);
      alive();
      const r = await engine.start(plan, tune).catch(() => ({ ok: false, why: 'the renderer could not start' }));
      if (closed) {
        // close() ran while it started: stop it again, nothing is left behind.
        if (engineBusy()) await engine.stop().catch(() => ({ ok: false }));
        alive();
      }
      if (r && r.ok) {
        pathWord = 'pi-drawn';
        engineOut = { ok: true };
        log('moods: renderer started');
      } else {
        engineOut = { ok: false, why: (r && r.why) || 'the renderer could not start' };
        log('moods: renderer refused, the wall plays the effects form');
      }
    }
    // The same mood set again with its sound kept goes on playing, not from the start.
    const prevSound = st.current && st.current.id === mood.id && st.current.sound === soundId ? st.current.soundAt : 0;
    st.current = {
      id: mood.id, at: now(), path: pathWord, bri: pct, night: W.nightOf(mood, ctx), master: masterOf(comp.bodies),
      look: gWord === 'set' ? govee.id : '', govee: gWord, approx: comp.approx.slice()
    };
    if (soundId) { st.current.sound = soundId; st.current.soundAt = prevSound || st.current.at; }
    if (light) st.current.lit = 0;
    if (light && result === 'partial') st.current.lightStop = 'candles';
    if (sun) {
      st.current.sun = { k: 0, done: false };
      st.current.master = sun.firstBri;
      if (result === 'partial') st.current.lightStop = 'sunrise';
    }
    st.offAt = 0;
    st.base = null;
    st.raw = null;
    st.fx = null;
    // Menorah lighting cut short at the set: the shamash may be alone, no candles follow.
    st.last = { result, at: now(), why: result === 'partial' && light ? 'candles' : result === 'partial' && sun ? 'sunrise' : '' };
    const seen = wledSeen();
    seenAtSet = seen ? JSON.stringify(seen) : null;
    startDirector(mood);
    if (light && result === 'ok') startLighting(mood, light);
    if (sun && result === 'ok') startSunrise(mood);
    save();
    push();
    log('moods: mood set (' + sent.n + ' of ' + plural(first.length, 'body') + ' sent, ' + (pathWord === 'pi-drawn' ? 'Pi-drawn' : 'effects form') + (soundId ? ', with sound' : '') + ')');
    const out = { ok: true, result, now: nowOf(), budget: comp.budget, approx: comp.approx, govee: gWord };
    if (engineOut) out.engine = engineOut;
    if (light) out.sequence = { stepMs: light.stepMs, steps: light.steps.length - 1 };
    if (sun) out.sequence = { kind: 'sunrise', stepMs: SUN.stepMs(mood.sequence), steps: SUN.steps(mood.sequence), endsAt: st.current.at + SUN.totalMs(mood.sequence) };
    if (sun && result === 'partial') out.message = 'Only part of the first frame reached the wall, so the sunrise did not start. Set it again.';
    if (light && result === 'partial') out.message = 'Only part of it reached the wall (the shamash may be alone), so the candles were not lit. Set it again.';
    if (engineOut && !engineOut.ok) out.message = 'The Pi-drawn form did not start (' + engineOut.why + '); the wall plays the effects form.';
    return out;
  }

  async function doOff(opt) {
    needWall();
    const dry = (opt && opt.dry === true) || cfg.dry;
    const cur = st.current || st.fx;
    if (!cur && !st.snapshot) {
      return dry ? { ok: true, dry: true, plan: { wled: [], govee: null, engine: null } } : { ok: true, result: 'ok', nothing: true, now: nowOf() };
    }
    let bodies = W.restoreBodies(st.snapshot, wallMap);
    if (checksOf(bodies).length) {
      bodies = W.restoreBodies(null, wallMap);
      log('moods: the snapshot could not be put back as it was, the live preset is used');
    }
    const clearLook = !!(cur && cur.look && lights && lights.settings().look === cur.look);
    if (dry) {
      log('moods: dry run, nothing sent');
      return {
        ok: true, dry: true,
        plan: { wled: bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })), govee: clearLook ? { clear: cur.look } : null, engine: engineBusy() ? { stop: true } : null }
      };
    }
    await stopActive();
    alive();
    const sent = await sendAll(bodies);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, cur ? 'It still shows the mood.' : 'Nothing changed.');
    const result = sent.n === bodies.length ? 'ok' : 'partial';
    if (clearLook) {
      try { lights.change({ look: '' }); log('moods: lamp and bars preset cleared'); } catch (e) { log('moods: lamp and bars preset could not be cleared'); }
    }
    st.current = null;
    st.fx = null;
    st.raw = null;
    // Put back as it was: the wall look it held (Wall off, Wall sections) is on again.
    st.base = result === 'ok' ? st.snapBase : null;
    if (result === 'ok') { st.snapshot = null; st.snapBase = null; }
    st.offAt = now();
    st.last = { result, at: now(), why: '' };
    save();
    push();
    log('moods: wall put back (' + sent.n + ' of ' + plural(bodies.length, 'body') + ' sent)');
    return { ok: true, result, now: nowOf() };
  }

  // The wall's own looks (Wall off, Wall sections): whatever is on stops (the
  // director, the renderer, the lamp and bars' paired look) and the wall turns
  // off, or loads the Wall sections preset. Unlike Off ("Mood off"), nothing is
  // put back: the snapshot is dropped, so the next mood takes a new one and its
  // Off returns to this look.
  async function doBase(word, opt) {
    needWall();
    if (BASES.indexOf(word) < 0) throw bad('"wall" must be "off" or "sections"');
    const dry = (opt && opt.dry === true) || cfg.dry;
    const ps = wallMap.live.sectionsPreset;
    if (word === 'sections' && !Number.isInteger(ps)) throw err(409, 'the Wall sections preset is not set in the wall map');
    const bodies = word === 'off' ? [{ on: false }] : [{ on: true, ps }];
    const checks = checksOf(bodies);
    if (checks.length) throw err(500, 'the change did not pass the safety checks; nothing was sent', { checks });
    const cur = st.current || st.fx;
    const clearLook = !!(cur && cur.look && lights && lights.settings().look === cur.look);
    if (dry) {
      log('moods: dry run, nothing sent');
      return { ok: true, dry: true, plan: { wled: bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })), govee: clearLook ? { clear: cur.look } : null, engine: engineBusy() ? { stop: true } : null } };
    }
    await stopActive();
    alive();
    const sent = await sendAll(bodies);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, cur ? 'It still shows the mood.' : 'Nothing changed.');
    if (clearLook) {
      try { lights.change({ look: '' }); log('moods: lamp and bars preset cleared'); } catch (e) { log('moods: lamp and bars preset could not be cleared'); }
    }
    st.current = null;
    st.fx = null;
    st.snapshot = null;
    st.snapBase = null;
    st.base = word;
    st.raw = null;
    st.offAt = now();
    st.last = { result: 'ok', at: now(), why: '' };
    save();
    push();
    log(word === 'off' ? 'moods: wall turned off' : 'moods: wall sections on');
    return { ok: true, result: 'ok', wall: word, now: nowOf() };
  }

  // A Vibes wall look (a chip, a scene's wall part, ./hub ambience mood): one
  // raw WLED body through the one door. Like Wall off: whatever is on stops,
  // the snapshot is dropped (nothing to put back), and the hub holds the wall
  // as a Vibes look (st.raw) for the watcher. Safety checks first; nothing is
  // sent when they fail.
  async function doRaw(body, opt) {
    needWall();
    if (!isObj(body)) throw bad('send a WLED state body');
    const dry = (opt && opt.dry === true) || cfg.dry;
    // Its own checks, as pi/ambience.js checks a Vibes look (not a mood's
    // stricter checkState): what used to reach the wall straight still does.
    const nb = rawBody(body);
    const checks = nb.checks;
    const bodies = nb.body ? [nb.body] : [];
    if (checks.length) {
      log('moods: a Vibes wall look did not pass the safety checks, nothing sent');
      throw err(422, 'the wall look did not pass the safety checks; nothing was sent', { checks });
    }
    const cur = st.current || st.fx;
    const clearLook = !!(cur && cur.look && lights && lights.settings().look === cur.look);
    if (dry) {
      log('moods: dry run, nothing sent');
      return { ok: true, dry: true, plan: { wled: bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })), govee: clearLook ? { clear: cur.look } : null, engine: engineBusy() ? { stop: true } : null } };
    }
    alive();
    await stopActive();
    alive();
    const sent = await sendAll(bodies);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, cur ? 'It still shows the mood.' : 'Nothing changed.');
    if (clearLook) {
      try { lights.change({ look: '' }); log('moods: lamp and bars preset cleared'); } catch (e) { log('moods: lamp and bars preset could not be cleared'); }
    }
    st.current = null;
    st.fx = null;
    st.snapshot = null;
    st.snapBase = null;
    st.base = null;
    st.raw = { at: now() };
    st.offAt = now();
    st.last = { result: 'ok', at: now(), why: '' };
    save();
    push();
    log('moods: a Vibes wall look was sent (1 body)');
    return { ok: true, result: 'ok', now: nowOf() };
  }


  /* --- wall effects --- */

  // What a screen or ./hub moods fx shows: every effect and saved preset, in the file's order.
  function effectsList() {
    if (!fxData) return { colorSets: [], items: [], builtIn: [] };
    const sets = fxData.colorSets.map((c) => ({ id: c.id, name: c.name, es: c.es, col: c.col.slice(), pick: c.pick }));
    const rows = fxData.effects.map((e) => {
      const set = e.via === 'own' ? null : FX.colorSetOf(fxData, e.colors);
      return { id: e.id, kind: 'effect', group: e.group, name: e.name, es: e.es, desc: e.desc, descEs: e.descEs, via: e.via, colors: e.colors || '', swatch: set ? set.col.slice() : e.swatch.slice(), speed: e.sx, strength: e.ix, bri: e.bri, mic: e.mic === true, facts: FACTS.copy(e.facts) };
    }).concat(fxData.presets.map((e) => ({ id: e.id, kind: 'preset', group: 'saved', name: e.name, es: e.es, desc: e.desc, descEs: e.descEs, via: 'own', colors: '', swatch: e.swatch.slice(), speed: null, strength: null, bri: null, mic: false, facts: FACTS.copy(e.facts) })));
    // The wall picks drawn in code (Crescendo, Wall sections): only their facts.
    const builtIn = (fxData.builtIn || []).map((e) => ({ id: e.id, name: e.name, facts: FACTS.copy(e.facts) }));
    return { colorSets: sets, items: rows, builtIn };
  }

  function fxArgs(x) {
    const o = x || {};
    if (o.colors !== undefined && o.colors !== null && (typeof o.colors !== 'string' || !ID_RE.test(o.colors) || !FX.colorSetOf(fxData, o.colors))) throw bad('there is no color set with that id (./hub moods fx lists them)');
    if (o.bri !== undefined && o.bri !== null) briArg(o.bri);
    ['speed', 'strength'].forEach((k) => { if (o[k] !== undefined && o[k] !== null && !isByte(o[k])) throw bad('"' + k + '" must be a whole number from 0 to 255'); });
    return o;
  }

  // The board's own list of names (effects, palettes) or saved presets, by name.
  // Returns { ok, why, list }: list is an array of names (index = number) or,
  // for presets, { number: name }.
  async function boardNames(what) {
    const p = what === 'presets' ? '/presets.json' : '/json/' + what;
    const r = await wled('GET', p);
    if (!r.ok) return { ok: false, why: r.why };
    if (what === 'presets') {
      const out = {};
      if (isObj(r.json)) Object.keys(r.json).forEach((k) => { const v = r.json[k]; if (/^\d+$/.test(k) && isObj(v) && typeof v.n === 'string') out[k] = v.n; });
      return { ok: true, list: out };
    }
    return { ok: true, list: Array.isArray(r.json) ? r.json.map((n) => (typeof n === 'string' ? n : '')) : [] };
  }
  const indexOfName = (list, name) => {
    const k = FX.nameKey(name);
    if (Array.isArray(list)) { for (let i = 0; i < list.length; i++) if (FX.nameKey(list[i]) === k) return i; return -1; }
    const ks = Object.keys(list || {}).filter((n) => FX.nameKey(list[n]) === k);
    return ks.length ? Number(ks[0]) : -1;
  };

  // Plays one of the board's own effects, or selects one of its saved presets
  // (never writes one), on the wall only: the lamp and bars are left alone.
  // id null = the effect on now (a new color set, speed or strength).
  async function doFx(id, opt) {
    needWall();
    if (!fxData) throw err(503, 'the wall effects list could not be read on the Pi (pi/moods/effects.json)');
    const x = fxArgs(opt);
    const dry = x.dry === true || cfg.dry;
    const own = st.fx;
    const named = id !== undefined && id !== null;   // an effect asked for by name is that caller's own pick
    if (id === undefined || id === null) {
      if (!own) throw err(409, 'no wall effect is on; say which one (./hub moods fx lists them)');
      if (own.id === CR.CHOICE.id) throw err(409, 'Crescendo has no colors, speed or strength (only a brightness: ./hub moods bri)');
      id = own.id;
    }
    if (typeof id !== 'string' || !ID_RE.test(id)) throw bad('send an effect id, like ripple-peak (./hub moods fx)');
    if (id === CR.CHOICE.id) throw err(409, 'Crescendo plays only with Lights follow (the Now Playing bulb, or Home Assistant\'s Lights follow + Crescendo)');
    const e = FX.byId(fxData, id);
    if (!e) throw bad('there is no wall effect with that id (./hub moods fx)');
    const same = !!own && own.id === id;
    if (e.kind === 'preset' && (x.colors || x.speed !== undefined || x.strength !== undefined)) throw bad('a saved preset on the board takes only a brightness');
    if (e.via === 'own' && x.colors) throw bad('this effect keeps its own colors');
    const pr = st.probe || {};
    if (e.mic && pr.mic === false) throw err(409, 'this effect listens to sound and the board has no microphone on (./hub moods probe)');
    // Not said: kept when the same effect is changed (a color, a speed, a brightness), else the file's own.
    const colors = x.colors || (same && own.colors ? own.colors : e.colors || '');
    const pct = Number.isInteger(x.bri) ? x.bri : (same && own.bri ? own.bri : e.bri || 40);
    const speed = isByte(x.speed) ? x.speed : (same && isByte(own.speed) ? own.speed : e.sx);
    const strength = isByte(x.strength) ? x.strength : (same && isByte(own.strength) ? own.strength : e.ix);
    const ctx = ctxFor(null, { briPct: pct });
    const bodies = [];
    let pick = null;
    let resolved = false;
    let need = [];
    let comp = null;
    let capPs = null;
    let fxId = null;
    let palId = null;
    let psNo = null;
    // Names are looked up on the board when it is set; a dry run uses what the
    // last probe read, else only says what it would read.
    const dryFx = Array.isArray(pr.fx) ? pr.fx : null;
    const dryPal = Array.isArray(pr.pal) ? pr.pal : null;
    if (e.kind === 'effect') {
      need = ['/json/effects'].concat(e.via === 'palette' ? ['/json/palettes'] : []);
      pick = { sx: speed, ix: strength, flash: e.flash === true };
      const c = FX.pickColors(fxData, e, colors);
      pick.col = c.col;
      pick.peak = c.peak;
      if (dry) {
        if (dryFx && (e.via !== 'palette' || dryPal)) {
          fxId = indexOfName(dryFx, e.fx);
          palId = e.via === 'palette' ? indexOfName(dryPal, fxData.palette) : null;
          resolved = fxId >= 0;
        }
      } else {
        alive();
        const fl = await boardNames('effects');
        alive();
        if (!fl.ok) throw wallFailed(fl.why, 'Nothing changed.');
        fxId = indexOfName(fl.list, e.fx);
        if (fxId < 0) throw err(409, 'the board has no effect called ' + e.fx + ' (its firmware may name it differently)');
        if (e.via === 'palette') {
          const pl = await boardNames('palettes');
          alive();
          if (!pl.ok) throw wallFailed(pl.why, 'Nothing changed.');
          palId = indexOfName(pl.list, fxData.palette);
          if (palId < 0) throw err(409, 'the board has no palette called ' + fxData.palette);
        }
        resolved = true;
      }
      if (resolved) {
        comp = W.compileEffect(Object.assign(pick, { fxId, palId: palId !== null && palId >= 0 ? palId : null }), ctx);
        comp.bodies.forEach((b) => bodies.push(b));
      }
    } else {
      need = ['/presets.json'];
      if (!dry) {
        alive();
        const pl = await boardNames('presets');
        alive();
        if (!pl.ok) throw wallFailed(pl.why, 'Nothing changed.');
        psNo = indexOfName(pl.list, e.preset);
        if (psNo < 0) throw err(409, 'the board has no saved preset called ' + e.preset);
        resolved = true;
        bodies.push({ on: true, ps: psNo });
      }
    }
    const checks = checksOf(bodies);
    const reads = (st.snapshot ? [] : [{ method: 'GET', path: '/json/state' }]).concat(need.map((n) => ({ method: 'GET', path: n })));
    if (dry) {
      log('moods: dry run, nothing sent');
      return {
        ok: checks.length === 0, dry: true,
        plan: {
          wled: bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })), reads, resolved,
          budget: comp ? comp.budget : null, checks, fx: { id: e.id, kind: e.kind, colors, bri: e.kind === 'effect' ? pct : null },
          cap: e.kind === 'preset' ? { bri: W.peakCap(FX.presetPeak(e), ctx) } : null
        }
      };
    }
    if (checks.length) {
      log('moods: an effect did not pass the safety checks, nothing sent');
      throw err(500, 'the effect did not pass the safety checks; nothing was sent', { checks });
    }

    alive();
    if (!st.snapshot) {
      const r = await wled('GET', '/json/state');
      alive();
      if (!r.ok) throw wallFailed(r.why, 'Nothing changed.');
      st.snapshot = cleanSnapshot(r.json);
      st.snapBase = st.base;
      log('moods: snapshot taken (' + plural((st.snapshot.seg || []).length, 'segment') + ')');
      save();
    }
    await stopActive();
    alive();
    const sent = await sendAll(bodies);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, 'Nothing changed.');
    let result = sent.n === bodies.length ? 'ok' : 'partial';
    let master = e.kind === 'effect' ? masterOf(bodies) : null;
    let approx = [];
    let budget = comp ? comp.budget : null;
    if (e.kind === 'preset' && result === 'ok') {
      // A saved preset brings its own brightness a moment after the board answers.
      // Wait for it, then keep that brightness when inside the power budget (its
      // swatch's brightest colour lit on every bulb is the estimate), else cap it.
      // A cap the board will not take turns the wall off rather than leave it uncapped.
      const peak = FX.presetPeak(e);
      const cap = W.peakCap(peak, ctx);
      await presetLanded(psNo);
      alive();
      const want = Number.isInteger(x.bri) ? Math.min(W.masterOf(x.bri), cap) : null;
      const r0 = await wled('GET', '/json/state');
      alive();
      const got = r0.ok && isByte(r0.json.bri) ? r0.json.bri : null;
      let send = want;
      if (send === null) send = got !== null && got <= cap ? null : cap;
      master = send !== null ? send : got;
      if (send !== null) {
        const body = { bri: send };
        if (checksOf([body]).length) throw err(500, 'the brightness did not pass the safety checks', { checks: checksOf([body]) });
        const r = await wled('POST', '/json/state', body);
        alive();
        if (!r.ok) {
          await wled('POST', '/json/state', { on: false });
          alive();
          result = 'partial';
          master = null;
        }
      }
      budget = { ma: Math.round(W.peakMa(peak, master === null ? 0 : master, ctx)), scale: 1 };
    }
    // A mood's lamp and bars look is kept, for Mood off to clear.
    const look = own ? own.look : (st.current && st.current.look) || '';
    st.current = null;
    st.fx = {
      id: e.id, at: now(), bri: e.kind === 'effect' ? pct : (Number.isInteger(x.bri) ? x.bri : null), master,
      colors: e.kind === 'effect' && e.via !== 'own' ? colors : '', look, speed: e.kind === 'effect' ? speed : null, strength: e.kind === 'effect' ? strength : null, approx,
      // Who started it: "follow" = the Lights follow switch (its off ends it). A colour,
      // speed or brightness change keeps that; an effect asked for by name (the same
      // one too) is someone's own pick.
      by: opt && opt.by === 'follow' ? 'follow' : (same && !named && own.by) || ''
    };
    st.offAt = 0;
    st.base = null;
    st.raw = null;
    st.last = { result, at: now(), why: '' };
    const seen = wledSeen();
    seenAtSet = seen ? JSON.stringify(seen) : null;
    save();
    push();
    log('moods: wall effect set (' + sent.n + ' of ' + plural(bodies.length, 'body') + ' sent' + (e.kind === 'preset' ? ', saved preset' : '') + ')');
    return { ok: true, result, now: nowOf(), budget, fx: { id: e.id, name: e.name, kind: e.kind } };
  }

  async function doBri(pct, id, opt) {
    needWall();
    briArg(pct, 'pct');
    const dry = (opt && opt.dry === true) || cfg.dry;
    const cur = st.current;
    // A wall effect on and no mood: the brightness is the effect's.
    if ((id === undefined || id === null) && !cur && st.fx && st.fx.id === CR.CHOICE.id) return doCrescendo({ bri: pct, dry, by: st.fx.by });
    if ((id === undefined || id === null) && !cur && st.fx) return doFx(st.fx.id, { bri: pct, dry });
    if (id === undefined || id === null) {
      // Nothing on: the start mood at this brightness (one click lights the wall).
      if (!cur && C.moodById(catalog, START_MOOD)) {
        const r = await doSet(START_MOOD, { bri: pct, dry });
        return Object.assign({ started: START_MOOD }, r, r.dry ? {} : { applied: true });
      }
      if (!cur) throw err(409, 'no mood is on; say which mood (id) to keep this brightness for');
      id = cur.id;
    }
    const mood = moodOf(id);
    // The hidden check mood is fitted to the power budget at its own level
    // only, so a brighter master could top the budget: it takes no brightness.
    if (mood.hidden) throw bad('this mood has no brightness control (it is fitted to the power budget at its own level)');
    if (!cur || cur.id !== mood.id) {
      if (dry) return { ok: true, dry: true, plan: { wled: [], saved: { id: mood.id, bri: pct } } };
      st.briByMood[mood.id] = pct;
      save();
      push();
      log('moods: brightness kept for later');
      return { ok: true, result: 'saved', applied: false, now: nowOf() };
    }
    const ctx = ctxFor(mood, { briPct: pct, night: cur.night });
    let master = null;
    // A sunrise on its way up: the new brightness is the end of the climb, so
    // the wall takes the frame it is on at that brightness (the next frames follow it).
    if (sunRunning() && SUN.isSunrise(mood)) master = SUN.frame(mood, ctx, cur.sun.k).bri;
    else master = masterOf(W.compileWled(mood, ctx).bodies);
    if (master === null) master = isByte(ctx.presetBri) ? ctx.presetBri : W.masterOf(pct);
    const body = { bri: master };
    const checks = checksOf([body]);
    if (checks.length) throw err(500, 'the change did not pass the safety checks; nothing was sent', { checks });
    if (dry) return { ok: true, dry: true, plan: { wled: [{ method: 'POST', path: '/json/state', body }] } };
    const r = await wled('POST', '/json/state', body);
    alive();
    if (!r.ok) throw wallFailed(r.why, 'The brightness did not change.');
    cur.bri = pct;
    cur.master = master;
    st.briByMood[mood.id] = pct;
    st.last = { result: 'ok', at: now(), why: '' };
    const seen = wledSeen();
    seenAtSet = seen ? JSON.stringify(seen) : null;
    save();
    push();
    log('moods: brightness changed');
    return { ok: true, result: 'ok', applied: true, now: nowOf() };
  }

  // The lamp and bars only, for the mood on now (a screen's pairing switch):
  // the wall and the renderer are left as they are.
  // id: the mood the switch was for; when another mood (or none) is on by
  // now, only the remembered choice changes and the lights are left alone.
  function doPair(pair, id) {
    if (typeof pair !== 'boolean') throw bad('"pair" must be true or false');
    if (cfg.dry) return { ok: true, dry: true, plan: { pair } };
    const cur = st.current && (id === undefined || id === null || st.current.id === id) ? st.current : null;
    const mood = cur && C.moodById(catalog, cur.id) ? C.moodById(catalog, cur.id) : null;
    st.pair = pair;
    let word = 'off';
    if (cur && mood && pair) {
      // A sunrise on its way up: the look for the frame it is on, none before the lamp and bars join.
      const sl = sunRunning() && SUN.isSunrise(mood) ? sunLookAt(mood, cur.sun.k) : undefined;
      const lk = sl === undefined ? lookOfMood(mood) : sl ? { id: sl.id } : null;
      if (sl === null && lights) word = lights.settings().on ? 'music' : 'later';
      else if (!lk || !lights) word = 'none';
      else if (lights.settings().on) { word = 'music'; log('moods: lamp and bars left alone, music lights are on'); } else {
        try {
          lights.change({ look: lk.id }, 'mood');
          word = 'set';
          cur.look = lk.id;
          log('moods: lamp and bars paired');
        } catch (e) {
          word = 'failed';
          log('moods: lamp and bars could not be paired');
        }
      }
    }
    if (cur && !pair) { cur.look = ''; log('moods: lamp and bars left as they are from now on'); }
    if (cur) cur.govee = word;
    save();
    push();
    return { ok: true, result: cur ? 'ok' : 'saved', applied: !!cur, now: nowOf(), govee: word };
  }

  // Sound on or off for the mood on now (a screen's sound switch, ./hub moods
  // sound, the mailbox): the wall is left as it is; the sound player on the Pi
  // starts or stops within a second or two. id: the mood the switch was for;
  // when another mood (or none) is on by now, nothing changes.
  function doSound(on, id) {
    if (typeof on !== 'boolean') throw bad('"on" must be true or false');
    const cur = st.current && (id === undefined || id === null || st.current.id === id) ? st.current : null;
    const mood = cur ? C.moodById(catalog, cur.id) : null;
    if (!cur || !mood) return { ok: true, result: 'ignored', applied: false, now: nowOf() };
    const snd = soundOf(mood);
    if (on && !snd) throw bad('this mood has no sound yet');
    if (cfg.dry) return { ok: true, dry: true, plan: { sound: on ? snd.id : null } };
    const was = cur.sound || '';
    if (on) cur.sound = snd.id; else { delete cur.sound; delete cur.soundAt; }
    if (was !== (cur.sound || '')) {
      if (on) cur.soundAt = now(); // a new start, so the player never mixes it with the last one
      log(on ? 'moods: sound on' : 'moods: sound off');
      save();
      push();
    }
    return { ok: true, result: 'ok', applied: true, now: nowOf() };
  }

  // What the sound player plays now (GET /api/moods/sound): the sound of the
  // mood on now when it was set with sound, else play null. cues counts the
  // mood events fired since the hub started (the player plays a hit for each
  // new one of its sound's cue); events names the mood's own events.
  function soundNow() {
    const c = st.current;
    const mood = c && c.sound ? C.moodById(catalog, c.id) : null;
    const snd = mood ? soundOf(mood) : null;
    // Events count only while the director fires them (after a restart it waits
    // for the mood to be set again), else the player keeps its own clock.
    const evs = mood && mood.render && mood.render.events && dirHandles.size > 0 ? Object.keys(mood.render.events) : [];
    return {
      ok: true, prefix: soundData ? soundData.prefix : '',
      id: snd ? c.id : '', since: snd ? (c.soundAt || c.at) : 0, play: snd ? copy(snd) : null,
      events: snd ? evs : [], cues: copy(cues)
    };
  }

  // The sound player's report (POST /api/moods/sound/report): { state }.
  function playerReport(b) {
    if (!isObj(b) || PLAYER_STATES.indexOf(b.state) < 0) throw bad('"state" must be one of ' + PLAYER_STATES.join(', '));
    const was = player ? player.state : '';
    player = { state: b.state, at: now() };
    if (was !== b.state && (b.state === 'missing' || b.state === 'failed' || b.state === 'nospeaker')) log('moods: sound player says ' + b.state);
    return { ok: true };
  }

  function playerState() {
    if (!player || now() - player.at > PLAYER_STALE_MS) return 'off';
    return player.state;
  }

  // Hanukkah night for the Menorah mood on now ({ night } alone: Home
  // Assistant's Night buttons, ./hub moods night, the mailbox): sends that mood
  // again with the night. Refused when no Menorah mood is on.
  async function doNight(n, opt) {
    needWall();
    const cur = st.current;
    const mood = cur && C.moodById(catalog, cur.id) ? C.moodById(catalog, cur.id) : null;
    if (!mood || !mood.param || !mood.param.night) throw err(409, 'no Menorah mood is on; set one first (the night goes with a Menorah mood)');
    const p = mood.param.night;
    if (!Number.isInteger(n) || n < p.min || n > p.max) throw bad('"night" must be a whole number from ' + p.min + ' to ' + p.max);
    const x = { night: n };
    if (opt && opt.dry === true) x.dry = true;
    return doSet(mood.id, x);
  }

  async function doEvent(name, n, opt) {
    needWall();
    const x = opt || {};
    if (typeof name !== 'string' || !EVENT_RE.test(name)) throw bad('send an event name, like thunder');
    const count = n === undefined || n === null ? 1 : n;
    if (!Number.isInteger(count) || count < 1 || count > MAX_N) throw bad('"n" must be a whole number from 1 to ' + MAX_N);
    const dry = x.dry === true || cfg.dry;
    const cur = st.current;
    if (!cur) throw err(409, 'no mood is on');
    const mood = C.moodById(catalog, cur.id);
    const ev = mood && mood.render && mood.render.events && mood.render.events[name];
    if (!ev) throw bad('the mood on now has no "' + name + '" event');
    if (x.outside !== false && !dry) {
      if (now() >= pausedUntil) log('moods: outside cue, automatic events paused for 5 minutes');
      pausedUntil = now() + PAUSE_MS;
    }
    return fire(mood, name, count, dry);
  }

  async function doProbe(opt) {
    needWall();
    if ((opt && opt.dry === true) || cfg.dry) return { ok: true, dry: true, plan: { wled: PROBE_PATHS.map((p) => ({ method: 'GET', path: p })) } };
    const res = [];
    for (let i = 0; i < PROBE_PATHS.length; i++) res.push(await wled('GET', PROBE_PATHS[i]));
    const read = res.filter((r) => r.ok).length;
    if (!read) throw wallFailed(res[0].why, 'Nothing was read.');
    const [info, fx, pal, conf, state] = res.map((r) => (r.ok ? r.json : null));
    const mism = [];
    const names = (list) => (Array.isArray(list) && list.every((s) => typeof s === 'string') ? list : null);
    const fxNames = names(fx);
    const palNames = names(pal);
    const compare = (table, list, what) => {
      Object.keys(table || {}).forEach((k) => {
        const t = table[k];
        const at = list.indexOf(t.name);
        if (at < 0) mism.push(what + ' "' + t.name + '" is missing');
        else if (at !== t.id) mism.push(what + ' "' + t.name + '" is number ' + at + ' here, not ' + t.id);
      });
    };
    if (fxNames) compare(catalog.fx, fxNames, 'effect'); else mism.push('the effect list could not be read');
    if (palNames) compare(catalog.pals, palNames, 'palette'); else mism.push('the palette list could not be read');
    const leds = info && isObj(info.leds) && Number.isInteger(info.leds.count) ? info.leds.count : null;
    if (leds !== null && leds !== wallMap.leds) mism.push('the wall has ' + leds + ' LEDs, the map says ' + wallMap.leds);
    const hw = conf && isObj(conf.hw) && isObj(conf.hw.led) ? conf.hw.led : {};
    let maxPwr = Number.isInteger(hw.maxpwr) ? hw.maxpwr : (info && isObj(info.leds) && Number.isInteger(info.leds.maxpwr) ? info.leds.maxpwr : null);
    if (maxPwr !== null && maxPwr !== wallMap.power.limiterMa) mism.push('the power limit is ' + maxPwr + ' mA, the map says ' + wallMap.power.limiterMa);
    let ledMa = Number.isInteger(hw.ledma) ? hw.ledma : (Array.isArray(hw.ins) && hw.ins[0] && Number.isInteger(hw.ins[0].ledma) ? hw.ins[0].ledma : null);
    if (ledMa !== null && (ledMa < 1 || ledMa > 254)) ledMa = null;
    if (ledMa !== null && ledMa !== wallMap.power.ledMa) {
      mism.push('the bulb current is ' + ledMa + ' mA, the map assumes ' + wallMap.power.ledMa + (ledMa < wallMap.power.ledMa ? ' (the budget keeps ' + wallMap.power.ledMa + ')' : ''));
    }
    // WLED's colour gamma (cfg.light.gc.col): the power estimate and the
    // Pi-drawn renderer assume 2.8 (WLED's default). Newer WLED stores the
    // value itself (1 = off); older WLED a true/false with the value in gc.val.
    const gc = conf && isObj(conf.light) && isObj(conf.light.gc) ? conf.light.gc : null;
    let gamma = null;
    if (gc && typeof gc.col === 'number' && isFinite(gc.col)) gamma = gc.col > 1 ? gc.col : 1;
    else if (gc && typeof gc.col === 'boolean') gamma = gc.col ? (typeof gc.val === 'number' && isFinite(gc.val) ? gc.val : GAMMA) : 1;
    if (gamma !== null) gamma = Math.round(gamma * 100) / 100;
    const notes = [];
    if (gamma === null) notes.push('colour gamma not read: ' + GAMMA + ' (WLED\'s default) is assumed for the power estimate');
    else if (Math.abs(gamma - GAMMA) > 0.05) mism.push('the colour gamma is ' + (gamma === 1 ? 'off' : gamma) + ', the power estimate assumes ' + GAMMA);
    const live = conf && isObj(conf.if) && isObj(conf.if.live) ? conf.if.live : null;
    const realtime = live && typeof live.en === 'boolean' ? live.en : null;
    if (realtime === false) mism.push('receive realtime is off');
    const segments = state && Array.isArray(state.seg) ? state.seg.length : null;
    if (segments !== null && segments !== wallMap.live.segments.length) mism.push('the wall has ' + plural(segments, 'segment') + ' now, the live preset has ' + wallMap.live.segments.length);
    let mic = null;
    if (fxNames) {
      const micFx = Object.keys(catalog.fx).filter((k) => catalog.fx[k].mic);
      mic = micFx.every((k) => fxNames.indexOf(catalog.fx[k].name) >= 0);
    }
    if (maxPwr === null) maxPwr = st.probe && st.probe.maxPwr != null ? st.probe.maxPwr : null;
    st.probe = {
      at: now(), fx: fxNames, pal: palNames, ledMa, maxPwr, segments, realtime, leds, mic, gamma,
      ver: info && typeof info.ver === 'string' ? info.ver.slice(0, 20) : null
    };
    listCache = null;
    save();
    push();
    log('moods: probe read ' + read + ' of ' + PROBE_PATHS.length + ', ' + plural(mism.length, 'mismatch'));
    return {
      ok: true, read, of: PROBE_PATHS.length, mismatches: mism, notes,
      counts: { effects: fxNames ? fxNames.length : null, palettes: palNames ? palNames.length : null, segments },
      leds, maxPwr, ledMa, budgetLedMa: ledMa === null ? wallMap.power.ledMa : Math.max(ledMa, wallMap.power.ledMa), gamma, realtime, mic, ver: st.probe.ver
    };
  }

  function doTune(id, t) {
    if (catProblem) needWall();
    const mood = moodOf(id);
    if (!mood.render || mood.render.type !== 'pi-drawn') throw bad('only Pi-drawn moods take a tune');
    const b = isObj(t) ? t : {};
    const dry = b.dry === true || cfg.dry;
    const given = TUNE_KEYS.filter((k) => b[k] !== undefined);
    if (!given.length) throw bad('say what to tune: cycleSeconds, spans or gamma');
    const next = Object.assign({}, st.tune[mood.id] || {});
    given.forEach((k) => {
      const v = b[k];
      if (v === null) { delete next[k]; return; }
      if (k === 'cycleSeconds' && !(typeof v === 'number' && isFinite(v) && v >= 1 && v <= 3600)) throw bad('"cycleSeconds" must be a number from 1 to 3600, or null');
      if (k === 'spans' && !(Number.isInteger(v) && v >= 1 && v <= 16)) throw bad('"spans" must be a whole number from 1 to 16, or null');
      if (k === 'gamma' && !(v === 'off' || (typeof v === 'number' && isFinite(v) && v >= 0.5 && v <= 5))) throw bad('"gamma" must be off, a number from 0.5 to 5, or null');
      next[k] = v;
    });
    const plan = R.compileRender(mood, ctxFor(mood));
    const args = R.forestArgs(plan, next, { controlPort: cfg.enginePort });
    const why = E.argsWhy(args, require('./forest-render'));
    if (why) throw bad(why);
    if (dry) {
      log('moods: dry run, nothing saved');
      return { ok: true, dry: true, id: mood.id, tune: next, args, plan: { tune: next, args } };
    }
    if (Object.keys(next).length) st.tune[mood.id] = next;
    else delete st.tune[mood.id];
    save();
    log(Object.keys(next).length ? 'moods: tune saved (' + plural(Object.keys(next).length, 'setting') + ')' : 'moods: tune back to the defaults');
    return { ok: true, id: mood.id, tune: next, args };
  }

  function doWall(override, opt) {
    if (override === undefined) throw bad('send { "override": {...} }, or { "override": null } to remove the fix');
    const dry = (opt && opt.dry === true) || cfg.dry;
    if (!dataDir && !dry) throw err(500, 'no data folder');
    const file = dataDir ? path.join(dataDir, C.OVERRIDE_FILE) : '';
    if (override === null && dry) {
      log('moods: dry run, nothing saved');
      return { ok: true, dry: true, override: false, plan: { remove: true } };
    }
    if (override === null) {
      try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw err(500, 'the wall map fix could not be removed'); }
      loadCatalog();
      push();
      log('moods: wall map fix removed');
      return { ok: true, override: false, problem: catProblem || '' };
    }
    const ob = C.checkOverride(override);
    if (ob.length) throw bad(ob[0]);
    let base;
    try { base = JSON.parse(fs.readFileSync(C.WALL_FILE, 'utf8')); } catch (e) { throw err(500, 'pi/moods/wall.json could not be read'); }
    let cat = catalog;
    if (!cat) { try { cat = JSON.parse(fs.readFileSync(C.MOODS_FILE, 'utf8')); } catch (e) { throw err(500, 'pi/moods/moods.json could not be read'); } }
    const merged = C.mergeWall(base, override);
    const problems = C.validate(cat, merged);
    if (problems.length) throw bad('the wall map fix does not fit: ' + problems[0]);
    // Power values the fix asked for that would loosen the budget are kept at the file's.
    const asked = isObj(override.power) ? override.power : {};
    const clamped = Object.keys(asked).filter((k) => typeof asked[k] === 'number' && merged.power[k] !== asked[k]).map((k) => k + ' ' + merged.power[k]);
    if (dry) {
      log('moods: dry run, nothing saved');
      const sureD = Object.keys(merged.zones).filter((k) => merged.zones[k].sure !== false).length;
      return { ok: true, dry: true, override: true, zones: Object.keys(merged.zones).length, sure: sureD, clamped, plan: { power: copy(merged.power) } };
    }
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(override, null, 1) + '\n');
      fs.renameSync(file + '.tmp', file);
    } catch (e) { throw err(500, 'the wall map fix could not be saved'); }
    loadCatalog();
    push();
    log('moods: wall map fix saved (' + plural(Object.keys(override).filter((k) => k !== 'v').length, 'part') + ')');
    const sure = Object.keys(wallMap.zones).filter((k) => wallMap.zones[k].sure !== false).length;
    return { ok: true, override: true, zones: Object.keys(wallMap.zones).length, sure, clamped, problem: catProblem || '' };
  }

  /* --- status --- */

  function status() {
    const d = build();
    const es = engineOn() ? engine.status() : null;
    const pr = st.probe;
    const cur = st.current ? C.moodById(catalog, st.current.id) : null;
    return {
      configured: !!cfg.wledUrl, state: d.state, problem: d.problem, dry: cfg.dry,
      now: Object.assign({ name: cur ? cur.name : '' }, d.now),
      moods: d.moods.map((m) => ({ id: m.id, name: m.name, group: m.group, bri: m.bri, tags: m.tags, night: !!(m.param && m.param.night), sound: !!m.sound })),
      engine: { kind: engine ? engine.kind : 'none', running: !!(es && es.running), fps: es ? es.fps : null, scale: es ? es.scale : null, estMa: es ? es.estMa : null },
      probe: pr ? { at: pr.at, effects: pr.fx ? pr.fx.length : null, palettes: pr.pal ? pr.pal.length : null, ledMa: pr.ledMa, maxPwr: pr.maxPwr, segments: pr.segments, realtime: pr.realtime, mic: pr.mic, gamma: pr.gamma === undefined ? null : pr.gamma, ver: pr.ver } : null,
      snapshot: !!st.snapshot, pair: st.pair, last: d.last,
      sound: { on: !!(st.current && st.current.sound), player: playerState() },
      fx: Object.assign({ problem: fxProblem, on: st.fx ? st.fx.id : '', colors: st.fx ? st.fx.colors : '' }, effectsList()),
      director: { events: dirHandles.size, pausedFor: Math.max(0, Math.round((pausedUntil - now()) / 1000)) },
      sunrise: sunRunning() && cur && SUN.isSunrise(cur) ? { frame: st.current.sun.k, of: SUN.steps(cur.sequence), endsAt: st.current.at + SUN.totalMs(cur.sequence) } : null,
      tune: copy(st.tune)
    };
  }

  // Flat, for Home Assistant's REST sensor.
  function nowFlat() {
    const n = nowOf();
    const cur = st.current ? C.moodById(catalog, st.current.id) : null;
    const fxe = !cur && st.fx ? (st.fx.id === CR.CHOICE.id ? CR.CHOICE : FX.byId(fxData, st.fx.id)) : null;
    const name = cur ? cur.name : fxe ? fxe.name : st.base === 'sections' ? 'Wall sections' : st.base === 'off' ? 'Wall off' : st.raw ? 'Vibes look' : 'Off';
    return Object.assign({ ok: true, id: n.id, name, wall: n.wall || st.base || '', on: !!st.current, bri: n.bri, path: n.path, stale: n.stale, night: n.night, pair: n.pair, since: n.at, sound: !!n.sound }, n.fx ? { fx: n.fx } : {});
  }

  // For the room readout (pi/room.js): nowFlat plus who started a wall effect.
  // Read only.
  function roomView() {
    const n = nowFlat();
    const out = { configured: !!cfg.wledUrl && !catProblem, id: n.id, name: n.name, wall: n.wall, fx: n.fx || '', bri: n.bri, since: n.since, stale: !!n.stale, by: !st.current && st.fx && st.fx.by === 'follow' ? 'follow' : '' };
    // A Vibes look the hub sent; or the wall let go after a change outside the hub.
    if (st.raw) { out.raw = true; out.since = st.raw.at || out.since; }
    if (st.outside && !held()) { out.outside = true; out.since = st.outside.at || out.since; }
    return out;
  }

  function list() {
    return build().moods.map((m) => ({ id: m.id, name: m.name, group: m.group, bri: m.bri, tags: m.tags, night: !!(m.param && m.param.night), sound: !!m.sound }));
  }

  /* --- doors --- */

  function screenAllowed() {
    const t = now();
    tokens = Math.min(RATE_BURST, tokens + (t - tokensAt) / RATE_EVERY_MS);
    tokensAt = t;
    if (tokens >= 1) {
      tokens -= 1;
      slowLogged = false;
      return true;
    }
    if (!slowLogged) { slowLogged = true; log('moods: a screen sent commands too fast (asked it to slow down)'); }
    return false;
  }

  const answer = (p, note) => Promise.resolve().then(p).then((body) => ({ status: 200, body, note: note ? note(body) : (body.dry ? 'dry run' : body.result || 'ok') }), (e) => {
    const status = e && e.status ? e.status : 500;
    if (status === 500 && !(e && e.checks)) log('moods: unexpected problem with a command');
    const body = { ok: false, error: e && e.status ? e.message : 'the server had a problem' };
    if (e && e.result) body.result = e.result;
    if (e && e.checks) body.checks = e.checks;
    return { status, body, note: e && e.result ? e.result : 'refused' };
  });

  // The screens' door: saved ids only, never a dry run.
  //   { id, pair?, night?, bri? }  pick a mood (sent in full); { off: true }
  //   { id, bri }                  brightness only (bri(): the mood on now gets
  //                                just its master brightness, another one keeps it for later)
  //   { id, pair | night, step: true }   a control moved on a screen, for that
  //                                mood: pairing changes only the lamp and bars,
  //                                night sends the mood again with that night.
  //   { bri }                      the brightness of the mood on now
  // A step that arrives after the mood went off (or another came on) never
  // turns it back on: bri is kept for later, pairing only remembered, night ignored.
  function screenSet(body) {
    const b = isObj(body) ? body : {};
    const keys = Object.keys(b).filter((k) => b[k] !== undefined);
    const only = (list) => keys.every((k) => list.indexOf(k) >= 0);
    return answer(() => {
      if (b.off === true) return off({});
      if (b.wall !== undefined) {
        if (keys.length !== 1) throw bad('"wall" goes alone ({ "wall": "off" })');
        return base(b.wall, {});
      }
      if (b.halo !== undefined) throw bad(HALO_GONE);
      if (b.id === undefined && keys.length === 1 && keys[0] === 'bri') return bri(b.bri, null, {});
      if (typeof b.id !== 'string' || !catalog || !C.visibleMoods(catalog).some((m) => m.id === b.id)) throw bad('send the id of a saved mood, or { "off": true }');
      if (b.step !== undefined && b.step !== true) throw bad('"step" must be true');
      const x = {};
      ['bri', 'night', 'pair', 'sound'].forEach((k) => { if (b[k] !== undefined) x[k] = b[k]; });
      const step = b.step === true;
      if (b.bri !== undefined && only(['id', 'bri', 'step'])) return bri(b.bri, b.id, {});
      if (step && b.pair !== undefined && only(['id', 'pair', 'step'])) return queue(() => doPair(b.pair, b.id));
      if (step && b.sound !== undefined && only(['id', 'sound', 'step'])) return queue(() => doSound(b.sound, b.id));
      if (step && b.night !== undefined && only(['id', 'night', 'step'])) {
        return queue(() => (st.current && st.current.id === b.id ? doSet(b.id, x) : { ok: true, result: 'ignored', applied: false, now: nowOf() }));
      }
      if (step) throw bad('a step sends one of bri, night, pair or sound with the id');
      return set(b.id, x);
    });
  }

  // The command { type: "mood", data } from POST /api/command (Home Assistant):
  // { id }, { id: "off" }, { bri } or { night } (the mood on now; night: a Menorah
  // mood only), { event, n? }; pair, night, bri with an id.
  function command(data) {
    const d = isObj(data) ? data : {};
    return answer(() => {
      if (d.event !== undefined) return event(d.event, d.n, { outside: true });
      if (d.halo !== undefined) throw bad(HALO_GONE);
      // A wall effect: { fx: "<id>", colors?, bri?, speed?, strength? }, or { colors | speed | strength }
      // alone for the one on now (a brightness alone is the mood's or the effect's, below).
      if (d.fx !== undefined) {
        if (d.id !== undefined) throw bad('"fx" and "id" do not go together');
        return fxSet(d.fx, fxOpt(d));
      }
      if (d.id === undefined && (d.colors !== undefined || d.speed !== undefined || d.strength !== undefined)) return fxSet(null, fxOpt(d));
      if (d.id === 'off') return off({});
      if (d.wall !== undefined) return base(d.wall, {});
      if (d.id !== undefined) {
        const x = {};
        ['bri', 'night', 'pair', 'sound'].forEach((k) => { if (d[k] !== undefined) x[k] = d[k]; });
        return set(d.id, x);
      }
      if (d.night !== undefined) {
        if (Object.keys(d).some((k) => k !== 'night' && d[k] !== undefined)) throw bad('without an id, night goes alone ({ "night": 3 })');
        return night(d.night);
      }
      if (d.bri !== undefined) return bri(d.bri);
      throw bad('the mood command needs an id, bri, night or event');
    });
  }

  // The control API: sub is '/moods', '/moods/now', '/moods/set', ...
  function httpCall(method, sub, body) {
    const b = isObj(body) ? body : {};
    if (method === 'GET' && sub === '/moods') return Promise.resolve({ status: 200, body: Object.assign({ ok: true }, status()) });
    if (method === 'GET' && sub === '/moods/now') return Promise.resolve({ status: 200, body: nowFlat() });
    if (method === 'GET' && sub === '/moods/sound') return Promise.resolve({ status: 200, body: soundNow() });
    if (method !== 'POST') return Promise.resolve({ status: 405, body: { ok: false, error: 'use POST for /api' + sub } });
    const opt = (keys) => { const x = {}; keys.forEach((k) => { if (b[k] !== undefined) x[k] = b[k]; }); return x; };
    if (sub === '/moods/set') return answer(() => set(b.id, opt(['bri', 'night', 'pair', 'sound', 'dry'])));
    if (sub === '/moods/sound') return answer(() => queue(() => doSound(b.on, b.id)), (r) => (r.dry ? 'dry run' : r.result));
    if (sub === '/moods/sound/report') return answer(() => playerReport(b), () => 'report');
    if (sub === '/moods/fx') return answer(() => fxSet(b.id, opt(FX_KEYS)));
    if (sub === '/moods/off') return answer(() => off(opt(['dry'])));
    if (sub === '/moods/look') return answer(() => base(b.wall, opt(['dry'])));
    if (sub === '/moods/bri') return answer(() => bri(b.pct, b.id, opt(['dry'])));
    if (sub === '/moods/night') return answer(() => night(b.night, opt(['dry'])));
    if (sub === '/moods/event') return answer(() => event(b.name, b.n, Object.assign({ outside: true }, opt(['dry']))));
    if (sub === '/moods/probe') return answer(() => probe(opt(['dry'])), (r) => (r.dry ? 'dry run' : 'read ' + r.read + ' of ' + r.of));
    if (sub === '/moods/tune') return answer(() => tune(b.id, b), (r) => (r.dry ? 'dry run' : 'saved'));
    if (sub === '/moods/wall') return answer(() => wall(b.override, opt(['dry'])), (r) => (r.dry ? 'dry run' : r.override ? 'saved' : 'removed'));
    return Promise.resolve({ status: 404, body: { ok: false, error: 'no such call' } });
  }

  function fxSet(id, x) { return queue(() => doFx(id, x)); }

  /* --- Lights follow and the wall (the switch on Now Playing, HA's Follow music) --- */

  // The board's sound effects a screen may offer when Lights follow goes on.
  // Crescendo first (drawn by the Pi from its own music, so it needs no microphone
  // on the board), then the board's sound effects (none when its mic is known off).
  function followChoices() {
    const c = CR.CHOICE;
    const out = wallMap ? [{ id: c.id, name: c.name, es: c.es, desc: c.desc, descEs: c.descEs, swatch: c.swatch.slice(), facts: FX.factsOf(fxData, c.id) }] : [];
    if (!fxData || (st.probe && st.probe.mic === false)) return out;
    return out.concat(effectsList().items.filter((e) => e.kind === 'effect' && e.group === 'sound' && e.mic)
      .map((e) => ({ id: e.id, name: e.name, es: e.es, desc: e.desc, descEs: e.descEs, swatch: e.swatch.slice(), facts: e.facts })));
  }
  // Something Ian put on the wall (a mood, a wall effect, Wall sections) is left
  // alone: no question, no effect. Wall off, or the wall as it was before any mood, is free.
  // A mood or effect the hub still holds while Ambience's read sees the wall
  // switched off since (turned off outside the hub) is free too.
  function offOutside() {
    if (!(st.current || st.fx)) return false;
    const seen = wledSeen();
    return !!(seen && seen.reachable && seen.on === false && stale());
  }
  function wallTaken() { return !!(st.current || st.fx || st.base === 'sections') && !offOutside(); }
  // Taken for a Lights follow pick: Lights follow's own effect may be swapped.
  function followTaken() { return wallTaken() && !(st.fx && st.fx.by === 'follow' && !st.current); }
  // What a screen needs to ask: { ask, effects }. No ask when the wall is taken,
  // not set up, or the board's microphone is known to be off.
  // swap: asked again from the wall effect button while Lights follow is on, so
  // Lights follow's own effect on the wall counts as free (it can be swapped).
  function followWall(swap) {
    const effects = followChoices();
    const free = swap === true ? !followTaken() : !wallTaken();
    const ask = !!cfg.wledUrl && !catProblem && effects.length > 0 && free;
    return { ask, effects: ask ? effects : [], taken: followTaken() };
  }
  // The effect picked for Lights follow, only while the wall is still free (checked
  // in the queue, so a mood set a moment before wins). Same path as any wall effect:
  // compile safety, power cap, flash cap, snapshot for Mood off.
  function followFx(id) {
    return queue(async () => {
      if (typeof id !== 'string' || !followChoices().some((e) => e.id === id)) throw bad('pick one of the sound effects for Lights follow');
      if (followTaken()) return { ok: true, result: 'taken', applied: false, now: nowOf() };
      // The wall was switched off outside the hub: what the hub still held is
      // forgotten as Wall off would (its director and renderer stop), so the
      // effect's own Mood off later leaves the wall off again.
      if (offOutside()) {
        const cur = st.current || st.fx;
        await stopActive();
        if (cur && cur.look && lights && lights.settings().look === cur.look) {
          try { lights.change({ look: '' }); log('moods: lamp and bars preset cleared'); } catch (e) { log('moods: lamp and bars preset could not be cleared'); }
        }
        st.current = null;
        st.fx = null;
        st.snapshot = null;
        st.snapBase = null;
        st.base = 'off';
        st.offAt = now();
        // The board is off: that is what the watcher expects from here.
        st.want = { on: false };
        save();
        push();
        log('moods: the wall was switched off outside the hub; what it held is forgotten');
      }
      return id === CR.CHOICE.id ? doCrescendo({ by: 'follow' }) : doFx(id, { by: 'follow' });
    });
  }

  // Crescendo on the wall: the wall dark underneath (the board's Solid, black,
  // on every live segment) at its brightness; the engine's frames draw over it
  // while music plays and it shows again 1 s after they stop. Snapshot and
  // Mood off as any wall effect. opt { bri, dry, by }.
  async function doCrescendo(opt) {
    needWall();
    const x = opt || {};
    if (x.bri !== undefined && x.bri !== null) briArg(x.bri);
    const dry = x.dry === true || cfg.dry;
    const own = st.fx && st.fx.id === CR.CHOICE.id ? st.fx : null;
    const pct = Number.isInteger(x.bri) ? x.bri : (own && own.bri ? own.bri : CRESCENDO_BRI);
    const ctx = ctxFor(null, { briPct: pct });
    const comp = W.compileEffect({ fxId: 0, sx: 0, ix: 0, col: ['#000000'], peak: 0 }, ctx);
    const bodies = comp.bodies;
    const checks = checksOf(bodies);
    if (dry) {
      log('moods: dry run, nothing sent');
      return { ok: checks.length === 0, dry: true, plan: { wled: bodies.map((b) => ({ method: 'POST', path: '/json/state', body: b })), checks, fx: { id: CR.CHOICE.id, kind: 'drawn', bri: pct } } };
    }
    if (checks.length) {
      log('moods: Crescendo did not pass the safety checks, nothing sent');
      throw err(500, 'Crescendo did not pass the safety checks; nothing was sent', { checks });
    }
    alive();
    if (!st.snapshot) {
      const r = await wled('GET', '/json/state');
      alive();
      if (!r.ok) throw wallFailed(r.why, 'Nothing changed.');
      st.snapshot = cleanSnapshot(r.json);
      st.snapBase = st.base;
      log('moods: snapshot taken (' + plural((st.snapshot.seg || []).length, 'segment') + ')');
      save();
    }
    await stopActive();
    alive();
    const sent = await sendAll(bodies);
    alive();
    if (sent.n === 0) throw wallFailed(sent.why, 'Nothing changed.');
    const result = sent.n === bodies.length ? 'ok' : 'partial';
    const look = st.fx ? st.fx.look : (st.current && st.current.look) || '';
    st.current = null;
    st.fx = { id: CR.CHOICE.id, at: own ? own.at : now(), bri: pct, master: masterOf(bodies), colors: '', look, speed: null, strength: null, approx: [], by: x.by === 'follow' ? 'follow' : '' };
    st.offAt = 0;
    st.base = null;
    st.raw = null;
    st.last = { result, at: now(), why: '' };
    const seen = wledSeen();
    seenAtSet = seen ? JSON.stringify(seen) : null;
    save();
    push();
    log('moods: Crescendo set (' + sent.n + ' of ' + plural(bodies.length, 'body') + ' sent)');
    return { ok: true, result, now: nowOf(), budget: comp.budget, fx: { id: CR.CHOICE.id, name: CR.CHOICE.name, kind: 'drawn' } };
  }

  // Crescendo's map for the engine, only while Lights follow's Crescendo is on.
  function meterMap() {
    // Only while it is still follow's (not changed outside the hub since).
    if (!followActive()) return null;
    if (!wallMap || !st.fx || st.fx.id !== CR.CHOICE.id || st.current || !isByte(st.fx.master)) return null;
    return CR.mapFromWall(wallMap, C.bulbXY(wallMap), Math.max(1, st.fx.master));
  }
  // Lights follow's effect on the wall now: its id, or '' (none, or not follow's).
  function followFxId() { return followActive() ? st.fx.id : ''; }
  // Lights follow went off (or the speaker went away): Mood off for the effect it
  // started; anything else on the wall (Ian's own pick since) is left as it is.
  function followEnd() {
    return queue(() => {
      if (!st.fx || st.fx.by !== 'follow') return { ok: true, result: 'ignored', applied: false, now: nowOf() };
      // The wall was changed outside the hub since (the board's own page, an
      // Ambience scene): that is Ian's now, so the mark goes and nothing is sent.
      if (stale()) {
        st.fx.by = '';
        save();
        log('moods: the wall changed since Lights follow set it, left as it is');
        return { ok: true, result: 'ignored', applied: false, now: nowOf() };
      }
      log('moods: the wall effect Lights follow started ends');
      return doOff({});
    });
  }
  // Lights follow's effect is on the wall now (it started it, nobody changed it since).
  // A wall changed or switched off outside the hub since (stale) counts as ended.
  function followActive() { return !!(st.fx && st.fx.by === 'follow' && !st.current) && !stale(); }
  // Follow switched the board to Receive and has not put it back yet.
  function syncOwed() { return !!st.sync; }

  // The board's AudioReactive sound sync mode from /json/cfg: { ok, mode } (mode
  // null when the board has no such setting), or { ok: false, why }.
  async function syncMode() {
    const r = await wled('GET', '/json/cfg');
    if (!r.ok) return { ok: false, why: r.why };
    const ar = isObj(r.json.um) && isObj(r.json.um.AudioReactive) ? r.json.um.AudioReactive : null;
    const mode = ar && isObj(ar.sync) && Number.isInteger(ar.sync.mode) ? ar.sync.mode : null;
    return { ok: true, mode };
  }
  function syncWrite(mode) {
    return wled('POST', '/json/cfg', { um: { AudioReactive: { sync: { mode } } } });
  }

  // Lights follow's effect is on: the board listens to the Pi's music (Receive).
  // Answers { result }: ok (switched), already (it was on Receive: left alone,
  // nothing to put back), nosync (no AudioReactive setting on the board),
  // failed, notset or dry.
  function followSyncOn() {
    return queue(async () => {
      if (catProblem || !cfg.wledUrl) return { result: 'notset' };
      if (cfg.dry) return { result: 'dry' };
      // Follow's effect already ended (a mood or Mood off queued first): nothing to hear.
      if (!followActive()) return { result: 'ended' };
      const m = await syncMode();
      if (!m.ok) { log('moods: the board did not answer about sound sync'); return { result: 'failed' }; }
      if (m.mode === null) { log('moods: the board has no sound sync setting (AudioReactive), left as it is'); return { result: 'nosync' }; }
      if (m.mode === SYNC_RECEIVE) return { result: 'already' };
      const w = await syncWrite(SYNC_RECEIVE);
      const back = w.ok ? await syncMode() : w;
      if (!back.ok || back.mode !== SYNC_RECEIVE) { log('moods: the board did not take sound sync receive'); return { result: 'failed' }; }
      if (!st.sync) st.sync = { was: m.mode };
      save();
      log('moods: the board hears the Pi\'s music now (sound sync receive, for Lights follow)');
      return { result: 'ok' };
    });
  }
  // Lights follow's effect has ended: the board's sound sync mode goes back to
  // what it was before follow, only if follow changed it and the board still
  // says Receive (a change made on the board since is left). { result }: ok,
  // ignored (nothing owed), left, kept (wall sync is on by hand: put back
  // when it goes off), failed (kept owed, tried again next time).
  function followSyncOff() {
    return queue(async () => {
      if (!st.sync) return { result: 'ignored' };
      if (catProblem || !cfg.wledUrl || cfg.dry) return { result: 'ignored' };
      // Wall sync on by hand still needs Receive: kept owed, put back when it goes off.
      if (lights && lights.settings().wall) return { result: 'kept' };
      const was = st.sync.was;
      const m = await syncMode();
      if (!m.ok) { log('moods: the board did not answer about sound sync, put back later'); return { result: 'failed' }; }
      if (m.mode !== SYNC_RECEIVE) {
        st.sync = null;
        save();
        log('moods: the board\'s sound sync changed since Lights follow set it, left as it is');
        return { result: 'left' };
      }
      const w = await syncWrite(was);
      if (!w.ok) { log('moods: the board did not take its sound sync back, put back later'); return { result: 'failed' }; }
      st.sync = null;
      save();
      log('moods: the board listens as before (sound sync put back after Lights follow)');
      return { result: 'ok' };
    });
  }
  function fxOpt(d) { const x = {}; FX_KEYS.forEach((k) => { if (d[k] !== undefined) x[k] = d[k]; }); return x; }
  function set(id, x) { return queue(() => doSet(id, x)); }
  function off(x) { return queue(() => doOff(x)); }
  function base(word, x) { return queue(() => doBase(word, x)); }
  function raw(body, x) { return queue(() => doRaw(body, x)); }
  function bri(pct, id, x) { return queue(() => doBri(pct, id, x)); }
  function night(n, x) { return queue(() => doNight(n, x)); }
  function event(name, n, x) { return queue(() => doEvent(name, n, x)); }
  function probe(x) { return queue(() => doProbe(x)); }
  function tune(id, t) { return queue(() => doTune(id, t)); }
  function wall(override, x) { return queue(() => doWall(override, x)); }

  function start() {
    if (catProblem) log('moods: the catalog could not be read, moods off');
    else if (!cfg.wledUrl) log(cfg.wledProblem ? 'moods: off (WLED_URL does not look right)' : 'moods: off (no WLED_URL in .env)');
    else log('moods: on (' + plural(C.visibleMoods(catalog).length, 'mood') + ', engine ' + (engine ? engine.kind : 'none') + (cfg.dry ? ', dry run only' : '') + ')');
    // The resource as it stands, for the caller to hold quietly (no new rev, no
    // push); later changes are pushed through put() as usual.
    const d = build();
    lastSig = JSON.stringify(d);
    // Something held from before the restart: read the wall once before believing it.
    if (watchOn() && held()) checkAfterRestart();
    return d;
  }

  // Ambience read the wall again (or anything else that may change "stale").
  function refresh() { return push(); }

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    if (watchH) { timers.clearTimeout(watchH); watchH = null; }
    stopDirector();
    upHandles.forEach((h) => timers.clearTimeout(h));
    upHandles.clear();
    // End every wait now: the call waiting on it sees closed and stops.
    waits.forEach((resolve, h) => { timers.clearTimeout(h); resolve(); });
    waits.clear();
    if (engineBusy()) return engine.stop().then(() => {}, () => {});
    return Promise.resolve();
  }

  return {
    start, close, refresh, status, nowFlat, roomView, list, effects: effectsList, soundNow, set, fx: fxSet, followWall, followEffects: followChoices, followTaken, followFx, followEnd, followActive, followFxId, meterMap, syncOwed, followSyncOn, followSyncOff, off, base, raw, watch: () => watchOnce(), bri, night, event, probe, tune, wall, looks,
    screenAllowed, screenSet, command, http: httpCall,
    resource: build, engine: () => engine,
    debug: () => ({ director: dirHandles.size, ups: upHandles.size, pausedUntil, snapshot: copy(st.snapshot), state: copy(st) })
  };
}

// The one door's answer for pi/ambience.js (the server's wallOff and wallState
// hooks): p is moods.base('off') or moods.raw(body). null: send it the old way
// (only when the wall is not set up in Moods, or a dry run); 'refused' when the
// checks or the wall refused it; else 'ok' or 'no-answer' (also while the hub
// shuts down: never sent raw then).
function doorAnswer(p, opt) {
  const isOff = !!(opt && opt.off);
  return Promise.resolve(p).then((r) => (r && r.dry ? null : 'ok'), (e) => {
    if (e && e.notSetUp) return null;
    // Wall off: unless the wall itself refused or did not answer (502), it is sent raw, the safe direction.
    if (isOff && !(e && e.status === 502)) return null;
    if (e && e.checks) return 'refused';
    if (e && e.status === 502 && /refused/.test(e.message || '')) return 'refused';
    return 'no-answer';
  });
}

module.exports = { createController, doorAnswer, configFromEnv, request, notsetData, cleanResource, offNow, STATE_FILE, PAUSE_MS, ENGINE_LEAD_MS, PROBE_PATHS };
