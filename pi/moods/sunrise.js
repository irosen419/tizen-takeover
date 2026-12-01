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
 * The lamp and bars join at goveeAt minutes (Ian: "around the 11-minute mark")
 * in the wall's colour, fading in over a minute, then follow the wall's level
 * to the mood's own Govee look at the end. They change every GOVEE_EVERY
 * frames; each change is its own look ("mood-<id>-g<k>"), which the music
 * lights store finds by id (looks()).
 */
// compile.js is required where it is used: catalog.js requires this file, and
// compile.js requires catalog.js.

const START = 0.01;          // the first frame's share of the full master (very dim)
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
  if (keys !== 'colors,goveeAt,kind,minutes,stepSeconds') out.push('sunrise sequence keys are kind, minutes, stepSeconds, goveeAt, colors');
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
function level(p) {
  const x = clamp(p, 0, 1);
  return START + (1 - START) * x * x;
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
  const bri = Math.max(1, Math.round(body.bri * level(p)));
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
    out[key] = { brightness: clamp(Math.round(e.brightness * level(p) * fade), 1, 100), color };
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
  isSunrise, check, steps, stepMs, totalMs, level, colorAt, frame, frameAt,
  goveeFrom, goveeStep, goveeLook, looks, START, GOVEE_EVERY, GOVEE_FADE_S
};
