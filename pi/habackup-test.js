/*
 * Tests for the nightly Home Assistant backup: pi/habackup.js (R2 side, prune
 * plan) and pi/backup/ha-backup.sh (tar + age, run as a dry run on a fake HA
 * folder). Run from the repo root:
 *
 *   node pi/habackup-test.js
 *
 * No network: R2 is a fake. The shell part needs tar and age; without age it
 * is skipped with a note.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const hb = require('./habackup');

let passed = 0;
let failed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log('ok   ' + name); },
    (e) => { failed++; console.log('FAIL ' + name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     ')); });
}

// Dates counted back from a day the test picks (no real clock).
function daysBack(n, from) {
  const d = new Date(Date.UTC(2030, 0, 31));
  if (from) { const p = from.split('-').map(Number); d.setTime(Date.UTC(p[0], p[1] - 1, p[2])); }
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const keyOf = (date) => 'ha-' + date + '.tar.gz.age';

function fakeS3(items) {
  const store = {};
  (items || []).forEach((k) => { store[k] = Buffer.from('x'.repeat(100)); });
  const calls = [];
  return {
    store: store, calls: calls,
    list: async (prefix) => Object.keys(store).filter((k) => k.indexOf(prefix) === 0).map((k) => ({ key: k, size: store[k].length })),
    put: async (k, body) => { calls.push('put ' + k); store[k] = Buffer.from(body); },
    get: async (k) => store[k] || null,
    del: async (k) => { calls.push('del ' + k); delete store[k]; }
  };
}

const ENV = { HH_HA_BACKUPS_S3_URL: 'https://acct.r2.cloudflarestorage.com', HH_HA_BACKUPS_KEY: 'id123', HH_HA_BACKUPS_SECRET_KEY: 'sec456' };

(async () => {
  await check('configFrom: names what is missing, never a value', () => {
    const r = hb.configFrom({ HH_HA_BACKUPS_KEY: 'id123' });
    assert.strictEqual(r.ok, false);
    assert.ok(/HH_HA_BACKUPS_S3_URL/.test(r.problem) && /HH_HA_BACKUPS_SECRET_KEY/.test(r.problem));
    assert.ok(r.problem.indexOf('id123') < 0);
  });

  await check('configFrom: default bucket, or the one at the end of the address', () => {
    assert.strictEqual(hb.configFrom(ENV).cfg.bucket, 'home-hub-ha-backups');
    const withPath = Object.assign({}, ENV, { HH_HA_BACKUPS_S3_URL: 'https://acct.r2.cloudflarestorage.com/home-hub-ha-backups' });
    assert.strictEqual(hb.configFrom(withPath).cfg.bucket, 'home-hub-ha-backups');
    const other = Object.assign({}, ENV, { HH_HA_BACKUPS_S3_URL: 'acct.r2.cloudflarestorage.com/some-bucket' });
    assert.strictEqual(hb.configFrom(other).cfg.bucket, 'some-bucket');
  });

  await check('configFrom: problems name the backup settings, not the mailbox ones', () => {
    const r = hb.configFrom(Object.assign({}, ENV, { HH_HA_BACKUPS_S3_URL: 'http://example.com' }));
    assert.strictEqual(r.ok, false);
    assert.ok(/HH_HA_BACKUPS_S3_URL/.test(r.problem) && !/HUB_MAILBOX/.test(r.problem), r.problem);
  });

  await check('weekOf: Monday of the week', () => {
    assert.strictEqual(hb.weekOf('2030-01-06'), '2029-12-31'); // a Sunday
    assert.strictEqual(hb.weekOf('2029-12-31'), '2029-12-31'); // a Monday
    assert.strictEqual(hb.weekOf('2030-01-01'), '2029-12-31');
  });

  await check('planPrune: 60 nightly backups keep 7 daily + 4 weekly = 11', () => {
    const items = [];
    for (let i = 0; i < 60; i++) items.push({ key: keyOf(daysBack(i)) });
    const p = hb.planPrune(items);
    assert.strictEqual(p.keep.length, 11);
    assert.strictEqual(p.drop.length, 49);
    for (let i = 0; i < 7; i++) assert.ok(p.keep.indexOf(keyOf(daysBack(i))) >= 0, 'day ' + i);
    // The 4 weekly ones are in 4 different weeks, all older than the daily ones.
    const weekly = p.keep.slice(7).map((k) => hb.weekOf(hb.KEY_RE.exec(k).slice(1, 4).join('-')));
    assert.strictEqual(new Set(weekly).size, 4);
  });

  await check('planPrune: few backups or gaps: nothing is deleted too early', () => {
    const three = [0, 1, 2].map((i) => ({ key: keyOf(daysBack(i)) }));
    assert.strictEqual(hb.planPrune(three).drop.length, 0);
    // Missed nights: one backup a week for 9 weeks keeps all 9 (7 newest + 2 older weeks).
    const sparse = []; for (let i = 0; i < 9; i++) sparse.push({ key: keyOf(daysBack(i * 7)) });
    const p = hb.planPrune(sparse);
    assert.strictEqual(p.keep.length, 9);
  });

  await check('planPrune: never touches files that are not nightly backups', () => {
    const items = [{ key: 'ha-notes.txt' }, { key: 'ha-2030-01-01.tar.gz' }];
    for (let i = 0; i < 30; i++) items.push({ key: keyOf(daysBack(i)) });
    const p = hb.planPrune(items);
    assert.strictEqual(p.other, 2);
    assert.ok(p.drop.every((k) => hb.KEY_RE.test(k)));
  });

  await check('planPrune: the file just uploaded stays even with an old date (clock behind)', () => {
    const items = []; for (let i = 0; i < 60; i++) items.push({ key: keyOf(daysBack(i)) });
    const stale = keyOf(daysBack(40));
    assert.ok(hb.planPrune(items).drop.indexOf(stale) >= 0);
    assert.ok(hb.planPrune(items, hb.KEEP, stale).drop.indexOf(stale) < 0);
  });

  await check('safeMessage: network errors give only their code; no host, address or path', () => {
    const cfg = hb.configFrom(ENV).cfg;
    const dns = Object.assign(new Error('getaddrinfo EAI_AGAIN acct.r2.cloudflarestorage.com'), { code: 'EAI_AGAIN' });
    assert.strictEqual(hb.safeMessage(dns, cfg), 'network error EAI_AGAIN');
    const m = hb.safeMessage(new Error('connect to 10.1.2.3:443 at acct.r2.cloudflarestorage.com for /home/x/y'), cfg);
    assert.ok(!/10\.1|cloudflarestorage|home\/x/.test(m), m);
  });

  await check('keyFor refuses a date that is not YYYY-MM-DD', () => {
    assert.throws(() => hb.keyFor('../x'));
    assert.strictEqual(hb.keyFor('2030-01-31'), 'ha-2030-01-31.tar.gz.age');
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'habackup-test-'));
  const stateFile = path.join(tmp, 'state', 'ha-backup.json');

  await check('upload: puts, checks the size, prunes, writes the state; logs no key or address', async () => {
    const old = []; for (let i = 1; i < 40; i++) old.push(keyOf(daysBack(i)));
    const s3 = fakeS3(old);
    const file = path.join(tmp, 'b.age');
    fs.writeFileSync(file, Buffer.alloc(5000, 1));
    const logs = [];
    const code = await hb.main({ argv: ['upload', file, daysBack(0)], env: Object.assign({ HA_BACKUP_STATE: stateFile }, ENV), s3: s3,
      log: (l) => logs.push(l), now: () => new Date(Date.UTC(2030, 0, 31, 9, 30)) });
    assert.strictEqual(code, 0, logs.join('\n'));
    assert.ok(s3.store[keyOf(daysBack(0))]);
    assert.strictEqual(Object.keys(s3.store).length, 11);
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.strictEqual(st.lastBytes, 5000);
    assert.strictEqual(st.kept, 11);
    assert.strictEqual(st.lastOkAt, '2030-01-31T09:30:00.000Z');
    const all = logs.join('\n');
    assert.ok(!/id123|sec456|cloudflarestorage|\//.test(all), all);
  });

  await check('upload: a size mismatch fails and deletes nothing', async () => {
    const old = []; for (let i = 1; i < 40; i++) old.push(keyOf(daysBack(i)));
    const s3 = fakeS3(old);
    s3.list = async (prefix) => Object.keys(s3.store).filter((k) => k.indexOf(prefix) === 0).map((k) => ({ key: k, size: 1 }));
    const file = path.join(tmp, 'b2.age');
    fs.writeFileSync(file, Buffer.alloc(5000, 1));
    const logs = [];
    const code = await hb.main({ argv: ['upload', file, daysBack(0)], env: Object.assign({ HA_BACKUP_STATE: stateFile }, ENV), s3: s3, log: (l) => logs.push(l) });
    assert.strictEqual(code, 1);
    assert.ok(s3.calls.every((c) => c.indexOf('del') !== 0));
    assert.ok(/does not match/.test(logs.join(' ')));
    assert.ok(JSON.parse(fs.readFileSync(stateFile, 'utf8')).lastFailAt);
  });

  await check('upload: a failed prune keeps the good upload as the last good backup', async () => {
    const s3 = fakeS3([keyOf(daysBack(1))]);
    s3.del = async () => { throw new Error('R2 answered HTTP 403 AccessDenied'); };
    const old = []; for (let i = 1; i < 20; i++) old.push(keyOf(daysBack(i)));
    old.forEach((k) => { s3.store[k] = Buffer.from('x'); });
    const file = path.join(tmp, 'b3.age');
    fs.writeFileSync(file, Buffer.alloc(3000, 1));
    const sf = path.join(tmp, 'state2.json');
    const logs = [];
    const code = await hb.main({ argv: ['upload', file, daysBack(0)], env: Object.assign({ HA_BACKUP_STATE: sf }, ENV), s3: s3,
      log: (l) => logs.push(l), now: () => new Date(Date.UTC(2030, 0, 31, 9, 30)) });
    assert.strictEqual(code, 1);
    const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
    assert.strictEqual(st.lastOkAt, '2030-01-31T09:30:00.000Z');
    assert.strictEqual(st.lastProblem, 'prune failed');
    assert.ok(/prune failed/.test(logs.join(' ')));
  });

  await check('upload without settings: one plain line, exit 1', async () => {
    const logs = [];
    const code = await hb.main({ argv: ['upload', 'x', daysBack(0)], env: { HA_BACKUP_STATE: stateFile }, log: (l) => logs.push(l) });
    assert.strictEqual(code, 1);
    assert.ok(/missing in pi\/\.env/.test(logs[0]));
  });

  await check('fetch latest and list', async () => {
    const s3 = fakeS3([keyOf(daysBack(2)), keyOf(daysBack(0)), keyOf(daysBack(1))]);
    const out = path.join(tmp, 'got.age');
    const logs = [];
    assert.strictEqual(await hb.main({ argv: ['fetch', 'latest', out], env: ENV, s3: s3, log: (l) => logs.push(l) }), 0);
    assert.ok(new RegExp(daysBack(0)).test(logs[0]), logs[0]);
    assert.strictEqual(fs.statSync(out).size, 100);
    logs.length = 0;
    assert.strictEqual(await hb.main({ argv: ['list'], env: ENV, s3: s3, log: (l) => logs.push(l) }), 0);
    assert.ok(/^3 backups/.test(logs[0]), logs[0]);
  });

  await check('prune --dry-run deletes nothing', async () => {
    const old = []; for (let i = 0; i < 30; i++) old.push(keyOf(daysBack(i)));
    const s3 = fakeS3(old);
    const logs = [];
    assert.strictEqual(await hb.main({ argv: ['prune', '--dry-run'], env: ENV, s3: s3, log: (l) => logs.push(l) }), 0);
    assert.strictEqual(Object.keys(s3.store).length, 30);
    assert.ok(/would delete/.test(logs[0]));
  });

  // ---------- the shell script ----------
  const script = path.join(__dirname, 'backup', 'ha-backup.sh');
  const hasAge = cp.spawnSync('sh', ['-c', 'command -v age && command -v age-keygen']).status === 0;
  if (!hasAge) {
    console.log('note age is not installed here: shell tests skipped');
  } else {
    const ha = path.join(tmp, 'ha');
    const data = path.join(tmp, 'data');
    fs.mkdirSync(path.join(ha, '.storage'), { recursive: true });
    fs.mkdirSync(path.join(ha, 'tts'), { recursive: true });
    fs.mkdirSync(path.join(data, 'photos', 'orig'), { recursive: true });
    fs.writeFileSync(path.join(ha, 'configuration.yaml'), 'homeassistant:\n');
    fs.writeFileSync(path.join(ha, '.storage', 'core.config_entries'), '{}');
    fs.writeFileSync(path.join(ha, 'home-assistant_v2.db'), 'big');
    fs.writeFileSync(path.join(ha, 'home-assistant_v2.db-wal'), 'big');
    fs.writeFileSync(path.join(ha, 'home-assistant.log'), 'log');
    fs.writeFileSync(path.join(ha, 'home-assistant.log.1'), 'log');
    fs.writeFileSync(path.join(ha, 'tts', 'x.mp3'), 'tts');
    fs.writeFileSync(path.join(data, 'pantry.db'), 'pantry');
    const envFile = path.join(tmp, 'dot-env');
    fs.writeFileSync(envFile, 'HUB_TOKEN=x\n');
    fs.writeFileSync(path.join(data, 'photos', 'orig', 'p.jpg'), 'photo');
    const keyText = cp.execSync('age-keygen 2>/dev/null').toString();
    const pub = cp.execSync('age-keygen -y', { input: keyText }).toString().trim();
    const keyFile = path.join(tmp, 'key.txt');
    fs.writeFileSync(keyFile, keyText, { mode: 0o600 });
    const run = (args, extra) => cp.spawnSync('sh', [script].concat(args), {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { HOME: tmp, TMPDIR: tmp, XDG_RUNTIME_DIR: tmp, HA_BACKUP_HA_DIR: ha, HA_BACKUP_DATA_DIR: data, HA_BACKUP_TAR: 'host', HA_BACKUP_NO_WAIT: '1', HA_BACKUP_STATE: stateFile, HA_BACKUP_ENV_FILE: envFile }, extra || {})
    });

    await check('ha-backup.sh --dry-run: encrypted, right files in, big and private ones out', () => {
      const out = path.join(tmp, 'dry.age');
      const r = run(['--dry-run'], { HH_HA_BACKUPS_AGE_RECIPIENT: pub, HA_BACKUP_DRY_OUT: out });
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);
      assert.ok(/entries, \d+ MB encrypted \(host tar\)/.test(r.stdout), r.stdout);
      assert.ok(/dry run: nothing uploaded/.test(r.stdout));
      assert.ok(r.stdout.indexOf(tmp) < 0, 'no paths in the output');
      assert.notStrictEqual(fs.readFileSync(out).slice(0, 2).toString('hex'), '1f8b', 'not plain gzip');
      const list = cp.execSync('age -d -i ' + JSON.stringify(keyFile) + ' ' + JSON.stringify(out) + ' | tar -tzf -').toString().split('\n');
      const has = (n) => list.indexOf(n) >= 0;
      assert.ok(has('ha-config/configuration.yaml') && has('ha-config/.storage/core.config_entries'), list.join(' '));
      assert.ok(has('hub-data/pantry.db'));
      assert.ok(has('hub-env/.env'), 'pi/.env goes in');
      assert.ok(!list.some((n) => /home-assistant_v2\.db|\.log|\/tts|photos/.test(n)), list.join(' '));
    });

    await check('ha-backup.sh without a public key refuses and notes the failure', () => {
      const r = run([], { HH_HA_BACKUPS_AGE_RECIPIENT: 'none' });
      assert.strictEqual(r.status, 1);
      assert.ok(/no age public key/.test(r.stdout), r.stdout);
    });

    await check('ha-backup.sh refuses --setup-key and --verify outside a terminal', () => {
      assert.ok(/in a terminal/.test(run(['--setup-key']).stdout));
      assert.ok(/in a terminal/.test(run(['--verify']).stdout));
    });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
