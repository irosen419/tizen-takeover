/*
 * Vibes "Now" and "Everything off" (Vibes build PR 2; design
 * https://claude.ai/artifact/3omJWCiqZLSRA8cUnZmoSc, plan section "Now and
 * Everything off").
 *
 * now(src) is pure: one line per owner from the sync audit, for every screen
 * and Home Assistant alike, so no screen has to guess:
 *   wall    the plant wall   (Moods controller: a mood, a wall effect, Wall
 *           sections, a Vibes chip, Wall off, changed outside, not answering)
 *   lamps   the floor lamp and bars (music lights: a preset, a mood's look,
 *           Follow music, music lights, changed outside, off, not in use)
 *   room    the room lights (Home Assistant's, through pi/ambience.js): how many on
 *   sound   the Pi's speaker (a mood's own sound, Spotify on Home Hub, quiet)
 *   follow  Follow music on or off; ear: what it hears while on ('room' =
 *           Room mic, 'pi' = the Pi's music, '' off); any: is anything Everything off would end on
 * Names come with their Spanish ("es") from the catalogs; a screen picks one.
 * Nothing here names an address, an entity id or a song.
 *
 * createVibes(deps) -> { allOff(by), undo(by), undoUntil(), busy() }
 *   Everything off ends, in this order: Follow music and music lights (the
 *   lamp and bars are left off, never put back), the plant wall (Wall off:
 *   its mood, effect and the mood's sound stop), the floor lamp and bars
 *   (Home Assistant, sent twice a moment apart so a frame on its way cannot
 *   light them again), and every room light Vibes lists (real lights only: plugs such as the
 *   Grow Lights and the humidifier are left alone).
 *   Never Spotify, never a light Vibes does not list. What was on is kept for
 *   UNDO_MS: undo() puts it back (the lights at their level, the mood with
 *   its sound, the effect, Wall sections or the Vibes chip, the preset,
 *   music lights or Follow music with its wall effect). Each part goes on
 *   by itself: one that fails does not stop the others (result "partial").
 *   deps: { log, now, timers, moods, musicLights, lights, lightsHa, followSet,
 *           wallChip () -> the Vibes chip id on the wall or '', onChange () }
 * Log lines start "vibes:" and hold fixed words and counts only.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const roomLooksLib = require('./roomlooks');
const ROOM_MIC = require('./lights/looks').ROOM_MIC.id;   // Follow music: Room mic's hidden lamp and bars preset

const UNDO_MS = 15000;          // the screens offer Undo for 10 s; the Pi waits a little longer
const RESEND_MS = 1500;         // the lamp and bars get "off" once more after this
const SECTIONS = { name: 'Wall sections', es: 'Secciones de la pared', motion: 'still', color: '#ffa957' };
const RAW = { name: 'Vibes look', es: 'Luz de Vibras', motion: 'still', color: '' };
const FOLLOW_COLOR = '#f0b45a';
const PARTS = { name: 'Custom', es: 'Personalizado' };
const HEX = /^#[0-9a-f]{6}$/i;

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x : []);
const word = (x, max) => (typeof x === 'string' ? x.slice(0, max || 60) : '');
const hex = (x) => (typeof x === 'string' && HEX.test(x) ? x.toLowerCase() : '');
const rgbHex = (c) => (Array.isArray(c) && c.length === 3 ? '#' + c.map((v) => ('0' + Math.max(0, Math.min(255, v | 0)).toString(16)).slice(-2)).join('') : '');
const motionOf = (facts, dflt) => (isObj(facts) && typeof facts.motion === 'string' ? facts.motion : dflt || 'still');
const named = (o) => ({ name: word(o && o.name), es: word(o && (o.es || o.name)) });

/* --- the wall --- */
// src.wall: the Moods controller's roomView(); src.moods: its resource data
// (moods with name, es, sw, facts); src.effects: its effects() list; src.crescendo:
// crescendo.CHOICE; src.wallSeen: Ambience's read { reachable, on } or null;
// src.chip: { name } of the Vibes chip on the wall, when one is.
function wallOf(src) {
  const w = isObj(src.wall) ? src.wall : {};
  if (!w.configured) return { state: 'none' };
  const seen = isObj(src.wallSeen) ? src.wallSeen : null;
  if (seen && seen.reachable === false) return { state: 'gone' };
  if (w.outside) return { state: 'outside' };
  const moods = isObj(src.moods) ? list(src.moods.moods) : [];
  if (w.fx) {
    const fxs = isObj(src.effects) ? list(src.effects.items) : [];
    const cr = isObj(src.crescendo) ? src.crescendo : null;
    const builtIn = isObj(src.effects) ? list(src.effects.builtIn) : [];
    const e = (cr && cr.id === w.fx ? cr : null) || fxs.find((x) => x && x.id === w.fx) || builtIn.find((x) => x && x.id === w.fx) || { name: w.name || w.fx };
    const facts = e.facts || (builtIn.find((x) => x && x.id === w.fx) || {}).facts;
    return Object.assign({ state: 'on', kind: 'fx', id: w.fx, by: w.by === 'follow' ? 'follow' : 'fx', motion: motionOf(facts, 'moving'), color: hex(list(e.swatch)[0]) }, named(e));
  }
  if (w.id && w.id !== 'off') {
    const m = moods.find((x) => x && x.id === w.id) || { name: w.name || w.id };
    return Object.assign({ state: 'on', kind: 'mood', id: w.id, by: 'mood', motion: motionOf(m.facts), color: hex(list(m.sw)[0]) }, named(m));
  }
  if (w.wall === 'sections') return Object.assign({ state: 'on', kind: 'sections', id: 'sections', by: 'hub', motion: SECTIONS.motion, color: SECTIONS.color }, named(SECTIONS));
  if (w.raw) {
    const chip = isObj(src.chip) && src.chip.name ? { name: src.chip.name, es: src.chip.name } : RAW;
    return Object.assign({ state: 'on', kind: 'chip', id: '', by: 'vibes', motion: 'still', color: '' }, named(chip));
  }
  return { state: 'off' };
}

/* --- the floor lamp and bars --- */
// src.lamps: the music lights store's roomView(); src.looks: its screenData().looks;
// src.parts: its partsView() (Vibes parts).
function lampsOf(src, wall) {
  const l = isObj(src.lamps) ? src.lamps : null;
  if (!l) return { state: 'idle' };
  // Follow music with Room mic: the lamp and bars in Govee's own music mode.
  if (!l.on && l.follow && l.followPaused !== true && l.ear === 'room' && l.look === ROOM_MIC) return { state: 'follow', by: 'follow', ear: 'room', color: FOLLOW_COLOR };
  if (l.on) {
    const e = isObj(l.engine) ? l.engine : {};
    const quiet = e.running && (e.state === 'quiet' || e.state === 'off');
    return Object.assign({ state: l.follow ? (quiet ? 'waiting' : 'follow') : (quiet ? 'waiting' : 'music'), by: l.follow ? 'follow' : 'music', color: FOLLOW_COLOR }, l.follow ? { ear: 'pi' } : {});
  }
  // The Vibes parts (floor lamp, Bar 1, Bar 2 set one by one): "Custom",
  // off when every part is off; the color of the first lit part.
  if (l.look === 'parts' && isObj(src.parts)) {
    const items = list(src.parts.items);
    const lit = items.filter((p) => p && p.on === true);
    if (!lit.length && items.some((p) => p && p.on === false)) return { state: 'off' };
    if (lit.length) return Object.assign({ state: 'on', kind: 'parts', id: 'parts', by: 'preset', motion: 'still', color: rgbHex(list(lit[0].colors)[0]) }, PARTS);
  }
  if (l.look) {
    const looks = list(src.looks);
    const k = looks.find((x) => x && x.id === l.look);
    if (l.lookBy === 'mood' && wall && wall.kind === 'mood') {
      return { state: 'on', kind: 'mood', id: wall.id, by: 'mood', name: wall.name, es: wall.es, motion: wall.motion, color: wall.color };
    }
    const lamp = k && Array.isArray(k.lamp) ? k.lamp : [];
    return Object.assign({ state: 'on', kind: 'preset', id: l.look, by: l.lookBy === 'mood' ? 'mood' : 'preset', motion: k ? word(k.motion, 12) || 'still' : 'still', color: rgbHex(lamp[0]) }, named(k || { name: l.lookName || l.look }));
  }
  if (l.offReason === 'gave-way' && list(l.gaveWay).some((x) => x === 'lamp' || x === 'bars')) return { state: 'outside' };
  if (l.offReason === 'gave-way' && list(l.gaveWay).indexOf('alloff') >= 0) return { state: 'off' };
  if (l.offReason === 'you' || l.offReason === 'quiet' || l.offReason === 'alloff') return { state: 'off' };
  return { state: 'idle' };
}

/* --- the room lights (Home Assistant's) --- */
// src.room: pi/ambience.js status(): { state, lights: [{ on, reachable }] }
function roomOf(src) {
  const r = isObj(src.room) ? src.room : {};
  // Plugs (switches: Grow Lights, humidifier, ...) are not room lights here.
  const ls = list(r.lights).filter((x) => isObj(x) && x.kind !== 'switch');
  const on = ls.filter((x) => x.on === true && x.reachable !== false).length;
  return { on, of: ls.length, gone: ls.filter((x) => x.reachable === false).length, away: r.state === 'error' };
}

/* --- the Pi's speaker --- */
// src.sound: { mood: true when the mood on now plays its sound }; src.spotify: soloist state.
function soundOf(src, wall) {
  if (isObj(src.sound) && src.sound.mood && wall.kind === 'mood') return { state: 'mood', name: wall.name, es: wall.es };
  const s = isObj(src.spotify) ? src.spotify : {};
  if (s.connected && s.active && (s.status === 'playing' || s.status === 'buffering')) return { state: 'spotify' };
  return { state: 'quiet' };
}

function now(src) {
  const s = isObj(src) ? src : {};
  const wall = wallOf(s);
  const lamps = lampsOf(s, wall);
  const room = roomOf(s);
  const sound = soundOf(s, wall);
  // A paused Follow music (the lights were set another way) counts as off, as the switch shows it.
  const follow = !!(isObj(s.lamps) && s.lamps.follow && s.lamps.followPaused !== true);
  // What Follow music listens to while on: 'room' (Room mic) or 'pi' (the Pi's music); '' while off.
  const ear = follow ? (s.lamps.ear === 'room' ? 'room' : 'pi') : '';
  const any = wall.state === 'on' || wall.state === 'outside' || ['on', 'music', 'follow', 'waiting', 'outside'].indexOf(lamps.state) >= 0 ||
    room.on > 0 || sound.state === 'mood' || follow;
  const until = Number.isFinite(s.undoUntil) && s.undoUntil > 0 ? s.undoUntil : 0;
  // The whole-room looks (roomlooks.js view()), passed on as they are.
  const roomLooks = isObj(s.roomLooks) ? s.roomLooks : null;
  return { wall, lamps, room, sound, follow, ear, any, undo: until ? { until } : null, roomLooks };
}

/* --- Everything off, and Undo --- */

function createVibes(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const clock = d.now || Date.now;
  const timers = d.timers || { setTimeout, clearTimeout };
  const onChange = d.onChange || (() => {});
  let saved = null;      // { at, until, before }
  let running = null;    // the call on its way (one at a time)
  let resend = null;
  let expire = null;

  const safe = (p) => Promise.resolve().then(p).then((r) => r, () => 'failed');

  // What is on now, to put back. Read only.
  function capture() {
    const w = d.moods && d.moods.roomView ? d.moods.roomView() : {};
    const flat = d.moods && d.moods.nowFlat ? d.moods.nowFlat() : {};
    const ls = d.musicLights ? d.musicLights.settings() : {};
    const rv = d.musicLights && d.musicLights.roomView ? d.musicLights.roomView() : {};
    let wall = null;
    if (w.configured && !w.outside) {
      if (w.fx && w.by !== 'follow') {
        const ms = d.moods.status ? d.moods.status() : {};
        const colors = isObj(ms) && isObj(ms.fx) && typeof ms.fx.colors === 'string' ? ms.fx.colors : '';
        wall = { kind: 'fx', id: w.fx, bri: w.bri, colors };
      }
      else if (w.id && w.id !== 'off') wall = { kind: 'mood', id: w.id, bri: w.bri, sound: !!flat.sound };
      else if (w.wall === 'sections') wall = { kind: 'sections' };
      else if (w.raw) { const chip = d.wallChip ? d.wallChip() : ''; if (chip) wall = { kind: 'chip', id: chip }; }
    }
    const lamps = {
      // A paused Follow music is not put back (turning it on would end the pause).
      follow: ls.follow === true && ls.followPaused !== true,
      ear: ls.ear === 'room' ? 'room' : 'pi',
      fx: ls.follow === true && ls.followPaused !== true && w.fx && w.by === 'follow' ? w.fx : '',
      music: ls.on === true && ls.follow !== true,
      look: !ls.on && ls.look && ls.look !== ROOM_MIC && rv.lookBy !== 'mood' ? ls.look : ''
    };
    const room = [];
    const st = d.lights && d.lights.status ? d.lights.status() : {};
    list(st.lights).forEach((l) => {
      if (isObj(l) && typeof l.id === 'string' && l.kind !== 'switch' && l.on === true && l.reachable !== false) room.push({ id: l.id, kind: l.kind === 'switch' ? 'switch' : 'light', pct: l.pct > 0 ? l.pct : 0 });
    });
    return { wall, lamps, room };
  }

  function lampsOff() {
    const ha = d.lightsHa;
    if (!ha || !ha.configured) return Promise.resolve('skipped');
    const keys = ['lamp', 'bars'].filter((k) => ha.has(k));
    if (!keys.length) return Promise.resolve('skipped');
    const send = () => Promise.all(keys.map((k) => ha.restore(k, { on: false })));
    return send().then((r) => {
      if (resend) timers.clearTimeout(resend);
      resend = timers.setTimeout(() => { resend = null; send().catch(() => {}); }, RESEND_MS);
      if (resend && resend.unref) resend.unref();
      return r.every(Boolean) ? 'ok' : r.some(Boolean) ? 'partial' : 'failed';
    });
  }

  function roomOff(before) {
    const st = d.lights && d.lights.status ? d.lights.status() : {};
    const on = list(st.lights).filter((l) => isObj(l) && typeof l.id === 'string' && l.kind !== 'switch' && l.on === true && l.reachable !== false);
    // A light switched on since the capture goes off too, so it comes back on Undo.
    on.forEach((l) => { if (!before.room.some((x) => x.id === l.id)) before.room.push({ id: l.id, kind: l.kind === 'switch' ? 'switch' : 'light', pct: l.pct > 0 ? l.pct : 0 }); });
    if (!on.length) return Promise.resolve({ result: 'ok', n: 0 });
    return Promise.all(on.map((l) => safe(() => d.lights.setLight(l.id, { on: false })).then((r) => r !== 'failed' && !(isObj(r) && r.result === 'failed'))))
      .then((ok) => ({ result: ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed', n: ok.filter(Boolean).length }));
  }

  function word3(parts) {
    const vals = Object.keys(parts).map((k) => parts[k]).filter((v) => v !== 'skipped');
    if (!vals.length || vals.every((v) => v === 'ok')) return 'ok';
    return vals.some((v) => v === 'ok' || v === 'partial') ? 'partial' : 'failed';
  }

  function forgetLater() {
    if (expire) timers.clearTimeout(expire);
    expire = timers.setTimeout(() => { expire = null; if (saved && clock() >= saved.until) { saved = null; onChange(); } }, UNDO_MS + 50);
    if (expire && expire.unref) expire.unref();
  }

  function allOff(by) {
    if (running) return running.then(() => ({ ok: true, result: 'busy' }));
    const before = capture();
    // A second Everything off while Undo is still open keeps what the first one
    // turned off, and adds only what is on again now.
    if (saved && clock() <= saved.until) {
      const old = saved.before;
      if (!before.wall) before.wall = old.wall;
      const l = before.lamps;
      if (!l.follow && !l.music && !l.look && !before.outside) { before.lamps = old.lamps; before.outside = old.outside; }
      old.room.forEach((x) => { if (!before.room.some((y) => y.id === x.id)) before.room.push(x); });
    }
    const parts = {};
    running = (async () => {
      // 0. The floor lamp and bars lit outside the hub (Govee app, Home
      // Assistant): read them first, so Undo can put them back.
      const lm = before.lamps;
      if (!lm.follow && !lm.music && !lm.look && !before.outside && d.lightsHa && d.lightsHa.configured) {
        const out = {};
        for (const k of ['lamp', 'bars']) {
          if (!d.lightsHa.has(k)) continue;
          const st = await safe(() => d.lightsHa.snapshot(k));
          if (isObj(st) && st.on) out[k] = st;
        }
        if (Object.keys(out).length) before.outside = out;
      }
      // 1. Music lights stop and leave the lamp and bars as they are (no put
      // back), then Follow music goes off (its wall effect ends with it).
      parts.music = await safe(async () => {
        const ls = d.musicLights.settings();
        if (ls.on || ls.look) await d.musicLights.giveWay('alloff');
        if (ls.follow && d.followSet) {
          const a = await d.followSet({ on: false });
          return a && a.status === 200 ? 'ok' : 'failed';
        }
        return 'ok';
      });
      // 2. The plant wall: Wall off (a mood, an effect, its sound all stop).
      parts.wall = await safe(async () => {
        const w = d.moods && d.moods.roomView ? d.moods.roomView() : {};
        if (!w.configured) return 'skipped';
        const r = await d.moods.base('off');
        return r && r.result === 'ok' ? 'ok' : 'partial';
      });
      // 3. The floor lamp and bars themselves.
      parts.lamps = await safe(lampsOff);
      // 4. Every room light Vibes lists.
      const room = await safe(() => roomOff(before));
      parts.room = isObj(room) ? room.result : 'failed';
      const result = word3(parts);
      saved = { at: clock(), until: clock() + UNDO_MS, before };
      forgetLater();
      log('vibes: everything off (' + result + '; music ' + parts.music + ', wall ' + parts.wall + ', lamp and bars ' + parts.lamps +
        ', room lights ' + parts.room + (isObj(room) ? ', ' + room.n + ' switched off' : '') + ')' + (by ? ' from ' + by : ''));
      onChange();
      return { ok: true, result, parts, undoUntil: saved.until };
    })();
    const p = running;
    return p.then((r) => { running = null; return r; }, (e) => { running = null; log('vibes: everything off had a problem'); return { ok: false, result: 'failed' }; });
  }

  function undo(by) {
    if (running) return running.then(() => ({ ok: true, result: 'busy' }));
    if (!saved || clock() > saved.until) { saved = null; return Promise.resolve({ ok: true, result: 'expired' }); }
    const b = saved.before;
    saved = null;
    if (expire) { timers.clearTimeout(expire); expire = null; }
    if (resend) { timers.clearTimeout(resend); resend = null; }
    const parts = {};
    running = (async () => {
      parts.room = await safe(async () => {
        if (!b.room.length) return 'skipped';
        const ok = await Promise.all(b.room.map((l) => safe(() => d.lights.setLight(l.id, l.kind === 'switch' || !l.pct ? { on: true } : { on: true, pct: l.pct }))
          .then((r) => r !== 'failed' && !(isObj(r) && r.result === 'failed'))));
        return ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed';
      });
      parts.wall = await safe(async () => {
        const w = b.wall;
        if (!w) return 'skipped';
        let r;
        if (w.kind === 'mood') r = await d.moods.set(w.id, Object.assign({}, Number.isInteger(w.bri) ? { bri: w.bri } : {}, { sound: !!w.sound }));
        else if (w.kind === 'fx') {
          const o = Number.isInteger(w.bri) ? { bri: w.bri } : {};
          // Its color set comes back too; an effect that keeps its own colors takes none.
          r = await (w.colors ? d.moods.fx(w.id, Object.assign({ colors: w.colors }, o)).catch(() => d.moods.fx(w.id, o)) : d.moods.fx(w.id, o));
        }
        else if (w.kind === 'sections') r = await d.moods.base('sections');
        else if (w.kind === 'chip') r = await d.lights.applyMood(w.id);
        return r && (r.result === 'ok' || r.result === 'partial') ? r.result : 'failed';
      });
      parts.lamps = await safe(async () => {
        const l = b.lamps;
        if (l.follow && d.followSet) {
          // Follow music on first; its wall effect only once it is on (a screen's
          // pick while follow is off changes nothing).
          const a = await d.followSet({ on: true, ear: l.ear === 'room' ? 'room' : 'pi' });
          if (!(a && a.status === 200)) return 'failed';
          if (!l.fx) return 'ok';
          const f = await d.followSet({ on: true, fx: l.fx });
          const wr = f && f.status === 200 && isObj(f.body) && isObj(f.body.wall) ? f.body.wall.result : '';
          return wr === 'ok' ? 'ok' : 'partial';
        }
        if (l.look) { d.musicLights.change({ look: l.look }); return 'ok'; }
        if (l.music) { d.musicLights.change({ on: true }); return 'ok'; }
        if (isObj(b.outside) && d.lightsHa) {
          const ok = await Promise.all(Object.keys(b.outside).map((k) => safe(() => d.lightsHa.restore(k, b.outside[k])).then((r) => r === true)));
          return ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed';
        }
        return 'skipped';
      });
      const result = word3(parts);
      log('vibes: undo (' + result + '; room lights ' + parts.room + ', wall ' + parts.wall + ', lamp and bars ' + parts.lamps + ')' + (by ? ' from ' + by : ''));
      onChange();
      return { ok: true, result, parts };
    })();
    const p = running;
    return p.then((r) => { running = null; return r; }, () => { running = null; log('vibes: undo had a problem'); return { ok: false, result: 'failed' }; });
  }

  function undoUntil() { return saved && clock() <= saved.until ? saved.until : 0; }

  function close() {
    if (resend) { timers.clearTimeout(resend); resend = null; }
    if (expire) { timers.clearTimeout(expire); expire = null; }
  }

  return { allOff, undo, undoUntil, busy: () => !!running, close, capture };
}

/* --- text (./hub vibes, the mailbox's vibes.status) --- */

const WALL_WORDS = { none: 'not set up', gone: 'not answering', outside: 'changed outside the hub', off: 'off' };
const LAMP_WORDS = { idle: 'not in use', off: 'off', outside: 'changed outside the hub', music: 'music lights', follow: 'following music', waiting: 'waiting for music' };
const BY_WORDS = { mood: 'mood', fx: 'wall effect', follow: 'Follow music', hub: 'hub', vibes: 'Vibes', preset: 'preset', music: 'music lights' };

function lines(n) {
  if (!isObj(n) || !isObj(n.wall)) return ['Vibes: the server does not know this yet (update the Pi).'];
  const w = n.wall;
  const l = isObj(n.lamps) ? n.lamps : {};
  const r = isObj(n.room) ? n.room : { on: 0, of: 0 };
  const s = isObj(n.sound) ? n.sound : {};
  const one = (x, words) => (x.state === 'on' ? x.name + ' (' + (x.motion || 'still') + ', ' + (BY_WORDS[x.by] || x.by || 'hub') + ')' : words[x.state] || x.state);
  return [
    'Vibes now: ' + (n.any ? 'something is on' : 'everything is off') + (n.undo ? '; Undo open' : '') + '.',
    'Wall: ' + one(w, WALL_WORDS) + '.',
    'Floor lamp and bars: ' + one(l, LAMP_WORDS) + '.',
    'Room lights: ' + r.on + ' of ' + r.of + ' on' + (r.gone ? ', ' + r.gone + ' not answering' : '') + (r.away ? ' (Home Assistant not answering)' : '') + '.',
    'Sound: ' + (s.state === 'mood' ? 'the mood\'s own sound' : s.state === 'spotify' ? 'Spotify on Home Hub' : 'quiet') + '.',
    'Follow music: ' + (n.follow ? 'on' : 'off') + '.'
  ].concat(roomLooksLib.lines(n.roomLooks));
}

// Before the server has read anything: nothing set up, nothing on.
function emptyData() {
  return { wall: { state: 'none' }, lamps: { state: 'idle' }, room: { on: 0, of: 0, gone: 0, away: false }, sound: { state: 'quiet' }, follow: false, ear: '', any: false, undo: null, roomLooks: null };
}

module.exports = { UNDO_MS, RESEND_MS, now, lines, emptyData, createVibes };
