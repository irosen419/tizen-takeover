/*
 * Checking by month: the arithmetic the Net worth tile's line and the
 * Checking by month widget share. No drawing, no clock (callers pass today).
 *
 * The budget app takes one checking balance a month, after the card payments
 * made on the 1st have posted (its checking_months.py): the 2nd at 8 PM,
 * unless the 1st is a Friday, Saturday or Sunday, then the first Tuesday. The
 * snapshot's checkingMonths section sends them newest first:
 *   { months: [ { date: '2027-01-05', balance: 1362.40 }, ... ] }
 * The owner asked for it on 2026-12-03.
 *
 *   derive(section)   null, or { months: [{ day, date, balance, change }]
 *                     oldest first (change null on the first), latest:
 *                     { from, to, change } or null with one month }.
 *                     day is a whole day number (days since 1970-01-01 UTC).
 *   snapshotDay(y, m) the day number of month m's (1-12) snapshot.
 *   nextDay(today)    the next snapshot day after the day number today (a
 *                     snapshot day itself counts when it is today, since it
 *                     is taken that evening).
 *
 * Plain ES5. window.HUB_CHECKING.
 */
(function () {
  'use strict';

  var DAY = 86400000;

  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

  function dayOf(text) {
    var m = typeof text === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
    if (!m) return null;
    var ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    var d = new Date(ms);
    if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
    return Math.round(ms / DAY);
  }

  function cents(v) { return Math.round(v * 100); }

  function derive(sec) {
    if (!sec || typeof sec !== 'object' || !isArr(sec.months)) return null;
    var rows = [];
    for (var i = 0; i < sec.months.length; i++) {
      var r = sec.months[i];
      var day = r ? dayOf(r.date) : null;
      if (day === null || typeof r.balance !== 'number' || !isFinite(r.balance)) continue;
      rows.push({ day: day, date: r.date, balance: r.balance, change: null });
    }
    if (!rows.length) return null;
    rows.sort(function (a, b) { return a.day - b.day; });
    var out = [];
    for (i = 0; i < rows.length; i++) {
      if (out.length && out[out.length - 1].day === rows[i].day) continue;
      out.push(rows[i]);
    }
    for (i = 1; i < out.length; i++) out[i].change = (cents(out[i].balance) - cents(out[i - 1].balance)) / 100;
    var n = out.length;
    return {
      months: out,
      latest: n > 1 ? { from: out[n - 2].day, to: out[n - 1].day, change: out[n - 1].change } : null
    };
  }

  function snapshotDay(y, m) {
    var first = Date.UTC(y, m - 1, 1);
    var wd = new Date(first).getUTCDay(); // Sunday 0 ... Saturday 6
    var add = (wd === 5 || wd === 6 || wd === 0) ? ((2 - wd + 7) % 7) : 1;
    return Math.round(first / DAY) + add;
  }

  function nextDay(today) {
    var d = new Date(today * DAY);
    var y = d.getUTCFullYear();
    var m = d.getUTCMonth() + 1;
    var s = snapshotDay(y, m);
    if (s >= today) return s;
    return m === 12 ? snapshotDay(y + 1, 1) : snapshotDay(y, m + 1);
  }

  window.HUB_CHECKING = { derive: derive, snapshotDay: snapshotDay, nextDay: nextDay, dayOf: dayOf };
})();
