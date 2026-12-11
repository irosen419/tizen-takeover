/*
 * Whole-room looks in Vibes: the Looks catalog. One look sets the plant wall
 * (a mood), the floor lamp, both bars and the two kitchen bulbs (Home
 * Assistant), all at once. Four switches, Wall, Lamp, Bars and Kitchen,
 * choose which parts a look changes; a part that is switched off is left
 * exactly as it is. The switches are app-wide (data/room-looks.json), so the
 * TV, the phone, a tablet and Home Assistant all see the same four.
 *
 * The catalog: every mood in moods/moods.json (not "check") is a look, with
 *   wall     the mood itself (Moods controller; never paired there, keepPair)
 *   lamp     the mood's own lamp and bars look (govee), or the lamp and bars
 *   bars     preset it names (ref): Rainforest, Thunderstorm and Rainforest
 *            storm use the Rainforest and Thunderstorm presets, so each of
 *            those is one look (the mood and the preset share the id, and
 *            ./hub lights preset rainforest still works). Chill and Chill
 *            moving are built-in presets too now, painted by the hub (no
 *            Govee app snapshots), so they are one look each the same way.
 *   kitchen  two colours from the mood's four swatches (kitchenPick): near
 *            identical swatches count as one; the colour that fills most
 *            swatches (a tie: the one listed first) goes on Kitchen 2 (the
 *            main bulb), the next distinct one on Kitchen 1, both at 50%.
 *            One colour: both bulbs the same.
 * Every wall effect and board preset in moods/effects.json is a look too
 * (fxBuild), after the moods:
 *   wall     the effect or saved preset itself (Moods controller fx(); its own
 *            colour set, speed, strength and brightness from the file)
 *   lamp     a gradient of the effect's three colours (its colour set; the
 *   bars     swatch for an effect with its own colours and a saved preset), at
 *            FX_BRI (sound effects a little brighter). Motion follows the
 *            wall's: drift and moving -> drift, twinkle, chase and breathe ->
 *            wave, flicker and the sound effects (beat) -> still (the sound
 *            ones move only with Lights follow).
 *   kitchen  kitchenPick on the same three colours, 50%.
 *   An effect id a mood already uses gets FX_IDS' id and name instead
 *   (the Aurora effect is "Aurora curtains", aurora-curtains). A mood with
 *   the effect's own id takes the effect look's place (Breathe: the Pi-drawn
 *   smooth fade). FX_DROP effects are no look at all (Candle: its whole
 *   sections flickered as one; Ian dropped it 12-08, Candle flicker, a
 *   Pi-drawn mood, replaces it).
 * Every built-in lamp and bars preset (lights/looks.json) that no mood
 * uses is a look too (presetBuild), after the effects: Octane and Warm drift.
 *   lamp     the preset itself (the screens show that preset on)
 *   bars
 *   wall     a wall effect in the preset's own colours (PRESET_WALL: the
 *            effect, its color set in moods/effects.json and a speed)
 *   kitchen  kitchenPick on the colour set, 50%.
 *   A built-in preset with no mood and no PRESET_WALL entry is left out
 *   (roomlooks-test says so).
 * HAND holds Ian's own values over that (Night light: wall at 30%, lamp and
 * bars ember orange at 2%, both kitchen bulbs 255,115,22 at 5%), for a mood
 * look or an effect look alike.
 *
 * The lamp and bars go through the music lights store (lights/store.js
 * change({ look })) as presets that are found by id but never listed
 * (LIGHT_LOOKS, the store's extraLooks): "room-<id>" both, "room-<id>-lamp"
 * (bars kept as they are) and "room-<id>-bars" (lamp kept). With both
 * switched on and the mood's own lamp and bars, the id the mood pairs with is
 * used ("mood-<id>" or the preset's id), so the screens show the same preset
 * on as after the mood. Sunrise with Wall, Lamp and Bars all on climbs the
 * lamp and bars with the wall (the mood pairs them); otherwise its lamp and
 * bars get the end of the climb.
 *
 * Nothing here runs by itself: a look is applied only when someone picks it
 * (a screen, Home Assistant's script, ./hub vibes look). view().looks lists
 * every look (the moods, then the wall effects and board presets, then the
 * lamp and bars presets) in the small form the screens' one Looks section
 * draws (SCREEN_LOOKS); view().catalog adds each look's parts and kitchen
 * colours. Favourites (a star on the screens) are app-wide like the switches,
 * kept in the same file; nothing about them runs by itself either.
 *
 * The Room switch (power(on)): one switch for the whole room, beside the four.
 * Off turns the plant wall, the floor lamp, both bars and the kitchen bulbs
 * off (whatever the four switches say), ending music lights and Follow music
 * first so nothing lights them again. On puts the last look picked back on
 * all four (kept in data/room-looks.json, so it survives a restart); with no
 * look picked yet, Night light (POWER_DEFAULT). view().power is "on" while
 * the wall or the lamp and bars show anything, or the kitchen bulbs were last
 * set by a look; view().next is the look On would put back. Nothing runs by
 * itself: only a tap on the switch (a screen, Home Assistant, ./hub vibes room).
 *
 * Home Assistant's side: node dev/vibes-ha.js (script.vibes_<id> per look,
 * the four switches, switch.vibes_room_power).
 *
 * The kitchen bulbs: KITCHEN_HA_LIGHTS in pi/.env, the Home Assistant entity
 * ids, comma separated, the main bulb first (Kitchen 2, then Kitchen 1).
 * Without the setting the Kitchen switch says "not set up" and the kitchen is
 * skipped. Entity ids never appear in a log line or in the repo.
 *
 * createRoomLooks(deps) -> { view(), setInclude(part, on, by), setFav(id, on), apply(id, by), power(on, by), busy() }
 *   deps: { dataDir, log, moods (controller: roomView, set, fx, base), musicLights
 *           (store: change, settings, roomView, giveWay), ha ({ configured, has,
 *           restore, service(domain, name, body) }), followSet ({ on }) ->
 *           { status }, kitchen ([entity ids]), onChange (), now (), timers }
 * Log lines start "room looks:" and hold fixed words only.
 *
 * Node 14 or newer, no npm packages.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const looksLib = require('./lights/looks');
const MOODS = require('./moods/moods.json');
const FX = require('./moods/effects');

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
const SKIP = ['check'];             // test patterns, not looks
const KITCHEN_PCT = 50;
const NEAR = 30;                    // swatches this close (RGB distance) are one colour
// The standard kitchen amber (Ian 12-08, set by eye on the live bulbs): what a
// Zigbee kitchen bulb shows to match the floor lamp's amber. The lamp itself
// stays #ff9600; the same RGB on the bulb looks yellower, so the bulb gets
// this redder one. Same value as --project-amber in app/theme.css (a test
// checks). KITCHEN_GOLD is the deeper gold next to it; KITCHEN_EMBER the dim
// red-orange of the candle and movie looks.
const KITCHEN_AMBER = [255, 120, 0];
const KITCHEN_GOLD = [255, 135, 0];
const KITCHEN_EMBER = [255, 110, 10];

// Ian's own values (2026-12-06), over what the mood gives.
const HAND = {
  'night-light': {
    desc: 'Dim ember orange, just enough to find your way.',
    descEs: 'Naranja brasa tenue, lo justo para orientarse.',
    color: '#ff6a14',
    wall: { bri: 30 },
    lamp: { brightness: 2, color: [255, 106, 20] },
    bars: { brightness: 2, color: [255, 106, 20] },
    kitchen: { colors: [[255, 115, 22]], pct: 5 }
  },
  // Blue on the main bulb, purple on the other (the same as the swatches give).
  'chill-moving': { kitchen: { colors: [[42, 44, 255], [150, 40, 210]], pct: KITCHEN_PCT } },
  // Kitchen bulbs set by eye on the live bulbs (Ian 12-08). colors and pcts
  // are [Kitchen 2 (main), Kitchen 1]; pcts gives each bulb its own brightness.
  // Menorah glow puts the blue on Kitchen 1 on purpose.
  'menorah-lighting': { kitchen: { colors: [[29, 79, 224], KITCHEN_AMBER], pcts: [50, 100] } },
  'menorah-glow': { kitchen: { colors: [[255, 110, 0], [29, 79, 224]], pcts: [50, 50] } },
  sunset: { kitchen: { colors: [KITCHEN_AMBER, [255, 106, 61]], pcts: [100, 50] } },
  'golden-hour': { kitchen: { colors: [KITCHEN_GOLD, KITCHEN_AMBER], pcts: [50, 75] } },
  'teal-amber': { kitchen: { colors: [[0, 190, 160], KITCHEN_AMBER], pcts: [50, 75] } },
  'dinner-party': { kitchen: { colors: [KITCHEN_AMBER, KITCHEN_GOLD], pcts: [75, 50] } },
  'candle-glow': { kitchen: { colors: [KITCHEN_AMBER, KITCHEN_EMBER], pcts: [75, 20] } },
  breathe: { kitchen: { colors: [KITCHEN_AMBER, KITCHEN_GOLD], pcts: [75, 50] } },
  // Candle flicker (Pi-drawn, 12-08) takes Breathe's kitchen.
  'candle-flicker': { kitchen: { colors: [KITCHEN_AMBER, KITCHEN_GOLD], pcts: [75, 50] } },
  'movie-night': { kitchen: { colors: [KITCHEN_EMBER], pcts: [20] } }
};

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const copy = (x) => JSON.parse(JSON.stringify(x));

// A look's kitchen: { colors, pcts } with one brightness per colour (pcts
// [Kitchen 2, Kitchen 1]); pct is the main bulb's (Kitchen 2), kept for the
// readers that show one number.
function kitchenOf(k) {
  const colors = k.colors.map((c) => c.slice());
  const pcts = colors.map((c, i) => Array.isArray(k.pcts) ? k.pcts[i % k.pcts.length] : k.pct);
  return { colors: colors, pct: pcts[0], pcts: pcts };
}

function bad(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

function rgbOf(hex) {
  const h = String(hex).replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function hexOf(c) { return '#' + c.map((v) => ('0' + Math.round(v).toString(16)).slice(-2)).join(''); }
function dist(a, b) { return Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2])); }

// The kitchen's colours from a look's swatches: [main (Kitchen 2), next
// (Kitchen 1)], or [main] when they are all one colour. A swatch joins the
// first group whose first swatch is within NEAR of it; the group that holds
// most swatches is the main (a tie: the one listed first), the next most the
// second (a tie: the one listed first). Each group keeps its first swatch.
function kitchenPick(sw) {
  const groups = [];
  (Array.isArray(sw) ? sw : []).forEach((h) => {
    if (typeof h !== 'string' || !/^#[0-9a-f]{6}$/i.test(h)) return;
    const c = rgbOf(h);
    const g = groups.find((x) => dist(x.c, c) <= NEAR);
    if (g) g.n++;
    else groups.push({ c: c, n: 1, i: groups.length });
  });
  if (!groups.length) return [[255, 255, 255]];
  const order = groups.slice().sort((a, b) => b.n - a.n || a.i - b.i);
  return order.slice(0, 2).map((g) => g.c.slice());
}

const PRESETS = {};
looksLib.BUILT_IN.forEach((l) => { PRESETS[l.id] = l; });

// How a look moves, for the screens' filters: { motion (the wall's word:
// still, drift, twinkle, beat...), music (it moves with sound) }.
function factsOf(f) {
  const x = isObj(f) ? f : {};
  return { motion: typeof x.motion === 'string' && /^[a-z]{1,16}$/.test(x.motion) ? x.motion : 'still', music: x.music === true };
}

function build(m) {
  const hand = HAND[m.id] || {};
  const g = m.govee || {};
  const preset = g.ref ? PRESETS[g.ref] : null;
  const own = preset || (isObj(g.look) ? g.look : null);
  const lamp = hand.lamp || (own && own.lamp) || null;
  const bars = hand.bars || (own && own.bars) || null;
  const motion = (hand.lamp || hand.bars) ? 'still' : (own && own.motion) || 'still';
  // The lights store id the mood itself pairs with, when the look uses it as is.
  const pairId = hand.lamp || hand.bars ? '' : g.ref ? g.ref : own ? 'mood-' + m.id : '';
  const sw = (m.sw || []).slice();
  return {
    id: m.id, name: m.name, es: m.es || m.name,
    desc: hand.desc || m.desc || '', descEs: hand.descEs || m.descEs || '',
    color: hand.color || sw[0] || '#ffffff',
    icon: (m.ha && m.ha.icon) || 'mdi:palette',
    sw: sw,
    preset: preset ? preset.id : '',
    sunrise: !!(m.sequence && m.sequence.kind === 'sunrise'),
    wall: Object.assign({ mood: m.id }, hand.wall || {}),
    lamp: lamp ? copy(lamp) : null,
    bars: bars ? copy(bars) : null,
    motion: motion,
    pairId: pairId,
    facts: factsOf(m.facts),
    kitchen: kitchenOf(hand.kitchen || { colors: kitchenPick(sw), pct: KITCHEN_PCT })
  };
}

const MOOD_LOOKS = MOODS.moods.filter((m) => SKIP.indexOf(m.id) < 0).map(build);

// Wall effects and board presets as looks.
const FX_BRI = { sound: 45, calm: 35, saved: 35 };
const FX_MOTION = { drift: 'drift', moving: 'drift', twinkle: 'wave', chase: 'wave', breathe: 'wave', flicker: 'still', beat: 'still', still: 'still' };
// An effect id a mood already holds: the look's own id and name.
const FX_IDS = { aurora: { id: 'aurora-curtains', name: 'Aurora curtains', es: 'Cortinas de aurora' } };
// A bad effects.json leaves the effect looks out (the Moods controller answers 503
// for effects then too); the hub still starts.
const FX_DATA = FX.load().data;

function fxBuild(e, kind) {
  const ren = FX_IDS[e.id] || {};
  const id = ren.id || e.id;
  const hand = HAND[id] || {};
  const sw = kind === 'preset' || e.via === 'own' ? e.swatch.map((h) => h.toLowerCase()) : FX.colorSetOf(FX_DATA, e.colors).col.map((h) => h.toLowerCase());
  const group = kind === 'preset' ? 'saved' : e.group;
  const bri = FX_BRI[group];
  const grad = sw.map(rgbOf);
  const lamp = hand.lamp || { brightness: bri, gradient: grad };
  const bars = hand.bars || { brightness: bri, gradient: grad.slice() };
  const motion = (hand.lamp || hand.bars) ? 'still' : FX_MOTION[(e.facts && e.facts.motion) || 'still'] || 'still';
  return {
    id: id, name: ren.name || e.name, es: ren.es || e.es,
    desc: hand.desc || e.desc, descEs: hand.descEs || e.descEs,
    color: hand.color || sw[0],
    icon: e.icon || 'mdi:palette',
    sw: sw,
    preset: '',
    sunrise: false,
    kind: kind,
    group: group,
    wall: Object.assign({ fx: e.id }, hand.wall || {}),
    lamp: copy(lamp),
    bars: copy(bars),
    motion: motion,
    pairId: '',
    facts: factsOf(e.facts),
    kitchen: kitchenOf(hand.kitchen || { colors: kitchenPick(sw), pct: KITCHEN_PCT })
  };
}

// An effect look whose id a mood already holds (and FX_IDS does not rename) is left out,
// and so is one Ian took out of the looks (the effect itself stays on the wall).
const FX_DROP = ['candle'];   // Ian took the Candle effect out of the looks (12-08)
const MOOD_IDS = {};
MOOD_LOOKS.forEach((l) => { MOOD_IDS[l.id] = true; });
const FX_LOOKS = !FX_DATA ? [] : FX_DATA.effects.map((e) => fxBuild(e, 'effect')).concat(FX_DATA.presets.map((e) => fxBuild(e, 'preset')))
  .filter((l) => !MOOD_IDS[l.id] && FX_DROP.indexOf(l.id) < 0 && l.id.length <= 30);

// Lamp and bars presets as looks: the wall plays a calm effect in the
// preset's colours (slow Colorwaves; Ian likes a little motion).
const PRESET_WALL = {
  octane: { fx: 'colorwaves', colors: 'octane', speed: 24 },
  'warm-drift': { fx: 'colorwaves', colors: 'warm-drift', speed: 40 }
};
const USED_PRESETS = {};
MOOD_LOOKS.forEach((l) => { if (l.preset) USED_PRESETS[l.preset] = true; });

function presetBuild(p) {
  const w = PRESET_WALL[p.id];
  const hand = HAND[p.id] || {};
  const sw = FX.colorSetOf(FX_DATA, w.colors).col.map((h) => h.toLowerCase());
  return {
    id: p.id, name: p.name, es: p.es,
    desc: hand.desc || '', descEs: hand.descEs || '',
    color: hand.color || sw[0],
    icon: 'mdi:lightbulb-group-outline',
    sw: sw,
    preset: p.id,
    sunrise: false,
    kind: 'lights',
    group: 'lights',
    wall: Object.assign({ fx: w.fx, colors: w.colors, speed: w.speed }, hand.wall || {}),
    lamp: copy(p.lamp),
    bars: copy(p.bars),
    motion: p.motion,
    pairId: p.id,
    facts: factsOf((FX_DATA.effects.find((e) => e.id === w.fx) || {}).facts),
    kitchen: kitchenOf(hand.kitchen || { colors: kitchenPick(sw), pct: KITCHEN_PCT })
  };
}

// Needs the wall effects file for the wall's colours; without it these are left out too.
const PRESET_LOOKS = !FX_DATA ? [] : looksLib.BUILT_IN.filter((p) => !USED_PRESETS[p.id] && PRESET_WALL[p.id] && !MOOD_IDS[p.id] && FX.colorSetOf(FX_DATA, PRESET_WALL[p.id].colors))
  .map(presetBuild).filter((l) => !FX_LOOKS.some((f) => f.id === l.id));
const LOOKS = MOOD_LOOKS.concat(FX_LOOKS, PRESET_LOOKS);

// The lamp and bars presets the store finds by id (never listed).
const KEEP = { keep: true };
function lightLook(look, which) {
  const id = 'room-' + look.id + (which === 'both' ? '' : '-' + which);
  return looksLib.check({
    id: id, name: look.name, es: look.es, motion: look.motion,
    lamp: which === 'bars' ? KEEP : look.lamp,
    bars: which === 'lamp' ? KEEP : look.bars
  }, 'room look');
}
const LIGHT_LOOKS = [];
LOOKS.forEach((l) => {
  if (!l.lamp || !l.bars) return;
  ['both', 'lamp', 'bars'].forEach((w) => LIGHT_LOOKS.push(lightLook(l, w)));
});

// Which lights store look a pick uses: both parts, the lamp only or the bars only.
function lightsIdFor(look, lamp, bars) {
  if (!look.lamp || !look.bars || (!lamp && !bars)) return '';
  if (lamp && bars) return look.pairId || 'room-' + look.id;
  return 'room-' + look.id + (lamp ? '-lamp' : '-bars');
}

// Runs of one colour said once: a solid light is one colour.
function squeeze(a) { return a.filter((c, i) => i === 0 || c !== a[i - 1]); }

// Colours a light shows, for screens and the picture sheet: { brightness,
// colors: ['#rrggbb', ...] in section order, a run of one colour said once, snapshot: true (Govee app scene,
// colours not known) }.
function lightView(L, key) {
  if (!L) return null;
  const look = { lamp: key === 'lamp' ? L : KEEP, bars: key === 'bars' ? L : KEEP, motion: 'still' };
  const r = looksLib.resolve(look, 0)[key];
  const out = { brightness: r.brightness };
  if (L.snapshot) out.snapshot = true;
  else out.colors = squeeze((r.colors || []).map(hexOf));
  return out;
}

// One look's parts as the catalog lists them.
function partsOf(look) {
  const bars = lightView(look.bars, 'bars');
  const full = look.bars && !look.bars.snapshot ? looksLib.resolve({ lamp: KEEP, bars: look.bars, motion: 'still' }, 0).bars.colors.map(hexOf) : null;
  const half = (a, b) => bars ? Object.assign({}, bars, full ? { colors: squeeze(full.slice(a, b)) } : {}) : null;
  return {
    wall: Object.assign(look.wall.fx ? { fx: look.wall.fx, kind: look.kind } : { mood: look.wall.mood }, look.wall.colors ? { colors: look.wall.colors } : {}, { bri: look.wall.bri || null, swatches: look.sw.slice() }),
    lamp: lightView(look.lamp, 'lamp'),
    bar1: half(0, 6),
    bar2: half(6, 12),
    motion: look.motion,
    kitchen: kitchenView(look.kitchen)
  };
}

// The catalog's kitchen: Kitchen 2 (main) and Kitchen 1, each with its brightness.
function kitchenView(k) {
  const n = k.colors.length;
  return { kitchen2: hexOf(k.colors[0]), kitchen1: hexOf(k.colors[1 % n]), pct: k.pcts[0], pct2: k.pcts[0], pct1: k.pcts[1 % k.pcts.length] };
}

function catalog() {
  return LOOKS.map((l) => Object.assign({ id: l.id, name: l.name, es: l.es, color: l.color }, l.preset ? { preset: l.preset } : {}, l.kind ? { kind: l.kind, group: l.group } : {}, { parts: partsOf(l) }));
}

const CATALOG = catalog();

// Every look as the screens' one Looks section shows it (in the live push, so
// kept small): names, up to four swatches, how it moves (mo: the wall's word;
// mu: moves with sound), its kind (mood, effect, preset (the board's saved
// one) or lights (a lamp and bars preset)), and what tells a screen it is on
// now: w, the wall's mood or effect id; l, the lamp and bars preset it pairs with.
function screenLook(l) {
  return {
    id: l.id, name: l.name, es: l.es, color: l.color, sw: l.sw.slice(0, 4),
    mo: l.facts.motion, mu: l.facts.music, k: l.kind || 'mood',
    w: l.wall.mood || l.wall.fx || '', l: l.pairId || ''
  };
}
const SCREEN_LOOKS = LOOKS.map(screenLook);

function lookById(id) { return LOOKS.find((l) => l.id === id) || null; }
const POWER_DEFAULT = 'night-light';   // the Room switch's On before any look was picked
const RESEND_MS = 1500;                // the lamp and bars get "off" once more after this (as Everything off)
const NO_LOOK = 'look must be a look id, such as night-light (./hub vibes looks lists them)';

function defaults() { return { wall: true, lamp: true, bars: true, kitchen: true }; }

// Favourites: look ids in catalog order; an id the catalog no longer has is dropped.
function cleanFavs(x) {
  const want = {};
  (Array.isArray(x) ? x : []).forEach((id) => { if (typeof id === 'string') want[id] = true; });
  return LOOKS.filter((l) => want[l.id]).map((l) => l.id);
}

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

// A screen's or Home Assistant's ask: { look: id }, { part, on } or { fav: id, on }.
function checkCommand(body) {
  if (!isObj(body)) throw bad('send { "look": "night-light" }, { "part": "kitchen", "on": false }, { "fav": "chill", "on": true } or { "power": false }');
  const keys = Object.keys(body);
  if (keys.length === 1 && keys[0] === 'power') {
    // Home Assistant's templates may send it as text.
    const on = body.power === 'true' ? true : body.power === 'false' ? false : body.power;
    if (typeof on !== 'boolean') throw bad('power must be true or false');
    return { power: on };
  }
  if (keys.length === 1 && keys[0] === 'look') {
    if (typeof body.look !== 'string' || !lookById(body.look)) throw bad(NO_LOOK);
    return { look: body.look };
  }
  if (keys.length === 2 && keys.indexOf('fav') >= 0 && keys.indexOf('on') >= 0) {
    if (typeof body.fav !== 'string' || !lookById(body.fav)) throw bad(NO_LOOK.replace('look must', 'fav must'));
    const on = body.on === 'true' ? true : body.on === 'false' ? false : body.on;
    if (typeof on !== 'boolean') throw bad('on must be true or false');
    return { fav: body.fav, on: on };
  }
  if (keys.length === 2 && keys.indexOf('part') >= 0 && keys.indexOf('on') >= 0) {
    if (PARTS.indexOf(body.part) < 0) throw bad('part must be ' + PARTS.join(', '));
    // Home Assistant's templates may send the switch as text.
    const on = body.on === 'true' ? true : body.on === 'false' ? false : body.on;
    if (typeof on !== 'boolean') throw bad('on must be true or false');
    return { part: body.part, on: on };
  }
  throw bad('send { "look": "night-light" }, { "part": "kitchen", "on": false }, { "fav": "chill", "on": true } or { "power": false }');
}

// The kitchen bulbs' colours for a look: one colour -> every bulb the same;
// two -> the first bulb the first, the next the second, and so on.
function kitchenColors(look, n) {
  const cs = look.kitchen && Array.isArray(look.kitchen.colors) && look.kitchen.colors.length ? look.kitchen.colors : [[255, 255, 255]];
  const out = [];
  for (let i = 0; i < n; i++) out.push(cs[i % cs.length].slice());
  return out;
}

// Each kitchen bulb's brightness for a look, the same way round as its colours.
function kitchenPcts(look, n) {
  const k = look.kitchen || {};
  const ps = Array.isArray(k.pcts) && k.pcts.length ? k.pcts : [typeof k.pct === 'number' ? k.pct : KITCHEN_PCT];
  const out = [];
  for (let i = 0; i < n; i++) out.push(ps[i % ps.length]);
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
  const timers = d.timers || { setTimeout, clearTimeout };
  let include = defaults();
  let favs = [];
  let lastId = '';      // the last look picked (the Room switch's On), kept in the file
  let kitchenLit = false;   // a look set the kitchen bulbs and the Room switch has not turned them off since
  if (file) {
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { saved = null; }
    include = saved ? cleanInclude(saved.include) : defaults();
    favs = saved ? cleanFavs(saved.favs) : [];
    lastId = saved && typeof saved.lastId === 'string' && lookById(saved.lastId) ? saved.lastId : '';
    kitchenLit = !!(saved && saved.kitchenLit === true);
  }
  let last = null;      // { id, result, parts, at }
  let running = null;
  let resend = null;

  function save() {
    if (!file) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, include: include, favs: favs, lastId: lastId, kitchenLit: kitchenLit }, null, 2) + '\n');
      fs.renameSync(file + '.tmp', file);
    } catch (e) {
      log('room looks: could not save the switches and favourites (' + (e && e.code) + ')');
    }
  }

  // Is anything the Room switch turns off showing now? The wall (a mood, an
  // effect, Wall sections, a Vibes chip, or changed outside the hub), the lamp
  // and bars (a preset, music lights or Follow music), or the kitchen bulbs a
  // look set. Read only.
  function powerOn() {
    const w = d.moods && d.moods.roomView ? d.moods.roomView() : null;
    const wallOn = !!(w && w.configured && (w.outside || w.fx || w.raw || w.wall === 'sections' || (w.id && w.id !== 'off')));
    const l = d.musicLights && d.musicLights.roomView ? d.musicLights.roomView() : null;
    const lampsOn = !!(l && (l.on || l.look || (l.follow && l.followPaused !== true)));
    // The kitchen counts only while it is set up (a removed KITCHEN_HA_LIGHTS cannot keep it on).
    return wallOn || lampsOn || (kitchenLit && can().kitchen);
  }

  // Which parts this Pi can change at all.
  function can() {
    const w = d.moods && d.moods.roomView ? d.moods.roomView() : null;
    const lights = !!(d.musicLights && d.musicLights.change);
    return {
      wall: !!(w && w.configured),
      lamp: lights,
      bars: lights,
      kitchen: !!(d.ha && d.ha.configured && d.ha.service && kitchen.length)
    };
  }

  // looks: every look as the screens' Looks section shows it (screenLook);
  // opts.catalog adds each look's parts and kitchen colours (GET /api/vibes/looks
  // only; not in the live push).
  function view(opts) {
    const o = {
      // With the catalog (Home Assistant's sensor, ./hub vibes looks) the small list is left out: the catalog has every look.
      looks: opts && opts.catalog ? undefined : SCREEN_LOOKS,
      parts: PARTS.map((p) => ({ id: p, name: LABELS[p].name, es: LABELS[p].es })),
      include: Object.assign({}, include),
      favs: favs.slice(),
      // The favourites' names, for Home Assistant's four favourite slots (dev/vibes-ha.js).
      favNames: favs.map((id) => { const l = lookById(id); return { id: id, name: l ? l.name : id, es: l ? l.es : id }; }),
      can: can(),
      last: last ? Object.assign({}, last, { parts: Object.assign({}, last.parts) }) : null,
      // The Room switch: on or off, and the look On would put back.
      power: powerOn() ? 'on' : 'off',
      next: lastId || POWER_DEFAULT,
      busy: !!running,
      total: CATALOG.length
    };
    if (opts && opts.catalog) { delete o.looks; o.catalog = CATALOG; }
    return o;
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

  // A favourite on or off (screens' star, Home Assistant, ./hub vibes fav).
  function setFav(id, on) {
    const look = lookById(id);
    if (!look) throw bad(NO_LOOK.replace('look must', 'fav must'));
    if (typeof on !== 'boolean') throw bad('on must be true or false');
    if ((favs.indexOf(id) >= 0) === on) return view();
    favs = cleanFavs(on ? favs.concat([id]) : favs.filter((f) => f !== id));
    save();
    log('room looks: ' + look.name.toLowerCase() + (on ? ' added to favourites' : ' taken out of favourites'));
    onChange();
    return view();
  }

  const safe = (fn) => Promise.resolve().then(fn).then((r) => r, () => 'failed');

  // opts.all (the Room switch's On): every part set up, whatever the four switches say.
  function apply(id, by, opts) {
    const look = lookById(id);
    if (!look) return Promise.reject(bad(NO_LOOK));
    if (running) return Promise.resolve({ ok: true, result: 'busy', parts: {} });
    const all = !!(opts && opts.all);
    const on = (p) => all || include[p];
    const c = can();
    const todo = PARTS.filter((p) => on(p) && c[p]);
    if (!todo.length) {
      const none = !PARTS.some(on);
      return Promise.reject(bad(none ? 'every part is switched off; switch on Wall, Lamp, Bars or Kitchen first' : 'none of the switched-on parts is set up on this Pi'));
    }
    const parts = {};
    running = (async () => {
      onChange();
      // Parts switched off (or not set up) are left exactly as they are.
      PARTS.forEach((p) => { if (!on(p)) parts[p] = 'left'; else if (!c[p]) parts[p] = 'skipped'; });
      // A pick from anywhere stops a pending second "off" to the lamp and bars.
      if (resend) { timers.clearTimeout(resend); resend = null; }
      const lampOn = todo.indexOf('lamp') >= 0;
      const barsOn = todo.indexOf('bars') >= 0;
      // Sunrise with Wall, Lamp and Bars: the mood climbs the lamp and bars with the wall.
      const climb = look.sunrise && todo.indexOf('wall') >= 0 && lampOn && barsOn && !!look.pairId;
      let govee = '';
      if (todo.indexOf('wall') >= 0) {
        // The mood alone (except a climbing Sunrise): its own lamp and bars
        // look is not paired in, so the Lamp and Bars switches decide those.
        parts.wall = await safe(async () => {
          // keepPair: the person's own "pair lamp and bars" choice for moods stays as it is.
          if (look.wall.fx) {
            // A wall effect or a saved board preset: the lamp and bars are left alone by fx().
            const fo = {};
            if (look.wall.bri) fo.bri = look.wall.bri;
            if (look.wall.colors) fo.colors = look.wall.colors;
            if (look.wall.speed) fo.speed = look.wall.speed;
            const fr = await d.moods.fx(look.wall.fx, fo);
            return fr && (fr.result === 'ok' || fr.result === 'partial') ? fr.result : 'failed';
          }
          const o = { pair: climb, keepPair: true };
          if (look.wall.bri) o.bri = look.wall.bri;
          const r = await d.moods.set(look.wall.mood, o);
          govee = r && r.govee;
          return r && (r.result === 'ok' || r.result === 'partial') ? r.result : 'failed';
        });
      }
      if (climb) {
        // The mood's own pairing decides how the lamp and bars went.
        const gw = govee === 'music' ? 'skipped' : govee === 'failed' ? 'failed' : parts.wall;
        parts.lamp = gw;
        parts.bars = gw;
      } else if (lampOn || barsOn) {
        // One preset through the music lights store; a part switched off is kept as it is.
        const lid = lightsIdFor(look, lampOn, barsOn);
        const r = !lid ? 'skipped' : await safe(async () => {
          d.musicLights.change({ look: lid }, by || 'you');
          return 'ok';
        });
        if (lampOn) parts.lamp = r;
        if (barsOn) parts.bars = r;
      }
      if (todo.indexOf('kitchen') >= 0) {
        parts.kitchen = await safe(async () => {
          const colors = kitchenColors(look, kitchen.length);
          const pcts = kitchenPcts(look, kitchen.length);
          const ok = await Promise.all(kitchen.map((e, i) => safe(() => d.ha.service('light', 'turn_on', {
            entity_id: e, rgb_color: colors[i], brightness_pct: pcts[i]
          })).then((r) => r !== 'failed' && r !== false)));
          return ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed';
        });
      }
      const result = word(parts);
      last = { id: look.id, result: result, parts: parts, at: clock() };
      // The Room switch's On puts this one back; the kitchen counts as lit once a look set it.
      if (result !== 'failed') lastId = look.id;
      if (parts.kitchen === 'ok' || parts.kitchen === 'partial') kitchenLit = true;
      save();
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

  // The lamp and bars off through Home Assistant, sent again a moment later so
  // a frame on its way cannot light them again (as Everything off does).
  function lampsOff() {
    const ha = d.ha;
    if (!ha || !ha.configured || !ha.has || !ha.restore) return Promise.resolve('skipped');
    const keys = ['lamp', 'bars'].filter((k) => ha.has(k));
    if (!keys.length) return Promise.resolve('skipped');
    const send = () => Promise.all(keys.map((k) => ha.restore(k, { on: false })));
    return send().then((r) => {
      if (resend) timers.clearTimeout(resend);
      resend = timers.setTimeout(() => {
        resend = null;
        // Something else lit them since (a preset, music lights, Follow music): leave them on.
        const ls = d.musicLights && d.musicLights.settings ? d.musicLights.settings() : {};
        if (ls.on || ls.look || (ls.follow && ls.followPaused !== true)) return;
        send().catch(() => {});
      }, RESEND_MS);
      if (resend && resend.unref) resend.unref();
      return r.every(Boolean) ? 'ok' : r.some(Boolean) ? 'partial' : 'failed';
    });
  }

  // The Room switch. Off: music lights and Follow music give way, then Wall
  // off, the lamp and bars off, every kitchen bulb off. On: the last look
  // (POWER_DEFAULT before any) on every part set up.
  function power(want, by) {
    if (typeof want !== 'boolean') return Promise.reject(bad('power must be true or false'));
    if (want) {
      const id = lastId || POWER_DEFAULT;
      return apply(id, by, { all: true }).then((r) => Object.assign({ look: id }, r));
    }
    if (running) return Promise.resolve({ ok: true, result: 'busy', parts: {} });
    const c = can();
    const parts = {};
    running = (async () => {
      onChange();
      // 1. Music lights and Follow music first: neither may light the lamp,
      // bars or wall again (as Everything off).
      let lampsWere = false;
      if (c.lamp || c.bars) {
        await safe(async () => {
          const ls = d.musicLights.settings ? d.musicLights.settings() : {};
          lampsWere = !!(ls.on || ls.look);
          if ((ls.on || ls.look) && d.musicLights.giveWay) await d.musicLights.giveWay('alloff');
          if (ls.follow && d.followSet) await d.followSet({ on: false });
        });
      }
      // 2. The wall: Wall off (its mood, effect and sound stop).
      parts.wall = !c.wall ? 'skipped' : await safe(async () => {
        const r = await d.moods.base('off');
        return r && r.result === 'ok' ? 'ok' : 'partial';
      });
      // 3. The floor lamp and both bars themselves.
      let lr = !(c.lamp || c.bars) ? 'skipped' : await safe(lampsOff);
      // Home Assistant cannot reach them but a preset or music lights had them on: say so.
      if (lr === 'skipped' && lampsWere) lr = 'partial';
      parts.lamp = lr;
      parts.bars = lr;
      // 4. Every kitchen bulb.
      parts.kitchen = !c.kitchen ? 'skipped' : await safe(async () => {
        const ok = await Promise.all(kitchen.map((e) => safe(() => d.ha.service('light', 'turn_off', { entity_id: e }))
          .then((r) => r !== 'failed' && r !== false)));
        return ok.every(Boolean) ? 'ok' : ok.some(Boolean) ? 'partial' : 'failed';
      });
      if (parts.kitchen === 'ok') kitchenLit = false;
      save();
      const vals = PARTS.map((p) => parts[p]).filter((v) => v !== 'skipped');
      const result = !vals.length ? 'skipped' : vals.every((v) => v === 'ok') ? 'ok' : vals.some((v) => v === 'ok' || v === 'partial') ? 'partial' : 'failed';
      log('room looks: room off (' + result + '; ' + PARTS.map((p) => LABELS[p].name.toLowerCase() + ' ' + parts[p]).join(', ') + ')' +
        (by === 'Home Assistant' || by === 'a screen' || by === 'the control API' ? ' from ' + by : ''));
      return { ok: result !== 'failed', result: result, parts: Object.assign({}, parts) };
    })();
    const p = running;
    return p.then((r) => { running = null; onChange(); return r; }, () => {
      running = null;
      log('room looks: room off had a problem');
      onChange();
      return { ok: false, result: 'failed', parts: parts };
    });
  }

  function close() { if (resend) { timers.clearTimeout(resend); resend = null; } }

  return { view: view, setInclude: setInclude, setFav: setFav, apply: apply, power: power, busy: () => !!running, close: close };
}

// The lines ./hub vibes and the mailbox print.
function lines(v) {
  if (!isObj(v) || (!Array.isArray(v.looks) && typeof v.total !== 'number')) return [];
  const inc = isObj(v.include) ? v.include : {};
  const cn = isObj(v.can) ? v.can : {};
  const on = PARTS.filter((p) => inc[p]).map((p) => LABELS[p].name + (cn[p] === false ? ' (not set up)' : ''));
  const favs = Array.isArray(v.favs) ? v.favs.map((id) => { const l = lookById(id); return l ? l.name : id; }) : [];
  const out = ['Whole-room looks: ' + (typeof v.total === 'number' ? v.total : v.looks.length) + ' (./hub vibes looks lists them). They change: ' + (on.length ? on.join(', ') : 'nothing (every part switched off)') + '.',
    'Favourites: ' + (favs.length ? favs.join(', ') : 'none yet') + '.'];
  if (isObj(v.last)) {
    const l = lookById(v.last.id);
    out.push('Last look: ' + (l ? l.name : v.last.id) + ' (' + v.last.result + ').');
  }
  if (v.power === 'on' || v.power === 'off') {
    const n = lookById(v.next);
    out.push('Room switch: ' + v.power + (v.power === 'off' ? '; on puts back ' + (n ? n.name : v.next) : '') + ' (./hub vibes room on|off).');
  }
  return out;
}

// "#ff7800 and #ff8700 at 75% and 50%", "#ff6e0a at 20%".
function kitchenWords(k) {
  const p2 = k.pct2 != null ? k.pct2 : k.pct;
  const p1 = k.pct1 != null ? k.pct1 : k.pct;
  const two = k.kitchen1 && k.kitchen1 !== k.kitchen2;
  if (!two) return k.kitchen2 + ' at ' + (p1 !== p2 ? p2 + '% and ' + p1 : p2) + '%';
  return k.kitchen2 + ' and ' + k.kitchen1 + ' at ' + (p1 !== p2 ? p2 + '% and ' + p1 : p2) + '%';
}

// ./hub vibes looks: one line per look in the catalog.
function catalogLines(v) {
  if (!isObj(v) || !Array.isArray(v.catalog)) return [];
  return v.catalog.map((l) => {
    const p = l.parts || {};
    const k = p.kitchen || {};
    const w = p.wall || {};
    return l.id + ': ' + l.name + (l.preset ? ' (with the ' + l.preset + ' lamp and bars preset)' : '') +
      (w.fx ? (w.kind === 'preset' ? ' (the board\'s saved preset ' + w.fx + ')' : ' (the wall effect ' + w.fx + (w.colors ? ' in the ' + w.colors + ' colors' : '') + ')') : '') +
      '; kitchen ' + kitchenWords(k);
  });
}

module.exports = { FILE, PARTS, POWER_DEFAULT, LABELS, LOOKS, MOOD_LOOKS, FX_LOOKS, PRESET_LOOKS, PRESET_WALL, FX_IDS, LIGHT_LOOKS, SCREEN_LOOKS, NEAR, KITCHEN_PCT, KITCHEN_AMBER, KITCHEN_GOLD, KITCHEN_EMBER, FX_DROP, lookById, lightsIdFor, kitchenPick, catalog, defaults, cleanInclude, cleanFavs, kitchenFromEnv, checkCommand, kitchenColors, kitchenPcts, createRoomLooks, lines, catalogLines };
