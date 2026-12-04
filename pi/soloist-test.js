#!/usr/bin/env node
/*
 * pi/soloist/soloist.sh (./hub soloist): setup, update, status, remove and
 * run, with a fake curl, systemctl, docker and Soloist build. No network, no
 * real systemd or Docker, and the key never shows in what it prints or on
 * the docker command line.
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
// broken: --version fails (like a build that needs a newer glibc).
// exitCode: what a run ends with (10 = an expired build).
function build(root, version, how) {
  const h = how || {};
  const src = path.join(root, 'build-' + version);
  fs.mkdirSync(path.join(src, 'soloist-release'), { recursive: true });
  exe(path.join(src, 'soloist-release', 'soloist'), [
    '#!/bin/sh',
    h.broken ? 'exit 1' : '',
    'if [ "$1" = "--version" ]; then echo "soloist ' + version + ' (built for tests)"; exit 0; fi',
    'printf "%s\\n" "$@" > "$SOLOIST_RUN_LOG"',
    'env > "$SOLOIST_RUN_LOG.env"',
    'exit ' + (h.exitCode || 0)
  ]);
  const tar = path.join(root, 'soloist-' + version + '.tar.gz');
  cp.execFileSync('tar', ['-czf', tar, '-C', src, 'soloist-release']);
  return tar;
}

// A fresh home, pi/.env and fake tools. Returns run(args, extraEnv).
// A socket file that stays after the process that made it exits.
function sock(p) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  cp.execFileSync(process.execPath, ['-e', "require('net').createServer().listen(process.argv[1], () => process.exit(0))", p]);
}

// audio: 'pipewire' (default), 'pulse', 'both' or 'none': the sockets in
// the world's runtime folder.
function world(opts) {
  const o = opts || {};
  const root = tmp();
  const rt = path.join(root, 'run');
  const audio = o.audio || 'pipewire';
  if (audio === 'pipewire' || audio === 'both') sock(path.join(rt, 'pipewire-0'));
  if (audio === 'pulse' || audio === 'both') sock(path.join(rt, 'pulse', 'native'));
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
  // docker: a Node fake. `run` maps the mounted paths back to this machine
  // and runs the command here, with only the --env values it was given
  // (plus PATH and the test's run log). Every call is logged.
  const imageMark = path.join(root, 'image-built');
  fs.writeFileSync(path.join(bin, 'docker'), [
    '#!' + process.execPath,
    "'use strict';",
    "const fs = require('fs'); const cp = require('child_process');",
    'const a = process.argv.slice(2); const E = process.env;',
    "fs.appendFileSync(E.FAKE_LOG, 'docker ' + a.join(' ') + '\\n');",
    "if (E.FAKE_DOCKER_DOWN) process.exit(1);",
    "const mark = E.FAKE_IMAGE_MARK;",
    "if (a[0] === 'info') process.exit(0);",
    "if (a[0] === 'image' && a[1] === 'inspect') process.exit(fs.existsSync(mark) ? 0 : 1);",
    "if (a[0] === 'image' && a[1] === 'rm') { try { fs.unlinkSync(mark); } catch (e) {} process.exit(0); }",
    "if (a[0] === 'build') { if (E.FAKE_BUILD_FAIL) process.exit(1); fs.writeFileSync(mark, a[a.length - 1]); process.exit(0); }",
    "if (a[0] === 'rm') process.exit(0);",
    "if (a[0] === 'inspect') { if (!E.FAKE_BOX) process.exit(1); console.log(E.FAKE_BOX); process.exit(0); }",
    "if (a[0] !== 'run') process.exit(0);",
    "if (!fs.existsSync(mark)) { console.error('no such image'); process.exit(125); }",
    "const vols = []; const env = { PATH: E.PATH, SOLOIST_RUN_LOG: E.SOLOIST_RUN_LOG };",
    "let i = 1;",
    "for (; i < a.length && a[i].indexOf('--') === 0; i++) {",
    "  const f = a[i];",
    "  if (f === '--rm' || f === '--init') continue;",
    "  const v = a[++i];",
    "  if (f === '--volume') { const p = v.split(':'); vols.push([p[1], p[0]]); }",
    "  if (f === '--env') { const k = v.split('=')[0]; env[k] = v.indexOf('=') > 0 ? v.slice(k.length + 1) : E[k]; }",
    "}",
    "i++; // the image",
    "const map = (x) => { for (const [d, src] of vols) { if (x === d || x.indexOf(d + '/') === 0) return src + x.slice(d.length); } return x; };",
    "const cmd = a.slice(i).map(map);",
    "if (cmd[0] === 'ldd') { process.stdout.write(E.FAKE_LDD || ''); process.exit(0); }",
    "const r = cp.spawnSync(cmd[0], cmd.slice(1), { env: env, stdio: 'inherit' });",
    "process.exit(r.status === null ? 1 : r.status);"
  ].join('\n') + '\n', { mode: 0o755 });
  const log = path.join(root, 'log');
  fs.writeFileSync(log, '');
  const runLog = path.join(root, 'run.log');
  const base = {
    PATH: bin + path.delimiter + process.env.PATH,
    HOME: home, SOLOIST_HOME: home, SOLOIST_ENV: envFile, SOLOIST_ARCH: o.arch || 'aarch64',
    SOLOIST_BASE_URL: 'https://builds.example', FAKE_LOG: log, SOLOIST_RUN_LOG: runLog,
    FAKE_IMAGE_MARK: imageMark, XDG_RUNTIME_DIR: path.join(root, 'run'),
    FAKE_TAR: build(root, o.version || '1.0.0', o.how)
  };
  ['SOLOIST_NAME', 'SOLOIST_WS_PORT', 'SOLOIST_API_KEY'].forEach((k) => { delete base[k]; });
  const run = (args, extra) => {
    const env = Object.assign({}, process.env, base, extra || {});
    ['SOLOIST_NAME', 'SOLOIST_WS_PORT', 'SOLOIST_API_KEY'].forEach((k) => { if (!(extra && k in extra)) delete env[k]; });
    const r = cp.spawnSync('sh', [SCRIPT].concat(args), { env: env, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  return { root, home, envFile, log, runLog, imageMark, run, build: (v, how) => build(root, v, how) };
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

  await check('Soloist starts at full volume, or SOLOIST_VOLUME (0-100)', () => {
    const w = world();
    assert.strictEqual(w.run(['setup']).code, 0);
    const vol = (extra) => {
      fs.writeFileSync(w.runLog, '');
      assert.strictEqual(w.run(['run'], extra).code, 0);
      const args = fs.readFileSync(w.runLog, 'utf8').split('\n');
      return args[args.indexOf('--initial-volume') + 1];
    };
    assert.strictEqual(vol(), '100');
    assert.strictEqual(vol({ SOLOIST_VOLUME: '80' }), '80');
    assert.strictEqual(vol({ SOLOIST_VOLUME: '250' }), '100');
    assert.strictEqual(vol({ SOLOIST_VOLUME: 'loud' }), '100');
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
    assert.ok(log.indexOf('docker build --quiet --tag home-hub-soloist ' + path.join(__dirname, 'soloist')) >= 0, log);
    assert.ok(/docker run --rm --volume \S+:\/opt\/soloist\/soloist:ro home-hub-soloist \/opt\/soloist\/soloist --version/.test(log), log);
    assert.ok(/systemctl --user enable --now soloist\.service soloist-update\.timer/.test(log));
    assert.ok(fs.statSync(path.join(w.home, '.local', 'bin', 'soloist')).mode & 0o100);
    const unit = fs.readFileSync(path.join(w.home, '.config', 'systemd', 'user', 'soloist.service'), 'utf8');
    const repo = path.dirname(__dirname);
    assert.ok(unit.indexOf('ExecStart=/bin/sh ' + repo + '/pi/soloist/soloist.sh run') >= 0, unit);
    assert.ok(/RestartPreventExitStatus=10/.test(unit) && /SuccessExitStatus=143/.test(unit));
    assert.ok(unit.indexOf('ExecStopPost=/bin/sh ' + repo + '/pi/soloist/soloist.sh stop') >= 0, unit);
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
    // made by us before docker, so not owned by root
    assert.ok(fs.statSync(path.join(w.home, '.local', 'share', 'soloist')).isDirectory());
    assert.ok(fs.statSync(path.join(w.home, '.cache', 'soloist')).isDirectory());
  });

  await check('run: in the container, host network, as this user, key by name only, program read-only', () => {
    const w = world();
    w.run(['setup']);
    fs.writeFileSync(w.log, '');
    assert.strictEqual(w.run(['run']).code, 0);
    const log = fs.readFileSync(w.log, 'utf8');
    assert.strictEqual(log.indexOf(KEY), -1, 'key on the docker command line');
    assert.ok(/docker rm --force soloist/.test(log), log);
    const line = log.split('\n').filter((l) => /^docker run --rm --init --name soloist /.test(l))[0];
    assert.ok(line, log);
    assert.ok(/ --network host /.test(line), line);
    assert.ok(line.indexOf(' --user ' + process.getuid() + ':' + process.getgid() + ' ') > 0, line);
    assert.ok(/ --env SOLOIST_API_KEY /.test(line), line);
    assert.ok(line.indexOf(' --volume ' + path.join(w.home, '.local', 'bin', 'soloist') + ':/opt/soloist/soloist:ro ') > 0, line);
    assert.ok(/ home-hub-soloist sh -c /.test(line), line);
    assert.ok(/ --data-dir \/data --cache-dir \/cache /.test(line), line);
    const env = fs.readFileSync(w.runLog + '.env', 'utf8');
    assert.ok(/^HOME=\/tmp$/m.test(env), env);
    assert.ok(env.indexOf('XDG_RUNTIME_DIR=' + path.join(w.root, 'run')) >= 0, env);
  });

  await check('run: the whole runtime folder is mounted (sockets survive a PipeWire restart); Pulse set when there', () => {
    const line = (w) => fs.readFileSync(w.log, 'utf8').split('\n').filter((l) => /^docker run --rm --init/.test(l)).pop();
    const w = world({ audio: 'both' });
    w.run(['setup']);
    const rt = path.join(w.root, 'run');
    assert.strictEqual(w.run(['run']).code, 0);
    let l = line(w);
    assert.ok(l.indexOf(' --volume ' + rt + ':' + rt + ' --env XDG_RUNTIME_DIR=' + rt + ' ') > 0, l);
    assert.ok(l.indexOf(' --env PULSE_SERVER=unix:' + rt + '/pulse/native ') > 0, l);
    assert.ok(!/PIPEWIRE_RUNTIME_DIR/.test(l), l);
    assert.strictEqual(w.run(['run'], { SOLOIST_AUDIO: 'pulse' }).code, 0);
    assert.ok(/ --env PIPEWIRE_RUNTIME_DIR=\/nonexistent /.test(line(w)), line(w));
    const p = world();
    p.run(['setup']);
    assert.strictEqual(p.run(['run']).code, 0);
    assert.ok(!/PULSE_SERVER/.test(line(p)), line(p));
    const r = p.run(['run'], { SOLOIST_AUDIO: 'pulse' });
    assert.strictEqual(r.code, 1);
    assert.ok(/no PulseAudio socket/.test(r.out), r.out);
  });

  await check('run without any sound socket fails (systemd retries in 20 s) and starts no container', () => {
    const w = world({ audio: 'none' });
    w.run(['setup']);
    fs.writeFileSync(w.log, '');
    const r = w.run(['run']);
    assert.strictEqual(r.code, 1);
    assert.ok(/no PipeWire or PulseAudio socket/.test(r.out), r.out);
    assert.ok(!/docker run --rm --init/.test(fs.readFileSync(w.log, 'utf8')));
  });

  await check('run: an expired build (exit 10) comes out of docker run as 10, so systemd leaves it stopped', () => {
    const w = world({ how: { exitCode: 10 } });
    w.run(['setup']);
    assert.strictEqual(w.run(['run']).code, 10);
  });

  await check('stop removes the container and never fails', () => {
    const w = world();
    assert.strictEqual(w.run(['stop']).code, 0);
    assert.ok(/docker rm --force soloist/.test(fs.readFileSync(w.log, 'utf8')));
  });

  await check('setup without Docker access, or a failed image build: says so, installs nothing', () => {
    const w = world();
    let r = w.run(['setup'], { FAKE_DOCKER_DOWN: '1' });
    assert.strictEqual(r.code, 1);
    assert.ok(/Docker is not reachable/.test(r.out), r.out);
    r = w.run(['setup'], { FAKE_BUILD_FAIL: '1' });
    assert.strictEqual(r.code, 1);
    assert.ok(/could not build the home-hub-soloist image/.test(r.out), r.out);
    assert.ok(!fs.existsSync(path.join(w.home, '.local', 'bin', 'soloist')));
    assert.ok(!/enable/.test(fs.readFileSync(w.log, 'utf8')));
  });

  await check('a build that does not run in the image names the missing libraries, installs nothing', () => {
    const w = world({ how: { broken: true } });
    let r = w.run(['setup'], { FAKE_LDD: '\tlinux-vdso.so.1 (0x0000)\n\tlibfoo.so.3 => not found\n\tlibbar.so.1 => not found\n' });
    assert.strictEqual(r.code, 1);
    assert.ok(/needs libraries the image lacks: libfoo\.so\.3 libbar\.so\.1/.test(r.out), r.out);
    r = w.run(['setup']);
    assert.ok(/does not run in the home-hub-soloist image/.test(r.out), r.out);
    assert.ok(!fs.existsSync(path.join(w.home, '.local', 'bin', 'soloist')));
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
    assert.ok(/container not running/.test(w.run(['status']).out));
    const r = w.run(['status'], { FAKE_BOX: 'running' });
    assert.strictEqual(r.code, 0);
    assert.ok(/Soloist: soloist 1\.0\.0/.test(r.out), r.out);
    assert.ok(/service active, speaker name Home Hub, local port 8099/.test(r.out), r.out);
    assert.ok(/container running/.test(r.out), r.out);
    assert.ok(/key: in pi\/\.env/.test(r.out));
    assert.ok(/next update check: Mon 2026-12-07 04:24:00/.test(r.out), r.out);
    assert.strictEqual(r.out.indexOf(KEY), -1);
    assert.ok(/key: missing/.test(world({ key: false }).run(['status']).out));
    fs.unlinkSync(w.imageMark);
    assert.ok(/image home-hub-soloist missing/.test(w.run(['status']).out));
  });

  await check('remove: units, container, image, program, sign-in, cache and the key line go; the rest of pi/.env stays', () => {
    const w = world();
    w.run(['setup']);
    fs.mkdirSync(path.join(w.home, '.local', 'share', 'soloist'), { recursive: true });
    fs.mkdirSync(path.join(w.home, '.cache', 'soloist'), { recursive: true });
    const r = w.run(['remove']);
    assert.strictEqual(r.code, 0);
    const log = fs.readFileSync(w.log, 'utf8');
    assert.ok(/systemctl --user disable --now soloist\.service soloist-update\.timer/.test(log));
    assert.ok(/docker rm --force soloist/.test(log) && /docker image rm home-hub-soloist/.test(log), log);
    assert.ok(!fs.existsSync(w.imageMark));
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
