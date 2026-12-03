/*
 * Tests for AWWS Reach from the site's database (reach.js) and how the hub
 * server stores it. Run from the repo root with:
 *
 *   node pi/reach-test.js
 *
 * No network: the D1 query is a fake. Dates are built from fixed UTC days,
 * never the clock or a time zone. Prints one line per check, then
 * "N passed, 0 failed". Only what ships with Node is used.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const reach = require('./reach');
const awws = require('./awws');
const hubServer = require('./server');

let passed = 0;
let failed = 0;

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

const TOKEN = 'test-token-0123456789abcdef-long-enough';
const D1_TOKEN = 'd1-fake-token-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
const NOW = Date.parse('2026-12-03T00:30:00Z');
const tmpDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-reach-'));
  tmpDirs.push(d);
  return d;
}

const ROWS = [
  { kind: 'visits', day: '2026-12-02', k: 'direct', n: 1 },
  { kind: 'visits', day: '2026-12-01', k: 'direct', n: 1 },
  { kind: 'visits', day: '2026-11-19', k: 'l.instagram.com', n: 2 },
  { kind: 'visits', day: '2026-11-11', k: 'google.com', n: 1 },
  { kind: 'visits', day: '2026-11-11', k: 'direct', n: 3 },
  { kind: 'buyClicks', day: '2026-11-26', k: 'A Made Up Book', n: 1 },
  { kind: 'buyClicks', day: '2026-11-05', k: 'A Made Up Book', n: 9 },
  { kind: 'scans', day: '2026-11-09', k: 'maple-school-flier', n: 2 },
  { kind: 'scans', day: '2026-11-09', k: 'qr-otter', n: 1 },
  { kind: 'scans', day: '2026-11-24', k: 'test-buy-check', n: 2 },
  { kind: 'scans', day: '2026-07-01', k: 'qr-otter', n: 5 },       // before the window
  { kind: 'nonsense', day: '2026-11-09', k: 'x', n: 1 },
  { kind: 'visits', day: 'yesterday', k: 'direct', n: 1 },
  { kind: 'visits', day: '2026-11-30', k: 'direct', n: 0 }
];

async function main() {
  await check('config: off without a token, defaults for the ids, minutes clamped', () => {
    let c = reach.configFromEnv({});
    assert.strictEqual(c.configured, false);
    assert.strictEqual(c.problem, 'no AWWS_D1_TOKEN in .env');
    c = reach.configFromEnv({ AWWS_D1_TOKEN: D1_TOKEN });
    assert.strictEqual(c.configured, true);
    assert.strictEqual(c.account, reach.DEFAULT_ACCOUNT);
    assert.strictEqual(c.database, reach.DEFAULT_DATABASE);
    assert.strictEqual(c.minutes, 30);
    assert.strictEqual(reach.configFromEnv({ AWWS_D1_TOKEN: D1_TOKEN, AWWS_REACH_MINUTES: '5' }).minutes, 30);
    assert.strictEqual(reach.configFromEnv({ AWWS_D1_TOKEN: D1_TOKEN, AWWS_REACH_MINUTES: '60' }).minutes, 60);
    c = reach.configFromEnv({ AWWS_D1_TOKEN: 'has spaces in it' });
    assert.strictEqual(c.configured, false);
    assert.ok(c.problem.indexOf('has spaces') < 0, 'the problem never repeats the token');
  });

  await check('labels: known sites by name, direct kept as a word, codes made readable', () => {
    assert.strictEqual(reach.label('visits', 'direct'), 'direct');
    assert.strictEqual(reach.label('visits', 'l.instagram.com'), 'Instagram');
    assert.strictEqual(reach.label('visits', 'google.co.uk'), 'Google');
    assert.strictEqual(reach.label('visits', 'example.org'), 'example.org');
    assert.strictEqual(reach.label('scans', 'qr-otter'), 'Otter QR');
    assert.strictEqual(reach.label('scans', 'maple-school-flier'), 'Maple school flier');
    assert.strictEqual(reach.label('scans', 'other'), 'other');
    assert.strictEqual(reach.label('buyClicks', ''), 'other');
    assert.strictEqual(reach.label('visits', 'www.goodreads.com'), 'goodreads.com', 'www. is dropped');
    assert.strictEqual(reach.label('scans', 'see-www.x'), 'other', 'anything link-like becomes other');
  });

  await check('buildReach: week and last week, 28 days, scans by code, tests and bad rows left out', () => {
    const r = reach.buildReach(ROWS, NOW, { subscribers: 2, subscribersAsOf: '2026-11-16' });
    // The site's day is the UTC day: 2026-12-03.
    assert.strictEqual(r.timeline.end, '2026-12-03');
    assert.strictEqual(r.timeline.start, '2026-11-05');
    assert.deepStrictEqual(r.visits.days.length, 28);
    assert.strictEqual(r.visits.week, 2);   // Nov 27 to Dec 3
    assert.strictEqual(r.visits.prev, 0);   // Nov 20 to Nov 26
    assert.strictEqual(r.buyClicks.week, 0);
    assert.strictEqual(r.buyClicks.prev, 1);
    assert.deepStrictEqual(r.scans, [{ school: 'Maple school flier', count: 2 }, { school: 'Otter QR', count: 1 }]);
    assert.strictEqual(r.subscribers, 2);
    assert.strictEqual(r.subscribersAsOf, '2026-11-16');
    const nov11 = r.timeline.days.find((d) => d.day === '2026-11-11');
    assert.deepStrictEqual(nov11, { day: '2026-11-11', visits: 4, buyClicks: 0, scans: 0,
      from: [{ kind: 'visits', what: 'direct', n: 3 }, { kind: 'visits', what: 'Google', n: 1 }] });
    assert.ok(!r.timeline.days.some((d) => d.day === '2026-11-24'), 'test codes never count');
    assert.ok(!r.timeline.days.some((d) => d.day === '2026-11-30'), 'a day of zeros is left out');
    const days = r.timeline.days.map((d) => d.day);
    assert.deepStrictEqual(days, days.slice().sort(), 'oldest first');
  });

  await check('buildReach: what it builds passes the Pi\'s own snapshot check unchanged', () => {
    const r = reach.buildReach(ROWS, NOW, null);
    const n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.deepStrictEqual(n.rejected, []);
    assert.deepStrictEqual(n.sections.reach, r);
  });

  await check('buildReach: nothing at all still makes a valid section', () => {
    const r = reach.buildReach([], NOW, null);
    assert.deepStrictEqual(r.timeline, { start: '2026-12-03', end: '2026-12-03', days: [] });
    assert.strictEqual(r.scans, undefined);
    const n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.deepStrictEqual(n.rejected, []);
  });

  await check('awws check: a timeline day outside start..end, or a bad kind, is refused by name', () => {
    const base = () => reach.buildReach(ROWS, NOW, null);
    let r = base();
    r.timeline.days[0].day = '2026-12-04';
    let n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.strictEqual(n.rejected[0].section, 'reach');
    assert.ok(/timeline/.test(n.rejected[0].error), n.rejected[0].error);
    r = base();
    r.timeline.days[0].from = [{ kind: 'likes', what: 'x', n: 1 }];
    n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.ok(/kind/.test(n.rejected[0].error), n.rejected[0].error);
    r = base();
    r.timeline.days[0].from = [{ kind: 'visits', what: 'see https://example.org', n: 1 }];
    n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.strictEqual(n.rejected.length, 1, 'links are refused here as everywhere');
  });

  await check('buildReach: a www. host still passes the Pi\'s check', () => {
    const r = reach.buildReach([{ kind: 'visits', day: '2026-12-02', k: 'www.goodreads.com', n: 3 }], NOW, null);
    const n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.deepStrictEqual(n.rejected, []);
  });

  await check('buildReach: busy days stay inside the size budget, sources only for six weeks', () => {
    const rows = [];
    for (let d = 0; d < 120; d++) {
      const day = new Date(NOW - d * 86400000).toISOString().slice(0, 10);
      for (let k = 0; k < 8; k++) rows.push({ kind: 'visits', day: day, k: 'some-long-referrer-name-' + k + '.example.org', n: 5 + k });
      rows.push({ kind: 'scans', day: day, k: 'qr-a-rather-long-flier-code-name', n: 2 });
    }
    const r = reach.buildReach(rows, NOW, null);
    assert.ok(Buffer.byteLength(JSON.stringify(r)) < 24 * 1024, 'reach is ' + Buffer.byteLength(JSON.stringify(r)) + ' bytes');
    assert.ok(!r.timeline.days[0].from, 'the oldest days carry no sources');
    assert.ok(r.timeline.days[r.timeline.days.length - 1].from.length, 'today carries its sources');
    assert.strictEqual(r.timeline.start, r.timeline.days[0].day);
    const n = awws.normalizeSnapshot({ v: 1, sentAt: '2026-12-03T00:30:00Z', reach: r }, NOW);
    assert.deepStrictEqual(n.rejected, []);
  });

  await check('sameFigures: only asOf differs means nothing new', () => {
    const a = reach.buildReach(ROWS, NOW, null);
    const b = Object.assign({}, a, { asOf: '2026-12-03T01:00:00Z' });
    assert.strictEqual(reach.sameFigures(a, b), true);
    assert.strictEqual(reach.sameFigures(a, reach.buildReach(ROWS.slice(1), NOW, null)), false);
  });

  await check('createReach: a failure logs once and never the token, then says when it works again', async () => {
    const lines = [];
    let fail = true;
    const r = reach.createReach({
      config: reach.configFromEnv({ AWWS_D1_TOKEN: D1_TOKEN }),
      log: (l) => lines.push(l), now: () => NOW,
      query: async () => { if (fail) throw new Error('Cloudflare refused the token (HTTP 403); it needs D1 Read on the account'); return ROWS; },
      current: () => undefined,
      store: () => ({ changed: true })
    });
    let s = await r.refresh();
    assert.strictEqual(s.ok, false);
    await r.refresh();
    assert.strictEqual(lines.length, 1);
    fail = false;
    s = await r.refresh();
    assert.strictEqual(s.ok, true);
    assert.ok(/days with counts/.test(s.message));
    assert.strictEqual(lines.length, 2);
    assert.ok(/works again/.test(lines[1]));
    assert.ok(!lines.join(' ').includes(D1_TOKEN));
  });

  await check('createReach: two reads at once share one query', async () => {
    let calls = 0;
    const r = reach.createReach({
      config: reach.configFromEnv({ AWWS_D1_TOKEN: D1_TOKEN }), now: () => NOW,
      query: async () => { calls++; await new Promise((ok) => setTimeout(ok, 20)); return ROWS; },
      current: () => undefined, store: () => ({ changed: false })
    });
    await Promise.all([r.refresh(), r.refresh()]);
    assert.strictEqual(calls, 1);
  });

  /* ---------- the hub server ---------- */

  const start = (extra) => {
    const h = hubServer.start(Object.assign({ port: 0, token: TOKEN, log: false, dataDir: tmpDir() }, extra));
    return h.ready.then(() => h);
  };
  const stop = (h) => new Promise((ok) => h.close(ok));

  await check('server without a token: /api/awws/reach says it is off, nothing stored', async () => {
    const h = await start({ reachEnv: {} });
    try {
      const r = (await h.api('POST', '/api/awws/reach', {})).body;
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.read, false);
      assert.strictEqual(r.configured, false);
      assert.ok(/off/.test(r.message));
      assert.strictEqual((await h.api('GET', '/api/awws')).body.data.reach, undefined);
    } finally { await stop(h); }
  });

  await check('server: stores reach, keeps the board\'s sentAt and the subscribers, pushes only on change', async () => {
    let rows = ROWS;
    const h = await start({ reachEnv: { AWWS_D1_TOKEN: D1_TOKEN }, reachFirstDelayMs: 3600000, reachQuery: async () => rows });
    try {
      const board = new Date(Date.now() - 3 * 3600000).toISOString().replace(/\.\d+Z$/, 'Z');
      await h.api('POST', '/api/awws', { snapshot: { v: 1, sentAt: board, reach: { subscribers: 7, subscribersAsOf: '2026-11-16' } } });
      const rev0 = (await h.api('GET', '/api/awws')).body.rev;
      let r = (await h.api('POST', '/api/awws/reach', {})).body;
      assert.strictEqual(r.read, true);
      assert.strictEqual(r.changed, true);
      let a = (await h.api('GET', '/api/awws')).body;
      assert.ok(a.rev > rev0);
      assert.strictEqual(a.data.sentAt, board, 'the board stays as fresh as it was');
      assert.strictEqual(a.data.reach.subscribers, 7);
      assert.ok(a.data.reach.timeline.days.length > 0);
      const rev1 = a.rev;
      r = (await h.api('POST', '/api/awws/reach', {})).body;
      assert.strictEqual(r.changed, false);
      assert.strictEqual((await h.api('GET', '/api/awws')).body.rev, rev1, 'nothing new is not pushed');
      rows = ROWS.concat([{ kind: 'scans', day: new Date().toISOString().slice(0, 10), k: 'qr-otter', n: 1 }]);
      r = (await h.api('POST', '/api/awws/reach', {})).body;
      assert.strictEqual(r.changed, true);
    } finally { await stop(h); }
  });

  await check('server: a failed read answers read false with the reason, stores nothing', async () => {
    const h = await start({ reachEnv: { AWWS_D1_TOKEN: D1_TOKEN }, reachFirstDelayMs: 3600000,
      reachQuery: async () => { throw new Error('Cloudflare did not answer in time'); } });
    try {
      const r = (await h.api('POST', '/api/awws/reach', {})).body;
      assert.strictEqual(r.read, false);
      assert.ok(/did not answer/.test(r.message));
      assert.strictEqual((await h.api('GET', '/api/awws')).body.data.reach, undefined);
    } finally { await stop(h); }
  });

  tmpDirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* ignore */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
