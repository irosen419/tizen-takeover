/*
 * The room readout (sync PR A): one answer to "what does the hub want, what
 * did it last see, who holds each device, and do they match?" Read only:
 * it changes nothing and sends nothing to any device.
 *
 *   GET /api/room/now      the readout (control API, token)
 *   ./hub room             the same as lines
 *   mailbox room.status    the same
 *   sensor.room_sync       Home Assistant (dev/room-ha.js writes its package)
 *
 * Devices, in order:
 *   wall     the plant wall        (moods/controller.js roomView, Ambience's wall read)
 *   lamps    the lamp and bars     (lights/store.js roomView, the engine's report)
 *   bulbs    the room bulbs/plugs  (ambience.js roomView: Home Assistant's lights)
 *   speaker  the Pi's speaker      (POST /api/speaker reports in server.js)
 *   spotify  Spotify on Home Hub   (soloistws.js state)
 *
 * Each device: { id, name, wanted: { what, by, at } | null, seen: { what, at } | null,
 * holder: 'hub' | 'outside', match: true | false | null, note? }. Times are epoch
 * ms (or null when not known); match null means there is nothing to compare.
 * match false means the hub's own idea of a device it owns disagrees with what
 * was seen (a sync problem; the plant wall's watcher lets go of it within
 * seconds, then shows holder outside, "changed outside the hub"):
 * the plant wall, the lamp and bars, the speaker, Spotify. Room
 * bulbs never differ: Home Assistant owns them, so a change there since the
 * hub's scene is normal (holder outside, match null, a note).
 * Nothing here names a song, a speaker, an address or an entity id.
 *
 * build(src, nowMs) is pure; lines(readout, nowMs) is the text ./hub prints.
 * Node 14 or newer, no npm packages.
 */
'use strict';

const ORDER = ['wall', 'lamps', 'bulbs', 'speaker', 'spotify'];
const NAMES = { wall: 'Plant wall', lamps: 'Lamp and bars', bulbs: 'Room bulbs', speaker: 'Pi speaker', spotify: 'Spotify' };
// A speaker report older than this no longer says anything (the player repeats every 30 s).
const SPEAKER_QUIET_MS = 90 * 1000;

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null);
const pct255 = (b) => Math.round((Number(b) || 0) * 100 / 255);
const want = (what, by, at) => ({ what, by, at: num(at) });
const saw = (what, at) => ({ what, at: num(at) });

function device(id, d) {
  const out = { id, name: NAMES[id], wanted: d.wanted || null, seen: d.seen || null, holder: d.holder === 'hub' ? 'hub' : 'outside', match: typeof d.match === 'boolean' ? d.match : null };
  if (d.note) out.note = d.note;
  return out;
}

/* --- the plant wall: the Moods controller holds it --- */
// w: { configured, id, name, wall, fx, bri, since, stale, by, raw?, outside? }; seen: { reachable, on, bri, at } | null
function wallOf(w, seen) {
  if (!isObj(w) || !w.configured) return device('wall', { holder: 'outside', note: 'not set up' });
  const by = w.by === 'follow' ? 'Lights follow' : 'hub';
  let wanted = null;
  let kind = 'none';
  const at = typeof w.bri === 'number' ? ' at ' + w.bri + '%' : '';
  if (w.fx) { kind = 'held'; wanted = want('effect ' + (w.name || w.fx) + at, by, w.since); }
  else if (w.id && w.id !== 'off') { kind = 'held'; wanted = want('mood ' + (w.name || w.id) + at, 'hub', w.since); }
  else if (w.wall === 'sections') { kind = 'sections'; wanted = want('Wall sections', 'hub', w.since); }
  else if (w.wall === 'off') { kind = 'off'; wanted = want('Wall off', 'hub', w.since); }
  else if (w.raw) { kind = 'raw'; wanted = want('a Vibes wall look', 'hub', w.since); }
  else if (w.outside) kind = 'outside';
  let s = null;
  let reach = false;
  if (isObj(seen)) {
    reach = seen.reachable === true;
    s = saw(!reach ? 'not answering' : seen.on ? 'on at ' + pct255(seen.bri) + '%' : 'off', seen.at);
  }
  let holder = 'outside';
  let match = null;
  if (kind === 'held') { holder = w.stale ? 'outside' : 'hub'; if (reach) match = !w.stale; }
  // Wall sections stays the hub's (Lights follow counts the wall taken) even when seen off.
  else if (kind === 'sections') { holder = 'hub'; if (reach) match = seen.on === true; }
  else if (kind === 'off') { holder = reach && seen.on ? 'outside' : 'hub'; if (reach) match = seen.on === false; }
  // A Vibes look: the watcher (moods) compares it and lets go when it differs; nothing to compare here.
  else if (kind === 'raw') holder = 'hub';
  const out = { wanted, seen: s, holder, match };
  if (kind === 'outside') out.note = 'changed outside the hub; the hub let go';
  else if (kind === 'none') out.note = 'no mood on: the wall as it was before moods';
  else if (w.stale) out.note = 'changed outside the hub since';
  return device('wall', out);
}

/* --- the lamp and bars: music lights (store and engine) hold them --- */
// l: { on, look, lookName, lookBy, by, at, offReason, gaveWay, follow, followPaused, engine: { running, state, look, at } }
const OFF_WORDS = { you: 'switched off', quiet: 'off after the quiet minutes', 'gave-way': 'set another way', look: 'a preset was picked', speaker: 'the speaker went away' };
function lampsOf(l) {
  if (!isObj(l)) return device('lamps', { holder: 'outside', note: 'not known' });
  const e = isObj(l.engine) ? l.engine : { running: false };
  let wanted = null;
  if (l.on) wanted = want('music lights on', l.by || 'hub', l.at);
  else if (l.look) wanted = want((l.lookBy === 'mood' ? 'mood look ' : 'preset ') + (l.lookName || l.look), l.lookBy === 'mood' ? 'mood' : (l.by || 'hub'), l.at);
  let s;
  if (e.running) {
    const st = e.state || 'off';
    s = saw('engine ' + (st === 'off' ? 'idle' : st) + (e.look ? ', painting ' + (e.look === l.look && l.lookName ? l.lookName : e.look) : ''), e.at);
  } else {
    s = saw('engine not reporting', e.at);
  }
  // A report from before the switch on (or the pick) says nothing yet: about a second.
  const since = l.on ? num(l.onAt) : num(l.lookAt);
  const early = !!e.running && !!since && num(e.at) !== null && e.at < since;
  let match = null;
  if (l.on) match = early ? null : !!e.running && e.state !== 'off';
  else if (l.look) match = early ? null : !!e.running && e.look === l.look;
  const out = { wanted, seen: s, holder: l.on || l.look ? 'hub' : 'outside', match };
  if (!l.on && !l.look && l.offReason) {
    const who = (l.gaveWay || []).filter((k) => k === 'lamp' || k === 'bars');
    out.note = 'music lights off: ' + (l.offReason === 'gave-way' && who.length ? who.join(' and ') + ' set another way' : OFF_WORDS[l.offReason] || l.offReason);
  }
  // Lights follow: paused after the lights were set another way (until switched on again).
  if (l.follow === true && l.followPaused === true) out.note = (out.note ? out.note + '; ' : '') + 'Lights follow paused';
  return device('lamps', out);
}

/* --- the room bulbs and plugs: Home Assistant holds them; the hub is a remote --- */
// b: { configured, problem, lights: [{ name, on, pct, reachable }], active, activeName, last: { scene, name, result, at }, seenAt }
function bulbsOf(b) {
  if (!isObj(b) || !b.configured) return device('bulbs', { holder: 'outside', note: 'not set up' });
  const ls = Array.isArray(b.lights) ? b.lights : [];
  if (!ls.length) return device('bulbs', { holder: 'outside', note: 'no lights listed' });
  const answering = ls.filter((x) => x.reachable);
  const on = answering.filter((x) => x.on);
  const seenWhat = b.problem ? 'Home Assistant not answering (' + b.problem + ')' : on.length + ' of ' + ls.length + ' on' + (answering.length < ls.length ? ', ' + (ls.length - answering.length) + ' not answering' : '');
  const last = isObj(b.last) ? b.last : null;
  const wanted = last && last.scene && last.result !== 'failed' ? want('scene ' + (last.name || last.scene), 'hub', last.at) : null;
  // Home Assistant owns the bulbs and the hub is only a remote: a change made
  // there since the scene is normal, not a difference (match null, a note).
  const out = { wanted, seen: saw(seenWhat, b.seenAt), holder: b.active ? 'hub' : 'outside', match: wanted && !b.problem && b.active ? true : null };
  if (wanted && !b.active) out.note = 'changed outside the hub since the scene';
  return device('bulbs', out);
}

/* --- the Pi's Bluetooth speaker: the hub holds it --- */
// p: { heard, gone, goneAt, at }
function speakerOf(p, nowMs) {
  const x = isObj(p) ? p : {};
  let seen;
  let match = null;
  if (!x.heard) seen = saw('no report since the hub started', null);
  else if (x.gone) { seen = saw('disconnected', x.goneAt); match = false; }
  else if (num(x.at) && nowMs - x.at > SPEAKER_QUIET_MS) seen = saw('no recent report', x.at);
  else { seen = saw('connected', x.at); match = true; }
  return device('speaker', { wanted: want('connected', 'hub', null), seen, holder: 'hub', match });
}

/* --- Spotify: the Spotify app drives it; the hub only pauses it when the speaker goes --- */
// s: { connected, active, status, at }; speakerGone, goneAt
function spotifyOf(s, speaker) {
  const x = isObj(s) ? s : {};
  const sp = isObj(speaker) ? speaker : {};
  const sounding = x.active && (x.status === 'playing' || x.status === 'buffering');
  const wanted = sp.gone ? want('paused (speaker away)', 'speaker', sp.goneAt) : null;
  const seen = saw(!x.connected ? 'Soloist not connected' : x.active ? (x.status || 'idle') + ' on Home Hub' : 'not on Home Hub', x.at);
  return device('spotify', { wanted, seen, holder: x.connected && x.active ? 'hub' : 'outside', match: wanted ? !sounding : null });
}

function build(src, nowMs) {
  const s = isObj(src) ? src : {};
  const t = num(nowMs) || Date.now();
  const list = [
    wallOf(s.wall, s.wallSeen),
    lampsOf(s.lamps),
    bulbsOf(s.bulbs),
    speakerOf(s.speaker, t),
    spotifyOf(s.spotify, s.speaker)
  ];
  const out = { ok: true, at: t, mismatches: list.filter((d) => d.match === false).length, order: ORDER.slice() };
  list.forEach((d) => { out[d.id] = d; });
  out.line = headLine(out);
  return out;
}

/* --- text --- */

function ago(at, nowMs) {
  if (!num(at)) return '';
  const s = Math.max(0, Math.round((nowMs - at) / 1000));
  if (s < 60) return s + ' s ago';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 48) return h + ' h ago';
  return Math.round(h / 24) + ' days ago';
}

function headLine(r) {
  const n = r.mismatches;
  return 'Room: ' + (n ? n + ' of ' + ORDER.length + ' differ from what the hub wants.' : 'nothing differs from what the hub wants.');
}

const MATCH_WORDS = { true: 'matches', false: 'DIFFERS', null: 'nothing to compare' };

// One line per device, after the head line.
function lines(r, nowMs) {
  if (!isObj(r) || !Array.isArray(r.order)) return ['Room: the server does not know this yet (update the Pi).'];
  const t = num(nowMs) || r.at || Date.now();
  const when = (at) => { const a = ago(at, t); return a ? ' (' + a + ')' : ''; };
  const out = [r.line || headLine(r)];
  r.order.forEach((id) => {
    const d = r[id];
    if (!isObj(d)) return;
    const w = d.wanted ? 'wants ' + d.wanted.what + ', asked by ' + d.wanted.by + when(d.wanted.at) : 'wants nothing';
    const s = d.seen ? 'sees ' + d.seen.what + when(d.seen.at) : 'sees nothing yet';
    out.push(d.name + ': ' + w + '; ' + s + '; ' + (d.holder === 'hub' ? 'held by the hub' : 'held outside the hub') + '; ' + MATCH_WORDS[String(d.match)] + (d.note ? ' (' + d.note + ')' : '') + '.');
  });
  return out;
}

module.exports = { ORDER, NAMES, SPEAKER_QUIET_MS, build, lines, ago };
