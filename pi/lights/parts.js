/*
 * Vibes parts: the floor lamp, Bar 1 (the left bar) and Bar 2 (the right
 * bar) each set by itself, on or off, in a color, at a level (Vibes build,
 * per-bar control). The two bars are one Govee device (H6056, sections 0-5
 * left and 6-11 right, govee.js), so a bar is half of that device's sections:
 * a bar switched off is shown dark while the other stays lit, and the device
 * itself goes off only when both bars are off.
 *
 * The parts become one still look with the id "parts" (toLook), painted by
 * the music lights engine over the local network like any preset. Picking a
 * part therefore works the way picking a preset does: music lights stop and
 * Lights follow pauses (store.setPart).
 *
 * A part is { on, colors, level }:
 *   on      true, false, or null: not set by the hub yet, left as it is
 *           (the floor lamp untouched while a bar changes, with no preset on)
 *   colors  [r, g, b] for each of its sections (lamp 7 bottom to top, a bar 6
 *           top to bottom)
 *   level   1-100: the lamp's brightness; for a bar, its share of the bars'
 *           one brightness (the brighter bar sets it, the other is dimmed in
 *           its colors)
 *
 * Everything here is pure: no files, no lights, no clock.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const govee = require('./govee');

const ID = 'parts';
const NAME = { name: 'Custom', es: 'Personalizado' };
const IDS = ['lamp', 'bar1', 'bar2'];
const DEVICE = { lamp: 'lamp', bar1: 'bars', bar2: 'bars' };
const SECTIONS = { lamp: [0, 1, 2, 3, 4, 5, 6], bar1: [0, 1, 2, 3, 4, 5], bar2: [6, 7, 8, 9, 10, 11] };
const LABELS = {
  lamp: { name: 'Floor lamp', es: 'Lámpara de pie' },
  bar1: { name: 'Bar 1', es: 'Barra 1' },
  bar2: { name: 'Bar 2', es: 'Barra 2' }
};
const DEFAULT_LEVEL = 40;

// The colors a screen steps through (Left/Right on the TV, a dot on a
// tablet). Shades that read right on these lights at about 40% (govee.SHADES).
const COLORS = [
  { id: 'warm', name: 'Warm white', es: 'Blanco cálido', rgb: [255, 190, 110] },
  { id: 'amber', name: 'Amber', es: 'Ámbar', rgb: [255, 150, 0] },
  { id: 'red', name: 'Red', es: 'Rojo', rgb: [255, 40, 20] },
  { id: 'pink', name: 'Pink', es: 'Rosa', rgb: [255, 19, 247] },
  { id: 'purple', name: 'Purple', es: 'Morado', rgb: [150, 40, 210] },
  { id: 'blue', name: 'Blue', es: 'Azul', rgb: [42, 44, 255] },
  { id: 'teal', name: 'Teal', es: 'Verde azulado', rgb: [0, 200, 170] },
  { id: 'green', name: 'Green', es: 'Verde', rgb: [0, 200, 40] }
];

function bad(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

const byte = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
const isRgb = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255);
const clampLevel = (v) => (Number.isInteger(v) && v >= 1 && v <= 100 ? v : DEFAULT_LEVEL);
const fill = (id, rgb) => SECTIONS[id].map(() => rgb.slice());
const copy = (x) => JSON.parse(JSON.stringify(x));

function blank(id) {
  return { on: null, colors: fill(id, COLORS[0].rgb), level: DEFAULT_LEVEL };
}

function defaults() {
  const out = {};
  IDS.forEach((id) => { out[id] = blank(id); });
  return out;
}

// Parts read from disk: anything odd falls back to the default.
function clean(x) {
  const out = defaults();
  if (!x || typeof x !== 'object') return out;
  IDS.forEach((id) => {
    const p = x[id];
    if (!p || typeof p !== 'object') return;
    out[id] = {
      on: p.on === true ? true : p.on === false ? false : null,
      colors: Array.isArray(p.colors) && p.colors.length === SECTIONS[id].length && p.colors.every(isRgb) ? p.colors.map((c) => c.slice()) : out[id].colors,
      level: clampLevel(p.level)
    };
  });
  return out;
}

// "#rrggbb", [r, g, b] or a color id from COLORS -> [r, g, b], or throws.
function colorOf(v) {
  if (isRgb(v)) return v.slice();
  if (typeof v === 'string') {
    const c = COLORS.find((x) => x.id === v);
    if (c) return c.rgb.slice();
    if (/^#?[0-9a-f]{6}$/i.test(v)) {
      const h = v.replace('#', '');
      return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    }
  }
  throw bad('color must be "#rrggbb", [r, g, b] or one of ' + COLORS.map((c) => c.id).join(', '));
}

// A change asked for ({ part, on?, color?, level? }), checked. Throws a 400.
function checkChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('send { "part": "bar1", "on": true } (part: ' + IDS.join(', ') + ')');
  Object.keys(body).forEach((k) => { if (['part', 'on', 'color', 'level'].indexOf(k) < 0) throw bad('"' + k + '" is not a part setting (use part, on, color, level)'); });
  if (IDS.indexOf(body.part) < 0) throw bad('part must be ' + IDS.join(', '));
  const out = { part: body.part };
  if (body.on !== undefined) {
    if (typeof body.on !== 'boolean') throw bad('on must be true or false');
    out.on = body.on;
  }
  if (body.color !== undefined) out.color = colorOf(body.color);
  if (body.level !== undefined) {
    // Home Assistant's templates may send the number as text ("40").
    const n = typeof body.level === 'string' && /^\d{1,3}$/.test(body.level) ? Number(body.level) : body.level;
    if (!Number.isInteger(n) || n < 1 || n > 100) throw bad('level must be a whole number from 1 to 100');
    out.level = n;
  }
  if (out.on === undefined && !out.color && out.level === undefined) throw bad('say what to change: on, color or level');
  return out;
}

// Parts that match what a preset shows (its still colors, looks.resolve at
// t 0). r: looks.resolve(look, 0), or null when no preset is on. A light the
// preset fires as a Govee app scene (no colors known) keeps its last colors.
// bars: Home Assistant's read of the bars ({ on, rgb, brightness }) for when
// no preset is on, or null; the floor lamp is then left as it is.
function seed(r, prev, bars) {
  const out = clean(prev);
  if (r) {
    const lamp = r.lamp || {};
    const b = r.bars || {};
    // A Govee app scene (colors not known here) is left as it is too.
    if (lamp.keep || (!lamp.off && !Array.isArray(lamp.colors))) out.lamp.on = null;
    else {
      out.lamp.on = !lamp.off;
      if (Array.isArray(lamp.colors)) out.lamp.colors = lamp.colors.map((c) => c.map(byte));
      if (Number.isInteger(lamp.brightness)) out.lamp.level = clampLevel(lamp.brightness);
    }
    ['bar1', 'bar2'].forEach((id) => {
      if (b.keep || (!b.off && !Array.isArray(b.colors))) { out[id].on = null; return; }
      if (b.off) { out[id].on = false; return; }
      const cs = Array.isArray(b.colors) ? SECTIONS[id].map((s) => b.colors[s]) : null;
      // A bar shown dark by the parts look itself was switched off there.
      const dark = cs && cs.every((c) => Array.isArray(c) && Math.max(c[0], c[1], c[2]) === 0);
      out[id].on = !dark;
      if (cs && !dark) out[id].colors = cs.map((c) => c.map(byte));
      if (Number.isInteger(b.brightness)) out[id].level = clampLevel(b.brightness);
    });
    return out;
  }
  // Nothing the hub painted: the lamp is not the hub's to change.
  out.lamp.on = null;
  ['bar1', 'bar2'].forEach((id) => {
    if (!bars || bars.available === false || typeof bars.on !== 'boolean') { out[id].on = null; return; }
    out[id].on = bars.on;
    if (bars.on && isRgb(bars.rgb)) out[id].colors = fill(id, bars.rgb);
    if (bars.on && Number.isInteger(bars.brightness) && bars.brightness > 0) out[id].level = clampLevel(Math.round(bars.brightness / 2.55));
  });
  return out;
}

// One change on top of these parts. A part not set yet that is changed is
// switched on, unless the change says off.
function apply(parts, c) {
  const out = clean(parts);
  const p = out[c.part];
  if (c.color) p.colors = fill(c.part, colorOf(c.color));
  if (c.level !== undefined) p.level = c.level;
  if (c.on !== undefined) p.on = c.on;
  else if (p.on !== true && (c.color || c.level !== undefined)) p.on = true;
  // A bar changed while the other has never been set: the other is shown dark
  // rather than left to an unknown color (they are one device).
  const other = c.part === 'bar1' ? 'bar2' : c.part === 'bar2' ? 'bar1' : '';
  if (other && out[other].on === null) out[other].on = false;
  return out;
}

const scaled = (colors, k) => colors.map((c) => c.map((v) => byte(v * k)));

// The parts as a still look (looks.js shape) the engine paints.
function toLook(parts) {
  const p = clean(parts);
  const lamp = p.lamp.on === null ? { keep: true } : !p.lamp.on ? { off: true } : { brightness: p.lamp.level, sections: p.lamp.colors.map((c) => c.slice()) };
  let bars;
  if (p.bar1.on === null && p.bar2.on === null) bars = { keep: true };
  else if (p.bar1.on !== true && p.bar2.on !== true) bars = { off: true };
  else {
    const lit = ['bar1', 'bar2'].filter((id) => p[id].on === true);
    const top = Math.max.apply(null, lit.map((id) => p[id].level));
    const sections = new Array(12);
    ['bar1', 'bar2'].forEach((id) => {
      const cs = p[id].on === true ? scaled(p[id].colors, p[id].level / top) : fill(id, [0, 0, 0]);
      SECTIONS[id].forEach((s, i) => { sections[s] = cs[i]; });
    });
    bars = { brightness: top, sections: sections };
  }
  return { id: ID, name: NAME.name, es: NAME.es, lamp: lamp, bars: bars, motion: 'still', facts: { motion: 'still', music: false, sound: 0, lights: lightsOf(p) } };
}

// The lights the look changes (switching one off counts; one left as it is does not).
function lightsOf(p) {
  const out = [];
  if (p.lamp.on !== null) out.push('lamp');
  if (p.bar1.on !== null || p.bar2.on !== null) out.push('bars');
  return out.length ? out : ['lamp', 'bars'];
}

// Is anything lit by these parts?
function anyOn(parts) {
  const p = clean(parts);
  return IDS.some((id) => p[id].on === true);
}

// The color id when all a part's sections are one of COLORS, else ''.
function colorId(colors) {
  const k = colors[0].join(',');
  if (!colors.every((c) => c.join(',') === k)) return '';
  const c = COLORS.find((x) => x.rgb.join(',') === k);
  return c ? c.id : '';
}

// What a screen and Home Assistant show for each part. active: is the parts
// look the one on now. known: on/off is known anyway (the parts were seeded
// from the preset on now); otherwise on is null (only colors last known).
function view(parts, active, known) {
  const p = clean(parts);
  const sure = !!active || !!known;
  return {
    active: !!active,
    colors: COLORS.map((c) => ({ id: c.id, name: c.name, es: c.es, rgb: c.rgb.slice() })),
    items: IDS.map((id) => ({
      id: id,
      name: LABELS[id].name,
      es: LABELS[id].es,
      device: DEVICE[id],
      on: sure ? p[id].on : null,
      level: p[id].level,
      colors: copy(p[id].colors),
      color: colorId(p[id].colors)
    }))
  };
}

module.exports = {
  ID: ID,
  NAME: NAME,
  IDS: IDS,
  DEVICE: DEVICE,
  SECTIONS: SECTIONS,
  LABELS: LABELS,
  COLORS: COLORS,
  DEFAULT_LEVEL: DEFAULT_LEVEL,
  defaults: defaults,
  clean: clean,
  colorOf: colorOf,
  checkChange: checkChange,
  seed: seed,
  apply: apply,
  toLook: toLook,
  anyOn: anyOn,
  view: view
};
