/*
 * Tests for the whole-room looks (pi/roomlooks.js): Night light on the wall,
 * the floor lamp, both bars and the kitchen bulbs, and the four switches that
 * choose which parts a look changes. Fakes first, then a real server with the
 * made-up Home Assistant (dev/mock-lights.js).
 * Run: node pi/roomlooks-test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const rl = require('./roomlooks');

let passed = 0;
let failed = 0;
const queue = [];
function check(name, fn) { queue.push([name, fn]); }

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'roomlooks-')); }

// Fake parts that note every call.
function fakes(o) {
  const x = o || {};
  const calls = [];
  const d = {
    dataDir: x.dataDir === undefined ? tmpDir() : x.dataDir,
    log: (s) => calls.push('log ' + s),
    now: () => 1000,
    onChange: () => calls.push('changed'),
    moods: {
      roomView: () => ({ configured: x.wall !== false }),
      set: async (id, opt) => { calls.push('mood ' + id + ' ' + JSON.stringify(opt)); if (x.failWall) throw new Error('no answer'); return { result: 'ok' }; }
    },
    musicLights: {
      setPart: async (b, by) => { calls.push('part ' + JSON.stringify(b) + ' ' + by); if (x.failLamp && b.part === 'lamp') throw new Error('no'); return {}; }
    },
    ha: {
      configured: x.ha !== false,
      service: async (dom, name, body) => { calls.push('ha ' + dom + '.' + name + ' ' + JSON.stringify(body)); return !(x.failKitchen && body.entity_id === x.failKitchen); }
    },
    kitchen: x.kitchen === undefined ? ['light.k2', 'light.k1'] : x.kitchen
  };
  return { d, calls };
}

/* --- pure parts --- */

check('Night light is the first look, with Ian\'s colours', () => {
  const l = rl.lookById('night-light');
  assert.deepStrictEqual([l.name, l.es, l.wall.mood, l.wall.bri], ['Night light', 'Luz nocturna', 'night-light', 30]);
  assert.deepStrictEqual([l.lamp.color, l.lamp.level, l.bars.color, l.bars.level], ['#ff6a14', 2, '#ff6a14', 2]);
  assert.deepStrictEqual(l.kitchen, { colors: [[255, 115, 22]], pct: 5 });
});

check('a one-colour look: every kitchen bulb the same; two colours: first then second', () => {
  assert.deepStrictEqual(rl.kitchenColors(rl.lookById('night-light'), 2), [[255, 115, 22], [255, 115, 22]]);
  assert.deepStrictEqual(rl.kitchenColors({ kitchen: { colors: [[1, 2, 3], [4, 5, 6]] } }, 3), [[1, 2, 3], [4, 5, 6], [1, 2, 3]]);
});

check('KITCHEN_HA_LIGHTS: light ids only, in order, at most four', () => {
  assert.deepStrictEqual(rl.kitchenFromEnv({ KITCHEN_HA_LIGHTS: ' light.a , switch.b,light.c,bad,light.d,light.e,light.f' }), ['light.a', 'light.c', 'light.d', 'light.e']);
  assert.deepStrictEqual(rl.kitchenFromEnv({}), []);
});

check('checkCommand: a look or one switch; anything else refused plainly', () => {
  assert.deepStrictEqual(rl.checkCommand({ look: 'night-light' }), { look: 'night-light' });
  assert.deepStrictEqual(rl.checkCommand({ part: 'kitchen', on: false }), { part: 'kitchen', on: false });
  assert.deepStrictEqual(rl.checkCommand({ part: 'wall', on: 'true' }), { part: 'wall', on: true });
  [null, {}, { look: 'disco' }, { part: 'sofa', on: true }, { part: 'wall', on: 1 }, { look: 'night-light', part: 'wall' }].forEach((b) => {
    assert.throws(() => rl.checkCommand(b), (e) => e.status === 400);
  });
});

/* --- applying a look --- */

check('every part on: the wall mood alone (not paired), lamp, both bars, both kitchen bulbs', async () => {
  const f = fakes();
  const r = await rl.createRoomLooks(f.d).apply('night-light', 'a screen');
  assert.deepStrictEqual(r, { ok: true, result: 'ok', parts: { wall: 'ok', lamp: 'ok', bars: 'ok', kitchen: 'ok' } });
  const did = f.calls.filter((c) => !/^log|^changed/.test(c));
  assert.deepStrictEqual(did, [
    'mood night-light {"bri":30,"pair":false,"keepPair":true}',
    'part {"part":"lamp","on":true,"color":"#ff6a14","level":2} a screen',
    'part {"part":"bar1","on":true,"color":"#ff6a14","level":2} a screen',
    'part {"part":"bar2","on":true,"color":"#ff6a14","level":2} a screen',
    'ha light.turn_on {"entity_id":"light.k2","rgb_color":[255,115,22],"brightness_pct":5}',
    'ha light.turn_on {"entity_id":"light.k1","rgb_color":[255,115,22],"brightness_pct":5}'
  ]);
});

check('a part switched off is left alone; the switches are kept in data/room-looks.json', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('kitchen', false);
  a.setInclude('lamp', false);
  const r = await a.apply('night-light');
  assert.deepStrictEqual(r.parts, { wall: 'ok', lamp: 'left', bars: 'ok', kitchen: 'left' });
  assert.ok(!f.calls.some((c) => /^ha |"part":"lamp"/.test(c)), f.calls.join('\n'));
  // A new start reads them back.
  const b = rl.createRoomLooks(fakes({ dataDir: f.d.dataDir }).d);
  assert.deepStrictEqual(b.view().include, { wall: true, lamp: false, bars: true, kitchen: false });
});

check('every part off: refused, nothing sent', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  rl.PARTS.forEach((p) => a.setInclude(p, false));
  await assert.rejects(a.apply('night-light'), (e) => e.status === 400 && /every part is switched off/.test(e.message));
  assert.ok(!f.calls.some((c) => /^mood|^part|^ha /.test(c)));
});

check('kitchen not set up (no KITCHEN_HA_LIGHTS): can.kitchen false, skipped, the rest still goes', async () => {
  const f = fakes({ kitchen: [] });
  const a = rl.createRoomLooks(f.d);
  assert.strictEqual(a.view().can.kitchen, false);
  const r = await a.apply('night-light');
  assert.deepStrictEqual([r.result, r.parts.kitchen], ['ok', 'skipped']);
});

check('one part failing: the others still go, result partial; a kitchen bulb failing is partial', async () => {
  const f = fakes({ failWall: true, failKitchen: 'light.k1' });
  const r = await rl.createRoomLooks(f.d).apply('night-light');
  assert.deepStrictEqual([r.result, r.parts.wall, r.parts.lamp, r.parts.bars, r.parts.kitchen], ['partial', 'failed', 'ok', 'ok', 'partial']);
});

check('a second pick while one runs waits and sends nothing more', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  const one = a.apply('night-light');
  const two = a.apply('night-light');
  assert.strictEqual((await one).result, 'ok');
  assert.strictEqual((await two).result, 'busy');
  assert.strictEqual(f.calls.filter((c) => /^mood/.test(c)).length, 1);
});

check('view and lines: names in both languages, the switches, the last look', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('bars', false);
  await a.apply('night-light');
  const v = a.view();
  assert.deepStrictEqual(v.parts.map((p) => p.es), ['Pared', 'Lámpara', 'Barras', 'Cocina']);
  assert.deepStrictEqual([v.looks[0].id, v.looks[0].es, v.last.id, v.last.result, v.busy], ['night-light', 'Luz nocturna', 'night-light', 'ok', false]);
  assert.deepStrictEqual(rl.lines(v), ['Whole-room looks: Night light. They change: Wall, Lamp, Kitchen.', 'Last look: Night light (ok).']);
  assert.deepStrictEqual(rl.lines(rl.createRoomLooks(fakes({ kitchen: [] }).d).view()).slice(0, 1), ['Whole-room looks: Night light. They change: Wall, Lamp, Bars, Kitchen (not set up).']);
});

check('log lines hold fixed words only (never an entity id)', async () => {
  const f = fakes();
  const a = rl.createRoomLooks(f.d);
  a.setInclude('wall', false);
  await a.apply('night-light', 'Home Assistant');
  const logs = f.calls.filter((c) => /^log/.test(c));
  assert.deepStrictEqual(logs, ['log room looks: wall left out', 'log room looks: night light (ok; wall left, lamp ok, bars ok, kitchen ok) from Home Assistant']);
});

/* --- the server --- */

function request(port, method, p, body, origin) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json' };
    if (origin) headers.Origin = origin;
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(t); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, text: t, json: json });
      });
    });
    req.on('error', reject);
    req.end(text);
  });
}

check('server: /vibes/include and /vibes/look from a screen, /api/vibes/looks, the "roomlook" command, the live resource', async () => {
  const hubServer = require('./server');
  const mockLights = require('../dev/mock-lights');
  const m = await mockLights.start({});
  const ORIGIN = 'http://tv.example';
  const logs = [];
  const h = hubServer.start({
    token: 'roomlooks-test-token-0123456789', port: 0, host: '127.0.0.1', dataDir: tmpDir(), origins: [ORIGIN],
    log: (s) => logs.push(String(s)),
    ambienceEnv: { HA_URL: m.url, HA_TOKEN: m.token, KITCHEN_HA_LIGHTS: 'light.example_geeni_2,light.example_sengled_2' },
    ambience: { manual: true, timeoutMs: 300 }
  });
  try {
    await h.ready;
    const P = h.port;
    let g = await h.api('GET', '/api/vibes/looks');
    assert.ok(g.body.ok && g.body.roomLooks.can.kitchen === true && g.body.roomLooks.can.wall === false, JSON.stringify(g.body));
    const inc = await request(P, 'POST', '/vibes/include', { part: 'lamp', on: false }, ORIGIN);
    assert.strictEqual(inc.status, 200, inc.text);
    assert.strictEqual(inc.json.roomLooks.include.lamp, false);
    assert.strictEqual((await request(P, 'POST', '/vibes/include', { part: 'sofa', on: false }, ORIGIN)).status, 400);
    const look = await request(P, 'POST', '/vibes/look', { id: 'night-light' }, ORIGIN);
    assert.strictEqual(look.status, 200, look.text);
    assert.deepStrictEqual(look.json.parts, { wall: 'skipped', lamp: 'left', bars: 'ok', kitchen: 'ok' });
    const kit = m.calls.filter((c) => /\/api\/services\/light\/turn_on/.test(c.path) && c.body && /example_(geeni_2|sengled_2)/.test(c.body.entity_id));
    assert.strictEqual(kit.length, 2, JSON.stringify(m.calls.map((c) => c.path)));
    kit.forEach((c) => { assert.deepStrictEqual(c.body.rgb_color, [255, 115, 22]); assert.strictEqual(c.body.brightness_pct, 5); });
    // Home Assistant's command
    const c = await h.api('POST', '/api/command', { type: 'roomlook', data: { part: 'lamp', on: true } });
    assert.ok(c.body.ok && c.body.roomLooks.include.lamp === true, JSON.stringify(c.body));
    assert.strictEqual((await h.api('POST', '/api/command', { type: 'roomlook', data: { look: 'disco' } })).status, 400);
    // The live "vibes" resource carries the switches a moment later.
    await new Promise((res) => setTimeout(res, 300));
    const live = (await request(P, 'GET', '/live/state')).json.resources.vibes;
    assert.ok(live.data.roomLooks && live.data.roomLooks.include.lamp === true && live.data.roomLooks.last.id === 'night-light', JSON.stringify(live.data.roomLooks));
    assert.strictEqual((await request(P, 'GET', '/api/vibes/looks')).status, 401);
    // No entity id or token in a log line.
    logs.forEach((l) => assert.ok(!/example_|mock-ha-token/.test(l), l));
    assert.ok(logs.some((l) => /room looks: night light \(ok; wall skipped, lamp left, bars ok, kitchen ok\) from a screen/.test(l)), logs.join('\n'));
  } finally {
    await new Promise((res) => h.close(res));
    m.close();
  }
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e)); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
