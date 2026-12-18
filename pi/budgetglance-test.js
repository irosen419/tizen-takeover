/*
 * Tests for the phone widget's budget read (budgetglance.js) and its route
 * GET /budget/glance: node pi/budgetglance-test.js
 *
 * The streak matches Budget lab's goal streak, today's spend and room only
 * when the snapshot is from today, the last 28 days, no merchant or balance
 * in the answer, and on a real server: the route answers home addresses
 * with no token and logs nothing. Dates are built from the clock the test
 * hands the server, never pinned to a time zone of its own.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const BG = require('./budgetglance');
const LAB = require('../app/budget-lab-math.js');
const hubServer = require('./server');

const TOKEN = 'test-token-0123456789abcdef-long-enough';
const TZ = 'America/Chicago';
let passed = 0;
let failed = 0;
const dirs = [];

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

function dayIn(t) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

// A snapshot whose pace runs the 10 days before today: one day over 4 days
// back, the rest under a $60 goal.
function sample(now) {
  const today = dayIn(now);
  const days = [];
  for (let i = 10; i >= 1; i--) days.push({ date: LAB.addDays(today, -i), spent: i === 4 ? 75 : 20, cap: 90 });
  return {
    v: 1,
    sentAt: now.toISOString(),
    lab: { asOf: now.toISOString(), room: 900, spentToday: 12.5, daysLeft: 10, cardDate: LAB.addDays(today, 10), monthDay: 5 },
    merchants: { month: today.slice(0, 7), items: [{ label: 'Corner Bakery Stand', mtd: 50, count: 2 }], combined: 50 },
    pace: { asOf: now.toISOString(), days: days, goals: [{ from: LAB.addDays(today, -30), goal: 60 }] }
  };
}

function request(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: port, path: p }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, json: json });
      });
    }).on('error', reject);
  });
}

function post(port, p, body) {
  return new Promise((resolve, reject) => {
    const b = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: port, method: 'POST', path: p,
      headers: { 'Content-Type': 'application/json', 'Content-Length': b.length, Authorization: 'Bearer ' + TOKEN } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(b);
  });
}

async function main() {
  const now = new Date();
  const today = dayIn(now);

  await check('glance: the streak is Budget lab\'s goal streak; today\'s room is the goal less today\'s spend', () => {
    const snap = sample(now);
    const g = BG.glance(snap, today, TZ);
    const t = LAB.goalTrend(snap.pace, today);
    assert.deepStrictEqual(g.streak, { count: t.streak.count, open: t.streak.open });
    assert.strictEqual(g.streak.count, 3, 'three days under since the day over');
    assert.strictEqual(g.goal, 60);
    assert.strictEqual(g.spent, 12.5);
    assert.strictEqual(g.left, 47.5);
    assert.strictEqual(g.days.length, 28);
    assert.strictEqual(g.days[27].date, LAB.addDays(today, -1), 'ends yesterday');
    assert.strictEqual(g.days[24].under, false, 'the day over');
    assert.strictEqual(g.days[27].under, true);
    assert.strictEqual(g.days[0].under, null, 'no entry that day');
  });

  await check('glance: no merchant, balance or room to card day in the answer', () => {
    const text = JSON.stringify(BG.glance(sample(now), today, TZ));
    assert.ok(!/Bakery|900|merchants|room/.test(text), text);
  });

  await check('glance: a snapshot from another day gives no spend or room; no snapshot or no goal is calm', () => {
    const snap = sample(now);
    const g = BG.glance(snap, LAB.addDays(today, 1), TZ);
    assert.strictEqual(g.spent, null);
    assert.strictEqual(g.left, null);
    const none = BG.glance(null, today, TZ);
    assert.strictEqual(none.ok, true);
    assert.strictEqual(none.streak, null);
    assert.strictEqual(none.goal, null);
    delete snap.pace.goals;
    const ng = BG.glance(snap, today, TZ);
    assert.strictEqual(ng.goal, null);
    assert.strictEqual(ng.left, null);
  });

  await check('server: GET /budget/glance answers a home address with no token and logs nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-glance-'));
    dirs.push(dir);
    const lines = [];
    const h = hubServer.start({ port: 0, token: TOKEN, log: (s) => lines.push(s), dataDir: dir, timezone: TZ, now: () => now, calendars: [] });
    await h.ready;
    try {
      const snap = sample(now);
      delete snap.pace.goals;
      assert.strictEqual(await post(h.port, '/api/budget', { snapshot: snap }), 200);
      assert.strictEqual(await post(h.port, '/api/budget/goal', { goal: 60 }), 200);
      const before = lines.length;
      const r = await request(h.port, '/budget/glance');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.today, today);
      assert.strictEqual(r.json.goal, 60);
      assert.strictEqual(r.json.left, 47.5);
      assert.ok(r.json.streak, 'a streak object');
      assert.strictEqual(lines.length, before, 'nothing logged');
    } finally {
      await new Promise((res) => h.close(res));
    }
  });

  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
