/*
 * Crescendo: one bar grows left to right across the whole plant wall with the
 * music the Pi plays. Its length is how loud the song is now (against the
 * loudest of the last moments) plus how busy it is (calm or chaotic), so a
 * song that builds without getting louder still fills the wall. The colour
 * leans from warm amber (calm) to ember red (chaotic); a small ash-white mark
 * holds the latest peak for a moment, then falls back, like a meter.
 *
 * It is one of Lights follow's wall choices (pi/moods/controller.js offers
 * it, settings.meter tells the engine to draw it). The music lights engine
 * hears the sound (engine.js) and sends each frame to the board as WLED
 * realtime UDP (DRGB, port 21324) while there is sound, about 33 a second;
 * when the sound stops the board falls back to what is under it (dark) after
 * 1 s. No "leave" packet is ever sent: it would cut into a Pi-drawn mood that
 * took the wall over meanwhile; the 1 s timeout does it. Every frame is kept inside the wall's power budget (wall.json power).
 *
 * Pure: no clock, no network. Time is the audio itself (10 ms blocks).
 *
 *   CHOICE                 how screens and Home Assistant show it
 *   createMeter({ rate, block })
 *     -> { block(samples), active(), level(), frame(map), reset() }
 *   mapFromWall(wall, bulbXY)   the map the engine draws with (the hub builds it)
 *   cleanMap(m)            a map from the hub, checked (null when unusable)
 *
 * Calm vs chaotic, from the sound alone (no song data): how many new notes or
 * hits start each second (onsets found by spectral flux), how much the
 * spectrum keeps changing (flux itself), and how noise-like it is (spectral
 * flatness). Loudness is the short RMS level against a reference that follows
 * the loudest recent level and lets go slowly (0.6 dB a second).
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const wledsync = require('./wledsync');

const CHOICE = {
  id: 'crescendo',
  name: 'Crescendo',
  es: 'Crescendo',
  desc: 'One bar grows across the wall with how loud and how busy the music is.',
  descEs: 'Una barra cruza la pared y crece con lo fuerte y lo intensa que suena la música.',
  swatch: ['#e2452f', '#f08a2c', '#8d9099'],
  icon: 'mdi:equalizer',
  drawn: true
};

const PORT = 21324;                     // WLED's realtime UDP port
const TIMEOUT_S = 1;                    // the board falls back this long after the last frame
const FFT_N = 512;
const HOP_BLOCKS = 2;                   // one analysis every 20 ms
const FRAME_BLOCKS = 3;                 // one frame every 30 ms
const MUSIC_RMS = 200;                  // the music lights' own "there is sound" level
const TAIL_S = 2;                       // frames go on this long after the sound stops
const RANGE_DB = 24;                    // this far under the reference reads empty
const FLOOR_DB = 46;                    // the reference never drops under this (MUSIC_RMS)
const REF_FALL_DB_S = 0.6;                // slow, so a song that builds over a minute reads as building
const LOUD_WEIGHT = 0.62;               // the rest of the bar is how busy it is
const EDGE = 0.04;                      // the bar's soft head, as a share of the wall
const CALM = [240, 138, 44];            // warm amber
const WILD = [226, 52, 36];             // ember red
const PEAK = [200, 190, 175];           // ash white, the held peak
const POWER_MARGIN = 0.95;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const db = (x) => 20 * Math.log10(x + 1e-9);
// One step of a smoother with this time constant (seconds), dt seconds long.
const ease = (v, to, tau, dt) => v + (to - v) * (1 - Math.exp(-dt / tau));

function createMeter(o) {
  const opt = o || {};
  const rate = opt.rate || 16000;
  const blockLen = opt.block || 160;
  const blockS = blockLen / rate;
  const hopS = blockS * HOP_BLOCKS;
  const bins = wledsync.bandBins(rate, FFT_N);
  const lo = bins[1][0];
  const hi = bins[15][0];
  const win = new Float32Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_N - 1));
  const ring = new Float32Array(FFT_N);
  const re = new Float64Array(FFT_N);
  const im = new Float64Array(FFT_N);
  let st;

  function reset() {
    ring.fill(0);
    st = {
      t: 0, blocks: 0, sumSq: 0, n: 0, lastSoundAt: -Infinity,
      ref: FLOOR_DB, loud: 0, chaos: 0, fill: 0, peak: 0, holdUntil: 0,
      prevBands: null, fluxAvg: 0, fluxDev: 0, busy: 0, flat: 0, lastOnset: -Infinity, onsets: []
    };
  }
  reset();

  function analyse() {
    const t = st.t;
    const rms = Math.sqrt(st.sumSq / Math.max(1, st.n));
    st.sumSq = 0;
    st.n = 0;
    const sound = rms >= MUSIC_RMS;
    if (sound) st.lastSoundAt = t;

    // Loudness against the loudest recent level.
    const level = db(rms);
    st.ref = Math.max(level, st.ref - REF_FALL_DB_S * hopS, FLOOR_DB);
    const loudNow = sound ? clamp((level - (st.ref - RANGE_DB)) / RANGE_DB, 0, 1) : 0;
    st.loud = ease(st.loud, loudNow, loudNow > st.loud ? 0.06 : 0.45, hopS);

    // The spectrum: 16 bands in dB, flux and flatness.
    for (let i = 0; i < FFT_N; i++) { re[i] = ring[i] * win[i]; im[i] = 0; }
    wledsync.fft(re, im);
    const bands = new Array(16);
    for (let b = 0; b < 16; b++) {
      let s = 0;
      for (let k = bins[b][0]; k < bins[b][1]; k++) s += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      bands[b] = db(s / (bins[b][1] - bins[b][0]) / (FFT_N / 4));
    }
    let flux = 0;
    if (st.prevBands) for (let b = 0; b < 16; b++) flux += Math.max(0, bands[b] - Math.max(st.prevBands[b], 20));
    flux /= 16;
    st.prevBands = bands;
    let logSum = 0;
    let sum = 0;
    for (let k = lo; k < hi; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]) + 1e-6;
      logSum += Math.log(m);
      sum += m;
    }
    const flat = sound && sum > 0 ? Math.exp(logSum / (hi - lo)) / (sum / (hi - lo)) : 0;

    // Onsets: flux jumping above its own recent level (at most one per 90 ms).
    const thr = st.fluxAvg + 1.5 * st.fluxDev + 0.8;
    if (sound && flux > thr && t - st.lastOnset >= 0.09) { st.lastOnset = t; st.onsets.push(t); }
    while (st.onsets.length && st.onsets[0] < t - 3) st.onsets.shift();
    st.fluxDev = ease(st.fluxDev, Math.abs(flux - st.fluxAvg), 1, hopS);
    st.fluxAvg = ease(st.fluxAvg, flux, 1, hopS);
    st.busy = ease(st.busy, sound ? flux : 0, 1.5, hopS);
    st.flat = ease(st.flat, flat, 1.5, hopS);

    const density = clamp((st.onsets.length / 3 - 1) / 6, 0, 1);
    const busy = clamp((st.busy - 0.8) / 3.2, 0, 1);
    const noisy = clamp((st.flat - 0.08) / 0.35, 0, 1);
    const chaosNow = sound ? 0.5 * density + 0.3 * busy + 0.2 * noisy : 0;
    st.chaos = ease(st.chaos, chaosNow, sound ? 1.2 : 0.6, hopS);

    // The bar: loudness, plus busyness (only as far as there is sound to carry it).
    const carry = clamp(st.loud * 8, 0, 1);
    const want = clamp(LOUD_WEIGHT * st.loud + (1 - LOUD_WEIGHT) * st.chaos * carry, 0, 1);
    st.fill = ease(st.fill, want, want > st.fill ? 0.08 : 0.35, hopS);
    if (st.fill >= st.peak) { st.peak = st.fill; st.holdUntil = t + 1; } else if (t > st.holdUntil) st.peak = Math.max(st.fill, st.peak - 0.35 * hopS);
  }

  // One 10 ms block of s16 samples.
  function block(samples) {
    const n = samples.length;
    if (n >= FFT_N) ring.set(samples.subarray ? samples.subarray(n - FFT_N) : Array.prototype.slice.call(samples, n - FFT_N));
    else { ring.copyWithin(0, n); for (let i = 0; i < n; i++) ring[FFT_N - n + i] = samples[i]; }
    for (let i = 0; i < n; i++) st.sumSq += samples[i] * samples[i];
    st.n += n;
    st.t += n / rate;
    st.blocks++;
    if (st.blocks % HOP_BLOCKS === 0) analyse();
    return st.blocks % FRAME_BLOCKS === 0;
  }

  // Frames go out while there is sound, and a little after.
  function active() { return st.t - st.lastSoundAt <= TAIL_S; }

  function level() {
    const r = (v) => Math.round(v * 1000) / 1000;
    return { loud: r(st.loud), chaos: r(st.chaos), fill: r(st.fill), peak: r(st.peak) };
  }

  // The frame for a map (cleanMap's shape), inside the power budget: a DRGB packet.
  function frame(map) {
    const n = map.x.length;
    const rgb = new Float64Array(n * 3);
    const f = st.fill;
    const c = st.chaos;
    const body = [0, 1, 2].map((k) => CALM[k] + (WILD[k] - CALM[k]) * c);
    for (let i = 0; i < n; i++) {
      const x = map.x[i];
      if (x < 0) continue;
      let col = [0, 0, 0];
      const a = clamp((f - x) / EDGE + 0.5, 0, 1);
      if (f > 0.005 && a > 0) {
        const ramp = 0.4 + 0.6 * clamp(x / Math.max(f, EDGE), 0, 1);
        const head = clamp(1 - Math.abs(f - x) / (EDGE * 1.5), 0, 1) * 0.35;
        col = body.map((v, k) => (v * (1 - head) + 255 * head) * ramp * a);
      }
      if (st.peak > f + EDGE && Math.abs(x - st.peak) < 0.012) col = col.map((v, k) => Math.max(v, PEAK[k] * 0.6));
      rgb[i * 3] = col[0];
      rgb[i * 3 + 1] = col[1];
      rgb[i * 3 + 2] = col[2];
    }
    // Inside the budget: the board's brightness and every bulb's current.
    const p = map.power;
    let part = 0;
    for (let i = 0; i < n; i++) part += (rgb[i * 3] + rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 255 * (p.ledMa / 3);
    // Counted at full board brightness, not map.bri: a brighter body (a brightness
    // change, Mood off, a mood) lands before the engine hears of it, so the frames
    // still on their way must fit at any brightness.

    const room = (p.budgetMa - p.baseMa) * POWER_MARGIN;
    const scale = part > room ? room / part : 1;
    const buf = Buffer.alloc(2 + n * 3);
    buf[0] = 2;                          // DRGB
    buf[1] = TIMEOUT_S;
    for (let k = 0; k < n * 3; k++) buf[2 + k] = clamp(Math.floor(rgb[k] * scale), 0, 255);
    return buf;
  }

  return { block, active, level, frame, reset, state: () => st };
}

// Where each bulb sits left to right, 0 to 1 (-1: not lit, never drawn), from
// the wall map and its bulb positions (catalog.bulbXY), plus the brightness
// the board runs at and the power budget. The hub builds this; the engine draws.
function mapFromWall(wall, xy, bri) {
  const n = wall.leds;
  const keys = Object.keys(xy).map(Number).filter((k) => k >= 0 && k < n && k <= wall.lastLit);
  if (!keys.length) return null;
  let min = Infinity;
  let max = -Infinity;
  keys.forEach((k) => { min = Math.min(min, xy[k][0]); max = Math.max(max, xy[k][0]); });
  const span = max - min || 1;
  const x = new Array(n).fill(-1);
  keys.forEach((k) => { x[k] = Math.round((xy[k][0] - min) / span * 1000) / 1000; });
  (wall.spare || []).forEach((k) => { if (k >= 0 && k < n) x[k] = -1; });
  const pw = wall.power || {};
  return { x, bri, power: { budgetMa: pw.budgetMa, baseMa: pw.baseMa, ledMa: pw.ledMa } };
}

// A map from the hub: null unless every part is sound.
function cleanMap(m) {
  if (!m || typeof m !== 'object' || !Array.isArray(m.x) || !m.x.length || m.x.length > 490) return null;
  if (!m.x.every((v) => typeof v === 'number' && isFinite(v) && v >= -1 && v <= 1)) return null;
  if (!Number.isInteger(m.bri) || m.bri < 1 || m.bri > 255) return null;
  const p = m.power;
  const num = (v) => typeof v === 'number' && isFinite(v) && v > 0;
  if (!p || !num(p.budgetMa) || !num(p.ledMa) || !(typeof p.baseMa === 'number' && p.baseMa >= 0 && p.baseMa < p.budgetMa)) return null;
  return { x: m.x.slice(), bri: m.bri, power: { budgetMa: p.budgetMa, baseMa: p.baseMa, ledMa: p.ledMa } };
}

module.exports = { CHOICE, PORT, TIMEOUT_S, FRAME_BLOCKS, createMeter, mapFromWall, cleanMap };
