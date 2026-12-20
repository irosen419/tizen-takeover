/*
 * Govee's cloud API, only for snapshots: a "Snapshot" saved in the Govee Home
 * app (an animated app scene, colors and all) can be fired from a preset.
 * Snapshots cannot be made from here; you save them in the app and the Pi
 * finds them by name.
 *
 *   GET  /router/api/v1/user/devices     each device's capabilities; snapshots
 *        are the options of type devices.capabilities.dynamic_scene, instance
 *        "snapshot" ({ name, value })
 *   POST /router/api/v1/device/control   { sku, device, capability: { type,
 *        instance: "snapshot", value } }
 *   POST /router/api/v1/device/control   { ..., capability: { type:
 *        "devices.capabilities.on_off", instance: "powerSwitch", value: 1 } }:
 *        a moving preset's LAN-painted light switched on in the cloud too, so
 *        the cloud has seen it on and can see Alexa's off later (turn()).
 *   POST /router/api/v1/device/state     { sku, device }: is the light on
 *        (powerSwitch), as the cloud knows it. An off from Alexa or the Govee
 *        app goes through the cloud, so the cloud knows it even when the
 *        engine's next frame lit the light again (power()).
 *
 * Music mode (Follow music: Room mic): the light's own mic drives it. In the
 * list it is type devices.capabilities.music_setting, instance "musicMode",
 * a STRUCT whose fields name the modes (musicMode: [{ name, value }]),
 * sensitivity (0-100), and on some lights autoColor and rgb. music(k) sends
 * the first of MUSIC_PREFER the light has (else its first), sensitivity
 * 100, and, where the light takes one, a fixed warm amber (Ian's rule for
 * music lights: warm, no colour cycling) with autoColor off.
 *
 * The device ids and option values come from that list at run time, never
 * from the repo. Lights are matched by model (govee.LIGHTS sku). The key is
 * GOVEE_API_KEY in pi/.env. Govee allows about 10 control calls a minute per
 * device, so calls to one light are kept at least MIN_GAP_MS apart (a newer
 * request replaces one still waiting) and the list is read at most every
 * LIST_EVERY_MS.
 *
 * Logs never carry the key, a device id or a snapshot name.
 * Node 14 or newer, no npm packages.
 */
'use strict';

const https = require('https');
const crypto = require('crypto');
const govee = require('./govee');

const HOST = 'openapi.api.govee.com';
const MIN_GAP_MS = 6500;
const LIST_EVERY_MS = 10 * 60 * 1000;
const NAME_MAX = 60;
const SLOW_DOWN_MS = 10 * 60 * 1000;    // after a 429, power() asks nothing for 10 minutes
const POWER_PER_DAY = 4000;
const MUSIC_PREFER = ['rhythm', 'calm', 'energic', 'spectrum', 'rolling'];
const MUSIC_RGB = (255 << 16) + (120 << 8) + 0;   // the project's standard amber, 255,120,0             // power() reads a day at most, so snapshots keep their share of Govee's ~10,000

function defaultHttp(method, path, body, key) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host: HOST, path: path, method: method, timeout: 8000,
      headers: Object.assign({ 'Govee-API-Key': key, Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {})
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size < 512 * 1024) chunks.push(c); });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { j = null; }
        if (res.statusCode === 429) { reject(new Error('Govee says slow down')); return; }
        if (res.statusCode < 200 || res.statusCode >= 300) { reject(new Error('Govee answered ' + res.statusCode)); return; }
        resolve(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Govee did not answer')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

// From the devices list: per light key, { device, sku, snapshots: [{ name, value }] }.
function readDevices(reply) {
  const list = reply && Array.isArray(reply.data) ? reply.data : [];
  const out = {};
  Object.keys(govee.LIGHTS).forEach((k) => {
    const d = list.find((x) => x && x.sku === govee.LIGHTS[k].sku && typeof x.device === 'string');
    if (!d) return;
    const caps = Array.isArray(d.capabilities) ? d.capabilities : [];
    const snap = caps.find((c) => c && c.type === 'devices.capabilities.dynamic_scene' && c.instance === 'snapshot');
    const opts = snap && snap.parameters && Array.isArray(snap.parameters.options) ? snap.parameters.options : [];
    out[k] = {
      device: d.device,
      sku: d.sku,
      snapshots: opts.filter((o) => o && typeof o.name === 'string' && o.value !== undefined)
        .map((o) => ({ name: o.name.slice(0, NAME_MAX), value: o.value })),
      music: readMusic(caps)
    };
  });
  return out;
}

// The music mode capability: { modes: [{ name, value }], fields: { sensitivity, autoColor, rgb } } or null.
function readMusic(caps) {
  const c = caps.find((x) => x && x.type === 'devices.capabilities.music_setting' && x.instance === 'musicMode');
  const fields = c && c.parameters && Array.isArray(c.parameters.fields) ? c.parameters.fields : [];
  const f = (n) => fields.find((x) => x && x.fieldName === n);
  const mm = f('musicMode');
  const modes = mm && Array.isArray(mm.options) ? mm.options.filter((o) => o && typeof o.name === 'string' && o.value !== undefined)
    .map((o) => ({ name: o.name.slice(0, NAME_MAX), value: o.value })) : [];
  if (!modes.length) return null;
  return { modes: modes, fields: { sensitivity: !!f('sensitivity'), autoColor: !!f('autoColor'), rgb: !!f('rgb') } };
}

// The value music() sends for a light's music capability (see the top).
function musicValue(m) {
  let pick = null;
  for (let i = 0; i < MUSIC_PREFER.length && !pick; i++) pick = m.modes.find((x) => same(x.name, MUSIC_PREFER[i])) || null;
  const v = { musicMode: (pick || m.modes[0]).value };
  if (m.fields.sensitivity) v.sensitivity = 100;
  if (m.fields.rgb) { v.rgb = MUSIC_RGB; if (m.fields.autoColor) v.autoColor = 0; }
  return v;
}

// From a device state reply: true (on), false (off) or null (offline, unknown).
function readPower(reply) {
  const caps = reply && reply.payload && Array.isArray(reply.payload.capabilities) ? reply.payload.capabilities : [];
  const online = caps.find((c) => c && c.instance === 'online');
  if (online && online.state && online.state.value === false) return null;
  const p = caps.find((c) => c && c.instance === 'powerSwitch');
  const v = p && p.state ? p.state.value : undefined;
  return v === 1 ? true : v === 0 ? false : null;
}

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function createCloud(opt) {
  const o = opt || {};
  const key = String(o.key || '').trim();
  const request = o.http || ((m, p, b) => defaultHttp(m, p, b, key));
  const now = o.now || Date.now;
  const log = o.log || (() => {});
  const wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let devices = null;
  let listedAt = -Infinity;
  let listing = null;
  const lastCall = {};
  const queued = {};

  async function list(force) {
    if (!key) return {};
    // Also after a failed read (devices still null): wait out the minute.
    if (!force && now() - listedAt < LIST_EVERY_MS) return devices || {};
    if (listing) return listing;
    listing = request('GET', '/router/api/v1/user/devices').then((r) => {
      devices = readDevices(r);
      listedAt = now();
      return devices;
    }).catch((e) => {
      log('music lights: cannot read the Govee snapshots (' + e.message + ')');
      listedAt = now() - LIST_EVERY_MS + 60000;   // try again in a minute
      return devices || {};
    }).then((d) => { listing = null; return d; });
    return listing;
  }

  // Snapshot names per light, for ./hub lights snapshots.
  async function snapshotNames(force) {
    const d = await list(force);
    const out = {};
    Object.keys(d).forEach((k) => { out[k] = d[k].snapshots.map((s) => s.name); });
    return out;
  }

  // Fire a snapshot on one light (by name). Resolves true, or false with a
  // log line (no name). A newer call for the same light replaces a waiting one.
  // still(): asked right before sending; false drops it (the preset stopped).
  async function fire(k, name, still) {
    if (!key) { log('music lights: a preset uses a Govee snapshot but GOVEE_API_KEY is not set'); return false; }
    const ticket = {};
    queued[k] = ticket;
    let d = await list(false);
    let s = d[k] && d[k].snapshots.find((x) => same(x.name, name));
    if (!s) { d = await list(true); s = d[k] && d[k].snapshots.find((x) => same(x.name, name)); }
    if (!s) { log('music lights: the ' + govee.LIGHTS[k].name.toLowerCase() + ' has no Govee snapshot by that name (./hub lights snapshots)'); return false; }
    const gap = (lastCall[k] || -Infinity) + MIN_GAP_MS - now();
    if (gap > 0) await wait(gap);
    if (queued[k] !== ticket) return false;            // replaced by a newer one
    if (typeof still === 'function' && !still()) return false;
    lastCall[k] = now();
    try {
      await request('POST', '/router/api/v1/device/control', {
        requestId: crypto.randomBytes(8).toString('hex'),
        payload: { sku: d[k].sku, device: d[k].device, capability: { type: 'devices.capabilities.dynamic_scene', instance: 'snapshot', value: s.value } }
      });
      return true;
    } catch (e) {
      log('music lights: Govee did not take the snapshot for the ' + govee.LIGHTS[k].name.toLowerCase() + ' (' + e.message + ')');
      return false;
    }
  }

  // Govee's music mode on one light (Follow music: Room mic). Resolves true,
  // or false with a log line. Same queue and gap as fire().
  async function music(k, still) {
    if (!key) { log('music lights: Room mic needs GOVEE_API_KEY in pi/.env'); return false; }
    const ticket = {};
    queued[k] = ticket;
    let d = await list(false);
    if (!(d[k] && d[k].music)) d = await list(true);
    const m = d[k] && d[k].music;
    if (!m) { log('music lights: the ' + govee.LIGHTS[k].name.toLowerCase() + ' has no music mode in Govee\'s cloud'); return false; }
    const gap = (lastCall[k] || -Infinity) + MIN_GAP_MS - now();
    if (gap > 0) await wait(gap);
    if (queued[k] !== ticket) return false;
    if (typeof still === 'function' && !still()) return false;
    lastCall[k] = now();
    try {
      await request('POST', '/router/api/v1/device/control', {
        requestId: crypto.randomBytes(8).toString('hex'),
        payload: { sku: d[k].sku, device: d[k].device, capability: { type: 'devices.capabilities.music_setting', instance: 'musicMode', value: musicValue(m) } }
      });
      return true;
    } catch (e) {
      log('music lights: Govee did not take music mode for the ' + govee.LIGHTS[k].name.toLowerCase() + ' (' + e.message + ')');
      return false;
    }
  }

  // Switch one light on or off through the cloud, so the cloud's own idea of
  // its power matches (a light lit only over the LAN can still read off
  // there). Resolves true, or false with a log line. Its own queue (a waiting
  // snapshot is not replaced), the same 6.5 s gap per light.
  async function turn(k, on, still) {
    if (!key) return false;
    const q = 'turn:' + k;
    const ticket = {};
    queued[q] = ticket;
    const d = await list(false);
    if (!d[k]) return false;
    const gap = (lastCall[k] || -Infinity) + MIN_GAP_MS - now();
    if (gap > 0) await wait(gap);
    if (queued[q] !== ticket) return false;
    if (typeof still === 'function' && !still()) return false;
    lastCall[k] = now();
    try {
      await request('POST', '/router/api/v1/device/control', {
        requestId: crypto.randomBytes(8).toString('hex'),
        payload: { sku: d[k].sku, device: d[k].device, capability: { type: 'devices.capabilities.on_off', instance: 'powerSwitch', value: on ? 1 : 0 } }
      });
      return true;
    } catch (e) {
      log('music lights: Govee did not take ' + (on ? 'on' : 'off') + ' for the ' + govee.LIGHTS[k].name.toLowerCase() + ' (' + e.message + ')');
      return false;
    }
  }

  // Is this light on, as Govee's cloud knows it? true, false, or null (no
  // key, unknown light, offline, an error, or slowing down after a 429).
  let quietUntil = -Infinity;
  let day = { start: -Infinity, n: 0 };
  async function power(k) {
    if (!key || now() < quietUntil) return null;
    if (now() - day.start >= 24 * 3600 * 1000) day = { start: now(), n: 0 };
    if (day.n >= POWER_PER_DAY) return null;
    const d = await list(false);
    if (!d[k]) return null;
    day.n++;
    try {
      const r = await request('POST', '/router/api/v1/device/state', {
        requestId: crypto.randomBytes(8).toString('hex'),
        payload: { sku: d[k].sku, device: d[k].device }
      });
      return readPower(r);
    } catch (e) {
      if (/slow down/.test(e.message)) { quietUntil = now() + SLOW_DOWN_MS; log('music lights: Govee asked to slow down; not asking whether the lights are on for 10 minutes'); }
      return null;
    }
  }

  return { configured: !!key, list: list, snapshotNames: snapshotNames, fire: fire, music: music, turn: turn, power: power };
}

module.exports = { HOST: HOST, MIN_GAP_MS: MIN_GAP_MS, LIST_EVERY_MS: LIST_EVERY_MS, NAME_MAX: NAME_MAX, SLOW_DOWN_MS: SLOW_DOWN_MS, POWER_PER_DAY: POWER_PER_DAY, MUSIC_PREFER: MUSIC_PREFER, MUSIC_RGB: MUSIC_RGB, readDevices: readDevices, readMusic: readMusic, musicValue: musicValue, readPower: readPower, createCloud: createCloud };
