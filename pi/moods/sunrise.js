'use strict';
/*
 * Time lapse moods: Sunrise (mood.sequence kind "sunrise"). Pure: no I/O, no
 * clock. The controller plays the frames on its own timers (server side, so
 * the sunrise goes on when a screen closes).
 *
 *   sequence = { kind: "sunrise", minutes: 15, stepSeconds: 10, goveeAt: 11,
 *                colors: [[0, "#ff1e00"], ..., [1, "#ffb46b"]] }
 *
 * The wall starts very dim and deep red and comes up to warm gold over
 * `minutes`: frame k of steps() (k = 0 .. steps) is the mood compiled with
 * every vase (and so every halo, which follows the vases) in colorAt(p), p =
 * k / steps, at the person's brightness, with the master brightness scaled by
 * level(p). Each frame is compiled on its own, so the power scale (fitBudget
 * at bri 255) holds for every colour, and the master never goes above the
 * mood's own: no frame tops the wall's power budget.
 * Frame 0 is the full body (segments laid out); later frames send only the
 * master and each lit segment's colour and brightness, with a one-off WLED
 * transition (tt) as long as a step, so the wall glides between frames.
 *
 * Rising from the bottom (sequence.rise, Ian 2026-12-03: "only starting the
 * bottom lights ... and then slowly moving up the board"): rise = { minutes,
 * edge }. A horizon climbs the wall by each bulb's real height (catalog
 * bulbXY, inches, y up) over the first rise.minutes: bulbs below it are lit
 * in the frame's colour, a band `edge` inches deep just under it glows dim in
 * the first (deepest red) colour, and bulbs above it show the night sky
 * (rise.sky, very dim) with a dawn band (rise.dawn, the pink of the Belt of
 * Venus) `dawnDepth` inches deep just over the horizon (Ian 2026-12-03: yes
 * to the blue; without sky and dawn they stay dark). After that
 * the whole wall goes on warming and brightening to the end. These frames
 * lay the segments out again every time (the lit runs move), so a rising
 * frame's delta is its whole body; a frame needing more runs than the wall's
 * segments drops the glow band first (and, past that, shows the whole wall).
 * Rising frames land at once (tt 0): their ids move between runs, so a fade
 * would start from the wrong colour.
 *
 * The lamp and bars join at goveeAt minutes (Ian: "around the 11-minute mark")
 * in the wall's colour, fading in over a minute, then follow the wall's level
 * to the mood's own Govee look at the end. They change every GOVEE_EVERY
 * frames; each change is its own look ("mood-<id>-g<k>"), which the music
 * lights store finds by id (looks()).
 */
// compile.js is required where it is used: catalog.js requires this file, and
// compile.js requires catalog.js.

const START = 0.01;          // the first frame's share of the full master (very dim)
const RISE_START = 0.06;     // the same for a rising sunrise: only a few bulbs are lit, so not quite so dim
const EDGE_BRI = 0.35;       // the glow band's share of its segment's brightness
const DAWN_BRI = 0.3;        // the dawn band's (just over the horizon)
const SKY_BRI = 0.2;         // and the night sky's, above it
const GOVEE_EVERY = 2;        // the lamp and bars change every 2 frames (20 s)
const GOVEE_FADE_S = 60;      // and fade in over the first minute
const TT_MAX = 255;           // WLED's tt is in tenths of a second, a byte

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const HEX_RE = /^#[0-9a-f]{6}$/i;

function isSunrise(mood) {
  return !!(mood && isObj(mood.sequence) && mood.sequence.kind === 'sunrise');
}

// Problems with a sunrise sequence ([] = good).
function check(q) {
  const out = [];
  if (!isObj(q)) return ['sequence must be an object'];
  const keys = Object.keys(q).sort().join();
  if (keys !== 'colors,goveeAt,kind,minutes,stepSeconds' && keys !== 'colors,goveeAt,kind,minutes,rise,stepSeconds') out.push('sunrise sequence keys are kind, minutes, stepSeconds, goveeAt, colors (and rise)');
  if (q.rise !== undefined) {
    const r = q.rise;
    const rk = isObj(r) ? Object.keys(r).sort().join() : '';
    if (rk !== 'edge,minutes' && rk !== 'dawn,dawnDepth,edge,minutes,sky') out.push('sunrise rise is { minutes, edge } or { minutes, edge, sky, dawn, dawnDepth }');
    else {
      if (r.sky !== undefined && !HEX_RE.test(r.sky)) out.push('sunrise rise sky is "#rrggbb"');
      if (r.dawn !== undefined && !HEX_RE.test(r.dawn)) out.push('sunrise rise dawn is "#rrggbb"');
      if (r.dawnDepth !== undefined && !(typeof r.dawnDepth === 'number' && r.dawnDepth >= 0 && r.dawnDepth <= 12)) out.push('sunrise rise dawnDepth must be 0 to 12 inches');
      if (!(typeof r.minutes === 'number' && r.minutes > 0 && Number.isInteger(q.minutes) && r.minutes <= q.minutes)) out.push('sunrise rise minutes must be above 0 and no more than the sunrise');
      if (!(typeof r.edge === 'number' && r.edge >= 0 && r.edge <= 12)) out.push('sunrise rise edge must be 0 to 12 inches');
    }
  }
  if (!(Number.isInteger(q.minutes) && q.minutes >= 5 && q.minutes <= 60)) out.push('sunrise minutes must be 5 to 60');
  if (!(Number.isInteger(q.stepSeconds) && q.stepSeconds >= 5 && q.stepSeconds <= 25)) out.push('sunrise stepSeconds must be 5 to 25');
  if (Number.isInteger(q.minutes) && Number.isInteger(q.stepSeconds) && (q.minutes * 60) % q.stepSeconds !== 0) out.push('sunrise minutes must be a whole number of steps');
  if (q.goveeAt !== null && !(typeof q.goveeAt === 'number' && q.goveeAt >= 0 && q.goveeAt < q.minutes)) out.push('sunrise goveeAt must be null or a minute before the end');
  const c = q.colors;
  if (!Array.isArray(c) || c.length < 2 || c.length > 8) out.push('sunrise colors needs 2 to 8 stops');
  else {
    c.forEach((s, i) => {
      if (!Array.isArray(s) || s.length !== 2 || typeof s[0] !== 'number' || !HEX_RE.test(s[1])) out.push('sunrise colors stop ' + (i + 1) + ' is [0-1, "#rrggbb"]');
      else if (i > 0 && Array.isArray(c[i - 1]) && !(s[0] > c[i - 1][0])) out.push('sunrise colors stops must rise');
    });
    if (Array.isArray(c[0]) && c[0][0] !== 0) out.push('sunrise colors start at 0');
    if (Array.isArray(c[c.length - 1]) && c[c.length - 1][0] !== 1) out.push('sunrise colors end at 1');
  }
  return out;
}

const steps = (q) => Math.round(q.minutes * 60 / q.stepSeconds);
const stepMs = (q) => q.stepSeconds * 1000;
const totalMs = (q) => q.minutes * 60 * 1000;

// The share of the full master at progress p (0-1): slow at first, like dawn
// (a square: the eye sees about a steady rise).
function level(p, q) {
  const x = clamp(p, 0, 1);
  const s = q && q.rise ? RISE_START : START;
  return s + (1 - s) * x * x;
}

// Every bulb's height (inches, y up) and the wall's lowest and highest, once per wall map.
const heightsCache = new WeakMap();
function heights(wall) {
  if (heightsCache.has(wall)) return heightsCache.get(wall);
  const xy = require('./catalog').bulbXY(wall);
  const y = {};
  let lo = Infinity;
  let hi = -Infinity;
  Object.keys(xy).forEach((k) => { y[k] = xy[k][1]; lo = Math.min(lo, y[k]); hi = Math.max(hi, y[k]); });
  const out = { y, lo, hi };
  heightsCache.set(wall, out);
  return out;
}

// The horizon's height at progress p: just over the lowest row at 0, over the
// highest bulb (and its glow band) once rise.minutes have passed.
function horizon(q, wall, p) {
  const h = heights(wall);
  const share = Math.min(1, q.rise.minutes / q.minutes);
  const u = clamp(p / share, 0, 1);
  const e = q.rise.edge;
  // Frame 0 already shows the lowest row (in the glow), so the set is not a dark wall.
  const start = h.lo + Math.min(0.5, e / 2);
  return start + (h.hi + e + 0.01 - start) * u;
}

// Neighbouring segments that differ only in their bulbs, as one: every vase
// is tinted the same, so a frame's sides (sure in wall.json) are all one
// colour and need not cost the rise its spare segments.
function joinSame(segs) {
  const key = (s) => JSON.stringify(Object.assign({}, s, { id: 0, start: 0, stop: 0 }));
  const out = [];
  segs.forEach((s) => {
    const last = out[out.length - 1];
    if (last && last.stop === s.start && key(last) === key(s)) { last.stop = s.stop; return; }
    out.push(Object.assign({}, s));
  });
  return out;
}

// A rising frame's segments: the compiled body's lit segments cut to the
// bulbs under the horizon, in runs of the same segment and band.
function riseSegs(q, body, wall, p, withEdge, withDawn, withSky) {
  const h = heights(wall);
  const H = horizon(q, wall, p);
  const e = withEdge ? q.rise.edge : 0;
  const lit = joinSame(body.seg.filter((s) => Array.isArray(s.col) && s.stop !== 0 && Number.isInteger(s.start)));
  const edgeCol = rgbOf(q.colors[0][1]);
  const sky = withSky && q.rise.sky ? rgbOf(q.rise.sky) : null;
  const dawn = withDawn && q.rise.dawn ? rgbOf(q.rise.dawn) : null;
  const runs = [];
  lit.forEach((s) => {
    let cur = null;
    for (let i = s.start; i < s.stop; i++) {
      const y = h.y[i];
      const d = typeof y === 'number' ? H - y : -1;
      let band = d < 0 ? null : (d < e ? 'edge' : 'lit');
      if (band === null && typeof y === 'number' && sky) band = (dawn && -d < q.rise.dawnDepth) ? 'dawn' : 'sky';
      if (cur && band === cur.band) { cur.stop = i + 1; continue; }
      if (cur && cur.band) runs.push(cur);
      cur = { s, band, start: i, stop: i + 1 };
    }
    if (cur && cur.band) runs.push(cur);
  });
  return runs.map((r) => {
    const o = Object.assign({}, r.s, { start: r.start, stop: r.stop });
    const tint = { edge: [edgeCol, EDGE_BRI], dawn: [dawn, DAWN_BRI], sky: [sky, SKY_BRI] }[r.band];
    if (tint) {
      o.col = [tint[0], r.s.col[1] || [0, 0, 0]].concat(r.s.col.slice(2));
      o.bri = Math.max(1, Math.round((r.s.bri === undefined ? 255 : r.s.bri) * tint[1]));
    }
    return o;
  });
}

const rgbOf = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const hexOf = (c) => '#' + c.map((v) => ('0' + clamp(Math.round(v), 0, 255).toString(16)).slice(-2)).join('');

// The colour at progress p, straight between the stops.
function colorAt(q, p) {
  const x = clamp(p, 0, 1);
  const c = q.colors;
  for (let i = 1; i < c.length; i++) {
    if (x <= c[i][0]) {
      const a = c[i - 1];
      const b = c[i];
      const t = (x - a[0]) / (b[0] - a[0]);
      const ra = rgbOf(a[1]);
      const rb = rgbOf(b[1]);
      return hexOf([0, 1, 2].map((j) => ra[j] + (rb[j] - ra[j]) * t));
    }
  }
  return c[c.length - 1][1].toLowerCase();
}

// The mood with every vase in one colour (the halos follow the vases).
function tinted(mood, hex) {
  const m = JSON.parse(JSON.stringify(mood));
  m.vases.c = [hex, hex, hex, hex];
  return m;
}

// Frame k: { k, p, color, bri, full, delta }. ctx as compileWled's (briPct
// is the person's brightness: the end of the climb).
function frame(mood, ctx, k) {
  const q = mood.sequence;
  const n = steps(q);
  const kk = clamp(Math.round(k), 0, n);
  const p = kk / n;
  const color = colorAt(q, p);
  const comp = require('./compile').compileWled(tinted(mood, color), ctx);
  const body = comp.bodies[0];
  const bri = Math.max(1, Math.round(body.bri * level(p, q)));
  if (q.rise && ctx && ctx.wall) {
    const max = Math.min((ctx.wall.live && ctx.wall.live.maxSegments) || 32, body.seg.length);
    // Too many runs for the wall: drop the red glow, then the dawn band, then the sky.
    let segs = riseSegs(q, body, ctx.wall, p, true, true, true);
    if (segs.length > max) segs = riseSegs(q, body, ctx.wall, p, false, true, true);
    if (segs.length > max) segs = riseSegs(q, body, ctx.wall, p, false, false, true);
    if (segs.length > max) segs = riseSegs(q, body, ctx.wall, p, false, false, false);
    // Still too many (a denser wall map than this one): the whole wall at once
    // rather than bulbs silently left dark.
    if (segs.length <= max) {
      segs = segs.map((x, i) => Object.assign(x, { id: i }));
      for (let id = segs.length; id < body.seg.length; id++) segs.push({ id, stop: 0 });
      const fullR = Object.assign({}, body, { bri, seg: segs });
      // While the horizon climbs the segments are laid out afresh, so their ids
      // move from one run of bulbs to another and new ones appear: a fade would
      // start from whatever an id showed before (or WLED's default for a new
      // one), a dip or flash in a dark room. So these frames land at once
      // (tt 0); the steps are small (a row of bulbs, a few points of colour).
      // Once the whole wall is up the layout stops changing and frames glide again.
      const moving = horizon(q, ctx.wall, p) < heights(ctx.wall).hi + q.rise.edge;
      const deltaR = Object.assign({}, fullR, { tt: moving ? 0 : Math.min(TT_MAX, q.stepSeconds * 10) });
      delete deltaR.transition; // a one-off tt, not the board's default
      return { k: kk, p, color, bri, full: fullR, delta: deltaR, budget: comp.budget, approx: comp.approx };
    }
  }
  const full = Object.assign({}, body, { bri });
  const seg = body.seg.filter((s) => Array.isArray(s.col) && s.stop !== 0).map((s) => {
    const o = { id: s.id, col: s.col };
    if (s.bri !== undefined) o.bri = s.bri;
    return o;
  });
  const delta = { bri, tt: Math.min(TT_MAX, q.stepSeconds * 10), seg };
  return { k: kk, p, color, bri, full, delta, budget: comp.budget, approx: comp.approx };
}

// The first frame the lamp and bars show (-1: never).
function goveeFrom(q) {
  if (q.goveeAt === null) return -1;
  return Math.ceil(q.goveeAt * 60 / q.stepSeconds);
}

// Does frame k change the lamp and bars? From goveeFrom, every GOVEE_EVERY
// frames, and always the last.
function goveeStep(q, k) {
  const g = goveeFrom(q);
  if (g < 0 || k < g) return false;
  return (k - g) % GOVEE_EVERY === 0 || k === steps(q);
}

// The lamp and bars at frame k: the mood's own look's brightness times the
// wall's level, faded in over the first minute, in the wall's colour; the
// last frame is the mood's own look. null when frame k changes nothing.
function goveeLook(mood, k) {
  const q = mood.sequence;
  if (!goveeStep(q, k)) return null;
  const end = mood.govee && mood.govee.look;
  if (!isObj(end)) return null;
  const n = steps(q);
  const p = k / n;
  const fade = clamp((k - goveeFrom(q)) * q.stepSeconds / GOVEE_FADE_S, 0, 1);
  const color = rgbOf(colorAt(q, p));
  const out = { id: 'mood-' + mood.id + '-g' + k, name: mood.name, es: mood.es };
  ['lamp', 'bars'].forEach((key) => {
    const e = end[key];
    if (!isObj(e) || !Number.isInteger(e.brightness)) return;
    if (k === n) { out[key] = JSON.parse(JSON.stringify(e)); return; }
    out[key] = { brightness: clamp(Math.round(e.brightness * level(p, q) * fade), 1, 100), color };
  });
  return out;
}

// Every look the lamp and bars may be given during a sunrise.
function looks(mood) {
  if (!isSunrise(mood)) return [];
  const out = [];
  for (let k = 0; k <= steps(mood.sequence); k++) {
    const l = goveeLook(mood, k);
    if (l) out.push(l);
  }
  return out;
}

// Which frame is due at elapsed ms (0 .. steps).
function frameAt(q, elapsedMs) {
  return clamp(Math.floor(elapsedMs / stepMs(q)), 0, steps(q));
}

module.exports = {
  isSunrise, check, steps, stepMs, totalMs, level, colorAt, frame, frameAt, horizon, heights,
  goveeFrom, goveeStep, goveeLook, looks, START, GOVEE_EVERY, GOVEE_FADE_S
};
