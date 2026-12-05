/*
 * Tests for the room readout (pi/room.js) and the read-only views it is built
 * from in lights/store.js. Run: node pi/room-test.js
 * The server route, ./hub room and the mailbox are checked in pi/ambience-test.js
 * (with a mock Home Assistant and wall) and pi/test.js.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const room = require('./room');
const store = require('./lights/store');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e)); }
}

const T = 1700000000000;
const WALL = { configured: true, id: 'rainforest', name: 'Rainforest', wall: '', fx: '', bri: 60, since: T - 60000, stale: false, by: '' };
const SEEN_ON = { reachable: true, on: true, bri: 153, at: T - 5000 };
const LAMPS_OFF = { on: false, look: '', lookName: '', lookBy: 'preset', by: '', at: 0, offReason: '', gaveWay: [], engine: { running: true, state: 'off', look: '', at: T - 1000 } };
const BULBS = { configured: true, problem: '', lights: [{ name: 'Geeni', on: true, pct: 20, reachable: true }, { name: 'Desk', on: false, pct: 0, reachable: true }], active: 'chill', activeName: 'Chill', last: { scene: 'chill', name: 'Chill', result: 'ok', at: T - 120000 }, seenAt: T - 3000 };

function src(over) {
  return Object.assign({ wall: WALL, wallSeen: SEEN_ON, lamps: LAMPS_OFF, bulbs: BULBS, speaker: { heard: true, gone: false, goneAt: null, at: T - 10000 }, spotify: { connected: true, active: false, status: '', at: T - 30000 } }, over || {});
}

check('every device in order, with the same shape', () => {
  const r = room.build(src(), T);
  assert.deepStrictEqual(r.order, ['wall', 'lamps', 'bulbs', 'speaker', 'spotify']);
  r.order.forEach((id) => {
    const d = r[id];
    assert.strictEqual(d.id, id);
    assert.ok(['hub', 'outside'].indexOf(d.holder) >= 0);
    assert.ok(d.match === true || d.match === false || d.match === null);
    if (d.wanted) assert.deepStrictEqual(Object.keys(d.wanted).sort(), ['at', 'by', 'what']);
    if (d.seen) assert.deepStrictEqual(Object.keys(d.seen).sort(), ['at', 'what']);
  });
  assert.strictEqual(r.at, T);
  assert.strictEqual(r.mismatches, 0);
});

check('wall: a mood held and seen on matches; stale means outside and differs', () => {
  let w = room.build(src(), T).wall;
  assert.deepStrictEqual([w.wanted.what, w.wanted.by, w.wanted.at, w.seen.what, w.holder, w.match], ['mood Rainforest at 60%', 'hub', T - 60000, 'on at 60%', 'hub', true]);
  const r = room.build(src({ wall: Object.assign({}, WALL, { stale: true }), wallSeen: { reachable: true, on: false, bri: 0, at: T } }), T);
  w = r.wall;
  assert.deepStrictEqual([w.seen.what, w.holder, w.match], ['off', 'outside', false]);
  assert.ok(/outside/.test(w.note));
  assert.strictEqual(r.mismatches, 1);
});

check('wall: Lights follow\'s effect names it; Wall off, Wall sections, none; not answering compares nothing', () => {
  let w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', name: 'Juggles', fx: 'juggles', by: 'follow' }) }), T).wall;
  assert.deepStrictEqual([w.wanted.what, w.wanted.by], ['effect Juggles at 60%', 'Lights follow']);
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', wall: 'off' }), wallSeen: { reachable: true, on: false, bri: 0, at: T } }), T).wall;
  assert.deepStrictEqual([w.wanted.what, w.holder, w.match], ['Wall off', 'hub', true]);
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', wall: 'off' }) }), T).wall;
  assert.deepStrictEqual([w.holder, w.match], ['outside', false], 'Wall off but seen on');
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', wall: 'sections' }) }), T).wall;
  assert.deepStrictEqual([w.wanted.what, w.match], ['Wall sections', true]);
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', wall: 'sections' }), wallSeen: { reachable: true, on: false, bri: 0, at: T } }), T).wall;
  assert.deepStrictEqual([w.holder, w.match], ['hub', false], 'Wall sections stays the hub\'s, as Lights follow sees it');
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', name: 'Saved', fx: 'saved-1', bri: null }) }), T).wall;
  assert.strictEqual(w.wanted.what, 'effect Saved', 'no brightness, no "at null%"');
  w = room.build(src({ wall: Object.assign({}, WALL, { id: 'off', wall: '' }) }), T).wall;
  assert.deepStrictEqual([w.wanted, w.holder, w.match], [null, 'outside', null]);
  w = room.build(src({ wallSeen: { reachable: false, on: true, bri: 9, at: T } }), T).wall;
  assert.deepStrictEqual([w.seen.what, w.match], ['not answering', null]);
  w = room.build(src({ wall: { configured: false } }), T).wall;
  assert.deepStrictEqual([w.wanted, w.seen, w.match, w.note], [null, null, null, 'not set up']);
});

check('lamp and bars: music lights on match a running engine; a preset matches what the engine paints', () => {
  const on = Object.assign({}, LAMPS_OFF, { on: true, by: 'Lights follow', at: T - 9000, engine: { running: true, state: 'playing', look: '', at: T - 1000 } });
  let l = room.build(src({ lamps: on }), T).lamps;
  assert.deepStrictEqual([l.wanted.what, l.wanted.by, l.holder, l.match], ['music lights on', 'Lights follow', 'hub', true]);
  l = room.build(src({ lamps: Object.assign({}, on, { onAt: T - 500, engine: { running: true, state: 'off', look: '', at: T - 900 } }) }), T).lamps;
  assert.strictEqual(l.match, null, 'the engine has not reported since the switch on');
  l = room.build(src({ lamps: Object.assign({}, on, { engine: { running: false, at: T - 60000 } }) }), T).lamps;
  assert.deepStrictEqual([l.seen.what, l.match], ['engine not reporting', false]);
  const look = Object.assign({}, LAMPS_OFF, { look: 'mood-xmas', lookName: 'Christmas', lookBy: 'mood', by: 'you', at: T - 5000, engine: { running: true, state: 'off', look: 'mood-xmas', at: T } });
  l = room.build(src({ lamps: look }), T).lamps;
  assert.deepStrictEqual([l.wanted.what, l.wanted.by, l.seen.what, l.match], ['mood look Christmas', 'mood', 'engine idle, painting Christmas', true]);
  l = room.build(src({ lamps: Object.assign({}, look, { engine: { running: true, state: 'off', look: '', at: T } }) }), T).lamps;
  assert.strictEqual(l.match, false);
  l = room.build(src({ lamps: Object.assign({}, LAMPS_OFF, { offReason: 'gave-way', gaveWay: ['lamp'] }) }), T).lamps;
  assert.deepStrictEqual([l.wanted, l.holder, l.match, l.note], [null, 'outside', null, 'music lights off: lamp set another way']);
  l = room.build(src({ lamps: Object.assign({}, LAMPS_OFF, { offReason: 'gave-way', gaveWay: ['lamp'], follow: true, followPaused: true }) }), T).lamps;
  assert.strictEqual(l.note, 'music lights off: lamp set another way; Lights follow paused');
  l = room.build(src({ lamps: Object.assign({}, LAMPS_OFF, { follow: true, followPaused: false }) }), T).lamps;
  assert.strictEqual(l.note, undefined, 'follow going: no note');
});

check('room bulbs: the hub\'s scene still holding matches; a change since is Home Assistant\'s (no difference); no scene compares nothing', () => {
  let b = room.build(src(), T).bulbs;
  assert.deepStrictEqual([b.wanted.what, b.wanted.at, b.seen.what, b.holder, b.match], ['scene Chill', T - 120000, '1 of 2 on', 'hub', true]);
  b = room.build(src({ bulbs: Object.assign({}, BULBS, { active: null }) }), T).bulbs;
  assert.deepStrictEqual([b.holder, b.match, b.note], ['outside', null, 'changed outside the hub since the scene'], 'Home Assistant owns the bulbs: not a difference');
  b = room.build(src({ bulbs: Object.assign({}, BULBS, { active: null, last: null }) }), T).bulbs;
  assert.deepStrictEqual([b.wanted, b.match], [null, null]);
  b = room.build(src({ bulbs: Object.assign({}, BULBS, { problem: 'unreachable' }) }), T).bulbs;
  assert.deepStrictEqual([b.seen.what, b.match], ['Home Assistant not answering (unreachable)', null]);
  b = room.build(src({ bulbs: Object.assign({}, BULBS, { lights: [{ name: 'A', on: false, reachable: false }, { name: 'B', on: true, reachable: true }] }) }), T).bulbs;
  assert.strictEqual(b.seen.what, '1 of 2 on, 1 not answering');
});

check('speaker and Spotify: gone differs and wants Spotify paused; no word yet compares nothing', () => {
  let r = room.build(src(), T);
  assert.deepStrictEqual([r.speaker.seen.what, r.speaker.match, r.spotify.wanted, r.spotify.seen.what, r.spotify.holder], ['connected', true, null, 'not on Home Hub', 'outside']);
  r = room.build(src({ speaker: { heard: true, gone: true, goneAt: T - 2000, at: T - 2000 }, spotify: { connected: true, active: true, status: 'paused', at: T } }), T);
  assert.deepStrictEqual([r.speaker.seen.what, r.speaker.match, r.spotify.wanted.what, r.spotify.wanted.by, r.spotify.holder, r.spotify.match], ['disconnected', false, 'paused (speaker away)', 'speaker', 'hub', true]);
  r = room.build(src({ speaker: { heard: true, gone: true, goneAt: T, at: T }, spotify: { connected: true, active: true, status: 'playing', at: T } }), T);
  assert.strictEqual(r.spotify.match, false);
  assert.strictEqual(r.mismatches, 2);
  r = room.build(src({ speaker: { heard: false }, spotify: {} }), T);
  assert.deepStrictEqual([r.speaker.seen.what, r.speaker.match, r.spotify.seen.what], ['no report since the hub started', null, 'Soloist not connected']);
  r = room.build(src({ speaker: { heard: true, gone: false, at: T - room.SPEAKER_QUIET_MS - 1 } }), T);
  assert.deepStrictEqual([r.speaker.seen.what, r.speaker.match], ['no recent report', null]);
});

check('lines: a head line, then one per device with ago times (no clock times)', () => {
  const r = room.build(src({ wall: Object.assign({}, WALL, { stale: true }) }), T);
  const ls = room.lines(r, T);
  assert.strictEqual(ls.length, 6);
  assert.strictEqual(ls[0], 'Room: 1 of 5 differ from what the hub wants.');
  assert.strictEqual(ls[1], 'Plant wall: wants mood Rainforest at 60%, asked by hub (1 min ago); sees on at 60% (5 s ago); held outside the hub; DIFFERS (changed outside the hub since).');
  assert.ok(/^Spotify: wants nothing; sees not on Home Hub \(30 s ago\); held outside the hub; nothing to compare\.$/.test(ls[5]), ls[5]);
  ls.forEach((l) => assert.ok(!/\d\d:\d\d/.test(l), 'no clock time: ' + l));
  assert.deepStrictEqual(room.lines(null), ['Room: the server does not know this yet (update the Pi).']);
  assert.deepStrictEqual([room.ago(T - 7200000, T), room.ago(T - 3 * 86400000, T), room.ago(null, T)], ['2 h ago', '3 days ago', '']);
});

check('lights store roomView: who switched on and when; a Moods look is "mood"; changes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-test-'));
  let t = T;
  const s = store.createStore({ dataDir: dir, now: () => t, extraLooks: () => [{ id: 'mood-x', name: 'Mood X', lamp: {}, bars: {} }] });
  const before = JSON.stringify(s.settings());
  let v = s.roomView();
  assert.deepStrictEqual([v.on, v.look, v.engine.running], [false, '', false]);
  assert.strictEqual(JSON.stringify(s.settings()), before, 'reading changes nothing');
  t += 1000;
  s.followSwitch(true);
  v = s.roomView();
  assert.deepStrictEqual([v.on, v.by, v.at], [true, 'Lights follow switch', T + 1000]);
  t += 1000;
  s.change({ palette: s.settings().palette });
  assert.deepStrictEqual([s.roomView().by, s.roomView().at], ['Lights follow switch', T + 1000], 'a dial change keeps who switched on');
  s.change({ on: false });
  t += 1000;
  s.change({ look: 'mood-x' });
  v = s.roomView();
  assert.deepStrictEqual([v.on, v.look, v.lookName, v.lookBy, v.at], [false, 'mood-x', 'Mood X', 'mood', T + 3000]);
  s.engineReport({ state: 'off', look: 'mood-x', lights: ['lamp', 'bars'] });
  v = s.roomView();
  assert.deepStrictEqual([v.engine.running, v.engine.look, v.engine.at], [true, 'mood-x', T + 3000]);
  t += store.ENGINE_STALE_MS + 1;
  assert.strictEqual(s.roomView().engine.running, false);
  const builtIn = s.status().looks[0].id;
  s.change({ look: builtIn });
  assert.deepStrictEqual([s.roomView().lookBy, s.roomView().by], ['preset', 'you']);
  s.change({ look: s.status().looks[1].id }, 'mood');
  assert.deepStrictEqual([s.roomView().lookBy, s.roomView().by], ['mood', 'mood'], 'a library preset Moods paired is the mood\'s');
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
