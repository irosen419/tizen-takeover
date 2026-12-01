/*
 * Tests for Budget lab's split (budgetsplit.js, budget.js's checkSplit and
 * POST /budget/split in server.js): node pi/budgetsplit-test.js
 *
 * What a screen may send, the request to the budget app, the forms of its
 * answer, and on a real server with a stand-in budget app: the split passed
 * on with the token, the new split put into the budget's lab section at once
 * with the rest of lab kept, a refusal, a wrong token and a budget app that
 * is down, and log lines with no amount. Dates are relative to today.
 * Prints one line per check, then "N passed, M failed". Node only.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const S = require('./budgetsplit');
const budget = require('./budget');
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

// A stand-in budget app: keeps a split, answers like the real one (form picks the answer's shape).
function fakeBudgetApp() {
  const seen = [];
  let split = [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150 }, { key: 'buffer', amount: 350 }];
  let refuse = false;
  let fail = 0;
  let form = 'split';
  const srv = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: body });
      const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (fail) return send(fail, { error: 'savings 777 went wrong' });
      if (refuse) return send(400, { ok: false, error: 'the split is more than the month allows' });
      if (req.method !== 'POST' || req.url !== '/api/lab/split') return send(404, { error: 'not found' });
      split = ['savings', 'awws', 'buffer'].map((k) => ({ key: k, amount: body[k] }));
      if (form === 'lab') return send(200, { ok: true, lab: { split: split } });
      if (form === 'bad') return send(200, { ok: true, split: [{ key: 'rent', amount: 1 }] });
      send(200, { ok: true, split: split });
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    srv: srv, port: srv.address().port, seen: seen, refuse: (on) => { refuse = on; }, fail: (code) => { fail = code; }, form: (f) => { form = f; }
  })));
}

async function main() {
  await check('checkOp: all three buckets, 0 to 1,000,000 dollars, cents kept', () => {
    assert.deepStrictEqual(S.checkOp({ savings: 500, awws: 150.004, buffer: 0, extra: 9 }), { savings: 500, awws: 150, buffer: 0 });
    assert.deepStrictEqual(S.checkOp({ savings: 12.5, awws: 1000000, buffer: 3 }), { savings: 12.5, awws: 1000000, buffer: 3 });
    throws(() => S.checkOp(null), /savings/, 400);
    throws(() => S.checkOp([1, 2, 3]), /savings/, 400);
    throws(() => S.checkOp({ savings: 500, awws: 150 }), /"buffer"/, 400);
    throws(() => S.checkOp({ savings: -1, awws: 150, buffer: 1 }), /"savings"/, 400);
    throws(() => S.checkOp({ savings: 1, awws: '150', buffer: 1 }), /"awws"/, 400);
    throws(() => S.checkOp({ savings: 1, awws: 1, buffer: 1000001 }), /"buffer"/, 400);
    throws(() => S.checkOp({ savings: NaN, awws: 1, buffer: 1 }), /"savings"/, 400);
  });

  await check('requestFor and splitFrom: POST /api/lab/split, and the split back in any of its forms', () => {
    assert.deepStrictEqual(S.requestFor({ savings: 1, awws: 2, buffer: 3 }),
      { method: 'POST', path: '/api/lab/split', body: { savings: 1, awws: 2, buffer: 3 } });
    const list = [{ key: 'savings', amount: 1 }];
    assert.deepStrictEqual(S.splitFrom({ split: list }), list);
    assert.deepStrictEqual(S.splitFrom({ lab: { split: list } }), list);
    assert.deepStrictEqual(S.splitFrom(list), list);
    throws(() => S.splitFrom({ ok: true }), /split back/, 502);
    assert.deepStrictEqual(budget.checkSplit([{ key: 'awws', amount: 10.004 }]), [{ key: 'awws', amount: 10 }]);
    assert.throws(() => budget.checkSplit([{ key: 'rent', amount: 1 }]));
    assert.throws(() => budget.checkSplit([{ key: 'awws', amount: 1 }, { key: 'awws', amount: 2 }]));
  });

  await check('server: the split goes to the budget app with the token, replaces lab.split at once, the rest of lab kept; logs have no amount', async () => {
    const app = await fakeBudgetApp();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-split-'));
    dirs.push(dir);
    const lines = [];
    const h = hubServer.start({ port: 0, token: TOKEN, log: (s) => lines.push(s), dataDir: dir, calendars: [],
      budgetApp: { url: 'http://127.0.0.1:' + app.port, token: 'budget-app-token' } });
    await h.ready;
    try {
      // Before any snapshot: passed on, nothing to put it into.
      let r = await request(h.port, 'POST', '/budget/split', { body: { savings: 400, awws: 100, buffer: 50 } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.deepStrictEqual(r.json.split.map((x) => x.amount), [400, 100, 50]);

      const snap = JSON.parse(SAMPLE_TEXT);
      snap.sentAt = new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
      assert.strictEqual((await request(h.port, 'POST', '/api/budget', { token: TOKEN, body: { snapshot: snap } })).status, 200);
      const before = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data;

      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 777, awws: 123, buffer: 45.5 } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.deepStrictEqual(app.seen[1], { method: 'POST', url: '/api/lab/split', auth: 'Bearer budget-app-token', body: { savings: 777, awws: 123, buffer: 45.5 } });
      assert.deepStrictEqual(r.json.split, [{ key: 'savings', amount: 777 }, { key: 'awws', amount: 123 }, { key: 'buffer', amount: 45.5 }]);
      let data = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data;
      assert.deepStrictEqual(data.lab.split, r.json.split);
      const keep = (l) => { const o = Object.assign({}, l); delete o.split; return o; };
      assert.deepStrictEqual(keep(data.lab), keep(before.lab), 'the rest of lab is as it was, asOf too');
      assert.deepStrictEqual(data.cardDay, before.cardDay);

      // The answer as { lab: { split } } works too.
      app.form('lab');
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 10, awws: 20, buffer: 30 } });
      assert.strictEqual(r.status, 200);
      data = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data;
      assert.deepStrictEqual(data.lab.split.map((x) => x.amount), [10, 20, 30]);

      // A split the hub cannot read: a 502, lab.split as it was.
      app.form('bad');
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 2, buffer: 3 } });
      assert.strictEqual(r.status, 502);
      data = (await request(h.port, 'GET', '/live/state')).json.resources.budget.data;
      assert.deepStrictEqual(data.lab.split.map((x) => x.amount), [10, 20, 30]);
      app.form('split');

      // A bad body never reaches the budget app.
      const n = app.seen.length;
      assert.strictEqual((await request(h.port, 'POST', '/budget/split', { body: { savings: 1 } })).status, 400);
      assert.strictEqual(app.seen.length, n);
      assert.strictEqual((await request(h.port, 'GET', '/budget/split')).status, 405);

      // A refusal comes back as a 400 with the budget app's reason.
      app.refuse(true);
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 2, buffer: 3 } });
      assert.strictEqual(r.status, 400);
      assert.ok(/more than the month allows/.test(r.json.error), r.json.error);

      // A wrong token (401): a 502, logged by status only.
      app.refuse(false);
      app.fail(401);
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 2, buffer: 3 } });
      assert.strictEqual(r.status, 502);
      app.fail(0);
      assert.ok(lines.some((l) => /card day split: the budget app answered HTTP 401$/.test(l)), lines.join('\n'));

      // Down: a 502 and one log line.
      await new Promise((res) => app.srv.close(res));
      r = await request(h.port, 'POST', '/budget/split', { body: { savings: 1, awws: 2, buffer: 3 } });
      assert.strictEqual(r.status, 502);

      const text = lines.join('\n');
      assert.ok(/screen changed the card day split/.test(text), text);
      assert.ok(/card day split: the budget app is not answering/.test(text), text);
      assert.ok(!/\b777\b|\b123\b|45\.5|budget-app-token/.test(text), 'no amount or token in the log');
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
