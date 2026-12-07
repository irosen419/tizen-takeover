/*
 * Whole-room looks in Vibes (first: Night light). One look sets the plant
 * wall (a mood), the floor lamp and both bars (Vibes parts, lights/parts.js)
 * and the two kitchen bulbs (Home Assistant), all at once. Four switches,
 * Wall, Lamp, Bars and Kitchen, choose which parts a look changes; a part
 * that is switched off is left exactly as it is. The switches are app-wide
 * (data/room-looks.json), so the TV, the phone, a tablet and Home Assistant
 * all see the same four.
 *
 * Nothing here runs by itself: a look is applied only when someone picks it
 * (a screen, Home Assistant's script, ./hub vibes look).
 *
 * Home Assistant's side mirrors this (packages/room_looks.yaml there:
 * script.room_night_light and input_boolean.room_look_include_*).
 *
 * The kitchen bulbs: KITCHEN_HA_LIGHTS in pi/.env, the Home Assistant entity
 * ids, comma separated, the main bulb first (Kitchen 2, then Kitchen 1). A
 * one-colour look gives both bulbs the same colour; a look with two colours
 * gives the first bulb the first and the next bulb the second. Without the
 * setting the Kitchen switch says "not set up" and the kitchen is skipped.
 * Entity ids never appear in a log line or in the repo.
 *
 * createRoomLooks(deps) -> { view(), setInclude(part, on, by), apply(id, by), busy() }
 *   deps: { dataDir, log, moods (controller: roomView, set), musicLights
 *           (store: setPart), ha ({ configured, service(domain, name, body) }),
 *           kitchen ([entity ids]), onChange (), now () }
 * Log lines start "room looks:" and hold fixed words only.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILE = 'room-looks.json';
const PARTS = ['wall', 'lamp', 'bars', 'kitchen'];
const LABELS = {
  wall: { name: 'Wall', es: 'Pared' },
  lamp: { name: 'Lamp', es: 'Lámpara' },
  bars: { name: 'Bars', es: 'Barras' },
  kitchen: { name: 'Kitchen', es: 'Cocina' }
};
const ENTITY_RE = /^light\.[a-z0-9_]{1,80}$/;
const MAX_KITCHEN = 4;

// The looks. Colours as Ian set them on 2026-12-06 (Night light: wall ember
// orange 255,106,20 at 30%; lamp and bars the same orange at 2%; both
// kitchen bulbs 255,115,22 at 5%).
const LOOKS = [
  {
    id: 'night-light', name: 'Night light', es: 'Luz nocturna',
    desc: 'Dim ember orange, just enough to find your way.',
    descEs: 'Naranja brasa tenue, lo justo para orientarse.',
    color: '#ff6a14',
    wall: { mood: 'night-light', bri: 30 },
    lamp: { color: '#ff6a14', level: 2 },
    bars: { color: '#ff6a14', level: 2 },
    kitchen: { colors: [[255, 115, 22]], pct: 5 }
  }
];

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

function bad(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

function lookById(id) { return LOOKS.find((l) => l.id === id) || null; }

function defaults() { return { wall: true, lamp: true, bars: true, kitchen: true }; }

function cleanInclude(x) {
  const out = defaults();
  if (isObj(x)) PARTS.forEach((p) => { if (typeof x[p] === 'boolean') out[p] = x[p]; });
  return out;
}

// KITCHEN_HA_LIGHTS: "light.a,light.b" -> ['light.a', 'light.b'] (bad ones dropped).
function kitchenFromEnv(env) {
  const raw = String((env && env.KITCHEN_HA_LIGHTS) || '');
  return raw.split(',').map((s) => s.trim()).filter((s) => ENTITY_RE.test(s)).slice(0, MAX_KITCHEN);
}

// A screen's or Home Assistant's ask: { look: id } or { part, on }.
function checkCommand(body) {
  if (!isObj(body)) throw bad('send { "look": "night-light" } or { "part": "kitchen", "on": false }');
  const keys = Object.keys(body);
  if (keys.length === 1 && keys[0] === 'look') {
    if (typeof body.look !== 'string' || !lookById(body.look)) throw bad('look must be one of ' + LOOKS.map((l) => l.id).join(', '));
    return { look: body.look };
  }
  if (keys.length === 2 && keys.indexOf('part') >= 0 && keys.indexOf('on') >= 0) {
    if (PARTS.indexOf(body.part) < 0) throw bad('part must be ' + PARTS.join(', '));
    // Home Assistant's templates may send the switch as text.
    const on = body.on === 'true' ? true : body.on === 'false' ? false : body.on;
    if (typeof on !== 'boolean') throw bad('on must be true or false');
    return { part: body.part, on: on };
  }
  throw bad('send { "look": "night-light" } or { "part": "kitchen", "on": false }');
}

// The kitchen bulbs' colours for a look: one colour -> every bulb the same;
// two -> the first bulb the first, the next the second, and so on.
function kitchenColors(look, n) {
  const cs = look.kitchen && Array.isArray(look.kitchen.colors) && look.kitchen.colors.length ? look.kitchen.colors : [[255, 255, 255]];
  const out = [];
  for (let i = 0; i < n; i++) out.push(cs[i % cs.length].slice());
  return out;
}

function word(results) {
  const vals = Object.keys(results).map((k) => results[k]).filter((v) => v !== 'skipped' && v !== 'left');
  if (!vals.length) return 'failed';
  if (vals.every((v) => v === 'ok')) return 'ok';
  return vals.some((v) => v === 'ok' || v === 'partial') ? 'partial' : 'failed';
}

function createRoomLooks(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const onChange = d.onChange || (() => {});
  const clock = d.now || Date.now;
  const kitchen = Array.isArray(d.kitchen) ? d.kitchen.slice(0, MAX_KITCHEN) : [];
  const file = d.dataDir ? path.join(d.dataDir, FILE) : '';
  let include = defaults();
  if (file) {
    try { include = cleanInclude(JSON.parse(fs.readFileSync(file, 'utf8')).include); } catch (e) { include = defaults(); }
  }
  let last = null;      // { id, result, parts, at }
  let running = null;

  function save() {
    if (!file) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, include: include }, null, 2) + '\n');
      fs.renameSync(file + '.tmp', file);
    } catch (e) {
      log('room looks: could not save the switches (' + (e && e.code) + ')');
    }
  }

  // Which parts this Pi can change at all.
  function can() {
    const w = d.moods && d.moods.roomView ? d.moods.roomView() : null;
    const lights = !!(d.musicLights && d.musicLights.setPart);
    return {
      wall: !!(w && w.configured),
      lamp: lights,
      bars: lights,
      kitchen: !!(d.ha && d.ha.configured && d.ha.service && kitchen.length)
    };
  }

  function view() {
    return {
      looks: LOOKS.map((l) => ({ id: l.id, name: l.name, es: l.es, desc: l.desc, descEs: l.descEs, color: l.color })),
      parts: PARTS.map((p) => ({ id: p, name: LABELS[p].name, es: LABELS[p].es })),
      include: Object.assign({}, include),
      can: can(),
      last: last ? Object.assign({}, last, { parts: Object.assign({}, last.parts) }) : null,
      busy: !!running
    };
  }

  function setInclude(part, on) {
    if (PARTS.indexOf(part) < 0) throw bad('part must be ' + PARTS.join(', '));
    if (typeof on !== 'boolean') throw bad('on must be true or false');
    if (include[part] === on) return view();
    include[part] = on;
    save();
    log('room looks: ' + LABELS[part].name.toLowerCase() + (on ? ' included' : ' left out'));
    onChange();
    return view();
  }

  const safe = (fn) => Promise.resolve().then(fn).then((r) => r, () => 'failed');

  function apply(id, by) {
    const look = lookById(id);
    if (!look) return Promise.reject(bad('look must be one of ' + LOOKS.map((l) => l.id).join(', ')));
    if (running) return Promise.resolve({ ok: true, result: 'busy', parts: {} });
    const c = can();
    const todo = PARTS.filter((p) => include[p] && c[p]);
    if (!todo.length) {
      const none = !PARTS.some((p) => include[p]);
      return Promise.reject(bad(none ? 'every part is switched off; switch on Wall, Lamp, Bars or Kitchen first' : 'none of the switched-on parts is set up on this Pi'));
    }
    const parts = {};
    running = (async () => {
      onChange();
      // Parts switched off (or not set up) are left exactly as they are.
      PARTS.forEach((p) => { if (!include[p]) parts[p] = 'left'; else if (!c[p]) parts[p] = 'skipped'; });
      if (todo.indexOf('wall') >= 0) {
        // The mood alone: its own lamp and bars look is not paired in, so
        // the Lamp and Bars switches decide those.
        parts.wall = await safe(async () => {
          // keepPair: the person's own "pair lamp and bars" choice for moods stays as it is.
          const r = await d.moods.set(look.wall.mood, { bri: look.wall.bri, pair: false, keepPair: true });
          return r && (r.result === 'ok' || r.result === 'partial') ? r.result : 'failed';
        });
      }
      if (todo.indexOf('lamp') >= 0) {
        parts.lamp = await safe(async () => {
          await d.musicLights.setPart({ part: 'lamp', on: true, color: look.lamp.color, level: look.lamp.level }, by || 'you');
          return 'ok';
        });
      }
      if (todo.indexOf('bars') >= 0) {
        parts.bars = await safe(async () => {
          await d.musicLights.setPart({ part: 'bar1', on: true, color: look.bars.color, level: look.bars.level }, by || 'you');
          await d.musicLights.setPart({ part: 'bar2', on: true, color: look.bars.color, level: look.bars.level }, by || 'you');
          return 'ok';
        });
      }
      if (todo.indexOf('kitchen') >= 0) {
        parts.kitchen = await safe(async () => {
          const colors = kitchenColors(look, kitchen.length);
          const ok = await Promise.all(kitchen.map((e, i) => safe(() => d.ha.service('light', 'turn_on', {
            entity_id: e, rgb_color: colors[i], brightness_pct: look.kitchen.pct
          })).then((r) => r !== 'failed' && r !== false)));
          return ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed';
        });
      }
      const result = word(parts);
      last = { id: look.id, result: result, parts: parts, at: clock() };
      log('room looks: ' + look.name.toLowerCase() + ' (' + result + '; ' + PARTS.map((p) => LABELS[p].name.toLowerCase() + ' ' + parts[p]).join(', ') + ')' +
        (by === 'Home Assistant' || by === 'a screen' || by === 'the control API' ? ' from ' + by : ''));
      return { ok: result !== 'failed', result: result, parts: Object.assign({}, parts) };
    })();
    const p = running;
    return p.then((r) => { running = null; onChange(); return r; }, () => {
      running = null;
      log('room looks: a look had a problem');
      onChange();
      return { ok: false, result: 'failed', parts: parts };
    });
  }

  return { view: view, setInclude: setInclude, apply: apply, busy: () => !!running };
}

// The lines ./hub vibes and the mailbox print.
function lines(v) {
  if (!isObj(v) || !Array.isArray(v.looks)) return [];
  const inc = isObj(v.include) ? v.include : {};
  const cn = isObj(v.can) ? v.can : {};
  const on = PARTS.filter((p) => inc[p]).map((p) => LABELS[p].name + (cn[p] === false ? ' (not set up)' : ''));
  const out = ['Whole-room looks: ' + v.looks.map((l) => l.name).join(', ') + '. They change: ' + (on.length ? on.join(', ') : 'nothing (every part switched off)') + '.'];
  if (isObj(v.last)) {
    const l = lookById(v.last.id);
    out.push('Last look: ' + (l ? l.name : v.last.id) + ' (' + v.last.result + ').');
  }
  return out;
}

module.exports = { FILE, PARTS, LABELS, LOOKS, lookById, defaults, cleanInclude, kitchenFromEnv, checkCommand, kitchenColors, createRoomLooks, lines };
