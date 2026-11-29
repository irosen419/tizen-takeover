# Wall sync: the plant wall hears the Pi's music

The plant wall's sound moods normally listen with the WLED board's own mic, which lags and reacts to voices and barking. With **wall sync** on, the Pi sends the board the music it is already playing, as WLED "audio sync" packets, and the board's sound effects follow the song instead. The board still picks the effect, colours and brightness; only its "ears" move to the Pi.

Off by default. Nothing changes on the wall until both halves are on: the board set to **Receive** (once, in the WLED page) and `./hub lights wall on` on the Pi.

## How it works

- The music lights engine (`pi/lights/engine.js`, user unit `music-lights`) already hears the Pi's sound with `pw-record`. While wall sync is on it listens even when the lamp and bars are off.
- `pi/lights/wledsync.js` turns each 20 ms of sound into one WLED audio sync v2 packet (44 bytes, header `00002`): loudness, a bass-hit flag, 16 frequency bands on WLED's own split, the strongest frequency. A small auto gain keeps quiet songs lively without boosting hiss.
- **Safe defaults:** packets go out only while there is music (plus one second so the effects settle), at most 50 a second, on UDP port 11988, to one address: the board in `WLED_URL` (already in `pi/.env` for Moods). The address is checked to be a home network one and is never logged. `LIGHTS_DELAY_MS` delays the packets the same as the lamp and bars, to line up with the Bluetooth speaker.
- Optional `.env` settings: `WLED_SYNC_TO=multicast` sends to WLED's LAN group `239.0.0.1` instead of straight to the board (only if the board misses the direct packets); `WLED_SYNC_PORT` if the board's port was changed.
- While wall sync is on, the Pi listens all the time (about 1-2% of one core). Unchecked on the Pi: a listener can keep PipeWire from letting the Bluetooth speaker go idle, so the speaker may not sleep on its own. Turn wall sync off when it is not wanted.
- When wall sync goes off, the engine stops or the Pi's sound drops, two silent packets go out so the effects settle rather than holding the last loud moment. The first packet after a start carries counter 0, which WLED always accepts (it drops counters that go backwards, as after a restart).
- The MagWLED board is ESP32-family (as far as I know), which hears packets sent straight to it; an ESP8266 board would need `WLED_SYNC_TO=multicast`.
- When the Pi is not sending (no music, wall sync off, or the engine stopped), a board in Receive mode has no sound to react to, so its sound moods sit still. Other moods are not affected.

## Turn it on and off

```
./hub lights wall on
./hub lights wall off
./hub lights
```

Mailbox: `lights.set {"wall": true}` (or `false`); `lights.status` ends with the wall sync line. `node pi/lights/engine.js --check` says where it sends (never the address).

What `./hub lights` says: `Wall sync: on, sending the music to the plant wall.`, `on, waiting for music.`, `on, cannot hear the Pi's sound right now.`, `on, but the plant wall is not set up (WLED_URL in pi/.env).`, `on, but the engine is not running.`, or `off (the plant wall listens with its own mic).`

## The board: set it to Receive (Ian, once)

In a browser, open the plant wall's WLED page (the usual address), then:

1. Tap **Config** (the gear).
2. Tap **Usermods**.
3. Find **AudioReactive**. Make sure **Enabled** is ticked.
4. Under **Sync**: **Port** `11988`, **Mode** `Receive`.
5. Tap **Save**. The board may restart (the wall goes dark for a few seconds, then comes back on its usual preset).
6. Check: tap **Info** (the "i"). The sound line should mention UDP sound sync / receive.

Undo: the same place, **Mode** `Off`, **Save**. The wall listens with its mic again.

## The log

Engine (`journalctl --user -u music-lights`): `music lights: wall sync on`, `music lights: wall sync off`, `music lights: wall sync knows where the plant wall is`, `music lights: wall sync cannot find the plant wall (WLED_URL)`, `music lights: wall sync refused, WLED_URL is not a home network address`, `music lights: wall sync on, but the plant wall is not set up (WLED_URL)`. Hub: `music lights: wall sync switched on` / `off`. Never an address or a song.

## Tests

`node pi/wledsync-test.js`: the packet byte by byte, tones landing in the right bands, silence sending nothing, the 1 second tail, the rate limit, the address checks, the setting, `./hub` and mailbox words, and real UDP packets caught by a fake WLED listener on 127.0.0.1. No board or sound card needed.
