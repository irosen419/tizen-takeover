/*
 * Checking by month: the arithmetic the Net worth tile's line and the
 * Checking by month widget share. No drawing, no clock (callers pass today).
 *
 * The budget app takes one checking balance a month, after the card payments
 * made on the 1st have posted (its checking_months.py): the 2nd at 8 PM,
 * unless the 1st is a Friday, Saturday or Sunday, then the first Tuesday. The
 * snapshot's checkingMonths section sends them newest first:
 *   { months: [ { date: '2027-01-05', balance: 1362.40 }, ... ] }
 * Since 2026-12-03 the month waits until every card is paid: the earliest
 * day above is when it starts checking, then each evening at 8 PM until all
 * are paid, or the cap day saves it anyway. Such a month carries
 * paid: 3, cards: 4. While a month waits, the section carries
 *   waiting: { since: '2027-01-05', missing: ['Prime Visa'], cap: '2027-01-10' }
 * The owner asked for it on 2026-12-03.
 * Past months worked back from the transactions (not saved on the day) carry
 * estimate: true (the owner, 2026-12-04: worth comparing against, not his
 * pattern now). Only the six calendar months up to the newest are kept: the
 * newest month and the five before it.
 *
 *   derive(section)   null, or { months: [{ day, date, balance, change, partial }]
 *                     oldest first (change null on the first; partial null,
 *                     or { paid, of } when saved before every card was paid;
 *                     estimate true or false; prevEstimate true when the
 *                     change is against an estimate, even one no longer shown),
 *                     latest: { from, to, change } between the two newest
 *                     months, or null with one month or when either of them
 *                     is an estimate (the big change stays on real months),
 *                     waiting: null, or { since, missing: [names], cap }
 *                     (day numbers; cap may be null), only when newer than
 *                     the newest month }.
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

  function whole(v) { return typeof v === 'number' && isFinite(v) && v >= 0 && Math.floor(v) === v; }

  function waitingOf(w, newest) {
    if (!w || typeof w !== 'object' || !isArr(w.missing)) return null;
    var since = dayOf(w.since);
    if (since === null || since <= newest) return null;
    var names = [];
    for (var i = 0; i < w.missing.length; i++) {
      if (typeof w.missing[i] === 'string' && w.missing[i]) names.push(w.missing[i]);
    }
    if (!names.length) return null;
    var cap = dayOf(w.cap);
    return { since: since, missing: names, cap: cap !== null && cap >= since ? cap : null };
  }

  var SHOWN = 6;

  function monthNum(day) {
    var d = new Date(day * DAY);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  }

  function cents(v) { return Math.round(v * 100); }

  function derive(sec) {
    if (!sec || typeof sec !== 'object' || !isArr(sec.months)) return null;
    var rows = [];
    for (var i = 0; i < sec.months.length; i++) {
      var r = sec.months[i];
      var day = r ? dayOf(r.date) : null;
      if (day === null || typeof r.balance !== 'number' || !isFinite(r.balance)) continue;
      var part = null;
      if (whole(r.paid) && whole(r.cards) && r.paid < r.cards) part = { paid: r.paid, of: r.cards };
      rows.push({ day: day, date: r.date, balance: r.balance, change: null, partial: part, estimate: r.estimate === true, prevEstimate: false });
    }
    if (!rows.length) return null;
    rows.sort(function (a, b) { return a.day - b.day; });
    var out = [];
    for (i = 0; i < rows.length; i++) {
      if (out.length && out[out.length - 1].day === rows[i].day) continue;
      out.push(rows[i]);
    }
    for (i = 1; i < out.length; i++) {
      out[i].change = (cents(out[i].balance) - cents(out[i - 1].balance)) / 100;
      out[i].prevEstimate = out[i - 1].estimate; // the change is against an estimate
    }
    // The newest month and the five calendar months before it (changes are
    // worked first, so the oldest one shown still has its change).
    var top = monthNum(out[out.length - 1].day);
    var keep = [];
    for (i = 0; i < out.length; i++) if (monthNum(out[i].day) > top - SHOWN) keep.push(out[i]);
    out = keep;
    var n = out.length;
    return {
      months: out,
      latest: n > 1 && !out[n - 2].estimate && !out[n - 1].estimate ? { from: out[n - 2].day, to: out[n - 1].day, change: out[n - 1].change } : null,
      waiting: waitingOf(sec.waiting, out[n - 1].day)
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
