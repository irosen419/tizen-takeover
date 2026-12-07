/*
 * Home Assistant for the light engine: save each light's state when music
 * lights start, put it back when they stop, and notice when a light is set
 * another way (the Govee app, a voice command, a Home Assistant scene or
 * automation) so music lights give way instead of fighting it.
 *
 * Settings (pi/.env): HA_TOKEN, HA_URL (default http://127.0.0.1:8123), and
 * each light's entity id in LIGHTS_HA_LAMP (or the older SOUNDLIGHTS_HA_LAMP)
 * and LIGHTS_HA_BARS. Entity ids never appear in a log line or the repo.
 *
 * Noticing a change: after music lights have started and a few seconds have
 * passed (our own start commands settle), the light's state is noted. It is
 * read again every few seconds; a different power, effect or white
 * temperature, or a brightness more than about 10% off, means someone else
 * set it. A color alone is NOT checked by default: Home Assistant's read-back
 * of the color wanders while sections are drawn (and the engine would paint
 * over an app color within 100 ms anyway), which froze the lamp twice.
 * LIGHTS_WATCH=color adds the color check (a color the engine never sent,
 * holding for 3 checks); power leaves out the white temperature; off turns
 * noticing off. Home Assistant only learns of a Govee app change on its next
 * poll of the light, so that can take a little while.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const http = require('http');
const https = require('https');

function defaultHttp(method, url, body, timeoutMs, token) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('bad Home Assistant address')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = lib.request(u, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + token, Accept: 'application/json' },
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size < 256 * 1024) chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) { reject(new Error('Home Assistant answered ' + res.statusCode)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch (e) { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Home Assistant did not answer')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

function configFromEnv(env, lights) {
  const e = env || {};
  const token = String(e.HA_TOKEN || '').trim();
  const url = (String(e.HA_URL || '').trim() || 'http://127.0.0.1:8123').replace(/\/+$/, '');
  const entities = {};
  Object.keys(lights).forEach((k) => {
    const id = lights[k].haEnv.map((name) => String(e[name] || '').trim()).find((x) => x);
    if (id && /^light\.[a-z0-9_]+$/.test(id)) entities[k] = id;
  });
  const w = String(e.LIGHTS_WATCH || '').trim().toLowerCase();
  return { token: token, url: url, entities: entities, watch: w === 'off' || w === 'power' || w === 'color' ? w : 'full', configured: !!token };
}

// The parts of a state that matter, from GET /api/states/<id>.
function readState(st) {
  if (!st || typeof st !== 'object') return null;
  const a = st.attributes || {};
  return {
    on: st.state === 'on',
    available: st.state !== 'unavailable' && st.state !== 'unknown',
    brightness: typeof a.brightness === 'number' ? a.brightness : null,
    colorMode: a.color_mode || null,
    rgb: Array.isArray(a.rgb_color) ? a.rgb_color.slice(0, 3) : null,
    kelvin: typeof a.color_temp_kelvin === 'number' ? a.color_temp_kelvin : null,
    effect: typeof a.effect === 'string' ? a.effect : null
  };
}

// What counts as "someone else set it", apart from the color itself: power,
// brightness, effect, and (full) a switch to white light. The color is
// checked on its own (the engine's colorIsOurs), because while the engine
// draws sections Home Assistant reads back odd colors such as [6, 0, 0]
// (seen on the lamp 2026-11-27): only a color the engine never sent counts.
// Brightness is left out: Home Assistant's read-back of it drifts a few
// steps while the engine draws, so the engine compares it with a margin
// (brightnessMoved).
function fingerprint(s, watch) {
  if (!s) return '';
  if (watch === 'power') return JSON.stringify([s.on, s.effect]);
  // full and color
  return JSON.stringify([s.on, s.effect, s.colorMode === 'color_temp' ? s.kelvin : null]);
}

// Did the brightness really change (more than about 10%)?
const BRIGHTNESS_MARGIN = 26;
function brightnessMoved(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return Math.abs(a - b) > BRIGHTNESS_MARGIN;
}

// Is this color (from Home Assistant) one of ours: dim, or the same hue
// and mix as a color the engine sent to that light lately?
function colorIsOurs(rgb, sent) {
  if (!Array.isArray(rgb)) return true;
  const mx = Math.max(rgb[0], rgb[1], rgb[2]);
  if (mx < 60) return true;
  const n = rgb.map((v) => v / mx);
  return (sent || []).some((c) => {
    const m = Math.max(c[0], c[1], c[2]);
    if (m <= 0) return false;
    return Math.abs(c[0] / m - n[0]) <= 0.1 && Math.abs(c[1] / m - n[1]) <= 0.1 && Math.abs(c[2] / m - n[2]) <= 0.1;
  });
}

// The body that puts a saved state back.
function restoreCall(entity, s) {
  if (!s.on) return { service: 'turn_off', body: { entity_id: entity } };
  const body = { entity_id: entity };
  if (s.brightness !== null) body.brightness = Math.round(s.brightness);
  if (s.effect) body.effect = s.effect;
  else if (s.colorMode === 'color_temp' && s.kelvin) body.color_temp_kelvin = Math.round(s.kelvin);
  else if (s.rgb) body.rgb_color = s.rgb.map((v) => Math.round(v));
  else if (s.kelvin) body.color_temp_kelvin = Math.round(s.kelvin);
  return { service: 'turn_on', body: body };
}

function createHa(cfg, opt) {
  const o = opt || {};
  const request = o.http || ((m, u, b, t) => defaultHttp(m, u, b, t, cfg.token));
  const call = (method, p, body, t) => request(method, cfg.url + p, body, t || 2000);
  const has = (key) => !!(cfg.configured && cfg.entities[key]);

  async function snapshot(key) {
    if (!has(key)) return null;
    try { return readState(await call('GET', '/api/states/' + cfg.entities[key])); } catch (e) { return null; }
  }

  async function restore(key, s) {
    if (!has(key) || !s) return false;
    const c = restoreCall(cfg.entities[key], s);
    try { await call('POST', '/api/services/light/' + c.service, c.body, 4000); return true; } catch (e) { return false; }
  }

  // Ask Home Assistant to poll these lights now (homeassistant.update_entity).
  // Its Govee LAN integration only polls every 30 s, and shows what the light
  // answered on the poll before; asked every few seconds, the state it shows
  // is a few seconds old instead.
  async function refresh(list) {
    const ids = (list || []).filter(has).map((k) => cfg.entities[k]);
    if (!ids.length) return false;
    try { await call('POST', '/api/services/homeassistant/update_entity', { entity_id: ids }, 3000); return true; } catch (e) { return false; }
  }

  // A notification in Home Assistant's sidebar (one per id: a new one replaces it);
  // message null dismisses it. Resolves true when Home Assistant took it.
  async function notify(id, title, message) {
    if (!cfg.configured) return false;
    try {
      if (message === null) await call('POST', '/api/services/persistent_notification/dismiss', { notification_id: id }, 3000);
      else await call('POST', '/api/services/persistent_notification/create', { notification_id: id, title: title, message: message }, 3000);
      return true;
    } catch (e) { return false; }
  }

  // Any Home Assistant service call (the whole-room looks' kitchen bulbs,
  // pi/roomlooks.js). Resolves true when Home Assistant took it, else false.
  async function service(domain, name, body) {
    if (!cfg.configured || !/^[a-z_]{1,40}$/.test(domain) || !/^[a-z_]{1,40}$/.test(name)) return false;
    try { await call('POST', '/api/services/' + domain + '/' + name, body || {}, 4000); return true; } catch (e) { return false; }
  }

  return { configured: !!cfg.configured, watch: cfg.watch, has: has, snapshot: snapshot, restore: restore, refresh: refresh, notify: notify, service: service, fingerprint: (s) => fingerprint(s, cfg.watch) };
}

module.exports = {
  configFromEnv: configFromEnv,
  readState: readState,
  fingerprint: fingerprint,
  brightnessMoved: brightnessMoved,
  BRIGHTNESS_MARGIN: BRIGHTNESS_MARGIN,
  colorIsOurs: colorIsOurs,
  restoreCall: restoreCall,
  createHa: createHa
};
