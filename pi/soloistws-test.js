/*
 * Tests for Spotify Soloist's local events (soloistws.js) and how the hub
 * uses them: Up next on Now Playing, a quick Spotify check, and music lights
 * that follow a start on the Pi's speaker. Run from the repo root with:
 *
 *   node pi/soloistws-test.js
 *
 * A stand-in WebSocket plays Soloist; dev/mock-spotify.js plays Spotify. No
 * network, no real Spotify, no fixed times or time zones.
 */
'use strict';

const http = require('http');
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const hubServer = require('./server');
const soloistws = require('./soloistws');
const mockSpotify = require('../dev/mock-spotify');

const TOKEN = 'test-token-0123456789abcdef-long-enough';
const CLIENT_ID = 'testclientid0123456789abcdef0123';
const CLIENT_SECRET = 'testsecretDONOTLEAK0123456789abc';
let passed = 0;
let failed = 0;
const tmpDirs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

async function until(fn, what) {
  for (let i = 0; i < 300; i++) {
    if (await fn()) return;
    await sleep(15);
  }
  throw new Error('timed out waiting for ' + what);
}

// A stand-in for the WebSocket Soloist opens. Each new one is FakeWS.last.
function makeFake(opts) {
  const o = opts || {};
  function FakeWS(url) {
    FakeWS.last = this;
    FakeWS.made.push(url);
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    setImmediate(() => {
      if (o.refuse) { this.readyState = 3; if (this.onclose) this.onclose(); return; }
      this.readyState = 1;
      if (this.onopen) this.onopen();
    });
  }
  FakeWS.made = [];
  FakeWS.prototype.send = function (t) { this.sent.push(JSON.parse(t)); };
  FakeWS.prototype.close = function () { this.readyState = 3; if (this.onclose) this.onclose(); };
  FakeWS.prototype.say = function (m) { this.onmessage({ data: JSON.stringify(m) }); };
  return FakeWS;
}

const entity = (id, title, artist) => ({
  uri: 'spotify:track:' + id, entity_type: 'track',
  decorations: { identity: { name: title }, creators: artist ? [{ decorations: { identity: { name: artist } } }] : [] }
});

function request(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    const b = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    if (b) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = b.length; }
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, text: text, json: json });
      });
    });
    req.on('error', reject);
    if (b) req.write(b);
    req.end();
  });
}

function approve(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { res.resume(); resolve(res.headers.location || ''); }).on('error', reject);
  });
}

async function main() {
  /* ---------- the link by itself ---------- */

  await check('settings: 127.0.0.1 only, SOLOIST_WS_PORT, SOLOIST_EVENTS=off', () => {
    assert.deepStrictEqual(soloistws.configFromEnv({}), { enabled: true, url: 'ws://127.0.0.1:8099' });
    assert.strictEqual(soloistws.configFromEnv({ SOLOIST_WS_PORT: '9100' }).url, 'ws://127.0.0.1:9100');
    assert.strictEqual(soloistws.configFromEnv({ SOLOIST_WS_PORT: 'nope' }).url, 'ws://127.0.0.1:8099');
    assert.strictEqual(soloistws.configFromEnv({ SOLOIST_EVENTS: 'OFF' }).enabled, false);
  });

  await check('reads songs: title, artists joined, an episode\'s show, odd URIs dropped', () => {
    const t = soloistws.readItem({ uri: 'spotify:track:abc123', decorations: { identity: { name: 'Él\n' }, creators: [
      { decorations: { identity: { name: 'Zoé' } } }, { decorations: { identity: { name: 'Ñengo' } } }] } });
    assert.deepStrictEqual(t, { uri: 'spotify:track:abc123', title: 'Él', artist: 'Zoé, Ñengo' });
    const ep = soloistws.readItem({ uri: 'spotify:episode:e1', decorations: { identity: { name: 'Ep 4' }, parent: { entity: { decorations: { identity: { name: 'The Show' } } } } } });
    assert.strictEqual(ep.artist, 'The Show');
    assert.strictEqual(soloistws.readItem({ uri: 'javascript:alert(1)', decorations: { identity: { name: 'x' } } }).uri, '');
    assert.deepStrictEqual(soloistws.readItem(null), { uri: '', title: '', artist: '' });
    const up = soloistws.readUpcoming([1, 2, 3, 4, 5].map((n) => ({ uid: 'u' + n, item: entity('t' + n, 'Song ' + n, 'A') })));
    assert.strictEqual(up.length, 3);
    assert.deepStrictEqual(up[0], { title: 'Song 1', artist: 'A' });
  });

  await check('events: asks for the state and queue once signed in; play, pause, song, queue', async () => {
    const WS = makeFake();
    const seen = [];
    const logs = [];
    const link = soloistws.createLink({ WebSocket: WS, log: (s) => logs.push(s), changed: (st, what) => seen.push(what + ':' + st.status) });
    link.start();
    await until(() => link.state().connected, 'connect');
    assert.strictEqual(WS.made[0], 'ws://127.0.0.1:8099');
    const ws = WS.last;
    ws.say({ type: 'auth_state', logged_in: true, is_active: true, device_name: 'Home Hub' });
    assert.deepStrictEqual(ws.sent.map((m) => m.command), ['get_state', 'get_queue']);
    assert.strictEqual(ws.sent[1].limit, 3);
    ws.say({ type: 'playback_state', status: 'paused', item: entity('aaa', 'First', 'X'), is_active: true });
    ws.say({ type: 'playback_changed', status: 'playing' });
    ws.say({ type: 'playback_changed', status: 'playing' });          // no change: no call
    const asked = ws.sent.length;
    ws.say({ type: 'track_changed', item: entity('bbb', 'Second', 'Y') });
    assert.deepStrictEqual(ws.sent.slice(asked).map((m) => m.command), ['get_queue'], 'a new song asks for the queue again');
    ws.say({ type: 'queue_changed', previous: [], upcoming: [{ uid: '1', source: 'queue', item: entity('ccc', 'Third', 'Z') }] });
    ws.say({ type: 'position_sync', position_ms: 10, timestamp_ms: 1, speed: 1 });
    ws.say('not json');
    assert.deepStrictEqual(seen, ['connect:', 'login:', 'song:paused', 'status:paused', 'status:playing', 'song:playing', 'queue:playing']);
    const st = link.state();
    assert.strictEqual(st.title, 'Second');
    assert.deepStrictEqual(st.upcoming, [{ title: 'Third', artist: 'Z' }]);
    assert.strictEqual(link.plays('bbb'), true);
    assert.strictEqual(link.plays('spotify:track:bbb'), true);
    assert.strictEqual(link.plays('aaa'), false);
    ws.say({ type: 'playback_changed', status: 'idle' });
    assert.strictEqual(link.plays('bbb'), false);
    assert.ok(logs.join('\n').indexOf('Second') < 0, 'never logs a song');
    link.close();
  });

  await check('pause(): sends the pause command only when signed in and playing or buffering', async () => {
    const WS = makeFake();
    const link = soloistws.createLink({ WebSocket: WS });
    assert.strictEqual(link.pause(), false, 'not connected');
    link.start();
    await until(() => link.state().connected, 'connect');
    const ws = WS.last;
    const pauses = () => ws.sent.filter((m) => m.command === 'pause').length;
    ws.say({ type: 'playback_changed', status: 'playing' });
    assert.strictEqual(link.pause(), false, 'not signed in');
    ws.say({ type: 'auth_state', logged_in: true, is_active: true });
    ws.say({ type: 'playback_changed', status: 'paused' });
    assert.strictEqual(link.pause(), false, 'already paused');
    ws.say({ type: 'playback_changed', status: 'buffering' });
    assert.strictEqual(link.pause(), true);
    ws.say({ type: 'playback_changed', status: 'playing' });
    assert.strictEqual(link.pause(), true);
    assert.strictEqual(pauses(), 2);
    assert.deepStrictEqual(ws.sent.filter((m) => m.command === 'pause')[0], { type: 'command', command: 'pause' });
    ws.say({ type: 'device_changed', is_active: false });
    assert.strictEqual(link.pause(), false, 'another speaker plays (Echo, phone, browser)');
    assert.strictEqual(pauses(), 2);
    link.close();
  });

  await check('Soloist not there: tries again, slower each time, says so once', async () => {
    const WS = makeFake({ refuse: true });
    const logs = [];
    const link = soloistws.createLink({ WebSocket: WS, log: (s) => logs.push(s), retryMs: [5, 10, 20] });
    link.start();
    await until(() => WS.made.length >= 4, 'retries');
    link.close();
    const n = WS.made.length;
    await sleep(60);
    assert.strictEqual(WS.made.length, n, 'stops trying once closed');
    assert.strictEqual(logs.filter((l) => /no local events yet/.test(l)).length, 1);
  });

  await check('a closed link forgets the song and tries again', async () => {
    const WS = makeFake();
    const seen = [];
    const link = soloistws.createLink({ WebSocket: WS, retryMs: [5], changed: (st, what) => seen.push(what) });
    link.start();
    await until(() => link.state().connected, 'connect');
    WS.last.say({ type: 'auth_state', logged_in: true, is_active: true });
    WS.last.say({ type: 'playback_state', status: 'playing', item: entity('aaa', 'First', 'X') });
    WS.last.close();
    assert.strictEqual(link.state().title, '');
    assert.strictEqual(link.plays('aaa'), false);
    await until(() => WS.made.length === 2 && link.state().connected, 'reconnect');
    assert.deepStrictEqual(seen.slice(-2), ['disconnect', 'connect']);
    link.close();
  });

  /* ---------- in the hub ---------- */

  const mock = await mockSpotify.start({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  const ENV = { SPOTIFY_CLIENT_ID: CLIENT_ID, SPOTIFY_CLIENT_SECRET: CLIENT_SECRET, SPOTIFY_REDIRECT_URI: 'http://127.0.0.1:8097/spotify/callback' };
  const WS = makeFake();
  const logs = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-soloist-'));
  tmpDirs.push(dir);
  const h = hubServer.start({
    token: TOKEN, port: 0, host: '127.0.0.1', dataDir: dir, log: (s) => logs.push(s),
    spotifyEnv: ENV, spotify: { accounts: mock.url, api: mock.url, vibe: mock.url, allowHttp: true, manual: true },
    soloist: { WebSocket: WS, retryMs: [5] }
  });
  await h.ready;
  const api = (method, p, body) => request(h.port, method, p, body);
  const np = async () => (await request(h.port, 'GET', '/live/state')).json.resources.nowplaying.data;
  const lightsOn = async () => (await api('GET', '/api/lights')).json.settings.on;

  try {
    const l = await api('POST', '/api/spotify/login', {});
    await api('POST', '/api/spotify/code', { input: await approve(l.json.url) });
    await api('POST', '/api/spotify/refresh', {});
    await until(async () => (await np()).state === 'playing', 'Spotify playing');
    await until(() => WS.last && WS.last.readyState === 1, 'the hub connects');
    const ws = WS.last;
    const first = (await np()).track;
    ws.say({ type: 'auth_state', logged_in: true, is_active: true, device_name: 'Home Hub' });

    await check('hub: the first word after connecting (a restart mid-song) does not switch the lights on', async () => {
      assert.strictEqual((await api('POST', '/api/lights', { follow: true })).status, 200);
      ws.say({ type: 'playback_state', status: 'playing', item: entity(first.id, first.title, first.artist), is_active: true });
      await sleep(30);
      assert.strictEqual(await lightsOn(), false);
    });

    await check('hub: Up next on Now Playing when the Pi\'s speaker plays that song', async () => {
      ws.say({ type: 'queue_changed', previous: [], upcoming: [
        { uid: '1', source: 'context', item: entity('n1', 'Canción para una mañana de otoño', 'María José Peñalosa') },
        { uid: '2', source: 'context', item: entity('n2', 'Two', 'B') }] });
      await until(async () => (await np()).next.length === 2, 'Up next');
      assert.deepStrictEqual((await np()).next[0], { title: 'Canción para una mañana de otoño', artist: 'María José Peñalosa' });
      const status = (await api('GET', '/api/status')).json.soloist;
      assert.deepStrictEqual(status, { connected: true, loggedIn: true, active: true, status: 'playing' });
    });

    await check('hub: a song the Pi\'s speaker is not playing has no Up next', async () => {
      ws.say({ type: 'track_changed', item: entity('somethingelse', 'Other', 'O') });
      await until(async () => (await np()).next.length === 0, 'Up next gone');
    });

    await check('hub: pause then play asks Spotify at once and, with follow on, switches music lights on', async () => {
      ws.say({ type: 'track_changed', item: entity(first.id, first.title, first.artist) });
      ws.say({ type: 'playback_changed', status: 'paused' });
      await sleep(20);
      assert.strictEqual(await lightsOn(), false);
      const before = mock.calls.player;
      ws.say({ type: 'playback_changed', status: 'playing' });
      await until(lightsOn, 'music lights on');
      await until(() => mock.calls.player > before, 'a Spotify check within a second');
      assert.ok(logs.some((s) => /switched on \(Spotify started on the Pi's speaker\)/.test(s)));
    });

    await check('hub: a start that buffers first (paused, buffering, playing) still switches the lights on', async () => {
      await api('POST', '/api/lights', { on: false });
      ws.say({ type: 'playback_changed', status: 'paused' });
      ws.say({ type: 'playback_changed', status: 'buffering' });
      await sleep(20);
      assert.strictEqual(await lightsOn(), false);
      ws.say({ type: 'playback_changed', status: 'playing' });
      await until(lightsOn, 'music lights on');
    });

    await check('hub: follow ignores another speaker; a hand-over to Home Hub mid-song is a start', async () => {
      await api('POST', '/api/lights', { on: false });
      ws.say({ type: 'playback_changed', status: 'paused' });
      ws.say({ type: 'device_changed', is_active: false });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(30);
      assert.strictEqual(await lightsOn(), false, 'an Echo playing leaves the lights alone');
      ws.say({ type: 'playback_state', status: 'playing', item: entity(first.id, first.title, first.artist), is_active: true });
      await until(lightsOn, 'music lights on after the hand-over');
    });

    await check('hub: follow off leaves the lights alone', async () => {
      await api('POST', '/api/lights', { on: false });
      await api('POST', '/api/lights', { follow: false });
      ws.say({ type: 'playback_changed', status: 'paused' });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(30);
      assert.strictEqual(await lightsOn(), false);
    });

    const pauses = () => ws.sent.filter((m) => m.type === 'command' && m.command === 'pause').length;

    await check('hub: a "gone" as the first word after a hub start pauses Spotify but leaves music lights alone', async () => {
      await api('POST', '/api/lights', { on: true });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(20);
      const before = pauses();
      const r = await api('POST', '/api/speaker', { state: 'gone' });
      assert.deepStrictEqual(r.json, { ok: true, speaker: 'gone', paused: true, lightsOff: false });
      assert.strictEqual(pauses(), before + 1);
      assert.strictEqual(await lightsOn(), true);
      await api('POST', '/api/speaker', { state: 'ok' });
    });

    await check('hub: the speaker going away pauses Spotify and switches music lights off', async () => {
      await api('POST', '/api/lights', { on: true });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(20);
      const before = pauses();
      const r = await api('POST', '/api/speaker', { state: 'gone' });
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json, { ok: true, speaker: 'gone', paused: true, lightsOff: true });
      assert.strictEqual(pauses(), before + 1);
      assert.strictEqual(await lightsOn(), false);
      assert.strictEqual((await api('GET', '/api/lights')).json.settings.offReason, 'speaker');
      assert.strictEqual((await api('GET', '/api/status')).json.speaker, 'gone');
      assert.ok(logs.some((s) => s.endsWith('speaker: disconnected, Spotify paused, music lights off')));
    });

    await check('hub: "gone" again (the 30 s repeat) does nothing more', async () => {
      ws.say({ type: 'playback_changed', status: 'paused' });
      const before = pauses();
      const r = await api('POST', '/api/speaker', { state: 'gone' });
      assert.deepStrictEqual(r.json, { ok: true, speaker: 'gone' });
      assert.strictEqual(pauses(), before);
    });

    await check('hub: Spotify started while the speaker is away is paused again, lights stay off', async () => {
      await api('POST', '/api/lights', { follow: true });
      const before = pauses();
      ws.say({ type: 'playback_changed', status: 'playing' });
      await until(() => pauses() === before + 1, 'a second pause');
      await sleep(20);
      assert.strictEqual(await lightsOn(), false);
      assert.ok(logs.some((s) => s.endsWith('speaker: Spotify started while the speaker is off, paused')));
    });

    await check('hub: speaker back resumes nothing; a later start plays and follows as before', async () => {
      ws.say({ type: 'playback_changed', status: 'paused' });
      const before = pauses();
      const r = await api('POST', '/api/speaker', { state: 'ok' });
      assert.deepStrictEqual(r.json, { ok: true, speaker: 'ok' });
      assert.strictEqual(pauses(), before);
      assert.strictEqual(await lightsOn(), false);
      assert.strictEqual((await api('GET', '/api/status')).json.speaker, 'ok');
      assert.ok(logs.some((s) => s.endsWith('speaker: connected again (nothing resumes)')));
      ws.say({ type: 'playback_changed', status: 'playing' });
      await until(lightsOn, 'music lights on (follow)');
      assert.strictEqual(pauses(), before);
      await api('POST', '/api/lights', { on: false });
      await api('POST', '/api/lights', { follow: false });
    });

    await check('hub: another speaker playing while the Pi speaker is away is never paused', async () => {
      await api('POST', '/api/speaker', { state: 'gone' });
      ws.say({ type: 'device_changed', is_active: false });
      const before = pauses();
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(30);
      assert.strictEqual(pauses(), before);
      ws.say({ type: 'playback_changed', status: 'paused' });
      await api('POST', '/api/speaker', { state: 'ok' });
      const r = await api('POST', '/api/speaker', { state: 'gone' });
      assert.strictEqual(r.json.paused, false);
      assert.strictEqual(pauses(), before);
      ws.say({ type: 'device_changed', is_active: true });
      await api('POST', '/api/speaker', { state: 'ok' });
    });

    await check('hub: a hand-over to Home Hub while the speaker is away is paused', async () => {
      await api('POST', '/api/speaker', { state: 'gone' });
      ws.say({ type: 'device_changed', is_active: false });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(20);
      const before = pauses();
      ws.say({ type: 'playback_state', status: 'playing', is_active: true });
      await until(() => pauses() > before, 'a pause after the hand-over');
      const mid = pauses();
      ws.say({ type: 'playback_changed', status: 'paused' });
      ws.say({ type: 'device_changed', is_active: false });
      ws.say({ type: 'playback_changed', status: 'playing' });
      await sleep(20);
      ws.say({ type: 'auth_state', logged_in: true, is_active: true });
      await until(() => pauses() > mid, 'a pause after auth_state says Home Hub');
      ws.say({ type: 'playback_changed', status: 'paused' });
      await api('POST', '/api/speaker', { state: 'ok' });
    });

    await check('hub: speaker gone with nothing playing and lights off: only a log line', async () => {
      ws.say({ type: 'playback_changed', status: 'paused' });
      const before = pauses();
      const r = await api('POST', '/api/speaker', { state: 'gone' });
      assert.deepStrictEqual(r.json, { ok: true, speaker: 'gone', paused: false, lightsOff: false });
      assert.strictEqual(pauses(), before);
      assert.ok(logs[logs.length - 1].endsWith(' speaker: disconnected'));
      await api('POST', '/api/speaker', { state: 'ok' });
    });

    await check('hub: a bad speaker report is refused', async () => {
      assert.strictEqual((await api('POST', '/api/speaker', { state: 'maybe' })).status, 400);
      assert.strictEqual((await api('POST', '/api/speaker', {})).status, 400);
      assert.strictEqual((await api('GET', '/api/speaker')).status, 405);
    });

    await check('hub: songs and the queue never reach the log', () => {
      const all = logs.join('\n');
      ['Canción', 'Peñalosa', 'Other', first.title].forEach((w) => assert.ok(all.indexOf(w) < 0, w + ' in the log'));
    });
  } finally {
    await new Promise((r) => h.close(r));
    mock.close();
  }

  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* fine */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
