/*
 * Tests for dev/vibes-ha.js (Vibes' Now and Everything off in Home Assistant).
 * Run: node dev/vibes-ha-test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const ha = require('./vibes-ha');
const vibes = require('../pi/vibes');

let passed = 0;
let failed = 0;
let pendingToast = null;
function check(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e)); }
}

check('one REST sensor on GET /api/vibes/now with the existing secret; state on/off from any', () => {
  const y = ha.packageYaml({});
  assert.strictEqual((y.match(/^rest:$/mg) || []).length, 1);
  assert.ok(y.indexOf('  - resource: HUB_BASE/api/vibes/now\n') >= 0);
  assert.ok(y.indexOf('      Authorization: !secret hub_lights_auth\n') >= 0);
  assert.ok(y.indexOf('        unique_id: vibes_now\n') >= 0);
  assert.ok(y.indexOf('value_json.any') >= 0);
  // Undo shows only while the hub holds it (state "undo"), never whenever all is off.
  assert.ok(y.indexOf("'undo' if value_json.undo") >= 0);
  assert.ok(ha.cardYaml ? ha.cardYaml().indexOf('state: "undo"') >= 0 : true);
});

check('the attributes are now()\'s own keys', () => {
  const n = vibes.now({});
  ha.ATTRS.forEach((a) => assert.ok(Object.prototype.hasOwnProperty.call(n, a), a));
});

check('two scripts through the existing rest_command.hub_command, type vibes; no new rest_command', () => {
  const y = ha.packageYaml({});
  assert.ok(!/^rest_command:/m.test(y));
  assert.ok(y.indexOf('  vibes_everything_off:\n') >= 0 && y.indexOf('  vibes_undo:\n') >= 0);
  // 2 scripts + Follow music's three choices (below).
  assert.strictEqual((y.match(/action: rest_command\.hub_command/g) || []).length, 5);
  assert.ok(y.indexOf('          data: {"off": true}') >= 0 && y.indexOf('          data: {"undo": true}') >= 0);
});

check('the card uses stock cards and the package\'s names only', () => {
  const c = ha.cardYaml();
  (c.match(/type: ([a-z-]+)/g) || []).forEach((t) => assert.ok(['type: vertical-stack', 'type: markdown', 'type: horizontal-stack', 'type: button', 'type: conditional', 'type: tile', 'type: select-options'].indexOf(t) >= 0, t));
  assert.ok(c.indexOf('script.vibes_everything_off') >= 0 && c.indexOf('script.vibes_undo') >= 0 && c.indexOf('sensor.vibes_now') >= 0);
});

check('Follow music: select.vibes_follow_music, Off / Room mic / Pi music, the hub\'s "follow" with on and ear; on the card', () => {
  const y = ha.packageYaml({});
  assert.ok(y.indexOf('        unique_id: vibes_follow_music\n') >= 0);
  assert.ok(y.indexOf("options: \"{{ ['Off', 'Room mic', 'Pi music'] }}\"") >= 0);
  assert.ok(y.indexOf('data: {"on": true, "ear": "room"}') >= 0 && y.indexOf('data: {"on": true, "ear": "pi"}') >= 0 && y.indexOf('data: {"on": false}') >= 0);
  assert.strictEqual((y.match(/type: follow$/mg) || []).length, 3);
  assert.ok(/state_attr\('sensor\.vibes_now', 'ear'\) == 'room'/.test(y));
  assert.ok(ha.cardYaml().indexOf('entity: select.vibes_follow_music') >= 0);
});

check('no address, token, entity id or IP in what it writes', () => {
  const t = ha.packageYaml({}) + ha.cardYaml();
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|light\.|switch\.|Bearer/.test(t));
});

check('--out writes all six files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibes-ha-'));
  cp.execFileSync(process.execPath, [path.join(__dirname, 'vibes-ha.js'), '--out', dir]);
  assert.ok(fs.existsSync(path.join(dir, ha.FILE)) && fs.existsSync(path.join(dir, ha.CARD)));
  assert.ok(fs.existsSync(path.join(dir, ha.PARTS_FILE)) && fs.existsSync(path.join(dir, ha.PARTS_CARD)));
  assert.ok(fs.existsSync(path.join(dir, ha.ROOM_FILE)) && fs.existsSync(path.join(dir, ha.ROOM_CARD)));
  fs.rmSync(dir, { recursive: true, force: true });
});

check('every sensor a file names is one a package makes: Home Assistant ids a REST sensor from its name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibes-ha-'));
  cp.execFileSync(process.execPath, [path.join(__dirname, 'vibes-ha.js'), '--out', dir]);
  const files = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  // A REST sensor's entity id is its name, lower case, every run of other characters one underscore.
  const made = {};
  files.forEach((y) => {
    // REST sensors (under rest:, 4 spaces) and template sensors (under template:, 2 spaces).
    const re = /^ {2,4}(?:- )?sensor:\n((?: {6}.*\n|\s*\n)*)/gm;
    let m;
    while ((m = re.exec(y))) {
      (m[1].match(/^ {6}- name: "([^"]+)"$/gm) || []).forEach((l) => {
        const name = /"([^"]+)"/.exec(l)[1];
        made['sensor.' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = true;
      });
    }
  });
  assert.deepStrictEqual(Object.keys(made).sort(), ['sensor.vibes_favourite_1', 'sensor.vibes_favourite_2', 'sensor.vibes_favourite_3', 'sensor.vibes_favourite_4', 'sensor.vibes_now', 'sensor.vibes_parts', 'sensor.vibes_room']);
  const used = {};
  files.forEach((y) => (y.match(/sensor\.[a-z0-9_]+/g) || []).forEach((id) => { used[id] = true; }));
  Object.keys(used).forEach((id) => assert.ok(made[id], id + ' is named but no package makes it'));
});

check('parts package: sensor.vibes_parts and three template lights (floor lamp, Bar 1, Bar 2) calling hub_command with type part', () => {
  const y = ha.partsPackageYaml({});
  assert.ok(y.indexOf('  - resource: HUB_BASE/api/lights/part\n') >= 0);
  assert.strictEqual((y.match(/!secret hub_lights_auth/g) || []).length, 1);
  assert.ok(!/^rest_command:/m.test(y), 'no new rest_command');
  ['vibes_floor_lamp', 'vibes_bar_1', 'vibes_bar_2'].forEach((id) => assert.ok(y.indexOf('        unique_id: ' + id + '\n') >= 0, id));
  // Four calls per light (on, off, level, color), each followed by a fresh read.
  assert.strictEqual((y.match(/action: rest_command\.hub_command/g) || []).length, 12);
  assert.strictEqual((y.match(/entity_id: sensor\.vibes_parts/g) || []).length, 12);
  assert.ok(y.indexOf('data: {"part": "bar1", "on": false}') >= 0);
  // set_level gets brightness (0-255), not brightness_pct.
  assert.ok(y.indexOf('data: {"part": "bar2", "level": "{{ [1, ((brightness | int(0)) / 2.55) | round(0) | int] | max }}"}') >= 0);
  assert.ok(y.indexOf('brightness_pct') < 0);
  // The hub's own check takes what these send.
  const parts = require('../pi/lights/parts');
  assert.deepStrictEqual(parts.checkChange({ part: 'bar2', level: '40' }).level, 40);
  assert.deepStrictEqual(parts.checkChange({ part: 'lamp', color: '#2a2cff' }).color, [42, 44, 255]);
  // Items read by index: the order the hub sends them in.
  assert.deepStrictEqual(ha.PARTS.map((p) => p.id), parts.IDS);
});

check('parts card: stock tile cards for the three lights; nothing private in either file', () => {
  const c = ha.partsCardYaml();
  (c.match(/type: ([a-z-]+)/g) || []).forEach((t) => assert.ok(['type: grid', 'type: tile', 'type: light-brightness'].indexOf(t) >= 0, t));
  ['light.vibes_floor_lamp', 'light.vibes_bar_1', 'light.vibes_bar_2'].forEach((e) => assert.ok(c.indexOf('entity: ' + e) >= 0, e));
  const t = ha.partsPackageYaml({}) + c;
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|switch\.|Bearer/.test(t));
});

check('whole room package: sensor.vibes_room, script.vibes_night_light and the hub\'s four switches, all through hub_command type roomlook', () => {
  const y = ha.roomPackageYaml({});
  assert.ok(y.indexOf('  - resource: HUB_BASE/api/vibes/looks\n') >= 0);
  assert.strictEqual((y.match(/!secret hub_lights_auth/g) || []).length, 1);
  assert.ok(!/^rest_command:/m.test(y), 'no new rest_command');
  assert.ok(y.indexOf('  vibes_night_light:\n') >= 0);
  ['wall', 'lamp', 'bars', 'kitchen'].forEach((p) => {
    assert.ok(y.indexOf('        unique_id: vibes_room_' + p + '\n') >= 0, p);
    assert.ok(y.indexOf('data: {"part": "' + p + '", "on": true}') >= 0 && y.indexOf('data: {"part": "' + p + '", "on": false}') >= 0, p);
  });
  // One script per look in the catalog (from pi/roomlooks.js), the favourite script, plus on and off per switch (four parts and the Room switch), each followed by a fresh read.
  const rl0 = require('../pi/roomlooks');
  const n = rl0.LOOKS.length + 1 + ha.FAV_SLOTS + 10;
  // The Room switch (Ian 12-10): off = every part off, on = the last look back; its state from the sensor's power attribute.
  assert.ok(y.indexOf('        unique_id: vibes_room_power\n') >= 0);
  assert.ok(y.indexOf('data: {"power": true}') >= 0 && y.indexOf('data: {"power": false}') >= 0);
  assert.ok(y.indexOf("state: \"{{ state_attr('sensor.vibes_room', 'power') == 'on' }}\"") >= 0);
  assert.deepStrictEqual(rl0.checkCommand({ power: 'false' }), { power: false });
  // Favourites: an attribute (not the list of looks: too big for the recorder) and a script with the look as a field.
  assert.ok(y.indexOf('        json_attributes: [favs, favNames, parts, include, can, last, power, next]\n') >= 0);
  assert.ok(y.indexOf('  vibes_favourite:\n') >= 0 && y.indexOf('data: {"fav": "{{ look }}", "on": "{{ \'true\' if (favourite | default(true)) else \'false\' }}"}') >= 0);
  rl0.LOOKS.forEach((l) => assert.ok(y.indexOf('                value: ' + l.id + '\n') >= 0, 'favourite option ' + l.id));
  assert.deepStrictEqual(rl0.checkCommand({ fav: 'chill', on: 'true' }), { fav: 'chill', on: true });
  assert.strictEqual(rl0.LOOKS.length, 64);
  // HA reads `{}` as an empty selector and rejects the script; a bare `boolean:` (null) is the boolean selector.
  assert.ok(!/^\s*boolean: \{\}\s*$/m.test(y), 'no boolean: {} selector');
  assert.ok(y.indexOf('        selector:\n          boolean:\n') >= 0);
  // The Candle effect is no longer a look (Ian 12-08): no script for it.
  assert.strictEqual(y.indexOf('  vibes_candle:\n'), -1);
  // The Pi-drawn Candle flicker and Breathe moods are looks (12-08).
  assert.ok(y.indexOf('  vibes_candle_flicker:\n') >= 0 && y.indexOf('  vibes_breathe:\n') >= 0);
  assert.ok(y.indexOf('  vibes_aurora_curtains:\n    alias: "Vibes: Aurora curtains (whole room)"\n    icon: mdi:weather-night\n') >= 0);
  assert.ok(y.indexOf('data: {"look": "lake-2"}') >= 0);
  assert.strictEqual((y.match(/action: rest_command\.hub_command/g) || []).length, n);
  assert.strictEqual((y.match(/entity_id: sensor\.vibes_room/g) || []).length, n);
  assert.strictEqual((y.match(/type: roomlook/g) || []).length, n);
  rl0.LOOKS.forEach((l) => {
    const key = 'vibes_' + l.id.replace(/-/g, '_');
    assert.strictEqual((y.match(new RegExp('^  ' + key + ':$', 'gm')) || []).length, 1, key);
    assert.ok(y.indexOf('data: {"look": "' + l.id + '"}') >= 0, l.id);
    assert.deepStrictEqual(rl0.checkCommand({ look: l.id }), { look: l.id });
  });
  assert.ok(y.indexOf('  vibes_rainforest:\n    alias: "Vibes: Rainforest (whole room)"\n    icon: mdi:forest\n') >= 0);
  // Script ids never clash with the hub's other Vibes scripts.
  ['vibes_everything_off', 'vibes_undo'].forEach((k) => assert.ok(!rl0.LOOKS.some((l) => 'vibes_' + l.id.replace(/-/g, '_') === k), k));
  // The hub's own check takes what these send.
  const rl = require('../pi/roomlooks');
  assert.deepStrictEqual(rl.checkCommand(JSON.parse('{"look": "night-light"}')), { look: 'night-light' });
  assert.deepStrictEqual(rl.checkCommand(JSON.parse('{"part": "kitchen", "on": false}')), { part: 'kitchen', on: false });
  // It says it replaces Home Assistant's own room_looks.yaml.
  assert.ok(/replaces[\s\S]*room_looks\.yaml/.test(y));
});

check('whole room card: stock cards, the script and the four switches; nothing private in either file', () => {
  const c = ha.roomCardYaml();
  (c.match(/type: ([a-z-]+)/g) || []).forEach((t) => assert.ok(['type: vertical-stack', 'type: button', 'type: grid', 'type: tile', 'type: heading'].indexOf(t) >= 0, t));
  assert.ok(c.indexOf('perform_action: script.vibes_night_light') >= 0);
  require('../pi/roomlooks').LOOKS.forEach((l) => assert.ok(c.indexOf('perform_action: script.vibes_' + l.id.replace(/-/g, '_') + '\n') >= 0, l.id));
  ['wall', 'lamp', 'bars', 'kitchen'].forEach((p) => assert.ok(c.indexOf('entity: switch.vibes_room_' + p) >= 0, p));
  // The Room switch comes first, before any look.
  assert.ok(c.indexOf('entity: switch.vibes_room_power') >= 0 && c.indexOf('entity: switch.vibes_room_power') < c.indexOf('type: button'));
  // The looks in colour groups under stock heading cards (Ian 12-10); every look once.
  const all = require('../pi/roomlooks').LOOKS;
  const groups = ha.colourGroups();
  assert.deepStrictEqual(groups.map((g) => g.name), ['Warm whites and ambers', 'Reds and pinks', 'Greens and teals', 'Blues and purples', 'Moves with music']);
  const ids = [].concat.apply([], groups.map((g) => g.looks.map((l) => l.id)));
  assert.deepStrictEqual(ids.slice().sort(), all.map((l) => l.id).sort());
  const where = (id) => groups.find((g) => g.looks.some((l) => l.id === id)).id;
  [['warm-glow', 'warm'], ['night-light', 'warm'], ['rose-glow', 'red'], ['christmas', 'red'], ['rainforest', 'green'], ['teal-amber', 'green'],
    ['moonlight', 'blue'], ['lavender-dusk', 'blue'], ['menorah', 'blue'], ['gravimeter', 'music']].forEach((x) => assert.strictEqual(where(x[0]), x[1], x[0]));
  groups.forEach((g) => assert.ok(c.indexOf('    heading: "' + g.name + '"\n') >= 0, g.name));
  assert.strictEqual((c.match(/^        name: "/gm) || []).length, all.length);
  const t = ha.roomPackageYaml({}) + c;
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|light\.|Bearer/.test(t));
});

check('favourite slots: four sensors from favNames and four scripts that run the nth favourite, nothing when empty', () => {
  const y = ha.roomPackageYaml({});
  assert.strictEqual(ha.FAV_SLOTS, 4);
  for (let n = 1; n <= 4; n++) {
    assert.ok(y.indexOf('  vibes_favourite_slot_' + n + ':\n') >= 0, 'script ' + n);
    assert.ok(y.indexOf("look: \"{{ (state_attr('sensor.vibes_room', 'favs') or [])[" + (n - 1) + "] | default('') }}\"") >= 0, 'look ' + n);
    assert.ok(y.indexOf('        unique_id: vibes_favourite_' + n + '\n') >= 0, 'sensor ' + n);
  }
  assert.strictEqual((y.match(/value_template: "\{\{ look != '' \}\}"/g) || []).length, 4);
  // The hub sends the names the slot sensors read.
  assert.ok(/json_attributes: \[favs, favNames,/.test(y));
  assert.deepStrictEqual(require('../pi/roomlooks').checkCommand({ look: 'chill' }), { look: 'chill' });
});

check('toYaml: nested lists and maps, strings always quoted', () => {
  assert.strictEqual(ha.toYaml({ a: 1, b: 'x: "y"', c: [{ d: true, e: [1, 'z'] }], f: [] }),
    'a: 1\nb: "x: \\"y\\""\nc:\n  - d: true\n    e:\n      - 1\n      - "z"\nf: []');
});

['en', 'es'].forEach((lang) => check('Vibes dashboard (' + lang + '): every look once, only what the packages make, stock cards plus the look cards, hub paths only', () => {
  const y = ha.dashboardYaml(lang);
  const rl = require('../pi/roomlooks');
  // Every look once, in the one looks card (it sorts them by colour or A to Z itself).
  rl.LOOKS.forEach((l) => assert.strictEqual((y.match(new RegExp('script: "vibes_' + l.id.replace(/-/g, '_') + '"\\n', 'g')) || []).length, 1, l.id));
  const d = ha.dashboardData(lang);
  assert.deepStrictEqual(d.views.map((v) => v.path), ['looks', 'lamp-and-bars', 'follow-music']);
  assert.ok(y.indexOf('entity: "select.vibes_follow_music"') >= 0);
  const lc = d.views[0].sections[2].cards[0];
  const nm = {};
  lc.looks.forEach((l) => { nm[l.id] = l.name; });
  assert.strictEqual(lc.az.length, rl.LOOKS.length);
  lc.az.forEach((id, i) => { if (i) assert.ok(nm[lc.az[i - 1]].localeCompare(nm[id], lang, { sensitivity: 'base' }) <= 0, nm[lc.az[i - 1]] + ' before ' + nm[id]); });
  // Names in the dashboard's language.
  rl.LOOKS.forEach((l) => assert.ok(y.indexOf('name: ' + JSON.stringify(lang === 'es' ? l.es : l.name) + '\n') >= 0, l.id + ' name'));
  // Everything it names is made by the generated packages.
  const pk = ha.packageYaml({}) + ha.partsPackageYaml({}) + ha.roomPackageYaml({});
  const made = {};
  (pk.match(/^ {2}([a-z0-9_]+):$/gm) || []).forEach((k) => { made['script.' + k.trim().slice(0, -1)] = true; });
  (pk.match(/unique_id: ([a-z0-9_]+)/g) || []).forEach((u) => { const id = u.split(' ')[1]; ['sensor.', 'switch.', 'light.', 'select.'].forEach((d) => { made[d + id] = true; }); });
  const used = {};
  (y.match(/\b(?:script|sensor|switch|light|select)\.[a-z0-9_]+/g) || []).forEach((e) => { used[e] = true; });
  (y.match(/script: "[a-z0-9_]+"/g) || []).forEach((e) => { used['script.' + /"(.+)"/.exec(e)[1]] = true; });
  Object.keys(used).forEach((e) => assert.ok(made[e], e + ' is used but no package makes it'));
  ['switch.vibes_room_power', 'script.vibes_everything_off', 'script.vibes_undo', 'light.vibes_bar_2', 'sensor.vibes_favourite_4'].forEach((e) => assert.ok(used[e], e));
  // Sync E: never a Govee scene, a shell command or a device straight.
  assert.ok(!/scene\.|shell_command|govee|light\.turn_on|rest_command/i.test(y.replace(/^#.*$/gm, '')));
  // Stock cards, plus the looks card of vibes-look-card.js.
  (y.match(/^\s+(?:- )?type: "([a-z:-]+)"$/gm) || []).forEach((t) => {
    const k = /"([a-z:-]+)"/.exec(t)[1];
    assert.ok(['sections', 'grid', 'heading', 'markdown', 'button', 'tile', 'toggle', 'light-brightness', 'select-options', 'custom:vibes-looks-card'].indexOf(k) >= 0, k);
  });
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|Bearer|!secret/.test(y));
  // The colour groups as headings, in the dashboard's language.
  ha.colourGroups().forEach((g) => assert.ok(y.indexOf('heading: ' + JSON.stringify(ha.word({ warm: 'warm', red: 'red', green: 'green', blue: 'blue', music: 'movesMusic' }[g.id], lang)) + '\n') >= 0, g.id));
}));

['en', 'es'].forEach((lang) => check('look colours and sort (' + lang + '): one looks card; every look has its catalog colour and swatches; groups and A to Z hold every look once', () => {
  const rl = require('../pi/roomlooks');
  const sw = {};
  rl.SCREEN_LOOKS.forEach((l) => { sw[l.id] = l; });
  const d = ha.dashboardData(lang);
  const cards = [].concat.apply([], d.views.map((v) => [].concat.apply([], v.sections.map((s) => s.cards)))).filter((c) => /^custom:/.test(c.type));
  assert.strictEqual(cards.length, 1);
  const lc = cards[0];
  assert.strictEqual(lc.type, 'custom:vibes-looks-card');
  assert.deepStrictEqual([lc.label, lc.icons, lc.colours, lc.sortLabel, lc.byColour, lc.azLabel],
    ['lookStyle', 'icons', 'colours', 'sort', 'byColour', 'az'].map((k) => ha.word(k, lang)));
  assert.strictEqual(lc.looks.length, rl.LOOKS.length);
  const all = rl.LOOKS.map((l) => l.id).sort();
  assert.deepStrictEqual(lc.az.slice().sort(), all);
  assert.deepStrictEqual([].concat.apply([], lc.groups.map((g) => g.ids)).sort(), all);
  lc.looks.forEach((c) => {
    const l = sw[c.id];
    assert.ok(l, c.id);
    assert.strictEqual(c.script, 'vibes_' + c.id.replace(/-/g, '_'));
    assert.strictEqual(c.color, l.color, c.id);
    assert.deepStrictEqual(c.colors, l.sw.slice(0, 4), c.id);
    assert.ok(/^mdi:[a-z0-9-]+$/.test(c.icon), c.id + ' icon');
    c.colors.concat(c.color).forEach((h) => assert.ok(/^#[0-9a-f]{6}$/i.test(h), c.id + ' ' + h));
  });
  // The colour comes from the look, never the icon: a look given another icon keeps its colour.
  const first = rl.LOOKS[0];
  const was = first.icon;
  first.icon = 'mdi:help-circle';
  try {
    const moved = ha.dashboardData(lang).views[0].sections[2].cards[0].looks.find((c) => c.id === first.id);
    assert.strictEqual(moved.icon, 'mdi:help-circle');
    assert.strictEqual(moved.color, sw[first.id].color);
    assert.deepStrictEqual(moved.colors, sw[first.id].sw.slice(0, 4));
  } finally { first.icon = was; }
  assert.deepStrictEqual(ha.lookColours('no-such-look'), { color: '#ffa957', colors: ['#ffa957'] });
}));

check('vibes-look-card.js: one card; Icons / Colours and By colour / A to Z kept per device; runs the look\'s script; nothing private', () => {
  const src = fs.readFileSync(path.join(__dirname, ha.LOOK_CARD), 'utf8');
  new (require('vm').Script)(src);
  assert.ok(src.indexOf("customElements.define('vibes-looks-card'") >= 0);
  assert.ok(src.indexOf('localStorage') >= 0);
  assert.ok(src.indexOf("callService('script', script, {})") >= 0);
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|Bearer|token/i.test(src));
  // Runs in a page: define it with a tiny fake browser, drive both switches and tap a look.
  const defs = {};
  const store = {};
  const listeners = {};
  const box = {
    HTMLElement: class {
      setAttribute(k, v) { this.attrs = this.attrs || {}; this.attrs[k] = v; }
      attachShadow() {
        const h = {};
        this.shadowRoot = { set innerHTML(x) { this.html = x; }, get innerHTML() { return this.html; }, h: h,
          addEventListener: (t, f) => { h[t] = f; }, querySelector: () => null };
        return this.shadowRoot;
      }
    },
    customElements: { get: (n) => defs[n], define: (n, c) => { defs[n] = c; } },
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    window: null
  };
  box.window = { localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } }, addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); }, removeEventListener: () => {}, dispatchEvent: (e) => { (listeners[e.type] || []).forEach((f) => f(e)); } };
  require('vm').runInNewContext(src, box);
  const C = defs['vibes-looks-card'];
  const cfg = {
    label: 'Mostrar ambientes como', icons: 'Iconos', colours: 'Colores', sortLabel: 'Ordenar', byColour: 'Por color', azLabel: 'De la A a la Z',
    looks: [
      { id: 'night', script: 'vibes_night', name: 'Ni<ght', icon: 'mdi:lightbulb-night', color: '#ff6a14', colors: ['#ff6a14', '#ff8700'] },
      { id: 'rain', script: 'vibes_rain', name: 'Rainforest', icon: 'mdi:forest', color: '#2fbf8f', colors: [] }
    ],
    groups: [{ heading: 'Warm', ids: ['night'] }, { heading: 'Greens', ids: ['rain'] }],
    az: ['rain', 'night']
  };
  const card = new C();
  card.setConfig(cfg);
  card.connectedCallback();
  const html = () => card.shadowRoot.innerHTML;
  const order = () => (html().match(/data-script="([a-z_]+)"/g) || []).map((m) => /"(.+)"/.exec(m)[1]);
  // Default: icons, by colour, with the group headings; names escaped; colour band from the catalog.
  assert.strictEqual(card.attrs['data-style'], 'icons');
  assert.deepStrictEqual(order(), ['vibes_night', 'vibes_rain']);
  assert.ok(html().indexOf('>Warm<') >= 0 && html().indexOf('>Greens<') >= 0);
  assert.ok(html().indexOf('Ni&lt;ght') >= 0 && html().indexOf('linear-gradient(90deg, #ff6a14, #ff8700)') >= 0 && html().indexOf('linear-gradient(90deg, #2fbf8f, #2fbf8f)') >= 0);
  assert.ok(html().indexOf('Ordenar') >= 0 && html().indexOf('De la A a la Z') >= 0 && html().indexOf('Colores') >= 0);
  const btn = (attrs) => ({ closest: () => ({ getAttribute: (k) => attrs[k] }) });
  const click = (attrs) => card.shadowRoot.h.click({ target: btn(attrs) });
  // The sort switch: A to Z drops the headings and reorders; By colour brings them back.
  click({ 'data-row': 'sort', 'data-v': 'az' });
  assert.strictEqual(store.vibesLookSort, 'az');
  assert.deepStrictEqual(order(), ['vibes_rain', 'vibes_night']);
  assert.ok(html().indexOf('>Warm<') < 0);
  assert.ok(/data-row="sort" data-v="az" aria-pressed="true"/.test(html()) && /data-row="sort" data-v="colour" aria-pressed="false"/.test(html()));
  click({ 'data-row': 'sort', 'data-v': 'colour' });
  assert.strictEqual(store.vibesLookSort, 'colour');
  assert.deepStrictEqual(order(), ['vibes_night', 'vibes_rain']);
  // The Icons / Colours switch is separate, and sorting leaves it alone.
  click({ 'data-row': 'style', 'data-v': 'colours' });
  assert.strictEqual(store.vibesLookStyle, 'colours');
  assert.strictEqual(card.attrs['data-style'], 'colours');
  assert.strictEqual(store.vibesLookSort, 'colour');
  // Another card on the page follows the change (the phone and the tablet each keep their own).
  const other = new C();
  other.setConfig(cfg);
  other.connectedCallback();
  click({ 'data-row': 'sort', 'data-v': 'az' });
  assert.deepStrictEqual((other.shadowRoot.innerHTML.match(/data-script="([a-z_]+)"/g) || []).length, 2);
  assert.ok(other.shadowRoot.innerHTML.indexOf('>Warm<') < 0);
  // Tapping a look runs its script; a refusal becomes a toast.
  const calls = [];
  card.hass = { callService: (d, s, x) => { calls.push([d, s, x]); return Promise.reject(new Error('no')); } };
  const toasts = [];
  card.dispatchEvent = (e) => toasts.push(e.detail);
  click({ 'data-script': 'vibes_night' });
  pendingToast = Promise.resolve().then(() => Promise.resolve()).then(() => assert.strictEqual(toasts[0] && toasts[0].message, 'no'));
  {
    // Storage that refuses writes: the choice still holds until reload.
    box.window.localStorage.setItem = () => { throw new Error('full'); };
    click({ 'data-row': 'sort', 'data-v': 'colour' });
    assert.deepStrictEqual(order(), ['vibes_night', 'vibes_rain']);
    click({ 'data-row': 'sort', 'data-v': 'az' });
    assert.deepStrictEqual(order(), ['vibes_rain', 'vibes_night']);
  assert.strictEqual(JSON.stringify(calls), JSON.stringify([['script', 'vibes_night', {}]]));
  // A held Enter does not run a look again.
  let stopped = false;
  card.shadowRoot.h.keydown({ repeat: true, key: 'Enter', preventDefault: () => { stopped = true; } });
  assert.ok(stopped);
  // Set up again (the editor does): the new list replaces the old; no looks is an error; the card picker works.
  assert.throws(() => new C().setConfig({}));
  new C().setConfig(C.getStubConfig());
  card.disconnectedCallback();
  }
});

check('Spanish dashboard: the hub\'s own Spanish from app/i18n.js; no English words left on its cards', () => {
  const es = ha.dashboardYaml('es');
  assert.strictEqual(ha.word('allOff', 'es'), 'Apagar todo');
  assert.strictEqual(ha.word('room', 'es'), 'Sala');
  assert.strictEqual(ha.word('follow', 'es'), 'Seguir la música');
  Object.keys(ha.WORDS).forEach((k) => assert.ok(ha.word(k, 'es'), k));
  ['"Everything off"', '"Undo"', '"Room"', '"Looks"', '"Favourites"', 'Floor lamp and bars', 'Not in use', '"Wall"', '"Kitchen"'].forEach((w) => assert.strictEqual(es.replace(/^#.*$/gm, '').indexOf(w), -1, w));
  assert.ok(es.indexOf('title: "Vibras"') >= 0);
});

check('--out writes the two dashboards and the look card', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibes-ha-'));
  cp.execFileSync(process.execPath, [path.join(__dirname, 'vibes-ha.js'), '--out', dir]);
  assert.ok(fs.existsSync(path.join(dir, ha.DASH)) && fs.existsSync(path.join(dir, ha.DASH_ES)));
  assert.strictEqual(fs.readFileSync(path.join(dir, ha.LOOK_CARD), 'utf8'), fs.readFileSync(path.join(__dirname, ha.LOOK_CARD), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
});

check('a refused call shows the hub\'s reason as a notification; the next call that works takes it away', () => {
  const y = ha.roomPackageYaml({});
  const calls = (y.match(/action: rest_command\.hub_command/g) || []).length;
  assert.strictEqual((y.match(/response_variable: hub\n/g) || []).length, calls);
  assert.strictEqual((y.match(/action: persistent_notification\.create/g) || []).length, calls);
  assert.strictEqual((y.match(/action: persistent_notification\.dismiss/g) || []).length, calls);
  // Refused (4xx), every part failed or busy (200 with ok false or result busy), or no answer at all.
  assert.ok(y.indexOf("value_template: \"{{ hub is not defined or (hub.status | int(0)) >= 400 or (hub.content is mapping and (hub.content.ok == false or hub.content.result == 'busy')) }}\"") >= 0);
  assert.strictEqual((y.match(/continue_on_error: true\n/g) || []).length, calls);
  assert.ok(y.indexOf("hub.content.error if hub.content is mapping and hub.content.error") >= 0);
  assert.ok(y.indexOf("'No light answered.' if hub.content is mapping and hub.content.result == 'failed'") >= 0);
  // The look scripts keep their order: the call, the check, then a fresh read.
  assert.ok(/  vibes_octane:\n(?:.*\n){4}      - action: rest_command\.hub_command\n(?:.*\n){3}        response_variable: hub\n        continue_on_error: true\n      - if:\n/.test(y));
});

// The refusal toast arrives a tick later.
Promise.resolve(pendingToast).then(() => { if (pendingToast) { passed++; console.log('ok   a refused look tap shows the hub\'s reason as a toast'); } }, (e) => { failed++; console.log('FAIL toast: ' + e.message); }).then(() => {
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
