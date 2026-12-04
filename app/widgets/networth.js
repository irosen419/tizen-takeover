/*
 * Net worth: one tile fed by the "networth" section of the budget snapshot
 * (docs/budget-snapshot.md), sent by the budget app on the Pi.
 *
 *   networth   What you have, what you owe and the net. By the size the
 *              tile is given:
 *              1 column      the net, as big as fits;
 *              1 row         the net and "have $39,521 · owe $425";
 *              2 rows        the net, that line, and the have/owe bars;
 *              3 rows+       the bars and one row per kind: Checking,
 *                            Savings, Investments, Cards (and Loans when the
 *                            budget app sends one), owed rows in coral.
 *              OK opens it in place: every account by name, under What you
 *              have and What you owe, each with its total.
 *
 * The bars: the top one is everything you have, split by kind; the thin one
 * under it is what you owe, drawn on the same scale, so its length is the
 * share of what you have that is spoken for (left out under 2%).
 *
 * Checking by month (the snapshot's checkingMonths, app/checking-math.js):
 * on a tile of 3 rows or more, one line under the kinds, "Checking, Dec 3 →
 * Jan 5  +$212", the change between the last two monthly checking figures,
 * green up and coral down, always signed. The panel lists the months. The
 * owner asked for it on 2026-12-03.
 *
 * The owner asked for these balances on the TV on 2026-11-29. Guest mode
 * (guest.js) blurs every dollar amount; names and the bars' shapes stay.
 * With no networth section it says "Waiting for the budget app"; data over
 * 2 hours old dims and says "as of 9:10 AM", like the budget tiles.
 * widgets.budget.show: false in config.js hides it too.
 *
 * Every word is in EN; the Spanish is under 'networth.<path>' in app/i18n.js.
 * Money keeps its US form ($1,265). Plain ES5; nothing animates.
 */
(function () {
  'use strict';

  var EN = {
    title: 'Net worth',
    titleShort: 'Worth',
    daysShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    monthsShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    dateShort: '{mon} {d}',
    am: 'AM',
    pm: 'PM',
    thousands: ',',
    cash: '${n}',
    minus: '−',
    sep: ' · ',
    asOf: 'as of {t}',
    netCap: 'net worth',
    netShort: 'net',
    haveOwe: 'have {a}{sep}owe {b}',
    haveOnly: 'have {a}',
    have: 'What you have',
    owe: 'What you owe',
    kinds: { checking: 'Checking', savings: 'Savings', investment: 'Investments', card: 'Cards', loan: 'Loans' },
    kindOne: { checking: 'Checking', savings: 'Savings', investment: 'Investment', card: 'Card', loan: 'Loan' },
    foldMore: '{n} more',
    rowsMore: '+{n} more',
    nothingOwed: 'Nothing owed',
    notePending: 'Cards include pending charges. Checking is what’s available now.',
    plus: '+',
    chkLine: 'Checking, {from} → {to}',
    chkLineShort: '{from} → {to}',
    chkTitle: 'Checking by month',
    chkFirst: 'First month saved. The change shows after {date}.',
    chkWait: 'This month waits until every card is paid.',
    chkPart: '{paid} of {of} paid',
    chkEst: 'Estimate',
    states: {
      off: { head: 'Needs the Pi',
        line: 'Net worth comes from the hub server on the Raspberry Pi. Live updates are off on this TV: set live.server in config.js to the Pi’s address.',
        short: 'Live updates are off.' },
      quiet: { head: 'Needs the Pi', line: 'This TV hasn’t reached the hub server on the Pi yet. It keeps trying quietly.', short: 'Waiting for the Pi.' },
      lost: { head: 'Can’t reach the Pi', line: 'This tile fills in as soon as the Pi answers again.', short: 'Trying again quietly.' },
      loading: { head: 'Loading…', line: '', short: '' },
      waiting: { head: 'Waiting for the budget app',
        line: 'The budget app on the Pi sends your balances here. docs/budget-snapshot.md says how.',
        short: 'It sends its totals to the Pi.' },
      hidden: { head: 'Budget is hidden', line: 'widgets.budget.show is off in config.js, so no budget figures show on this TV.', short: 'Turned off in config.js.' }
    },
    broken: '{title} couldn’t be shown'
  };

  var HAVE = ['checking', 'savings', 'investment'];
  var OWE = ['card', 'loan'];
  // The section's total for each kind.
  var SUM_KEY = { checking: 'checking', savings: 'savings', investment: 'investments', card: 'cards', loan: 'loans' };

  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

  var STRINGS = EN;

  function I18N() {
    var x = window.HUB_I18N;
    return x && typeof x.localize === 'function' ? x : null;
  }

  function localizeStrings() {
    var x = I18N();
    try { STRINGS = x ? x.localize(EN, 'networth') : EN; } catch (e) { STRINGS = EN; }
  }
  localizeStrings();

  var CACHE_KEY = 'homeHub.networth.v1';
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

  function str(v) { return typeof v === 'string' ? v : ''; }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function now() { return new Date().getTime(); }

  function warn(text) {
    try { if (window.console && console.warn) console.warn('Net worth: ' + text); } catch (e) { /* ignore */ }
  }

  function fmtNum(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, STRINGS.thousands);
  }

  // Whole dollars: "$42", "−$12".
  function cash(n) {
    var r = Math.round(n);
    return (r < 0 ? STRINGS.minus : '') + fill(STRINGS.cash, { n: fmtNum(Math.abs(r)) });
  }

  // An owed figure, drawn as money going out: "−$425". A credit (below zero) shows as "$10".
  function owedCash(n) { return cash(-n); }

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

  /* ---------- the Pi's time zone, for "as of 7:10 AM" ---------- */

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

  /* ---------- the data ---------- */

  var S = { ctx: null, m: null, chk: null, sentAt: NaN, bound: false, sig: '', timer: null };

  function CHK() { return window.HUB_CHECKING || null; }

  function deriveChk(sec) {
    var c = CHK();
    try { return c ? c.derive(sec) : null; } catch (e) { return null; }
  }

  // "+$212", "−$148", "$0": always signed, so colour never carries it alone.
  function signedCash(n) { return (Math.round(n) > 0 ? STRINGS.plus : '') + cash(n); }

  function toneOf(n) { return Math.round(n) > 0 ? 'is-up' : Math.round(n) < 0 ? 'is-neg' : ''; }

  // The section as the TV uses it, or null when it has no usable total.
  function derive(sec) {
    if (!sec || typeof sec !== 'object' || isArr(sec)) return null;
    var total = num(sec.total);
    if (total === null) return null;
    var m = { total: total, sums: {}, groups: [], have: 0, owe: 0, accounts: { have: [], owe: [] } };
    var kinds = HAVE.concat(OWE);
    var i;
    var list = isArr(sec.accounts) ? sec.accounts : [];
    for (i = 0; i < kinds.length; i++) {
      var k = kinds[i];
      var v = num(sec[SUM_KEY[k]]);
      // Loans are sent only when the budget app has one; every other kind always.
      if (v === null && k === 'loan') continue;
      if (v === null) v = 0;
      m.sums[k] = v;
      m.groups.push({ kind: k, value: v, owed: OWE.indexOf(k) >= 0 });
      if (OWE.indexOf(k) >= 0) m.owe += v; else m.have += v;
    }
    for (i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a || !str(a.label) || num(a.value) === null || !m.sums.hasOwnProperty(a.kind)) continue;
      var row = { kind: a.kind, label: a.label, value: a.value, more: num(a.more) };
      (OWE.indexOf(a.kind) >= 0 ? m.accounts.owe : m.accounts.have).push(row);
    }
    return m;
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
      if (m && !isNaN(parseIso(c.sentAt))) {
        setModel(m, parseIso(c.sentAt));
        S.chk = deriveChk(c.chk);
      }
    } catch (e) { /* start without it */ }
  }

  function saveCache(section, sentAt, chk) {
    try {
      if (!window.localStorage) return;
      if (section) window.localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, at: now(), sentAt: sentAt, section: section, chk: chk || null }));
      else window.localStorage.removeItem(CACHE_KEY);
    } catch (e) { /* the copy in memory still works */ }
  }

  function setModel(m, sentAt) {
    S.m = m || null;
    S.sentAt = m ? sentAt : NaN;
  }

  // New budget snapshot from the live line (or the first read of it).
  function onData(d) {
    if (!d || typeof d !== 'object' || isArr(d)) return;
    var sent = parseIso(d.sentAt);
    var sec = isNaN(sent) ? null : d.networth;
    var m = derive(sec);
    setModel(m, sent);
    var chk = isNaN(sent) ? null : d.checkingMonths;
    S.chk = m ? deriveChk(chk) : null;
    saveCache(m ? sec : null, d.sentAt, chk);
    refresh();
  }

  function signature() {
    var key;
    try { key = JSON.stringify([S.m, S.chk]); } catch (e) { key = String(now()); }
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

  function readLatest(x) {
    loadCache();
    try {
      var d = x && x.get('budget');
      if (d && typeof d === 'object') onData(d);
    } catch (e) { /* wait for it */ }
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
    readLatest(x);
    try { x.on('budget', function (d) { try { onData(d); } catch (e) { warn(e && e.message); } }); } catch (e) { warn('live: ' + (e && e.message)); }
    try { if (typeof x.onStatus === 'function') x.onStatus(function () { try { refresh(); } catch (e) { /* next change tries again */ } }); } catch (e) { /* ignore */ }
    S.sig = signature();
    schedule();
  }

  /* ---------- drawing ---------- */

  function sizeOf(ctx) {
    var z = ctx && ctx.size ? ctx.size() : null;
    return z || { cols: 3, rows: 2, tier: 'standard', width: 'standard' };
  }

  function mark(parent, cls) {
    var m = el('span', 'icon nw-mark' + (cls ? ' ' + cls : ''), parent);
    m.innerHTML = (window.HUB_ICONS && window.HUB_ICONS.wallet) || '';
    return m;
  }

  function tileMessage(root, size, key) {
    var msg = STRINGS.states[key] || STRINGS.states.waiting;
    if (size.cols === 1) return mark(root, 'is-solo');
    if (size.tier === 'strip') {
      root.className += ' nw-strip';
      return el('div', 'nw-strip-text nw-cut is-quiet', root, msg.head);
    }
    var box = el('div', 'nw-msg', root);
    el('div', 'nw-msg-head', box, msg.head);
    var line = msg.short ? el('div', 'nw-msg-line', box, msg.short) : null;
    if (line && overH(root)) box.removeChild(line);
    if (overH(root)) box.firstChild.className += ' is-small';
    mark(root);
    return box;
  }

  function panelMessage(root, key) {
    var msg = STRINGS.states[key] || STRINGS.states.waiting;
    var box = el('div', 'nw-pmsg', root);
    el('div', 'nw-pmsg-head', box, msg.head);
    if (msg.line) el('div', 'nw-pmsg-line', box, msg.line);
    mark(root, 'is-panel');
  }

  function dim(root) { if (staleAt()) root.className += ' is-stale'; }

  function netTone(m) { return m.total < 0 ? 'is-neg' : ''; }

  // "have $39,521 · owe $425", longest first.
  function haveOweForms(m) {
    return [
      fill(STRINGS.haveOwe, { a: cash(m.have), b: cash(m.owe), sep: STRINGS.sep }),
      fill(STRINGS.haveOnly, { a: cash(m.have) })
    ];
  }

  function hero(parent, m, cap) {
    var box = el('div', 'nw-hero', parent);
    box.numEl = el('span', 'nw-hero-num ' + netTone(m), box, cash(m.total));
    if (cap) box.capEl = el('span', 'nw-hero-cap', box, cap);
    return box;
  }

  function fitHero(box) {
    fitWidth(box.numEl);
    var cap = box.capEl;
    if (cap && cap.parentNode && (cap.offsetLeft <= box.numEl.offsetLeft + 1 || overW(cap))) {
      cap.textContent = STRINGS.netShort;
      if (cap.offsetLeft <= box.numEl.offsetLeft + 1 || overW(cap)) box.removeChild(cap);
    }
  }

  // The have bar split by kind, and the owe bar on the same scale under it.
  function bars(parent, m, cls) {
    var box = el('div', 'nw-bars' + (cls ? ' ' + cls : ''), parent);
    var have = el('div', 'nw-bar', box);
    var i;
    if (m.have > 0) {
      for (i = 0; i < HAVE.length; i++) {
        var v = m.sums[HAVE[i]];
        if (!(v > 0)) continue;
        var seg = el('span', 'nw-seg is-' + HAVE[i], have);
        seg.style.width = Math.max(0.6, v / m.have * 100) + '%';
      }
    }
    // Owing under 2% of what you have would draw a stray dot, so the owe
    // bar shows only from there (the Cards row still says the figure).
    var share = m.have > 0 ? m.owe / m.have * 100 : (m.owe > 0 ? 100 : 0);
    if (share >= 2) {
      var owe = el('div', 'nw-owe', box);
      el('span', 'nw-owe-fill', owe).style.width = Math.min(100, share) + '%';
    }
    return box;
  }

  // One row per kind: dot, name, figure; owed figures in coral.
  function groupRow(g) {
    var row = el('div', 'nw-row');
    el('span', 'nw-dot is-' + g.kind, row);
    el('span', 'nw-row-label nw-cut', row, STRINGS.kinds[g.kind]);
    el('span', 'nw-row-val' + (g.owed && g.value > 0 ? ' is-neg' : ''), row, g.owed ? owedCash(g.value) : cash(g.value));
    return row;
  }

  function strip(root, m, size) {
    root.className += ' nw-strip';
    var line = el('div', 'nw-strip-line', root);
    var n = el('span', 'nw-strip-num ' + netTone(m), line, cash(m.total));
    n.style.flexShrink = '0';
    // A long title (Spanish) leaves a narrow strip little room: the net shrinks to fit.
    var fs = parseFloat(window.getComputedStyle(n).fontSize) || 35;
    for (var k = 0; k < 12 && overW(line); k++) {
      fs = fs * 0.9;
      n.style.fontSize = fs.toFixed(1) + 'px';
    }
    if (size.cols < 3) return;
    var rest = el('span', 'nw-strip-rest', line);
    var forms = haveOweForms(m);
    for (var i = 0; i < forms.length; i++) {
      rest.textContent = forms[i];
      if (!overW(line)) return;
    }
    line.removeChild(rest);
  }

  function tile(body, ctx) {
    var size = sizeOf(ctx);
    var root = el('div', 'nw-tile', body);
    var m = allowed() ? S.m : null;
    ctx.setTileSub(m ? asOfText() : '');
    if (!m) return tileMessage(root, size, emptyState());
    dim(root);
    if (size.cols === 1) {
      root.className += ' nw-solo';
      var n = el('div', 'nw-solo-num ' + netTone(m), root, cash(m.total));
      fitWidth(n);
      var c = el('div', 'nw-solo-cap', root, STRINGS.netShort);
      if (overW(c)) root.removeChild(c);
      return;
    }
    if (size.tier === 'strip') return strip(root, m, size);

    var h = hero(root, m, STRINGS.netCap);
    fitHero(h);
    var tall = size.rows >= 3;
    if (!tall) {
      var line = el('div', 'nw-line', root);
      fitForms(line, haveOweForms(m));
      var b = bars(root, m);
      if (overH(root)) root.removeChild(b);
      return;
    }
    bars(root, m);
    var list = el('div', 'nw-rows', root);
    var more = el('div', 'nw-more', root);
    var rows = [];
    for (var i = 0; i < m.groups.length; i++) rows.push(groupRow(m.groups[i]));
    for (i = 0; i < rows.length; i++) list.appendChild(rows[i]);
    var shown = rows.length;
    function setMore() {
      var rest = rows.length - shown;
      more.textContent = rest > 0 ? fill(STRINGS.rowsMore, { n: rest }) : '';
      more.style.display = rest > 0 ? '' : 'none';
    }
    setMore();
    chkLine(root);
    while (shown > 0 && overH(list)) {
      list.removeChild(list.lastChild);
      shown -= 1;
      setMore();
    }
  }

  function dayText(n) { return shortDate(n); }

  // "Checking, Dec 3 → Jan 5   +$212" under the kinds, longest label that fits.
  function chkLine(root) {
    var c = S.chk;
    if (!c || !c.latest) return null;
    var row = el('div', 'nw-chk', root);
    var label = el('span', 'nw-chk-label nw-cut', row);
    var t = toneOf(c.latest.change);
    el('span', 'nw-chk-val' + (t ? ' ' + t : ''), row, signedCash(c.latest.change));
    var map = { from: dayText(c.latest.from), to: dayText(c.latest.to) };
    // Neither fits: the label goes and the figure stays.
    fitForms(label, [fill(STRINGS.chkLine, map), fill(STRINGS.chkLineShort, map)]);
    return row;
  }

  // The panel's Checking by month list: newest first, each with its change.
  function chkPanel(wrap) {
    var c = S.chk;
    if (!c) return;
    var box = el('div', 'nw-pchk', wrap);
    el('div', 'nw-pchk-head', box, STRINGS.chkTitle);
    for (var i = c.months.length - 1; i >= 0; i--) {
      var r = c.months[i];
      var row = el('div', 'nw-pchk-row nw-psec f', box);
      row.setAttribute('data-key', 'chk-' + r.date);
      var dt = el('span', 'nw-pchk-date nw-cut', row, dayText(r.day));
      if (r.partial) el('span', 'nw-pchk-tag', dt, fill(STRINGS.chkPart, r.partial));
      // Worked back from the transactions (the owner, 2026-12-04): tagged and quieter.
      if (r.estimate) { el('span', 'nw-pchk-tag', dt, STRINGS.chkEst); row.className += ' is-est'; }
      el('span', 'nw-pchk-bal', row, cash(r.balance));
      var t = r.change === null ? '' : toneOf(r.change);
      if (r.prevEstimate) t += ' is-soft';
      el('span', 'nw-pchk-chg' + (t ? ' ' + t : ''), row, r.change === null ? '' : signedCash(r.change));
    }
    if (c.waiting) {
      el('div', 'nw-pnote', box, STRINGS.chkWait);
    } else if (!c.latest && !c.months[c.months.length - 1].estimate) {
      // The first real month (any before it are estimates).
      var x = CHK();
      var newest = c.months[c.months.length - 1].day;
      if (x) el('div', 'nw-pnote', box, fill(STRINGS.chkFirst, { date: dayText(x.nextDay(Math.max(newest + 1, todayNum()))) }));
    }
  }

  /* ---------- the panel ---------- */

  function head(parent, text, total, owed) {
    var row = el('div', 'nw-phead', parent);
    el('span', 'nw-phead-label nw-cut', row, text);
    el('span', 'nw-phead-val' + (owed && total > 0 ? ' is-neg' : ''), row, owed ? owedCash(total) : cash(total));
    return row;
  }

  function acctRow(a, owed) {
    var row = el('div', 'nw-arow nw-psec f');
    el('span', 'nw-dot is-' + a.kind, row);
    var words = el('span', 'nw-arow-words', row);
    el('span', 'nw-arow-label nw-cut', words, a.more !== null ? fill(STRINGS.foldMore, { n: fmtNum(a.more) }) : a.label);
    el('span', 'nw-arow-kind nw-cut', words, STRINGS.kindOne[a.kind]);
    el('span', 'nw-row-val' + (owed && a.value > 0 ? ' is-neg' : ''), row, owed ? owedCash(a.value) : cash(a.value));
    return row;
  }

  function panel(root, ctx, full) {
    var m = allowed() ? S.m : null;
    if (!m) return panelMessage(root, emptyState());
    var wrap = el('div', 'nw-pwrap' + (full ? ' is-full' : '') + (staleAt() ? ' is-stale' : ''), root);
    var top = el('div', 'nw-psec nw-ptop f', wrap);
    top.setAttribute('data-key', 'total');
    top.setAttribute('data-autofocus', '');
    var h = hero(top, m, STRINGS.netCap);
    h.className += ' is-panel';
    el('div', 'nw-pline', top, haveOweForms(m)[0]);
    bars(top, m, 'is-panel');
    fitWidth(h.numEl);

    var cols = el('div', 'nw-pcols', wrap);
    var left = el('div', 'nw-pcol', cols);
    var right = el('div', 'nw-pcol', cols);
    var i;
    var r;
    head(left, STRINGS.have, m.have, false);
    for (i = 0; i < m.accounts.have.length; i++) {
      r = acctRow(m.accounts.have[i], false);
      r.setAttribute('data-key', 'have-' + i);
      left.appendChild(r);
    }
    head(right, STRINGS.owe, m.owe, true);
    if (!m.accounts.owe.length) el('div', 'nw-pnone', right, STRINGS.nothingOwed);
    for (i = 0; i < m.accounts.owe.length; i++) {
      r = acctRow(m.accounts.owe[i], true);
      r.setAttribute('data-key', 'owe-' + i);
      right.appendChild(r);
    }
    el('div', 'nw-pnote', wrap, STRINGS.notePending);
    chkPanel(wrap);
  }

  function broken(body) {
    try {
      body.innerHTML = '';
      el('div', 'nw-msg-line', body, fill(STRINGS.broken, { title: STRINGS.title }));
    } catch (e) { /* nothing more to do */ }
  }

  /* ---------- registering ---------- */

  var widget = {
    id: 'networth',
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
        var full = ctx.mode && ctx.mode() === 'full';
        ctx.setSub(allowed() && S.m ? asOfText() : '');
        panel(el('div', 'nw-panel', body), ctx, full);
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

  // A language change: new words, the tile and an open panel drawn again.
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

  // For dev/networth-test.js. Not used by the hub.
  window.HUB_NETWORTH_TEST = { STRINGS: EN, derive: derive, state: function () { return { m: S.m, chk: S.chk }; } };

  setTimeout(bindLive, 0);

  (window.HUB_WIDGETS = window.HUB_WIDGETS || []).push(widget);
})();
