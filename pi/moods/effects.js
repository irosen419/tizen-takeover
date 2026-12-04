'use strict';
/*
 * Wall effects: the curated list of the board's own (WLED) effects and saved
 * presets that Home Assistant, ./hub moods fx and the mailbox can play on the
 * plant wall. Data: pi/moods/effects.json. Pure: no clock, no network.
 *
 *   load(file?) -> { data, problems }       the checked data; problems [] = fine
 *   byId(data, id) -> entry | null          an effect or a saved preset
 *   colorSetOf(data, id) -> set | null
 *   pickColors(data, entry, colorsId) -> { set, col, peak }
 *   nameKey(name) -> a name as the board spells it, for matching
 *
 * An effect: { id, fx (its name on the board), group "sound" | "calm", name,
 *   es, desc, descEs, via "colors" | "palette" | "own", colors (its color set),
 *   icon (mdi:..., for Home Assistant), swatch (own only), peak (own only: the brightest r+g+b it draws), sx, ix,
 *   bri (percent), mic, flash }.
 *   via colors: the set's colors go to the segments' colors 1-3.
 *   via palette: the same, and the palette "* Colors 1&2" (found on the board by
 *     name) so a palette effect draws from them.
 *   via own: the board's own colors; a color set does not apply.
 * A saved preset: { id, preset (its name on the board), name, es, desc, descEs,
 *   swatch }. The hub only ever selects it (never writes one); its number is
 *   found on the board by name and must be one of wall.json live.selectPresets
 *   (or protectedPresets).
 * builtIn: the wall picks drawn in code, not by the board ({ id, name, facts }):
 *   crescendo (pi/lights/crescendo.js, Lights follow) and sections (Wall
 *   sections, controller.js). Only their facts are kept here.
 * Every effect, saved preset and builtIn entry carries facts { motion, music,
 *   sound, lights } (facts.js): checked when present; pi/vibes-facts-test.js
 *   makes sure each has them.
 * Ids and names are checked against the same length limits as the moods.
 */
const fs = require('fs');
const path = require('path');
const C = require('./catalog');
const FACTS = require('./facts');

const FILE = path.join(__dirname, 'effects.json');
const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const LIMITS = { name: 32, es: 40, desc: 90, descEs: 115 };
const GROUPS = ['sound', 'calm'];
const VIAS = ['colors', 'palette', 'own'];
const BUILT_IN = ['crescendo', 'sections'];
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const isByte = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
const DASHES = /[‐-―−]| - /;

function nameKey(name) {
  return String(name == null ? '' : name).split('@')[0].trim().toLowerCase();
}

function validate(d) {
  const out = [];
  const p = (m) => out.push(m);
  if (!isObj(d) || d.v !== 1) { p('v must be 1'); return out; }
  if (typeof d.palette !== 'string' || !d.palette) p('palette (the name of the palette that follows color 1 and 2) is missing');
  const seen = {};
  const seenSets = {};
  const text = (o, what) => {
    ['name', 'es', 'desc', 'descEs'].forEach((k) => {
      if (typeof o[k] !== 'string' || !o[k].trim()) p(what + ' ' + k + ' is missing');
      else {
        if (o[k].length > LIMITS[k]) p(what + ' ' + k + ' is over ' + LIMITS[k] + ' characters');
        if (DASHES.test(o[k])) p(what + ' ' + k + ' has a dash');
      }
    });
  };
  const id = (o, what, bag) => {
    const b = bag || seen;
    if (typeof o.id !== 'string' || !ID_RE.test(o.id)) { p(what + ' id is not a lower-case word'); return; }
    if (b[o.id]) p(what + ' id ' + o.id + ' repeats');
    b[o.id] = true;
  };
  const cols = (list, what, max) => {
    if (!Array.isArray(list) || !list.length || list.length > max || !list.every((h) => typeof h === 'string' && HEX_RE.test(h))) p(what + ' needs 1 to ' + max + ' colors like #ff8800');
  };
  const sets = {};
  if (!Array.isArray(d.colorSets) || !d.colorSets.length) p('colorSets missing');
  else d.colorSets.forEach((s) => {
    if (!isObj(s)) { p('a color set is not an object'); return; }
    id(s, 'color set', seenSets);
    sets[s.id] = true;
    ['name', 'es'].forEach((k) => { if (typeof s[k] !== 'string' || !s[k].trim() || s[k].length > LIMITS[k]) p('color set ' + s.id + ' ' + k + ' is missing or too long'); });
    cols(s.col, 'color set ' + s.id, 3);
    if (typeof s.pick !== 'boolean') p('color set ' + s.id + ' needs pick true or false');
  });
  if (!Array.isArray(d.effects) || !d.effects.length) p('effects missing');
  else d.effects.forEach((e) => {
    if (!isObj(e)) { p('an effect is not an object'); return; }
    id(e, 'effect');
    const what = 'effect ' + e.id;
    text(e, what);
    if (typeof e.fx !== 'string' || !e.fx.trim()) p(what + ' fx (its name on the board) is missing');
    if (GROUPS.indexOf(e.group) < 0) p(what + ' group must be sound or calm');
    if (VIAS.indexOf(e.via) < 0) p(what + ' via must be colors, palette or own');
    if (e.via === 'own') {
      cols(e.swatch, what + ' swatch', 3);
      if (!(Number.isInteger(e.peak) && e.peak >= 1 && e.peak <= 765)) p(what + ' peak must be 1 to 765');
    } else if (!sets[e.colors]) p(what + ' colors is not a color set');
    if (typeof e.icon !== 'string' || !/^mdi:[a-z0-9-]+$/.test(e.icon)) p(what + ' icon must look like mdi:candle');
    if (!isByte(e.sx) || !isByte(e.ix)) p(what + ' sx and ix must be 0 to 255');
    if (!Number.isInteger(e.bri) || e.bri < 10 || e.bri > 100) p(what + ' bri must be 10 to 100');
    ['mic', 'flash'].forEach((k) => { if (e[k] !== undefined && typeof e[k] !== 'boolean') p(what + ' ' + k + ' must be true or false'); });
    if (e.group === 'sound' && e.mic !== true) p(what + ' is in the sound group but not marked mic');
    if (e.facts !== undefined) FACTS.check(e.facts, what).forEach(p);
  });
  if (!Array.isArray(d.presets)) p('presets missing');
  else d.presets.forEach((e) => {
    if (!isObj(e)) { p('a preset is not an object'); return; }
    id(e, 'preset');
    text(e, 'preset ' + e.id);
    if (typeof e.preset !== 'string' || !e.preset.trim()) p('preset ' + e.id + ' preset (its name on the board) is missing');
    cols(e.swatch, 'preset ' + e.id + ' swatch', 3);
    if (typeof e.icon !== 'string' || !/^mdi:[a-z0-9-]+$/.test(e.icon)) p('preset ' + e.id + ' icon must look like mdi:waves');
    if (e.facts !== undefined) FACTS.check(e.facts, 'preset ' + e.id).forEach(p);
  });
  if (d.builtIn !== undefined && !Array.isArray(d.builtIn)) p('builtIn must be a list');
  else (d.builtIn || []).forEach((e) => {
    if (!isObj(e)) { p('a builtIn entry is not an object'); return; }
    id(e, 'builtIn');
    if (BUILT_IN.indexOf(e.id) < 0) p('builtIn ' + e.id + ' must be one of ' + BUILT_IN.join(', '));
    if (typeof e.name !== 'string' || !e.name.trim() || e.name.length > LIMITS.name) p('builtIn ' + e.id + ' name is missing or too long');
    FACTS.check(e.facts, 'builtIn ' + e.id).forEach(p);
  });
  return out;
}

function load(file) {
  let data = null;
  let problems = [];
  try { data = JSON.parse(fs.readFileSync(file || FILE, 'utf8')); } catch (e) { return { data: null, problems: ['effects.json could not be read'] }; }
  problems = validate(data);
  return { data: problems.length ? null : data, problems };
}

function byId(d, id) {
  if (!d || typeof id !== 'string') return null;
  const e = (d.effects || []).filter((x) => x.id === id)[0];
  if (e) return Object.assign({ kind: 'effect' }, e);
  const p = (d.presets || []).filter((x) => x.id === id)[0];
  return p ? Object.assign({ kind: 'preset' }, p) : null;
}

// The facts of any wall pick by id (effect, saved preset or builtIn), or null.
function factsOf(d, id) {
  if (!d || typeof id !== 'string') return null;
  const e = [].concat(d.effects || [], d.presets || [], d.builtIn || []).filter((x) => x.id === id)[0];
  return e ? FACTS.copy(e.facts) : null;
}

function colorSetOf(d, id) {
  return d && typeof id === 'string' ? (d.colorSets || []).filter((s) => s.id === id)[0] || null : null;
}

// The colors an effect plays with: the picked set, else its own, and the
// brightest r+g+b they can draw (the power estimate).
function pickColors(d, e, colorsId) {
  if (e.via === 'own') return { set: null, col: [], peak: e.peak };
  const set = colorSetOf(d, colorsId) || colorSetOf(d, e.colors);
  const col = set.col.map((h) => h.toLowerCase());
  const peak = Math.max.apply(null, col.map((h) => { const r = C.hexToRgb(h); return r[0] + r[1] + r[2]; }));
  return { set, col, peak };
}

// The brightest r+g+b a saved preset's swatch draws: the estimate its brightness cap uses.
function presetPeak(e) {
  return Math.max.apply(null, e.swatch.map((h) => { const r = C.hexToRgb(h); return r[0] + r[1] + r[2]; }));
}

module.exports = { factsOf, BUILT_IN, presetPeak, load, validate, byId, colorSetOf, pickColors, nameKey, FILE, LIMITS };
