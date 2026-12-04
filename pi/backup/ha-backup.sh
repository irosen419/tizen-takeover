#!/bin/sh
# Nightly Home Assistant backup to Cloudflare R2 (bucket home-hub-ha-backups).
# Runs on the Pi host from the systemd user timer ha-backup.timer (3:30 AM
# Central). See pi/backup/README.md for setup, restore and the restore test.
#
#   pi/backup/ha-backup.sh             make one backup now, upload it, prune old ones
#   pi/backup/ha-backup.sh --dry-run   make and encrypt it, upload nothing (counts and size only)
#   pi/backup/ha-backup.sh --list      the backups in R2 (dates and sizes)
#   pi/backup/ha-backup.sh --setup-key make the encryption key (Ian, in his own terminal, once)
#   pi/backup/ha-backup.sh --verify    download the newest, decrypt it with the key Ian pastes,
#                                      check it (Ian, in his own terminal; extracts nothing)
#
# What goes in: the HA config folder (no history database, logs, tts cache,
# deps or HA's own backups), the hub's pi/data (no photos) and pi/.env.
# The tarball is encrypted with age to the PUBLIC key in pi/.env
# (HH_HA_BACKUPS_AGE_RECIPIENT); the private key lives only in Ian's password
# manager, so this Pi cannot read its own backups.
#
# Settings (environment, else pi/.env):
#   HH_HA_BACKUPS_AGE_RECIPIENT  the age public key (age1...)
#   HH_HA_BACKUPS_S3_URL, HH_HA_BACKUPS_KEY, HH_HA_BACKUPS_SECRET_KEY  (pi/habackup.js)
#   HA_BACKUP_HA_DIR    HA config folder (default ~/homeassistant/config)
#   HA_BACKUP_DATA_DIR  hub data folder (default pi/data)
#   HA_BACKUP_TAR       auto (default), host or docker: who reads the files.
#                       auto uses docker when some files are root-owned
#   HA_BACKUP_COPY_DIR  optional folder (a USB drive) that also keeps the newest copy
#
# Prints counts and sizes only: never a key, a file name or a path's contents.
set -u
set -f # the --exclude patterns below must reach tar unexpanded

BIN=$(cd "$(dirname "$0")" && pwd)
PI=$(cd "$BIN/.." && pwd)
ENVF="${HA_BACKUP_ENV_FILE:-$PI/.env}" # tests point this elsewhere
MODE="${1:-}"

say() { echo "ha-backup: $*"; }
envval() { # value of $1 from the environment, else from pi/.env
  eval "v=\${$1:-}"
  if [ -z "$v" ] && [ -r "$ENVF" ]; then
    v=$(sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1[[:space:]]*=[[:space:]]*//p" "$ENVF" | tail -n 1 | tr -d "\"' \r")
  fi
  printf '%s' "$v"
}
node_run() { # node pi/habackup.js ..., with the host's node, else node:22-alpine in Docker
  if command -v node >/dev/null 2>&1; then
    node "$PI/habackup.js" "$@"
  else
    # The state file and any file argument live under $HOME or the temp folder: mount both.
    docker run --rm --user "$(id -u):$(id -g)" -e HOME="$HOME" -e HA_BACKUP_STATE="${HA_BACKUP_STATE:-}" \
      -v "$PI:$PI:ro" -v "$HOME:$HOME" -v "${TMPDIR:-/tmp}:${TMPDIR:-/tmp}" -v "${XDG_RUNTIME_DIR:-/tmp}:${XDG_RUNTIME_DIR:-/tmp}" \
      -w "$PI" node:22-alpine node "$PI/habackup.js" "$@"
  fi
}
fail() { say "$1"; node_run fail "$1" >/dev/null 2>&1; exit 1; }

case "$MODE" in
  --list) node_run list; exit $? ;;
  --setup-key)
    [ -t 1 ] && [ -t 0 ] || { say "run this yourself in a terminal: it shows the private key once"; exit 1; }
    command -v age-keygen >/dev/null 2>&1 || { say "age is not installed (sudo apt install -y age)"; exit 1; }
    if [ -n "$(envval HH_HA_BACKUPS_AGE_RECIPIENT)" ] && [ "${2:-}" != "--force" ]; then
      say "a key is already set up. A new key cannot open older backups; to replace it anyway: --setup-key --force"
      exit 1
    fi
    KEY=$(age-keygen 2>/dev/null) || { say "age-keygen failed"; exit 1; }
    PUB=$(printf '%s\n' "$KEY" | age-keygen -y 2>/dev/null)
    case "$PUB" in age1*) ;; *) say "could not read the public key"; exit 1 ;; esac
    if grep -q '^HH_HA_BACKUPS_AGE_RECIPIENT=' "$ENVF" 2>/dev/null; then
      sed -i "s|^HH_HA_BACKUPS_AGE_RECIPIENT=.*|HH_HA_BACKUPS_AGE_RECIPIENT=$PUB|" "$ENVF"
    else
      printf '\nHH_HA_BACKUPS_AGE_RECIPIENT=%s\n' "$PUB" >> "$ENVF"
    fi
    # Only show the private key once the public one is really saved.
    if [ "$(sed -n 's/^HH_HA_BACKUPS_AGE_RECIPIENT=//p' "$ENVF" 2>/dev/null | tail -n 1 | tr -d "\"' \r")" != "$PUB" ]; then
      KEY=""; say "could not save the public key in pi/.env (is it writable?); nothing was shown, nothing changed"; exit 1
    fi
    echo
    echo "Save the line that starts with AGE-SECRET-KEY in your password manager NOW"
    echo "(as \"Home Hub HA backup key\"). It is not saved on the Pi, and without it"
    echo "no backup can ever be opened:"
    echo
    printf '%s\n' "$KEY" | grep '^AGE-SECRET-KEY'
    echo
    echo "The public key went into pi/.env. Clear the screen when done: clear"
    KEY=""
    exit 0 ;;
  --verify)
    [ -t 0 ] || { say "run this yourself in a terminal: it asks for the private key"; exit 1; }
    command -v age >/dev/null 2>&1 || { say "age is not installed (sudo apt install -y age)"; exit 1; }
    W=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/ha-verify.XXXXXX") || exit 1
    chmod 700 "$W"
    trap 'rm -rf "$W"' EXIT
    trap 'exit 1' INT TERM
    node_run fetch "${2:-latest}" "$W/b.age" || exit 1
    printf 'Paste the AGE-SECRET-KEY line, then Enter (it is not shown): '
    stty -echo 2>/dev/null; IFS= read -r K; stty echo 2>/dev/null; echo
    ( umask 077; printf '%s\n' "$K" > "$W/k" ); K=""
    if ! age -d -i "$W/k" "$W/b.age" > "$W/b.tgz" 2>/dev/null; then rm -f "$W/k"; say "could not decrypt (wrong key?)"; exit 1; fi
    rm -f "$W/k"
    tar -tzf "$W/b.tgz" > "$W/list" 2>/dev/null || { say "the archive is damaged"; exit 1; }
    n=$(wc -l < "$W/list" | tr -d ' ')
    ok=1
    for need in ha-config/configuration.yaml ha-config/.storage/core.config_entries; do
      grep -qx "\(\./\)\{0,1\}$need" "$W/list" || ok=0
    done
    st=$(grep -c '^\(\./\)\{0,1\}ha-config/\.storage/' "$W/list")
    [ "$ok" = 1 ] && say "verified: decrypts, $n entries, $st in .storage, configuration and integrations present" \
                  || { say "decrypts ($n entries) but HA's configuration or integrations file is missing"; exit 1; }
    exit 0 ;;
  ''|--dry-run) ;;
  *) say "unknown option (see the top of this file)"; exit 2 ;;
esac

# ---------- make one backup ----------
REC=$(envval HH_HA_BACKUPS_AGE_RECIPIENT)
case "$REC" in age1*) ;; *) fail "no age public key yet (HH_HA_BACKUPS_AGE_RECIPIENT; run --setup-key)" ;; esac
command -v age >/dev/null 2>&1 || fail "age is not installed (sudo apt install -y age)"
HA_DIR="${HA_BACKUP_HA_DIR:-$HOME/homeassistant/config}"
DATA="${HA_BACKUP_DATA_DIR:-$PI/data}"
[ -f "$HA_DIR/configuration.yaml" ] || fail "the Home Assistant config folder was not found"
HOW_SET="${HA_BACKUP_TAR:-auto}"

# A missed run fires right at boot (Persistent=true), and a user unit cannot
# wait for the system's network, clock or Docker. Wait here, up to 5 minutes.
i=0
while [ "$i" -lt 30 ]; do
  ready=1
  if command -v timedatectl >/dev/null 2>&1 && [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = no ]; then ready=0; fi
  if [ "$HOW_SET" != host ] && ! docker inspect homeassistant >/dev/null 2>&1; then ready=0; fi
  [ "$ready" = 1 ] && break
  [ -n "${HA_BACKUP_NO_WAIT:-}" ] && break
  i=$((i + 1)); sleep 10
done
[ "$ready" = 1 ] || [ -n "${HA_BACKUP_NO_WAIT:-}" ] || fail "the clock or Docker was not ready after 5 minutes"

DATE=$(TZ=America/Chicago date +%Y-%m-%d)
W=$(mktemp -d "${TMPDIR:-/tmp}/ha-backup.XXXXXX") || fail "no temp folder"
chmod 700 "$W"
trap 'rm -rf "$W"' EXIT
trap 'exit 1' INT TERM
OUT="$W/ha-$DATE.tar.gz.age"

# One run at a time.
LOCK="${XDG_RUNTIME_DIR:-/tmp}/ha-backup.lock"
[ -n "$(find "$LOCK" -maxdepth 0 -mmin +180 2>/dev/null)" ] && rmdir "$LOCK" 2>/dev/null
mkdir "$LOCK" 2>/dev/null || { say "another backup is running"; exit 0; }
trap 'rm -rf "$W" "$LOCK"' EXIT

# Who reads the files: the host's tar, or (when HA left root-owned files,
# which this user cannot read) tar inside HA's own image, read-only, no network.
HOW="${HA_BACKUP_TAR:-auto}"
if [ "$HOW" = auto ]; then
  HOW=host
  if [ -n "$(find "$HA_DIR" "$DATA" ! -readable -print -quit 2>/dev/null)" ] || { [ -e "$ENVF" ] && [ ! -r "$ENVF" ]; }; then HOW=docker; fi
fi
EXCL="--exclude=ha-config/home-assistant_v2.db* --exclude=ha-config/*.log --exclude=ha-config/*.log.* --exclude=ha-config/tts --exclude=ha-config/backups --exclude=ha-config/deps --exclude=*/__pycache__ --exclude=hub-data/photos"
make_tar() {
  if [ "$HOW" = docker ]; then
    IMG=$(docker inspect -f '{{.Config.Image}}' homeassistant 2>/dev/null)
    [ -n "$IMG" ] || return 9
    ENVMOUNT=""
    [ -f "$ENVF" ] && ENVMOUNT="-v $ENVF:/b/hub-env/.env:ro"
    # shellcheck disable=SC2086
    docker run --rm --network none --entrypoint tar \
      -v "$HA_DIR:/b/ha-config:ro" -v "$DATA:/b/hub-data:ro" $ENVMOUNT \
      "$IMG" -czf - $EXCL -C /b ha-config hub-data $( [ -n "$ENVMOUNT" ] && echo hub-env ) 2>/dev/null
  else
    S="$W/src"; mkdir -p "$S/hub-env"
    ln -s "$HA_DIR" "$S/ha-config"; ln -s "$DATA" "$S/hub-data"
    [ -f "$ENVF" ] && ln -s "$ENVF" "$S/hub-env/.env"
    # -h follows the three links above (and only those: HA has no symlinks of its own to speak of)
    # shellcheck disable=SC2086
    tar -czhf - $EXCL -C "$S" ha-config hub-data hub-env 2>/dev/null
  fi
}

# tar | tee (a fifo that lists the entries) | age. No pipefail in sh, so each
# side writes its own exit code.
mkfifo "$W/fifo" || fail "no fifo"
tar -tzf "$W/fifo" > "$W/list" 2>/dev/null &
LISTPID=$!
{ make_tar; echo $? > "$W/tar.rc"; } | tee "$W/fifo" | age -r "$REC" -o "$OUT"
AGE_RC=$?
wait "$LISTPID"; LIST_RC=$?
TAR_RC=$(cat "$W/tar.rc" 2>/dev/null || echo 9)

[ "$AGE_RC" = 0 ] || fail "encryption failed"
# GNU tar answers 1 when a file changed while it was read: the copy is still usable.
case "$TAR_RC" in
  0) ;;
  1) [ "$HOW" = host ] || fail "tar failed (docker)" # busybox: 1 means any error
     say "note: a file changed while it was copied" ;;
  9) fail "tar via docker: the homeassistant container was not found" ;;
  *) fail "tar failed ($HOW)" ;;
esac
[ "$LIST_RC" = 0 ] || fail "the archive did not read back"
N=$(wc -l < "$W/list" | tr -d ' ')
grep -qx '\(\./\)\{0,1\}ha-config/configuration.yaml' "$W/list" || fail "HA's configuration.yaml is not in the archive"
grep -q '^\(\./\)\{0,1\}ha-config/\.storage/' "$W/list" || fail "HA's .storage folder is not in the archive"
BYTES=$(wc -c < "$OUT" | tr -d ' ')
say "$N entries, $(( (BYTES + 1048575) / 1048576 )) MB encrypted ($HOW tar)"

if [ "$MODE" = --dry-run ]; then
  # HA_BACKUP_DRY_OUT (tests): keep the encrypted file there.
  [ -n "${HA_BACKUP_DRY_OUT:-}" ] && cp "$OUT" "$HA_BACKUP_DRY_OUT"
  say "dry run: nothing uploaded"; exit 0
fi

if [ -n "${HA_BACKUP_COPY_DIR:-}" ]; then
  if [ -d "$HA_BACKUP_COPY_DIR" ] && cp "$OUT" "$HA_BACKUP_COPY_DIR/.part" && mv "$HA_BACKUP_COPY_DIR/.part" "$HA_BACKUP_COPY_DIR/ha-latest.tar.gz.age"; then
    say "copied to the extra folder"
  else
    say "could not copy to the extra folder"
  fi
fi

if ! node_run upload "$OUT" "$DATE"; then
  say "trying the upload again in 2 minutes"
  sleep 120
  node_run upload "$OUT" "$DATE" || exit 1
fi
exit 0
