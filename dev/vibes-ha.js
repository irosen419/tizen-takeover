#!/usr/bin/env node
'use strict';
/*
 * Vibes' Now and Everything off for Home Assistant (Vibes build PR 2): writes
 *   vibes-package.yaml  sensor.vibes_now (GET /api/vibes/now every SCAN s) and
 *                       script.vibes_everything_off / script.vibes_undo, which
 *                       call the existing rest_command.hub_command with
 *                       { "type": "vibes", "data": { "off": true } } or { "undo": true }
 *   vibes-card.yaml     one dashboard card: the Now line and the two buttons, to
 *                       paste at the top of a dashboard (the generated Vibes
 *                       dashboard of build PR 8 will start with it)
 *   vibes-parts-package.yaml  the Vibes parts (per-bar control): sensor.vibes_parts
 *                       (GET /api/lights/part) and three template lights,
 *                       light.vibes_floor_lamp, light.vibes_bar_1 (left) and
 *                       light.vibes_bar_2 (right): on, off, color and brightness,
 *                       each calling rest_command.hub_command with type "part"
 *   vibes-parts-card.yaml     three stock tile cards for those lights
 *   vibes-room-package.yaml   the whole-room looks (pi/roomlooks.js): sensor.vibes_room
 *                       (GET /api/vibes/looks), one script per look in the Looks
 *                       catalog, script.vibes_<id> (script.vibes_night_light,
 *                       script.vibes_rainforest, ...: the look on every part
 *                       switched on), generated from the catalog, and four template switches,
 *                       switch.vibes_room_wall, _lamp, _bars, _kitchen, which are the
 *                       hub's own (the TV, phone and Home Assistant share them); each
 *                       calls rest_command.hub_command with type "roomlook".
 *                       It replaces Home Assistant's own room_looks.yaml (its
 *                       input_boolean.room_look_include_* and script.room_night_light).
 *   vibes-room-card.yaml      a button per look (a grid) and the four switches
 *                       The room package also has four favourite slots for the phone widget:
 *                       sensor.vibes_favourite_1..4 (the nth starred look: id, name, es, from
 *                       the hub's favNames) and script.vibes_favourite_slot_1..4 (sets it).
 *   vibes-dashboard.yaml, vibes-dashboard-es.yaml
 *                       the whole Vibes dashboard (English, Spanish), generated from the
 *                       catalog: Looks (Now, Everything off, Room switch, what a look
 *                       changes, favourites, every look in colour groups) and Lamp and bars.
 *                       Every control calls the hub, never a Govee scene or a light
 *                       straight (sync fix E). Spanish comes from app/i18n.js.
 *   vibes-look-card.js  copied from dev/: the look cards (icon in the look's colour, or
 *                       its colour band) and the Icons / Colours switch (per device).
 *
 *   node dev/vibes-ha.js --out <dir>
 *
 * sensor.vibes_now: state "on" while anything Everything off would end is on,
 * "undo" while Undo is open (15 s), else "off"; attributes wall, lamps, room, sound, follow, undo (pi/vibes.js now()).
 * Holds no entity id, address or token: HUB_BASE is the address the Home Hub
 * package already uses (the Pi helper fills it), the token the existing
 * !secret hub_lights_auth, as in dev/room-ha.js. Installing it needs Ian's OK.
 * Tests: node dev/vibes-ha-test.js
 */
const fs = require('fs');
const path = require('path');

const SCAN = 10;
const FILE = 'vibes-package.yaml';
const CARD = 'vibes-card.yaml';
const PARTS_FILE = 'vibes-parts-package.yaml';
const PARTS_CARD = 'vibes-parts-card.yaml';
const ROOM_FILE = 'vibes-room-package.yaml';
const ROOM_CARD = 'vibes-room-card.yaml';
const DASH = 'vibes-dashboard.yaml';
const DASH_ES = 'vibes-dashboard-es.yaml';
const roomLooks = require('../pi/roomlooks');
const ROOM_ICONS = { wall: 'mdi:wall-sconce-flat', lamp: 'mdi:floor-lamp', bars: 'mdi:led-strip-variant', kitchen: 'mdi:silverware-fork-knife' };
// Order matches GET /api/lights/part items (pi/lights/parts.js IDS).
const PARTS = [
  { id: 'lamp', name: 'Vibes Floor lamp', entity: 'vibes_floor_lamp', icon: 'mdi:floor-lamp' },
  { id: 'bar1', name: 'Vibes Bar 1', entity: 'vibes_bar_1', icon: 'mdi:led-strip-variant' },
  { id: 'bar2', name: 'Vibes Bar 2', entity: 'vibes_bar_2', icon: 'mdi:led-strip-variant' }
];
const COMMAND = 'rest_command.hub_command';
const FAV_SLOTS = 4;   // favourite slots for the phone widget: script.vibes_favourite_slot_1 to 4
const ATTRS = ['wall', 'lamps', 'room', 'sound', 'follow', 'ear', 'undo'];
// Follow music (step 6): Home Assistant's three-way select, the same switch as the hub's.
const FOLLOW_OPTIONS = [
  { name: 'Off', data: '{"on": false}' },
  { name: 'Room mic', data: '{"on": true, "ear": "room"}' },
  { name: 'Pi music', data: '{"on": true, "ear": "pi"}' }
];

function head(lines) { return lines.map((l) => ('# ' + l).replace(/\s+$/, '')).join('\n'); }

function packageYaml(opt) {
  const scan = (opt && opt.scanInterval) || SCAN;
  return [
    head([
      'Vibes Now and Everything off package (Vibes build PR 2). Generated by dev/vibes-ha.js.',
      'Adds sensor.vibes_now ("Vibes now"), read every ' + scan + ' s from the hub\'s GET /api/vibes/now:',
      'state "on" while anything Everything off would end is on, "undo" while Undo is open, else "off"; attributes',
      ATTRS.join(', ') + ' (each part as the TV shows it, with English and Spanish names).',
      'script.vibes_everything_off: the wall, floor lamp, bars, every Vibes room light (real lights only, never a plug such as Grow Lights',
      'or the humidifier), a mood\'s sound and Follow music off; never Spotify. script.vibes_undo puts it back',
      'within 15 seconds. Both call the existing rest_command.hub_command with type "vibes":',
      'no new rest_command.',
      'select.vibes_follow_music ("Vibes Follow music"): Off, Room mic or Pi music, the same',
      'switch as the hub\'s Follow music (type "follow" with {"on", "ear"}); Room mic = the lamp',
      'and bars in Govee\'s own music mode and the wall\'s effect on the board\'s mic.',
      'HUB_BASE: the same address the Home Hub package already uses (scheme, host and port',
      'only). Authorization is the existing secret hub_lights_auth.',
      'Install: copy into the packages folder (Ian\'s OK first), check the configuration,',
      'reload YAML (or restart if a new include line was needed). Undo: remove this file,',
      'reload or restart.'
    ]),
    'rest:',
    '  - resource: HUB_BASE/api/vibes/now',
    '    scan_interval: ' + scan,
    '    timeout: 4',
    '    headers:',
    '      Authorization: !secret hub_lights_auth',
    '    sensor:',
    '      - name: "Vibes now"',
    '        unique_id: vibes_now',
    '        icon: mdi:lightbulb-group-outline',
    '        value_template: "{{ \'on\' if value_json.any else (\'undo\' if value_json.undo else \'off\') }}"',
    '        json_attributes: [' + ATTRS.join(', ') + ']',
    '',
    'script:',
    '  vibes_everything_off:',
    '    alias: "Vibes: Everything off"',
    '    icon: mdi:power',
    '    mode: single',
    '    sequence:',
    '      - action: ' + COMMAND,
    '        data:',
    '          type: vibes',
    '          data: {"off": true}',
    '      - action: homeassistant.update_entity',
    '        target:',
    '          entity_id: sensor.vibes_now',
    '  vibes_undo:',
    '    alias: "Vibes: Undo Everything off"',
    '    icon: mdi:undo',
    '    mode: single',
    '    sequence:',
    '      - action: ' + COMMAND,
    '        data:',
    '          type: vibes',
    '          data: {"undo": true}',
    '      - action: homeassistant.update_entity',
    '        target:',
    '          entity_id: sensor.vibes_now',
    '',
    'template:',
    '  - select:',
    '      - name: "Vibes Follow music"',
    '        unique_id: vibes_follow_music',
    '        icon: mdi:music-circle-outline',
    '        availability: "{{ has_value(\'sensor.vibes_now\') }}"',
    '        state: "{{ \'Off\' if not state_attr(\'sensor.vibes_now\', \'follow\') else (\'Room mic\' if state_attr(\'sensor.vibes_now\', \'ear\') == \'room\' else \'Pi music\') }}"',
    '        options: "{{ [' + FOLLOW_OPTIONS.map((o) => "\'" + o.name + "\'").join(', ') + '] }}"',
    '        select_option:',
    '          - choose:'
  ].concat(FOLLOW_OPTIONS.slice(1).reduce((out, o) => out.concat([
    '              - conditions: "{{ option == \'' + o.name + '\' }}"',
    '                sequence:',
    '                  - action: ' + COMMAND,
    '                    data:',
    '                      type: follow',
    '                      data: ' + o.data
  ]), []), [
    '            default:',
    '              - action: ' + COMMAND,
    '                data:',
    '                  type: follow',
    '                  data: ' + FOLLOW_OPTIONS[0].data,
    '          - action: homeassistant.update_entity',
    '            target:',
    '              entity_id: sensor.vibes_now',
    ''
  ]).join('\n');
}

// One line per part, from the sensor's attributes (the same words as ./hub vibes).
const NOW_TEMPLATE = [
  "{% set a = states.sensor.vibes_now.attributes if states.sensor.vibes_now else {} %}",
  "{% macro part(p, w) %}{% if p and p.state == 'on' %}**{{ p.name }}**{% else %}{{ w.get(p.state if p else 'none', 'Not known') }}{% endif %}{% endmacro %}",
  "Wall: {{ part(a.wall, {'off': 'Off', 'none': 'Not set up', 'gone': 'Not answering', 'outside': 'Changed outside'}) }}",
  "Floor lamp and bars: {{ part(a.lamps, {'off': 'Off', 'idle': 'Not in use', 'outside': 'Changed outside', 'music': 'Music lights', 'follow': 'Following music', 'waiting': 'Waiting for music'}) }}",
  "Room lights: {{ (a.room or {}).get('on', 0) }} of {{ (a.room or {}).get('of', 0) }} on",
  "Sound: {% set s = a.sound or {} %}{{ s.name if s.get('state') == 'mood' else ('Spotify on Home Hub' if s.get('state') == 'spotify' else 'Quiet') }}",
  "Follow music: {{ 'Off' if not a.follow else ('Room mic' if a.ear == 'room' else 'Pi music') }}"
];

function cardYaml() {
  return [
    head([
      'Vibes Now card (Vibes build PR 2). Generated by dev/vibes-ha.js. Needs vibes-package.yaml.',
      'Paste at the top of a dashboard in raw configuration mode. Stock cards only.'
    ]),
    'type: vertical-stack',
    'cards:',
    '  - type: markdown',
    '    title: Now',
    '    content: >-',
    NOW_TEMPLATE.map((l, i) => '      ' + l + (i > 1 && i < NOW_TEMPLATE.length - 1 ? '<br>' : '')).join('\n'),
    '  - type: horizontal-stack',
    '    cards:',
    '      - type: button',
    '        name: Everything off',
    '        icon: mdi:power',
    '        tap_action:',
    '          action: perform-action',
    '          perform_action: script.vibes_everything_off',
    '      - type: conditional',
    '        conditions:',
    '          - condition: state',
    '            entity: sensor.vibes_now',
    '            state: "undo"',
    '        card:',
    '          type: button',
    '          name: Undo',
    '          icon: mdi:undo',
    '          tap_action:',
    '            action: perform-action',
    '            perform_action: script.vibes_undo',
    '  - type: tile',
    '    entity: select.vibes_follow_music',
    '    name: Follow music',
    '    features:',
    '      - type: select-options',
    ''
  ].join('\n');
}

// One part's call to the hub, then a fresh read of the sensor.
function partCall(id, data) {
  return [
    '          - action: ' + COMMAND,
    '            data:',
    '              type: part',
    '              data: ' + data,
    '          - action: homeassistant.update_entity',
    '            target:',
    '              entity_id: sensor.vibes_parts'
  ];
}

function partsPackageYaml(opt) {
  const scan = (opt && opt.scanInterval) || SCAN;
  const out = [
    head([
      'Vibes parts package (per-bar control). Generated by dev/vibes-ha.js.',
      'Adds sensor.vibes_parts ("Vibes parts"), read every ' + scan + ' s from the hub\'s GET /api/lights/part:',
      'state "on" while the floor lamp and bars are set part by part ("Custom"), else "off";',
      'attributes active, items (lamp, bar1, bar2: on, level, colors) and colors.',
      'Three template lights, each calling the existing rest_command.hub_command with type "part"',
      '(no new rest_command): light.vibes_floor_lamp, light.vibes_bar_1 (the left bar) and',
      'light.vibes_bar_2 (the right bar). On, off, color and brightness. Setting one stops music',
      'lights and pauses Lights follow, as picking a preset does; a light shows off while another',
      'preset is on. The two bars are one Govee device: a bar off is shown dark.',
      'HUB_BASE: the same address the Home Hub package already uses (scheme, host and port',
      'only). Authorization is the existing secret hub_lights_auth.',
      'Install: copy into the packages folder (Ian\'s OK first), check the configuration,',
      'reload YAML (or restart if a new include line was needed). Undo: remove this file,',
      'reload or restart.'
    ]),
    'rest:',
    '  - resource: HUB_BASE/api/lights/part',
    '    scan_interval: ' + scan,
    '    timeout: 4',
    '    headers:',
    '      Authorization: !secret hub_lights_auth',
    '    sensor:',
    '      - name: "Vibes parts"',
    '        unique_id: vibes_parts',
    '        icon: mdi:led-strip-variant',
    '        value_template: "{{ \'on\' if value_json.parts.active else \'off\' }}"',
    '        json_attributes_path: "$.parts"',
    '        json_attributes: [active, items, colors]',
    '',
    'template:',
    '  - light:'
  ];
  PARTS.forEach((p, i) => {
    const item = "(state_attr('sensor.vibes_parts', 'items') or [{}, {}, {}])[" + i + ']';
    out.push(
      '      - name: "' + p.name + '"',
      '        unique_id: ' + p.entity,
      '        icon: ' + p.icon,
      '        availability: "{{ has_value(\'sensor.vibes_parts\') }}"',
      '        state: "{{ ' + item + '.on == true }}"',
      '        level: "{{ ((' + item + '.level | int(40)) * 2.55) | round(0) | int }}"',
      '        rgb: "{% set c = (' + item + '.colors or [[255, 190, 110]])[0] %}({{ c[0] }}, {{ c[1] }}, {{ c[2] }})"',
      '        turn_on:'
    );
    out.push.apply(out, partCall(p.id, '{"part": "' + p.id + '", "on": true}'));
    out.push('        turn_off:');
    out.push.apply(out, partCall(p.id, '{"part": "' + p.id + '", "on": false}'));
    out.push('        set_level:');
    out.push.apply(out, partCall(p.id, '{"part": "' + p.id + '", "level": "{{ [1, ((brightness | int(0)) / 2.55) | round(0) | int] | max }}"}'));
    out.push('        set_rgb:');
    out.push.apply(out, partCall(p.id, '{"part": "' + p.id + '", "color": "{{ \'#%02x%02x%02x\' | format(r | int, g | int, b | int) }}"}'));
  });
  out.push('');
  return out.join('\n');
}

function partsCardYaml() {
  const out = [
    head([
      'Vibes parts card (per-bar control). Generated by dev/vibes-ha.js. Needs vibes-parts-package.yaml.',
      'Paste into a dashboard in raw configuration mode. Stock tile cards only.'
    ]),
    'type: grid',
    'columns: 3',
    'square: false',
    'cards:'
  ];
  PARTS.forEach((p) => out.push(
    '  - type: tile',
    '    entity: light.' + p.entity,
    '    name: ' + p.name.replace('Vibes ', ''),
    '    features:',
    '      - type: light-brightness'
  ));
  out.push('');
  return out.join('\n');
}

// One whole-room call to the hub, then a fresh read of the sensor.
function roomCall(data, indent) {
  const p = ' '.repeat(indent);
  return [
    p + '- action: ' + COMMAND,
    p + '  data:',
    p + '    type: roomlook',
    p + '    data: ' + data,
    p + '  response_variable: hub',
    // The hub not answering (timeout, refused) still reaches the check below.
    p + '  continue_on_error: true',
    // A refusal (such as "every part is switched off") shows on screen as a
    // notification instead of nothing happening (Ian, 12-11: Octane did nothing);
    // the next call that works takes it away.
    p + '- if:',
    p + '    - condition: template',
    // Refused (4xx), every part failed or another look still running (200 with
    // ok false or result busy), or no answer at all.
    p + '      value_template: "{{ hub is not defined or (hub.status | int(0)) >= 400 or (hub.content is mapping and (hub.content.ok == false or hub.content.result == \'busy\')) }}"',
    p + '  then:',
    p + '    - action: persistent_notification.create',
    p + '      data:',
    p + '        notification_id: ' + REFUSED_ID,
    p + '        title: "Vibes"',
    p + '        message: "{{ \'The hub did not answer.\' if hub is not defined else (hub.content.error if hub.content is mapping and hub.content.error else (\'Another look is still being set. Try again in a moment.\' if hub.content is mapping and hub.content.result == \'busy\' else (\'No light answered.\' if hub.content is mapping and hub.content.result == \'failed\' else (hub.content | default(\'The hub did not take it.\', true))))) }}"',
    p + '  else:',
    p + '    - action: persistent_notification.dismiss',
    p + '      data:',
    p + '        notification_id: ' + REFUSED_ID,
    p + '- action: homeassistant.update_entity',
    p + '  target:',
    p + '    entity_id: sensor.vibes_room'
  ];
}
const REFUSED_ID = 'vibes_hub_refused';

function roomPackageYaml(opt) {
  const scan = (opt && opt.scanInterval) || SCAN;
  const out = [
    head([
      'Vibes whole-room looks package. Generated by dev/vibes-ha.js.',
      'Adds sensor.vibes_room ("Vibes room"), read every ' + scan + ' s from the hub\'s GET /api/vibes/looks:',
      'state "on" while at least one part is switched on, else "off"; attributes favs (favourite look',
      'ids, the star on the screens), parts, include, can (set up on the hub), last (the last look:',
      'id, result, parts). The list of looks itself is not an attribute (too big for the recorder).',
      'script.vibes_favourite (fields look, favourite) stars a look or takes the star off, as the screens do.',
      'One script per look in the hub\'s Looks catalog (' + roomLooks.LOOKS.length + ', script.vibes_<id>, from pi/roomlooks.js):',
      'the look on every part switched on; a part switched off is left as it is.',
      'switch.vibes_room_power ("Vibes room power"): the Room switch. Off turns the wall, floor lamp,',
      'both bars and kitchen bulbs off (whatever the four switches say); on puts the last look back',
      'on all four (Night light before any look was picked). Attributes power and next show it.',
      'Four template switches, the hub\'s own',
      'Wall / Lamp / Bars / Kitchen switches (the TV and phone show the same ones):',
      roomLooks.PARTS.map((p) => 'switch.vibes_room_' + p).join(', ') + '.',
      'All call the existing rest_command.hub_command with type "roomlook": no new rest_command.',
      'The hub sets the kitchen bulbs itself (KITCHEN_HA_LIGHTS in pi/.env), so this replaces',
      'room_looks.yaml (input_boolean.room_look_include_* and script.room_night_light): remove that',
      'file when installing this one, and point its dashboard buttons at these.',
      'HUB_BASE: the same address the Home Hub package already uses (scheme, host and port',
      'only). Authorization is the existing secret hub_lights_auth.',
      'Install: copy into the packages folder (Ian\'s OK first), check the configuration,',
      'reload YAML (or restart if a new include line was needed). Undo: remove this file,',
      'put room_looks.yaml back, reload or restart.'
    ]),
    'rest:',
    '  - resource: HUB_BASE/api/vibes/looks',
    '    scan_interval: ' + scan,
    '    timeout: 4',
    '    headers:',
    '      Authorization: !secret hub_lights_auth',
    '    sensor:',
    '      - name: "Vibes room"',
    '        unique_id: vibes_room',
    '        icon: mdi:home-lightbulb-outline',
    '        value_template: "{{ \'on\' if (value_json.roomLooks.include.values() | select | list | count) > 0 else \'off\' }}"',
    '        json_attributes_path: "$.roomLooks"',
    '        json_attributes: [favs, favNames, parts, include, can, last, power, next]',
    '',
    'script:'
  ];
  roomLooks.LOOKS.forEach((l) => {
    out.push(
      '  vibes_' + l.id.replace(/-/g, '_') + ':',
      '    alias: "Vibes: ' + l.name.replace(/"/g, '') + ' (whole room)"',
      '    icon: ' + l.icon,
      '    mode: single',
      '    sequence:'
    );
    out.push.apply(out, roomCall('{"look": "' + l.id + '"}', 6));
  });
  out.push(
    '  vibes_favourite:',
    '    alias: "Vibes: favourite look on or off"',
    '    icon: mdi:star-outline',
    '    mode: queued',
    '    fields:',
    '      look:',
    '        name: Look',
    '        required: true',
    '        selector:',
    '          select:',
    '            options:'
  );
  roomLooks.LOOKS.forEach((l) => out.push(
    '              - label: "' + l.name.replace(/"/g, '') + '"',
    '                value: ' + l.id
  ));
  out.push(
    '      favourite:',
    '        name: Favourite',
    '        default: true',
    '        selector:',
    '          boolean:',
    '    sequence:'
  );
  out.push.apply(out, roomCall('{"fav": "{{ look }}", "on": "{{ \'true\' if (favourite | default(true)) else \'false\' }}"}', 6));
  // Favourite slots 1 to FAV_SLOTS: the nth starred look, whatever it is now (the
  // phone widget's buttons; star another look and the slot follows).
  for (let n = 1; n <= FAV_SLOTS; n++) {
    out.push(
      '  vibes_favourite_slot_' + n + ':',
      '    alias: "Vibes: favourite ' + n + '"',
      '    icon: mdi:star',
      '    mode: single',
      '    sequence:',
      '      - variables:',
      '          look: "{{ (state_attr(\'sensor.vibes_room\', \'favs\') or [])[' + (n - 1) + '] | default(\'\') }}"',
      '      - condition: template',
      '        value_template: "{{ look != \'\' }}"'
    );
    out.push.apply(out, roomCall('{"look": "{{ look }}"}', 6));
  }
  out.push('', 'template:');
  // One sensor per slot: state the look id ("none" when there are fewer
  // favourites), attributes name and es (each dashboard shows its language's).
  out.push('  - sensor:');
  for (let n = 1; n <= FAV_SLOTS; n++) {
    const item = "((state_attr('sensor.vibes_room', 'favNames') or [])[" + (n - 1) + '] | default({}))';
    out.push(
      '      - name: "Vibes favourite ' + n + '"',
      '        unique_id: vibes_favourite_' + n,
      '        icon: mdi:star',
      '        availability: "{{ has_value(\'sensor.vibes_room\') }}"',
      '        state: "{{ ' + item + ".get('id', 'none') }}\"",
      '        attributes:',
      '          look_name: "{{ ' + item + ".get('name', '') }}\"",
      '          look_es: "{{ ' + item + ".get('es', '') }}\""
    );
  }
  out.push('  - switch:');
  // The Room switch: off = wall, floor lamp, both bars and kitchen bulbs off;
  // on = the last look back on all four (Night light before any).
  out.push(
    '      - name: "Vibes room power"',
    '        unique_id: vibes_room_power',
    '        icon: mdi:home-lightbulb',
    '        availability: "{{ has_value(\'sensor.vibes_room\') }}"',
    '        state: "{{ state_attr(\'sensor.vibes_room\', \'power\') == \'on\' }}"',
    '        turn_on:'
  );
  out.push.apply(out, roomCall('{"power": true}', 10));
  out.push('        turn_off:');
  out.push.apply(out, roomCall('{"power": false}', 10));
  roomLooks.PARTS.forEach((p) => {
    const name = roomLooks.LABELS[p].name;
    out.push(
      '      - name: "Vibes room ' + name + '"',
      '        unique_id: vibes_room_' + p,
      '        icon: ' + ROOM_ICONS[p],
      '        availability: "{{ has_value(\'sensor.vibes_room\') }}"',
      '        state: "{{ (state_attr(\'sensor.vibes_room\', \'include\') or {}).get(\'' + p + '\', false) == true }}"',
      '        turn_on:'
    );
    out.push.apply(out, roomCall('{"part": "' + p + '", "on": true}', 10));
    out.push('        turn_off:');
    out.push.apply(out, roomCall('{"part": "' + p + '", "on": false}', 10));
  });
  out.push('');
  return out.join('\n');
}

// The hue (0-359) of a #rrggbb colour.
function hueOf(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(c[0], c[1], c[2]);
  const d = mx - Math.min(c[0], c[1], c[2]);
  if (!d) return 30;   // a white or grey: with the warm whites
  let h = mx === c[0] ? ((c[1] - c[2]) / d) % 6 : mx === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

// Colour groups for Home Assistant's Room looks page, from each look's main
// colour (the first swatch the screens show). Looks that move with sound share
// one colour set, so they get their own group. Inside a group: by hue, the
// catalog order on a tie. Every look is in exactly one group.
const COLOUR_GROUPS = [
  { id: 'warm', name: 'Warm whites and ambers', has: (h) => h >= 15 && h < 70 },
  { id: 'red', name: 'Reds and pinks', has: (h) => h < 15 || h >= 290, key: (h) => (h >= 290 ? h - 360 : h) },
  { id: 'green', name: 'Greens and teals', has: (h) => h >= 70 && h < 185 },
  { id: 'blue', name: 'Blues and purples', has: (h) => h >= 185 && h < 290 },
  { id: 'music', name: 'Moves with music' }
];
function colourGroups() {
  const screen = {};
  roomLooks.SCREEN_LOOKS.forEach((s) => { screen[s.id] = s; });
  const groups = COLOUR_GROUPS.map((g) => ({ id: g.id, name: g.name, looks: [] }));
  roomLooks.LOOKS.forEach((l, i) => {
    const s = screen[l.id] || {};
    const h = hueOf(/^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#ffa957');
    const gi = s.mu ? COLOUR_GROUPS.length - 1 : COLOUR_GROUPS.findIndex((g) => g.has && g.has(h));
    const g = COLOUR_GROUPS[gi];
    groups[gi].looks.push({ id: l.id, name: l.name, icon: l.icon, at: i, key: g.key ? g.key(h) : h });
  });
  groups.forEach((g) => g.looks.sort((a, b) => a.key - b.key || a.at - b.at));
  return groups.filter((g) => g.looks.length);
}

function roomCardYaml() {
  const out = [
    head([
      'Vibes whole-room card. Generated by dev/vibes-ha.js. Needs vibes-room-package.yaml.',
      'Paste into a dashboard in raw configuration mode. Stock cards only.',
      'The Room switch on top, then the looks in colour groups (a heading each), then the four part switches.'
    ]),
    'type: vertical-stack',
    'cards:',
    // The Room switch first: one tap turns the whole room off or the last look back on.
    '  - type: tile',
    '    entity: switch.vibes_room_power',
    '    name: Room',
    '    icon: mdi:home-lightbulb',
    '    tap_action:',
    '      action: toggle'
  ];
  // The looks in colour groups, each under a stock heading card (Ian 12-10:
  // Home Assistant shows only icons and names, so the colours the screens'
  // swatches show come across as headings).
  colourGroups().forEach((g) => {
    out.push(
      '  - type: heading',
      '    heading: "' + g.name + '"',
      '    heading_style: title',
      '  - type: grid',
      '    columns: 3',
      '    square: false',
      '    cards:'
    );
    g.looks.forEach((l) => out.push(
      '      - type: button',
      '        name: "' + l.name.replace(/"/g, '') + '"',
      '        icon: ' + l.icon,
      '        tap_action:',
      '          action: perform-action',
      '          perform_action: script.vibes_' + l.id.replace(/-/g, '_')
    ));
  });
  out.push('  - type: heading', '    heading: "What a look changes"', '    heading_style: subtitle');
  out.push('  - type: grid', '    columns: 4', '    square: false', '    cards:');
  roomLooks.PARTS.forEach((p) => out.push(
    '      - type: tile',
    '        entity: switch.vibes_room_' + p,
    '        name: ' + roomLooks.LABELS[p].name,
    '        vertical: true',
    '        tap_action:',
    '          action: toggle'
  ));
  out.push('');
  return out.join('\n');
}

/* ---- The Vibes dashboard (one-Looks plan, step 7) ----
 * One Home Assistant dashboard that works like the hub's Vibes panel, built
 * from the same catalog, in English and in Spanish (Ian pastes the one his
 * profile uses). Every button and switch calls the hub, never a Govee scene or
 * a device straight (sync fix E): the hub always knows what the lights do. */

// The hub's own Spanish (app/i18n.js), so Home Assistant says what the TV says.
let hubEs = null;
function hubSpanish() {
  if (hubEs) return hubEs;
  const vm = require('vm');
  const box = { window: {}, location: { search: '' }, navigator: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'i18n.js'), 'utf8'), box);
  hubEs = box.window.HUB_I18N.strings.es;
  return hubEs;
}

// [English, Spanish]: a string is an app/i18n.js key, an array the Spanish itself
// (words the hub's screens never show).
const WORDS = {
  title: ['Vibes', 'ambience.title'],
  looks: ['Looks', 'ambience.looksTitle'],
  az: ['A to Z', ['De la A a la Z']],
  modeOff: ['Off', 'ambience.mode.off'],
  modeRoom: ['Room mic', 'ambience.mode.room'],
  modePi: ['Pi music', 'ambience.mode.pi'],
  followOffLine: ['Lights stay as you set them.', 'ambience.followOffLine'],
  followRoomLine: ['The floor lamp, bars and wall effect hear the room with their own mics.', 'ambience.followRoomLine'],
  followOnLine: ['The floor lamp and bars move with the music the Pi plays.', 'ambience.followOnLine'],
  parts: ['Lamp and bars', ['Lámpara y barras']],
  partsLine: ['Floor lamp and bars, one by one', 'ambience.partsLabel'],
  follow: ['Follow music', 'ambience.follow'],
  now: ['Now', 'ambience.now'],
  wall: ['Wall', 'ambience.nowWall'],
  lamps: ['Floor lamp and bars', 'ambience.looks'],
  roomLights: ['Room lights', 'ambience.lights'],
  sound: ['Sound', 'ambience.nowSound'],
  off: ['Off', 'ambience.nowOff'],
  on: ['On', ['Encendido']],
  idle: ['Not in use', 'ambience.nowIdle'],
  notSet: ['Not set up', 'ambience.nowNotSet'],
  gone: ['Not answering', 'ambience.nowGone'],
  outside: ['Changed outside', 'ambience.nowOutside'],
  music: ['Music lights', 'ambience.nowMusic'],
  following: ['Following music', 'ambience.followOn'],
  waiting: ['Waiting for music', 'ambience.followWait'],
  quiet: ['Quiet', 'ambience.nowQuiet'],
  spotify: ['Spotify on Home Hub', 'ambience.nowSpotify'],
  unknown: ['Not known', ['Desconocido']],
  someOn: ['{n} of {m} on', 'ambience.someOn'],
  allOff: ['Everything off', 'ambience.nowAllOff'],
  undo: ['Undo', 'ambience.nowUndo'],
  room: ['Room', 'ambience.roomPower'],
  favs: ['Favourites', 'ambience.lf.favs'],
  fav: ['Favourite', ['Favorito']],
  favsNone: ['No favourites yet. Star looks on the TV or phone (Pick favourites).', ['Aún no hay favoritos. Ponles estrella en la TV o el teléfono (Elegir favoritos).']],
  changes: ['What a look changes', 'ambience.roomIncludes'],
  warm: ['Warm whites and ambers', ['Blancos cálidos y ámbar']],
  red: ['Reds and pinks', ['Rojos y rosas']],
  green: ['Greens and teals', ['Verdes y turquesas']],
  blue: ['Blues and purples', ['Azules y morados']],
  movesMusic: ['Moves with music', ['Se mueven con la música']],
  lookStyle: ['Show looks as', ['Mostrar ambientes como']],
  icons: ['Icons', ['Iconos']],
  colours: ['Colours', ['Colores']]
};
function word(key, lang) {
  const w = WORDS[key];
  if (!w) throw new Error('no word ' + key);
  if (lang !== 'es') return w[0];
  if (Array.isArray(w[1])) return w[1][0];
  const es = hubSpanish()[w[1]];
  if (!es) throw new Error('app/i18n.js has no Spanish for ' + w[1]);
  return es;
}
const GROUP_WORD = { warm: 'warm', red: 'red', green: 'green', blue: 'blue', music: 'movesMusic' };

// A small YAML writer for the dashboard (plain objects, arrays, strings,
// numbers, booleans). Strings are always double quoted (JSON escapes are YAML's).
function toYaml(v, ind) {
  const pad = ' '.repeat(ind || 0);
  const scalar = (x) => (typeof x === 'string' ? JSON.stringify(x) : x === null ? 'null' : String(x));
  const simple = (x) => x === null || typeof x !== 'object';
  if (Array.isArray(v)) {
    return v.map((x) => {
      if (simple(x)) return pad + '- ' + scalar(x);
      const inner = toYaml(x, (ind || 0) + 2);
      return pad + '- ' + inner.slice((ind || 0) + 2);
    }).join('\n');
  }
  return Object.keys(v).filter((k) => v[k] !== undefined).map((k) => {
    const x = v[k];
    if (simple(x)) return pad + k + ': ' + scalar(x);
    if (Array.isArray(x) && !x.length) return pad + k + ': []';
    return pad + k + ':\n' + toYaml(x, (ind || 0) + 2);
  }).join('\n');
}

// The Now card's text: one line per part, from sensor.vibes_now's attributes.
function nowTemplate(lang) {
  const w = (k) => word(k, lang).replace(/'/g, '’');
  const some = w('someOn').replace('{n}', "{{ (a.room or {}).get('on', 0) }}").replace('{m}', "{{ (a.room or {}).get('of', 0) }}");
  return [
    "{% set a = states.sensor.vibes_now.attributes if states.sensor.vibes_now else {} %}",
    "{% macro part(p, w) %}{% if p and p.state == 'on' %}**{{ p." + (lang === 'es' ? 'es or p.name' : 'name') + " }}**{% else %}{{ w.get(p.state if p else 'none', '" + w('unknown') + "') }}{% endif %}{% endmacro %}",
    w('wall') + ": {{ part(a.wall, {'off': '" + w('off') + "', 'none': '" + w('notSet') + "', 'gone': '" + w('gone') + "', 'outside': '" + w('outside') + "'}) }}<br>",
    w('lamps') + ": {{ part(a.lamps, {'off': '" + w('off') + "', 'idle': '" + w('idle') + "', 'outside': '" + w('outside') + "', 'music': '" + w('music') + "', 'follow': '" + w('following') + "', 'waiting': '" + w('waiting') + "'}) }}<br>",
    w('roomLights') + ': ' + some + '<br>',
    w('sound') + ": {% set s = a.sound or {} %}{{ (s." + (lang === 'es' ? 'es or s.name' : 'name') + ") if s.get('state') == 'mood' else ('" + w('spotify') + "' if s.get('state') == 'spotify' else '" + w('quiet') + "') }}<br>",
    w('follow') + ": {{ '" + w('modeOff') + "' if not a.follow else ('" + w('modeRoom') + "' if a.ear == 'room' else '" + w('modePi') + "') }}"
  ].join('\n');
}

const tapScript = (id) => ({ action: 'perform-action', perform_action: 'script.' + id });
const lookScript = (id) => 'vibes_' + id.replace(/-/g, '_');

/* ---- Look colours (Ian 12-11, option C) ----
 * Each look is a custom:vibes-look-card (dev/vibes-look-card.js, copied next to
 * the dashboard as LOOK_CARD): its icon in the look's colour, or a band through
 * all its colours, as on the hub. A switch on top (custom:vibes-look-style-card)
 * picks Icons or Colours; each device keeps its own. The colours come from the
 * catalog (SCREEN_LOOKS color and sw), never from the icon. */
const LOOK_CARD = 'vibes-look-card.js';
let screenById = null;
function lookColours(id) {
  if (!screenById) { screenById = {}; roomLooks.SCREEN_LOOKS.forEach((l) => { screenById[l.id] = l; }); }
  const s = screenById[id] || {};
  const hex = (c) => /^#[0-9a-f]{6}$/i.test(c || '');
  const color = hex(s.color) ? s.color : '#ffa957';
  const sw = (s.sw || []).filter(hex).slice(0, 4);
  return { color: color, colors: sw.length ? sw : [color] };
}
function lookCard(l, name) {
  const c = lookColours(l.id);
  return { type: 'custom:vibes-look-card', script: lookScript(l.id), name: name, icon: l.icon, color: c.color, colors: c.colors, grid_options: { columns: 4, rows: 2 } };
}
function styleCard(lang) {
  return { type: 'custom:vibes-look-style-card', label: word('lookStyle', lang), icons: word('icons', lang), colours: word('colours', lang), grid_options: { columns: 'full', rows: 1 } };
}

// The Now section, on top of every view: the Now lines, Everything off, and
// Undo while the hub holds it (15 s).
function nowSection(lang) {
  return {
    type: 'grid',
    cards: [
      { type: 'heading', heading: word('now', lang), icon: 'mdi:lightbulb-group-outline' },
      { type: 'markdown', content: nowTemplate(lang) },
      { type: 'tile', entity: 'script.vibes_everything_off', name: word('allOff', lang), icon: 'mdi:power', hide_state: true, tap_action: tapScript('vibes_everything_off'), icon_tap_action: tapScript('vibes_everything_off'), grid_options: { columns: 'full', rows: 1 } },
      {
        type: 'button', name: word('undo', lang), icon: 'mdi:undo', tap_action: tapScript('vibes_undo'), grid_options: { columns: 6 },
        visibility: [{ condition: 'state', entity: 'sensor.vibes_now', state: 'undo' }]
      }
    ]
  };
}

function looksView(lang) {
  const sections = [nowSection(lang)];
  // The Room switch, the four favourite slots (shown only while filled), and what a look changes.
  const favCards = [];
  for (let n = 1; n <= FAV_SLOTS; n++) {
    favCards.push({
      type: 'tile', entity: 'sensor.vibes_favourite_' + n, name: word('fav', lang) + ' ' + n, icon: 'mdi:star',
      state_content: lang === 'es' ? 'look_es' : 'look_name', tap_action: tapScript('vibes_favourite_slot_' + n),
      visibility: [{ condition: 'state', entity: 'sensor.vibes_favourite_' + n, state_not: 'none' }, { condition: 'state', entity: 'sensor.vibes_favourite_' + n, state_not: 'unavailable' }]
    });
  }
  sections.push({
    type: 'grid',
    cards: [
      { type: 'tile', entity: 'switch.vibes_room_power', name: word('room', lang), icon: 'mdi:home-lightbulb', tap_action: { action: 'toggle' }, features: [{ type: 'toggle' }] },
      { type: 'heading', heading: word('changes', lang), heading_style: 'subtitle' }
    ].concat(roomLooks.PARTS.map((p) => ({
      type: 'tile', entity: 'switch.vibes_room_' + p, name: lang === 'es' ? roomLooks.LABELS[p].es : roomLooks.LABELS[p].name,
      icon: ROOM_ICONS[p], vertical: true, tap_action: { action: 'toggle' }, grid_options: { columns: 3 }
    }))).concat([
      { type: 'heading', heading: word('favs', lang), icon: 'mdi:star', heading_style: 'subtitle' },
      {
        type: 'markdown', content: word('favsNone', lang),
        visibility: [{ condition: 'state', entity: 'sensor.vibes_favourite_1', state: 'none' }]
      }
    ]).concat(favCards)
  });
  // Every look, in colour groups (Ian 12-10), names in the dashboard's language.
  const byId = {};
  roomLooks.LOOKS.forEach((l) => { byId[l.id] = l; });
  // The Icons / Colours switch heads the first group, right above the looks.
  colourGroups().forEach((g, gi) => {
    sections.push({
      type: 'grid',
      cards: (gi ? [] : [styleCard(lang)]).concat([{ type: 'heading', heading: word(GROUP_WORD[g.id], lang) }]).concat(g.looks.map((l) =>
        lookCard(l, lang === 'es' ? (byId[l.id].es || l.name) : l.name)))
    });
  });
  return { title: word('looks', lang), path: 'looks', icon: 'mdi:lightbulb-group', type: 'sections', max_columns: 3, sections: sections };
}

// Every look A to Z by its name in the dashboard's language (Ian 12-11: sort by
// colour or alphabetically). Home Assistant's stock cards can't re-sort a page,
// so A to Z is its own view next to Looks (the colour groups).
function azView(lang) {
  const es = lang === 'es';
  const name = (l) => (es ? l.es || l.name : l.name);
  const looks = roomLooks.LOOKS.slice().sort((a, b) => name(a).localeCompare(name(b), lang, { sensitivity: 'base' }));
  return {
    title: word('az', lang), path: 'a-to-z', icon: 'mdi:sort-alphabetical-ascending', type: 'sections', max_columns: 3,
    sections: [nowSection(lang), {
      type: 'grid',
      column_span: 2,
      cards: [{ type: 'heading', heading: word('az', lang), icon: 'mdi:sort-alphabetical-ascending' }, styleCard(lang)].concat(looks.map((l) => lookCard(l, name(l))))
    }]
  };
}

// Follow music (step 6): the hub's three-way switch as Home Assistant's
// select.vibes_follow_music, with what each choice does.
function followView(lang) {
  const w = (k) => word(k, lang);
  return {
    title: w('follow'), path: 'follow-music', icon: 'mdi:music-circle-outline', type: 'sections', max_columns: 2,
    sections: [nowSection(lang), {
      type: 'grid',
      cards: [
        { type: 'heading', heading: w('follow'), icon: 'mdi:music-circle-outline' },
        { type: 'tile', entity: 'select.vibes_follow_music', name: w('follow'), features: [{ type: 'select-options' }] },
        { type: 'markdown', content: '**' + w('modeOff') + '**: ' + w('followOffLine') + '<br>**' + w('modeRoom') + '**: ' + w('followRoomLine') + '<br>**' + w('modePi') + '**: ' + w('followOnLine') }
      ]
    }]
  };
}

function partsView(lang) {
  return {
    title: word('parts', lang), path: 'lamp-and-bars', icon: 'mdi:led-strip-variant', type: 'sections', max_columns: 2,
    sections: [nowSection(lang), {
      type: 'grid',
      cards: [{ type: 'heading', heading: word('partsLine', lang), icon: 'mdi:led-strip-variant' }].concat(PARTS.map((p) => ({
        type: 'tile', entity: 'light.' + p.entity,
        name: lang === 'es' ? { lamp: 'Lámpara de pie', bar1: 'Barra 1', bar2: 'Barra 2' }[p.id] : p.name.replace('Vibes ', ''),
        icon: p.icon, features: [{ type: 'light-brightness' }]
      })))
    }]
  };
}

function dashboardData(lang) { return { title: word('title', lang), views: [looksView(lang), azView(lang), partsView(lang), followView(lang)] }; }

function dashboardYaml(lang) {
  const es = lang === 'es';
  return [
    head([
      'Vibes dashboard (' + (es ? 'Spanish' : 'English') + '). Generated by dev/vibes-ha.js from the hub\'s Looks catalog; regenerate, never hand-edit.',
      'Needs vibes-package.yaml, vibes-parts-package.yaml and vibes-room-package.yaml installed. The Follow music',
      'select\'s choices stay in English (Off, Room mic, Pi music): they are its state.',
      'Views: Looks (Now, Everything off, the Room switch, what a look changes, four favourite slots,',
      roomLooks.LOOKS.length + ' looks in colour groups), A to Z (the same looks by name), Lamp and bars, and Follow music.',
      'Every control calls the hub (rest_command.hub_command through the packages\' scripts and',
      'switches), never a Govee scene or a light straight, so the hub\'s Now stays right.',
      'Install: Settings, Dashboards, Add dashboard, "New dashboard from scratch", title ' + (es ? '"Vibras"' : '"Vibes"') + ',',
      'url vibes; open it, Edit, three dots, Raw configuration editor, paste this file, Save.',
      'Each look is custom:vibes-look-card and the Icons / Colours switch custom:vibes-look-style-card,',
      'both from ' + LOOK_CARD + ' (next to this file): add it as a resource first (see its top).',
      'Undo: delete the dashboard. Everything else is stock cards.'
    ]),
    toYaml(dashboardData(lang)),
    ''
  ].join('\n');
}

function main(argv) {
  const i = argv.indexOf('--out');
  const dir = i >= 0 ? argv[i + 1] : '';
  if (!dir) { console.error('Use: node dev/vibes-ha.js --out <dir>'); process.exit(2); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, FILE), packageYaml({}));
  fs.writeFileSync(path.join(dir, CARD), cardYaml());
  fs.writeFileSync(path.join(dir, PARTS_FILE), partsPackageYaml({}));
  fs.writeFileSync(path.join(dir, PARTS_CARD), partsCardYaml());
  fs.writeFileSync(path.join(dir, ROOM_FILE), roomPackageYaml({}));
  fs.writeFileSync(path.join(dir, ROOM_CARD), roomCardYaml());
  fs.writeFileSync(path.join(dir, DASH), dashboardYaml('en'));
  fs.writeFileSync(path.join(dir, DASH_ES), dashboardYaml('es'));
  fs.copyFileSync(path.join(__dirname, LOOK_CARD), path.join(dir, LOOK_CARD));
  console.log('wrote ' + [FILE, CARD, PARTS_FILE, PARTS_CARD, ROOM_FILE, ROOM_CARD, DASH, DASH_ES, LOOK_CARD].join(', '));
}

module.exports = { LOOK_CARD, lookColours, dashboardYaml, dashboardData, nowTemplate, toYaml, WORDS, word, FAV_SLOTS, DASH, DASH_ES, colourGroups, COLOUR_GROUPS, packageYaml, cardYaml, partsPackageYaml, partsCardYaml, roomPackageYaml, roomCardYaml, FILE, CARD, PARTS_FILE, PARTS_CARD, ROOM_FILE, ROOM_CARD, PARTS, SCAN, ATTRS };

if (require.main === module) main(process.argv.slice(2));
