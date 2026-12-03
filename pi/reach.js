/*
 * AWWS Reach from the site's own database, with no Claude run (Ian, 2026-12-02).
 *
 * The aworldworthsaving.com Worker counts landings, buy clicks and flier or
 * book QR scans per day in its D1 database "awws". Every half hour the Pi
 * reads those counts through the Cloudflare API (one read-only SQL query),
 * builds the awws snapshot's `reach` section (docs/awws-snapshot.md) and
 * stores it like an awws.set would, keeping the hand-counted subscribers and
 * the board's sentAt. The TV gets it over the live line only when a number
 * changed.
 *
 * .env (never printed, never logged):
 *   AWWS_D1_TOKEN        a Cloudflare API token with only "D1 Read" on the account
 *   AWWS_D1_ACCOUNT      optional, the account id (default: Ian's, not secret)
 *   AWWS_D1_DATABASE     optional, the database id (default: the "awws" database)
 *   AWWS_REACH_MINUTES   optional, how often to read, 10 to 360 (default 30)
 *
 * Days are the site's: the Worker writes date('now'), a UTC date.
 */
'use strict';

const https = require('https');

const DEFAULT_ACCOUNT = 'f24d1741cf57727291b631def49ffacb';
const DEFAULT_DATABASE = '6e1f5018-9ee3-40f7-9c89-2859786aa8da';
const WINDOW_DAYS = 120; // the most days the timeline carries (awws.js checks it)
const DAY_MS = 86400000;
const MAX_FROM = 6;      // sources listed per day
const MAX_SCANS = 10;    // the scans list's limit in the snapshot
const FROM_DAYS = 42;    // days that carry where-from (the TV shows six weeks)
const MAX_BYTES = 16 * 1024; // the reach section's own budget; the whole snapshot holds 48 KB
// The Pi refuses text that looks like a link or an email (pi/awws.js).
const LINKISH = /https?:\/\/|www\.|@/i;

// Test codes Ian used while building the site never count.
const isTest = (k) => /^test/i.test(String(k || ''));

// One query, four kinds. Buy clicks name the book; tests are left out here
// for buy clicks (their source), and in JS for the others.
const SQL = [
  "SELECT 'visits' AS kind, day, referrer AS k, SUM(visits) AS n FROM referrer_visits WHERE day >= ?1 GROUP BY day, referrer",
  "SELECT 'buyClicks', c.day, COALESCE(b.title, c.book_slug), SUM(c.clicks) FROM buy_clicks c LEFT JOIN books b ON b.slug = c.book_slug WHERE c.day >= ?1 AND c.source NOT LIKE 'test%' GROUP BY c.day, c.book_slug",
  "SELECT 'scans', day, source, SUM(visits) FROM src_visits WHERE day >= ?1 GROUP BY day, source",
  "SELECT 'scans', day, source, SUM(scans) FROM qr_scans WHERE day >= ?1 GROUP BY day, source"
].join(' UNION ALL ');

function configFromEnv(env) {
  const e = env || {};
  const token = String(e.AWWS_D1_TOKEN || '').trim();
  const account = String(e.AWWS_D1_ACCOUNT || DEFAULT_ACCOUNT).trim();
  const database = String(e.AWWS_D1_DATABASE || DEFAULT_DATABASE).trim();
  let minutes = parseInt(e.AWWS_REACH_MINUTES, 10);
  if (!(minutes >= 10 && minutes <= 360)) minutes = 30;
  let problem = '';
  if (!token) problem = 'no AWWS_D1_TOKEN in .env';
  else if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) problem = 'AWWS_D1_TOKEN does not look like a Cloudflare API token';
  else if (!/^[0-9a-f]{32}$/.test(account)) problem = 'AWWS_D1_ACCOUNT is not an account id';
  else if (!/^[0-9a-f-]{36}$/.test(database)) problem = 'AWWS_D1_DATABASE is not a database id';
  return { configured: !problem, problem: problem, token: token, account: account, database: database, minutes: minutes };
}

/* ---------- words for where a count came from ---------- */

const HOSTS = [
  [/(^|\.)google\.[a-z.]+$/, 'Google'], [/(^|\.)instagram\.com$/, 'Instagram'], [/(^|\.)facebook\.com$/, 'Facebook'],
  [/^(t\.co|x\.com|twitter\.com)$/, 'X'], [/(^|\.)bing\.com$/, 'Bing'], [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'], [/(^|\.)youtube\.com$/, 'YouTube'], [/(^|\.)linkedin\.com$/, 'LinkedIn'],
  [/(^|\.)reddit\.com$/, 'Reddit'], [/(^|\.)amazon\.[a-z.]+$/, 'Amazon']
];

function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

// "direct" and "other" stay as those words: the TV says them in its language.
function label(kind, k) {
  const raw = String(k == null ? '' : k).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (!raw) return 'other';
  const safe = (t) => (LINKISH.test(t) ? 'other' : t);
  if (kind === 'visits') {
    const host = raw.toLowerCase().replace(/^www\./, '');
    if (host === 'direct' || host === 'other') return host;
    for (const [re, name] of HOSTS) if (re.test(host)) return name;
    return safe(host.slice(0, 40));
  }
  if (kind === 'scans') {
    const id = raw.toLowerCase();
    if (id === 'other') return 'other';
    const qr = /^qr-(.+)$/.exec(id);
    const words = (qr ? qr[1] : id).replace(/[-_]+/g, ' ').trim();
    return safe((qr ? capital(words) + ' QR' : capital(words)).slice(0, 40));
  }
  return safe(raw.slice(0, 40));
}

/* ---------- the reach section ---------- */

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayNum = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / DAY_MS);
const dayText = (n) => isoDay(n * DAY_MS);

// rows: [{ kind, day, k, n }] as D1 answers. prev: the reach section stored
// now (its subscribers are counted by hand and kept). Returns the section.
function buildReach(rows, nowMs, prev) {
  const end = dayNum(isoDay(nowMs));
  const first = end - WINDOW_DAYS + 1;
  const byDay = new Map();
  for (const r of rows || []) {
    const kind = r && r.kind;
    if (kind !== 'visits' && kind !== 'buyClicks' && kind !== 'scans') continue;
    if (typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;
    const d = dayNum(r.day);
    const n = Math.floor(Number(r.n));
    if (!(d >= first && d <= end) || !(n > 0)) continue;
    if (isTest(r.k)) continue;
    let o = byDay.get(d);
    if (!o) { o = { visits: 0, buyClicks: 0, scans: 0, from: new Map() }; byDay.set(d, o); }
    o[kind] += n;
    const key = kind + '\u0000' + label(kind, r.k);
    o.from.set(key, (o.from.get(key) || 0) + n);
  }
  const sum = (kind, from, to) => {
    let t = 0;
    for (let d = from; d <= to; d++) { const o = byDay.get(d); if (o) t += o[kind]; }
    return t;
  };
  const trend = (kind) => {
    const days = [];
    for (let d = end - 27; d <= end; d++) { const o = byDay.get(d); days.push(o ? o[kind] : 0); }
    return { week: sum(kind, end - 6, end), prev: sum(kind, end - 13, end - 7), days: days };
  };
  const dayList = Array.from(byDay.keys()).sort((a, b) => a - b);
  const scanTotals = new Map();
  const days = dayList.map((d) => {
    const o = byDay.get(d);
    const from = Array.from(o.from.entries()).map(([key, n]) => {
      const cut = key.indexOf('\u0000');
      return { kind: key.slice(0, cut), what: key.slice(cut + 1), n: n };
    });
    from.forEach((f) => { if (f.kind === 'scans') scanTotals.set(f.what, (scanTotals.get(f.what) || 0) + f.n); });
    from.sort((a, b) => b.n - a.n || (a.what < b.what ? -1 : 1));
    const out = { day: dayText(d), visits: o.visits, buyClicks: o.buyClicks, scans: o.scans };
    if (d > end - FROM_DAYS) out.from = from.slice(0, MAX_FROM);
    return out;
  });
  // Stay well inside the snapshot's 48 KB: drop the oldest days' sources,
  // then the oldest days, until the timeline fits its budget.
  const size = () => Buffer.byteLength(JSON.stringify(days));
  for (let i = 0; i < days.length && size() > MAX_BYTES; i++) delete days[i].from;
  while (days.length > 1 && size() > MAX_BYTES) days.shift();
  const out = {
    asOf: new Date(nowMs).toISOString().replace(/\.\d+Z$/, 'Z'),
    visits: trend('visits'),
    buyClicks: trend('buyClicks')
  };
  const scans = Array.from(scanTotals.entries()).sort((a, b) => b[1] - a[1]).slice(0, MAX_SCANS)
    .map(([what, n]) => ({ school: what, count: n }));
  if (scans.length) out.scans = scans;
  if (prev && typeof prev === 'object') {
    if (typeof prev.subscribers === 'number') out.subscribers = prev.subscribers;
    if (typeof prev.subscribersAsOf === 'string') out.subscribersAsOf = prev.subscribersAsOf;
  }
  out.timeline = { start: days.length ? days[0].day : dayText(end), end: dayText(end), days: days };
  return out;
}

// Only the numbers: what decides whether the TV hears about it. Key order
// does not count (the Pi's stored copy is in its own order).
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function sameFigures(a, b) {
  const strip = (s) => { const c = Object.assign({}, s || {}); delete c.asOf; return canon(c); };
  return strip(a) === strip(b);
}

/* ---------- reading D1 ---------- */

// POST the query. Resolves the rows; rejects with an error whose message
// never holds the token or a response body.
function queryD1(cfg, sql, params, timeoutMs) {
  const body = JSON.stringify({ sql: sql, params: params });
  return new Promise((resolve, reject) => {
    const req = https.request({
      method: 'POST', host: 'api.cloudflare.com',
      path: '/client/v4/accounts/' + cfg.account + '/d1/database/' + cfg.database + '/query',
      headers: { authorization: 'Bearer ' + cfg.token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      timeout: timeoutMs || 20000
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 2 * 1024 * 1024) { req.destroy(new Error('the answer was too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* below */ }
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('Cloudflare refused the token (HTTP ' + res.statusCode + '); it needs D1 Read on the account'));
        if (res.statusCode !== 200 || !j || j.success !== true) {
          const code = j && Array.isArray(j.errors) && j.errors[0] && Number(j.errors[0].code);
          return reject(new Error('Cloudflare answered HTTP ' + res.statusCode + (code ? ' (error ' + code + ')' : '')));
        }
        const first = Array.isArray(j.result) && j.result[0];
        if (!first || !Array.isArray(first.results)) return reject(new Error('Cloudflare sent no rows'));
        resolve(first.results);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => reject(new Error(e.message === 'timed out' ? 'Cloudflare did not answer in time' : 'cannot reach Cloudflare (' + (e.code || e.message) + ')')));
    req.end(body);
  });
}

/* ---------- the timer ---------- */

// opt: { config, log, current () -> the stored reach section or undefined,
//        store (section) -> { changed }, now () -> ms, query (cfg, sql, params) -> rows }
function createReach(opt) {
  const cfg = opt.config;
  const log = opt.log || (() => {});
  const now = opt.now || Date.now;
  const query = opt.query || queryD1;
  let timer = null;
  let first = null;
  let running = null;
  let failures = 0;
  let last = { at: null, ok: null, message: 'not read yet' };

  function refresh() {
    if (running) return running;
    running = (async () => {
      const t = now();
      try {
        const rows = await query(cfg, SQL, [isoDay(t - (WINDOW_DAYS - 1) * DAY_MS)]);
        const section = buildReach(rows, t, opt.current());
        const r = opt.store(section);
        const n = section.timeline.days.length;
        const msg = 'Reach read from the site: ' + n + (n === 1 ? ' day' : ' days') + ' with counts, ' +
          section.visits.week + ' visits, ' + section.buyClicks.week + ' buy clicks in the last 7 days' +
          (r.changed ? '; sent to the TV' : '; nothing new');
        if (failures) log('AWWS reach: reading the site works again');
        else if (r.changed) log('AWWS reach: new counts from the site (' + n + ' days)');
        failures = 0;
        last = { at: t, ok: true, message: msg, changed: !!r.changed, days: n };
      } catch (e) {
        if (failures === 0) log('AWWS reach: ' + e.message + '; trying again at the next read');
        failures += 1;
        last = { at: t, ok: false, message: 'Reach could not be read: ' + e.message };
      } finally {
        running = null;
      }
      return last;
    })();
    return running;
  }

  return {
    start() {
      first = setTimeout(refresh, opt.firstDelayMs === undefined ? 30000 : opt.firstDelayMs);
      timer = setInterval(refresh, cfg.minutes * 60000);
      if (first.unref) first.unref();
      if (timer.unref) timer.unref();
    },
    close() { clearTimeout(first); clearInterval(timer); },
    refresh: refresh,
    status: () => last
  };
}

module.exports = { configFromEnv, buildReach, sameFigures, createReach, label, SQL, WINDOW_DAYS, DEFAULT_ACCOUNT, DEFAULT_DATABASE };
