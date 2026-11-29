/*
 * Wall sync: the plant wall's own sound moods follow the music the Pi plays,
 * instead of the WLED board's mic (which lags and hears voices and barking).
 *
 * The music lights engine already hears the Pi's sound (pw-record). While the
 * wall sync setting is on (./hub lights wall on; off by default), this turns
 * that sound into WLED "audio sync" packets and sends them to the board,
 * which must be set to receive them (WLED: Config > Usermods > AudioReactive >
 * Sync: Receive). Nothing else on the wall changes: the board still picks the
 * effect, colors and brightness; only its "ears" move to the Pi.
 *
 * The packet is WLED's audio sync v2 (header "00002", 44 bytes, little
 * endian), as WLED 0.14 to 16 read it:
 *
 *   0  char[6]   "00002\0"
 *   6  u8[2]     reserved / pressure (sent as 0)
 *   8  f32       sampleRaw    loudness now, 0-255
 *   12 f32       sampleSmth   loudness smoothed, 0-255
 *   16 u8        samplePeak   1 on a bass hit, else 0
 *   17 u8        frameCounter goes up by one each packet (wraps at 255)
 *   18 u8[16]    fftResult    16 frequency bands, 0-255 (WLED's own split)
 *   34 u16       zeroCrossingCount
 *   36 f32       FFT_Magnitude  loudness of the strongest frequency, 0-1020
 *   40 f32       FFT_MajorPeak  the strongest frequency, in Hz
 *
 * Safe by design: a packet goes out only while there is sound (plus one second
 * so the effects settle), at most 50 a second (a few more in a burst when a
 * big chunk of sound arrives at once), to the one address the engine
 * gives it (the board from WLED_URL in pi/.env, or WLED's LAN-only multicast
 * group 239.0.0.1). Nothing here logs an address.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const PORT = 11988;
const MULTICAST = '239.0.0.1';
const HEADER = '00002';
const PACKET_BYTES = 44;
const FFT_N = 512;                       // 32 ms at 16 kHz, 31.25 Hz per bin
const BLOCKS_PER_PACKET = 2;             // engine blocks are 10 ms: one packet per 20 ms
const RATE_PER_S = 50;                   // at most this many a second on average
const BURST = 5;                         // a late chunk of sound may catch up by this many
const TAIL_MS = 1000;                    // keeps sending this long after the sound stops
const RANGE_DB = 36;                     // a band this far under the loudest reads 0
const FLOOR_DB = 60;                     // the auto gain never boosts past this (amplitude 1000)
const REF_FALL_DB_S = 3;                 // the auto gain lets go this fast after a loud part
const FALL_TAU_S = 0.07;                 // bands fall smoothly, rise at once
const SMTH_TAU_S = 0.12;                 // sampleSmth
const PEAK_GAP_MS = 120;

// WLED's own 16 bands (its FFT bins at 43 Hz each), in Hz. The top band is
// cut at the Pi's 8 kHz limit (it listens at 16 kHz). The last two carry
// WLED's damping (0.88, 0.70).
const BANDS_HZ = [
  [43, 86], [86, 129], [129, 216], [216, 301], [301, 430], [430, 560], [560, 818], [818, 1120],
  [1120, 1421], [1421, 1895], [1895, 2412], [2412, 3015], [3015, 3704], [3704, 4479], [4479, 7106], [7106, 9259]
];
const BAND_DAMP = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.88, 0.7];
// WLED's pink noise correction, so highs are not always dark.
const PINK = [1.70, 1.71, 1.73, 1.78, 1.68, 1.56, 1.55, 1.63, 1.79, 1.62, 1.80, 2.06, 2.47, 3.35, 6.83, 9.55];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const db = (x) => 20 * Math.log10(x + 1e-9);

// In-place radix-2 FFT (n a power of two).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

// [first bin, last bin + 1] of each band, at least one bin wide, none past
// the top of the FFT.
function bandBins(rate, n) {
  const hz = rate / n;
  const top = n / 2;
  return BANDS_HZ.map((b) => {
    const lo = clamp(Math.round(b[0] / hz), 1, top - 1);
    const hi = clamp(Math.round(b[1] / hz), lo + 1, top);
    return [lo, hi];
  });
}

// One packet from a frame (see the table at the top).
function packet(f, counter) {
  const buf = Buffer.alloc(PACKET_BYTES);
  buf.write(HEADER, 0, 'latin1');        // byte 5 stays 0 (the string's end)
  buf.writeFloatLE(clamp(+f.sampleRaw || 0, 0, 255), 8);
  buf.writeFloatLE(clamp(+f.sampleSmth || 0, 0, 255), 12);
  buf.writeUInt8(f.samplePeak ? 1 : 0, 16);
  buf.writeUInt8((counter >>> 0) & 255, 17);
  for (let i = 0; i < 16; i++) buf.writeUInt8(clamp(Math.round((f.fft && f.fft[i]) || 0), 0, 255), 18 + i);
  buf.writeUInt16LE(clamp(Math.round(f.zeroCrossings || 0), 0, 65535), 34);
  buf.writeFloatLE(clamp(+f.magnitude || 0, 0, 1020), 36);
  buf.writeFloatLE(clamp(+f.majorPeak || 1, 1, 11025), 40);
  return buf;
}

// Reads a packet back (tests, and anyone checking what was sent).
function parsePacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < PACKET_BYTES || buf.toString('latin1', 0, 6) !== HEADER + '\0') return null;
  const fftOut = [];
  for (let i = 0; i < 16; i++) fftOut.push(buf.readUInt8(18 + i));
  return {
    sampleRaw: buf.readFloatLE(8), sampleSmth: buf.readFloatLE(12), samplePeak: buf.readUInt8(16),
    counter: buf.readUInt8(17), fft: fftOut, zeroCrossings: buf.readUInt16LE(34),
    magnitude: buf.readFloatLE(36), majorPeak: buf.readFloatLE(40)
  };
}

/*
 * Turns 10 ms blocks of s16 samples into frames, one per BLOCKS_PER_PACKET
 * blocks. o.rate (default 16000), o.block (samples per block, default 160).
 */
function createAnalyzer(o) {
  const opt = o || {};
  const rate = opt.rate || 16000;
  const blockLen = opt.block || 160;
  const blockS = blockLen / rate;
  const frameS = blockS * BLOCKS_PER_PACKET;
  const bins = bandBins(rate, FFT_N);
  const ring = new Float32Array(FFT_N);   // the last FFT_N samples, oldest first
  const win = new Float32Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_N - 1));
  const re = new Float64Array(FFT_N);
  const im = new Float64Array(FFT_N);
  const shown = new Float64Array(16);
  const fall = Math.exp(-frameS / FALL_TAU_S);
  const smthK = 1 - Math.exp(-frameS / SMTH_TAU_S);
  let bandRef = FLOOR_DB;
  let volRef = FLOOR_DB;
  let smth = 0;
  let bassAvg = 0;
  let lastPeakAt = -Infinity;
  let t = 0;                              // seconds of audio seen
  let count = 0;
  let sumSq = 0;
  let zc = 0;
  let prev = 0;

  function analyse() {
    for (let i = 0; i < FFT_N; i++) { re[i] = ring[i] * win[i]; im[i] = 0; }
    fft(re, im);
    // Magnitudes in sample units: a full-scale sine reads about its amplitude.
    const mag = (k) => Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (FFT_N / 4);
    const level = new Array(16);
    let loudest = 0;
    for (let b = 0; b < 16; b++) {
      let s = 0;
      for (let k = bins[b][0]; k < bins[b][1]; k++) s += mag(k);
      level[b] = db((s / (bins[b][1] - bins[b][0])) * PINK[b] * BAND_DAMP[b] / PINK[0]);
      if (level[b] > loudest) loudest = level[b];
    }
    bandRef = Math.max(loudest, bandRef - REF_FALL_DB_S * frameS, FLOOR_DB);
    const out = new Array(16);
    for (let b = 0; b < 16; b++) {
      const v = clamp((level[b] - (bandRef - RANGE_DB)) / RANGE_DB, 0, 1) * 255;
      shown[b] = v >= shown[b] ? v : shown[b] * fall + v * (1 - fall);
      out[b] = Math.round(shown[b]);
    }
    // The strongest frequency above the lowest band.
    let peakK = bins[0][0];
    let peakM = 0;
    for (let k = bins[0][0]; k < FFT_N / 2; k++) { const m = mag(k); if (m > peakM) { peakM = m; peakK = k; } }
    const magnitude = clamp((db(peakM) - (bandRef - RANGE_DB)) / RANGE_DB, 0, 1) * 1020;
    // Loudness of this frame.
    const rms = Math.sqrt(sumSq / Math.max(1, count * blockLen));
    volRef = Math.max(db(rms), volRef - REF_FALL_DB_S * frameS, FLOOR_DB - 3);
    const raw = clamp((db(rms) - (volRef - 30)) / 30, 0, 1) * 255;
    smth += (raw - smth) * smthK;
    // A bass hit: the low bands jump well above their recent average.
    const bass = (out[0] + out[1] + out[2]) / 3;
    let peak = 0;
    if (bass > 60 && bass > bassAvg * 1.35 + 12 && (t - lastPeakAt) * 1000 >= PEAK_GAP_MS) { peak = 1; lastPeakAt = t; }
    bassAvg += (bass - bassAvg) * (1 - Math.exp(-frameS / 0.3));
    return {
      sampleRaw: raw, sampleSmth: smth, samplePeak: peak, fft: out, zeroCrossings: zc,
      magnitude: magnitude, majorPeak: peakK * rate / FFT_N, rms: rms
    };
  }

  return {
    // One block in; a frame out every BLOCKS_PER_PACKET blocks, else null.
    block(samples) {
      const n = samples.length;
      ring.copyWithin(0, n);
      for (let i = 0; i < n; i++) {
        const s = samples[i];
        ring[FFT_N - n + i] = s;
        sumSq += s * s;
        if ((s >= 0) !== (prev >= 0)) zc++;
        prev = s;
      }
      t += n / rate;
      count++;
      if (count < BLOCKS_PER_PACKET) return null;
      const f = analyse();
      count = 0; sumSq = 0; zc = 0;
      return f;
    }
  };
}

const ZERO = { sampleRaw: 0, sampleSmth: 0, samplePeak: 0, fft: [], zeroCrossings: 0, magnitude: 0, majorPeak: 1 };

/*
 * The sender: o.send(buffer) puts one packet on the wire (the engine may
 * delay it), o.sendNow(buffer) at once (the closing silence; defaults to
 * send), o.now() in ms.
 * block(samples, sound): sound is the engine's own "music is playing" (its
 * level gate). Packets go out while sound is true and for TAIL_MS after.
 *
 * The rate is a token bucket (RATE_PER_S, BURST), so a chunk of sound that
 * arrives all at once (PipeWire can hand over 20-85 ms together) still sends
 * every frame, and a clock that steps back never stalls it. The first packet
 * after a start or a hush carries counter 0, which WLED always accepts (it
 * drops counters that go backwards, as after an engine restart).
 */
function createSender(o) {
  const now = o.now || Date.now;
  const sendNow = o.sendNow || o.send;
  const analyzer = createAnalyzer(o);
  let counter = 0;
  let fresh = true;
  let lastSoundAt = -Infinity;
  let lastFrameAt = -Infinity;
  let tokens = BURST;
  let refillAt = null;
  let sent = 0;
  let sending = false;
  let sentSinceHush = false;

  const next = () => { counter = fresh ? 0 : (counter + 1) & 255; fresh = false; return counter; };

  return {
    block(samples, sound) {
      const f = analyzer.block(samples);
      const t = now();
      if (sound) lastSoundAt = t;
      if (!f) return false;
      lastFrameAt = t;
      if (refillAt !== null) tokens = Math.min(BURST, tokens + Math.max(0, t - refillAt) * RATE_PER_S / 1000);
      refillAt = t;
      sending = t - lastSoundAt <= TAIL_MS;
      if (!sending || tokens < 1) return false;
      tokens -= 1;
      sent++;
      sentSinceHush = true;
      o.send(packet(f, next()));
      return true;
    },
    sending: () => sending && now() - lastFrameAt <= TAIL_MS,
    sent: () => sent,
    // Stop now (wall sync off, the sound stopped arriving, shutting down):
    // no tail; if anything went out since the last hush, two silent packets
    // so the wall's effects settle instead of holding the last loud one.
    hush() {
      sending = false;
      lastSoundAt = -Infinity;
      if (sentSinceHush) { sendNow(packet(ZERO, next())); sendNow(packet(ZERO, next())); sent += 2; }
      sentSinceHush = false;
      fresh = true;
    }
  };
}

// Where to send: WLED_URL's host by default; WLED_SYNC_TO=multicast sends to
// WLED's group instead. { host, multicast } or { problem } (a fixed phrase,
// never the value).
function targetFromEnv(env) {
  const e = env || {};
  const mode = String(e.WLED_SYNC_TO || '').trim().toLowerCase();
  if (mode === 'multicast') return { host: MULTICAST, multicast: true };
  if (mode && mode !== 'board') return { problem: 'WLED_SYNC_TO must be board or multicast' };
  const raw = String(e.WLED_URL || '').trim();
  if (!raw) return { problem: 'no WLED_URL in pi/.env' };
  let u = null;
  try { u = new URL(raw); } catch (err) { u = null; }
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return { problem: 'WLED_URL does not look right' };
  return { host: u.hostname.replace(/^\[|\]$/g, ''), multicast: false };
}

// Only home network addresses (and WLED's multicast group) are ever sent to.
function isLanAddress(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return false;
  const a = m.slice(1).map(Number);
  if (a.some((x) => x > 255)) return false;
  if (ip === MULTICAST) return true;
  return a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168);
}

// WLED_SYNC_PORT, or WLED's 11988. { port } or { problem }.
function portFromEnv(env) {
  const raw = String((env && env.WLED_SYNC_PORT) || '').trim();
  if (!raw) return { port: PORT };
  if (!/^\d{1,5}$/.test(raw) || +raw < 1 || +raw > 65535) return { problem: 'WLED_SYNC_PORT must be a whole number from 1 to 65535' };
  return { port: +raw };
}

module.exports = {
  PORT: PORT,
  MULTICAST: MULTICAST,
  HEADER: HEADER,
  PACKET_BYTES: PACKET_BYTES,
  FFT_N: FFT_N,
  BLOCKS_PER_PACKET: BLOCKS_PER_PACKET,
  RATE_PER_S: RATE_PER_S,
  BURST: BURST,
  TAIL_MS: TAIL_MS,
  BANDS_HZ: BANDS_HZ,
  fft: fft,
  bandBins: bandBins,
  packet: packet,
  parsePacket: parsePacket,
  createAnalyzer: createAnalyzer,
  createSender: createSender,
  targetFromEnv: targetFromEnv,
  isLanAddress: isLanAddress,
  portFromEnv: portFromEnv
};
