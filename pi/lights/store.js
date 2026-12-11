/*
 * Music lights on the hub server: keeps the settings (data/lights.json),
 * hears the engine's report once a second, and answers ./hub lights, the
 * mailbox and (later) the phone and TV.
 *
 *   GET  /api/lights          settings, palettes, and what the engine is doing
 *   POST /api/lights          a change: { on, palette, vibrancy, beat, preset, quietMin, look }
 *   POST /api/lights/looks    { save: "Name" } (what the lights show now), { add: {preset} }
 *                             (a whole preset, e.g. one that fires Govee snapshots), { forget: "my-id" }
 *   POST /api/lights/engine   the engine's report; answers settings and the song's tempo
 *   POST /api/lights/part     { part: lamp|bar1|bar2, on?, color?, level? } (Vibes parts, parts.js)
 *
 * Any other way of setting the lights wins: an Ambience scene or light that
 * includes the Govee lights calls giveWay('hub'), which turns music lights off without
 * putting old state back over the new one. The engine notices changes made
 * outside the hub (Govee app, voice, Home Assistant) itself and reports them.
 *
 * Lights follow pauses (sync audit fix D, Ian's pick 1): whenever the lamp or
 * bars are set another way while follow is on (music lights give way, a
 * preset is picked, an Ambience scene with them), follow stays on but
 * paused (followPaused), so the next Spotify start leaves the lights as set.
 * Switching follow on again (TV, Home Assistant, ./hub) or music lights on
 * clears it. o.onFollowPause(paused) hears each change (Home Assistant's note).
 *
 * Paired presets (looks.js): picking one turns music lights off (at once, no
 * put-back) and the engine paints it. Switching music lights on pauses it;
 * when they stop, the engine paints the look again instead of putting back
 * what Home Assistant saved. Anything else that sets the lights (an Ambience
 * scene, the Govee app) ends the look.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const settingsLib = require('./settings');
const looksLib = require('./looks');
const partsLib = require('./parts');

const FILE = 'lights.json';
const PARTS_FILE = 'lights-parts.json';
const ENGINE_STALE_MS = 10000;

function createStore(opt) {
  const o = opt || {};
  const file = path.join(o.dataDir, FILE);
  const log = o.log || (() => {});
  const now = o.now || Date.now;
  const songBpm = o.songBpm || (() => 0);
  const onChange = o.onChange || (() => {});   // presets, the preset on, or music on/off changed (the screens' resource)
  const onFollowPause = o.onFollowPause || (() => {});   // (paused) when follow is paused or no longer paused
  let s = settingsLib.defaults();
  try { s = settingsLib.clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { /* first run */ }
  let engine = null;
  let engineAt = 0;
  let onRev = s.on ? s.rev : 0;          // the rev of the last switch on
  let waiters = [];                      // giveWay() calls waiting for the engine to stop
  // For the room readout (roomView): who switched music lights on or picked the
  // preset, and when. Kept in memory only; after a restart the settings file's
  // time stands in and "who" is not known.
  let fileAt = 0;
  try { fileAt = Math.round(fs.statSync(file).mtimeMs); } catch (e) { fileAt = 0; }
  const held = { onBy: '', onAt: s.on ? fileAt : 0, lookBy: '', lookAt: s.look ? fileAt : 0, offAt: fileAt };
  const savedFile = path.join(o.dataDir, looksLib.SAVED_FILE);
  let saved = [];
  try { saved = looksLib.checkList(JSON.parse(fs.readFileSync(savedFile, 'utf8')).looks, 'saved look').map((l) => Object.assign(l, { saved: true })); } catch (e) { saved = []; }
  // A saved preset with a built-in preset's id (Chill and Chill moving, saved on
  // the Pi before they were built in, 2026-12-08) gives way to the built-in one:
  // one preset per id. The file is left as it is until the next save or forget.
  const shadowed = saved.filter((l) => looksLib.BUILT_IN.some((b) => b.id === l.id)).length;
  if (shadowed) {
    saved = saved.filter((l) => !looksLib.BUILT_IN.some((b) => b.id === l.id));
    log('music lights: ' + shadowed + ' saved preset' + (shadowed === 1 ? '' : 's') + ' replaced by the built-in one' + (shadowed === 1 ? '' : 's'));
  }

  // Vibes parts (parts.js): the floor lamp, Bar 1 and Bar 2 each by itself,
  // painted as the still look "parts". Kept in data/lights-parts.json.
  // o.readBars: () => Promise of Home Assistant's read of the bars, for a
  // first part change with no preset on (optional).
  const partsFile = path.join(o.dataDir, PARTS_FILE);
  const readBars = typeof o.readBars === 'function' ? o.readBars : () => Promise.resolve(null);
  let parts = partsLib.defaults();
  try { parts = partsLib.clean(JSON.parse(fs.readFileSync(partsFile, 'utf8')).parts); } catch (e) { parts = partsLib.defaults(); }

  const allLooks = () => looksLib.BUILT_IN.concat(saved);
  // o.extraLooks: () => [look, ...] found by id but never listed (Moods' own lamp and bars looks).
  const extraLooks = typeof o.extraLooks === 'function' ? o.extraLooks : () => [];
  // o.meterMap: () => Crescendo's wall map (crescendo.mapFromWall) or null (Moods builds it).
  const meterMap = typeof o.meterMap === 'function' ? o.meterMap : () => null;
  const ROOM = looksLib.ROOM_MIC.id;
  const lookById = (id) => (id === partsLib.ID ? partsLib.toLook(parts) : null) || (id === ROOM ? looksLib.ROOM_MIC : null) || allLooks().find((l) => l.id === id) || (extraLooks() || []).find((l) => l && l.id === id) || null;

  function saveLooks() {
    try {
      fs.writeFileSync(savedFile + '.tmp', JSON.stringify({ v: 1, looks: saved }, null, 2) + '\n');
      fs.renameSync(savedFile + '.tmp', savedFile);
    } catch (e) {
      log('music lights: could not save the presets (' + (e && e.code) + ')');
    }
  }

  function save() {
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify(s, null, 2) + '\n');
      fs.renameSync(file + '.tmp', file);
    } catch (e) {
      log('music lights: could not save the settings (' + (e && e.code) + ')');
    }
  }

  function setAll(fields, by) {
    const was = s;
    s = settingsLib.clean(Object.assign({}, s, fields, { rev: s.rev + 1 }));
    if (s.on && !was.on) { held.onBy = by || ''; held.onAt = now(); }
    if (!s.on && was.on) held.offAt = now();
    if (s.look && s.look !== was.look) { held.lookBy = by || ''; held.lookAt = now(); }
    save();
    onChange();
    if (s.followPaused !== was.followPaused) {
      if (s.followPaused) log('music lights: Lights follow paused, the lights were set another way');
      try { onFollowPause(s.followPaused); } catch (e) { /* a note only */ }
    }
    return s;
  }

  // The fields that pause Lights follow when it is on (and not paused yet).
  function pauseIf(fields) {
    if (s.follow && !s.followPaused) fields.followPaused = true;
    return fields;
  }

  function lookList() {
    return allLooks().map((l) => {
      const r = looksLib.resolve(Object.assign({}, l, { motion: 'still' }), 0);
      return { id: l.id, name: l.name, es: l.es, motion: l.motion, saved: !!l.saved, lamp: r.lamp, bars: r.bars, facts: l.facts ? JSON.parse(JSON.stringify(l.facts)) : null };
    });
  }

  // What the TV and phone draw: the presets (colors only), the one on, and
  // whether music lights run (a preset is then paused).
  function screenData() {
    return {
      looks: lookList().map((l) => ({ id: l.id, name: l.name, es: l.es, motion: l.motion, saved: l.saved, lamp: l.lamp.colors, bars: l.bars.colors, facts: l.facts })),
      on: s.look,
      music: s.on,
      follow: s.follow,
      ear: s.ear,
      followPaused: s.followPaused,
      parts: partsView()
    };
  }

  // The parts as screens and Home Assistant show them: on/off only while
  // the parts look is the one on (and music lights are not running).
  // While another preset shows (music lights off), each part shows what
  // that preset does to it (a Govee app scene: on, colors not known).
  function partsView() {
    const active = s.look === partsLib.ID && !s.on;
    const cur = !active && s.look && !s.on ? lookById(s.look) : null;
    if (!cur) return partsLib.view(parts, active);
    const r = looksLib.resolve(Object.assign({}, cur, { motion: 'still' }), 0);
    const v = partsLib.view(partsLib.seed(r, parts, null), false, true);
    v.items.forEach((it) => {
      const L = r[partsLib.DEVICE[it.id]];
      if (L && !L.colors && !L.off && !L.keep) { it.colors = []; it.color = ''; }
    });
    return v;
  }

  function saveParts() {
    try {
      fs.writeFileSync(partsFile + '.tmp', JSON.stringify({ v: 1, parts: parts }, null, 2) + '\n');
      fs.renameSync(partsFile + '.tmp', partsFile);
    } catch (e) {
      log('music lights: could not save the parts (' + (e && e.code) + ')');
    }
  }

  // One part changed (Vibes, Home Assistant, ./hub): { part, on?, color?,
  // level? }. The parts start from what the preset on now shows (or, with
  // none, Home Assistant's read of the bars; the lamp then left as it is),
  // and are painted as the look "parts": music lights stop and Lights follow
  // pauses, as with any preset a person picks. Resolves status(); a bad
  // change rejects with a 400.
  // One at a time: a second change waits for the first (and its read of the bars).
  let partQueue = Promise.resolve();
  function setPart(body, by) {
    const run = partQueue.then(() => setPartNow(body, by));
    partQueue = run.catch(() => {});
    return run;
  }

  async function setPartNow(body, by) {
    const c = partsLib.checkChange(body);
    let base = parts;
    if (s.look !== partsLib.ID || s.on) {
      const cur = s.look && s.look !== partsLib.ID ? lookById(s.look) : null;
      let bars = null;
      if (!cur && s.look !== partsLib.ID) { try { bars = await readBars(); } catch (e) { bars = null; } }
      base = s.look === partsLib.ID ? parts : partsLib.seed(cur ? looksLib.resolve(Object.assign({}, cur, { motion: 'still' }), 0) : null, parts, bars);
    }
    parts = partsLib.apply(base, c);
    saveParts();
    const r = change({ look: partsLib.ID }, by);
    log('music lights: ' + partsLib.LABELS[c.part].name.toLowerCase() + ' set' + (c.on === false ? ' off' : c.on === true ? ' on' : ''));
    return r;
  }

  // A person's change. Throws a 400 with a plain reason.
  // by: who asked, for the room readout only ('mood' from Moods; else 'you').
  function change(body, by) {
    const c = settingsLib.checkChange(body);
    const extra = {};
    if (c.look) {
      if (!lookById(c.look)) throw Object.assign(new Error('no preset "' + c.look + '" (./hub lights presets lists them)'), { status: 400 });
      // A preset wins over music lights: off at once, nothing put back.
      extra.lookAt = s.rev + 1;
      if (s.on || c.on === true) { c.on = false; extra.offReason = s.on ? 'look' : s.offReason; extra.gaveWay = []; }
      // A person's preset is the lights set another way; a mood's own look (Sunrise) is not.
      if (by !== 'mood') pauseIf(extra);
    } else {
      if (c.on === true) { extra.offReason = ''; extra.gaveWay = []; extra.followPaused = false; }
      if (c.on === false && s.on) { extra.offReason = 'you'; extra.gaveWay = []; }
    }
    // A person's wall sync switch is theirs: Lights follow no longer undoes it.
    if (c.wall !== undefined) extra.wallBy = '';
    // Follow switched on again (./hub lights follow on, the mailbox): no longer paused.
    if (c.follow === true) extra.followPaused = false;
    // Follow off while its Room mic preset shows: that preset ends too (the engine switches the lamp and bars off).
    if (c.follow === false && s.look === ROOM && c.look === undefined) extra.look = '';
    const one = Object.keys(c).length === 1;
    // Follow on by itself (./hub lights follow on, the mailbox) with Room mic as its ear: the whole switch, so Room mic's preset comes on too.
    if (c.follow === true && one && s.ear === 'room') return followSwitch(true);
    const was = s.on;
    setAll(Object.assign(c, extra), by === 'mood' ? 'mood' : 'you');
    if (!was && s.on) onRev = s.rev;
    if (c.follow !== undefined && one) { log('music lights: follow Spotify switched ' + (s.follow ? 'on' : 'off')); return status(); }
    if (c.wall !== undefined && one) { log('music lights: wall sync switched ' + (s.wall ? 'on' : 'off')); return status(); }
    if (c.look === partsLib.ID) return status();   // setPart says what changed
    if (c.look) log('music lights: preset picked' + (was ? ', music lights off' : ''));
    else if (c.look === '') log('music lights: preset cleared');
    else if (was !== s.on) log('music lights: switched ' + (s.on ? 'on' : 'off'));
    else log('music lights: settings changed');
    return status();
  }

  // Spotify just started playing on the Pi's own speaker (soloistws.js):
  // with follow on, music lights switch on, as ./hub lights on would.
  // Returns true when it switched them on.
  function followStart() {
    if (!s.follow || s.on || s.ear === 'room') return false;   // Room mic: the lights hear the room, not the Pi
    if (s.followPaused) {
      log('music lights: Spotify started, Lights follow is paused (the lights were set another way), left off');
      return false;
    }
    setAll({ on: true, offReason: '', gaveWay: [] }, 'Lights follow');
    onRev = s.rev;
    log('music lights: switched on (Spotify started on the Pi\'s speaker)');
    return true;
  }

  // The Lights follow switch on the TV's Now Playing page (one tap, no
  // CLI): on = follow on and music lights on now (the engine waits for a
  // beat, and the next Spotify start switches them on again after a quiet
  // stop); off = follow off and music lights off. Nothing else turns on.
  //
  // ear (with on): 'pi' (the default, as before) or 'room' (Room mic: music
  // lights off and the hidden preset looks.ROOM_MIC on, so the lamp and bars
  // run Govee's music mode; the engine paints it as any preset). Left out:
  // the ear follow had last. Off with Room mic showing ends that preset; the
  // engine then switches the lamp and bars off.
  function followSwitch(on, ear) {
    if (typeof on !== 'boolean') throw Object.assign(new Error('send { "on": true } or { "on": false }'), { status: 400 });
    if (ear !== undefined && ear !== 'pi' && ear !== 'room') throw Object.assign(new Error('"ear" is "pi" or "room"'), { status: 400 });
    const was = s.on;
    const e = on ? (ear || s.ear) : s.ear;
    const f = { follow: on, ear: e, followPaused: false };
    if (on && e === 'room') {
      // A preset that ends music lights at once (offReason 'look'): nothing put back first.
      Object.assign(f, { look: ROOM, lookAt: s.rev + 1 });
      if (s.on) Object.assign(f, { on: false, offReason: 'look', gaveWay: [] });
    } else {
      if (on && !s.on) Object.assign(f, { on: true, offReason: '', gaveWay: [] });
      if (!on && s.on) Object.assign(f, { on: false, offReason: 'you', gaveWay: [] });
      if (s.look === ROOM) f.look = '';
    }
    setAll(f, 'Lights follow switch');
    if (!was && s.on) onRev = s.rev;
    log('music lights: follow switched ' + (on ? 'on (' + (e === 'room' ? 'Room mic' : 'Pi music') + ')' : 'off') + ' on a screen' + (was !== s.on ? ', music lights ' + (s.on ? 'on' : 'off') : ''));
    return status();
  }

  // Lights follow started its wall effect: wall sync on, so the board's sound
  // effect hears the Pi's music (its own mic barely hears the speaker). Marked
  // as follow's only when follow switched it on; one a person switched on is
  // left theirs. Returns true when it switched it on.
  function followWallOn() {
    if (s.wall) return false;
    setAll({ wall: true, wallBy: 'follow' });
    log('music lights: wall sync on for Lights follow');
    return true;
  }
  // Lights follow put Crescendo on the wall (crescendo.js): the engine draws it.
  // Returns true when it switched it on.
  function followMeterOn() {
    if (s.meter) return false;
    setAll({ meter: true });
    log('music lights: Crescendo on for Lights follow');
    return true;
  }
  // Crescendo left the wall (follow off, Mood off, a mood or another effect over it).
  function followMeterOff() {
    if (!s.meter) return false;
    setAll({ meter: false });
    log('music lights: Crescendo off');
    return true;
  }

  // Follow's wall effect ended: wall sync off again, only if follow turned it on.
  // Returns true when it switched it off.
  function followWallOff() {
    if (!s.wall || s.wallBy !== 'follow') return false;
    setAll({ wall: false, wallBy: '' });
    log('music lights: wall sync off, Lights follow\'s wall effect ended');
    return true;
  }

  // The Pi's speaker went away (POST /api/speaker): nothing is left to hear,
  // so music lights stop the way they do after the quiet minutes (the engine
  // puts the lights back as they were). Returns true when they were on.
  function speakerGone() {
    if (!s.on) return false;
    setAll({ on: false, offReason: 'speaker', gaveWay: [] });
    log('music lights: off, the Pi\'s speaker disconnected');
    return true;
  }

  // The lights are about to be set another way through the hub (Ambience).
  // Resolves true once the engine has stopped (its next report says off),
  // or after waitMs, so the new setting is not painted over by a last frame.
  // Resolves false at once when music lights were off. Lights follow pauses.
  function giveWay(who, waitMs) {
    if (!s.on) {
      const f = pauseIf({});
      if (s.look) f.look = '';
      if (Object.keys(f).length) setAll(f);
      if (f.look === '') log('music lights: preset ended, the lights were set another way');
      return Promise.resolve(false);
    }
    setAll(pauseIf({ on: false, offReason: 'gave-way', gaveWay: [who || 'hub'], look: '' }));
    log('music lights: off, the lights were set another way');
    if (!(engine && now() - engineAt < ENGINE_STALE_MS) || engine.state === 'off') return Promise.resolve(true);
    return new Promise((resolve) => {
      const w = { resolve: resolve, timer: null };
      w.timer = setTimeout(() => { waiters = waiters.filter((x) => x !== w); resolve(true); }, waitMs === undefined ? 2500 : waitMs);
      waiters.push(w);
    });
  }

  // The engine's once-a-second report.
  function engineReport(body) {
    const b = body && typeof body === 'object' ? body : {};
    engine = {
      state: typeof b.state === 'string' ? b.state.slice(0, 20) : 'off',
      sound: b.sound === true,
      bpm: Number.isFinite(b.bpm) ? Math.round(b.bpm) : 0,
      vibe: Number.isFinite(b.vibe) ? b.vibe : 0,
      quietFor: Number.isFinite(b.quietFor) ? b.quietFor : 0,
      capture: typeof b.capture === 'string' ? b.capture.slice(0, 12) : '',
      lights: Array.isArray(b.lights) ? b.lights.filter((k) => k === 'lamp' || k === 'bars') : [],
      ha: b.ha === true,
      look: typeof b.look === 'string' && settingsLib.LOOK_ID.test(b.look) ? b.look : '',
      snapshots: cleanSnapshots(b.snapshots),
      wall: cleanWall(b.wall),
      meter: cleanMeter(b.meter)
    };
    engineAt = now();
    if (engine.state === 'off' && waiters.length) {
      waiters.forEach((w) => { clearTimeout(w.timer); w.resolve(true); });
      waiters = [];
    }
    (Array.isArray(b.events) ? b.events : []).slice(0, 10).forEach((e) => {
      if (!e || typeof e !== 'object') return;
      // The look the engine painted was changed another way: it has ended.
      if (e.type === 'look-changed') {
        if (s.look && !s.on && e.lookAt === s.lookAt) {
          setAll(pauseIf({ look: '' }));
          log(Array.isArray(e.off) && e.off.length ? 'music lights: preset stopped, a light was switched off another way' : 'music lights: preset ended, the lights were set another way');
        }
        return;
      }
      // Raised before the latest switch on (a resend, or news from an older
      // session): it must not turn the new session off.
      if (Number.isInteger(e.rev) && e.rev < onRev) return;
      if (e.type === 'quiet' && s.on) setAll({ on: false, offReason: 'quiet', gaveWay: [] });
      if (e.type === 'no-lights' && s.on) setAll({ on: false, offReason: '', gaveWay: [] });
      if (e.type === 'gave-way' && s.on) {
        const lights = Array.isArray(e.lights) ? e.lights.filter((k) => k === 'lamp' || k === 'bars') : [];
        setAll(pauseIf({ on: false, offReason: 'gave-way', gaveWay: lights, look: '' }));
      }
    });
    const bpm = songBpm();
    const reply = { ok: true, settings: s, look: s.look ? lookById(s.look) : null, song: { bpm: Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm) : 0 } };
    // Crescendo's map of the wall (where each bulb sits, the board's brightness, the power budget).
    if (s.meter) { let m = null; try { m = meterMap(); } catch (e) { m = null; } reply.meter = m || null; }
    return reply;
  }

  // Wall sync as the engine sees it: a state word and a packet count.
  function cleanWall(w) {
    const states = ['off', 'nowhere', 'deaf', 'waiting', 'sending'];
    if (!w || typeof w !== 'object') return { state: 'off', sent: 0 };
    return { state: states.indexOf(w.state) >= 0 ? w.state : 'off', sent: Number.isInteger(w.sent) && w.sent >= 0 ? w.sent : 0 };
  }

  // Crescendo as the engine sees it: a state word and a frame count.
  function cleanMeter(w) {
    const states = ['off', 'nowhere', 'nomap', 'deaf', 'waiting', 'drawing'];
    if (!w || typeof w !== 'object') return { state: 'off', sent: 0 };
    return { state: states.indexOf(w.state) >= 0 ? w.state : 'off', sent: Number.isInteger(w.sent) && w.sent >= 0 ? w.sent : 0 };
  }

  // The Govee app snapshots each light has, as the engine read them (names only).
  function cleanSnapshots(x) {
    const out = {};
    if (!x || typeof x !== 'object') return out;
    ['lamp', 'bars'].forEach((k) => {
      if (Array.isArray(x[k])) out[k] = x[k].filter((n) => typeof n === 'string' && n.length <= 60).slice(0, 40);
    });
    return out;
  }

  function status() {
    const fresh = engine && now() - engineAt < ENGINE_STALE_MS;
    return {
      settings: s,
      preset: settingsLib.presetOf(s),
      palettes: settingsLib.PALETTES.palettes.map((p) => ({ id: p.id, name: p.name, es: p.es, colors: p.colors })),
      // Presets with the colors each light shows (still), for pickers to draw.
      looks: lookList(),
      engine: fresh ? Object.assign({ running: true, seenAgo: Math.round((now() - engineAt) / 1000) }, engine) : { running: false, seenAgo: engine ? Math.round((now() - engineAt) / 1000) : null }
    };
  }

  // For the room readout (pi/room.js): what music lights hold, who asked and
  // when, and the engine's last report. Read only.
  function roomView() {
    const fresh = !!engine && now() - engineAt < ENGINE_STALE_MS;
    const look = s.look ? lookById(s.look) : null;
    const moodLook = !!s.look && s.look !== ROOM && (held.lookBy === 'mood' || !allLooks().some((l) => l.id === s.look));
    return {
      on: s.on, look: s.look, lookName: look ? look.name : '', lookBy: moodLook ? 'mood' : 'preset',
      by: s.on ? held.onBy : held.lookBy, onAt: held.onAt, lookAt: held.lookAt, at: s.on ? held.onAt : s.look ? held.lookAt : held.offAt,
      offReason: s.offReason, gaveWay: s.gaveWay.slice(), follow: s.follow, ear: s.ear, followPaused: s.followPaused,
      engine: fresh ? { running: true, state: engine.state, look: engine.look, lights: engine.lights.slice(), at: engineAt } : { running: false, at: engineAt }
    };
  }

  // Save a preset (an object from looksLib.fromStates) or forget a saved one.
  // Saving under a name already saved replaces it.
  function saveLook(look) {
    const l = looksLib.check(Object.assign({}, look, { saved: true }), 'the preset');
    if (looksLib.BUILT_IN.some((b) => b.id === l.id)) throw Object.assign(new Error('that name belongs to a built-in preset; pick another'), { status: 400 });
    const rest = saved.filter((x) => x.id !== l.id);
    if (rest.length >= looksLib.MAX_SAVED) throw Object.assign(new Error('already ' + looksLib.MAX_SAVED + ' saved presets; forget one first'), { status: 400 });
    saved = rest.concat([l]);
    saveLooks();
    onChange();
    if (s.look === l.id) setAll({ lookAt: s.rev + 1 });   // repaint the new colors
    log('music lights: preset saved (' + saved.length + ' saved)');
    return status();
  }

  function forgetLook(id) {
    const l = saved.find((x) => x.id === id);
    if (!l) throw Object.assign(new Error(lookById(id) ? 'built-in presets cannot be forgotten' : 'no saved preset "' + id + '"'), { status: 400 });
    saved = saved.filter((x) => x.id !== id);
    saveLooks();
    onChange();
    if (s.look === id) setAll({ look: '' });
    log('music lights: preset forgotten (' + saved.length + ' saved)');
    return status();
  }

  return { change: change, setPart: setPart, partsView: partsView, followStart: followStart, followSwitch: followSwitch, followWallOn: followWallOn, followWallOff: followWallOff, followMeterOn: followMeterOn, followMeterOff: followMeterOff, speakerGone: speakerGone, giveWay: giveWay, engineReport: engineReport, status: status, roomView: roomView, settings: () => s, screenData: screenData, saveLook: saveLook, forgetLook: forgetLook, lookById: lookById };
}

module.exports = { FILE: FILE, PARTS_FILE: PARTS_FILE, ENGINE_STALE_MS: ENGINE_STALE_MS, createStore: createStore };
