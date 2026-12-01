/*
 * Budget lab's arithmetic, in Node: node dev/budget-lab-math-test.js
 *
 * Loads app/budget-lab-math.js the two ways it is used (in a vm with a stub
 * window, as the TV does, and through require) and checks the plan's worked
 * examples A and B and every row of its edge case table: card day today, no
 * lab, a negative room, one day left, the 1st and 2nd of the month, a saved
 * cap from the last cycle, new data while the tab is open and a pinned Daily
 * room cap. Then the cuts' limits, the destinations, the streak and
 * yesterday, each suggested move, the key steps, the runway line, the
 * runway chart's days and fixed y range, the split's buckets inside the freed
 * pool (allocate, nudgeSplit, fit cap to my split), and broken data. The figures are made up (this repository is public). Only what ships
 * with Node is used. Prints one line per check, then "N passed, M failed".
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const FILE = path.join(__dirname, '..', 'app', 'budget-lab-math.js');
const SOURCE = fs.readFileSync(FILE, 'utf8');
const L = require(FILE);

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.message));
  }
}
function same(a, b, text) { assert.strictEqual(JSON.stringify(a), JSON.stringify(b), text); }

// Today Nov 17, card day Dec 1: D = 14, E = 17.
const TODAY = '2026-11-17';
function lab(room, extra) {
  return Object.assign({ asOf: '2026-11-17T14:00:00Z', room: room, spentToday: 0, daysLeft: 14, cardDate: '2026-12-01', monthDay: 17 }, extra || {});
}
// Amazon 495 over 17 days projects to 408 over 14; DoorDash 120 to 99.
const MERCHANTS = {
  asOf: '2026-11-17T14:00:00Z',
  month: '2026-11',
  combined: 640,
  items: [
    { label: 'Amazon', mtd: 495, count: 11 },
    { label: 'DoorDash', mtd: 120, count: 4 },
    { label: 'Corner Bakery Stand', mtd: 40, count: 8 }
  ]
};
function pace(list) { return { asOf: '2026-11-17T14:00:00Z', days: list }; }
// Ten under days ending yesterday.
function underDays(n, endDate) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push({ date: L.addDays(endDate || '2026-11-16', -i), spent: 60, cap: 95.29 });
  return out;
}
function run(over) {
  return L.compute(Object.assign({ lab: lab(1334), merchants: MERCHANTS, pace: pace(underDays(10)), today: TODAY, session: L.newSession() }, over || {}));
}

/* ---------- the file ---------- */

check('loads in a vm with a stub window as window.HUB_BUDGET_LAB_MATH', () => {
  const box = { window: {} };
  vm.createContext(box);
  vm.runInContext(SOURCE, box, { filename: FILE });
  const api = box.window.HUB_BUDGET_LAB_MATH;
  assert.ok(api && typeof api.compute === 'function');
  assert.strictEqual(api.compute({ lab: lab(1334) }).c0, 95.29);
});

check('plain ES5: no let, const, arrows or template strings, and no DOM', () => {
  let acorn = null;
  for (const p of ['acorn', '/opt/node-tools/node_modules/acorn', '/usr/local/lib/node_modules_global/acorn']) {
    try { acorn = require(p); break; } catch (e) { /* next */ }
  }
  if (acorn) acorn.parse(SOURCE, { ecmaVersion: 5 });
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/(^|[^.\w])(let|const)\s|=>|`/.test(code), 'ES2015 syntax');
  assert.ok(!/\bdocument\b|localStorage|Date\.now|new Date\(\)/.test(code), 'no DOM, storage or clock');
});

check('no em dashes or en dashes in the module or this test', () => {
  const dashes = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
  assert.ok(!dashes.test(SOURCE), 'app/budget-lab-math.js');
  assert.ok(!dashes.test(fs.readFileSync(__filename, 'utf8')), 'dev/budget-lab-math-test.js');
});

/* ---------- example A ---------- */

check('A: R = -9.54 gives $0 a day and short by $10 on Dec 1', () => {
  const r = run({ lab: lab(-9.54) });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.R, -9.54);
  assert.strictEqual(r.c0Raw, -0.68);
  assert.strictEqual(r.c0, 0);
  assert.strictEqual(r.cap, 0);
  assert.strictEqual(r.keep, -9.54);
  assert.strictEqual(r.covered, false);
  assert.strictEqual(r.short, 10);
  assert.strictEqual(r.destinations.short, 9.54);
  same(r.destinations.buckets.map((b) => b.funded), [0, 0, 0]);
});

check('A: the move is "move $10 into checking", even at $0 a day', () => {
  same(run({ lab: lab(-9.54) }).move, { kind: 'moveMoney', amount: 10 });
});

check('A: the illustrative inputs sum to R (2,778 + 3,000 - 960 - 4,412.54 - 415 - 0)', () => {
  assert.strictEqual(L.toCents(2778 + 3000 - 960 - 4412.54 - 415 - 0), -9.54);
});

/* ---------- example B ---------- */

check('B: R = 1,334 gives c0 = 95.29 and keeps exactly 0 (covered, nothing to spare)', () => {
  const r = run();
  assert.strictEqual(r.c0, 95.29);
  assert.strictEqual(r.cap, 95.29);
  assert.strictEqual(r.capIsCalculated, true);
  assert.strictEqual(r.keep, 0);
  assert.strictEqual(r.covered, true);
  assert.strictEqual(r.short, 0);
  assert.strictEqual(r.monthly.calculated, 1334);
  assert.strictEqual(r.gap, 0);
  assert.strictEqual(r.capMax, 196, 'max(2 c0, c0 + 100) in whole dollars');
});

check('B: the zero spare case the widget calls on track: covered, whole spare 0, R above 0, at the calculated cap and just under it', () => {
  const r = run();
  assert.strictEqual(r.covered && L.wholeDown(r.keep) === 0 && r.R > 0, true);
  const under = run({ session: { mode: 'cap', cap: 95.28, keep: null, cuts: {} } });
  assert.strictEqual(under.covered, true);
  assert.strictEqual(L.wholeDown(under.keep), 0, 'a cap a cent under 95.29 still rounds to $0 spare: ' + under.keep);
  const real = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: {} } });
  assert.strictEqual(L.wholeDown(real.keep) > 0, true, 'real spare is not the zero case');
  assert.strictEqual(run({ lab: lab(-9.54) }).covered, false, 'short stays short');
});

check('B: cap $80 keeps $214, savings 214 of 500, monthly $1,120 vs $1,334, gap -$214', () => {
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: {} } });
  assert.strictEqual(r.keep, 214);
  assert.strictEqual(r.planned, 1120);
  same(r.destinations, {
    short: 0,
    card: { planned: 0, funded: 0 },
    buckets: [{ key: 'savings', planned: 500, funded: 214 }, { key: 'awws', planned: 150, funded: 0 }, { key: 'buffer', planned: 350, funded: 0 }],
    extra: 0,
    splitSource: 'default'
  });
  same(r.monthly, { calculated: 1334, saved: null, session: 1120 });
  assert.strictEqual(r.gapBase, 'calculated');
  assert.strictEqual(r.gap, -214);
});

check('B: cutting Amazon $40 and DoorDash $15 gives F 55, ce 76.07, K 269', () => {
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 40, DoorDash: 15 } } });
  assert.strictEqual(r.cuts, 55);
  assert.strictEqual(r.effectiveCap, 76.07);
  assert.strictEqual(r.planned, 1065);
  assert.strictEqual(r.keep, 269);
  assert.strictEqual(r.destinations.buckets[0].funded, 269);
  assert.strictEqual(r.monthly.session, 1120, 'monthly remaining is the cap times D, cuts aside');
});

check('B: a keep goal of $500 with those cuts solves the cap to 63.50', () => {
  const r = run({ session: { mode: 'keep', cap: null, keep: 500, cuts: { Amazon: 40, DoorDash: 15 } } });
  assert.strictEqual(r.cap, 63.5);
  assert.strictEqual(r.keep, 500);
  assert.strictEqual(r.keepGoal, 500);
  same(r.destinations.buckets.map((b) => b.funded), [500, 0, 0]);
});

check('B: saving at cap $80 stores keep 214; next morning cs = 80.77 against c0 = 97.23', () => {
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 40 } } });
  const pref = L.makePref(r, '2026-11-17T15:00:00Z');
  same(pref, { v: 1, cardDate: '2026-12-01', keep: 214, at: '2026-11-17T15:00:00Z' }, 'cuts are session only and not saved');
  // He spent $70 on Nov 17.
  const days = underDays(10, '2026-11-16').concat([{ date: '2026-11-17', spent: 70, cap: 95.29 }]);
  const before = run().streak.count;
  const n = L.compute({
    lab: lab(1264, { daysLeft: 13, monthDay: 18 }), merchants: MERCHANTS, pace: pace(days),
    today: '2026-11-18', session: L.newSession(), pref: pref
  });
  assert.strictEqual(n.c0, 97.23);
  assert.strictEqual(n.saved.cap, 80.77);
  assert.strictEqual(n.saved.keep, 214);
  assert.strictEqual(n.gapBase, 'saved');
  assert.strictEqual(n.gap, -214);
  same(n.yesterday, { date: '2026-11-17', spent: 70, cap: 95.29, under: true, by: 25.29 });
  assert.strictEqual(L.wholeDown(n.yesterday.by), 25, '"$70 of $95, $25 under"');
  assert.strictEqual(n.streak.count, before + 1);
});

/* ---------- the edge table ---------- */

check('edge: card day today (D = 0) has no equation; the outcome comes from cardDay', () => {
  const r = run({ lab: lab(-9.54, { daysLeft: 0 }), cardDay: { date: '2026-12-01', daysAway: 0, covered: false, shortBy: 9.54 } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'cardDayToday');
  same(r.cardDayToday, { covered: false, short: 10 });
  assert.strictEqual(r.cap, undefined, 'no cap, no sliders');
  assert.strictEqual(r.merchants.length, 3, 'merchants still show');
  assert.strictEqual(r.streak.count, 10, 'the streak still shows');
  same(run({ lab: lab(50, { daysLeft: 0 }), cardDay: { covered: true } }).cardDayToday, { covered: true, short: 0 });
});

check('edge: no lab (no payday or checking) still gives merchants, streak and yesterday', () => {
  const r = run({ lab: undefined });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'noLab');
  same(r.merchants.map((m) => [m.label, m.mtd, m.projected]), [['Amazon', 495, null], ['DoorDash', 120, null], ['Corner Bakery Stand', 40, null]]);
  assert.strictEqual(r.streak.count, 10);
  assert.strictEqual(r.yesterday.date, '2026-11-16');
  assert.strictEqual(r.move, null);
});

check('edge: negative room locks the cuts at 0 while the cap is 0', () => {
  const r = run({ lab: lab(-120), session: { mode: 'cap', cap: null, keep: null, cuts: { Amazon: 40 } } });
  assert.strictEqual(r.c0, 0);
  assert.strictEqual(r.locked, true);
  assert.strictEqual(r.cuts, 0);
  assert.strictEqual(r.merchants[0].cut, 0);
  assert.strictEqual(r.short, 120);
  const s = L.nudgeCut(L.newSession(), r, 'Amazon', 1);
  same(s.cuts, {}, 'a key press on a locked cut does nothing');
});

check('edge: negative room, raising the cap deepens the shortfall', () => {
  const r = run({ lab: lab(-9.54), session: { mode: 'cap', cap: 5, keep: null, cuts: {} } });
  assert.strictEqual(r.keep, -79.54);
  assert.strictEqual(r.short, 80);
  assert.strictEqual(r.locked, false);
  same(r.move, { kind: 'moveMoney', amount: 10 }, 'the $0 a day shortfall, not the session one');
});

check('edge: D = 1, every per day figure equals the total', () => {
  const r = run({ lab: lab(83.4, { daysLeft: 1, monthDay: 30, cardDate: '2026-12-01' }), today: '2026-11-30' });
  assert.strictEqual(r.c0, 83.4);
  assert.strictEqual(r.monthly.calculated, 83.4);
  assert.strictEqual(r.planned, r.effectiveCap);
  assert.strictEqual(r.keep, 0);
});

check('edge: on the 1st and 2nd the month to date is the cut limit; from the 3rd it projects', () => {
  const m = { month: '2026-12', combined: 60, items: [{ label: 'Amazon', mtd: 45.5, count: 2 }] };
  [1, 2].forEach((E) => {
    const r = run({ lab: lab(2900, { daysLeft: 31 - E, monthDay: E, cardDate: '2027-01-01' }), merchants: m, today: '2026-12-0' + E });
    assert.strictEqual(r.merchants[0].projected, 45.5, 'E = ' + E);
  });
  const r3 = run({ lab: lab(2900, { daysLeft: 28, monthDay: 3, cardDate: '2027-01-01' }), merchants: m });
  assert.strictEqual(r3.merchants[0].projected, Math.round(45.5 / 3 * 28));
  const big = run({ lab: lab(2900, { daysLeft: 30, monthDay: 1 }), merchants: m, session: { mode: 'cap', cap: null, keep: null, cuts: { Amazon: 45.5 } } });
  assert.strictEqual(big.cuts, 45.5, 'combined 60 does not bind on the 1st');
});

check('edge: a saved cap from the last cycle is dropped, never carried over', () => {
  const pref = { v: 1, cardDate: '2026-11-01', keep: 214, at: '2026-10-20T15:00:00Z' };
  const r = run({ pref: pref });
  assert.strictEqual(r.saved, null);
  assert.strictEqual(r.monthly.saved, null);
  assert.strictEqual(r.gapBase, 'calculated');
  assert.strictEqual(L.readPref(pref, lab(1334)), null);
  assert.ok(L.readPref({ v: 1, cardDate: '2026-12-01', keep: 214 }, lab(1334)));
  [null, 'x', {}, { v: 2, cardDate: '2026-12-01', keep: 1 }, { v: 1, cardDate: '2026-12-01', keep: 'a' }].forEach((p) => {
    assert.strictEqual(L.readPref(p, lab(1334)), null);
  });
  assert.strictEqual(L.readPref({ v: 1, cardDate: '2026-12-01', keep: 1 }, lab(0, { daysLeft: 0 })), null, 'no saved cap on card day');
});

check('the daily goal stands in as the saved cap when none is saved (and after card day drops one); a saved cap still wins', () => {
  const p = pace(underDays(10));
  p.goals = [{ from: '2026-11-10', goal: 60 }];
  let r = run({ pace: p });
  assert.strictEqual(r.saved.cap, 60);
  assert.strictEqual(r.saved.fromGoal, true);
  assert.strictEqual(r.gapBase, 'saved');
  assert.strictEqual(r.monthly.saved, 60 * r.D);
  assert.strictEqual(r.capIsCalculated, true, 'the slider itself still starts at Safe today');
  r = run({ pace: p, pref: { v: 1, cardDate: '2026-11-01', keep: 214 } });
  assert.strictEqual(r.saved.cap, 60, 'last cycle dropped: the goal again');
  r = run({ pace: p, pref: { v: 1, cardDate: '2026-12-01', keep: 214 } });
  assert.strictEqual(r.saved.fromGoal, false);
  assert.notStrictEqual(r.saved.cap, 60);
  assert.strictEqual(run().saved, null, 'no goal and none saved: none');
});

check('edge: a saved cap never goes below $0 a day', () => {
  const r = run({ lab: lab(100), pref: { v: 1, cardDate: '2026-12-01', keep: 214 } });
  assert.strictEqual(r.saved.cap, 0);
});

check('edge: new data, cap mode keeps the cap; cuts above a new p_i clamp down; a gone merchant loses its cut', () => {
  const s = { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 300, 'Corner Bakery Stand': 20 } };
  const m2 = { month: '2026-11', combined: 640, items: [{ label: 'Amazon', mtd: 340, count: 9 }, { label: 'DoorDash', mtd: 120, count: 4 }] };
  const r = run({ merchants: m2, session: s });
  assert.strictEqual(r.merchants[0].projected, 280);
  assert.strictEqual(r.merchants[0].cut, 280);
  const n = L.normalizeSession(s, r);
  same(n, { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 280 } });
});

check('edge: new data, keep mode keeps the goal and re-solves the cap', () => {
  const s = { mode: 'keep', cap: null, keep: 214, cuts: {} };
  assert.strictEqual(run({ session: s }).cap, 80);
  const r = run({ lab: lab(1264, { daysLeft: 13, monthDay: 18 }), session: s, today: '2026-11-18' });
  assert.strictEqual(r.cap, 80.77);
  assert.strictEqual(r.keep, 214);
  same(L.normalizeSession(s, r), s);
});

check('edge: a pinned Daily room cap is ignored, and noted', () => {
  const r = run({ room: { cap: 120, roomPerDay: 95.29, daysLeft: 14, throughDate: '2026-11-30' } });
  assert.strictEqual(r.c0, 95.29, 'the lab never uses room.cap');
  same(r.roomCap, { cap: 120 });
  assert.strictEqual(run({ room: { cap: 95.29 } }).roomCap, null);
  same(run({ lab: lab(-9.54), room: { cap: 1 } }).roomCap, { cap: 1 });
});

/* ---------- cuts, destinations ---------- */

check('cuts: each clamps at its own p_i', () => {
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: { DoorDash: 500 } } });
  assert.strictEqual(r.merchants[1].projected, 99);
  assert.strictEqual(r.cuts, 99);
});

check('cuts: together they clamp at combined * D / E, never the sum of the mtd figures', () => {
  // combined 640 over 17 days is 527.06 over 14; the asks sum to 408 + 99 + 33.
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 408, DoorDash: 99, 'Corner Bakery Stand': 33 } } });
  assert.strictEqual(r.cutsAsked, 540);
  assert.strictEqual(r.cuts, 527.06);
  assert.strictEqual(r.cutsLimited, true);
});

check('cuts: they come out of the cap and cannot make spending negative', () => {
  const r = run({ session: { mode: 'cap', cap: 10, keep: null, cuts: { Amazon: 408 } } });
  assert.strictEqual(r.cuts, 140);
  assert.strictEqual(r.effectiveCap, 0);
  assert.strictEqual(r.planned, 0);
  assert.strictEqual(r.keep, 1334);
});

check('cuts: a key press stops at p_i, at what combined has left, and at c * D', () => {
  // Amazon alone may go to its p_i of 408.
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: {} } });
  assert.strictEqual(r.merchants[0].max, 408);
  assert.strictEqual(L.nudgeCut({ mode: 'cap', cap: 80, cuts: { Amazon: 407 } }, r, 'Amazon', 1, 25).cuts.Amazon, 408);
  // With Amazon and DoorDash at their p_i, the bakery has 527.06 - 507 left: $20, not its 33.
  const s = { mode: 'cap', cap: 80, keep: null, cuts: { Amazon: 408, DoorDash: 99 } };
  const r2 = run({ session: s });
  assert.strictEqual(r2.cutsLimit, 527.06);
  same(r2.merchants.map((m) => [m.projected, m.max]), [[408, 408], [99, 99], [33, 20]]);
  let n = s;
  for (let k = 0; k < 40; k++) n = L.nudgeCut(n, run({ session: n }), 'Corner Bakery Stand', 1);
  assert.strictEqual(n.cuts['Corner Bakery Stand'], 20);
  assert.strictEqual(run({ session: n }).cuts, 527, 'the five together stay under combined');
  // A $10 cap over 14 days: the cuts together stop at $140.
  const r3 = run({ session: { mode: 'cap', cap: 10, keep: null, cuts: { DoorDash: 99 } } });
  assert.strictEqual(r3.merchants[0].max, 41);
  // Locked at $0 a day: every max is 0 and a press does nothing.
  const r4 = run({ session: { mode: 'cap', cap: 0, keep: null, cuts: { Amazon: 40 } } });
  same(r4.merchants.map((m) => m.max), [0, 0, 0]);
  same(L.nudgeCut({ mode: 'cap', cap: 0, cuts: { Amazon: 40 } }, r4, 'Amazon', 1).cuts, { Amazon: 40 }, 'locked: the session cut waits, unchanged');
});

check('destinations: card day first, from the cuts, then savings, AWWS, buffer (example B at a $100 cap)', () => {
  // A $100 cap is short 66 before any cut (1,400 - 1,334).
  const r = run({ session: { mode: 'cap', cap: 100, keep: null, cuts: {} } });
  same(r.destinations.card, { planned: 66, funded: 0 });
  assert.strictEqual(r.destinations.short, 66);
  // Amazon $40 and DoorDash $15 free 55: all of it to card day, still short 11.
  const r2 = run({ session: { mode: 'cap', cap: 100, keep: null, cuts: { Amazon: 40, DoorDash: 15 } } });
  same(r2.destinations.card, { planned: 66, funded: 55 });
  assert.strictEqual(r2.destinations.short, 11);
  same(r2.destinations.buckets.map((b) => b.funded), [0, 0, 0]);
  // Amazon $100: card day covered, 34 on to savings.
  const r3 = run({ session: { mode: 'cap', cap: 100, keep: null, cuts: { Amazon: 100 } } });
  same(r3.destinations.card, { planned: 66, funded: 66 });
  same(r3.destinations.buckets.map((b) => b.funded), [34, 0, 0]);
  // At $40 a day: 774 kept, savings full, AWWS full, buffer 124.
  const r4 = run({ session: { mode: 'cap', cap: 40, keep: null, cuts: {} } });
  same(r4.destinations.buckets.map((b) => b.funded), [500, 150, 124]);
  // Example A: nothing to cut from, the whole 9.54 is still short.
  same(run({ lab: lab(-9.54) }).destinations.card, { planned: 9.54, funded: 0 });
});

check('destinations: past the split is extra; a sent split wins, with fewer keys too', () => {
  const r = run({ session: { mode: 'cap', cap: 0, keep: null, cuts: {} } });
  same(r.destinations.buckets.map((b) => b.funded), [500, 150, 350]);
  assert.strictEqual(r.destinations.extra, 334);
  const sent = run({ lab: lab(1334, { split: [{ key: 'savings', amount: 600 }, { key: 'buffer', amount: 200 }] }), session: { mode: 'cap', cap: 50, keep: null, cuts: {} } });
  assert.strictEqual(sent.destinations.splitSource, 'snapshot');
  same(sent.destinations.buckets, [{ key: 'savings', planned: 600, funded: 600 }, { key: 'buffer', planned: 200, funded: 34 }]);
  assert.strictEqual(sent.destinations.extra, 0);
});

/* ---------- streak and yesterday ---------- */

check('streak: a day with no cap is skipped, a day over breaks it', () => {
  const days = [
    { date: '2026-11-10', spent: 50, cap: 90 },
    { date: '2026-11-11', spent: 140, cap: 90 },
    { date: '2026-11-12', spent: 50, cap: 90 },
    { date: '2026-11-13', spent: 300 },
    { date: '2026-11-14', spent: 90, cap: 90 },
    { date: '2026-11-16', spent: 20, cap: 90 }
  ];
  same(L.streak(pace(days), TODAY), { count: 3, open: false, full: false, logged: 5 });
  assert.strictEqual(L.streak(pace([]), TODAY).count, 0);
  assert.strictEqual(L.streak(undefined, TODAY).logged, 0, 'no log yet: "Starting your streak"');
});

check('streak: today in the list is not counted (the streak ends yesterday)', () => {
  const days = underDays(3).concat([{ date: TODAY, spent: 500, cap: 90 }]);
  assert.strictEqual(L.streak(pace(days), TODAY).count, 3);
});

check('streak: 31 under days runs to the list\'s end ("31+")', () => {
  const s = L.streak(pace(underDays(31)), TODAY);
  same(s, { count: 31, open: true, full: true, logged: 31 });
  assert.strictEqual(L.streak(pace(underDays(5)), TODAY).full, false);
});

check('yesterday: over by, no cap logged, and none in the list', () => {
  same(L.yesterday(pace([{ date: '2026-11-16', spent: 113.29, cap: 95.29 }]), TODAY), { date: '2026-11-16', spent: 113.29, cap: 95.29, under: false, by: 18 });
  same(L.yesterday(pace([{ date: '2026-11-16', spent: 40 }]), TODAY), { date: '2026-11-16', spent: 40, cap: null, under: null, by: null });
  assert.strictEqual(L.yesterday(pace([{ date: '2026-11-14', spent: 40, cap: 90 }]), TODAY), null);
});

/* ---------- the suggested move ---------- */

check('move: short with a merchant that covers it, "Skip $206 at Amazon"', () => {
  same(run({ session: { mode: 'cap', cap: 110, keep: null, cuts: {} } }).move, { kind: 'skipMerchant', amount: 206, merchant: 'Amazon' });
});

check('move: short with no merchant that covers it, "Spend $15 a day less"', () => {
  const r = run({ merchants: undefined, session: { mode: 'cap', cap: 110, keep: null, cuts: {} } });
  same(r.move, { kind: 'spendLess', perDay: 15 });
});

check('move: yesterday over, "Stay under $80 today to start a new streak"', () => {
  const days = underDays(5, '2026-11-15').concat([{ date: '2026-11-16', spent: 120, cap: 95.29 }]);
  same(run({ pace: pace(days), session: { mode: 'cap', cap: 80.6, keep: null, cuts: {} } }).move, { kind: 'newStreak', cap: 80 });
});

check('move: otherwise keep the streak going, with a skip when a merchant is 20% of the cap', () => {
  same(run({ session: { mode: 'cap', cap: 80, keep: null, cuts: {} } }).move, { kind: 'keepStreak', cap: 80, days: 11, skip: 'Amazon' });
  const small = { month: '2026-11', combined: 40, items: [{ label: 'Corner Bakery Stand', mtd: 40, count: 8 }] };
  same(run({ merchants: small }).move, { kind: 'keepStreak', cap: 95, days: 11, skip: null });
});

/* ---------- key presses ---------- */

check('steps: $1 ticks snap off the calculated cap and clamp at both ends', () => {
  const r = run();
  assert.strictEqual(L.nudgeCap(L.newSession(), r, 1).cap, 96);
  assert.strictEqual(L.nudgeCap(L.newSession(), r, -1).cap, 95);
  assert.strictEqual(L.nudgeCap({ mode: 'cap', cap: 0, cuts: {} }, r, -1).cap, 0);
  assert.strictEqual(L.nudgeCap({ mode: 'cap', cap: 195, cuts: {} }, r, 1, 25).cap, 196);
  assert.strictEqual(L.nudgeCut(L.newSession(), r, 'DoorDash', 1, 25).cuts.DoorDash, 25);
  same(L.nudgeCut({ mode: 'cap', cap: null, cuts: { DoorDash: 1 } }, r, 'DoorDash', -1).cuts, {});
});

check('drag: a finger on the line sets the cap, $5 steps on a wide slider, $1 on a narrow one, snaps to the marks', () => {
  const r = run();
  assert.strictEqual(r.capMax, 196);
  assert.strictEqual(L.capAt(L.newSession(), r, 0.5).cap, 98);
  assert.strictEqual(L.capAt(L.newSession(), r, 0.5).mode, 'cap');
  assert.strictEqual(L.capAt(L.newSession(), r, -1).cap, 0);
  assert.strictEqual(L.capAt(L.newSession(), r, 2).cap, 196);
  assert.strictEqual(L.capAt(L.newSession(), r, 0.5, 4).cap, r.c0);       // 98 is within $4 of 95.29
  const wide = { ok: true, capMax: 1124, c0: 561.81, saved: { cap: 60 } };
  assert.strictEqual(L.capAt(L.newSession(), wide, 61 / 1124).cap, 60);   // nearest $5
  assert.strictEqual(L.capAt(L.newSession(), wide, 63 / 1124).cap, 65);
  assert.strictEqual(L.capAt(L.newSession(), wide, 63 / 1124, 4).cap, 60); // the saved mark
  assert.strictEqual(L.capAt(L.newSession(), wide, 1).cap, 1124);         // the top, off the grid
  assert.strictEqual(L.capAt(L.newSession(), wide, 559 / 1124, 6).cap, 561.81);
  assert.strictEqual(L.capAt({ mode: 'cap', cap: 10, cuts: { A: 3 } }, wide, 0.1).cuts.A, 3);
  assert.strictEqual(L.capAt(L.newSession(), { ok: false }, 0.5).cap, null);
});

check('steps: a held key goes $1, $5, $25 on the cap and $5, $25, $100 on the keep goal', () => {
  same([0, 799, 800, 1999, 2000, 9000].map((t) => L.holdStep(t, 'cap')), [1, 1, 5, 5, 25, 25]);
  same([0, 799, 800, 2000].map((t) => L.holdStep(t, 'keep')), [5, 5, 25, 100]);
});

check('mode: toggling never moves a figure; keep goal steps of $5', () => {
  const r = run({ session: { mode: 'cap', cap: 80, keep: null, cuts: {} } });
  const k = L.toggleMode({ mode: 'cap', cap: 80, keep: null, cuts: {} }, r);
  assert.strictEqual(k.mode, 'keep');
  const rk = run({ session: k });
  assert.strictEqual(rk.cap, 80);
  assert.strictEqual(rk.keep, 214);
  const up = L.nudgeKeep(k, rk, 1);
  assert.strictEqual(up.keep, 215);
  assert.strictEqual(run({ session: up }).keep, 215);
  const back = L.toggleMode(up, run({ session: up }));
  assert.strictEqual(back.mode, 'cap');
  assert.strictEqual(run({ session: back }).keep, 215);
  same(L.newSession(), { mode: 'cap', cap: null, keep: null, cuts: {} }, '"Back to calculated"');
});

check('keep goal: clamps to what a cap of 0 to max can keep', () => {
  const r = run({ session: { mode: 'keep', cap: null, keep: 5000, cuts: {} } });
  assert.strictEqual(r.cap, 0);
  assert.strictEqual(r.keep, 1334);
  assert.strictEqual(r.keepMax, 1334);
  assert.strictEqual(r.keepMin, 1334 - 196 * 14);
});

/* ---------- runway and broken data ---------- */

check('runway: two points per step, ending at lab.room', () => {
  const w = L.runwayLine({ start: -1051, end: '2026-12-01', steps: [
    { date: '2026-11-19', delta: 3000, kind: 'pay' }, { date: '2026-11-20', delta: -200, kind: 'bill' },
    { date: '2026-12-01', delta: -415, kind: 'reserve' }
  ] });
  assert.strictEqual(w.points.length, 7);
  assert.strictEqual(w.end, 1334);
  assert.strictEqual(w.end, run().R);
  assert.strictEqual(L.runwayLine(null), null);
});

// Example B's runway (made up): headroom -1,051 this morning, paid on the 19th.
const RUNWAY_B = { start: -1051, end: '2026-12-01', steps: [
  { date: '2026-11-20', delta: -200, kind: 'bill' }, { date: '2026-11-19', delta: 3000, kind: 'pay' },
  { date: '2026-12-01', delta: -415, kind: 'reserve' }
] };

check('runway chart: days from this morning (D before card day) to card day, in date order, ending at R', () => {
  const r = run();
  const c = L.runwayChart(RUNWAY_B, r);
  assert.strictEqual(c.days, 14);
  assert.strictEqual(c.start, '2026-11-17');
  same(c.points.map((p) => [p.day, p.value]), [[0, -1051], [2, -1051], [2, 1949], [3, 1949], [3, 1749], [14, 1749], [14, 1334]]);
  assert.strictEqual(c.end, r.R);
  assert.strictEqual(c.points[c.points.length - 1].value, r.R);
  same(c.paydays, [{ day: 2, date: '2026-11-19', value: 1949 }]);
  // Nov 17 2026 is a Tuesday: one tick a day, card day included.
  assert.strictEqual(c.ticks.length, 15);
  same(c.ticks.slice(0, 3).map((t) => t.dow), [2, 3, 4]);
  assert.strictEqual(c.ticks[14].dow, 2);
});

check('runway chart: the y range holds 0, the line and the owed line at the top of the cap slider', () => {
  const r = run();
  const c = L.runwayChart(RUNWAY_B, r);
  assert.strictEqual(r.capMax, 196);
  assert.strictEqual(c.owedMax, 196 * 14);
  assert.strictEqual(c.lo, -1051);
  assert.strictEqual(c.hi, 2744);
  // The range does not follow the session: a cap or a cut moves only the owed line.
  const moved = L.runwayChart(RUNWAY_B, run({ session: { mode: 'cap', cap: 150, keep: null, cuts: { Amazon: 40 } } }));
  same([moved.lo, moved.hi], [c.lo, c.hi]);
  // The owed line ends at P, which stays inside the range at either end of the slider.
  [0, 196].forEach((cap) => {
    const x = run({ session: { mode: 'cap', cap: cap, keep: null, cuts: {} } });
    assert.ok(x.planned >= c.lo && x.planned <= c.hi, 'P ' + x.planned);
    assert.strictEqual(L.toCents(x.R - x.planned), x.keep);
  });
});

check('runway chart: a flat line still reaches card day; a step out of the window clamps to its edge', () => {
  const r = run();
  const flat = L.runwayChart({ start: 1334, end: '2026-12-01', steps: [] }, r);
  same(flat.points.map((p) => [p.day, p.value]), [[0, 1334], [14, 1334]]);
  const edges = L.runwayChart({ start: 1000, end: '2026-12-01', steps: [
    { date: '2026-11-10', delta: 500, kind: 'pay' }, { date: '2026-12-09', delta: -166, kind: 'bill' }] }, r);
  same(edges.points.map((p) => p.day), [0, 0, 0, 14, 14]);
  assert.strictEqual(edges.end, 1334);
});

check('runway chart: none without an equation, a runway, or for another card day', () => {
  const r = run();
  assert.strictEqual(L.runwayChart(null, r), null);
  assert.strictEqual(L.runwayChart({ start: 'x', steps: [] }, r), null);
  assert.strictEqual(L.runwayChart({ start: 5 }, r), null);
  assert.strictEqual(L.runwayChart(Object.assign({}, RUNWAY_B, { end: '2026-12-02' }), r), null);
  assert.strictEqual(L.runwayChart(RUNWAY_B, run({ lab: lab(1334, { daysLeft: 0 }) })), null);
  assert.strictEqual(L.runwayChart(RUNWAY_B, run({ lab: null })), null);
  assert.strictEqual(L.runwayChart(RUNWAY_B, null), null);
});

/* ---------- autopay days ---------- */

check('autopay: short on the 1st with a positive autopayRoom, the cap screen runs from it', () => {
  const r = run({ lab: lab(-954.2, { autopayRoom: 1400, autopayDate: '2026-12-07' }) });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.R, 1400);
  assert.strictEqual(r.c0, 100);
  assert.strictEqual(r.covered, true);
  assert.strictEqual(r.short, 0);
  assert.notStrictEqual(r.move && r.move.kind, 'moveMoney');
  // The 1st at the calculated $100 a day for 14 days: 954.20 + 1,400 short.
  same(r.autopay, { firstShort: 955, date: '2026-12-07', shortAt: 2355 });
  // Side by side: the calculated cap keeps nothing; no cap of your own yet.
  same(r.compare, { calc: { cap: 100, keep: 0, short: 0, firstShort: 2355 }, mine: null });
});

check('autopay: your cap beside the calculated one, and the 1st at each', () => {
  const r = run({ lab: lab(-954.2, { autopayRoom: 1400, autopayDate: '2026-12-07' }),
    pace: { days: [], goals: [{ from: '2026-11-01', goal: 60 }] } });
  // $60 a day for 14 days is 840: 560 left by the autopay day, the 1st 1,794.20 short.
  same(r.compare.mine, { cap: 60, keep: 560, short: 0, firstShort: 1795 });
  assert.strictEqual(r.saved.fromGoal, true);
});

check('autopay: both rooms negative, the move money screen with the autopay shortfall', () => {
  const r = run({ lab: lab(-954.2, { autopayRoom: -80.5, autopayDate: '2026-12-07' }) });
  assert.strictEqual(r.R, -80.5);
  assert.strictEqual(r.c0, 0);
  assert.strictEqual(r.covered, false);
  same(r.move, { kind: 'moveMoney', amount: 81 });
  same(r.autopay, { firstShort: 955, date: '2026-12-07', shortAt: 955 });
});

check('autopay: ignored when the room is not below zero, or no autopayRoom is sent', () => {
  const a = run({ lab: lab(500, { autopayRoom: 90, autopayDate: '2026-12-07' }) });
  assert.strictEqual(a.R, 500);
  assert.strictEqual(a.autopay, null);
  const b = run({ lab: lab(-20) });
  assert.strictEqual(b.R, -20);
  assert.strictEqual(b.autopay, null);
  const c = run({ lab: lab(-20, { autopayRoom: 'lots' }) });
  assert.strictEqual(c.R, -20);
  assert.strictEqual(c.autopay, null);
  const d = run({ lab: lab(-20, { autopayRoom: 140 }) });
  same(d.autopay, { firstShort: 20, date: null, shortAt: 160 });
});

/* ---------- the daily goal and the trend ---------- */

// 31 days ending Nov 16 (yesterday for TODAY): spent from the function.
function spendDays(fn, end) {
  const out = [];
  for (let i = 30; i >= 0; i--) out.push({ date: L.addDays(end || '2026-11-16', -i), spent: fn(i) });
  return out;
}

check('goal: each day against the goal in force that day; days before the first goal skipped; 14 day window', () => {
  // Under (50) on even days back from Nov 16, over (75) on odd ones; goal 60 from Nov 5, 80 from Nov 12.
  const p = pace(spendDays((i) => (i % 2 ? 75 : 50)));
  p.goals = [{ from: '2026-11-12', goal: 80 }, { from: '2026-11-05', goal: 60 }];
  const t = L.goalTrend(p, TODAY);
  assert.strictEqual(t.goal, 80);
  same(t.goals.map((g) => g.from), ['2026-11-05', '2026-11-12'], 'sorted oldest first');
  // Nov 3..16 is the window; Nov 3, 4 have no goal. Nov 5..11 against 60: 3 under; Nov 12..16 against 80: all 5.
  const judged = t.series.filter((d) => d.date >= '2026-11-03' && d.over !== null);
  assert.strictEqual(t.goalDays.of, 12);
  assert.strictEqual(t.goalDays.under, judged.filter((d) => !d.over).length);
  assert.strictEqual(t.goalDays.under, 8);
  assert.strictEqual(t.streak.count, 5, 'Nov 12-16 under 80, Nov 11 (75) over 60');
  assert.strictEqual(t.streak.open, false);
  same(t.series[0], { date: '2026-10-17', spent: 50, goal: null, over: null });
  same(t.series[30], { date: '2026-11-16', spent: 50, goal: 80, over: false });
  same(t.yesterday, { spent: 50, goal: 80, over: false });
});

check('goal: none set gives no goal row; a goal at the cent is under; missing days neither count nor break', () => {
  const none = L.goalTrend(pace(spendDays(() => 40)), TODAY);
  assert.strictEqual(none.goal, null);
  assert.strictEqual(none.goalDays, null);
  assert.strictEqual(none.streak, null);
  assert.strictEqual(none.avg7, 40, 'averages still come back');
  assert.strictEqual(none.series.length, 31);
  const list = spendDays(() => 60).filter((d) => d.date !== '2026-11-14');
  const p = pace(list);
  p.goals = [{ from: '2026-10-01', goal: 60 }];
  const t = L.goalTrend(p, TODAY);
  same(t.goalDays, { under: 13, of: 13 });
  same(t.streak, { count: 30, open: true });
  assert.strictEqual(t.series[28].spent, null);
  assert.strictEqual(t.series[28].over, null);
  // Today's entry is never judged (the day is not over).
  const withToday = pace(list.concat([{ date: TODAY, spent: 500 }]));
  withToday.goals = p.goals;
  assert.strictEqual(L.goalTrend(withToday, TODAY).streak.count, 30);
  assert.strictEqual(L.goalTrend(withToday, TODAY).hi, 60);
  // A bad goal entry is ignored.
  const bad = pace(list);
  bad.goals = [null, { from: 'soon', goal: 5 }, { from: '2026-11-01', goal: 0 }];
  assert.strictEqual(L.goalTrend(bad, TODAY).goal, null);
});

check('trend: 7 day vs 30 day average, steady within 3%, null without a longer history', () => {
  // Last 7 days 40, the 23 before them 70: avg30 = (7*40 + 23*70) / 30 = 63.
  const t = L.goalTrend(pace(spendDays((i) => (i < 7 ? 40 : 70))), TODAY);
  assert.strictEqual(t.avg7, 40);
  assert.strictEqual(t.avg30, 63);
  assert.strictEqual(t.n7, 7);
  assert.strictEqual(t.n30, 30, 'the 31st day back is in the graph, not the average');
  assert.strictEqual(t.trend, 'falling');
  assert.strictEqual(L.goalTrend(pace(spendDays((i) => (i < 7 ? 90 : 70))), TODAY).trend, 'rising');
  // 64 against 63 is within 3%.
  const flat = L.goalTrend(pace(spendDays((i) => (i < 7 ? 64.5 : 62.5))), TODAY);
  assert.strictEqual(flat.trend, 'flat');
  // Only a week logged: nothing to compare.
  assert.strictEqual(L.goalTrend(pace(underDays(7)), TODAY).trend, null);
  assert.strictEqual(L.goalTrend(pace([]), TODAY).avg7, null);
  assert.strictEqual(L.goalTrend(null, TODAY).series.length, 31);
});

check('compute carries the trend, with or without a lab section', () => {
  const p = pace(spendDays(() => 50));
  p.goals = [{ from: '2026-11-01', goal: 60 }];
  assert.strictEqual(run({ pace: p }).trend.goalDays.under, 14);
  assert.strictEqual(L.compute({ pace: p, today: TODAY }).trend.goal, 60);
  assert.strictEqual(L.goalFor(p.goals, '2026-10-31'), null);
});

check('goal control: whole dollar steps from $1 to $1,000; starts at the 30 day average rounded down to $5', () => {
  assert.strictEqual(L.nudgeGoal(60, 1), 61);
  assert.strictEqual(L.nudgeGoal(60, -1, 5), 55);
  assert.strictEqual(L.nudgeGoal(62, 1, 5), 65);
  assert.strictEqual(L.nudgeGoal(1, -1), 1);
  assert.strictEqual(L.nudgeGoal(999, 1, 25), 1000);
  assert.strictEqual(L.nudgeGoal(null, 1), 2);
  assert.strictEqual(L.goalStart({ avg30: 61.83 }), 60);
  assert.strictEqual(L.goalStart({ avg30: 3 }), 50);
  assert.strictEqual(L.goalStart(null), 50);
});

check('week: the last 7 days against your cap and that day\'s logged cap, each judged on its own day', () => {
  const pace = { days: [
    { date: '2026-11-09', spent: 10 },
    { date: '2026-11-10', spent: 59.93 },
    { date: '2026-11-11', spent: 144.58 },
    { date: '2026-11-12', spent: 66.42, cap: 168.43 },
    { date: '2026-11-13', spent: 300, cap: 200 },
    { date: '2026-11-14', spent: 300, cap: 400 },
    { date: '2026-11-16', spent: 29.29, cap: 241.82 }
  ], goals: [{ from: '2026-11-11', goal: 60 }] };
  const w = L.week(pace, '2026-11-17');
  same(w.map((d) => d.date), ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16']);
  // Before the first goal: not judged against it.
  same([w[0].vsGoal, w[0].underGoal, w[0].vsCap], [null, null, null]);
  same([w[1].vsGoal, w[1].underGoal], [84.58, false]);
  // $300 over a $200 cap stays a miss; the next day's $400 cap judges only that day.
  same([w[3].vsCap, w[3].underCap, w[4].vsCap, w[4].underCap], [100, false, -100, true]);
  // A day with no entry is neither.
  same([w[5].spent, w[5].vsGoal, w[5].vsCap], [null, null, null]);
  same([w[6].vsGoal, w[6].vsCap, w[6].underGoal, w[6].underCap], [-30.71, -212.53, true, true]);
  // compute carries it, with the streak against the logged caps beside it.
  const r = run({ pace: pace, today: '2026-11-17' });
  assert.strictEqual(r.week.length, 7);
  assert.strictEqual(r.streak.count, 2);
});

/* ---------- the split: buckets inside the freed pool ---------- */

const SPLIT3 = [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150 }, { key: 'buffer', amount: 350 }];
function rowsOf(a, b, c) { return [{ key: 'savings', amount: a }, { key: 'awws', amount: b }, { key: 'buffer', amount: c }]; }
function amounts(list) { return list.map((x) => x.amount); }

check('allocate: up takes from Unassigned first, then from the buckets under it (the last first)', () => {
  // Pool 1100, plans 1000: 100 unassigned. Savings +150: 100 from Unassigned, 50 from buffer.
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1100, 'savings', 650)), [650, 150, 300]);
  // Only Unassigned needed.
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1100, 'awws', 200)), [500, 200, 350]);
  // More than buffer has: buffer to 0, then AWWS.
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1000, 'savings', 900)), [900, 100, 0]);
  // The last bucket has nothing under it: only Unassigned.
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1100, 'buffer', 2000)), [500, 150, 450]);
});

check('allocate: down gives to Unassigned; never over the pool, never below 0, whole dollars', () => {
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1000, 'awws', 100)), [500, 100, 350]);
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1000, 'awws', -40)), [500, 0, 350]);
  // A bucket stops at what the ones above it leave.
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1000, 'awws', 900)), [500, 500, 0]);
  same(amounts(L.allocate(rowsOf(500, 150, 350), 1000, 'savings', 5000)), [1000, 0, 0]);
  // Untouched buckets keep their cents; the moved one is whole dollars.
  same(amounts(L.allocate(rowsOf(500.4, 150.5, 349.6), 1000, 'savings', 495)), [495, 150.5, 349.6]);
  // Plans already over the pool: down changes only that bucket; up only by
  // taking from the buckets under it, dollar for dollar (the total never grows).
  same(amounts(L.allocate(rowsOf(500, 150, 350), 300, 'savings', 495)), [495, 150, 350]);
  same(amounts(L.allocate(rowsOf(500, 150, 350), 300, 'buffer', 345)), [500, 150, 345]);
  same(amounts(L.allocate(rowsOf(100, 150, 350), 300, 'savings', 105)), [105, 150, 345]);
  same(amounts(L.allocate(rowsOf(350, 150, 100), 300, 'awws', 155)), [350, 150, 100], 'the buckets above already pass the pool: no room up');
  same(amounts(L.allocate(rowsOf(100, 50, 350), 300, 'awws', 100)), [100, 100, 300]);
  same(amounts(L.allocate(rowsOf(500, 150, 350), 0, 'awws', 50)), [500, 50, 350]);
  // An unknown key: unchanged.
  same(amounts(L.allocate(rowsOf(100, 100, 100), 250, 'rent', 10)), [100, 100, 100]);
});

check('nudgeSplit with plans over the pool (R 3000, 10 days, cap $270: $300 freed, plans 500/150/350): one Left touches only that bucket', () => {
  const L10 = { room: 3000, spentToday: 0, daysLeft: 10, cardDate: '2026-11-27', monthDay: 17, split: SPLIT3 };
  let s = { mode: 'cap', cap: 270, cuts: {} };
  let r = L.compute({ lab: L10, today: TODAY, session: s });
  same([r.split.pool, r.split.over], [300, 700]);
  s = L.nudgeSplit(s, r, 'savings', -1);
  r = L.compute({ lab: L10, today: TODAY, session: s });
  same(L.splitBody(r), { savings: 495, awws: 150, buffer: 350 });
  assert.strictEqual(r.split.over, 695);
  // Right on buffer: nothing under it and nothing unassigned: no move.
  same(L.nudgeSplit(s, r, 'buffer', 1).split, s.split);
  // Right on AWWS: savings above it already takes the whole pool: no move.
  same(L.nudgeSplit(s, r, 'awws', 1).split, s.split);
  // Right on savings: it alone already passes the pool: no move either.
  same(L.nudgeSplit(s, r, 'savings', 1).split, s.split);
  // Cents of an untouched bucket go as they are.
  const C = Object.assign({}, L10, { split: [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150.5 }, { key: 'buffer', amount: 350.25 }] });
  s = { mode: 'cap', cap: 150, cuts: {} };
  r = L.compute({ lab: C, today: TODAY, session: s });
  s = L.nudgeSplit(s, r, 'savings', 1);
  r = L.compute({ lab: C, today: TODAY, session: s });
  same(L.splitBody(r), { savings: 505, awws: 150.5, buffer: 350.25 });
});

check('split view: the pool is what the cap keeps; Unassigned, over, each bucket\'s room', () => {
  // R 3000 over 10 days: at $150 a day the cap keeps 1500.
  const L10 = { room: 3000, spentToday: 0, daysLeft: 10, cardDate: '2026-11-27', monthDay: 17, split: SPLIT3 };
  let r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 150, cuts: {} } });
  assert.strictEqual(r.split.pool, 1500);
  same([r.split.total, r.split.unassigned, r.split.over, r.split.changed], [1000, 500, 0, false]);
  same(r.split.rows.map((x) => [x.key, x.value, x.max]), [['savings', 500, 1500], ['awws', 150, 1000], ['buffer', 350, 850]]);
  // At $250 a day it keeps 500: the plans need 500 more; savings shows 500 of 500, the rest nothing.
  r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 250, cuts: {} } });
  same([r.split.pool, r.split.unassigned, r.split.over], [500, 0, 500]);
  same(r.destinations.buckets.map((b) => [b.funded, b.planned]), [[500, 500], [0, 150], [0, 350]]);
  // Short at the cap: no pool.
  r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 320, cuts: {} } });
  same([r.split.pool, r.split.over], [0, 1000]);
});

check('nudgeSplit: $5 steps inside the pool, the plan becomes the shown amount, OK\'s body', () => {
  const L10 = { room: 3000, spentToday: 0, daysLeft: 10, cardDate: '2026-11-27', monthDay: 17, split: SPLIT3 };
  let s = { mode: 'cap', cap: 150, cuts: {} };
  let r = L.compute({ lab: L10, today: TODAY, session: s });
  assert.strictEqual(L.splitBody(r), null, 'nothing changed: no POST');
  s = L.nudgeSplit(s, r, 'awws', 1);
  same(s.split, { savings: 500, awws: 155, buffer: 350 });
  r = L.compute({ lab: L10, today: TODAY, session: s });
  same(r.destinations.buckets.map((b) => [b.funded, b.planned]), [[500, 500], [155, 155], [350, 350]]);
  same([r.split.unassigned, r.split.changed], [495, true]);
  same(L.splitBody(r), { savings: 500, awws: 155, buffer: 350 });
  // A held key: $100 a step; savings to the top of the pool takes Unassigned, then buffer, then AWWS.
  for (let i = 0; i < 12; i++) { s = L.nudgeSplit(s, r, 'savings', 1, 100); r = L.compute({ lab: L10, today: TODAY, session: s }); }
  same(s.split, { savings: 1500, awws: 0, buffer: 0 });
  same([r.split.unassigned, r.split.over], [0, 0]);
  // At an end a press changes nothing (the same plans).
  const same0 = L.nudgeSplit(s, r, 'buffer', -1);
  same(same0.split, s.split);
  // Down frees to Unassigned.
  s = L.nudgeSplit(s, r, 'savings', -1, 5);
  r = L.compute({ lab: L10, today: TODAY, session: s });
  same([s.split.savings, r.split.unassigned], [1495, 5]);
  // Back to the snapshot's plans: no POST.
  r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 150, cuts: {}, split: { savings: 500, awws: 150, buffer: 350 } } });
  assert.strictEqual(L.splitBody(r), null);
  // A bucket not in the split goes as 0.
  r = L.compute({ lab: Object.assign({}, L10, { split: [{ key: 'savings', amount: 100 }] }), today: TODAY, session: { mode: 'cap', cap: 150, cuts: {}, split: { savings: 120 } } });
  same(L.splitBody(r), { savings: 120, awws: 0, buffer: 0 });
  // The split survives new data (normalizeSession) and a copy.
  same(L.normalizeSession(s, r).split, s.split);
});

check('fit cap to my split: the cap at which the pool equals the plans, or why not', () => {
  const L10 = { room: 3000, spentToday: 0, daysLeft: 10, cardDate: '2026-11-27', monthDay: 17, split: SPLIT3 };
  let r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 250, cuts: {} } });
  same(r.split.fit, { ok: true, cap: 200, total: 1000 });
  let s = L.fitCap({ mode: 'keep', keep: 10, cap: null, cuts: {} }, r);
  same([s.mode, s.cap], ['cap', 200]);
  r = L.compute({ lab: L10, today: TODAY, session: s });
  same([r.split.pool, r.split.unassigned, r.split.over, r.split.fit.reason], [1000, 0, 0, 'fits']);
  same(L.fitCap(s, r), s);
  // With cuts: they come out of the cap, so the fitted cap is higher by the cuts per day.
  const M1 = { month: '2026-11', combined: 500, items: [{ label: 'Shop', mtd: 340, count: 4 }] };
  r = L.compute({ lab: L10, merchants: M1, today: TODAY, session: { mode: 'cap', cap: 250, cuts: { Shop: 100 } } });
  assert.ok(r.split.fit.ok);
  assert.strictEqual(L.toCents(r.split.fit.cap), 210);
  r = L.compute({ lab: L10, merchants: M1, today: TODAY, session: L.fitCap({ mode: 'cap', cap: 250, cuts: { Shop: 100 } }, r) });
  assert.strictEqual(r.split.pool, 1000);
  // More than even $0 a day frees.
  r = L.compute({ lab: Object.assign({}, L10, { room: 800 }), today: TODAY, session: L.newSession() });
  same(r.split.fit, { ok: false, reason: 'tooBig', need: 200 });
  same(L.fitCap(L.newSession(), r), L.newSession());
  // Plans of $0 with nothing freed already fit; with $500 freed the cap rises to free none.
  r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 300, cuts: {}, split: { savings: 0, awws: 0, buffer: 0 } } });
  same(r.split.fit, { ok: false, reason: 'fits' });
  r = L.compute({ lab: L10, today: TODAY, session: { mode: 'cap', cap: 250, cuts: {}, split: { savings: 0, awws: 0, buffer: 0 } } });
  same(r.split.fit, { ok: true, cap: 300, total: 0 });
});

check('broken data never throws', () => {
  const junk = [undefined, null, 'x', 3, {}, { room: 'a' }, { room: 5, daysLeft: -1 }];
  junk.forEach((j) => {
    const r = L.compute({ lab: j, merchants: j, pace: j, room: j, cardDay: j, session: j, pref: j, today: j });
    assert.strictEqual(r.ok, false);
  });
  L.compute();
  const r = run({ merchants: { items: [null, { label: 3 }, { label: 'Ok', mtd: 10 }] }, pace: { days: [null, { date: 'soon' }] } });
  same(r.merchants.map((m) => m.label), ['Ok']);
  assert.strictEqual(r.streak.count, 0);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
