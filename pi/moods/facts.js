'use strict';
/*
 * Vibes facts: four plain facts stored on every pickable item (a mood in
 * moods.json, a wall effect, saved preset or built-in wall pick in
 * effects.json, a lamp and bars preset in pi/lights/looks.json), so every
 * screen can sort and label them the same way.
 *
 *   "facts": { "motion": "breathe", "music": false, "sound": 1, "lights": ["wall", "lamp", "bars"] }
 *
 *   motion  how it moves: one of MOTIONS (timelapse: changes by itself over
 *           minutes, like Sunrise; moving: moves, kind unknown, like a preset
 *           saved on the board)
 *   music   true when it reacts to music (a mic mood, a board sound effect,
 *           Crescendo)
 *   sound   0 no sound; 1 pairs with sound (a mood with a sound hint, played
 *           from elsewhere); 2 plays its own sound file on the Pi's speaker
 *           (sound.play in moods.json)
 *   lights  which lights it changes, in this order: any of wall, lamp, bars
 *
 *   check(f, what) -> [] or plain problem lines
 *   copy(f) -> a copy, or null when there are none
 *
 * Pure: no files, no clock, no network. Node 14 or newer, no npm packages.
 */

const MOTIONS = ['still', 'breathe', 'twinkle', 'flicker', 'drift', 'chase', 'flash', 'cycle', 'beat', 'timelapse', 'moving'];
const LIGHTS = ['wall', 'lamp', 'bars'];
const KEYS = ['motion', 'music', 'sound', 'lights'];
const SOUNDS = [0, 1, 2];

function check(f, what) {
  const w = (what || 'item') + ' facts';
  const out = [];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return [w + ' must be an object'];
  Object.keys(f).forEach((k) => { if (KEYS.indexOf(k) < 0) out.push(w + ': "' + k + '" is not a fact'); });
  if (MOTIONS.indexOf(f.motion) < 0) out.push(w + ' motion must be one of ' + MOTIONS.join(', '));
  if (typeof f.music !== 'boolean') out.push(w + ' music must be true or false');
  if (SOUNDS.indexOf(f.sound) < 0) out.push(w + ' sound must be 0, 1 or 2');
  const L = f.lights;
  if (!Array.isArray(L) || !L.length || L.some((x) => LIGHTS.indexOf(x) < 0) ||
    L.some((x, i) => i > 0 && LIGHTS.indexOf(x) <= LIGHTS.indexOf(L[i - 1]))) out.push(w + ' lights must list wall, lamp, bars (any of them, once each, in that order)');
  return out;
}

function copy(f) {
  return f && typeof f === 'object' ? { motion: f.motion, music: f.music, sound: f.sound, lights: f.lights.slice() } : null;
}

module.exports = { MOTIONS, LIGHTS, KEYS, check, copy };
