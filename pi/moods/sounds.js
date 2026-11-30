'use strict';
/*
 * Mood sounds (pi/moods/sounds.json): what the Pi's speaker plays with a mood
 * when it is started "with sound" (the right half of a split mood button).
 * A mood names one here with sound.play in moods.json.
 *
 *   sounds.json  { v: 1, prefix, sounds: [{ id, name, loop?, once?, hits? }] }
 *     prefix  the folder in the private mailbox bucket that holds the files
 *             (files/mood-sounds/); the player on the Pi copies each file
 *             once into its cache. Songs stay private: never a public bucket.
 *     loop    { file, volume }   played again and again while the mood is on
 *     once    { file, volume }   played one time (a song), then quiet; the
 *             lights stay on
 *     hits    { files, volume, cue?, every? }   short sounds over the loop:
 *             cue    an event name (thunder): one hit each time the mood's
 *                    own event fires, so the bulbs flash and the thunder
 *                    rolls in a moment later, as outside
 *             every  [min, max] seconds: a hit at random times instead, for
 *                    a mood without that event
 *     volume  0.05 to 1 (pw-play --volume)
 *   A sound has loop or once (not both); hits need loop.
 *
 *   load() -> { prefix, sounds }   (throws a plain reason)
 *   check(data) -> [] or one plain line per problem
 *   byId(data, id) -> the sound or null
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'sounds.json');
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FILE_RE = /^[a-z0-9][a-z0-9._-]{0,79}\.(ogg|wav|flac)$/;
const EVENT_RE = /^[a-z][a-z0-9-]{0,31}$/;

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const okVol = (v) => typeof v === 'number' && v >= 0.05 && v <= 1;

function checkPart(p, what, problems) {
  if (!isObj(p) || Object.keys(p).some((k) => ['file', 'volume'].indexOf(k) < 0)) { problems.push(what + ' holds only file and volume'); return; }
  if (typeof p.file !== 'string' || !FILE_RE.test(p.file)) problems.push(what + ' file must be a plain .ogg, .wav or .flac name');
  if (!okVol(p.volume)) problems.push(what + ' volume must be 0.05 to 1');
}

function check(data) {
  const problems = [];
  if (!isObj(data) || data.v !== 1) return ['sounds.json needs v 1'];
  if (typeof data.prefix !== 'string' || !/^[a-z0-9][a-z0-9/-]{0,60}\/$/.test(data.prefix)) problems.push('prefix must be a folder like files/mood-sounds/');
  if (!Array.isArray(data.sounds)) return problems.concat(['sounds must be a list']);
  const seen = {};
  data.sounds.forEach((s, i) => {
    const what = 'sound ' + (isObj(s) && typeof s.id === 'string' ? s.id : i + 1);
    if (!isObj(s)) { problems.push(what + ' is not an object'); return; }
    if (Object.keys(s).some((k) => ['id', 'name', 'loop', 'once', 'hits'].indexOf(k) < 0)) problems.push(what + ' has an unknown key');
    if (typeof s.id !== 'string' || !ID_RE.test(s.id)) problems.push(what + ' needs an id');
    else if (seen[s.id]) problems.push(what + ' repeats');
    seen[s.id] = true;
    if (typeof s.name !== 'string' || !s.name || s.name.length > 40) problems.push(what + ' needs a name');
    if (!!s.loop === !!s.once) problems.push(what + ' needs loop or once (one of them)');
    if (s.loop) checkPart(s.loop, what + ' loop', problems);
    if (s.once) checkPart(s.once, what + ' once', problems);
    if (s.hits !== undefined) {
      const h = s.hits;
      if (!s.loop) problems.push(what + ' hits need a loop');
      if (!isObj(h) || Object.keys(h).some((k) => ['files', 'volume', 'cue', 'every'].indexOf(k) < 0)) { problems.push(what + ' hits hold files, volume, cue, every'); return; }
      if (!Array.isArray(h.files) || !h.files.length || h.files.length > 8 || h.files.some((f) => typeof f !== 'string' || !FILE_RE.test(f))) problems.push(what + ' hits need 1 to 8 file names');
      if (!okVol(h.volume)) problems.push(what + ' hits volume must be 0.05 to 1');
      if (h.cue !== undefined && (typeof h.cue !== 'string' || !EVENT_RE.test(h.cue))) problems.push(what + ' hits cue must be an event name');
      if (h.every !== undefined && !(Array.isArray(h.every) && h.every.length === 2 && h.every[0] >= 10 && h.every[1] >= h.every[0] && h.every[1] <= 3600)) problems.push(what + ' hits every must be [min, max] seconds, 10 to 3600');
      if (h.cue === undefined && h.every === undefined) problems.push(what + ' hits need cue or every');
    }
  });
  return problems;
}

let cached = null;
function load() {
  if (cached) return cached;
  let data;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { throw new Error('pi/moods/sounds.json could not be read'); }
  const problems = check(data);
  if (problems.length) throw new Error('sounds: ' + problems[0]);
  cached = data;
  return data;
}

function byId(data, id) {
  return (data && Array.isArray(data.sounds) ? data.sounds : []).filter((s) => s.id === id)[0] || null;
}

// Every file a sound needs, loop or once first.
function filesOf(s) {
  if (!s) return [];
  const out = [];
  if (s.loop) out.push(s.loop.file);
  if (s.once) out.push(s.once.file);
  if (s.hits) s.hits.files.forEach((f) => { if (out.indexOf(f) < 0) out.push(f); });
  return out;
}

module.exports = { FILE, load, check, byId, filesOf, FILE_RE };
