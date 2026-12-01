/*
 * Budget lab's split of spare money on card day (Put it somewhere): the TV
 * sends the owner's plan for each bucket, and this file passes it on to the
 * budget app on the same Pi, which keeps it in its settings and sets Card
 * day's Savings and AWWS money moves from it. The hub keeps no copy of its
 * own: the budget app answers with the new split, which replaces the split
 * in the budget resource's `lab` section at once (the rest of lab stays),
 * and its next snapshot carries the same split.
 *
 *   POST /budget/split (a screen)
 *     { "savings": 500, "awws": 150, "buffer": 350 }
 *   each whole or decimal dollars, 0 to 1,000,000; all three are needed.
 *
 * The budget app (BUDGET_APP_URL, default http://127.0.0.1:8000; the hub's
 * own token as a Bearer, as budgetplanned.js sends it):
 *     POST /api/lab/split   { savings, awws, buffer }
 *   answering the new split in the snapshot's lab.split shape
 *   (docs/budget-snapshot.md): { split: [ { key, amount }, ... ] }, or
 *   { lab: { split: [...] } }, or the list itself; 400 { error } for a bad
 *   value. It also sends a fresh snapshot after the change.
 *
 * Never logs an amount. No npm packages.
 */
'use strict';

const planned = require('./budgetplanned');

const KEYS = ['savings', 'awws', 'buffer'];
const MAX_AMOUNT = 1000000;

function bad(message, status) {
  const e = new Error(message);
  e.status = status || 400;
  return e;
}

// A clean split from what a screen sent, or a 400.
function checkOp(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('send { "savings": 500, "awws": 150, "buffer": 350 }');
  const out = {};
  KEYS.forEach((k) => {
    const a = body[k];
    if (typeof a !== 'number' || !isFinite(a) || a < 0 || a > MAX_AMOUNT) throw bad('"' + k + '" must be 0 to 1,000,000 dollars');
    out[k] = Math.round(a * 100) / 100;
  });
  return out;
}

// The request to the budget app: { method, path, body }.
function requestFor(op) {
  return { method: 'POST', path: '/api/lab/split', body: { savings: op.savings, awws: op.awws, buffer: op.buffer } };
}

// The budget app's answer as the lab.split list, or a 502. budget.js checks
// each entry when it goes into the lab section.
function splitFrom(reply) {
  let list = null;
  if (Array.isArray(reply)) list = reply;
  else if (reply && typeof reply === 'object') {
    if (Array.isArray(reply.split)) list = reply.split;
    else if (reply.lab && typeof reply.lab === 'object' && Array.isArray(reply.lab.split)) list = reply.lab.split;
  }
  if (!list) throw bad('the budget app did not send the split back', 502);
  return list;
}

// Sends the split. opt: { url, token, timeoutMs, request (tests) }. The
// same answers as budgetplanned.send: 400 for a refusal the budget app
// explains, 502 when it is down or answers oddly.
function send(op, opt) {
  return planned.call(requestFor(op), opt);
}

// The words for the log: never an amount.
function logText() {
  return 'screen changed the card day split';
}

module.exports = { KEYS: KEYS, MAX_AMOUNT: MAX_AMOUNT, checkOp: checkOp, requestFor: requestFor, splitFrom: splitFrom, send: send, logText: logText };
