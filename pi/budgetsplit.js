/*
 * Budget lab's split: the screen moves Savings, AWWS and Buffer inside what
 * the cap frees on card day, and OK saves the three amounts in the budget
 * app, their only home (its settings; saving also sets Card day's Savings
 * and AWWS money moves). The budget app answers with the new split, which
 * goes into the budget resource's lab.split at once, so every screen shows
 * it before the next snapshot.
 *
 *   POST /budget/split (a screen)  { "savings": 500, "awws": 150, "buffer": 350 }
 *   whole dollars or cents, 0 to 1,000,000 each, all three needed.
 *
 * The budget app (budget repository PR 163): POST /api/lab/split with the
 * same body (the hub's token as a Bearer, as budgetplanned.js), answering
 * { split: [{ key, amount }], moves } (the list on its own, a map, or under
 * "lab" are read too); 400 { error } for a bad value or when Card day would
 * pass 3 money moves (nothing written), which goes back to the screen. It
 * also sends a fresh snapshot.
 *
 * Never logs an amount. No npm packages.
 */
'use strict';

const budgetplanned = require('./budgetplanned');

const KEYS = ['savings', 'awws', 'buffer'];
const ALL_KEYS = ['savings', 'awws', 'buffer', 'extra'];
const MAX_AMOUNT = 1000000;

function bad(message, status) {
  const e = new Error(message);
  e.status = status || 400;
  return e;
}

// A clean split from what a screen sent, or a 400.
function checkSplit(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('send { "savings": 500, "awws": 150, "buffer": 350 }');
  const out = {};
  KEYS.forEach((k) => {
    const a = body[k];
    if (typeof a !== 'number' || !isFinite(a) || a < 0 || a > MAX_AMOUNT) throw bad('"' + k + '" must be dollars, 0 to 1,000,000');
    out[k] = Math.round(a * 100) / 100;
  });
  return out;
}

// The budget app's answer as lab.split's list, or a 502. Takes the list
// itself, { split }, { lab: { split } }, and a { savings, awws, buffer } map.
function splitFrom(reply) {
  let s = reply;
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    if (s.lab && typeof s.lab === 'object' && s.lab.split !== undefined) s = s.lab.split;
    else if (s.split !== undefined) s = s.split;
  }
  let list = null;
  if (Array.isArray(s)) {
    list = s;
  } else if (s && typeof s === 'object') {
    list = ALL_KEYS.filter((k) => s[k] !== undefined).map((k) => ({ key: k, amount: s[k] }));
  }
  if (!list || !list.length) throw bad('the budget app did not send the split back', 502);
  const seen = {};
  const out = [];
  list.forEach((e) => {
    if (!e || ALL_KEYS.indexOf(e.key) < 0 || seen[e.key]) return;
    if (typeof e.amount !== 'number' || !isFinite(e.amount) || e.amount < 0 || e.amount > MAX_AMOUNT) return;
    seen[e.key] = true;
    out.push({ key: e.key, amount: Math.round(e.amount * 100) / 100 });
  });
  if (!out.length) throw bad('the budget app sent a split the hub could not read', 502);
  return out;
}

// Sends the split. opt as budgetplanned.send.
function send(split, opt) {
  return budgetplanned.call({ method: 'POST', path: '/api/lab/split', body: split }, opt);
}

module.exports = { KEYS: KEYS, MAX_AMOUNT: MAX_AMOUNT, checkSplit: checkSplit, splitFrom: splitFrom, send: send };
