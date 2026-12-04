#!/usr/bin/env node
/*
 * pi/soloist/soloist.sh (./hub soloist): setup, update, status, remove and
 * run, with a fake curl, systemctl and Soloist build. No network, no real
 * systemd, and the key never shows in what it prints.
 *
 *   node pi/soloist-test.js
 */
'use strict';

const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, 'soloist', 'soloist.sh');
const KEY = 'sk-test-0123456789abcdef';

let passed = 0;
let failed = 0;
const dirs = [];

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e));
  }
}

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-soloist-'));
  dirs.push(d);
  return d;
}

function exe(file, lines) {
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o755 });
}

// A Soloist build whose --version says `version`, packed as Spotify packs it
// (the program inside a folder).
function build(root, version) {
  const src = path.join(root, 'build-' + version);
  fs.mkdirSync(path.join(src, 'soloist-release'), { recursive: true });
  exe(path.join(src, 'soloist-release', 'soloist'), [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "soloist ' + version + ' (built for tests)"; exit 0; fi',
    'printf "%s\\n" "$@" > "$SOLOIST_RUN_LOG"'
  ]);
  const tar = path.join(root, 'soloist-' + version + '.tar.gz');
  cp.execFileSync('tar', ['-czf', tar, '-C', src, 'soloist-release']);
  return tar;
}

// A fresh home, pi/.env and fake tools. Returns run(args, extraEnv).
function world(opts) {
  const o = opts || {};
  const root = tmp();
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const envFile = path.join(root, '.env');
  fs.writeFileSync(envFile, 'HUB_TOKEN=abc\n' + (o.key === false ? '' : 'SOLOIST_API_KEY="' + KEY + '"\n') + 'OTHER=1\n');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  // curl: copies $FAKE_TAR to the -o file; FAKE_CURL_FAIL=1 fails like a 404.
  exe(path.join(bin, 'curl'), [
    '#!/bin/sh',
    'out=; url=',
    'while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; --max-time) shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done',
    'echo "$url" >> "$FAKE_LOG"',
    '[ -n "${FAKE_CURL_FAIL:-}" ] && exit 22',
    'cp "$FAKE_TAR" "$out"'
  ]);
  exe(path.join(bin, 'systemctl'), [
    '#!/bin/sh',
    'echo "systemctl $*" >> "$FAKE_LOG"',
    'case "$*" in',
    '  *is-active*) echo active ;;',
    '  *is-enabled*) exit 0 ;;',
    '  *list-timers*) echo "Mon 2026-12-07 04:24:00 CST 3 days left soloist-update.timer" ;;',
    'esac',
    'exit 0'
  ]);
  const log = path.join(root, 'log');
  fs.writeFileSync(log, '');
  const runLog = path.join(root, 'run.log');
  const base = {
    PATH: bin + path.delimiter + process.env.PATH,
    HOME: home, SOLOIST_HOME: home, SOLOIST_ENV: envFile, SOLOIST_ARCH: o.arch || 'aarch64',
    SOLOIST_BASE_URL: 'https://builds.example', FAKE_LOG: log, SOLOIST_RUN_LOG: runLog,
    FAKE_TAR: build(root, o.version || '1.0.0')
  };
  ['SOLOIST_NAME', 'SOLOIST_WS_PORT', 'SOLOIST_API_KEY'].forEach((k) => { delete base[k]; });
  const run = (args, extra) => {
    const env = Object.assign({}, process.env, base, extra || {});
    ['SOLOIST_NAME', 'SOLOIST_WS_PORT', 'SOLOIST_API_KEY'].forEach((k) => { if (!(extra && k in extra)) delete env[k]; });
    const r = cp.spawnSync('sh', [SCRIPT].concat(args), { env: env, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  return { root, home, envFile, log, runLog, run, build: (v) => build(root, v) };
}

async function main() {
  await check('POSIX sh syntax; the hub wrapper sends "soloist" to the script', () => {
    cp.execFileSync('sh', ['-n', SCRIPT]);
    cp.execFileSync('sh', ['-n', path.join(__dirname, 'hub')]);
    const hub = fs.readFileSync(path.join(__dirname, 'hub'), 'utf8');
    assert.ok(hub.indexOf('soloist/soloist.sh') > 0 && hub.indexOf('soloist/soloist.sh') < hub.indexOf('hubctl.js'));
  });

  await check('the WebSocket only listens on this machine', () => {
    const w = world();
    assert.strictEqual(w.run(['setup']).code, 0);
    assert.strictEqual(w.run(['run'], { SOLOIST_WS_PORT: '9100' }).code, 0);
    const args = fs.readFileSync(w.runLog, 'utf8').split('\n');
    assert.strictEqual(args[args.indexOf('--ws') + 1], '127.0.0.1:9100');
  });

  await check('setup without a key: says where to make one, installs nothing', () => {
    const w = world({ key: false });
    const r = w.run(['setup']);
    assert.strictEqual(r.code, 1);
    assert.ok(/dashboard\/soloist/.test(r.out) && /SOLOIST_API_KEY/.test(r.out), r.out);
    assert.ok(!fs.existsSync(path.join(w.home, '.local', 'bin', 'soloist')));
    assert.strictEqual(fs.readFileSync(w.log, 'utf8'), '');
  });

  await check('setup: right build for the Pi, program and units in place, service and timer on, key never printed', () => {
    const w = world();
    const r = w.run(['setup']);
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(/installed soloist 1\.0\.0/.test(r.out), r.out);
    assert.ok(/pick Home Hub/.test(r.out), r.out);
    assert.ok(r.out.indexOf(KEY) < 0);
    const log = fs.readFileSync(w.log, 'utf8');
    assert.ok(log.indexOf('https://builds.example/soloist_release_arm64.tar.gz') >= 0, log);
    assert.ok(/systemctl --user daemon-reload/.test(log));
    assert.ok(/systemctl --user enable --now soloist\.service soloist-update\.timer/.test(log));
    assert.ok(fs.statSync(path.join(w.home, '.local', 'bin', 'soloist')).mode & 0o100);
    const unit = fs.readFileSync(path.join(w.home, '.config', 'systemd', 'user', 'soloist.service'), 'utf8');
    const repo = path.dirname(__dirname);
    assert.ok(unit.indexOf('ExecStart=/bin/sh ' + repo + '/pi/soloist/soloist.sh run') >= 0, unit);
    assert.ok(/RestartPreventExitStatus=10/.test(unit));
    assert.ok(unit.indexOf(KEY) < 0);
    ['soloist-update.service', 'soloist-update.timer'].forEach((u) => assert.ok(fs.existsSync(path.join(w.home, '.config', 'systemd', 'user', u))));
  });

  await check('other processors get their own build; an unknown one is refused', () => {
    const w = world({ arch: 'armv7l' });
    assert.strictEqual(w.run(['setup']).code, 0);
    assert.ok(fs.readFileSync(w.log, 'utf8').indexOf('soloist_release_arm32.tar.gz') >= 0);
    const u = world({ arch: 'mips' });
    const r = u.run(['setup']);
    assert.strictEqual(r.code, 1);
    assert.ok(/no Soloist build/.test(r.out), r.out);
  });

  await check('a failed download changes nothing', () => {
    const w = world();
    const r = w.run(['setup'], { FAKE_CURL_FAIL: '1' });
    assert.strictEqual(r.code, 1);
    assert.ok(/could not download/.test(r.out), r.out);
    assert.ok(!fs.existsSync(path.join(w.home, '.local', 'bin', 'soloist')));
    assert.ok(!/enable/.test(fs.readFileSync(w.log, 'utf8')));
  });

  await check('run: name, key, data folders; settings from pi/.env; key from the file only', () => {
    const w = world();
    w.run(['setup']);
    fs.appendFileSync(w.envFile, "SOLOIST_NAME='Living room'\n");
    const r = w.run(['run']);
    assert.strictEqual(r.code, 0, r.out);
    const args = fs.readFileSync(w.runLog, 'utf8').split('\n');
    const val = (f) => args[args.indexOf(f) + 1];
    assert.strictEqual(val('--device-name'), 'Living room');
    assert.strictEqual(val('--api-key'), KEY);
    assert.strictEqual(val('--ws'), '127.0.0.1:8099');
    assert.strictEqual(val('--data-dir'), path.join(w.home, '.local', 'share', 'soloist'));
    assert.strictEqual(val('--cache-dir'), path.join(w.home, '.cache', 'soloist'));
    assert.strictEqual(r.out.indexOf(KEY), -1);
  });

  await check('update: same build leaves it alone; a newer one is swapped in and the service restarted', () => {
    const w = world();
    w.run(['setup']);
    fs.writeFileSync(w.log, '');
    let r = w.run(['update']);
    assert.strictEqual(r.code, 0);
    assert.ok(/up to date \(soloist 1\.0\.0/.test(r.out), r.out);
    assert.ok(!/restart/.test(fs.readFileSync(w.log, 'utf8')));
    r = w.run(['update'], { FAKE_TAR: w.build('1.1.0') });
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(/updated to soloist 1\.1\.0/.test(r.out), r.out);
    assert.ok(/systemctl --user restart soloist\.service/.test(fs.readFileSync(w.log, 'utf8')));
    assert.ok(/1\.1\.0/.test(cp.execFileSync(path.join(w.home, '.local', 'bin', 'soloist'), ['--version'], { encoding: 'utf8' })));
  });

  await check('update before setup says so', () => {
    const r = world().run(['update']);
    assert.strictEqual(r.code, 1);
    assert.ok(/not installed/.test(r.out), r.out);
  });

  await check('status: version, service, name, port, key present (never the key), next check', () => {
    const w = world();
    w.run(['setup']);
    const r = w.run(['status']);
    assert.strictEqual(r.code, 0);
    assert.ok(/Soloist: soloist 1\.0\.0/.test(r.out), r.out);
    assert.ok(/service active, speaker name Home Hub, local port 8099/.test(r.out), r.out);
    assert.ok(/key: in pi\/\.env/.test(r.out));
    assert.ok(/next update check: Mon 2026-12-07 04:24:00/.test(r.out), r.out);
    assert.strictEqual(r.out.indexOf(KEY), -1);
    assert.ok(/key: missing/.test(world({ key: false }).run(['status']).out));
  });

  await check('remove: units, program, sign-in, cache and the key line go; the rest of pi/.env stays', () => {
    const w = world();
    w.run(['setup']);
    fs.mkdirSync(path.join(w.home, '.local', 'share', 'soloist'), { recursive: true });
    fs.mkdirSync(path.join(w.home, '.cache', 'soloist'), { recursive: true });
    const r = w.run(['remove']);
    assert.strictEqual(r.code, 0);
    assert.ok(/systemctl --user disable --now soloist\.service soloist-update\.timer/.test(fs.readFileSync(w.log, 'utf8')));
    ['.local/bin/soloist', '.local/share/soloist', '.cache/soloist', '.config/systemd/user/soloist.service',
      '.config/systemd/user/soloist-update.timer', '.config/systemd/user/soloist-update.service']
      .forEach((p) => assert.ok(!fs.existsSync(path.join(w.home, p)), p));
    assert.strictEqual(fs.readFileSync(w.envFile, 'utf8'), 'HUB_TOKEN=abc\nOTHER=1\n');
    assert.strictEqual(w.run(['remove']).code, 0); // twice is fine
  });

  await check('an unknown command shows the usage', () => {
    const r = world().run(['dance']);
    assert.strictEqual(r.code, 2);
    assert.ok(/Usage: \.\/hub soloist setup\|status\|update\|remove/.test(r.out));
  });

  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
