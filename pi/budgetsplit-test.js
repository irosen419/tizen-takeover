/*
 * Tests for Budget lab's split (budgetsplit.js and POST /budget/split in
 * server.js): node pi/budgetsplit-test.js
 *
 * What a screen may send, the budget app's answer in each form it may take,
 * and on a real server with a stand-in budget app: the split passed on with
 * the token, its answer in lab.split at once, a refusal, a budget app that
 * is down, and log lines with no amount. Prints one line per check, then
 * "N passed, M failed". Node only.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const S = require('./budgetsplit');
const hubServer = require('./server');

const TOKEN = 'test-token-0123456789abcdef-long-enough';
const SAMPLE_TEXT = fs.readFileSync(path.join(__dirname, 'fixtures', 'budget-sample.json'), 'utf8');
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

function throws(fn, re, status) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, 'did not throw');
  if (status) assert.strictEqual(err.status, status);
  assert.ok(re.test(err.message), err.message);
}

function request(port, method, p, o) {
  o = o || {};
  return new Promise((resolve, reject) => {
    const headers = {};
    const body = o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : null;
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = body.length; }
    if (o.token) headers.Authorization = 'Bearer ' + o.token;
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, json: json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// A stand-in budget app answering POST /api/lab/split like the real one.
function fakeBudgetApp() {
  const seen = [];
  let fail = 0;
  const srv = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: body });
      const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (fail) return send(fail, { error: 'savings 777 went wrong' });
      if (req.url !== '/api/lab/split' || req.method !== 'POST') return send(404, { error: 'not found' });
      send(200, { ok: true, split: [{ key: 'savings', amount: body.savings }, { key: 'awws', amount: body.awws }, { key: 'buffer', amount: body.buffer }] });
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    srv: srv, port: srv.address().port, seen: seen, fail: (code) => { fail = code; }
  })));
}

async function main() {
  await check('checkSplit: all three, 0 to 1,000,000, rounded to cents; anything else is a 400', () => {
    assert.deepStrictEqual(S.checkSplit({ savings: 500, awws: 150.004, buffer: 0, extra: 9 }), { savings: 500, awws: 150, buffer: 0 });
    throws(() => S.checkSplit(null), /savings/, 400);
    throws(() => S.checkSplit({ savings: 500, awws: 150 }), /"buffer"/, 400);
    throws(() => S.checkSplit({ savings: -1, awws: 1, buffer: 1 }), /"savings"/, 400);
    throws(() => S.checkSplit({ savings: 1, awws: '1', buffer: 1 }), /"awws"/, 400);
    throws(() => S.checkSplit({ savings: 1, awws: 1, buffer: 1000001 }), /"buffer"/, 400);
  });

  await check('splitFrom: a list, { split }, { lab: { split } } or a map; bad entries dropped; nothing readable is a 502', () => {
    const want = [{ key: 'savings', amount: 400 }, { key: 'awws', amount: 200 }, { key: 'buffer', amount: 300 }];
    assert.deepStrictEqual(S.splitFrom(want), want);
    assert.deepStrictEqual(S.splitFrom({ split: want }), want);
    assert.deepStrictEqual(S.splitFrom({ lab: { split: want } }), want);
    assert.deepStrictEqual(S.splitFrom({ split: { savings: 400, awws: 200, buffer: 300 } }), want);
    assert.deepStrictEqual(S.splitFrom({ split: [{ key: 'savings', amount: 1 }, { key: 'savings', amount: 2 }, { key: 'boat', amount: 3 }, { key: 'awws', amount: -1 }] }),
      [{ key: 'savings', amount: 1 }]);
    throws(() => S.splitFrom({ ok: true }), /split back/, 502);
    throws(() => S.splitFrom({ split: [{ key: 'boat', amount: 1 }] }), /could not read/, 502);
  });

  await check('server: the split goes to the budget app with the token, lab.split changes at once, logs say no amount', async () => {
    const app = await fakeBudgetApp();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-split-'));
    dirs.push(dir);
    const lines = [];
    const h = hubServer.start({ port: 0, token: TOKEN, log: (s) => lines.push(s), dataDir: dir, calendars: [],
      budgetApp: { url: 'http://127.0.0.1:' + app.port, token: 'budget-app-token' } });
    await h.ready;
    try {
      const snap = JSON.parse(SAMPLE_TEXT);
      snap.sentAt = new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
      assert.strictEqual((await request(h.port, 'POST', '/api/budget', { token: TOKEN, body: { snapshot: snap } })).status, 200);
      const before = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data.lab;
      assert.ok(before, 'the sample has a lab section');

      let r = await request(h.port, 'POST', '/budget/split', { body: { savings: 777, awws: 123, buffer: 45 } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.deepStrictEqual(app.seen[0], { method: 'POST', url: '/api/lab/split', auth: 'Bearer budget-app-token', body: { savings: 777, awws: 123, buffer: 45 } });
      const lab = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data.lab;
      assert.deepStrictEqual(lab.split, [{ key: 'savings', amount: 777 }, { key: 'awws', amount: 123 }, { key: 'buffer', amount: 45 }]);
      assert.strictEqual(lab.room, before.room, 'the rest of lab stays');
      assert.strictEqual((await request(h.port, 'GET', '/budget/split')).status, 405);
      assert.strictEqual((await request(h.port, 'POST', '/budget/split', { body: { savings: 1 } })).status, 400);
      assert.strictEqual(app.seen.length, 1, 'a bad split never reaches the budget app');

      app.fail(400);
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 1, buffer: 1 } });
      assert.strictEqual(r.status, 400);
      assert.ok(/the budget app said: savings 777 went wrong/.test(r.json.error), 'the budget app\'s reason goes back to the screen');
      app.fail(401);
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 1, buffer: 1 } });
      assert.strictEqual(r.status, 502);
      await new Promise((res) => app.srv.close(res));
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 1, buffer: 1 } });
      assert.strictEqual(r.status, 502);

      const text = lines.join('\n');
      assert.ok(/screen saved the Budget lab split/.test(text), text);
      assert.ok(/budget split: the budget app answered HTTP 401/.test(text) && /budget split: the budget app is not answering/.test(text), text);
      assert.ok(!/777|\b123\b|budget-app-token/.test(text), 'no amount or token in the log');
    } finally {
      await new Promise((res) => h.close(res));
      try { app.srv.close(); } catch (e) { /* closed */ }
    }
  });

  dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* left behind */ } });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
