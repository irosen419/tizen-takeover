/*
 * Wall heat watchdog: reads the Zigbee "Environment sensor" (SONOFF SNZB-02D,
 * behind a canvas on the plant wall) from Home Assistant, warns when it gets
 * hot and turns the wall off when it gets too hot.
 *
 *   warn  at 38 C (100.4 F): a log line and a message on the TV, again at most every 30 minutes
 *   off   at 45 C (113 F):   Wall off (POST /api/moods/look { wall: "off" }, the same as ./hub moods walloff)
 *                            and a message on the TV; sent again only after a 10 minute
 *                            cooldown if it is still that hot
 * It never turns the wall back on. The warning starts over once the sensor is under 36 C.
 *
 * It is NOT a server: a systemd user timer runs `node pi/heatwatch.js` once a
 * minute (pi/heatwatch/install.sh), it checks once and exits, so nothing idles
 * on the Pi. What it remembers between runs is one small file.
 *
 * Settings (pi/.env, all optional): HA_TOKEN (required), HA_URL, HUB_TOKEN and
 * HUB_PORT (as ./hub), HEATWATCH_ENTITY (the sensor's temperature entity;
 * left out, the temperature sensor named "Environment sensor" is used),
 * HEATWATCH_WARN_C (38), HEATWATCH_OFF_C (45), HEATWATCH_STATE (state file).
 * A sensor that reports in F is converted. Entity ids and tokens never appear
 * in a log line. Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

const DEFAULTS = {
  warnC: 38, offC: 45, rearmC: 36,
  warnRepeatMs: 30 * 60 * 1000, offCooldownMs: 10 * 60 * 1000,
  staleMs: 2 * 60 * 60 * 1000, blindMs: 30 * 60 * 1000
};

const toF = (c) => c * 9 / 5 + 32;
const round1 = (n) => Math.round(n * 10) / 10;
function fmt(c) { return round1(c) + ' C (' + round1(toF(c)) + ' F)'; }

/*
 * One decision. state: { warnAt, offAt, unavailable } (milliseconds, from the
 * caller's clock). c: degrees C, or null when the sensor gave nothing usable.
 * Returns { act: 'off' | 'warn' | null, log: line | null, state }. The caller
 * records offAt (set it to now) only once Wall off has really been sent, so a
 * failed send is tried again at the next check.
 */
function decide(prev, c, now, cfg) {
  const k = Object.assign({}, DEFAULTS, cfg || {});
  const state = { warnAt: prev && prev.warnAt || 0, offAt: prev && prev.offAt || 0, unavailable: !!(prev && prev.unavailable),
    noneSince: prev && prev.noneSince || 0, blindSaid: !!(prev && prev.blindSaid) };
  if (c === null || !isFinite(c)) {
    const first = !state.unavailable;
    state.unavailable = true;
    if (!state.noneSince) state.noneSince = now;
    // No reading for a while: say so once on the TV, since nothing can be watched meanwhile.
    const blind = !state.blindSaid && now - state.noneSince >= k.blindMs;
    if (blind) state.blindSaid = true;
    return { act: blind ? 'blind' : null, log: first ? 'heatwatch: the wall sensor gave no reading' : blind ? 'heatwatch: still no wall sensor reading, the wall is not being watched' : null, state: state };
  }
  const back = state.unavailable;
  state.unavailable = false;
  state.noneSince = 0;
  state.blindSaid = false;
  const backLog = back ? 'heatwatch: the wall sensor is reading again (' + fmt(c) + ')' : null;
  if (c >= k.offC) {
    if (state.offAt && now - state.offAt < k.offCooldownMs) return { act: null, log: backLog, state: state };
    state.warnAt = now;
    return { act: 'off', log: 'heatwatch: wall sensor ' + fmt(c) + ', turning the wall off', state: state };
  }
  if (c >= k.warnC) {
    if (state.warnAt && now - state.warnAt < k.warnRepeatMs) return { act: null, log: backLog, state: state };
    state.warnAt = now;
    return { act: 'warn', log: 'heatwatch: warning, wall sensor ' + fmt(c), state: state };
  }
  if (c < k.rearmC) state.warnAt = 0;
  return { act: null, log: backLog, state: state };
}

// A reading from Home Assistant's state object: degrees C or null.
function readingC(st, now) {
  if (!st || typeof st.state !== 'string') return null;
  // A battery sensor that dropped off keeps its last value in Home Assistant for hours: too old is no reading.
  const stamp = Date.parse(st.last_reported || st.last_updated || '');
  if (now !== undefined && isFinite(stamp) && now - stamp > DEFAULTS.staleMs) return null;
  const n = parseFloat(st.state);
  if (!isFinite(n) || !/^-?\d+(\.\d+)?$/.test(st.state.trim())) return null;
  const unit = String(st.attributes && st.attributes.unit_of_measurement || '').toUpperCase();
  const c = /F$/.test(unit) ? (n - 32) * 5 / 9 : n;
  return c > -50 && c < 150 ? c : null;
}

// The sensor to read when HEATWATCH_ENTITY is not set: the temperature sensor called "Environment sensor".
function findEntity(states) {
  const hit = (Array.isArray(states) ? states : []).filter((s) => s && /^sensor\./.test(s.entity_id || '') &&
    s.attributes && s.attributes.device_class === 'temperature' &&
    /environment sensor/i.test(String(s.attributes.friendly_name || '')));
  return hit.length ? hit[0].entity_id : '';
}

function parseEnv(text) {
  const out = {};
  String(text || '').split('\n').forEach((line) => {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || /^\s*#/.test(line)) return;
    let v = m[2];
    const q = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(v);
    out[m[1]] = q ? q[2] : v.replace(/\s+#.*$/, '');
  });
  return out;
}

function request(method, url, body, token) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('bad address')); return; }
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: method, timeout: 10000,
      headers: Object.assign({ Authorization: 'Bearer ' + token, Accept: 'application/json' },
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {})
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) { reject(new Error('answered ' + res.statusCode)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

function numberEnv(v, dflt) { const n = Number(v); return isFinite(n) && n > 0 && String(v || '').trim() !== '' ? n : dflt; }

/*
 * One check. opts (all optional, for tests): env, now, request, readState,
 * writeState, log. Resolves { act, c } and never throws.
 */
async function check(opts) {
  const o = opts || {};
  const env = o.env || {};
  const now = o.now !== undefined ? o.now : Date.now();
  const log = o.log || ((l) => process.stdout.write(l + '\n'));
  const req = o.request || request;
  const readState = o.readState || (() => ({}));
  const writeState = o.writeState || (() => {});
  const token = String(env.HA_TOKEN || '').trim();
  if (!token) { log('heatwatch: HA_TOKEN is missing in pi/.env, nothing checked'); return { act: null, c: null, problem: 'token' }; }
  if (!String(env.HUB_TOKEN || '').trim()) { log('heatwatch: HUB_TOKEN is missing in pi/.env, nothing checked'); return { act: null, c: null, problem: 'hubtoken' }; }
  const ha = (String(env.HA_URL || '').trim() || 'http://127.0.0.1:8123').replace(/\/+$/, '');
  const cfg = { warnC: numberEnv(env.HEATWATCH_WARN_C, DEFAULTS.warnC), offC: numberEnv(env.HEATWATCH_OFF_C, DEFAULTS.offC) };
  cfg.rearmC = cfg.warnC - 2;
  if (cfg.offC <= cfg.warnC) { log('heatwatch: the off temperature must be above the warning temperature, nothing checked'); return { act: null, c: null, problem: 'config' }; }

  let c = null;
  try {
    let entity = String(env.HEATWATCH_ENTITY || '').trim();
    if (!entity) entity = findEntity(await req('GET', ha + '/api/states', undefined, token));
    if (entity) c = readingC(await req('GET', ha + '/api/states/' + encodeURIComponent(entity), undefined, token), now);
  } catch (e) {
    c = null;
    // Home Assistant itself not answering: say so once, like a sensor with no reading.
  }

  const d = decide(readState(), c, now, cfg);
  if (d.log) log(d.log);
  if (d.act) {
    const hub = (String(env.HUB_URL || '').trim() || 'http://127.0.0.1:' + (String(env.HUB_PORT || '').trim() || '8097')).replace(/\/+$/, '');
    const hubToken = String(env.HUB_TOKEN || '').trim();
    const tv = (text) => req('POST', hub + '/api/command', { type: 'say', data: { text: text, seconds: 30 } }, hubToken).catch(() => null);
    if (d.act === 'off') {
      try {
        const r = await req('POST', hub + '/api/moods/look', { wall: 'off' }, hubToken);
        if (!r || r.ok !== true || r.dry) throw new Error('the hub did not turn it off');
        d.state.offAt = now;
        log('heatwatch: wall turned off at ' + fmt(c));
        await tv('Wall turned off: it reached ' + fmt(c) + '.');
      } catch (e) {
        log('heatwatch: could not turn the wall off (' + (e && e.message || 'error') + '), trying again at the next check');
      }
    } else if (d.act === 'blind') {
      await tv('Wall heat sensor is not reporting. The wall is not being watched.');
    } else {
      await tv('Wall is warm: ' + fmt(c) + '.');
    }
  }
  writeState(d.state);
  return { act: d.act, c: c };
}

function stateFile(env) {
  return String(env.HEATWATCH_STATE || '').trim() ||
    path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'tizen-takeover', 'heatwatch', 'state.json');
}

function fileStore(file) {
  return {
    read: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; } },
    write: (s) => {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file + '.tmp', JSON.stringify(s));
        fs.renameSync(file + '.tmp', file);
      } catch (e) { process.stdout.write('heatwatch: could not save its state\n'); }
    }
  };
}

if (require.main === module) {
  let file = {};
  try { file = parseEnv(fs.readFileSync(path.join(__dirname, '.env'), 'utf8')); } catch (e) { /* no .env */ }
  const env = Object.assign({}, file, process.env);
  const store = fileStore(stateFile(env));
  check({ env: env, readState: store.read, writeState: store.write }).catch(() => process.exit(1));
}

module.exports = { decide, readingC, findEntity, check, parseEnv, fmt, DEFAULTS };
