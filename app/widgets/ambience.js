/*
 * Vibes ("Vibras"; the widget id stays 'ambience' so saved layouts keep
 * working): the room's lights from the TV. Scenes ("Chill night"), each
 * light's level (Grow Lights, Geeni Lamp, Desk Lamp: names come from the
 * Pi), the floor lamp and bars, and the plant wall's moods when there is one.
 *
 * Everything comes from the Pi (pi/ambience.js) through the live line, as
 * the resource "ambience": the lights (name, on, level, answering, flaky),
 * the scenes (name, icon, tone), the active scene, the plant wall's moods
 * and the last scene's result. The TV never talks to Home Assistant or the
 * plant wall itself: its choices go back to the Pi as saved ids only
 * (ctx.live.post('/ambience/scene', { id }) and /light, /mood), the same
 * way the to-do list sends its ticks, with no secret on the TV.
 *
 * The tile: the active scene's name big (else "Lights on", "Lights off" or
 * "2 of 3 on"), a row of bulb dots (lit, off, crossed when a light doesn't
 * answer), and a quiet line when the last scene was only partly applied
 * ("Sengled lamp didn't answer"). Sizes follow docs/tile-sizes.md: one
 * column is the bulb and a count; a strip is one line; two rows add the
 * dots; wide and tall tiles add a row per light with its level.
 *
 * The panel opens on Now (see "Now and Everything off" below): a small
 * picture of the room, one cell each for the wall, the floor lamp and bars,
 * the room lights and the sound, and Everything off (then Undo for 10 s).
 * Under it, Looks: every whole-room look (the moods, the wall effects and
 * board presets, the lamp and bars presets; pi/roomlooks.js) in one place,
 * with the Wall, Lamp, Bars and Kitchen switches (OK flips one; a part
 * switched off is left alone), filters (All, Still, Moving, With music,
 * Favourites), Pick favourites, and the looks as cards (OK sets one on every
 * part switched on); see "Looks" below. It replaced the Whole room row, the
 * lamp and bars presets and the plant wall's mood chips.
 * Then: Scenes (cards on a rail; Left/Right, OK applies), the floor lamp,
 * Bar 1 (left) and Bar 2 (right) each by itself (a card each: OK on or off,
 * Left/Right the next color, a tablet's finger taps a color dot; the Pi's
 * "lightlooks" parts, pi/lights/parts.js), Room lights (a card each, up to
 * four a row; Left/Right dim or brighten by 10, faster when held, or step
 * past a plug; OK turns it on or off). Follow music sits inside Looks,
 * under the part switches: one three-way switch, Off | Room mic | Pi music
 * (off by default), with the plant wall's effect choices inline when the
 * Pi asks (see "Follow music" below; it was Now Playing's Lights follow
 * bulb). With no looks from the Pi it is a section of its own at the end.
 * A choice shows at once ("Sending...") and is confirmed by the Pi's push,
 * or rolled back with a plain message. No typing.
 *
 * Words: English here, Spanish in app/i18n.js under 'ambience.'. Names of
 * lights, scenes and moods come from the Pi's settings and are never
 * translated. Plain ES5; only transform and opacity animate.
 */
(window.HUB_WIDGETS = window.HUB_WIDGETS || []).push((function () {
  'use strict';

  var C = null;            // a ctx, kept from init for the live hooks
  var data = null;         // the last ambience data from the Pi, or null
  var page = null;         // the open panel's parts, or null
  var lastSig = '';
  var pendingScene = null; // { id, at } while a scene is on its way
  var looks = null;        // the lamp and bars presets: { looks, on, music }, or null
  var pendingPart = {};    // part id -> { on, color, at, timer, seq } while a part change is on its way
  var pendingLight = {};   // id -> { on, pct, at, timer, sent }
  var note = null;         // { text, kind: 'ok'|'warn'|'bad', at } shown in the panel
  var noteTimer = null;
  var lastCard = '';       // the scene card focused last (for Up from the lights)
  var steps = {};          // id -> { at, streak } for holding Left/Right
  var PENDING_MS = 12000;  // a send that never answers stops looking pending
  var SEND_MS = 320;       // a level is sent once the arrows rest this long
  var NOTE_MS = 6000;

  /* ---------- small helpers ---------- */

  function el(tag, cls, parent, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function T(key, en, vars) {
    var L = window.HUB_I18N;
    if (L && typeof L.t === 'function') {
      try { return String(L.t('ambience.' + key, en, vars)); } catch (e) { /* English */ }
    }
    return en.replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] !== undefined ? String(vars[k]) : m; });
  }

  function now() { return new Date().getTime(); }

  function str(v, max) {
    var s = typeof v === 'string' ? v : '';
    return s.length > max ? s.slice(0, max) : s;
  }

  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

  function safe(fn) {
    return function () {
      try {
        return fn.apply(this, arguments);
      } catch (e) {
        if (window.console && console.warn) console.warn('Ambience: ' + (e && e.message));
        return undefined;
      }
    };
  }

  function hasClass(node, c) { return !!node && (' ' + node.className + ' ').indexOf(' ' + c + ' ') >= 0; }

  function rem() {
    return parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
  }

  // '#ff9227' -> 'rgba(255, 146, 39, a)'; '' or bad -> a soft white.
  function rgba(hex, a) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    var r = m ? parseInt(m[1], 16) : 255;
    var g = m ? parseInt(m[2], 16) : 214;
    var b = m ? parseInt(m[3], 16) : 170;
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + a + ')';
  }

  // The colour mixed toward white by k (0 to 1), for a bulb's lit core.
  function lift(hex, k) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    var c = m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 214, 170];
    for (var i = 0; i < 3; i++) c[i] = Math.round(c[i] + (255 - c[i]) * k);
    return 'rgb(' + c.join(', ') + ')';
  }

  // The colour made deep enough to read on the light day glass: the same hue,
  // saturation at least 0.85 and lightness at most 0.55 (warm white becomes
  // amber, a blue stays blue). theme-day uses it through --am-deep.
  function deep(hex) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    var r = (m ? parseInt(m[1], 16) : 255) / 255, g = (m ? parseInt(m[2], 16) : 214) / 255, b = (m ? parseInt(m[3], 16) : 170) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, d = max - min;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    var l = Math.min((max + min) / 2, 0.55);
    var sat = d ? Math.max(d / (1 - Math.abs(max + min - 1)), 0.85) : 0;
    return 'hsl(' + Math.round(h) + ', ' + Math.round(sat * 100) + '%, ' + Math.round(l * 100) + '%)';
  }

  // The scene icons, drawn like app/icons.js (24 x 24 lines).
  var GLYPH = {
    moon: '<path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4"/>',
    book: '<path d="M12 6.5c-1.8-1.3-4.3-2-7.5-2v13c3.2 0 5.7.7 7.5 2 1.8-1.3 4.3-2 7.5-2v-13c-3.2 0-5.7.7-7.5 2z"/><path d="M12 6.5v13"/>',
    film: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"/>',
    power: '<path d="M12 3.5v8"/><path d="M7 6.6a7.5 7.5 0 1 0 10 0"/>',
    sparkle: '<path d="M11 3l1.8 4.9L17.5 9.7l-4.7 1.8L11 16.5l-1.8-5L4.5 9.7l4.7-1.8z"/><path d="M18.5 14.5l.8 2.1 2.2.9-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.9z"/>',
    bulb: '<path d="M9 17.5h6M10 20.5h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2v1.5h5V16c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
    leaf: '<path d="M5 19c0-8 5-13.5 14.5-14-0.5 9.5-6 14.5-14 14.5z"/><path d="M5 19l7.5-7.5"/>',
    sofa: '<path d="M5 11V8.5A2.5 2.5 0 0 1 7.5 6h9A2.5 2.5 0 0 1 19 8.5V11"/><path d="M3.5 11.5a1.5 1.5 0 0 1 3 0V14h11v-2.5a1.5 1.5 0 0 1 3 0V17a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z"/><path d="M6 18v1.5M18 18v1.5"/>',
    star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    bed: '<path d="M3.5 18.5v-11M3.5 14h17v4.5M20.5 14v-2.5a2.5 2.5 0 0 0-2.5-2.5h-7v5"/><circle cx="7" cy="11" r="1.6"/>'
  };

  function glyph(name, cls, parent) {
    var box = el('span', 'am-glyph ' + (cls || ''), parent);
    box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + (GLYPH[name] || GLYPH.bulb) + '</svg>';
    return box;
  }

  // Ends a text in "..." after n lines (old WebKit's line clamp); 0 hides it.
  function clamp(node, n) {
    if (!node) return;
    node.style.display = '';
    node.style.webkitLineClamp = '';
    node.style.webkitBoxOrient = '';
    node.style.overflow = '';
    if (n <= 0) { node.style.display = 'none'; return; }
    if (n >= 99) return;
    node.style.display = '-webkit-box';
    node.style.webkitBoxOrient = 'vertical';
    node.style.webkitLineClamp = String(n);
    node.style.overflow = 'hidden';
  }

  function shown(node) { return !!node && node.style.display !== 'none' && node.offsetHeight > 0; }

  /* ---------- reading the data ---------- */

  function list(v) { return isArr(v) ? v : []; }

  function lightsOf(d) {
    var out = [];
    var src = list(d && d.lights);
    for (var i = 0; i < src.length && i < 12; i++) {
      var l = src[i];
      if (!l || typeof l.id !== 'string') continue;
      var p = pendingLight[l.id];
      var on = l.on === true;
      var pct = typeof l.pct === 'number' ? Math.max(0, Math.min(100, Math.round(l.pct))) : 0;
      var waiting = false;
      if (p && now() - p.at < PENDING_MS) { on = p.on; pct = p.on ? p.pct : 0; waiting = true; }
      out.push({
        id: l.id, name: str(l.name, 40) || l.id, kind: l.kind === 'switch' ? 'switch' : 'light',
        on: on, pct: on ? (l.kind === 'switch' ? 100 : pct) : 0, reachable: l.reachable === true, flaky: l.flaky === true,
        tone: typeof l.tone === 'string' ? l.tone : '', pending: waiting
      });
    }
    return out;
  }

  function scenesOf(d) {
    var out = [];
    var src = list(d && d.scenes);
    for (var i = 0; i < src.length && i < 10; i++) {
      var s = src[i];
      if (!s || typeof s.id !== 'string') continue;
      out.push({ id: s.id, name: str(s.name, 40) || s.id, icon: GLYPH[s.icon] ? s.icon : 'bulb', tone: typeof s.tone === 'string' ? s.tone : '' });
    }
    return out;
  }

  function moodsOf(d) {
    var out = [];
    var src = list(d && d.moods);
    for (var i = 0; i < src.length && i < 12; i++) {
      var m = src[i];
      if (m && typeof m.id === 'string') out.push({ id: m.id, name: str(m.name, 40) || m.id });
    }
    return out;
  }

  function find(arr, id) {
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  }

  // "Sengled lamp" / "Sengled lamp and Desk lamp" / "Sengled lamp and 2 more".
  function names(arr) {
    if (!arr.length) return '';
    if (arr.length === 1) return arr[0];
    if (arr.length === 2) return T('and', '{a} and {b}', { a: arr[0], b: arr[1] });
    return T('andMore', '{a} and {n} more', { a: arr[0], n: arr.length - 1 });
  }

  // kind: ready, notset, waiting, offline, update, liveoff.
  function view() {
    var live = C && C.live ? C.live : null;
    var ls = 'off';
    try { ls = live ? live.status().state : 'off'; } catch (e) { ls = 'off'; }
    var d = data;
    var v = { kind: 'ready', stale: false, big: '', meta: '', note: '', noteKind: '', msg: '', hint: '',
      lights: [], scenes: [], moods: [], active: null, tone: '', haProblem: '' };
    if (!live || ls === 'off') {
      v.kind = 'liveoff';
      v.msg = T('liveOff', 'Live updates are off');
      v.hint = T('liveOffHint', 'Vibes needs the Pi. Check HUB_CONFIG.live in config.js.');
      return v;
    }
    if (!d || typeof d !== 'object') {
      if (ls === 'live') {
        v.kind = 'update';
        v.msg = T('update', 'The Pi needs an update');
        v.hint = T('updateHint', 'On the Pi: git pull, then docker compose restart hub.');
      } else {
        v.kind = ls === 'lost' ? 'offline' : 'waiting';
        v.msg = v.kind === 'offline' ? T('offline', 'Can’t reach the Pi') : T('waiting', 'Waiting for the Pi');
        v.hint = T('waitingHint', 'The lights come from the Pi.');
      }
      return v;
    }
    v.stale = ls !== 'live' && ls !== 'connecting';
    if (d.state === 'notset' || (d.state !== 'error' && !list(d.lights).length && !list(d.moods).length)) {
      v.kind = 'notset';
      v.msg = T('setUp', 'Set up lights');
      v.hint = d.problem === 'noha' ? T('noHa', 'Home Assistant isn’t connected yet') : T('noLights', 'No lights added yet');
      return v;
    }
    v.lights = lightsOf(d);
    v.scenes = scenesOf(d);
    v.moods = moodsOf(d);
    v.active = pendingScene && now() - pendingScene.at < PENDING_MS ? pendingScene.id : (typeof d.active === 'string' ? d.active : null);
    var scene = find(v.scenes, v.active);
    var on = 0;
    var gone = [];
    for (var i = 0; i < v.lights.length; i++) {
      if (v.lights[i].on) on += 1;
      if (!v.lights[i].reachable) gone.push(v.lights[i].name);
    }
    var total = v.lights.length;
    var count = !total ? '' : on === total ? T('lightsOn', 'Lights on') : !on ? T('lightsOff', 'Lights off')
      : T('someOn', '{n} of {m} on', { n: on, m: total });
    v.big = scene ? scene.name : (count || T('noLightsShort', 'No lights yet'));
    v.meta = scene && total ? T('someOn', '{n} of {m} on', { n: on, m: total }) : '';
    v.tone = scene ? scene.tone : '';
    if (!scene) {
      for (var j = 0; j < v.lights.length; j++) if (v.lights[j].on && v.lights[j].tone) { v.tone = v.lights[j].tone; break; }
    }
    if (!v.tone && on) v.tone = '#ffd6aa';
    var lr = d.lastResult;
    if (d.state === 'error') {
      v.haProblem = d.problem === 'auth' ? 'auth' : 'away';
      v.note = d.problem === 'auth' ? T('haAuth', 'Home Assistant refused the token') : T('haAway', 'Home Assistant isn’t answering');
      v.noteKind = 'bad';
      v.stale = true;
    } else if (lr && lr.result === 'partial' && lr.scene && lr.scene === d.active && list(lr.missing).length) {
      var miss = [];
      for (var k = 0; k < lr.missing.length; k++) miss.push(str(lr.missing[k], 40));
      v.note = T(miss.length > 1 ? 'didntAnswerMany' : 'didntAnswer', '{names} didn’t answer', { names: names(miss) });
      v.noteKind = 'warn';
    } else if (gone.length === 1) {
      v.note = T('notAnswering', '{name} isn’t answering', { name: gone[0] });
      v.noteKind = 'warn';
    } else if (gone.length > 1) {
      v.note = T('manyNotAnswering', '{n} lights aren’t answering', { n: gone.length });
      v.noteKind = 'warn';
    }
    return v;
  }

  /* ---------- pieces ---------- */

  // A row of small bulbs: lit (in its colour, breathing), off, or crossed.
  function dots(parent, lights) {
    var row = el('div', 'am-dots', parent);
    for (var i = 0; i < lights.length; i++) {
      var l = lights[i];
      var d = el('span', 'am-dot' + (l.kind === 'switch' ? ' is-switch' : '') + (!l.reachable ? ' is-gone' : l.on ? ' is-on' : ' is-off'), row);
      if (l.reachable && l.on) {
        // The core is the light's colour, lifted toward white so it reads as
        // lit; the halo is its glow, stronger the brighter the light.
        var halo = el('i', 'am-halo', d);
        var lvl = l.kind === 'switch' ? 0.7 : 0.35 + 0.65 * (l.pct / 100);
        d.style.backgroundColor = lift(l.tone || '#ffd6aa', 0.35);
        d.style.setProperty('--am-deep', deep(l.tone || '#ffd6aa'));
        halo.style.boxShadow = '0 0 ' + (0.35 + 0.5 * lvl).toFixed(2) + 'rem ' + (0.1 + 0.18 * lvl).toFixed(2) + 'rem ' + rgba(l.tone || '#ffd6aa', 0.9);
      }
    }
    return row;
  }

  // One light: its name, a bar, and what it is doing.
  // inline: one line (the panel's rows): name, bar, state. Otherwise the
  // name and state over the bar (the tile's rows).
  function lightRow(parent, l, cls, inline) {
    var row = el('div', 'am-lrow ' + (inline ? 'am-inline ' : '') + (cls || '') + (!l.reachable ? ' is-gone' : l.on ? ' is-on' : ' is-off') + (l.pending ? ' is-pending' : ''), parent);
    var top = el('div', 'am-lrow-top', row);
    var dot = el('span', 'am-dot am-lrow-dot' + (l.kind === 'switch' ? ' is-switch' : '') + (!l.reachable ? ' is-gone' : l.on ? ' is-on' : ' is-off'), top);
    if (l.reachable && l.on) {
      dot.style.backgroundColor = lift(l.tone || '#ffd6aa', 0.2);
      dot.style.setProperty('--am-deep', deep(l.tone || '#ffd6aa'));
    }
    el('span', 'am-lrow-name', top, l.name);
    var stateText = !l.reachable ? T('gone', 'Not answering') : !l.on ? T('off', 'Off')
      : l.kind === 'switch' ? T('on', 'On') : T('pct', '{n}%', { n: l.pct });
    var state = el('span', 'am-lrow-state', top, stateText);
    // A switch (the camera's plug) has no level: no bar, only its state.
    if (l.kind === 'switch') {
      var none = el('div', 'am-bar am-bar-none', inline ? top : row);
      if (inline) top.insertBefore(none, state);
      return row;
    }
    var bar = el('div', 'am-bar', inline ? top : row);
    if (inline) top.insertBefore(bar, state);
    var fill = el('i', 'am-bar-fill', bar);
    var k = l.reachable && l.on ? Math.max(0.02, l.pct / 100) : 0;
    fill.style.webkitTransform = 'scaleX(' + k + ')';
    fill.style.transform = 'scaleX(' + k + ')';
    if (l.reachable && l.on) fill.style.backgroundColor = rgba(l.tone || '#ffd6aa', 0.9);
    return row;
  }

  // One room light in the panel, attribute first: what it is doing, big
  // ("30%", "On", "Off"), with a dot in its colour, then its name under it
  // (wraps to two lines, never cut), then a thin level bar for a dimmable
  // light (a tablet finger sets the level on it). The whole card is the
  // control: OK turns it on or off, Left/Right change a dimmable light's level.
  function lightCard(parent, l, width) {
    var state = !l.reachable ? ' is-gone' : l.on ? ' is-on' : ' is-off';
    var cell = el('div', 'am-lcell', parent);
    if (width) cell.style.width = width;
    var card = el('div', 'f am-lcard' + (l.kind === 'switch' ? ' is-switch' : '') + state + (l.pending ? ' is-pending' : ''), cell);
    fillCard(card, l);
    return card;
  }

  function fillCard(card, l) {
    var val = el('div', 'am-lcard-val', card);
    if (l.reachable && l.on) {
      var dot = el('span', 'am-dot am-lcard-dot is-on', val);
      dot.style.backgroundColor = lift(l.tone || '#ffd6aa', 0.2);
      dot.style.setProperty('--am-deep', deep(l.tone || '#ffd6aa'));
    }
    el('span', 'am-lcard-num', val, !l.reachable ? T('gone', 'Not answering') : !l.on ? T('off', 'Off')
      : l.kind === 'switch' ? T('on', 'On') : T('pct', '{n}%', { n: l.pct }));
    el('div', 'am-lcard-name', card, l.name);
    // A switch (Grow Lights' plug) has no level: an empty strip keeps the
    // cards one height.
    var track = el('div', 'am-lcard-track', card);
    if (l.kind === 'switch') { el('div', 'am-bar am-bar-none', track); return; }
    var bar = el('div', 'am-bar', track);
    var fill = el('i', 'am-bar-fill', bar);
    var k = l.reachable && l.on ? Math.max(0.02, l.pct / 100) : 0;
    fill.style.webkitTransform = 'scaleX(' + k + ')';
    fill.style.transform = 'scaleX(' + k + ')';
    if (l.reachable && l.on) fill.style.backgroundColor = rgba(l.tone || '#ffd6aa', 0.9);
  }

  function layoutFor(size) {
    if (!size) return 'card';
    if (size.cols <= 1) return 'one';
    if (size.tier === 'strip') return 'strip';
    if (size.width === 'narrow') return 'stack';
    if (size.width === 'wide') return 'wide';
    if (size.tier === 'tall') return 'tall';
    return 'card';
  }

  /* ---------- the tile ---------- */

  function drawTile(body, ctx) {
    body.style.overflow = '';
    var size = ctx.size ? ctx.size() : null;
    var v = view();
    var layout = layoutFor(size);
    var root = el('div', 'am-tile am-l-' + layout + ' am-k-' + v.kind + (v.stale ? ' is-stale' : ''), body);
    var dormant = v.kind === 'waiting' || v.kind === 'offline' || v.kind === 'update' || v.kind === 'liveoff';
    if (dormant) root.className += ' hub-dormant';
    if (ctx.setBadge) {
      ctx.setBadge(v.kind === 'notset' ? T('badge.setUp', 'Set up') : v.stale && v.kind === 'ready' ? T('lastKnown', 'Last known') : '');
    }

    if (v.kind !== 'ready') {
      if (layout === 'one') {
        glyph('bulb', 'am-one-glyph is-quiet', root);
        root.title = v.msg;
        return;
      }
      // Waiting for the Pi: the hub's one quiet line (style.css, body.fx-quiet).
      var msg = el('div', 'am-msg' + (dormant ? ' hub-quiet-line' : ''), root, v.msg);
      var hint = layout === 'strip' ? null : el('div', 'am-hint' + (dormant ? ' hub-quiet-hide' : ''), root, v.hint);
      fitBlocks(body, [hint], [msg]);
      return;
    }

    // The scene's light, a soft glow from the lower right corner that
    // breathes. It covers the whole tile (placed in washTo below).
    var wash = null;
    if (v.tone) {
      wash = el('div', 'am-wash', root);
      wash.style.background = 'radial-gradient(ellipse at 100% 100%, ' + rgba(v.tone, 0.36) + ' 0%, ' + rgba(v.tone, 0.12) + ' 40%, ' + rgba(v.tone, 0) + ' 74%)';
    }

    if (layout === 'one') {
      var g = glyph(sceneIcon(v), 'am-one-glyph', root);
      if (v.tone) g.style.color = rgba(v.tone, 1);
      var on = 0;
      for (var i = 0; i < v.lights.length; i++) if (v.lights[i].on) on += 1;
      el('div', 'am-one-count', root, on + '/' + v.lights.length);
      root.title = v.big;
      washTo(wash, body, root);
      return;
    }

    if (layout === 'strip') {
      var line = el('div', 'am-sline', root);
      el('div', 'am-big', line, v.big);
      var sd = size && size.cols >= 5 ? dots(line, v.lights) : null;
      var sm = v.meta && size && size.cols >= 8 ? el('div', 'am-meta', line, v.meta) : null;
      var sn = v.note && size && size.cols >= 8 ? el('div', 'am-note am-' + v.noteKind, line, (sm ? '· ' : '') + v.note) : null;
      fitStrip(line, sd, sn, sm);
      washTo(wash, body, root);
      return;
    }

    var main = el('div', 'am-main', root);
    var big = el('div', 'am-big', main, v.big);
    var metaRow = el('div', 'am-metarow', main);
    var dt = dots(metaRow, v.lights);
    var meta = v.meta ? el('div', 'am-meta', metaRow, v.meta) : null;
    var rows = null;
    if (layout === 'wide' || layout === 'tall') {
      rows = el('div', 'am-rows', layout === 'wide' ? root : main);
      for (var r = 0; r < v.lights.length; r++) lightRow(rows, v.lights[r], 'am-tile-row');
    }
    // Wide and tall: the scenes as a quiet list at the foot, the active one lit.
    var ladder = null;
    if (layout === 'wide' && size && size.rows >= 3 && v.scenes.length) ladder = sceneLadder(main, v);
    var noteEl = v.note ? el('div', 'am-note am-' + v.noteKind, main, v.note) : null;
    fitTile(body, root, layout, { big: big, metaRow: metaRow, dots: dt, meta: meta, note: noteEl, rows: rows, main: main, ladder: ladder });
    washTo(wash, body, root);
  }

  function sceneLadder(parent, v) {
    var box = el('div', 'am-ladder', parent);
    for (var i = 0; i < v.scenes.length; i++) {
      var s = v.scenes[i];
      var on = s.id === v.active;
      var item = el('div', 'am-step' + (on ? ' is-active' : ''), box);
      var g = glyph(s.icon, 'am-step-icon', item);
      if (on && s.tone) g.style.color = rgba(s.tone, 1);
      el('span', 'am-step-name', item, s.name);
    }
    return box;
  }

  // Sizes the glow to the whole tile, whatever the tile's padding.
  function washTo(wash, body, root) {
    if (!wash) return;
    var tile = body.parentNode;
    if (!tile || !tile.clientWidth) return;
    // Narrow tiles and strips clip their body; the glow must reach the
    // tile's own rounded edge (everything else here is fitted to the body).
    body.style.overflow = 'visible';
    var top = body.offsetTop + root.offsetTop;
    var left = body.offsetLeft + root.offsetLeft;
    wash.style.top = (-top) + 'px';
    wash.style.left = (-left) + 'px';
    wash.style.right = 'auto';
    wash.style.bottom = 'auto';
    wash.style.width = tile.clientWidth + 'px';
    wash.style.height = tile.clientHeight + 'px';
  }

  function sceneIcon(v) {
    var s = find(v.scenes, v.active);
    return s ? s.icon : 'bulb';
  }

  // Does everything (but the glow, which reaches past the body on purpose)
  // sit inside the tile's body?
  function fits(body) {
    var box = body.getBoundingClientRect();
    var bad = false;
    function walk(node, depth) {
      for (var i = 0; i < node.childNodes.length && !bad; i++) {
        var c = node.childNodes[i];
        if (c.nodeType !== 1 || hasClass(c, 'am-wash') || c.style.display === 'none') continue;
        var r = c.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        if (r.bottom > box.bottom + 1 || r.right > box.right + 1) { bad = true; return; }
        if (depth < 2) walk(c, depth + 1);
      }
    }
    walk(body, 0);
    return !bad;
  }

  // Message tiles: the first list gives up lines first, then goes.
  function fitBlocks(body, drop, keep) {
    var i;
    for (i = 0; i < keep.length; i++) clamp(keep[i], 2);
    for (i = 0; i < drop.length; i++) clamp(drop[i], 3);
    for (i = 0; i < drop.length && !fits(body); i++) {
      clamp(drop[i], 2);
      if (!fits(body)) clamp(drop[i], 1);
      if (!fits(body)) clamp(drop[i], 0);
    }
    for (i = 0; i < keep.length && !fits(body); i++) clamp(keep[i], 1);
  }

  // A strip: the big line first; the note, then the dots, leave when short.
  function fitStrip(line, sd, sn, sm) {
    if (sn && line.scrollWidth > line.clientWidth + 1) { sn.style.display = 'none'; }
    if (sm && line.scrollWidth > line.clientWidth + 1) { sm.style.display = 'none'; }
    if (sd && line.scrollWidth > line.clientWidth + 1) { sd.style.display = 'none'; }
  }

  function fitTile(body, root, layout, p) {
    var r = rem();
    clamp(p.big, layout === 'card' || layout === 'stack' ? 2 : 2);
    if (p.note) clamp(p.note, 2);
    if (p.rows) {
      // As many light rows as fit; the rest go (the panel has them all).
      var kids = p.rows.childNodes;
      for (var i = kids.length - 1; i >= 0 && !fits(body); i--) kids[i].style.display = 'none';
      if (p.rows && !shown(kids[0])) p.rows.style.display = 'none';
    }
    if (!fits(body) && p.ladder) p.ladder.style.display = 'none';
    if (!fits(body) && p.note) clamp(p.note, 1);
    if (!fits(body) && p.meta) p.meta.style.display = 'none';
    if (!fits(body)) clamp(p.big, 1);
    if (!fits(body) && p.note) clamp(p.note, 0);
    if (!fits(body) && p.metaRow) p.metaRow.style.display = 'none';
    // Dots that run out of room wrap; at most two lines of them.
    if (p.dots && shown(p.dots) && p.dots.offsetHeight > 2.6 * r) p.dots.className += ' is-small';
  }

  /* ---------- the panel ---------- */

  function drawPanel(body, ctx) {
    var v = view();
    var full = ctx.mode && ctx.mode() === 'full';
    var root = el('div', 'am-page am-k-' + v.kind + (full ? ' is-full' : '') + (v.stale ? ' is-stale' : ''), body);
    page = { root: root, v: v, full: full, cards: [], rows: [] };
    page.parts = [];
    page.off = null;
    page.lsw = []; page.lflt = []; page.lcards = [];
    if (v.kind === 'ready' || v.kind === 'notset') { nowSection(root, v); looksSection(root); }
    if (v.kind !== 'ready') {
      var box = el('div', 'am-empty', root);
      glyph('bulb', 'am-empty-glyph', box);
      el('div', 'am-empty-title', box, v.msg);
      el('div', 'am-empty-hint', box, v.hint);
      if (v.kind === 'notset') el('div', 'am-empty-how', box, T('setUpHow', 'On the Pi: add HA_TOKEN to pi/.env, then ./hub ambience set with your lights (see pi/README.md).'));
      // The looks, the lamp and bars by hand and Follow music work without Home Assistant.
      if (v.kind === 'notset') { partsSection(root); followSection(root); }
      var lead = looksFirst();
      if (lead) lead.setAttribute('data-autofocus', '');
      else if (page.parts[0]) page.parts[0].setAttribute('data-autofocus', '');
      else if (followCur()) followCur().setAttribute('data-autofocus', '');
      return;
    }

    if (v.scenes.length) {
      var sec = el('div', 'am-sec am-sec-scenes', root);
      el('div', 'am-label', sec, T('scenes', 'Scenes'));
      var rail = el('div', 'am-rail', sec);
      var track = el('div', 'am-track', rail);
      page.rail = rail;
      page.track = track;
      for (var i = 0; i < v.scenes.length; i++) page.cards.push(sceneCard(track, v.scenes[i], v));
      keepRail(rail, 'scenes');
    }
    partsSection(root);
    if (v.lights.length) {
      var ls = el('div', 'am-sec am-sec-lights', root);
      el('div', 'am-label', ls, T('lights', 'Room lights'));
      var wrap = el('div', 'am-lights', ls);
      // Up to four cards side by side, as many rows as it takes (floats:
      // no grid or flex gap on the TV).
      var per = Math.min(4, v.lights.length);
      var w = (Math.floor(10000 / per) / 100) + '%';
      for (var j = 0; j < v.lights.length; j++) {
        var row = lightCard(wrap, v.lights[j], w);
        row.setAttribute('data-key', 'light:' + v.lights[j].id);
        row.setAttribute('data-light', v.lights[j].id);
        page.rows.push(row);
        // Each full row ends with a clear, so a taller card (a name on two
        // lines) never snags the next row's first card.
        if ((j + 1) % per === 0 || j === v.lights.length - 1) el('div', 'am-lclear', wrap);
      }
    } else {
      el('div', 'am-hint am-nolights', root, T('noLights', 'No lights added yet'));
    }
    followSection(root);
    paintStatus();
    // First focus: the look on now (else the chosen filter), else the active
    // scene, else the first scene, else the first light.
    var first = looksFirst();
    for (var c = 0; c < page.cards.length && !first; c++) if (hasClass(page.cards[c], 'is-active')) first = page.cards[c];
    first = first || page.cards[0] || page.parts[0] || page.rows[0] || followCur();
    if (first) first.setAttribute('data-autofocus', '');
  }

  function sceneCard(track, s, v) {
    var active = s.id === v.active;
    var sending = pendingScene && pendingScene.id === s.id && now() - pendingScene.at < PENDING_MS;
    var card = el('div', 'f am-card' + (active ? ' is-active' : '') + (sending ? ' is-pending' : '') + (s.tone ? '' : ' is-dark'), track);
    card.setAttribute('data-key', 'scene:' + s.id);
    card.setAttribute('data-scene', s.id);
    // The active scene: a glow in the scene's own colour (it breathes) and
    // a thin ring of it inside the card's edge, so focus (the white border)
    // and "on now" never hide each other.
    if (active) {
      var glow = el('i', 'am-card-glow', card);
      glow.style.boxShadow = '0 0 1rem 0.05rem ' + rgba(s.tone || '#9aa4bd', 0.5) + ', inset 0 0 1.6rem ' + rgba(s.tone || '#9aa4bd', 0.22);
      var ring = el('i', 'am-card-ring', card);
      ring.style.borderColor = rgba(s.tone || '#9aa4bd', 0.9);
    }
    var ic = glyph(s.icon, 'am-card-icon', card);
    ic.style.color = s.tone ? rgba(s.tone, active ? 1 : 0.8) : '';
    el('div', 'am-card-name', card, s.name);
    el('div', 'am-card-state', card, sending ? T('sending', 'Sending…') : active ? T('onNow', 'On now') : '');
    return card;
  }

  /* ---------- small look helpers ---------- */

  function lookName(l) {
    var L = window.HUB_I18N;
    var lang = '';
    try { lang = L && L.lang ? L.lang() : ''; } catch (e) { lang = ''; }
    return lang === 'es' ? l.es : l.name;
  }

  function rgbOf(c) {
    if (!isArr(c) || c.length !== 3) return 'rgb(60,60,70)';
    return 'rgb(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ')';
  }

  /* ---------- the parts: floor lamp, Bar 1, Bar 2 ---------- */

  // The Pi's parts (lightlooks.parts): { active, colors: [{ id, name, es, rgb }],
  // items: [{ id, name, es, on (true, false or null), level, colors, color }] }.
  function partsOf(d) {
    var p = d && d.parts;
    if (!p || !isArr(p.items)) return null;
    var colors = [];
    var cs = list(p.colors);
    for (var i = 0; i < cs.length && colors.length < 12; i++) {
      if (cs[i] && typeof cs[i].id === 'string' && isArr(cs[i].rgb)) colors.push({ id: cs[i].id, name: str(cs[i].name, 24), es: str(cs[i].es, 24) || str(cs[i].name, 24), rgb: cs[i].rgb });
    }
    var items = [];
    for (var j = 0; j < p.items.length && items.length < 3; j++) {
      var x = p.items[j];
      if (!x || typeof x.id !== 'string') continue;
      items.push({ id: x.id, name: str(x.name, 24), es: str(x.es, 24) || str(x.name, 24), on: x.on === true ? true : x.on === false ? false : null,
        level: typeof x.level === 'number' ? x.level : 40, colors: isArr(x.colors) ? x.colors : [], color: typeof x.color === 'string' ? x.color : '' });
    }
    return items.length ? { active: p.active === true, colors: colors, items: items } : null;
  }

  // A part as the screen shows it: the Pi's word, or what was just sent.
  function partShown(item) {
    var pp = pendingPart[item.id];
    if (!pp || now() - pp.at > PENDING_MS) return item;
    var out = { id: item.id, name: item.name, es: item.es, on: pp.on, level: item.level, colors: item.colors, color: pp.color, pending: true };
    return out;
  }

  function partColor(P, id) {
    for (var i = 0; i < P.colors.length; i++) if (P.colors[i].id === id) return P.colors[i];
    return null;
  }

  function fillPart(card, P, item) {
    var it = partShown(item);
    card.className = 'f am-pcard' + (it.on === true ? ' is-on' : ' is-off') + (it.pending ? ' is-pending' : '');
    var val = el('div', 'am-lcard-val', card);
    var c = partColor(P, it.color);
    var rgb = c ? c.rgb : (it.colors[0] || null);
    if (it.on === true) {
      var dot = el('span', 'am-dot am-lcard-dot is-on', val);
      dot.style.backgroundColor = rgbOf(rgb);
    }
    el('span', 'am-lcard-num', val, it.on === true ? (c ? lookName(c) : T('partMixed', 'From preset')) : it.on === false ? T('off', 'Off') : T('partFree', 'Not set'));
    el('div', 'am-lcard-name', card, lookName(it));
    // The colors to step through; the one on now ringed. A tablet's finger taps one.
    var dots = el('div', 'am-part-dots', card);
    for (var i = 0; i < P.colors.length; i++) {
      var d = el('i', 'am-part-dot' + (P.colors[i].id === it.color && it.on === true ? ' is-on' : ''), dots);
      d.style.backgroundColor = rgbOf(P.colors[i].rgb);
      d.setAttribute('data-part-color', P.colors[i].id);
    }
  }

  // The floor lamp, Bar 1 and Bar 2 each by itself (was under the lamp and bars presets).
  function partsSection(root) {
    var P = partsOf(looks);
    page.parts = [];
    if (!P) return;
    var sec = el('div', 'am-sec am-sec-parts', root);
    var lab = el('div', 'am-label', sec, T('partsLabel', 'Floor lamp and bars, one by one'));
    if (looks && typeof looks.on === 'string' && looks.on && looks.music === true) el('span', 'am-label-note am-label-quiet', lab, T('looksPaused', 'paused for music lights'));
    var row = el('div', 'am-parts', sec);
    for (var i = 0; i < P.items.length; i++) {
      var cell = el('div', 'am-pcell', row);
      cell.style.width = (Math.floor(10000 / P.items.length) / 100) + '%';
      var card = el('div', 'f am-pcard', cell);
      card.setAttribute('data-key', 'part:' + P.items[i].id);
      card.setAttribute('data-part', P.items[i].id);
      fillPart(card, P, P.items[i]);
      page.parts.push(card);
    }
    el('div', 'am-pclear', row);
  }

  // Repaints one part's card in place (focus stays on it).
  function paintPart(id) {
    var P = partsOf(looks);
    if (!page || !page.parts || !P) return;
    for (var i = 0; i < page.parts.length; i++) {
      var card = page.parts[i];
      if (card.getAttribute('data-part') !== id) continue;
      var focused = hasClass(card, 'is-focused');
      while (card.firstChild) card.removeChild(card.firstChild);
      for (var j = 0; j < P.items.length; j++) if (P.items[j].id === id) fillPart(card, P, P.items[j]);
      if (focused) card.className += ' is-focused';
    }
  }

  // OK (dir 0): on or off. Left/Right (dir -1/1): the color before or after.
  // pick: a color id a finger tapped. Shown at once, sent once the arrows
  // rest SEND_MS (one message for a run of steps).
  function changePart(id, dir, pick) {
    var P = partsOf(looks);
    if (!P) return;
    var item = null;
    for (var i = 0; i < P.items.length; i++) if (P.items[i].id === id) item = partShown(P.items[i]);
    if (!item) return;
    var body = { part: id };
    var on = item.on;
    var color = item.color;
    if (pick) { color = pick; on = true; body.color = pick; }
    else if (!dir) { on = item.on !== true; body.on = on; }
    else {
      var at = -1;
      for (var k = 0; k < P.colors.length; k++) if (P.colors[k].id === item.color) at = k;
      // Off or not set: the first step lights it in the color it had.
      if (item.on !== true && at >= 0) { color = item.color; }
      else {
        at = at < 0 ? (dir > 0 ? 0 : P.colors.length - 1) : (at + dir + P.colors.length) % P.colors.length;
        color = P.colors[at].id;
      }
      on = true;
      body.color = color;
    }
    var prev = pendingPart[id] || {};
    if (prev.timer) clearTimeout(prev.timer);
    // A color step after an on/off still on its way keeps both.
    if (prev.body && prev.body.on !== undefined && body.on === undefined && body.color) body.on = true;
    var seq = (prev.seq || 0) + 1;
    pendingPart[id] = { on: on, color: color, at: now(), timer: null, seq: seq, body: body };
    paintPart(id);
    var mine = pendingPart[id];
    mine.timer = setTimeout(function () {
      if (pendingPart[id] !== mine) return;
      mine.timer = null;
      post('/lights/part', body, safe(function (err, r, code) {
        if (pendingPart[id] !== mine) return;
        delete pendingPart[id];
        if (err) setNote(failText(err, code), 'bad');
        else if (r && r.lightlooks) looks = r.lightlooks;
        redraw();
      }));
    }, dir || pick ? SEND_MS : 150);   // OK too, briefly: quick presses go as one
  }

  function partHint(id) {
    var P = partsOf(looks);
    var it = null;
    if (P) for (var i = 0; i < P.items.length; i++) if (P.items[i].id === id) it = P.items[i];
    var name = it ? lookName(it) : '';
    return T('hintPart', 'OK turns {name} on or off. ◀ ▶ change its color.', { name: name });
  }

  // The panel head's small line: what was just sent or went wrong, else
  // the scene's partial note, else what OK and the arrows do here.
  function paintStatus() {
    if (!page || !C || !C.setSub) return;
    var v = page.v;
    var text = page.hint || '';
    var kind = '';
    if (note && now() - note.at < NOTE_MS) { text = note.text; kind = note.kind; }
    else if (v.note) { text = v.note; kind = v.noteKind; }
    C.setSub(text);
    var sub = document.querySelector('#panel .panel-sub');
    if (sub) {
      sub.className = sub.className.replace(/\s*am-sub-\w+/g, '') + (kind === 'warn' || kind === 'bad' ? ' am-sub-' + kind : '');
    }
  }

  function clearSub() {
    var sub = document.querySelector('#panel .panel-sub');
    if (sub) sub.className = sub.className.replace(/\s*am-sub-\w+/g, '');
  }

  function setNote(text, kind) {
    note = { text: text, kind: kind || 'ok', at: now() };
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { noteTimer = null; note = null; paintStatus(); }, NOTE_MS);
    paintStatus();
  }

  function paintFoot(target) {
    if (!page) return;
    var text = '';
    if (target && target.getAttribute) {
      if (target.getAttribute('data-vibes') === 'off') text = T('hintAllOff', 'OK turns off the wall, floor lamp, bars, room lights, mood sound and Follow music');
      else if (target.getAttribute('data-vibes') === 'undo') text = T('hintUndo', 'OK puts everything back as it was');
      else if (target.getAttribute('data-lk') || target.getAttribute('data-inc') || target.getAttribute('data-lf') || target.getAttribute('data-lmore')) text = roomHint(target);
      else if (target.getAttribute('data-scene')) text = T('hintScene', 'OK sets the scene');
      else if (target.getAttribute('data-light')) {
        var l = find(lightsOf(data), target.getAttribute('data-light'));
        text = l && !l.reachable ? T('hintGone', 'It isn’t answering, so nothing can be sent to it')
          : l && l.kind === 'switch' ? T('hintSwitchName', 'OK turns {name} on or off', { name: l.name })
            : l ? T('hintLightName', 'OK turns {name} on or off. ◀ ▶ change its brightness.', { name: l.name })
              : T('hintLight', '◀ ▶ dimmer or brighter · OK turns it on or off');
      } else if (target.getAttribute('data-part')) text = partHint(target.getAttribute('data-part'));
      else if (target.getAttribute('data-fx')) {
        var fx = effectById(target.getAttribute('data-fx'));
        text = (fx && fxDesc(fx)) || T('hintFx', 'OK plays it on the plant wall');
      } else if (target.getAttribute('data-follow') === 'off') text = modeShown() === 'off' && !(follow === true) ? T('hintFollowIsOff', 'Follow music is off. ◀ ▶ pick what it listens to.') : T('hintFollowOff', 'OK turns Follow music off');
      else if (target.getAttribute('data-follow') === 'room') text = T('hintFollowRoom', 'OK: the lamp, bars and wall listen to the room');
      else if (target.getAttribute('data-follow') === 'pi') text = T('hintFollowPi', 'OK: the lamp, bars and wall follow the Pi’s music');
      else if (target.getAttribute('data-follow') === 'change') text = T('hintChange', 'OK shows the wall effects again');
      else if (target.getAttribute('data-follow') === 'skip') text = T('hintSkip', 'OK leaves the wall as it is');
    }
    page.hint = text;
    paintStatus();
  }

  // Keeps the focused card on the rail in view (instant: focus never animates).
  // r: { rail, track, shift } (the scenes' rail is the page itself).
  function railTo(card, r) {
    var R = r || page;
    if (!page || !R || !R.rail || !card) return;
    var name = R === page ? 'scenes' : 'looks';
    if (railHeld(name)) return;
    var railW = R.rail.clientWidth;
    var left = card.offsetLeft;
    var right = left + card.offsetWidth;
    var shift = shiftOf(R.rail, R.shift);
    var pad = 0.6 * rem();
    if (right - shift > railW - pad) shift = right - railW + pad;
    if (left - shift < pad) shift = Math.max(0, left - pad);
    var max = Math.max(0, R.track.scrollWidth - railW);
    shift = Math.max(0, Math.min(max, shift));
    R.shift = shift;
    slideRail(R.rail, R.track, shift, name);
  }

  // On a tablet a finger scrolls a rail itself (app/tablet.css: overflow-x
  // auto). railTo places a rail once (its first draw: the card on in view);
  // after that the finger owns it, so a tap, a refocus or a redraw never
  // moves it, and railLeft keeps it where it was left across redraws. A TV
  // slides the track by focus. docs/tablet-mode.md "Touch scrolling".
  var railLeft = {};
  function railHeld(name) { return !!(C && C.tablet && railLeft.hasOwnProperty(name)); }
  function shiftOf(rail, saved) { return C && C.tablet ? rail.scrollLeft : (saved || 0); }
  function slideRail(rail, track, shift, name) {
    if (C && C.tablet) {
      track.style.webkitTransform = '';
      track.style.transform = '';
      rail.scrollLeft = shift;
      railLeft[name] = rail.scrollLeft;
      return;
    }
    track.style.webkitTransform = 'translateX(' + (-shift) + 'px)';
    track.style.transform = 'translateX(' + (-shift) + 'px)';
  }
  function keepRail(rail, name) {
    if (!C || !C.tablet) return;
    if (railLeft[name]) rail.scrollLeft = railLeft[name];
    rail.addEventListener('scroll', function () {
      // A scroll still on its way from a rail a redraw removed reads 0: not that.
      if (document.body.contains(rail)) railLeft[name] = rail.scrollLeft;
    });
  }

  /* ---------- sending ---------- */

  function failText(err, code) {
    if (code === 429) return T('errBusy', 'Too many presses. Try again in a moment.');
    if (code === 409) return T('errHa', 'Home Assistant isn’t connected yet.');
    if (code === 400) return T('errGone', 'That isn’t saved on the Pi any more.');
    return T('errPi', 'Couldn’t reach the Pi. Nothing changed.');
  }

  function post(path, body, cb) {
    if (!C || !C.live || typeof C.live.post !== 'function') { cb('live updates are off', null, 0); return; }
    C.live.post(path, body, cb);
  }

  function applyScene(id) {
    var s = find(scenesOf(data), id);
    if (!s) return;
    var mine = { id: id, at: now() };
    pendingScene = mine;
    setNote(T('sending', 'Sending…'), 'ok');
    redraw();
    post('/ambience/scene', { id: id }, safe(function (err, r, code) {
      // Another scene went after this one: its answer is the one to show.
      // (The Pi's push may already have confirmed this one: pendingScene is
      // null then, and the answer still says how it went.)
      if (pendingScene && pendingScene !== mine) return;
      pendingScene = null;
      if (err) {
        setNote(failText(err, code), 'bad');
      } else if (r.result === 'failed') {
        setNote(T('errFailed', 'No light answered. Nothing changed.'), 'bad');
      } else if (r.result === 'partial') {
        var miss = [];
        for (var i = 0; i < list(r.missing).length; i++) miss.push(str(r.missing[i], 40));
        setNote(T(miss.length > 1 ? 'didntAnswerMany' : 'didntAnswer', '{names} didn’t answer', { names: names(miss) }), 'warn');
      } else {
        setNote(T('sceneOn', '{name} is on', { name: s.name }), 'ok');
      }
      redraw();
    }));
  }

  // dir: -1 or +1 (Left / Right), or 0 for OK (on or off).
  function changeLight(id, dir) {
    var l = find(lightsOf(data), id);
    if (!l) return;
    if (!l.reachable) { setNote(T('lightGone', '{name} isn’t answering.', { name: l.name }), 'warn'); return; }
    if (dir && l.kind === 'switch') return;
    var t = now();
    var st = steps[id] || { at: 0, streak: 0 };
    st.streak = dir && t - st.at < 260 ? st.streak + 1 : 0;
    st.at = t;
    steps[id] = st;
    var step = st.streak >= 3 ? 20 : 10;
    var on, pct;
    if (!dir) { on = !l.on; pct = on ? (l.kind === 'switch' ? 100 : 0) : 0; }
    else {
      // To the next step of 10 that way (85 goes to 90 or 80).
      var base = l.on ? l.pct : 0;
      var from = dir > 0 ? Math.floor(base / 10) * 10 : Math.ceil(base / 10) * 10;
      pct = Math.max(0, Math.min(100, from + dir * step));
      if (dir > 0 && pct < 10) pct = 10;
      on = pct > 0;
    }
    sendLight(id, l, on, pct, dir, t);
  }

  // Shows the light's new state at once and sends it (a level after the
  // arrows, or a finger, rest SEND_MS). level: 0 for an on/off, else a level.
  function sendLight(id, l, on, pct, level, t) {
    var p = pendingLight[id] || {};
    if (p.timer) clearTimeout(p.timer);
    // An "on" from OK keeps the level the Pi knew (pct 0 here means "as it was").
    var showPct = on ? (pct || (l.kind === 'switch' ? 100 : Math.max(10, lastPct(id)))) : 0;
    pendingLight[id] = { on: on, pct: showPct, at: t, timer: null, seq: (p.seq || 0) + 1 };
    paintRow(id);
    var dir = level;
    var body = { id: id };
    if (!dir) body.on = on;
    else if (on) body.pct = pct;
    else body.on = false;
    var seq = pendingLight[id].seq;
    pendingLight[id].timer = setTimeout(function () {
      if (!pendingLight[id] || pendingLight[id].seq !== seq) return;
      pendingLight[id].timer = null;
      post('/ambience/light', body, safe(function (err, r, code) {
        var cur = pendingLight[id];
        if (!cur || cur.seq !== seq) return;
        delete pendingLight[id];
        if (err) setNote(failText(err, code), 'bad');
        else if (r.result === 'no-answer') setNote(T('lightGone', '{name} isn’t answering.', { name: l.name }), 'warn');
        else if (r.result === 'refused') setNote(T('errRefused', 'Home Assistant refused that.'), 'bad');
        else if (data && isArr(data.lights)) {
          // Hold what the Pi said until its push lands.
          for (var i = 0; i < data.lights.length; i++) {
            if (data.lights[i].id === id) { data.lights[i].on = r.on === true; data.lights[i].pct = typeof r.pct === 'number' ? r.pct : data.lights[i].pct; }
          }
        }
        redraw();
      }));
    }, dir ? SEND_MS : 0);
  }

  var known = {};
  function lastPct(id) { return known[id] || 60; }

  // Tablet mode (ctx.tablet; no remote): a finger on a light's bar sets its
  // level where it touches, and a drag scrubs it. Never an on/off: the touch
  // is kept from becoming the click that the hub treats as OK. A tap on the
  // name still turns it on or off, as OK does. Chrome 52: touch events and a
  // mouse fallback, no Pointer Events.
  function setLightAt(id, rect, x) {
    var l = find(lightsOf(data), id);
    if (!l || l.kind === 'switch') return;
    if (!l.reachable) { setNote(T('lightGone', '{name} isn’t answering.', { name: l.name }), 'warn'); return; }
    var pct = Math.round(Math.max(0, Math.min(1, (x - rect.left) / (rect.width || 1))) * 100);
    sendLight(id, l, true, Math.max(1, pct), 1, now());
  }

  function barOf(node) {
    for (var n = node; n && n.getAttribute; n = n.parentNode) {
      if (hasClass(n, 'am-bar') || hasClass(n, 'am-lcard-track')) {
        var track = hasClass(n, 'am-bar') ? n.parentNode : n;
        var bar = hasClass(n, 'am-bar') ? n : n.firstChild;
        var row = track && track.parentNode;
        var id = row && row.getAttribute ? row.getAttribute('data-light') : null;
        return id && bar && !hasClass(bar, 'am-bar-none') ? { bar: bar, row: row, id: id } : null;
      }
      if (hasClass(n, 'panel-body')) return null;
    }
    return null;
  }

  function touchBars(body) {
    if (body.__amTouch) return;
    body.__amTouch = true;
    var mouse = null;
    // The bar is drawn again on every move, so the finger's own target
    // (which keeps getting its touch events) carries the drag. Nothing is
    // stopped at the press: a finger that goes mostly up or down is a swipe
    // and scrolls the panel (app/tablet.css, Touch scrolling); one that goes
    // sideways scrubs the level, and a tap sets it where it lifts.
    body.addEventListener('touchstart', function (e) {
      var b = page && C && C.tablet ? barOf(e.target) : null;
      if (!b || !e.touches || e.touches.length !== 1) return;
      var rect = b.bar.getBoundingClientRect();
      var node = e.target;
      var x0 = e.touches[0].clientX;
      var y0 = e.touches[0].clientY;
      var how = '';                      // '', 'scrub' or 'swipe'
      var lastX = x0;
      function move(ev) {
        if (!ev.touches || !ev.touches.length) return;
        var t = ev.touches[0];
        lastX = t.clientX;
        if (!how) {
          var dx = Math.abs(t.clientX - x0);
          var dy = Math.abs(t.clientY - y0);
          if (dx < 8 && dy < 8) return;
          how = dy > dx ? 'swipe' : 'scrub';
          if (how === 'swipe') { stop(); return; }
          if (C.focus) C.focus(b.row);
        }
        ev.preventDefault();
        setLightAt(b.id, rect, t.clientX);
      }
      function end(ev) {
        stop();
        if (ev.type === 'touchcancel') return;
        if (ev.cancelable) ev.preventDefault();      // no click after it
        if (!how) {
          if (C.focus) C.focus(b.row);
          setLightAt(b.id, rect, ev.changedTouches && ev.changedTouches.length ? ev.changedTouches[0].clientX : lastX);
        }
      }
      function stop() {
        node.removeEventListener('touchmove', move);
        node.removeEventListener('touchend', end);
        node.removeEventListener('touchcancel', end);
      }
      node.addEventListener('touchmove', move);
      node.addEventListener('touchend', end);
      node.addEventListener('touchcancel', end);
    });
    body.addEventListener('mousedown', function (e) {
      var b = page && C && C.tablet ? barOf(e.target) : null;
      if (!b) return;
      e.preventDefault();
      mouse = { id: b.id, rect: b.bar.getBoundingClientRect() };
      if (C.focus) C.focus(b.row);
      setLightAt(mouse.id, mouse.rect, e.clientX);
    });
    document.addEventListener('mousemove', function (e) { if (mouse && page) setLightAt(mouse.id, mouse.rect, e.clientX); });
    document.addEventListener('mouseup', function () { mouse = null; });
    // The click that follows a press on a bar is not an OK.
    body.addEventListener('click', function (e) {
      if (page && C && C.tablet && barOf(e.target)) e.stopPropagation();
      // A finger on a look's star stars it (or takes the star off), not sets it.
      for (var n = e.target; page && C && C.tablet && n && n.getAttribute && !hasClass(n, 'am-lk'); n = n.parentNode) {
        var st = n.getAttribute('data-lk-star');
        if (!st) continue;
        e.stopPropagation();
        if (C.focus && n.parentNode) C.focus(n.parentNode);
        pressFav(st);
        return;
      }
      // A finger on a part's color dot sets that color (not an on/off).
      var dot = page && C && C.tablet && e.target && e.target.getAttribute ? e.target.getAttribute('data-part-color') : null;
      var card = dot ? e.target.parentNode && e.target.parentNode.parentNode : null;
      if (dot && card && card.getAttribute && card.getAttribute('data-part')) {
        e.stopPropagation();
        if (C.focus) C.focus(card);
        changePart(card.getAttribute('data-part'), 0, dot);
      }
    });
  }

  // Repaints one light's row in place while the arrows are held (the
  // element stays, so focus stays on it).
  function paintRow(id) {
    if (!page) return;
    var l = find(lightsOf(data), id);
    if (!l) return;
    for (var i = 0; i < page.rows.length; i++) {
      var row = page.rows[i];
      if (row.getAttribute('data-light') !== id) continue;
      var focused = hasClass(row, 'is-focused');
      var fresh = lightCard(document.createElement('div'), l, '');
      row.className = fresh.className + (focused ? ' is-focused' : '');
      while (row.firstChild) row.removeChild(row.firstChild);
      while (fresh.firstChild) row.appendChild(fresh.firstChild);
    }
  }

  /* ---------- Now and Everything off ---------- */

  // The Pi's resource "vibes" (pi/vibes.js): one cell per owner (the wall,
  // the floor lamp and bars, the room lights, the Pi's speaker), with names
  // in both languages. The panel opens on it: a small picture of the room,
  // the four cells, and Everything off. OK on Everything off posts
  // /vibes/off (the wall, lamp, bars, every room light, a mood's sound and
  // Follow music; never Spotify); for UNDO_MS the button reads "Everything
  // is off. Undo" and OK posts /vibes/undo. An older Pi sends no "vibes":
  // the block stays away.
  var vibes = null;          // the last "vibes" data, or null
  var offAsk = null;         // { what: 'off'|'undo', at } while a press is on its way
  var undoAt = 0;            // local time Undo was first offered (this screen's clock)
  var undoMine = false;      // this screen pressed Everything off (Undo shows even if a light didn't answer)
  var undoTimer = null;
  var UNDO_MS = 10000;
  var MOTION_EN = { still: 'Still', breathe: 'Breathes', twinkle: 'Twinkles', flicker: 'Flickers', drift: 'Drifts', chase: 'Chases',
    flash: 'Flashes', cycle: 'Cycles colors', beat: 'On the beat', timelapse: 'Changes over minutes', moving: 'Moves' };
  var BY_EN = { mood: 'Mood', fx: 'Wall effect', follow: 'Follow music', hub: 'Hub', vibes: 'Vibes', preset: 'Preset', music: 'Music lights' };

  function takeVibes(d) {
    vibes = d && typeof d === 'object' && d.wall && typeof d.wall === 'object' ? d : null;
    // Offered by the Pi: shown when this screen pressed it, or when everything
    // really is off (a screen opened later, or another screen's press); not
    // once something is on again.
    var offered = !!(vibes && vibes.undo) && (undoMine || !vibes.any);
    if (offered && !undoAt) undoAt = now();
    if (!offered && !(offAsk && offAsk.what === 'off')) { undoAt = 0; undoMine = false; }
    armUndo();
  }

  // Undo shows for UNDO_MS after it was first offered here, while the Pi still keeps it.
  function undoShown() { return !!undoAt && now() - undoAt < UNDO_MS && !!(vibes && vibes.undo) && (undoMine || !vibes.any); }
  function armUndo() {
    if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
    if (!undoShown()) return;
    undoTimer = setTimeout(safe(function () { undoTimer = null; undoAt = 0; undoMine = false; refresh(false); }), Math.max(50, UNDO_MS - (now() - undoAt)));
  }

  function nameIn(x) { return x ? (spanish() && x.es ? str(x.es, 60) : str(x.name, 60)) : ''; }
  function motionWord(m) { return T('mo.' + m, MOTION_EN[m] || MOTION_EN.moving); }
  function byWord(b) { return BY_EN[b] ? T('by.' + b, BY_EN[b]) : ''; }
  function hexOr(c) { return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : ''; }

  // { lab, val, dot, note, kind } for each cell.
  function nowCells(n) {
    var w = n.wall || {}, l = n.lamps || {}, r = n.room || {}, so = n.sound || {};
    var cells = [];
    var wc = { lab: T('nowWall', 'Wall'), dot: '', note: '', kind: '' };
    if (w.state === 'on') { wc.val = nameIn(w); wc.dot = hexOr(w.color) || '#ffd6aa'; wc.note = motionWord(w.motion) + (byWord(w.by) ? ' · ' + byWord(w.by) : ''); }
    else if (w.state === 'gone') { wc.val = T('nowGone', 'Not answering'); wc.kind = 'bad'; }
    else if (w.state === 'outside') { wc.val = T('nowOutside', 'Changed outside'); wc.note = T('nowLetGo', 'The hub let go'); wc.kind = 'warn'; }
    else if (w.state === 'none') { wc.val = T('nowNotSet', 'Not set up'); wc.kind = 'quiet'; }
    else { wc.val = T('nowOff', 'Off'); wc.kind = 'quiet'; }
    cells.push(wc);
    var lc = { lab: T('looks', 'Floor lamp and bars'), dot: '', note: '', kind: '' };
    if (l.state === 'on') { lc.val = nameIn(l); lc.dot = hexOr(l.color) || '#ffd6aa'; lc.note = motionWord(l.motion) + (byWord(l.by) ? ' · ' + byWord(l.by) : ''); }
    else if (l.state === 'follow' || l.state === 'music') { lc.val = l.state === 'follow' ? (l.ear === 'room' ? T('mode.room', 'Room mic') : T('followOn', 'Following music')) : T('nowMusic', 'Music lights'); lc.dot = '#f0b45a'; }
    else if (l.state === 'waiting') { lc.val = T('followWait', 'Waiting for music'); lc.kind = 'quiet'; }
    else if (l.state === 'outside') { lc.val = T('nowOutside', 'Changed outside'); lc.note = T('nowLetGo', 'The hub let go'); lc.kind = 'warn'; }
    else if (l.state === 'off') { lc.val = T('nowOff', 'Off'); lc.kind = 'quiet'; }
    else { lc.val = T('nowIdle', 'Not in use'); lc.kind = 'quiet'; }
    cells.push(lc);
    var on = r.on | 0, of = r.of | 0;
    var rc = { lab: T('lights', 'Room lights'), val: !of ? T('noLightsShort', 'No lights yet') : T('someOn', '{n} of {m} on', { n: on, m: of }),
      dot: on ? '#ffd9a0' : '', note: '', kind: on ? '' : 'quiet' };
    if (r.away) { rc.note = T('haAway', 'Home Assistant isn’t answering'); rc.kind = 'warn'; }
    else if (r.gone) rc.note = T('manyNotAnswering', '{n} lights aren’t answering', { n: r.gone });
    cells.push(rc);
    var sc = { lab: T('nowSound', 'Sound'), dot: '', note: '', kind: '' };
    if (so.state === 'mood') { sc.val = nameIn(so); sc.note = T('nowOwnSound', 'The mood’s own sound'); }
    else if (so.state === 'spotify') sc.val = T('nowSpotify', 'Spotify · Home Hub');
    else { sc.val = T('nowQuiet', 'Quiet'); sc.kind = 'quiet'; }
    cells.push(sc);
    return cells;
  }

  // A small picture of the room: the wall's three panels (guitar, drums,
  // mic) in the wall's colour, the floor lamp, both bars, and one dot per
  // room light (lit or not). Plain boxes: no SVG, no grid.
  function miniRoom(parent, n, lights) {
    var box = el('div', 'am-mini', parent);
    box.setAttribute('aria-hidden', 'true');
    var w = n.wall || {};
    var wallCol = w.state === 'on' ? (hexOr(w.color) || '#ffd6aa') : '';
    var wall = el('div', 'am-mini-wall' + (w.state === 'gone' ? ' is-gone' : w.state === 'outside' ? ' is-out' : ''), box);
    for (var i = 0; i < 3; i++) {
      var p = el('i', 'am-mini-panel' + (wallCol ? ' is-lit' : ''), wall);
      if (wallCol) { p.style.backgroundColor = rgba(wallCol, 0.85); p.style.boxShadow = '0 0 0.5rem ' + rgba(wallCol, 0.55); }
    }
    var l = n.lamps || {};
    var lampCol = l.state === 'on' ? (hexOr(l.color) || '#ffd6aa') : (l.state === 'follow' || l.state === 'music') ? '#f0b45a' : '';
    var floor = el('div', 'am-mini-floor', box);
    var parts = ['bar', 'lamp', 'bulbs', 'bar'];
    for (var k = 0; k < parts.length; k++) {
      if (parts[k] === 'bulbs') {
        var bs = el('span', 'am-mini-bulbs', floor);
        for (var j = 0; j < lights.length && j < 4; j++) el('i', 'am-mini-bulb' + (lights[j].on ? ' is-on' : ''), bs);
        continue;
      }
      var s = el('i', 'am-mini-' + parts[k] + (lampCol ? ' is-lit' : ''), floor);
      if (lampCol) s.style.backgroundColor = rgba(lampCol, 0.9);
    }
    return box;
  }

  // The block. Returns true when it drew one.
  function nowSection(root, v) {
    if (!vibes) return false;
    var sec = el('div', 'am-now', root);
    sec.setAttribute('role', 'group');
    sec.setAttribute('aria-label', T('now', 'Now'));
    miniRoom(sec, vibes, v.lights || []);
    var cellsBox = el('div', 'am-now-cells', sec);
    var cells = nowCells(vibes);
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var cell = el('div', 'am-now-cell' + (c.kind ? ' is-' + c.kind : ''), cellsBox);
      el('div', 'am-now-lab', cell, c.lab);
      var val = el('div', 'am-now-val', cell);
      if (c.dot) el('i', 'am-now-dot', val).style.backgroundColor = c.dot;
      el('span', 'am-now-tx', val, c.val);
      if (c.note) el('div', 'am-now-note', cell, c.note);
    }
    el('div', 'am-lclear', cellsBox);
    var undo = undoShown();
    var sending = !!offAsk && now() - offAsk.at < PENDING_MS;
    var btn = el('div', 'f am-off' + (undo ? ' is-undo' : '') + (sending ? ' is-pending' : '') + (!vibes.any && !undo ? ' is-quiet' : ''), sec);
    btn.setAttribute('role', 'button');
    btn.setAttribute('data-key', 'vibes:off');
    btn.setAttribute('data-vibes', undo ? 'undo' : 'off');
    glyph('power', 'am-off-icon', btn);
    var words = el('span', 'am-off-words', btn);
    if (undo) {
      el('span', 'am-off-tx', words, T('nowAllOffDone', 'Everything is off'));
      el('span', 'am-off-undo', words, T('nowUndo', 'Undo'));
    } else {
      el('span', 'am-off-tx', words, sending ? T('sending', 'Sending…') : T('nowAllOff', 'Everything off'));
    }
    el('div', 'am-lclear', sec);
    page.off = btn;
    return true;
  }

  /* ---------- Looks: every whole-room look in one place (pi/roomlooks.js) ---------- */

  // The Pi's vibes.roomLooks: { looks: [{ id, name, es, color, sw (up to four
  // swatches), mo (how the wall moves: still, drift, twinkle, beat...), mu
  // (moves with sound), k (mood, effect, preset or lights), w (the wall's mood
  // or effect id), l (the lamp and bars preset it pairs with) }], parts:
  // [{ id, name, es }] (Wall, Lamp, Bars, Kitchen), include: { part: true|false },
  // can: { part: true|false } (set up on this Pi), favs: [look ids], last }.
  //
  // The Room switch (Ian 12-10) leads the header: OK posts /vibes/power { on }.
  // Off turns the wall, floor lamp, bars and kitchen off (whatever the four
  // part switches say); on puts the last look back (Night light before any).
  // Shown only when the Pi sends power (an older Pi does not).
  //
  // One section: the four part switches (role=switch; OK posts /vibes/include
  // { part, on }; a part switched off is left exactly as it is), the filters
  // (All, Still, Moving, With music, Favourites; the pick is kept on this
  // screen) and Pick favourites (OK on a look then stars it; Back ends it),
  // then the looks as cards in rows (OK posts /vibes/look { id }: the look on
  // every part switched on). Only the first screenful is drawn; "N more"
  // draws the next (the TV draws little at a time). A star is app-wide
  // (/vibes/fav { id, on }), like the switches. The look on now is found from
  // Now's wall and lamp (the last look picked wins a tie). Nothing here runs
  // by itself.
  var roomAsk = null;       // { id, at } a look on its way
  var powAsk = null;        // { on, at } the Room switch on its way
  var incAsk = {};          // part -> { on, at } a switch on its way
  var favAsk = {};          // look id -> { on, at } a star on its way
  var favEdit = false;      // Pick favourites is on: OK on a look stars it
  var favKeep = {};         // looks un-starred while picking: they stay under Favourites until picking ends
  var looksShown = 0;       // cards drawn past the first screenful ("N more")
  var lastLook = '';        // the data-key focused last in the section (for Up and Down back to it)
  var filter = null;        // 'all', 'still', 'moving', 'music' or 'favs' (read once from this screen)
  var FILTER_KEY = 'homeHub.vibes.looksFilter.v1';
  var FILTERS = ['all', 'still', 'moving', 'music', 'favs'];
  var FILTER_EN = { all: 'All', still: 'Still', moving: 'Moving', music: 'With music', favs: 'Favourites' };

  function roomOf() {
    var r = vibes && vibes.roomLooks;
    if (!r || typeof r !== 'object' || !isArr(r.looks) || !r.looks.length || !isArr(r.parts)) return null;
    return r;
  }

  function incShown(r, id) {
    var a = incAsk[id];
    if (a && now() - a.at < PENDING_MS) return a.on;
    return !!(r.include && r.include[id] === true);
  }

  function powShown(r) {
    if (powAsk && now() - powAsk.at < PENDING_MS) return powAsk.on;
    return r.power === 'on';
  }

  function roomParts(r) {
    var out = [];
    for (var i = 0; i < r.parts.length && out.length < 6; i++) {
      var p = r.parts[i];
      if (p && typeof p.id === 'string') out.push({ id: p.id, name: str(p.name, 24), es: str(p.es, 24) || str(p.name, 24) });
    }
    return out;
  }

  function roomLooks(r) {
    var out = [];
    for (var i = 0; i < r.looks.length && out.length < 120; i++) {
      var l = r.looks[i];
      if (!l || typeof l.id !== 'string' || typeof l.name !== 'string') continue;
      var sw = [];
      var raw = list(l.sw);
      for (var k = 0; k < raw.length && sw.length < 4; k++) if (hexOr(raw[k])) sw.push(raw[k]);
      out.push({ id: l.id, name: str(l.name, 40), es: str(l.es, 48) || str(l.name, 40), color: hexOr(l.color) || sw[0] || '#ffd6aa', sw: sw,
        mo: typeof l.mo === 'string' ? str(l.mo, 16) : 'still', mu: l.mu === true, k: str(l.k, 12) || 'mood', w: str(l.w, 40), l: str(l.l, 48) });
    }
    return out;
  }

  function lookOf(r, id) {
    var all = roomLooks(r);
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function isFav(r, id) {
    var a = favAsk[id];
    if (a && now() - a.at < PENDING_MS) return a.on;
    var f = list(r.favs);
    for (var i = 0; i < f.length; i++) if (f[i] === id) return true;
    return false;
  }

  // Still, Moving or With music: one each, so the three filters split the looks.
  function moveOf(l) { return l.mu ? 'music' : l.mo === 'still' ? 'still' : 'moving'; }
  function passes(r, l, f) { return f === 'all' || (f === 'favs' ? isFav(r, l.id) || (favEdit && favKeep[l.id] === true) : moveOf(l) === f); }

  function filterNow() {
    if (!filter) {
      var f = lsGet(FILTER_KEY);
      filter = typeof f === 'string' && FILTERS.indexOf(f) >= 0 ? f : 'all';
    }
    return filter;
  }

  // The look on now. Each look scores 2 when the wall shows its mood or
  // effect (a mood look for a mood, any other look for an effect: the Aurora
  // mood and the Aurora effect share an id) and 1 when the lamp and bars show
  // its preset. The last look picked wins while any of it still shows (so a
  // look set with the Wall switched off is still the one on); otherwise the
  // highest score, the first in the list on a tie.
  function activeLook(r, all) {
    if (roomAsk && now() - roomAsk.at < PENDING_MS) return roomAsk.id;
    var w = (vibes && vibes.wall) || {}, lp = (vibes && vibes.lamps) || {};
    var wid = w.state === 'on' && typeof w.id === 'string' ? w.id : '';
    var wfx = w.kind === 'fx';
    var lid = lp.state === 'on' && typeof lp.id === 'string' ? lp.id : '';
    var last = r.last && typeof r.last.id === 'string' ? r.last.id : '';
    var best = '', top = 0;
    for (var i = 0; i < all.length; i++) {
      var l = all[i];
      var score = (wid && l.w === wid && wfx === (l.k !== 'mood') ? 2 : 0) +
        (lid && (lid === l.l || lid === 'room-' + l.id || lid === 'room-' + l.id + '-lamp' || lid === 'room-' + l.id + '-bars') ? 1 : 0);
      if (score && l.id === last) return last;
      if (score > top) { top = score; best = l.id; }
    }
    return best;
  }

  // "Wall · Lamp · Kitchen": what a look changes now.
  function roomWhat(r) {
    var ps = roomParts(r), on = [];
    for (var i = 0; i < ps.length; i++) if (incShown(r, ps[i].id)) on.push(lookName(ps[i]));
    return on.length ? on.join(' · ') : T('roomNone', 'Switch on a part first');
  }

  // A soft gradient through the look's swatches, left to right.
  function paintBand(node, sw, color) {
    var stops = sw.length ? sw.slice() : [color];
    if (stops.length === 1) stops.push(stops[0]);
    node.style.background = '-webkit-linear-gradient(left, ' + stops.join(', ') + ')';
    node.style.background = 'linear-gradient(to right, ' + stops.join(', ') + ')';
  }

  // How it moves, drawn small: a dot (still), three waves (moving), three
  // bars (with music). Plain boxes, no font glyphs.
  function moveMark(parent, kind) {
    var m = el('span', 'am-lk-mark am-lk-' + kind, parent);
    m.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < (kind === 'still' ? 1 : 3); i++) el('i', '', m);
    return m;
  }

  function lookCard(grid, r, l, active) {
    var cell = el('div', 'am-lkcell', grid);
    var fav = isFav(r, l.id);
    var sending = !!roomAsk && roomAsk.id === l.id && now() - roomAsk.at < PENDING_MS;
    var on = l.id === active;
    var card = el('div', 'f am-lk' + (on ? ' is-active' : '') + (sending ? ' is-pending' : '') + (fav ? ' is-fav' : ''), cell);
    card.setAttribute('role', 'button');
    card.setAttribute('data-key', 'lk:' + l.id);
    card.setAttribute('data-lk', l.id);
    var tint = el('i', 'am-lk-tint', card);
    tint.style.background = rgba(l.color, on ? 0.2 : 0.09);
    if (on) {
      var ring = el('i', 'am-lk-ring', card);
      ring.style.borderColor = rgba(l.color, 0.95);
      ring.style.boxShadow = '0 0 1rem ' + rgba(l.color, 0.45);
    }
    var band = el('span', 'am-lk-band', card);
    paintBand(band, l.sw, l.color);
    if (on) band.style.boxShadow = '0 0 0.7rem ' + rgba(l.color, 0.7);
    var star = glyph('star', 'am-lk-star' + (fav ? ' is-on' : ''), card);
    star.setAttribute('data-lk-star', l.id);
    var words = el('span', 'am-lk-words', card);
    el('span', 'am-lk-name', words, lookName(l));
    var how = el('span', 'am-lk-how', words);
    if (sending) el('span', 'am-lk-tx', how, T('sending', 'Sending…'));
    else {
      moveMark(how, moveOf(l));
      el('span', 'am-lk-tx', how, on ? T('onNow', 'On now') : l.mu ? T('looksMusic', 'With music') : motionWord(l.mo));
    }
    page.lcards.push(card);
    return card;
  }

  function looksSection(root) {
    var r = roomOf();
    page.lsw = []; page.lflt = []; page.lcards = [];
    if (!r) return false;
    var all = roomLooks(r);
    var f = filterNow();
    var sec = el('div', 'am-sec am-sec-lk' + (favEdit ? ' is-editing' : ''), root);
    sec.setAttribute('role', 'group');
    sec.setAttribute('aria-label', T('looksTitle', 'Looks'));
    var head = el('div', 'am-lhead', sec);
    var lab = el('div', 'am-label am-lhead-lab', head, T('looksTitle', 'Looks'));
    el('span', 'am-label-count', lab, String(all.length));
    // The Room switch: the whole room off, or the last look back on.
    if (r.power === 'on' || r.power === 'off') {
      var pon = powShown(r);
      var ppend = !!powAsk && now() - powAsk.at < PENDING_MS;
      var pw = el('div', 'f am-rpow' + (pon ? ' is-on' : ' is-off') + (ppend ? ' is-pending' : ''), head);
      pw.setAttribute('role', 'switch');
      pw.setAttribute('aria-checked', pon ? 'true' : 'false');
      pw.setAttribute('data-key', 'inc:power');
      pw.setAttribute('data-inc', 'power');
      var trk = el('i', 'am-rpow-trk', pw);
      el('i', 'am-rpow-knob', trk);
      el('span', 'am-rpow-name', pw, T('roomPower', 'Room'));
      el('span', 'am-rpow-st', pw, ppend ? T('sending', 'Sending…') : pon ? T('roomPowerOn', 'On') : T('roomPowerOff', 'Off'));
      page.lsw.push(pw);
    }
    // The part switches: what a look changes.
    var tg = el('div', 'am-rtogs', head);
    tg.setAttribute('role', 'group');
    tg.setAttribute('aria-label', T('roomIncludes', 'What it changes'));
    el('span', 'am-rtogs-lead', tg, T('looksSets', 'Sets'));
    var ps = roomParts(r);
    for (var j = 0; j < ps.length; j++) {
      var inc = incShown(r, ps[j].id);
      var na = !!(r.can && r.can[ps[j].id] === false);
      var pend = !!incAsk[ps[j].id] && now() - incAsk[ps[j].id].at < PENDING_MS;
      var t = el('div', 'f am-rtog' + (inc ? ' is-on' : ' is-off') + (na ? ' is-na' : '') + (pend ? ' is-pending' : ''), tg);
      t.setAttribute('role', 'switch');
      t.setAttribute('aria-checked', inc ? 'true' : 'false');
      t.setAttribute('data-key', 'inc:' + ps[j].id);
      t.setAttribute('data-inc', ps[j].id);
      el('i', 'am-rtog-box', t);
      el('span', 'am-rtog-tx', t, lookName(ps[j]));
      page.lsw.push(t);
    }
    // Follow music (Off, Room mic, Pi music): what moves with the sound.
    followSection(sec, true);
    // The filters, then Pick favourites.
    var fr = el('div', 'am-lfilters', sec);
    fr.setAttribute('role', 'radiogroup');
    fr.setAttribute('aria-label', T('looksFilter', 'Show'));
    for (var i = 0; i < FILTERS.length; i++) {
      var id = FILTERS[i], n = 0;
      for (var k = 0; k < all.length; k++) if (id === 'favs' ? isFav(r, all[k].id) : passes(r, all[k], id)) n++;
      var chip = el('div', 'f am-lf' + (id === f ? ' is-on' : ''), fr);
      chip.setAttribute('role', 'radio');
      chip.setAttribute('aria-checked', id === f ? 'true' : 'false');
      chip.setAttribute('data-key', 'lf:' + id);
      chip.setAttribute('data-lf', id);
      if (id === 'favs') glyph('star', 'am-lf-star', chip);
      el('span', 'am-lf-tx', chip, T('lf.' + id, FILTER_EN[id]));
      el('span', 'am-lf-n', chip, String(n));
      page.lflt.push(chip);
    }
    var ed = el('div', 'f am-lf am-lf-edit' + (favEdit ? ' is-on' : ''), fr);
    ed.setAttribute('role', 'switch');
    ed.setAttribute('aria-checked', favEdit ? 'true' : 'false');
    ed.setAttribute('data-key', 'lf:edit');
    ed.setAttribute('data-lf', 'edit');
    el('span', 'am-lf-tx', ed, favEdit ? T('looksEditDone', 'Done picking') : T('looksEdit', 'Pick favourites'));
    page.lflt.push(ed);
    // The looks.
    var shown = [];
    for (var a = 0; a < all.length; a++) if (passes(r, all[a], f)) shown.push(all[a]);
    var active = activeLook(r, all);
    if (!shown.length) {
      el('div', 'am-lempty', sec, f === 'favs' ? T('looksNoFavs', 'No favourites yet. Choose Pick favourites, then OK on a look to star it.') : T('looksNone', 'No looks here yet.'));
      return true;
    }
    var grid = el('div', 'am-lgrid', sec);
    var first = page.full ? 15 : 12;
    var upto = Math.min(shown.length, first + looksShown);
    // The look on now is always drawn.
    for (var b = upto; b < shown.length; b++) if (shown[b].id === active) upto = b + 1;
    for (var c = 0; c < upto; c++) lookCard(grid, r, shown[c], active);
    if (upto < shown.length) {
      var cell = el('div', 'am-lkcell', grid);
      var more = el('div', 'f am-lmore', cell);
      more.setAttribute('role', 'button');
      more.setAttribute('data-key', 'lmore');
      more.setAttribute('data-lmore', '1');
      el('span', 'am-lmore-n', more, '+' + (shown.length - upto));
      el('span', 'am-lmore-tx', more, T('looksMore', 'more looks'));
      page.lcards.push(more);
    }
    return true;
  }

  // The first focus when the panel opens: the look on now, else the chosen filter.
  function looksFirst() {
    if (!page || !page.lflt || !page.lflt.length) return null;
    for (var i = 0; i < page.lcards.length; i++) if (hasClass(page.lcards[i], 'is-active')) return page.lcards[i];
    for (var k = 0; k < page.lflt.length; k++) if (hasClass(page.lflt[k], 'is-on')) return page.lflt[k];
    return page.lflt[0];
  }

  // Back into the section from below: the card focused last, else the look on now, else the first card.
  function looksBack() {
    if (!page || !page.lflt || !page.lflt.length) return null;
    var c = page.lcards;
    for (var i = 0; i < c.length; i++) if (c[i].getAttribute('data-key') === lastLook) return c[i];
    for (var k = 0; k < c.length; k++) if (hasClass(c[k], 'is-active')) return c[k];
    return c[0] || looksFilterOn();
  }
  // Into the section from above: the part switches.
  function looksTop() { return page && page.lsw && page.lsw.length ? page.lsw[0] : looksFilterOn(); }
  function looksFilterOn() {
    if (!page || !page.lflt) return null;
    for (var i = 0; i < page.lflt.length; i++) if (hasClass(page.lflt[i], 'is-on') && page.lflt[i].getAttribute('data-lf') !== 'edit') return page.lflt[i];
    return page.lflt[0] || null;
  }

  // Up, Down, Left and Right inside the section. below: what Down leaves to.
  function looksMove(dir, from, below) {
    var sw = page.lsw, fl = page.lflt, c = page.lcards;
    var at = sw.indexOf(from);
    if (at >= 0) {
      if (dir === 'left') return at > 0 ? sw[at - 1] : true;
      if (dir === 'right') return at < sw.length - 1 ? sw[at + 1] : true;
      if (dir === 'up') return page.off || undefined;
      return followTop() || looksFilterOn() || c[0] || below || true;
    }
    at = fl.indexOf(from);
    if (at >= 0) {
      if (dir === 'left') return at > 0 ? fl[at - 1] : true;
      if (dir === 'right') return at < fl.length - 1 ? fl[at + 1] : true;
      if (dir === 'up') return followBottom() || sw[0] || page.off || undefined;
      var back = null;
      for (var i = 0; i < c.length; i++) if (c[i].getAttribute('data-key') === lastLook) back = c[i];
      return back || c[0] || below || true;
    }
    at = c.indexOf(from);
    if (at < 0) return undefined;
    // A row is the cards that share a top edge (the screen's width decides how many).
    var top = from.offsetTop, cols = 0;
    for (var k = 0; k < c.length; k++) if (c[k].offsetTop === c[0].offsetTop) cols++;
    cols = Math.max(1, cols);
    var col = at % cols;
    if (dir === 'left') return col > 0 ? c[at - 1] : true;
    if (dir === 'right') return col < cols - 1 && at < c.length - 1 && c[at + 1].offsetTop === top ? c[at + 1] : true;
    if (dir === 'up') return at - cols >= 0 ? c[at - cols] : looksFilterOn() || true;
    if (at + cols < c.length) return c[at + cols];
    // The last row is short: Down from above its end goes to its last card.
    if (Math.floor(at / cols) < Math.floor((c.length - 1) / cols)) return c[c.length - 1];
    return below || true;
  }

  function roomHint(target) {
    var r = roomOf();
    if (!r) return '';
    var id = target.getAttribute('data-inc');
    if (id === 'power') {
      if (powShown(r)) return T('hintPowerOn', 'OK turns off the wall, floor lamp, bars and kitchen');
      var nx = lookOf(r, r.next);
      return T('hintPowerOff', 'OK puts {name} back on the whole room', { name: nx ? lookName(nx) : T('roomPowerLast', 'the last look') });
    }
    if (id) {
      var ps = roomParts(r), name = id;
      for (var i = 0; i < ps.length; i++) if (ps[i].id === id) name = lookName(ps[i]);
      if (r.can && r.can[id] === false) return T('hintIncNa', '{name} isn’t set up on the Pi yet, so a look skips it', { name: name });
      return incShown(r, id) ? T('hintIncOn', 'OK leaves {name} out: a look won’t touch it', { name: name })
        : T('hintIncOff', 'OK lets a look change {name} too', { name: name });
    }
    var f = target.getAttribute('data-lf');
    if (f === 'edit') return favEdit ? T('hintEditDone', 'OK stops picking favourites') : T('hintEdit', 'OK, then OK on a look stars it (or takes the star off)');
    if (f) return T('hintFilter', 'OK shows these looks');
    if (target.getAttribute('data-lmore')) return T('hintMore', 'OK shows more looks');
    var l = lookOf(r, target.getAttribute('data-lk'));
    if (!l) return '';
    if (favEdit) return isFav(r, l.id) ? T('hintUnstar', 'OK takes the star off {name}', { name: lookName(l) }) : T('hintStar', 'OK stars {name}', { name: lookName(l) });
    return T('hintLookSet', 'OK sets it on: {parts}', { parts: roomWhat(r) });
  }

  function applyRoom(id) {
    var r = roomOf();
    if (!r || (roomAsk && now() - roomAsk.at < PENDING_MS)) return;
    var ps = roomParts(r), any = false;
    var l = lookOf(r, id);
    var name = l ? lookName(l) : id;
    for (var i = 0; i < ps.length; i++) if (incShown(r, ps[i].id)) any = true;
    if (!any) { setNote(T('roomNone', 'Switch on a part first'), 'warn'); return; }
    var mine = { id: id, at: now() };
    roomAsk = mine;
    setNote(T('sending', 'Sending…'), 'ok');
    redraw();
    post('/vibes/look', { id: id }, safe(function (err, res, code) {
      if (roomAsk !== mine) return;
      roomAsk = null;
      if (err || !res) setNote(failText(err, code), 'bad');
      else {
        if (res.vibes) takeVibes(res.vibes);
        if (res.result === 'busy') setNote(T('nowBusy', 'Still working on it. Try again in a moment.'), 'warn');
        else if (res.result === 'ok') setNote(T('roomOk', '{name} is on', { name: name }), 'ok');
        else setNote(T('roomPart', '{name} is on, but some lights didn’t answer', { name: name }), 'warn');
      }
      redraw();
    }));
  }

  // The Room switch: moves at once, settles on the Pi's answer.
  function pressPower() {
    var r = roomOf();
    if (!r || (r.power !== 'on' && r.power !== 'off')) return;
    var mine = { on: !powShown(r), at: now() };
    powAsk = mine;
    setNote(T('sending', 'Sending…'), 'ok');
    redraw();
    post('/vibes/power', { on: mine.on }, safe(function (err, res, code) {
      if (powAsk !== mine) return;
      powAsk = null;
      if (err || !res) setNote(failText(err, code), 'bad');
      else {
        if (res.vibes) takeVibes(res.vibes);
        var good = res.result === 'ok' || res.result === 'skipped';
        if (res.result === 'busy') setNote(T('nowBusy', 'Still working on it. Try again in a moment.'), 'warn');
        else if (mine.on) {
          var l = lookOf(roomOf() || r, res.look);
          var name = l ? lookName(l) : T('roomPower', 'Room');
          setNote(good ? T('roomOk', '{name} is on', { name: name }) : T('roomPart', '{name} is on, but some lights didn’t answer', { name: name }), good ? 'ok' : 'warn');
        } else setNote(good ? T('roomPowerOffOk', 'Wall, lamp, bars and kitchen are off') : T('roomPowerOffPart', 'Some lights didn’t answer. The rest are off.'), good ? 'ok' : 'warn');
      }
      redraw();
    }));
  }

  function pressInc(id) {
    if (id === 'power') { pressPower(); return; }
    var r = roomOf();
    if (!r) return;
    var mine = { on: !incShown(r, id), at: now() };
    incAsk[id] = mine;
    redraw();
    post('/vibes/include', { part: id, on: mine.on }, safe(function (err, res, code) {
      if (incAsk[id] !== mine) return;
      delete incAsk[id];
      if (err || !res) setNote(failText(err, code), 'bad');
      else if (res.vibes) takeVibes(res.vibes);
      redraw();
    }));
  }

  // A star on or off: shown at once, kept by the Pi for every screen.
  function pressFav(id) {
    var r = roomOf();
    if (!r || !lookOf(r, id)) return;
    var mine = { on: !isFav(r, id), at: now() };
    favAsk[id] = mine;
    if (!mine.on) favKeep[id] = true;
    redraw();
    post('/vibes/fav', { id: id, on: mine.on }, safe(function (err, res, code) {
      if (favAsk[id] !== mine) return;
      delete favAsk[id];
      if (err || !res) setNote(failText(err, code), 'bad');
      else if (res.vibes) takeVibes(res.vibes);
      redraw();
    }));
  }

  function pressFilter(id) {
    if (id === 'edit') {
      favEdit = !favEdit;
      favKeep = {};
      setNote(favEdit ? T('looksEditOn', 'Picking favourites: OK on a look stars it. Back when done.') : T('looksEditOff', 'Favourites kept'), 'ok');
      redraw();
      return;
    }
    if (FILTERS.indexOf(id) < 0 || id === filterNow()) return;
    filter = id;
    favKeep = {};
    looksShown = 0;
    lastLook = '';
    lsSet(FILTER_KEY, id);
    redraw();
  }

  // "N more": the next screenful, focus on the first new card.
  function pressMore() {
    var at = page && page.lcards ? page.lcards.length - 1 : 0;
    looksShown += page && page.full ? 15 : 12;
    redraw();
    if (page && page.lcards[at] && C && C.focus) C.focus(page.lcards[at]);
  }

  function pressVibes(what) {
    if (offAsk && now() - offAsk.at < PENDING_MS) return;
    var mine = { what: what, at: now() };
    offAsk = mine;
    redraw();
    post('/vibes/' + what, {}, safe(function (err, r, code) {
      if (offAsk !== mine) return;
      offAsk = null;
      if (err || !r) setNote(failText(err, code), 'bad');
      else if (r.result === 'busy') setNote(T('nowBusy', 'Still working on it. Try again in a moment.'), 'warn');
      else {
        if (what === 'undo') { undoAt = 0; undoMine = false; }
        if (what === 'off' && r.vibes && r.vibes.undo) { undoMine = true; undoAt = now(); }
        if (r.vibes) takeVibes(r.vibes);
        if (what === 'off') {
          setNote(r.result === 'ok' ? T('nowOffOk', 'Everything is off. Undo for 10 seconds.') : T('nowOffPart', 'Some lights didn’t answer. The rest are off.'), r.result === 'ok' ? 'ok' : 'warn');
        } else {
          setNote(r.result === 'expired' ? T('nowUndoLate', 'Too late to undo. Nothing changed.') : r.result === 'ok' ? T('nowUndoOk', 'Put back as it was') : T('nowUndoPart', 'Put back, but some lights didn’t answer'), r.result === 'ok' ? 'ok' : 'warn');
        }
      }
      // Focus comes back to the button only if it was there (or nowhere) when the answer came.
      var was = page && page.off;
      while (was && was.getAttribute && !hasClass(was, 'am-page')) was = was.parentNode;
      var fx = was && was.querySelector ? was.querySelector('.is-focused') : null;
      var here = !fx || fx.getAttribute('data-key') === 'vibes:off';
      redraw();
      if (here && page && page.off && C && C.focus) C.focus(page.off);
    }));
  }

  /* ---------- Follow music (was Now Playing's "Lights follow") ---------- */

  // The Pi's music lights setting "follow" (its "lightlooks" resource says
  // where it stands; an older Pi says nothing and the section stays away),
  // and what it listens to, "ear": Room mic (the floor lamp and bars in
  // Govee's own music mode, the wall's effect with the board's mic) or Pi
  // music (the Pi's own music drives the lamp and bars, and the wall through
  // wall sync; Crescendo only here). One three-way switch, Off | Room mic |
  // Pi music (role=radiogroup), inside Looks under the part switches; an
  // older Pi without "ear" shows Off | Pi music. OK on one posts
  // /lights/follow { on, ear }. Off by default; nothing on the hub turns it
  // on but this switch (or Home Assistant's, or ./hub lights follow on).
  // When the Pi's answer says the plant wall is free (wall.ask), the section
  // asks which of the board's sound effects the wall should run, inline
  // (Crescendo first with Pi music): OK on one posts { on: true, fx }; "Not
  // now" or Back leaves the wall alone. While it is on, "Change wall effect"
  // posts { on: true, ask: true } (changes nothing on the Pi) and asks again
  // when the wall is free or holds Follow music's own effect. A wall in use
  // (wall.taken) is left as it is, and the section says so.
  var follow = null;        // true, false, or null (an older Pi: no section)
  var followAsk = null;     // { mode, at }: a tap on its way to the Pi ('off' | 'room' | 'pi')
  var FOLLOW_WAIT_MS = 12000;   // longer than live.js's post timeout (10 s), so a tap's answer always lands first
  var followPress = 0;      // counts switch taps, so an old tap's answer never opens the choices
  var menuPress = 0;        // counts "Change wall effect" taps
  var pick = null;          // the wall effect question: { effects, focus, sending, from } while open
  var followMsg = '';       // "The wall is in use..." while it is true
  var PICK_KEY = 'homeHub.nowplaying.wallfx.v1';   // the last effect picked (the first focus next time); Now Playing's key, kept
  var HEX_RE = /^#[0-9a-f]{6}$/i;
  var MODES = ['off', 'room', 'pi'];
  var MODE_EN = { off: 'Off', room: 'Room mic', pi: 'Pi music' };

  function lsGet(k) {
    try { var raw = window.localStorage && window.localStorage.getItem(k); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try { if (window.localStorage) window.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* not kept; fine */ }
  }

  function canFollow() {
    return typeof follow === 'boolean' && !!C && !!C.live && typeof C.live.post === 'function';
  }

  // Does the Pi know about Room mic (an "ear" in its lightlooks)?
  function hasEar() { return !!looks && (looks.ear === 'room' || looks.ear === 'pi'); }
  function earNow() { return looks && looks.ear === 'room' ? 'room' : 'pi'; }
  function modes() { return hasEar() ? MODES : ['off', 'pi']; }

  // Paused: follow is on, but the lamp or bars were set another way since, so
  // the next song leaves them alone until the switch is turned on again.
  // A paused switch shows off: OK on Room mic or Pi music turns it on (the Pi clears the pause).
  function followPaused() { return follow === true && !!looks && looks.followPaused === true; }
  function followLive() { return follow === true && !followPaused(); }

  // What the switch shows: a tap on its way, else the Pi's word.
  function followSending() { return !!followAsk && now() - followAsk.at < FOLLOW_WAIT_MS; }
  function modeLive() { return followLive() ? earNow() : 'off'; }
  function modeShown() { return followSending() ? followAsk.mode : modeLive(); }
  function followShown() { return modeShown() !== 'off'; }

  function takeFollow(d) {
    follow = d && typeof d === 'object' && typeof d.follow === 'boolean' ? d.follow : null;
    if (followAsk && modeLive() === followAsk.mode) followAsk = null;
    if (!followLive() && !followAsk) followMsg = '';
    // Switched off elsewhere (another screen, ./hub): no question left to answer.
    if (pick && follow !== true && !followAsk) pick = null;
  }

  // The Pi's list, checked: { id, name, es, desc, descEs, swatch, own }.
  function cleanEffects(raw) {
    var out = [];
    if (!raw || typeof raw.length !== 'number') return out;
    for (var i = 0; i < raw.length && out.length < 12; i++) {
      var e = raw[i];
      if (!e || typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(e.id) || typeof e.name !== 'string') continue;
      var sw = [];
      if (e.swatch && e.swatch.length) for (var k = 0; k < e.swatch.length && sw.length < 3; k++) if (typeof e.swatch[k] === 'string' && HEX_RE.test(e.swatch[k])) sw.push(e.swatch[k]);
      out.push({ id: e.id, name: str(e.name, 40), es: str(e.es, 48), desc: str(e.desc, 200), descEs: str(e.descEs, 240), swatch: sw });
    }
    return out;
  }

  function spanish() {
    try { return !!(window.HUB_I18N && typeof window.HUB_I18N.lang === 'function' && window.HUB_I18N.lang() === 'es'); } catch (e) { return false; }
  }
  function fxName(e) { return spanish() && e.es ? e.es : e.name; }
  function fxDesc(e) { return spanish() && e.descEs ? e.descEs : e.desc; }

  function effectById(id) {
    if (!pick) return null;
    for (var i = 0; i < pick.effects.length; i++) if (pick.effects[i].id === id) return pick.effects[i];
    return null;
  }

  // The words under the switch: Off, Paused, Room mic, Following music, waiting, or sending.
  function followState() {
    if (followSending()) return { word: T('sending', 'Sending…'), line: '', kind: 'wait' };
    if (follow !== true) return { word: T('followOff', 'Off'), line: T('followOffLine', 'Lights stay as you set them.'), kind: 'off' };
    if (followPaused()) return { word: T('followPaused', 'Paused'), line: T('followPausedLine', 'You set the lights another way. Turn it on to follow the music again.'), kind: 'paused' };
    if (earNow() === 'room') return { word: T('followRoom', 'Listening to the room'), line: T('followRoomLine', 'The floor lamp, bars and wall effect hear the room with their own mics.'), kind: 'on' };
    if (looks && looks.music === true) return { word: T('followOn', 'Following music'), line: T('followOnLine', 'The floor lamp and bars move with the music the Pi plays.'), kind: 'on' };
    return { word: T('followWait', 'Waiting for music'), line: T('followWaitLine', 'The lights move when music plays on the Pi.'), kind: 'wait' };
  }

  // The section: the three-way switch, "Change wall effect" beside it while
  // on, the state line, a line when the wall is in use, and the choices
  // inline when the Pi asks. Inside Looks (inLooks) it is a block under the
  // part switches; else (no looks from the Pi) a section of its own at the
  // end. Returns true when it drew one.
  function followSection(root, inLooks) {
    if (!canFollow() || (page && page.fl)) return false;
    var shown = modeShown();
    var st = followState();
    var sec = el('div', (inLooks ? 'am-lfollow' : 'am-sec') + ' am-sec-follow am-fs-' + st.kind, root);
    var row = el('div', 'am-follow-row', sec);
    el('div', inLooks ? 'am-flead' : 'am-label am-flead', row, T('follow', 'Follow music'));
    var grp = el('div', 'am-fsegs', row);
    grp.setAttribute('role', 'radiogroup');
    grp.setAttribute('aria-label', T('follow', 'Follow music'));
    page.fl = { segs: [], change: null, cards: [], skip: null, inLooks: !!inLooks };
    var ms = modes();
    var pausedEar = followPaused() && !followSending() ? earNow() : '';
    for (var i = 0; i < ms.length; i++) {
      var m = ms[i];
      var on = m === shown;
      var seg = el('div', 'f am-fseg am-fseg-' + m + (on ? ' is-on' : '') + (on && followSending() ? ' is-pending' : '') + (m === pausedEar ? ' is-paused' : ''), grp);
      seg.setAttribute('role', 'radio');
      seg.setAttribute('aria-checked', on ? 'true' : 'false');
      seg.setAttribute('data-key', 'follow:' + m);
      seg.setAttribute('data-follow', m);
      if (m !== 'off') {
        var bars = el('span', 'am-fseg-bars', seg);
        el('i', '', bars); el('i', '', bars); el('i', '', bars);
      }
      el('span', 'am-fseg-tx', seg, T('mode.' + m, MODE_EN[m]));
      page.fl.segs.push(seg);
    }
    if (shown !== 'off' && followLive() && !followSending() && !pick) {
      var ch = el('div', 'f am-fbtn', row);
      ch.setAttribute('data-key', 'follow:change');
      ch.setAttribute('data-follow', 'change');
      ch.setAttribute('role', 'button');
      el('span', 'am-fbtn-tx', ch, T('followChange', 'Change wall effect'));
      page.fl.change = ch;
    }
    var line = el('div', 'am-fline', sec);
    el('span', 'am-fline-word', line, st.word);
    if (st.line) el('span', 'am-fline-tx', line, st.line);
    if (followMsg && followLive() && !pick) el('div', 'am-fmsg', sec, followMsg);
    if (pick) drawPick(sec);
    return true;
  }

  // The segment showing now (the first focus into the switch).
  function followCur() {
    if (!page || !page.fl) return null;
    var s = page.fl.segs, m = modeShown();
    for (var i = 0; i < s.length; i++) if (s[i].getAttribute('data-follow') === m) return s[i];
    return s[0] || null;
  }
  // Inside Looks: where Down from the part switches lands, and Up from the filters.
  function followTop() { return page && page.fl && page.fl.inLooks ? followCur() : null; }
  function followBottom() {
    if (!page || !page.fl || !page.fl.inLooks) return null;
    return page.fl.skip || followCur();
  }

  // The choices, inline: a question, the effects as cards that wrap (no
  // rail, so a finger never has to scroll sideways), then "Not now".
  function drawPick(sec) {
    var box = el('div', 'am-pick' + (pick.sending ? ' is-sending' : ''), sec);
    box.setAttribute('role', 'group');
    var q = el('div', 'am-pick-q', box, T('followPickTitle', 'Light up the plant wall too?'));
    q.id = 'am-pick-q';
    box.setAttribute('aria-labelledby', 'am-pick-q');
    var wrap = el('div', 'am-pick-list', box);
    for (var i = 0; i < pick.effects.length; i++) {
      var e = pick.effects[i];
      var card = el('div', 'f am-fx' + (pick.sending === e.id ? ' is-pending' : ''), wrap);
      card.setAttribute('data-key', 'fx:' + e.id);
      card.setAttribute('data-fx', e.id);
      card.setAttribute('role', 'button');
      if (e.swatch.length) {
        var dotsEl = el('span', 'am-fx-sw', card);
        for (var k = 0; k < 3; k++) el('i', '', dotsEl).style.backgroundColor = e.swatch[k % e.swatch.length];
      }
      var w = el('span', 'am-fx-words', card);
      el('span', 'am-fx-name', w, fxName(e));
      if (pick.sending === e.id) el('span', 'am-fx-wait', w, T('followStarting', 'Starting…'));
      page.fl.cards.push(card);
    }
    el('div', 'am-lclear', wrap);
    var foot = el('div', 'am-pick-foot', box);
    var skip = el('div', 'f am-fbtn am-pick-skip', foot);
    skip.setAttribute('data-key', 'follow:skip');
    skip.setAttribute('data-follow', 'skip');
    skip.setAttribute('role', 'button');
    el('span', 'am-fbtn-tx', skip, T('followSkip', 'Not now'));
    el('div', 'am-pick-note', foot, T('followPickNote', 'Not now leaves the wall as it is. Each effect follows the music the Pi plays.'));
    page.fl.skip = skip;
  }

  function focusFx(id) {
    if (!page || !page.fl || !C || !C.focus) return;
    for (var i = 0; i < page.fl.cards.length; i++) if (page.fl.cards[i].getAttribute('data-fx') === id) { C.focus(page.fl.cards[i]); return; }
  }

  function openPick(raw, from) {
    var effects = cleanEffects(raw);
    if (!effects.length || !page) return;
    var last = lsGet(PICK_KEY);
    var at = 0;
    for (var i = 0; i < effects.length; i++) if (effects[i].id === last) at = i;
    pick = { effects: effects, focus: effects[at].id, sending: '', from: from === 'menu' ? 'menu' : 'follow' };
    followMsg = '';
    redraw();
    focusFx(pick.focus);
  }

  function closePick() {
    if (!pick) return;
    var from = pick.from;
    pick = null;
    redraw();
    // Focus back where it was opened from: Change wall effect while on, else the switch.
    if (!page || !page.fl || !C || !C.focus) return;
    var back = (from === 'menu' || followShown()) && page.fl.change ? page.fl.change : followCur();
    if (back) C.focus(back);
  }

  // OK on a part of the switch (Off, Room mic, Pi music): asks the Pi; the
  // switch moves at once and settles on the Pi's answer (its push of
  // "lightlooks" says the same to every screen). The one showing does
  // nothing, except Off while paused (that ends follow for good).
  function pressFollow(mode) {
    if (!canFollow() || MODES.indexOf(mode) < 0 || (pick && pick.sending)) return;   // a wall pick on its way finishes first
    if (mode === modeShown() && !(mode === 'off' && follow === true && !followSending())) return;
    var want = mode !== 'off';
    var mine = { mode: mode, at: now() };
    followAsk = mine;
    followMsg = '';
    // Another ear while the question is up: the Pi answers with its own list.
    pick = null;
    redraw();
    var press = ++followPress;
    var body = { on: want };
    if (want && hasEar()) body.ear = mode;
    post('/lights/follow', body, safe(function (err, r, code) {
      // The Pi's push of "lightlooks" can land first and clear followAsk; the
      // wall question still belongs to this press unless another came since.
      if (press !== followPress) return;
      if (followAsk === mine) {
        followAsk = null;
        if (!err && r && r.lightlooks && typeof r.lightlooks.follow === 'boolean') { looks = r.lightlooks; follow = r.lightlooks.follow; }
        if (err) setNote(failText(err, code), 'bad');
      }
      // On, and the wall is free: ask which effect it runs (each time).
      if (want && !err && follow === true && r && r.wall && r.wall.ask === true) openPick(r.wall.effects);
      // The wall is in use: say so, rather than leave it looking ignored.
      else if (want && !err && follow === true && r && r.wall && r.wall.taken === true) followMsg = T('followTaken', 'The wall is in use, so it stays as it is');
      else if (!want) pick = null;
      redraw();
      // Focus back on the switch only if it is still there (the redraw replaced it), not if the person moved on.
      if (!pick && page && page.fl && C && C.focus) {
        var at = document.querySelector('#panel .is-focused');
        var cur = followCur();
        if (cur && (!at || inFollow(at))) C.focus(cur);
      }
    }));
  }

  // OK on "Change wall effect": asks the Pi again whether the wall is free
  // ({ on: true, ask: true } changes nothing: not follow, not the lamp and bars).
  function pressChange() {
    if (!canFollow() || followShown() !== true || pick || followAsk) return;   // a switch tap on its way asks itself
    var press = ++menuPress;
    var mine = followPress;
    followMsg = '';
    post('/lights/follow', { on: true, ask: true }, safe(function (err, r) {
      // A switch tap since, or another press, has the last word.
      if (press !== menuPress || mine !== followPress || pick || !page) return;
      if (err || !r) { setNote(T('followAskFailed', 'The Pi didn’t answer. Try again in a moment.'), 'bad'); return; }
      // The Pi's lightlooks push is the word on follow (it may land before or after this answer).
      if (follow !== true || (r.lightlooks && r.lightlooks.follow === false)) return;
      if (r.wall && r.wall.ask === true) openPick(r.wall.effects, 'menu');
      else if (r.wall && r.wall.taken === true) { followMsg = T('followTaken', 'The wall is in use, so it stays as it is'); redraw(); }
      else setNote(T('followNone', 'The plant wall can’t follow the music right now'), 'warn');
    }));
  }

  // OK on an effect: the Pi plays it if the wall is still free.
  function pressPick(id) {
    if (!pick || pick.sending || !effectById(id) || !canFollow()) return;
    var mine = pick;
    mine.sending = id;
    lsSet(PICK_KEY, id);
    redraw();
    focusFx(id);
    var name = fxName(effectById(id));
    post('/lights/follow', { on: true, fx: id }, safe(function (err, r) {
      if (pick !== mine) return;
      var res = !err && r && r.wall ? r.wall.result : '';
      if (res === 'ok' || res === 'partial') {
        closePick();
        setNote(T('followDone', 'The wall follows the music: {name}', { name: name }), 'ok');
      } else if (res === 'off') {
        closePick();   // Follow music went off elsewhere meanwhile: nothing to start
      } else if (res === 'taken') {
        followMsg = T('followTaken', 'The wall is in use, so it stays as it is');
        closePick();
      } else {
        mine.sending = '';
        redraw();
        focusFx(id);
        setNote(T('followFailed', 'The wall didn’t answer. Try again, or Not now.'), 'bad');
      }
    }));
  }

  function inFollow(node) { return !!node && !!node.getAttribute && (!!node.getAttribute('data-follow') || !!node.getAttribute('data-fx')); }

  // How many effect cards sit on one line (they wrap with the width).
  function pickCols(cards) {
    var n = 0;
    for (var i = 0; i < cards.length; i++) if (cards[i].offsetTop === cards[0].offsetTop) n++;
    return Math.max(1, n);
  }

  // The remote inside the section. up: where Up leaves it for; down: where
  // Down leaves it for (inside Looks: the filters; else nothing below).
  function followMove(dir, from, up, down) {
    var f = page.fl;
    var what = from.getAttribute('data-follow');
    var cards = f.cards;
    var row = f.segs.concat(f.change ? [f.change] : []);
    var at = row.indexOf(from);
    if (at >= 0) {
      if (dir === 'left') return at > 0 ? row[at - 1] : true;
      if (dir === 'right') return at < row.length - 1 ? row[at + 1] : true;
      if (dir === 'up') return up || undefined;
      if (dir === 'down') return cards[0] || f.skip || down || true;
    }
    if (what === 'skip') {
      if (dir === 'up') return cards[cards.length - 1] || followCur();
      if (dir === 'down') return down || true;
      return true;
    }
    at = cards.indexOf(from);
    if (at < 0) return undefined;
    var cols = pickCols(cards);
    if (dir === 'left') return at > 0 ? cards[at - 1] : true;
    if (dir === 'right') return at < cards.length - 1 ? cards[at + 1] : true;
    if (dir === 'up') return at - cols >= 0 ? cards[at - cols] : followCur();
    if (dir === 'down') return at + cols < cards.length ? cards[at + cols] : (f.skip || down || true);
    return undefined;
  }

  /* ---------- keeping up ---------- */

  function signature() {
    var v = view();
    var L = window.HUB_I18N;
    var lang = '';
    try { lang = L && L.lang ? L.lang() : ''; } catch (e) { lang = ''; }
    return JSON.stringify([lang, v.kind, v.stale, v.big, v.meta, v.note, v.tone, v.active, v.lights, v.scenes, v.moods, data && data.wled,
      pendingScene && pendingScene.id, looks,
      follow, followSending() ? followAsk.mode : null, followMsg, pick && [pick.sending, pick.effects.length],
      vibes, undoShown(), offAsk && offAsk.what, roomAsk && roomAsk.id, incAsk, favAsk, favEdit, filter, looksShown]);
  }

  function redraw() {
    if (!C) return;
    lastSig = signature();
    C.redrawTile();
    if (page && C.isOpen && C.isOpen()) C.redrawPanel();
  }

  function refresh(force) {
    if (!C) return;
    var sig = signature();
    if (!force && sig === lastSig) return;
    redraw();
  }

  function remember(d) {
    var ls = list(d && d.lights);
    for (var i = 0; i < ls.length; i++) if (ls[i] && ls[i].on && ls[i].pct > 0) known[ls[i].id] = ls[i].pct;
  }

  function onLang() {
    if (!C) return;
    if (C.isOpen && C.isOpen()) {
      var pt = document.querySelector('#panel .panel-title');
      if (pt) pt.textContent = T('title', 'Vibes');
    }
    if (C.retitle) C.retitle();
    refresh(true);
  }

  /* ---------- the widget ---------- */

  var w = {
    id: 'ambience',
    icon: 'bulb',

    init: safe(function (ctx) {
      C = ctx;
      if (ctx.live) {
        var held = ctx.live.get('ambience');
        if (held && typeof held === 'object') { data = held; remember(held); }
        ctx.live.on('ambience', safe(function (d) {
          data = d && typeof d === 'object' ? d : null;
          remember(data);
          // The Pi's push confirms a scene that was on its way.
          if (pendingScene && data && data.active === pendingScene.id) pendingScene = null;
          refresh(false);
        }));
        var heldLooks = ctx.live.get('lightlooks');
        if (heldLooks && typeof heldLooks === 'object') looks = heldLooks;
        takeFollow(looks);
        ctx.live.on('lightlooks', safe(function (d) {
          looks = d && typeof d === 'object' ? d : null;
          takeFollow(looks);
          refresh(false);
        }));
        takeVibes(ctx.live.get('vibes'));
        ctx.live.on('vibes', safe(function (d) {
          takeVibes(d);
          refresh(false);
        }));
        ctx.live.onStatus(safe(function () { refresh(false); }));
      }
      try {
        var L = window.HUB_I18N;
        if (L && typeof L.onChange === 'function') L.onChange(safe(onLang));
      } catch (e) { /* stays in the language it started in */ }
    }),

    renderTile: function (body, ctx) {
      C = ctx;
      lastSig = signature();
      drawTile(body, ctx);
    },

    renderPanel: function (body, ctx) {
      C = ctx;
      page = null;
      try {
        drawPanel(body, ctx);
        // Always listening; each touch asks ctx.tablet then (it can turn on a moment after start).
        touchBars(body);
      } catch (e) {
        if (window.console && console.warn) console.warn('Ambience panel: ' + (e && e.message));
        page = null;
        body.innerHTML = '';
        el('div', 'am-fallback', body, T('broken', 'Vibes couldn’t be shown.'));
      }
    },

    onFocus: safe(function (target) {
      if (!page) return;
      if (target && target.getAttribute && target.getAttribute('data-scene')) {
        lastCard = target.getAttribute('data-scene');
        railTo(target);
      }
      if (target && target.getAttribute && (target.getAttribute('data-lk') || target.getAttribute('data-lmore'))) lastLook = target.getAttribute('data-key');
      if (pick && target && target.getAttribute && target.getAttribute('data-fx')) pick.focus = target.getAttribute('data-fx');
      paintFoot(target);
    }),

    onSelect: safe(function (target) {
      if (!target || !target.getAttribute) return;
      var s = target.getAttribute('data-scene');
      var l = target.getAttribute('data-light');
      var lk = target.getAttribute('data-lk');
      var lf = target.getAttribute('data-lf');
      var fo = target.getAttribute('data-follow');
      var fx = target.getAttribute('data-fx');
      var vb = target.getAttribute('data-vibes');
      var pt = target.getAttribute('data-part');
      var inc = target.getAttribute('data-inc');
      if (vb === 'off' || vb === 'undo') pressVibes(vb);
      else if (lk) { if (favEdit) pressFav(lk); else applyRoom(lk); }
      else if (lf) pressFilter(lf);
      else if (target.getAttribute('data-lmore')) pressMore();
      else if (inc) pressInc(inc);
      else if (pt) changePart(pt, 0);
      else if (fo === 'off' || fo === 'room' || fo === 'pi') pressFollow(fo);
      else if (fo === 'change') pressChange();
      else if (fo === 'skip') { if (pick && !pick.sending) closePick(); }   // a pick on its way finishes first
      else if (fx) pressPick(fx);
      else if (s) applyScene(s);
      else if (l) changeLight(l, 0);
    }),

    onMove: safe(function (dir, from) {
      if (!page || !from || !from.getAttribute) return undefined;
      var cards = page.cards;
      var rows = page.rows;
      var pts = page.parts || [];
      var fs = page.fl && !page.fl.inLooks ? followCur() : null;   // Follow music at the end (no Looks)
      var at;
      var cardBack = function () {
        for (var i = 0; i < cards.length; i++) if (cards[i].getAttribute('data-scene') === lastCard) return cards[i];
        for (var j = 0; j < cards.length; j++) if (hasClass(cards[j], 'is-active')) return cards[j];
        return cards[0] || null;
      };
      var off = page.off;
      // Top to bottom: Now (Everything off), Looks, Scenes, the floor lamp and
      // bars one by one, Room lights, Follow music.
      var afterLooks = function () { return cardBack() || pts[0] || rows[0] || fs || null; };
      var aboveScenes = function () { return looksBack() || off || undefined; };
      if (from.getAttribute('data-vibes')) {
        if (dir === 'left' || dir === 'right') return true;
        if (dir === 'down') return looksTop() || afterLooks() || true;
        return undefined;   // Up: the hub's Full screen button
      }
      if (from.getAttribute('data-inc') || from.getAttribute('data-lf') || from.getAttribute('data-lk') || from.getAttribute('data-lmore')) {
        return looksMove(dir, from, afterLooks());
      }
      if (from.getAttribute('data-scene')) {
        at = cards.indexOf(from);
        if (dir === 'left') return at > 0 ? cards[at - 1] : true;
        if (dir === 'right') return at < cards.length - 1 ? cards[at + 1] : true;
        if (dir === 'down') return pts[0] || rows[0] || fs || true;
        return aboveScenes();   // Up: Looks, else Everything off, else the hub's Full screen button
      }
      if (from.getAttribute('data-part')) {
        // Like a dimmable room light: Left/Right change it (its color), Up/Down go card by card.
        at = pts.indexOf(from);
        if (dir === 'left' || dir === 'right') { changePart(from.getAttribute('data-part'), dir === 'left' ? -1 : 1); return true; }
        if (dir === 'up') return at > 0 ? pts[at - 1] : (cardBack() || aboveScenes());
        if (dir === 'down') return at < pts.length - 1 ? pts[at + 1] : (rows[0] || fs || true);
      }
      if (from.getAttribute('data-light')) {
        at = rows.indexOf(from);
        // A dimmable light: Left/Right change its level. A plug (Grow Lights)
        // has none, so Left/Right step to the card beside it instead.
        // Up/Down go card by card in reading order, then on to the sections.
        if (dir === 'left' || dir === 'right') {
          if (hasClass(from, 'is-switch')) {
            if (dir === 'left') return at > 0 ? rows[at - 1] : true;
            return at < rows.length - 1 ? rows[at + 1] : true;
          }
          changeLight(from.getAttribute('data-light'), dir === 'left' ? -1 : 1);
          return true;
        }
        if (dir === 'up') return at > 0 ? rows[at - 1] : (pts[pts.length - 1] || cardBack() || aboveScenes());
        if (dir === 'down') return at < rows.length - 1 ? rows[at + 1] : (fs || true);
      }
      if (page.fl && inFollow(from)) {
        if (page.fl.inLooks) return followMove(dir, from, (page.lsw && page.lsw[0]) || off, looksFilterOn() || looksBack() || afterLooks());
        return followMove(dir, from, rows[rows.length - 1] || pts[pts.length - 1] || cardBack() || looksBack());
      }
      // From the Full screen button: Down goes to Now's Everything off, else Looks, else the scenes.
      if (dir === 'down') return off || looksTop() || afterLooks() || undefined;
      return undefined;
    }),

    // Back with the choices up: Not now (the wall left alone, Follow music stays on).
    onBack: function () {
      // Picking favourites: Back ends it (the stars stay).
      if (favEdit && !pick) { safe(pressFilter)('edit'); return true; }
      if (!pick) return false;
      if (!pick.sending) safe(closePick)();   // a pick on its way finishes first (its answer closes them)
      return true;
    },

    backHint: function () {
      return pick ? T('followBack', 'Back: not now') : favEdit ? T('looksBackDone', 'Back: done picking') : undefined;
    },

    onMode: function (mode, ctx) { ctx.redrawPanel(); },
    onClose: function () {
      pick = null;
      favEdit = false;
      favKeep = {};
      looksShown = 0;
      lastLook = '';
      followPress++;   // an answer still on its way opens no choices on a later panel
      menuPress++;
      page = null;
      clearSub();
    },
    onStatus: safe(function () { refresh(false); })
  };
  // Read whenever the hub draws a title, so it follows the language.
  Object.defineProperty(w, 'title', {
    get: function () { return T('title', 'Vibes'); }, enumerable: true, configurable: true
  });
  // For tests: what the widget holds (never sent anywhere).
  window.HUB_AMBIENCE_DEBUG = function () {
    return { pendingScene: pendingScene, pendingLight: Object.keys(pendingLight), note: note && note.text, follow: follow, pick: pick && pick.effects.length, vibes: !!vibes, undo: undoShown() };
  };
  // For tests: which look a given "vibes" would mark on (nothing is kept or sent).
  window.HUB_AMBIENCE_DEBUG.activeFor = function (v) {
    var keep = vibes;
    vibes = v;
    try { var r = roomOf(); return r ? activeLook(r, roomLooks(r)) : null; } finally { vibes = keep; }
  };
  return w;
})());
