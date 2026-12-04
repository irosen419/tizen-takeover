'use strict';
/*
 * R2 side of the nightly Home Assistant backup (pi/backup/ha-backup.sh does the
 * tar and the encryption; this file only moves already-encrypted files).
 *
 *   node pi/habackup.js upload <file> <date>   put ha-<date>.tar.gz.age, check its size, prune
 *   node pi/habackup.js list                   how many backups, newest date, total size
 *   node pi/habackup.js fetch <date|latest> <file>   download one backup (still encrypted)
 *   node pi/habackup.js prune [--dry-run]      keep 7 daily + 4 weekly, delete the rest
 *   node pi/habackup.js fail <reason>          note a failed run in the state file
 *
 * Settings, from the environment or pi/.env (real environment wins):
 *   HH_HA_BACKUPS_S3_URL       R2 S3 endpoint; may end with the bucket name
 *   HH_HA_BACKUPS_KEY          R2 access key id (token limited to the bucket)
 *   HH_HA_BACKUPS_SECRET_KEY   R2 secret access key
 *   HH_HA_BACKUPS_BUCKET       optional, default home-hub-ha-backups
 *   HA_BACKUP_STATE            optional state file, default ~/.local/state/home-hub/ha-backup.json
 *
 * Prints counts, sizes and dates only. Never a key, an address or a file path.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mailbox = require('./mailbox');
const parseEnv = require('./heatwatch').parseEnv;

const DEFAULT_BUCKET = 'home-hub-ha-backups';
const KEY_RE = /^ha-(\d{4})-(\d{2})-(\d{2})\.tar\.gz\.age$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BYTES = 2 * 1024 * 1024 * 1024; // refuse anything larger (a backup is expected well under 200 MB)
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const KEEP = { daily: 7, weekly: 4 };

function keyFor(date) {
  if (!DATE_RE.test(String(date || ''))) throw new Error('the date must look like 2026-12-04');
  return 'ha-' + date + '.tar.gz.age';
}

// Settings from env (an object). Returns { ok: true, cfg } or { ok: false, problem }.
// A problem names the missing setting, never its value.
function configFrom(env) {
  const e = env || {};
  const raw = String(e.HH_HA_BACKUPS_S3_URL || '').trim();
  const keyId = String(e.HH_HA_BACKUPS_KEY || '').trim();
  const secret = String(e.HH_HA_BACKUPS_SECRET_KEY || '').trim();
  const missing = [];
  if (!raw) missing.push('HH_HA_BACKUPS_S3_URL');
  if (!keyId) missing.push('HH_HA_BACKUPS_KEY');
  if (!secret) missing.push('HH_HA_BACKUPS_SECRET_KEY');
  if (missing.length) return { ok: false, problem: missing.join(' and ') + ' missing in pi/.env' };
  if (/\s/.test(keyId) || /\s/.test(secret)) return { ok: false, problem: 'an HH_HA_BACKUPS_ key contains a space' };
  let hasPath = false;
  try { hasPath = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : 'https://' + raw).pathname.replace(/\//g, '') !== ''; } catch (err) { /* parseEndpoint says why */ }
  const bucketSetting = String(e.HH_HA_BACKUPS_BUCKET || '').trim() || (hasPath ? '' : DEFAULT_BUCKET);
  let ep;
  try { ep = mailbox.parseEndpoint(raw, bucketSetting); } catch (err) {
    return { ok: false, problem: String(err.message).replace(/HUB_MAILBOX_ENDPOINT/g, 'HH_HA_BACKUPS_S3_URL').replace(/HUB_MAILBOX_BUCKET/g, 'HH_HA_BACKUPS_BUCKET') };
  }
  return { ok: true, cfg: { url: ep.url, bucket: ep.bucket, accessKeyId: keyId, secretAccessKey: secret } };
}

// Monday of the date's week, as YYYY-MM-DD (dates are calendar days, no zone).
function weekOf(date) {
  const p = date.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// items: [{ key, size }]. Keeps the newest `daily` backups, then the newest
// backup of each of the next `weekly` older weeks. Keys that are not
// ha-YYYY-MM-DD.tar.gz.age are never touched.
// protect: a key never dropped. Returns { keep: [key], drop: [key], other: n }.
function planPrune(items, keep, protect) {
  const k = keep || KEEP;
  const ours = [];
  let other = 0;
  (items || []).forEach((i) => {
    const m = KEY_RE.exec(i && i.key || '');
    if (m) ours.push({ key: i.key, date: m[1] + '-' + m[2] + '-' + m[3] });
    else other++;
  });
  ours.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const kept = ours.slice(0, k.daily);
  const weeks = [];
  ours.slice(k.daily).forEach((b) => {
    const w = weekOf(b.date);
    if (weeks.indexOf(w) >= 0) return; // already have this week's newest
    if (weeks.length >= k.weekly) return;
    weeks.push(w);
    kept.push(b);
  });
  const keepKeys = kept.map((b) => b.key);
  // The file just uploaded always stays (a clock that was behind gives it an old date).
  if (protect && ours.some((b) => b.key === protect) && keepKeys.indexOf(protect) < 0) keepKeys.push(protect);
  return { keep: keepKeys, drop: ours.filter((b) => keepKeys.indexOf(b.key) < 0).map((b) => b.key), other: other };
}

function mb(bytes) {
  const n = Number(bytes) || 0;
  return n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

function readEnv(envFile, processEnv) {
  let file = {};
  try { file = parseEnv(fs.readFileSync(envFile, 'utf8')); } catch (e) { /* no pi/.env */ }
  const out = Object.assign({}, file);
  Object.keys(processEnv || {}).forEach((k) => { if (/^HH_HA_BACKUPS_|^HA_BACKUP_/.test(k) && processEnv[k]) out[k] = processEnv[k]; });
  return out;
}

function stateFile(env) {
  return (env && env.HA_BACKUP_STATE) || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'home-hub', 'ha-backup.json');
}

function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; }
}

function writeState(file, patch) {
  const s = Object.assign(readState(file), patch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return s;
}

// An error as one line with no host, address or path. Network errors (DNS,
// timeouts) name the host in their text, so only their code is kept.
function safeMessage(e, cfg) {
  if (e && e.code && /^[A-Z_]+$/.test(e.code)) return 'network error ' + e.code;
  let msg = String(e && e.message || e);
  if (cfg && cfg.url && cfg.url.hostname) msg = msg.split(cfg.url.hostname).join('<host>');
  return msg.replace(/https?:\/\/\S+/g, '<address>').replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<address>')
    .replace(/[\w.-]*\.(com|net|dev|org|io)\b/gi, '<host>').replace(/\/\S+/g, '<path>').slice(0, 160);
}

async function prune(s3, dryRun, log, protect) {
  const items = await s3.list('ha-');
  const plan = planPrune(items, KEEP, protect);
  if (!dryRun) {
    for (const key of plan.drop) await s3.del(key);
  }
  log((dryRun ? 'would keep ' : 'kept ') + plan.keep.length + ', ' + (dryRun ? 'would delete ' : 'deleted ') + plan.drop.length +
    (plan.other ? ', ' + plan.other + ' other file' + (plan.other === 1 ? '' : 's') + ' left alone' : ''));
  return plan;
}

// o: { argv, env, s3 (optional, for tests), log, now }
async function main(o) {
  const argv = o.argv || [];
  const env = o.env || {};
  const log = o.log || ((l) => console.log('ha-backup: ' + l));
  const now = o.now || (() => new Date());
  const sf = stateFile(env);
  const cmd = argv[0] || '';

  if (cmd === 'fail') {
    const reason = String(argv.slice(1).join(' ') || 'failed').replace(/[^A-Za-z0-9 .,:()'-]/g, '').slice(0, 120);
    writeState(sf, { lastFailAt: now().toISOString(), lastProblem: reason });
    return 0;
  }
  if (['upload', 'list', 'fetch', 'prune'].indexOf(cmd) < 0) {
    log('use: upload <file> <date> | list | fetch <date|latest> <file> | prune [--dry-run]');
    return 2;
  }
  const c = configFrom(env);
  if (!c.ok) { log(c.problem); return 1; }
  const s3 = o.s3 || mailbox.createS3(Object.assign({ timeoutMs: UPLOAD_TIMEOUT_MS }, c.cfg));
  try {
    if (cmd === 'upload') {
      const file = argv[1];
      const key = keyFor(argv[2]);
      const st = fs.statSync(file);
      if (st.size < 64) throw new Error('the backup file is empty');
      if (st.size > MAX_BYTES) throw new Error('the backup file is larger than 2 GB');
      await s3.put(key, fs.readFileSync(file), 'application/octet-stream');
      const found = (await s3.list(key)).filter((i) => i.key === key)[0];
      if (!found || Number(found.size) !== st.size) throw new Error('the uploaded size does not match');
      log('uploaded ' + mb(st.size));
      writeState(sf, { lastOkAt: now().toISOString(), lastDate: argv[2], lastBytes: st.size, lastProblem: '' });
      // A prune that fails does not undo a good upload: noted, tried again tomorrow.
      try {
        const plan = await prune(s3, false, log, key);
        writeState(sf, { kept: plan.keep.length });
      } catch (e) {
        log('prune failed: ' + safeMessage(e, c.cfg));
        writeState(sf, { lastProblem: 'prune failed' });
        return 1;
      }
      return 0;
    }
    if (cmd === 'list') {
      const items = (await s3.list('ha-')).filter((i) => KEY_RE.test(i.key)).sort((a, b) => (a.key < b.key ? 1 : -1));
      const total = items.reduce((t, i) => t + (Number(i.size) || 0), 0);
      log(items.length ? items.length + ' backups, newest ' + KEY_RE.exec(items[0].key).slice(1, 4).join('-') + ' (' + mb(items[0].size) + '), ' + mb(total) + ' in all' : 'no backups yet');
      items.forEach((i) => log('  ' + KEY_RE.exec(i.key).slice(1, 4).join('-') + '  ' + mb(i.size)));
      return 0;
    }
    if (cmd === 'fetch') {
      const which = argv[1] || 'latest';
      const out = argv[2];
      if (!out) throw new Error('say where to save it');
      let key;
      if (which === 'latest') {
        const items = (await s3.list('ha-')).filter((i) => KEY_RE.test(i.key)).sort((a, b) => (a.key < b.key ? 1 : -1));
        if (!items.length) throw new Error('there are no backups yet');
        key = items[0].key;
      } else key = keyFor(which);
      const body = await s3.get(key, MAX_BYTES);
      if (!body) throw new Error('there is no backup for that date');
      fs.writeFileSync(out, body, { mode: 0o600 });
      log('fetched ' + KEY_RE.exec(key).slice(1, 4).join('-') + ' (' + mb(body.length) + ')');
      return 0;
    }
    await prune(s3, argv.indexOf('--dry-run') >= 0, log);
    return 0;
  } catch (e) {
    log(cmd + ' failed: ' + safeMessage(e, c.cfg));
    if (cmd === 'upload') writeState(sf, { lastFailAt: now().toISOString(), lastProblem: cmd + ' failed' });
    return 1;
  } finally {
    if (!o.s3 && s3.close) s3.close();
  }
}

if (require.main === module) {
  main({ argv: process.argv.slice(2), env: readEnv(path.join(__dirname, '.env'), process.env) })
    .then((code) => { process.exitCode = code; }, (e) => { console.log('ha-backup: ' + (e && e.message || e)); process.exitCode = 1; });
}

module.exports = { configFrom, planPrune, safeMessage, weekOf, keyFor, readEnv, main, KEEP, KEY_RE };
