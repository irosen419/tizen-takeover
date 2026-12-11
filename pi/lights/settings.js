/*
 * Music lights settings: one small object shared by the hub server (which
 * keeps it in data/lights.json), the engine (which follows it) and ./hub.
 *
 *   on        true while music lights run
 *   palette   an id from palettes.json
 *   vibrancy  'low' | 'medium' | 'high'   how rich and bright
 *   beat      'low' | 'medium' | 'high'   how much the rhythm shows
 *   quietMin  minutes of quiet before it turns itself off and puts the lights
 *             back (1-240), or 0 for never. Default 15.
 *   offReason why it is off: '' | 'you' | 'quiet' | 'gave-way' | 'look' | 'speaker'
 *   gaveWay   which lights were set another way ('lamp', 'bars', 'hub')
 *   look      the paired preset on now (looks.js id), or ''. Music lights on
 *             pause it; when they stop, the look is painted again.
 *   lookAt    the rev when that look was picked (a repeat pick repaints)
 *   wall      true: send the Pi's music to the plant wall as WLED audio sync
 *             (wledsync.js), so the wall's sound moods follow the song.
 *             Independent of on. Default false.
 *   wallBy    'follow' while wall sync is on because Lights follow turned it
 *             on with its wall effect (store.followWallOn); '' otherwise
 *             (off, or a person switched it). Only follow's own is undone
 *             when its effect ends. Never set by a person's change.
 *   meter     true while Lights follow's Crescendo is on the wall (the
 *             engine draws the bar, crescendo.js; store.followMeterOn).
 *             Never set by a person's change. Default false.
 *   follow    true: Spotify starting to play on the Pi's own speaker (Spotify
 *             Soloist, "Home Hub") switches music lights on (soloistws.js).
 *             Only at the moment it starts; anything else still wins.
 *             Default false. The Lights follow switch on the TV's Now
 *             Playing page sets it and switches music lights with it
 *             (store.followSwitch, POST /lights/follow).
 *   ear       what Follow music listens to while follow is on: 'pi' (the
 *             default: the Pi's own music drives the lamp and bars, and the
 *             wall through wall sync) or 'room' (the lights' own mics: the
 *             lamp and bars run Govee's music mode, set once through Govee's
 *             cloud as the hidden preset looks.ROOM_MIC, and the board's sound
 *             effect hears the room with its mic; the engine stays off and
 *             Spotify starting switches nothing on). Kept while follow is off,
 *             so the next on picks up the same ear.
 *   followPaused  true while follow is on but paused: the lamp or bars were
 *             set another way (music lights gave way, a preset was picked, an
 *             Ambience scene with them), so the next Spotify start leaves
 *             them alone. Only switching follow on again (TV, HA, ./hub) or
 *             music lights on clears it (Ian's pick 1, sync audit 12-04).
 *             Never set by a person's change. Default false.
 *   rev       goes up on every change
 *
 * Presets: chill = low/low, groove = medium/medium (the demo), party = high/high.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const LEVELS = ['low', 'medium', 'high'];
const PRESETS = {
  chill: { vibrancy: 'low', beat: 'low' },
  groove: { vibrancy: 'medium', beat: 'medium' },
  party: { vibrancy: 'high', beat: 'high' }
};
const DEFAULT_QUIET_MIN = 15;
const MAX_QUIET_MIN = 240;
const OFF_REASONS = ['', 'you', 'quiet', 'gave-way', 'look', 'speaker'];
const LOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const PALETTE_FILE = path.join(__dirname, 'palettes.json');

function loadPalettes(file) {
  const j = JSON.parse(fs.readFileSync(file || PALETTE_FILE, 'utf8'));
  return { default: j.default, palettes: j.palettes };
}

const PALETTES = loadPalettes();
const paletteIds = () => PALETTES.palettes.map((p) => p.id);
const paletteById = (id) => PALETTES.palettes.find((p) => p.id === id) || PALETTES.palettes.find((p) => p.id === PALETTES.default);

function defaults() {
  return { on: false, palette: PALETTES.default, vibrancy: 'medium', beat: 'medium', quietMin: DEFAULT_QUIET_MIN, offReason: '', gaveWay: [], look: '', lookAt: 0, wall: false, wallBy: '', meter: false, follow: false, ear: 'pi', followPaused: false, rev: 0 };
}

function bad(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

// A settings object read from disk: anything odd falls back to the default.
function clean(s) {
  const d = defaults();
  if (!s || typeof s !== 'object') return d;
  return {
    on: s.on === true,
    palette: paletteIds().indexOf(s.palette) >= 0 ? s.palette : d.palette,
    vibrancy: LEVELS.indexOf(s.vibrancy) >= 0 ? s.vibrancy : d.vibrancy,
    beat: LEVELS.indexOf(s.beat) >= 0 ? s.beat : d.beat,
    quietMin: Number.isInteger(s.quietMin) && s.quietMin >= 0 && s.quietMin <= MAX_QUIET_MIN ? s.quietMin : d.quietMin,
    offReason: OFF_REASONS.indexOf(s.offReason) >= 0 ? s.offReason : '',
    gaveWay: Array.isArray(s.gaveWay) ? s.gaveWay.filter((x) => ['lamp', 'bars', 'hub'].indexOf(x) >= 0).slice(0, 3) : [],
    look: typeof s.look === 'string' && LOOK_ID.test(s.look) ? s.look : '',
    lookAt: Number.isInteger(s.lookAt) && s.lookAt >= 0 ? s.lookAt : 0,
    wall: s.wall === true,
    wallBy: s.wall === true && s.wallBy === 'follow' ? 'follow' : '',
    meter: s.meter === true,
    follow: s.follow === true,
    ear: s.ear === 'room' ? 'room' : 'pi',
    followPaused: s.follow === true && s.followPaused === true,
    rev: Number.isInteger(s.rev) && s.rev >= 0 ? s.rev : 0
  };
}

// A change asked for by a person ({ on, palette, vibrancy, beat, preset,
// quietMin, look, wall, follow }). look is an id ('' or null: none); the store checks it exists. Throws a 400 with a plain reason; returns only the fields to set.
function checkChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('send a JSON object such as { "on": true }');
  const allowed = ['on', 'palette', 'vibrancy', 'beat', 'preset', 'quietMin', 'look', 'wall', 'follow'];
  Object.keys(body).forEach((k) => { if (allowed.indexOf(k) < 0) throw bad('"' + k + '" is not a music lights setting (use ' + allowed.join(', ') + ')'); });
  const out = {};
  if (body.preset !== undefined) {
    if (!PRESETS[body.preset]) throw bad('preset must be one of ' + Object.keys(PRESETS).join(', '));
    Object.assign(out, PRESETS[body.preset]);
  }
  if (body.on !== undefined) {
    if (typeof body.on !== 'boolean') throw bad('on must be true or false');
    out.on = body.on;
  }
  if (body.wall !== undefined) {
    if (typeof body.wall !== 'boolean') throw bad('wall must be true or false');
    out.wall = body.wall;
  }
  if (body.follow !== undefined) {
    if (typeof body.follow !== 'boolean') throw bad('follow must be true or false');
    out.follow = body.follow;
  }
  if (body.palette !== undefined) {
    if (paletteIds().indexOf(body.palette) < 0) throw bad('palette must be one of ' + paletteIds().join(', '));
    out.palette = body.palette;
  }
  ['vibrancy', 'beat'].forEach((k) => {
    if (body[k] === undefined) return;
    if (LEVELS.indexOf(body[k]) < 0) throw bad(k + ' must be low, medium or high');
    out[k] = body[k];
  });
  if (body.quietMin !== undefined) {
    const q = body.quietMin === 'never' ? 0 : body.quietMin;
    if (!Number.isInteger(q) || q < 0 || q > MAX_QUIET_MIN) throw bad('quietMin must be whole minutes from 1 to ' + MAX_QUIET_MIN + ', or 0 / "never"');
    out.quietMin = q;
  }
  if (body.look !== undefined) {
    const l = body.look === null || body.look === 'off' || body.look === 'none' ? '' : body.look;
    if (typeof l !== 'string' || (l !== '' && !LOOK_ID.test(l))) throw bad('look must be a preset id (./hub lights presets), or "off" for none');
    out.look = l;
  }
  if (!Object.keys(out).length) throw bad('nothing to change');
  return out;
}

// Which preset these dials make, or ''.
function presetOf(s) {
  const k = Object.keys(PRESETS).find((p) => PRESETS[p].vibrancy === s.vibrancy && PRESETS[p].beat === s.beat);
  return k || '';
}

module.exports = {
  LEVELS: LEVELS,
  PRESETS: PRESETS,
  DEFAULT_QUIET_MIN: DEFAULT_QUIET_MIN,
  MAX_QUIET_MIN: MAX_QUIET_MIN,
  LOOK_ID: LOOK_ID,
  PALETTES: PALETTES,
  loadPalettes: loadPalettes,
  paletteIds: paletteIds,
  paletteById: paletteById,
  defaults: defaults,
  clean: clean,
  checkChange: checkChange,
  presetOf: presetOf
};
