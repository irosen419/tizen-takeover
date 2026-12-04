/*
 * Checking by month: one tile fed by the "checkingMonths" section of the
 * budget snapshot (docs/budget-snapshot.md). The budget app takes one checking
 * balance a month, after the card payments made on the 1st have posted (the
 * 2nd at 8 PM, or the first Tuesday when the 1st is a Friday, Saturday or
 * Sunday), so a paycheck or the month's bills never make it look better or
 * worse than it is. The owner asked for it on 2026-12-03, to see whether
 * checking is growing before money goes to savings or the business.
 *
 *   checking   The change from the month before, big, always signed, green
 *              up and coral down, with the two dates ("Dec 3 → Jan 5"), then
 *              one bar per month (the balance), the newest bright with its
 *              figure. With one month: that balance and when the next one is
 *              taken. 1 row: the change and the dates. 1 column: the change.
 *              OK opens it in place: every month, its balance and change,
 *              and the rule for when it is taken.
 *
 * The math is app/checking-math.js (shared with the Net worth tile's line).
 * A month waits until every card is paid (the owner, 2026-12-03): while it
 * does, a line under the change names the cards still to pay ("Waiting on
 * Prime Visa · checks 8 PM") and the panel says when it saves anyway; a
 * month saved anyway gets a "3 of 4 paid" tag in the panel.
 * Past months worked back from the transactions (estimate: true; the owner,
 * 2026-12-04: accurate, but not his pattern now) are quiet: dashed, faint
 * bars, a small key under the chart, an "Estimate" tag in the panel. The big
 * change only ever compares two real months. Six months show: the newest and
 * the five before it (checking-math.js).
 * Guest mode (guest.js) blurs every dollar figure; the bars' shapes stay.
 * With no section it says "Waiting for the budget app"; data over 2 hours old
 * dims and says "as of 9:10 AM". widgets.budget.show: false hides it too.
 *
 * Every word is in EN; the Spanish is under 'checking.<path>' in app/i18n.js.
 * Money keeps its US form ($1,265). Plain ES5; nothing animates.
 */
(function () {
  'use strict';

  var EN = {
    title: 'Checking by month',
    titleShort: 'Checking',
    monthsShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    dateShort: '{mon} {d}',
    am: 'AM',
    pm: 'PM',
    thousands: ',',
    cash: '${n}',
    minus: '−',
    plus: '+',
    asOf: 'as of {t}',
    span: '{from} → {to}',
    since: 'since {from}',
    first: 'Saved {date}',
    firstNext: 'The change shows after {date}.',
    next: 'Next {date}',
    rule: 'Taken from the 2nd at 8 PM (the first Tuesday when the 1st is a Friday, Saturday or Sunday), once every card is paid; until then it checks again each evening.',
    and: ' and ',
    waitLine: 'Waiting on {cards} · checks 8 PM',
    waitShort: 'Waiting on {cards}',
    waitCount: 'Waiting on {n} cards',
    waitOne: 'Waiting on 1 card',
    waitNote: 'This month waits until every card is paid. Still waiting on {cards}; it checks again each evening at 8 PM.',
    waitCap: 'It saves anyway on {date}.',
    partTag: '{paid} of {of} paid',
    partNote: 'Saved on the last day it waits, before every card was paid.',
    estTag: 'Estimate',
    estHero: 'Estimate for {date}',
    estKey: 'Dashed bars are estimates',
    estKeyShort: 'Dashed: estimates',
    estNote: 'Estimates are worked back from the checking transactions, not saved on the day. They are there to compare against.',
    states: {
      off: { head: 'Needs the Pi',
        line: 'Checking by month comes from the hub server on the Raspberry Pi. Live updates are off on this TV: set live.server in config.js to the Pi’s address.',
        short: 'Live updates are off.' },
      quiet: { head: 'Needs the Pi', line: 'This TV hasn’t reached the hub server on the Pi yet. It keeps trying quietly.', short: 'Waiting for the Pi.' },
      lost: { head: 'Can’t reach the Pi', line: 'This tile fills in as soon as the Pi answers again.', short: 'Trying again quietly.' },
      loading: { head: 'Loading…', line: '', short: '' },
      waiting: { head: 'Waiting for the budget app',
        line: 'The budget app on the Pi saves one checking balance a month and sends it here. docs/budget-snapshot.md says how.',
        short: 'It sends one balance a month.' },
      hidden: { head: 'Budget is hidden', line: 'widgets.budget.show is off in config.js, so no budget figures show on this TV.', short: 'Turned off in config.js.' }
    },
    broken: '{title} couldn’t be shown'
  };

  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

  var STRINGS = EN;

  function I18N() {
    var x = window.HUB_I18N;
    return x && typeof x.localize === 'function' ? x : null;
  }

  function localizeStrings() {
    var x = I18N();
    try { STRINGS = x ? x.localize(EN, 'checking') : EN; } catch (e) { STRINGS = EN; }
  }
  localizeStrings();

  var CACHE_KEY = 'homeHub.checking.v1';
  var MIN = 60000;
  var DAY = 24 * 60 * MIN;
  var STALE = 2 * 60 * MIN;
  var FALLBACK_TZ = 'America/Chicago';

  /* ---------- small helpers ---------- */

  function el(tag, cls, parent, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function fill(text, map) {
    return String(text).replace(/\{(\w+)\}/g, function (all, k) {
      return map && map.hasOwnProperty(k) ? String(map[k]) : all;
    });
  }

  function now() { return new Date().getTime(); }

  function warn(text) {
    try { if (window.console && console.warn) console.warn('Checking by month: ' + text); } catch (e) { /* ignore */ }
  }

  function fmtNum(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, STRINGS.thousands);
  }

  function cash(n) {
    var r = Math.round(n);
    return (r < 0 ? STRINGS.minus : '') + fill(STRINGS.cash, { n: fmtNum(Math.abs(r)) });
  }

  // "+$212", "−$148", "$0": always signed, so colour never carries it alone.
  function signedCash(n) { return (Math.round(n) > 0 ? STRINGS.plus : '') + cash(n); }

  function tone(n) { return Math.round(n) > 0 ? 'is-up' : Math.round(n) < 0 ? 'is-down' : ''; }

  function overH(node) { return node.scrollHeight > node.clientHeight + 1; }
  function overW(node) { return node.scrollWidth > node.clientWidth + 1; }

  function fitForms(node, forms) {
    for (var i = 0; i < forms.length; i++) {
      if (!forms[i]) continue;
      node.textContent = forms[i];
      if (!overW(node)) return true;
    }
    node.style.display = 'none';
    return false;
  }

  function fitWidth(node) {
    node.style.fontSize = '';
    if (!node.clientWidth || !overW(node)) return;
    var size = parseFloat(window.getComputedStyle(node).fontSize) || 40;
    for (var i = 0; i < 16 && overW(node); i++) {
      size = size * 0.9;
      node.style.fontSize = size.toFixed(1) + 'px';
    }
  }

  function parseIso(s) {
    if (typeof s !== 'string') return NaN;
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?Z$/.exec(s);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
    var t = Date.parse(s);
    return isNaN(t) ? NaN : t;
  }

  /* ---------- the Pi's time zone ---------- */

  var zoneFmt = null;
  var zoneName = '';

  function tzName() {
    var c = null;
    try { c = window.HUB_LIVE && window.HUB_LIVE.get('calendar'); } catch (e) { c = null; }
    return (c && typeof c.tz === 'string' && c.tz) || FALLBACK_TZ;
  }

  function wall(ms) {
    var tz = tzName();
    if (tz !== zoneName) {
      zoneName = tz;
      zoneFmt = null;
      try {
        zoneFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: 'numeric',
          day: 'numeric', hour: 'numeric', minute: 'numeric' });
      } catch (e) { zoneFmt = null; }
    }
    if (zoneFmt) {
      try {
        var m = /(\d+)\D+(\d+)\D+(\d+)\D+(\d+)\D+(\d+)/.exec(zoneFmt.format(new Date(ms)));
        if (m) return [+m[3], +m[1], +m[2], +m[4] % 24, +m[5]];
      } catch (e) { /* the TV's own clock below */ }
    }
    var d = new Date(ms);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
  }

  function todayNum() {
    var w = wall(now());
    return Math.round(Date.UTC(w[0], w[1] - 1, w[2]) / DAY);
  }

  function hm(ms) {
    var w = wall(ms);
    var h = w[3];
    return (h % 12 === 0 ? 12 : h % 12) + ':' + (w[4] < 10 ? '0' : '') + w[4] + ' ' + (h < 12 ? STRINGS.am : STRINGS.pm);
  }

  function shortDate(n) {
    var d = new Date(n * DAY);
    return fill(STRINGS.dateShort, { mon: STRINGS.monthsShort[d.getUTCMonth()], d: d.getUTCDate() });
  }

  function monthOf(n) { return STRINGS.monthsShort[new Date(n * DAY).getUTCMonth()]; }

  /* ---------- the data ---------- */

  var S = { ctx: null, m: null, sentAt: NaN, bound: false, sig: '', timer: null };

  function MATH() { return window.HUB_CHECKING || null; }

  function derive(sec) {
    var x = MATH();
    try { return x ? x.derive(sec) : null; } catch (e) { return null; }
  }

  function nextAfter(day) {
    var x = MATH();
    return x ? x.nextDay(Math.max(day + 1, todayNum())) : null;
  }

  function config() {
    var w = window.HUB_CONFIG && window.HUB_CONFIG.widgets;
    var c = w && w.budget;
    return c && typeof c === 'object' ? c : {};
  }

  function allowed() { return config().show !== false; }

  function L() {
    var x = window.HUB_LIVE;
    return x && typeof x === 'object' && typeof x.status === 'function' ? x : null;
  }

  function lineState() {
    var x = L();
    var st = 'off';
    try { st = x ? x.status().state : 'off'; } catch (e) { st = 'off'; }
    if (st === 'off') return 'off';
    if (st === 'connecting') return 'loading';
    if (st === 'quiet' || st === 'lost') return st;
    if (st === 'live') return 'waiting';
    return 'quiet';
  }

  function emptyState() {
    if (!allowed()) return 'hidden';
    if (S.m) return 'waiting';
    return lineState();
  }

  function staleAt() {
    if (!S.m || isNaN(S.sentAt)) return 0;
    return now() - S.sentAt >= STALE ? S.sentAt : 0;
  }

  function asOfText() {
    var at = staleAt();
    if (!at) return '';
    var w = wall(at);
    var day = Math.round(Date.UTC(w[0], w[1] - 1, w[2]) / DAY);
    return fill(STRINGS.asOf, { t: day === todayNum() ? hm(at) : shortDate(day) });
  }

  function loadCache() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      var c = JSON.parse(raw);
      var m = c ? derive(c.section) : null;
      if (m && !isNaN(parseIso(c.sentAt))) setModel(m, parseIso(c.sentAt));
    } catch (e) { /* start without it */ }
  }

  function saveCache(section, sentAt) {
    try {
      if (!window.localStorage) return;
      if (section) window.localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, at: now(), sentAt: sentAt, section: section }));
      else window.localStorage.removeItem(CACHE_KEY);
    } catch (e) { /* the copy in memory still works */ }
  }

  function setModel(m, sentAt) {
    S.m = m || null;
    S.sentAt = m ? sentAt : NaN;
  }

  function onData(d) {
    if (!d || typeof d !== 'object' || isArr(d)) return;
    var sent = parseIso(d.sentAt);
    var sec = isNaN(sent) ? null : d.checkingMonths;
    var m = derive(sec);
    setModel(m, sent);
    saveCache(m ? sec : null, d.sentAt);
    refresh();
  }

  function signature() {
    var key;
    try { key = JSON.stringify(S.m); } catch (e) { key = String(now()); }
    return [emptyState(), lineState(), todayNum(), asOfText(), key].join('|');
  }

  function refresh() {
    var sig = signature();
    if (sig === S.sig) return;
    S.sig = sig;
    var ctx = S.ctx;
    if (!ctx) return;
    try {
      ctx.redrawTile();
      if (ctx.isOpen()) ctx.redrawPanel();
    } catch (e) { warn('redraw: ' + (e && e.message)); }
  }

  function schedule() {
    if (S.timer) clearTimeout(S.timer);
    S.timer = setTimeout(function () {
      S.timer = null;
      try { refresh(); } catch (e) { warn(e && e.message); }
      schedule();
    }, MIN - (now() % MIN) + 250);
  }

  var tries = 0;
  function bindLive() {
    if (S.bound) return;
    var x = L();
    if (!x) {
      tries += 1;
      if (tries < 30) setTimeout(bindLive, 1000);
      return;
    }
    S.bound = true;
    if (!allowed()) return;
    loadCache();
    try {
      var d = x.get('budget');
      if (d && typeof d === 'object') onData(d);
    } catch (e) { /* wait for it */ }
    try { x.on('budget', function (d) { try { onData(d); } catch (e) { warn(e && e.message); } }); } catch (e) { warn('live: ' + (e && e.message)); }
    try { if (typeof x.onStatus === 'function') x.onStatus(function () { try { refresh(); } catch (e) { /* next change */ } }); } catch (e) { /* ignore */ }
    S.sig = signature();
    schedule();
  }

  /* ---------- drawing ---------- */

  function sizeOf(ctx) {
    var z = ctx && ctx.size ? ctx.size() : null;
    return z || { cols: 3, rows: 3, tier: 'standard', width: 'standard' };
  }

  function mark(parent, cls) {
    var m = el('span', 'icon ck-mark' + (cls ? ' ' + cls : ''), parent);
    m.innerHTML = (window.HUB_ICONS && window.HUB_ICONS.wallet) || '';
    return m;
  }

  function tileMessage(root, size, key) {
    var msg = STRINGS.states[key] || STRINGS.states.waiting;
    if (size.cols === 1) return mark(root, 'is-solo');
    if (size.tier === 'strip') {
      root.className += ' ck-strip';
      return el('div', 'ck-strip-text ck-cut is-quiet', root, msg.head);
    }
    var box = el('div', 'ck-msg', root);
    el('div', 'ck-msg-head', box, msg.head);
    var line = msg.short ? el('div', 'ck-msg-line', box, msg.short) : null;
    if (line && overH(root)) box.removeChild(line);
    mark(root);
    return box;
  }

  function panelMessage(root, key) {
    var msg = STRINGS.states[key] || STRINGS.states.waiting;
    var box = el('div', 'ck-pmsg', root);
    el('div', 'ck-pmsg-head', box, msg.head);
    if (msg.line) el('div', 'ck-pmsg-line', box, msg.line);
    mark(root, 'is-panel');
  }

  // "Prime Visa", "Freedom and Prime Visa", "Reserve, Freedom and Prime Visa".
  function cardList(names) {
    if (names.length < 2) return names[0] || '';
    return names.slice(0, -1).join(', ') + STRINGS.and + names[names.length - 1];
  }

  // While this month waits on card payments: one line, longest form that fits.
  function waitLine(root, m) {
    if (!m.waiting) return null;
    var cards = cardList(m.waiting.missing);
    var line = el('div', 'ck-wait ck-cut', root);
    fitForms(line, [fill(STRINGS.waitLine, { cards: cards }), fill(STRINGS.waitShort, { cards: cards }),
      m.waiting.missing.length === 1 ? STRINGS.waitOne : fill(STRINGS.waitCount, { n: m.waiting.missing.length })]);
    return line;
  }

  function spanText(latest) {
    return fill(STRINGS.span, { from: shortDate(latest.from), to: shortDate(latest.to) });
  }

  // The top: the change (or, with one month, the balance) and its dates.
  function hero(root, m) {
    var box = el('div', 'ck-hero', root);
    var num;
    var cap;
    if (m.latest) {
      var t = tone(m.latest.change);
      num = el('div', 'ck-hero-num' + (t ? ' ' + t : ''), box, signedCash(m.latest.change));
      cap = el('div', 'ck-hero-cap ck-cut', box);
      fitForms(cap, [spanText(m.latest), fill(STRINGS.since, { from: shortDate(m.latest.from) })]);
    } else {
      var only = m.months[m.months.length - 1];
      num = el('div', 'ck-hero-num', box, cash(only.balance));
      cap = el('div', 'ck-hero-cap ck-cut', box);
      var nx = m.waiting ? null : nextAfter(only.day);
      if (only.estimate) {
        box.className += ' is-est';
        fitForms(cap, [fill(STRINGS.estHero, { date: shortDate(only.day) }), STRINGS.estTag]);
        fitWidth(num);
        return box;
      }
      fitForms(cap, [fill(STRINGS.first, { date: shortDate(only.day) }) + (nx !== null ? ' · ' + fill(STRINGS.next, { date: shortDate(nx) }) : ''),
        fill(STRINGS.first, { date: shortDate(only.day) })]);
    }
    fitWidth(num);
    return box;
  }

  // One bar per month, oldest left, as many as fit (at least 2.6rem each).
  function chart(root, m) {
    var wrap = el('div', 'ck-chart', root);
    var plot = el('div', 'ck-plot', wrap);
    var rem = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    var fit = Math.max(1, Math.floor((plot.clientWidth || 300) / (2.6 * rem)));
    var rows = m.months.slice(Math.max(0, m.months.length - fit));
    var n = rows.length;
    var hi = 0;
    for (var i = 0; i < n; i++) hi = Math.max(hi, rows[i].balance);
    var slot = 100 / Math.max(n, 3);
    var left0 = 100 - slot * n; // few months sit on the right, next to now
    for (i = 0; i < n; i++) {
      var r = rows[i];
      var last = i === n - 1;
      var col = el('div', 'ck-col' + (last ? ' is-last' : ''), plot);
      col.style.left = (left0 + slot * i).toFixed(3) + '%';
      col.style.width = slot.toFixed(3) + '%';
      var bar = el('div', 'ck-bar' + (r.balance < 0 ? ' is-below' : '') + (r.estimate ? ' is-est' : ''), col);
      var h = hi > 0 && r.balance > 0 ? Math.max(3, r.balance / hi * 100) : 3;
      bar.style.height = h.toFixed(2) + '%';
      if (last) {
        var v = el('div', 'ck-bar-val', col, cash(r.balance));
        v.style.bottom = h.toFixed(2) + '%';
      }
      var lab = el('div', 'ck-col-label', wrap, monthOf(r.day));
      lab.style.left = col.style.left;
      lab.style.width = col.style.width;
      if (last) lab.className += ' is-last';
      if (r.estimate) { lab.className += ' is-est'; wrap.className += ' has-est'; }
    }
    return wrap;
  }

  // Under the chart, only when it shows an estimate.
  function estKey(root, chartBox) {
    if (!chartBox || chartBox.className.indexOf('has-est') < 0) return null;
    var key = el('div', 'ck-key ck-cut', root);
    fitForms(key, [STRINGS.estKey, STRINGS.estKeyShort]);
    return key;
  }

  function tile(body, ctx) {
    var size = sizeOf(ctx);
    var root = el('div', 'ck-tile', body);
    var m = allowed() ? S.m : null;
    ctx.setTileSub(m ? asOfText() : '');
    if (!m) return tileMessage(root, size, emptyState());
    if (staleAt()) root.className += ' is-stale';
    if (size.cols === 1) {
      root.className += ' ck-solo';
      var n = m.latest ? el('div', 'ck-solo-num ' + tone(m.latest.change), root, signedCash(m.latest.change))
        : el('div', 'ck-solo-num', root, cash(m.months[m.months.length - 1].balance));
      fitWidth(n);
      return;
    }
    if (size.tier === 'strip') {
      root.className += ' ck-strip';
      var line = el('div', 'ck-strip-line', root);
      if (m.latest) {
        var t = tone(m.latest.change);
        el('span', 'ck-strip-num' + (t ? ' ' + t : ''), line, signedCash(m.latest.change));
        var rest = el('span', 'ck-strip-rest ck-cut', line);
        fitForms(rest, [spanText(m.latest)]);
      } else {
        el('span', 'ck-strip-num', line, cash(m.months[m.months.length - 1].balance));
      }
      return;
    }
    hero(root, m);
    var w = waitLine(root, m);
    var c = chart(root, m);
    var k = estKey(root, c);
    if (k && overH(root)) { root.removeChild(k); k = null; }
    if (overH(root)) root.removeChild(c);
    if (w && overH(root)) root.removeChild(w);
  }

  /* ---------- the panel ---------- */

  function panel(root, ctx) {
    var m = allowed() ? S.m : null;
    if (!m) return panelMessage(root, emptyState());
    var wrap = el('div', 'ck-pwrap' + (staleAt() ? ' is-stale' : ''), root);
    var top = el('div', 'ck-psec ck-ptop f', wrap);
    top.setAttribute('data-key', 'top');
    top.setAttribute('data-autofocus', '');
    hero(top, m);
    var anyPart = false;
    var anyEst = false;
    if (m.waiting) {
      var wt = el('div', 'ck-pwait ck-psec f', wrap);
      wt.setAttribute('data-key', 'waiting');
      wt.textContent = fill(STRINGS.waitNote, { cards: cardList(m.waiting.missing) }) +
        (m.waiting.cap !== null ? ' ' + fill(STRINGS.waitCap, { date: shortDate(m.waiting.cap) }) : '');
    }
    for (var i = m.months.length - 1; i >= 0; i--) {
      var r = m.months[i];
      var row = el('div', 'ck-prow ck-psec f' + (r.estimate ? ' is-est' : ''), wrap);
      row.setAttribute('data-key', 'm-' + r.date);
      var dt = el('span', 'ck-prow-date ck-cut', row, shortDate(r.day));
      if (r.partial) { el('span', 'ck-prow-tag', dt, fill(STRINGS.partTag, r.partial)); anyPart = true; }
      if (r.estimate) { el('span', 'ck-prow-tag', dt, STRINGS.estTag); anyEst = true; }
      el('span', 'ck-prow-bal', row, cash(r.balance));
      var t = r.change === null ? '' : tone(r.change);
      // A change against an estimate is quiet too.
      if (r.prevEstimate) t += ' is-soft';
      el('span', 'ck-prow-chg' + (t ? ' ' + t : ''), row, r.change === null ? '' : signedCash(r.change));
    }
    var nx = m.waiting ? null : nextAfter(m.months[m.months.length - 1].day);
    if (!m.latest && nx !== null) el('div', 'ck-pnote', wrap, fill(STRINGS.firstNext, { date: shortDate(nx) }));
    else if (nx !== null) el('div', 'ck-pnote', wrap, fill(STRINGS.next, { date: shortDate(nx) }));
    el('div', 'ck-pnote', wrap, STRINGS.rule);
    if (anyPart) el('div', 'ck-pnote', wrap, STRINGS.partNote);
    if (anyEst) el('div', 'ck-pnote', wrap, STRINGS.estNote);
  }

  function broken(body) {
    try {
      body.innerHTML = '';
      el('div', 'ck-msg-line', body, fill(STRINGS.broken, { title: STRINGS.title }));
    } catch (e) { /* nothing more to do */ }
  }

  /* ---------- registering ---------- */

  var widget = {
    id: 'checking',
    icon: 'wallet',
    expandable: true,
    init: function (ctx) { try { S.ctx = ctx; bindLive(); } catch (e) { warn('init: ' + (e && e.message)); } },
    renderTile: function (body, ctx) {
      try {
        if (!S.ctx) { S.ctx = ctx; bindLive(); }
        tile(body, ctx);
      } catch (e) {
        warn('tile: ' + (e && e.message));
        broken(body);
      }
    },
    renderPanel: function (body, ctx) {
      try {
        ctx.setSub(allowed() && S.m ? asOfText() : '');
        panel(el('div', 'ck-panel', body), ctx);
      } catch (e) {
        warn('panel: ' + (e && e.message));
        broken(body);
      }
    },
    onMode: function (mode, ctx) { ctx.redrawPanel(); },
    onStatus: function () { try { refresh(); } catch (e) { /* next change tries again */ } }
  };
  Object.defineProperty(widget, 'title', { get: function () { return STRINGS.title; }, enumerable: true, configurable: true });
  Object.defineProperty(widget, 'shortTitle', { get: function () { return STRINGS.titleShort || ''; }, enumerable: true, configurable: true });

  try {
    var lx = I18N();
    if (lx && typeof lx.onChange === 'function') {
      lx.onChange(function () {
        try {
          localizeStrings();
          var ctx = S.ctx;
          if (ctx && typeof ctx.retitle === 'function') ctx.retitle();
          if (ctx && ctx.isOpen()) {
            var pt = document.querySelector('#panel .panel-title');
            if (pt) pt.textContent = STRINGS.title;
          }
          S.sig = '';
          refresh();
        } catch (e) { warn('language: ' + (e && e.message)); }
      });
    }
  } catch (e) { /* stays in the language it started in */ }

  // For dev/checking-test.js. Not used by the hub.
  window.HUB_CHECKING_TEST = { STRINGS: EN, state: function () { return { m: S.m }; } };

  setTimeout(bindLive, 0);

  (window.HUB_WIDGETS = window.HUB_WIDGETS || []).push(widget);
})();
