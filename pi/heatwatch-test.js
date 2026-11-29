/*
 * Tests for the wall heat watchdog (pi/heatwatch.js). Run from the repo root:
 *
 *   node pi/heatwatch-test.js
 *
 * No network, no files, no real clock: every time is a number the test picks.
 */
'use strict';

const assert = require('assert');
const hw = require('./heatwatch');

let passed = 0;
let failed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log('ok   ' + name); },
    (e) => { failed++; console.log('FAIL ' + name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     ')); });
}

const MIN = 60 * 1000;
const ha = (state, unit, extra) => ({ entity_id: 'sensor.x', state: state, attributes: Object.assign({ unit_of_measurement: unit || '°C' }, extra) });

// A fake Home Assistant and hub: records what was sent.
function rig(reading, opts) {
  const o = opts || {};
  const sent = [];
  const logs = [];
  let saved = o.state || {};
  const request = async (method, url, body) => {
    if (/\/api\/states$/.test(url)) return [ha('1', '°C', { device_class: 'temperature', friendly_name: 'Environment sensor Temperature' })].map((s) => Object.assign(s, { entity_id: 'sensor.env_temp' }));
    if (/\/api\/states\//.test(url)) { if (reading instanceof Error) throw reading; return reading; }
    sent.push({ method: method, url: url, body: body });
    if (o.hubFails && /moods\/look/.test(url)) throw new Error('answered 500');
    return { ok: true };
  };
  const run = (now) => hw.check({
    env: Object.assign({ HA_TOKEN: 'tok', HUB_TOKEN: 'hub' }, o.env), now: now, request: request,
    readState: () => saved, writeState: (s) => { saved = s; }, log: (l) => logs.push(l)
  });
  return { run: run, sent: sent, logs: logs, state: () => saved, set: (r) => { reading = r; } };
}
const walloffs = (r) => r.sent.filter((s) => /moods\/look/.test(s.url));

(async () => {
  await check('shows both C and F', () => {
    assert.strictEqual(hw.fmt(38), '38 C (100.4 F)');
    assert.strictEqual(hw.fmt(45), '45 C (113 F)');
  });

  await check('readingC: C, F, and rubbish', () => {
    assert.strictEqual(hw.readingC(ha('24.5')), 24.5);
    assert.ok(Math.abs(hw.readingC(ha('113', '°F')) - 45) < 1e-9);
    assert.strictEqual(hw.readingC(ha('unavailable')), null);
    assert.strictEqual(hw.readingC(ha('unknown')), null);
    assert.strictEqual(hw.readingC(ha('')), null);
    assert.strictEqual(hw.readingC(ha('999')), null);
    assert.strictEqual(hw.readingC(null), null);
  });

  await check('findEntity picks the Environment sensor temperature only', () => {
    const states = [
      { entity_id: 'sensor.env_humidity', attributes: { device_class: 'humidity', friendly_name: 'Environment sensor Humidity' } },
      { entity_id: 'sensor.other_temp', attributes: { device_class: 'temperature', friendly_name: 'Garage' } },
      { entity_id: 'sensor.env_temp', attributes: { device_class: 'temperature', friendly_name: 'Environment sensor Temperature' } }
    ];
    assert.strictEqual(hw.findEntity(states), 'sensor.env_temp');
    assert.strictEqual(hw.findEntity([]), '');
    assert.strictEqual(hw.findEntity(null), '');
  });

  await check('decide: cool is quiet', () => {
    const d = hw.decide({}, 24, 1000);
    assert.strictEqual(d.act, null);
    assert.strictEqual(d.log, null);
  });

  await check('decide: warns once at 38, then every 30 minutes at most', () => {
    let d = hw.decide({}, 38, 1000);
    assert.strictEqual(d.act, 'warn');
    assert.ok(/38 C \(100\.4 F\)/.test(d.log));
    d = hw.decide(d.state, 39, 1000 + 5 * MIN);
    assert.strictEqual(d.act, null);
    d = hw.decide(d.state, 39, 1000 + 31 * MIN);
    assert.strictEqual(d.act, 'warn');
  });

  await check('decide: just under 38 does not warn', () => {
    assert.strictEqual(hw.decide({}, 37.9, 1000).act, null);
  });

  await check('decide: no flapping around 38, warns again only after cooling under 36', () => {
    let d = hw.decide({}, 38, 1000);
    d = hw.decide(d.state, 37, 1000 + MIN);
    d = hw.decide(d.state, 38.2, 1000 + 2 * MIN);
    assert.strictEqual(d.act, null, 'dipping to 37 does not re-arm');
    d = hw.decide(d.state, 35.5, 1000 + 3 * MIN);
    d = hw.decide(d.state, 38.5, 1000 + 4 * MIN);
    assert.strictEqual(d.act, 'warn', 'cooled below 36, so a new warning');
  });

  await check('decide: off at 45, not again inside the cooldown, again after it', () => {
    let d = hw.decide({}, 45, 1000);
    assert.strictEqual(d.act, 'off');
    assert.ok(/45 C \(113 F\)/.test(d.log));
    const s = Object.assign({}, d.state, { offAt: 1000 }); // the caller records a successful send
    d = hw.decide(s, 46, 1000 + 5 * MIN);
    assert.strictEqual(d.act, null);
    d = hw.decide(d.state, 46, 1000 + 11 * MIN);
    assert.strictEqual(d.act, 'off');
  });

  await check('decide: a failed send (offAt not recorded) is tried again at once', () => {
    let d = hw.decide({}, 47, 1000);
    assert.strictEqual(d.act, 'off');
    d = hw.decide(d.state, 47, 1000 + MIN);
    assert.strictEqual(d.act, 'off');
  });

  await check('decide: after Wall off no extra warning comes for the same heat', () => {
    const d = hw.decide({}, 46, 1000);
    const s = Object.assign({}, d.state, { offAt: 1000 });
    assert.strictEqual(hw.decide(s, 40, 1000 + MIN).act, null);
  });

  await check('decide: no reading logs once, then says when it is back', () => {
    let d = hw.decide({}, null, 1000);
    assert.strictEqual(d.act, null);
    assert.ok(/no reading/.test(d.log));
    d = hw.decide(d.state, null, 2000);
    assert.strictEqual(d.log, null);
    d = hw.decide(d.state, 24, 3000);
    assert.ok(/reading again \(24 C \(75\.2 F\)\)/.test(d.log));
  });

  await check('check: cool reading sends nothing', async () => {
    const r = rig(ha('24'));
    await r.run(1000);
    assert.strictEqual(r.sent.length, 0);
    assert.deepStrictEqual(r.logs, []);
  });

  await check('check: 38 warns on the TV and in the log, does not touch the wall', async () => {
    const r = rig(ha('38.4'));
    const out = await r.run(1000);
    assert.strictEqual(out.act, 'warn');
    assert.strictEqual(walloffs(r).length, 0);
    const say = r.sent.filter((s) => s.body && s.body.type === 'say');
    assert.strictEqual(say.length, 1);
    assert.ok(/38\.4 C \(101\.1 F\)/.test(say[0].body.data.text));
    assert.ok(r.logs.some((l) => /warning/.test(l)));
  });

  await check('check: 45 sends Wall off once, never Wall on, and holds off for the cooldown', async () => {
    const r = rig(ha('45.6'));
    await r.run(1000);
    assert.strictEqual(walloffs(r).length, 1);
    assert.deepStrictEqual(walloffs(r)[0].body, { wall: 'off' });
    await r.run(1000 + 2 * MIN);
    assert.strictEqual(walloffs(r).length, 1, 'cooldown');
    r.set(ha('30'));
    await r.run(1000 + 3 * MIN);
    assert.strictEqual(r.sent.filter((s) => /moods/.test(s.url)).length, 1, 'cooling down does nothing, the wall stays off');
    assert.ok(r.sent.every((s) => !/set|sections/.test(s.url)));
  });

  await check('check: a failed Wall off is logged and retried at the next check', async () => {
    const r = rig(ha('50'), { hubFails: true });
    await r.run(1000);
    assert.ok(r.logs.some((l) => /could not turn the wall off/.test(l)));
    await r.run(1000 + MIN);
    assert.strictEqual(walloffs(r).length, 2);
  });

  await check('check: Home Assistant down or a Fahrenheit sensor', async () => {
    const down = rig(new Error('answered 500'));
    const o1 = await down.run(1000);
    assert.strictEqual(o1.act, null);
    assert.ok(down.logs.some((l) => /no reading/.test(l)));
    const f = rig(ha('114', '°F'));
    assert.strictEqual((await f.run(1000)).act, 'off');
  });

  await check('check: no token, or off not above warn, checks nothing', async () => {
    const a = rig(ha('50'), { env: { HA_TOKEN: '' } });
    assert.strictEqual((await a.run(1000)).problem, 'token');
    const b = rig(ha('50'), { env: { HEATWATCH_OFF_C: '30' } });
    assert.strictEqual((await b.run(1000)).problem, 'config');
    assert.strictEqual(b.sent.length, 0);
  });

  await check('check: logs never carry a token or an entity id', async () => {
    const r = rig(ha('50'), { hubFails: true });
    await r.run(1000);
    r.logs.forEach((l) => { assert.ok(!/tok|sensor\./.test(l.replace(/hub/g, '')) && l.indexOf("'hub'") < 0, l); });
  });

  await check('parseEnv reads plain and quoted values', () => {
    assert.deepStrictEqual(hw.parseEnv('A=1\n# B=2\nC="x y"\n'), { A: '1', C: 'x y' });
  });

  await check('check: missing HUB_TOKEN is caught up front', async () => {
    const r = rig(ha('50'), { env: { HUB_TOKEN: '' } });
    assert.strictEqual((await r.run(1000)).problem, 'hubtoken');
    assert.strictEqual(r.sent.length, 0);
  });

  await check('check: a dry-run reply is not a real Wall off', async () => {
    const r = rig(ha('50'));
    const orig = r.run;
    const dryRig = rig(ha('50'));
    dryRig.sent.length = 0;
    const out = await hw.check({
      env: { HA_TOKEN: 't', HUB_TOKEN: 'h', HEATWATCH_ENTITY: 'sensor.e' }, now: 1000,
      request: async (m, url) => (/states/.test(url) ? ha('50') : { ok: true, dry: true }),
      readState: () => ({}), writeState: (s) => { dryRig.saved = s; }, log: (l) => dryRig.sent.push(l)
    });
    assert.strictEqual(out.act, 'off');
    assert.ok(!dryRig.saved.offAt, 'offAt not recorded');
    assert.ok(dryRig.sent.some((l) => /could not turn the wall off/.test(l)));
    assert.ok(orig);
  });

  await check('check: an off result is saved with offAt', async () => {
    const r = rig(ha('50'));
    await r.run(5000);
    assert.strictEqual(r.state().offAt, 5000);
  });

  await check('readingC: an old reading is no reading', () => {
    const t = Date.parse('2026-01-01T12:00:00Z');
    assert.strictEqual(hw.readingC(Object.assign(ha('30'), { last_updated: '2026-01-01T08:00:00Z' }), t), null);
    assert.strictEqual(hw.readingC(Object.assign(ha('30'), { last_updated: '2026-01-01T11:30:00Z' }), t), 30);
    assert.strictEqual(hw.readingC(Object.assign(ha('30'), { last_updated: '2026-01-01T08:00:00Z', last_reported: '2026-01-01T11:59:00Z' }), t), 30);
  });

  await check('decide: no reading for 30 minutes tells the TV once', () => {
    let d = hw.decide({}, null, 1000);
    assert.strictEqual(d.act, null);
    d = hw.decide(d.state, null, 1000 + 31 * MIN);
    assert.strictEqual(d.act, 'blind');
    assert.ok(/not being watched/.test(d.log));
    d = hw.decide(d.state, null, 1000 + 40 * MIN);
    assert.strictEqual(d.act, null);
    d = hw.decide(d.state, 24, 1000 + 41 * MIN);
    d = hw.decide(d.state, null, 1000 + 42 * MIN);
    assert.strictEqual(d.act, null, 'the clock starts over');
  });

  await check('parseEnv: export prefix and inline comments', () => {
    assert.deepStrictEqual(hw.parseEnv('export A=1\nB=45 # note\nC="x # y" # z\n'), { A: '1', B: '45', C: 'x # y' });
  });

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
