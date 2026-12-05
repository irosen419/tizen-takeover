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
  assert.strictEqual((y.match(/action: rest_command\.hub_command/g) || []).length, 2);
  assert.ok(y.indexOf('          data: {"off": true}') >= 0 && y.indexOf('          data: {"undo": true}') >= 0);
});

check('the card uses stock cards and the package\'s names only', () => {
  const c = ha.cardYaml();
  (c.match(/type: ([a-z-]+)/g) || []).forEach((t) => assert.ok(['type: vertical-stack', 'type: markdown', 'type: horizontal-stack', 'type: button', 'type: conditional'].indexOf(t) >= 0, t));
  assert.ok(c.indexOf('script.vibes_everything_off') >= 0 && c.indexOf('script.vibes_undo') >= 0 && c.indexOf('sensor.vibes_now') >= 0);
});

check('no address, token, entity id or IP in what it writes', () => {
  const t = ha.packageYaml({}) + ha.cardYaml();
  assert.ok(!/\d+\.\d+\.\d+\.\d+|https?:\/\/|light\.|switch\.|Bearer/.test(t));
});

check('--out writes both files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibes-ha-'));
  cp.execFileSync(process.execPath, [path.join(__dirname, 'vibes-ha.js'), '--out', dir]);
  assert.ok(fs.existsSync(path.join(dir, ha.FILE)) && fs.existsSync(path.join(dir, ha.CARD)));
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
