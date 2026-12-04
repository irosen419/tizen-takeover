/*
 * Tests for dev/room-ha.js (the room readout's Home Assistant package).
 * Run: node dev/room-ha-test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const ha = require('./room-ha');
const room = require('../pi/room');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e)); }
}

check('one REST sensor on GET /api/room/now with the existing secret; state is the mismatch count', () => {
  const y = ha.packageYaml({});
  assert.strictEqual((y.match(/^rest:$/mg) || []).length, 1);
  assert.strictEqual((y.match(/- name: /g) || []).length, 1, 'exactly one sensor');
  assert.ok(y.indexOf('  - resource: HUB_BASE/api/room/now\n') >= 0);
  assert.ok(y.indexOf('      Authorization: !secret hub_lights_auth\n') >= 0);
  assert.ok(y.indexOf('        unique_id: room_sync\n') >= 0);
  assert.ok(y.indexOf('        value_template: "{{ value_json.mismatches }}"\n') >= 0);
  assert.ok(y.indexOf('    scan_interval: ' + ha.SCAN + '\n') >= 0);
  assert.ok(!/rest_command|script:|automation:|service:|action:/.test(y), 'read only: nothing that acts');
});

check('the attributes are the readout\'s own top-level keys', () => {
  const y = ha.packageYaml({});
  const attrs = /json_attributes: \[([^\]]+)\]/.exec(y)[1].split(', ');
  const r = room.build({}, 1700000000000);
  attrs.forEach((a) => assert.ok(Object.prototype.hasOwnProperty.call(r, a), a));
  room.ORDER.forEach((id) => assert.ok(attrs.indexOf(id) >= 0, id));
});

check('no address, port, entity id or token in the file; every line is a comment or YAML', () => {
  const y = ha.packageYaml({});
  assert.ok(!/\d+\.\d+\.\d+\.\d+|:\d{2,5}\b|light\.|switch\.|Bearer/.test(y));
  y.split('\n').forEach((l) => assert.ok(!/\s$/.test(l), 'no trailing space: ' + JSON.stringify(l)));
});

check('--out writes room-package.yaml; no --out is a usage error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-ha-'));
  const out = cp.execFileSync(process.execPath, [path.join(__dirname, 'room-ha.js'), '--out', dir], { encoding: 'utf8' });
  assert.strictEqual(out.trim(), 'wrote room-package.yaml');
  assert.strictEqual(fs.readFileSync(path.join(dir, ha.FILE), 'utf8'), ha.packageYaml({}));
  const bad = cp.spawnSync(process.execPath, [path.join(__dirname, 'room-ha.js')], { encoding: 'utf8' });
  assert.strictEqual(bad.status, 2);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
