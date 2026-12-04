#!/bin/sh
# Spotify Soloist on the Pi: Spotify's own Spotify Connect player, so the Pi
# is a speaker in the Spotify app and the music lights hear the real music.
# Runs on the Pi host (not in Docker: it plays through PipeWire). See
# pi/README.md, "Spotify on the Pi".
#
#   ./hub soloist setup     download Soloist, install the user units, start it
#   ./hub soloist status    running or not, version, key present, next update
#   ./hub soloist update    get the newest build; swap it in if it is newer
#   ./hub soloist remove    undo setup: units, program, saved sign-in, key line
#   soloist.sh run          what the soloist user unit starts
#
# The API key comes from the SOLOIST_API_KEY= line in pi/.env (made at
# developer.spotify.com/dashboard/soloist). It is never printed.
#
# Settings (environment, else a line in pi/.env, all optional):
#   SOLOIST_NAME      the speaker name in the Spotify app (default Home Hub)
#   SOLOIST_WS_PORT   the local WebSocket port, 127.0.0.1 only (default 8099)
# For tests: SOLOIST_HOME (default $HOME), SOLOIST_ENV (default pi/.env),
# SOLOIST_ARCH (default uname -m), SOLOIST_BASE_URL (Spotify's build server).
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
PI=$(dirname "$HERE")
REPO=$(dirname "$PI")
H="${SOLOIST_HOME:-$HOME}"
ENVFILE="${SOLOIST_ENV:-$PI/.env}"
BASE="${SOLOIST_BASE_URL:-https://soloist-builds.spotifycdn.com}"
BIN="$H/.local/bin/soloist"
DATA="$H/.local/share/soloist"
CACHE="$H/.cache/soloist"
UNITS="$H/.config/systemd/user"

say() { echo "Soloist: $*"; }

# One value from the environment, else its last line in pi/.env (quotes and
# spaces at the ends dropped), else the default.
setting() {
  eval "v=\${$1:-}"
  if [ -z "$v" ] && [ -f "$ENVFILE" ]; then
    v=$(sed -n "s/^$1=//p" "$ENVFILE" | tail -n 1 | tr -d "\"'\r" | sed 's/^ *//; s/ *$//')
  fi
  [ -n "$v" ] || v="$2"
  printf '%s' "$v"
}

has_key() { [ -n "$(setting SOLOIST_API_KEY '')" ]; }

archive_name() {
  case "${SOLOIST_ARCH:-$(uname -m)}" in
    aarch64|arm64) echo soloist_release_arm64.tar.gz ;;
    armv7l|armv7*) echo soloist_release_arm32.tar.gz ;;
    x86_64|amd64) echo soloist_release_x86_64.tar.gz ;;
    *) return 1 ;;
  esac
}

# The first line of soloist --version, or nothing.
version_of() { [ -x "$1" ] && "$1" --version 2>/dev/null | head -n 1; }

# Downloads and unpacks the newest build into $1; prints the program's path.
fetch() {
  name=$(archive_name) || { say "this Pi's processor ($(uname -m)) has no Soloist build" >&2; return 1; }
  curl --fail --silent --show-error --location --max-time 300 -o "$1/soloist.tar.gz" "$BASE/$name" ||
    { say "could not download the newest build" >&2; return 1; }
  mkdir "$1/x" && tar -xzf "$1/soloist.tar.gz" -C "$1/x" ||
    { say "the download is not a working archive" >&2; return 1; }
  prog=$(find "$1/x" -type f -name soloist | head -n 1)
  [ -n "$prog" ] || { say "no soloist program in the download" >&2; return 1; }
  chmod 755 "$prog"
  [ -n "$(version_of "$prog")" ] ||
    { say "the downloaded program does not run on this Pi" >&2; return 1; }
  echo "$prog"
}

# Copies the program into place in one step (a running copy keeps working).
put() {
  mkdir -p "$(dirname "$BIN")" && cp "$1" "$BIN.new" && chmod 755 "$BIN.new" && mv -f "$BIN.new" "$BIN"
}

units() {
  mkdir -p "$UNITS" || return 1
  for u in soloist.service soloist-update.service soloist-update.timer; do
    sed "s#%h/code/tizen-takeover#$REPO#g" "$HERE/$u" > "$UNITS/$u" || return 1
  done
  systemctl --user daemon-reload
}

cmd_setup() {
  has_key || {
    say "no key yet. Make one at https://developer.spotify.com/dashboard/soloist and add it to pi/.env as SOLOIST_API_KEY=..."
    return 1
  }
  T=$(mktemp -d) || return 1
  prog=$(fetch "$T") || { rm -rf "$T"; return 1; }
  put "$prog" || { rm -rf "$T"; say "could not install the program in $(dirname "$BIN")"; return 1; }
  rm -rf "$T"
  units || { say "could not install the user units"; return 1; }
  systemctl --user enable --now soloist.service soloist-update.timer >/dev/null 2>&1 ||
    { say "installed, but the service did not start (systemctl --user status soloist)"; return 1; }
  say "installed $(version_of "$BIN")"
  say "on your phone (home Wi-Fi), open Spotify, tap the speaker icon and pick $(setting SOLOIST_NAME 'Home Hub')."
}

cmd_update() {
  [ -x "$BIN" ] || { say "not installed (./hub soloist setup)"; return 1; }
  T=$(mktemp -d) || return 1
  prog=$(fetch "$T") || { rm -rf "$T"; return 1; }
  old=$(version_of "$BIN")
  new=$(version_of "$prog")
  if [ -n "$old" ] && [ "$old" = "$new" ]; then
    rm -rf "$T"
    say "up to date ($old)"
    return 0
  fi
  put "$prog" || { rm -rf "$T"; say "could not swap in the new build"; return 1; }
  rm -rf "$T"
  # restart, also when an expired build had stopped it
  if systemctl --user is-enabled --quiet soloist.service 2>/dev/null; then
    systemctl --user restart soloist.service
  fi
  say "updated to $new"
}

cmd_status() {
  if [ ! -x "$BIN" ]; then say "not installed (./hub soloist setup)"; else say "$(version_of "$BIN")"; fi
  state=$(systemctl --user is-active soloist.service 2>/dev/null)
  say "service ${state:-unknown}, speaker name $(setting SOLOIST_NAME 'Home Hub'), local port $(setting SOLOIST_WS_PORT 8099)"
  if has_key; then say "key: in pi/.env"; else say "key: missing (SOLOIST_API_KEY in pi/.env)"; fi
  next=$(systemctl --user list-timers soloist-update.timer --no-legend 2>/dev/null | head -n 1 | awk '{print $1, $2, $3}')
  say "next update check: ${next:-none (timer not installed)}"
}

cmd_remove() {
  systemctl --user disable --now soloist.service soloist-update.timer >/dev/null 2>&1
  rm -f "$UNITS/soloist.service" "$UNITS/soloist-update.service" "$UNITS/soloist-update.timer"
  systemctl --user daemon-reload >/dev/null 2>&1
  rm -f "$BIN" "$BIN.new"
  rm -rf "$DATA" "$CACHE"
  if [ -f "$ENVFILE" ] && grep -q '^SOLOIST_API_KEY=' "$ENVFILE"; then
    sed -i '/^SOLOIST_API_KEY=/d' "$ENVFILE"
  fi
  say "removed (service, update timer, program, saved sign-in, key line in pi/.env)"
}

cmd_run() {
  key=$(setting SOLOIST_API_KEY '')
  [ -n "$key" ] || { say "no SOLOIST_API_KEY in pi/.env"; exit 1; }
  [ -x "$BIN" ] || { say "not installed (./hub soloist setup)"; exit 1; }
  # The WebSocket has no password, so it only listens on this machine.
  exec "$BIN" --device-name "$(setting SOLOIST_NAME 'Home Hub')" --api-key "$key" \
    --ws "127.0.0.1:$(setting SOLOIST_WS_PORT 8099)" --data-dir "$DATA" --cache-dir "$CACHE" --cache-size 500
}

case "${1:-status}" in
  setup) cmd_setup ;;
  update) cmd_update ;;
  status) cmd_status ;;
  remove) cmd_remove ;;
  run) cmd_run ;;
  *) echo "Usage: ./hub soloist setup|status|update|remove"; exit 2 ;;
esac
