#!/usr/bin/env python3
"""Weekly health check: the nightly Home Assistant backup (pi/backup/).

Reads the state file pi/habackup.js writes after each run. Prints one JSON
object: the last good backup's age and size, and whether the timer is on.
Warns when the newest good backup is older than 36 hours, bad after 72.
Never prints a key, a path or an address. Read only.
"""
import json, os, subprocess, sys
from datetime import datetime, timezone

state_file = os.environ.get('HA_BACKUP_STATE') or os.path.join(
    os.environ.get('XDG_STATE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'state'),
    'home-hub', 'ha-backup.json')

def timer_on():
    try:
        r = subprocess.run(['systemctl', '--user', 'is-enabled', 'ha-backup.timer'],
                           capture_output=True, text=True, timeout=10)
        return r.stdout.strip() == 'enabled'
    except Exception:
        return False

def main():
    on = timer_on()
    try:
        with open(state_file) as f:
            s = json.load(f)
    except Exception:
        s = {}
    data = {'timerOn': on}
    flags = []
    last = s.get('lastOkAt')
    if not last:
        if on:
            flags.append({'level': 'warn', 'area': 'ha-backup', 'text': 'The nightly HA backup is on but has not finished once'})
        print(json.dumps({'status': 'warn' if on else 'ok',
                          'summary': 'No HA backup yet' + ('' if on else ' (timer not set up)'),
                          'data': data, 'flags': flags}))
        return
    try:
        age_h = (datetime.now(timezone.utc) - datetime.fromisoformat(last.replace('Z', '+00:00'))).total_seconds() / 3600
    except Exception:
        age_h = None
    data.update({'lastOkAt': last, 'hoursAgo': None if age_h is None else round(age_h, 1),
                 'sizeMB': round((s.get('lastBytes') or 0) / 1048576, 1), 'kept': s.get('kept')})
    if s.get('lastFailAt') and s.get('lastFailAt') > last:
        data['lastFailAt'] = s.get('lastFailAt')
    status = 'ok'
    if age_h is None or age_h > 72:
        status = 'bad'
        flags.append({'level': 'bad', 'area': 'ha-backup', 'text': 'The newest HA backup is more than 3 days old'})
    elif age_h > 36:
        status = 'warn'
        flags.append({'level': 'warn', 'area': 'ha-backup', 'text': 'The newest HA backup is more than 36 hours old'})
    if not on:
        status = 'warn' if status == 'ok' else status
        flags.append({'level': 'warn', 'area': 'ha-backup', 'text': 'The nightly HA backup timer is off'})
    summary = 'Last HA backup %s h ago, %s MB, %s kept in R2' % (data['hoursAgo'], data['sizeMB'], data['kept'])
    print(json.dumps({'status': status, 'summary': summary, 'data': data, 'flags': flags}))

if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # never crash the report
        print(json.dumps({'status': 'warn', 'summary': 'ha-backup check failed: ' + type(e).__name__}))
        sys.exit(0)
