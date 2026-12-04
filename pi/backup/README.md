# Nightly Home Assistant backup

`ha-backup.sh` runs every night at 3:30 AM Central (systemd user timer
`ha-backup.timer`). It packs:

- the Home Assistant config folder (`~/homeassistant/config`): `configuration.yaml`,
  automations, scenes, `.storage/` (devices, logins, integrations), `custom_components/`,
  `secrets.yaml`. Left out: the history database (`home-assistant_v2.db*`, large and
  rebuildable), logs, the TTS cache, `deps/`, HA's own `backups/`;
- the hub's `pi/data` without `photos/` (pantry.db, guest PIN hash, prefs...);
- `pi/.env`.

The tarball is encrypted with [age](https://age-encryption.org) to a public key,
uploaded to the private R2 bucket `home-hub-ha-backups` as
`ha-YYYY-MM-DD.tar.gz.age`, and old ones are pruned: the newest 7, plus the newest
of each of the 4 weeks before them (about 5 weeks back). Files with other names
in the bucket are never touched. The private key is only in Ian's password manager:
the Pi cannot open its own backups, so a stolen SD card opens none of them.

Root-owned files that HA writes are read by running `tar` inside HA's own
image (read-only mounts, no network), so no sudo is needed. Output is counts and
sizes only. The weekly health report shows the last backup's age and size
(`pi/health/checks.d/ha-backup.py`; warn after 36 hours, bad after 72).

## Settings (pi/.env, never in the repo)

```
HH_HA_BACKUPS_S3_URL=...        # R2 S3 endpoint (may end with the bucket name)
HH_HA_BACKUPS_KEY=...           # R2 token limited to this bucket
HH_HA_BACKUPS_SECRET_KEY=...
HH_HA_BACKUPS_AGE_RECIPIENT=age1...   # written by --setup-key
```

Optional: `HA_BACKUP_COPY_DIR` (a USB drive folder that also keeps the newest copy).

## Set up (once)

1. Ian, in his own terminal on the Pi (installs age, makes the key, shows the
   private key once):

```
sudo apt install -y age && ~/code/tizen-takeover/pi/backup/ha-backup.sh --setup-key
```

   Save the `AGE-SECRET-KEY-...` line in the password manager, then `clear`.

2. A dry run (makes and encrypts, uploads nothing), then a real one:

```
cd ~/code/tizen-takeover/pi && backup/ha-backup.sh --dry-run && backup/ha-backup.sh && backup/ha-backup.sh --list
```

3. Turn the timer on (it runs while nobody is logged in only with linger,
   which the Pi's other user timers already need; `loginctl show-user $(id -un) -p Linger`
   should say `Linger=yes`):

```
mkdir -p ~/.config/systemd/user && cp ~/code/tizen-takeover/pi/backup/ha-backup.service ~/code/tizen-takeover/pi/backup/ha-backup.timer ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now ha-backup.timer && systemctl --user list-timers ha-backup.timer
```

Undo (the backups in R2 stay):

```
systemctl --user disable --now ha-backup.timer; rm -f ~/.config/systemd/user/ha-backup.service ~/.config/systemd/user/ha-backup.timer; systemctl --user daemon-reload
sudo apt remove -y age
sed -i '/^HH_HA_BACKUPS_AGE_RECIPIENT=/d' ~/code/tizen-takeover/pi/.env
```

## Check a backup (the restore test, no risk to the live HA)

Ian, in his own terminal; it downloads the newest backup into a private temp
folder, asks for the key (not shown, kept only in RAM-backed temp and deleted),
decrypts it and checks HA's files are there. Nothing is extracted:

```
~/code/tizen-takeover/pi/backup/ha-backup.sh --verify
```

(`--verify 2026-12-04` checks one date.) Do this after setup, once a quarter and
after any big HA change.

Fuller test, a throwaway HA on port 8124 from the backup (stop it after):

```
mkdir -p /tmp/ha-test && cd /tmp/ha-test && node ~/code/tizen-takeover/pi/habackup.js fetch latest b.age && age -d -i <(read -rsp 'Key: ' K; echo "$K") b.age | tar -xzf - && docker run --rm -d --name ha-restore-test -p 8124:8123 -v /tmp/ha-test/ha-config:/config ghcr.io/home-assistant/home-assistant:stable
```

Open `http://<Pi>:8124`, log in, check entities and automations, then:

```
docker stop ha-restore-test; sudo rm -rf /tmp/ha-test
```

(Its integrations may talk to real devices while it runs; keep it short.)

## Restore for real (new SD card, about 20 minutes)

1. Flash Raspberry Pi OS, install Docker, `git clone` the repo to `~/code/tizen-takeover`, `sudo apt install -y age nodejs`.
2. Put the three `HH_HA_BACKUPS_` R2 lines into a new `pi/.env` (from the password manager or Cloudflare).
3. Fetch and decrypt:

```
mkdir -p ~/restore && cd ~/restore && node ~/code/tizen-takeover/pi/habackup.js fetch latest b.age && age -d -i <(read -rsp 'Key: ' K; echo "$K") b.age | tar -xzf -
```

4. Put things back, then start HA and the hub:

```
mkdir -p ~/homeassistant && sudo cp -a ~/restore/ha-config ~/homeassistant/config && cp ~/restore/hub-env/.env ~/code/tizen-takeover/pi/.env && sudo cp -a ~/restore/hub-data/. ~/code/tizen-takeover/pi/data/ && rm -rf ~/restore
```

   Start HA with the same `docker run`/compose as before (config at `~/homeassistant/config`), then `hubup`.
