#!/bin/sh
# Spotify Soloist on the Pi: Spotify's own Spotify Connect player, so the Pi
# is a speaker in the Spotify app and the music lights hear the real music.
# It runs in a small Docker container (Dockerfile here, image home-hub-soloist)
# because Soloist needs glibc 2.38 and the Pi's Debian 12 has 2.36. The
# program, sign-in and cache stay in your home folder and are mounted in; the
# container shares the Pi's network (Spotify Connect is found on the Wi-Fi)
# and its PipeWire/PulseAudio sockets. A systemd user unit starts it. See
# pi/README.md, "Spotify on the Pi".
#
#   ./hub soloist setup     build the image, download Soloist, install the units, start it
#   ./hub soloist status    running or not, version, key present, next update
#   ./hub soloist update    get the newest build; swap it in if it is newer
#   ./hub soloist remove    undo setup: units, container, image, program, saved sign-in, key line
#   soloist.sh run          what the soloist user unit starts (docker run)
#   soloist.sh stop         what it runs after stopping (removes the container)
#
# The API key comes from the SOLOIST_API_KEY= line in pi/.env (made at
# developer.spotify.com/dashboard/soloist). It is never printed, and docker
# gets it as an environment variable by name only; Soloist itself takes it
# as --api-key, so (as before) it is in that process's arguments.
#
# Settings (environment, else a line in pi/.env, all optional):
#   SOLOIST_NAME      the speaker name in the Spotify app (default Home Hub)
#   SOLOIST_WS_PORT   the local WebSocket port, 127.0.0.1 only (default 8099)
#   SOLOIST_VOLUME    Soloist's own volume when it starts, 0-100 (default
#                     100: full, so the Spotify app's slider and the
#                     speaker set the level; Soloist's own default, 40,
#                     made Spotify much quieter than the storm sounds)
#   SOLOIST_AUDIO     auto (default: PipeWire, else PulseAudio) or pulse
#                     (PulseAudio only, if PipeWire output fails)
# For tests: SOLOIST_HOME (default $HOME), SOLOIST_ENV (default pi/.env),
# SOLOIST_ARCH (default uname -m), SOLOIST_BASE_URL (Spotify's build server),
# SOLOIST_IMAGE (default home-hub-soloist), XDG_RUNTIME_DIR.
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
IMAGE="${SOLOIST_IMAGE:-home-hub-soloist}"
NAME=soloist
INSIDE=/opt/soloist/soloist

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

# Docker reachable by this user (the hub's own docker compose needs the same).
docker_ok() {
  docker info >/dev/null 2>&1 ||
    { say "Docker is not reachable for $(id -un) (is it running? is $(id -un) in the docker group?)" >&2; return 1; }
}

# Builds the image when it is missing (or always with $1 = again).
image() {
  if [ "${1:-}" != again ] && docker image inspect "$IMAGE" >/dev/null 2>&1; then return 0; fi
  docker build --quiet --tag "$IMAGE" "$HERE" >/dev/null ||
    { say "could not build the $IMAGE image (docker build $HERE)" >&2; return 1; }
}

# Runs the program $1 inside the image, the rest are its arguments.
inside() {
  prog=$1; shift
  docker run --rm --volume "$prog:$INSIDE:ro" "$IMAGE" "$INSIDE" "$@"
}

# The first line of soloist --version (run in the image), or nothing.
version_of() { [ -f "$1" ] && inside "$1" --version 2>/dev/null | head -n 1; }

# The libraries the program wants that the image lacks, one line, or nothing.
missing_libs() {
  docker run --rm --volume "$1:$INSIDE:ro" "$IMAGE" ldd "$INSIDE" 2>/dev/null |
    sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p' | tr '\n' ' ' | sed 's/ *$//'
}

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
  if [ -z "$(version_of "$prog")" ]; then
    libs=$(missing_libs "$prog")
    if [ -n "$libs" ]; then say "the downloaded program needs libraries the image lacks: $libs" >&2
    else say "the downloaded program does not run in the $IMAGE image" >&2; fi
    return 1
  fi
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
  docker_ok || return 1
  say "building the $IMAGE image (Debian trixie, a minute or two the first time)"
  image again || return 1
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
  # rebuilt each time (quick from Docker's cache) so Dockerfile changes land
  docker_ok && image again || return 1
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
  if [ ! -x "$BIN" ]; then say "not installed (./hub soloist setup)"
  elif ! docker image inspect "$IMAGE" >/dev/null 2>&1; then say "image $IMAGE missing (./hub soloist setup)"
  else say "$(version_of "$BIN")"; fi
  state=$(systemctl --user is-active soloist.service 2>/dev/null)
  box=$(docker inspect --format '{{.State.Status}}' "$NAME" 2>/dev/null)
  say "container ${box:-not running}"
  say "service ${state:-unknown}, speaker name $(setting SOLOIST_NAME 'Home Hub'), local port $(setting SOLOIST_WS_PORT 8099)"
  if has_key; then say "key: in pi/.env"; else say "key: missing (SOLOIST_API_KEY in pi/.env)"; fi
  next=$(systemctl --user list-timers soloist-update.timer --no-legend 2>/dev/null | head -n 1 | awk '{print $1, $2, $3}')
  say "next update check: ${next:-none (timer not installed)}"
}

cmd_remove() {
  systemctl --user disable --now soloist.service soloist-update.timer >/dev/null 2>&1
  rm -f "$UNITS/soloist.service" "$UNITS/soloist-update.service" "$UNITS/soloist-update.timer"
  systemctl --user daemon-reload >/dev/null 2>&1
  docker rm --force "$NAME" >/dev/null 2>&1
  docker image rm "$IMAGE" >/dev/null 2>&1
  rm -f "$BIN" "$BIN.new"
  rm -rf "$DATA" "$CACHE"
  if [ -f "$ENVFILE" ] && grep -q '^SOLOIST_API_KEY=' "$ENVFILE"; then
    sed -i '/^SOLOIST_API_KEY=/d' "$ENVFILE"
  fi
  say "removed (service, update timer, container, image, program, saved sign-in, key line in pi/.env)"
}

cmd_run() {
  key=$(setting SOLOIST_API_KEY '')
  [ -n "$key" ] || { say "no SOLOIST_API_KEY in pi/.env"; exit 1; }
  [ -x "$BIN" ] || { say "not installed (./hub soloist setup)"; exit 1; }
  image || exit 1
  # made here, so docker does not make them owned by root
  mkdir -p "$DATA" "$CACHE" || exit 1
  uid=$(id -u)
  rt="${XDG_RUNTIME_DIR:-/run/user/$uid}"
  # The whole runtime folder, not single sockets: a PipeWire restart makes
  # new sockets, which the container then still sees.
  [ -S "$rt/pipewire-0" ] || [ -S "$rt/pulse/native" ] ||
    { say "no PipeWire or PulseAudio socket in $rt yet"; exit 1; }
  set -- --volume "$rt:$rt" --env "XDG_RUNTIME_DIR=$rt"
  [ -S "$rt/pulse/native" ] && set -- "$@" --env "PULSE_SERVER=unix:$rt/pulse/native"
  if [ "$(setting SOLOIST_AUDIO auto)" = pulse ]; then
    [ -S "$rt/pulse/native" ] || { say "SOLOIST_AUDIO=pulse but no PulseAudio socket in $rt"; exit 1; }
    set -- "$@" --env PIPEWIRE_RUNTIME_DIR=/nonexistent
  fi
  [ -f /etc/machine-id ] && set -- "$@" --volume /etc/machine-id:/etc/machine-id:ro
  vol=$(setting SOLOIST_VOLUME 100)
  case "$vol" in ''|*[!0-9]*) vol=100 ;; esac
  [ "$vol" -le 100 ] || vol=100
  docker rm --force "$NAME" >/dev/null 2>&1
  # By name only: docker copies the value from here into the container.
  SOLOIST_API_KEY=$key
  export SOLOIST_API_KEY
  # Host network: Spotify Connect is found on the home Wi-Fi, and the
  # WebSocket (no password) still only listens on 127.0.0.1. systemd
  # restarts it (Restart=on-failure); exit code 10 (expired build) comes
  # through docker run as is.
  exec docker run --rm --init --name "$NAME" --network host --user "$uid:$(id -g)" \
    --env SOLOIST_API_KEY --env HOME=/tmp "$@" \
    --volume "$BIN:$INSIDE:ro" --volume "$DATA:/data" --volume "$CACHE:/cache" \
    "$IMAGE" sh -c 'exec "$0" --api-key "$SOLOIST_API_KEY" "$@"' "$INSIDE" \
    --device-name "$(setting SOLOIST_NAME 'Home Hub')" \
    --ws "127.0.0.1:$(setting SOLOIST_WS_PORT 8099)" --initial-volume "$vol" --data-dir /data --cache-dir /cache --cache-size 500
}

cmd_stop() { docker rm --force "$NAME" >/dev/null 2>&1; return 0; }

case "${1:-status}" in
  setup) cmd_setup ;;
  update) cmd_update ;;
  status) cmd_status ;;
  remove) cmd_remove ;;
  run) cmd_run ;;
  stop) cmd_stop ;;
  *) echo "Usage: ./hub soloist setup|status|update|remove"; exit 2 ;;
esac
