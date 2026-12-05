/*
 * Moods on a phone, tablet or computer: the touch view of the plant wall's
 * moods (app/touch.html; the TV and the wall tablet keep app/widgets/moods.js).
 * The same resource "moods" from the Pi, read from GET /touch/state, and the
 * same door: a tap POSTs /moods/set ({ id }, { off: true } or { wall: off|sections }, with bri,
 * night and pair), shown at once ("Sending..."), confirmed by the Pi's next
 * state or put back with a plain line.
 *
 * The phone (390 px): the lit wall on top (app/moods-wall.js), the mood's
 * name and description, a real slider for brightness, the Lamp and bars
 * switch and, for Menorah, the night; then "Whole wall" and "Vases" as cards
 * in two columns, Mood off, Wall off and Wall sections first. Every target is 2.75rem or more.
 *
 * Words come from app/i18n.js (keys 'moods.'); mood names and descriptions
 * carry their own Spanish (es, descEs). Plain ES5.
 */
(window.HUB_WIDGETS = window.HUB_WIDGETS || []).push((function () {
  'use strict';

  var PENDING_MS = 12000;

  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
  function isHex(s) { return typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s); }
  function str(v, max) { var s = typeof v === 'string' ? v : ''; return s.length > max ? s.slice(0, max) : s; }
  function el(tag, cls, parent, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function rgba(hex, a) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? 'rgba(' + parseInt(m[1], 16) + ', ' + parseInt(m[2], 16) + ', ' + parseInt(m[3], 16) + ', ' + a + ')' : 'transparent';
  }

  function moodsOf(d) {
    var out = [];
    var src = d && isArr(d.moods) ? d.moods : [];
    for (var i = 0; i < src.length && out.length < 60; i++) {
      var m = src[i];
      if (!m || typeof m.id !== 'string' || m.hidden === true || m.id === 'off') continue;
      var sw = [];
      for (var k = 0; isArr(m.sw) && k < m.sw.length && sw.length < 4; k++) if (isHex(m.sw[k])) sw.push(m.sw[k]);
      var tags = [];
      for (var t = 0; isArr(m.tags) && t < m.tags.length; t++) if (/^(mic|song|pi|approx)$/.test(m.tags[t])) tags.push(m.tags[t]);
      var night = m.param && m.param.night && typeof m.param.night === 'object' ? m.param.night : null;
      out.push({ id: m.id, name: str(m.name, 48) || m.id, es: str(m.es, 60), desc: str(m.desc, 140), descEs: str(m.descEs, 170),
        group: m.group === 'vases' || m.group === 'timelapse' ? m.group : 'wall', sw: sw, tags: tags, bri: typeof m.bri === 'number' ? m.bri : 100,
        family: typeof m.family === 'string' && /^[a-z0-9-]{1,40}$/.test(m.family) ? m.family : '',
        night: night ? { min: Math.max(1, night.min | 0 || 1), max: Math.min(8, night.max | 0 || 8), tonight: night.tonight | 0 || 0 } : null,
        pv: m.pv && typeof m.pv === 'object' ? m.pv : null, sound: m.sound === true });
    }
    return out;
  }
  function find(arr, id) { for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i]; return null; }
  function nowId(d) { var n = d && d.now; return n && typeof n.id === 'string' && n.id && n.id !== 'off' ? n.id : null; }
  function isBase(id) { return id === 'wall:off' || id === 'wall:sections'; }
  // What is on as a card key: a mood id, 'wall:off', 'wall:sections' (the Pi's now.wall), or 'off'.
  function selNow(d) {
    var id = nowId(d);
    if (id) return id;
    var w = d && d.now ? d.now.wall : '';
    return w === 'off' ? 'wall:off' : w === 'sections' ? 'wall:sections' : 'off';
  }

  function renderTouch(host, ctx) {
    var t = ctx.t;
    var st = { pending: null, note: null, bri: null, night: null, pair: null, sound: null, dragging: false, sig: '' };
    var root = el('div', 'mt-root', host);

    function T(key, en, vars) { return t('moods.' + key, en, vars); }
    function es() { return ctx.lang() === 'es'; }
    function nameOf(m) { return !m ? T('off', 'Mood off') : m.base ? m.name : es() && m.es ? m.es : m.name; }
    function descOf(m) { return !m ? T('offDesc', 'The mood ends and the wall goes back to how it was.') : m.base ? m.desc : es() && m.descEs ? m.descEs : m.desc; }
    // The wall's own looks beside the moods (app/widgets/moods.js has the same two).
    function baseCards() {
      var S = window.HUB_MOODS_WALL && window.HUB_MOODS_WALL.SECTIONS ? window.HUB_MOODS_WALL.SECTIONS : { sw: [], pv: null };
      return [
        { id: 'wall:off', base: 'off', name: T('wallOff', 'Wall off'), desc: T('wallOffDesc', 'Every bulb on the wall turns off.'), sw: [], tags: [], pv: null },
        { id: 'wall:sections', base: 'sections', name: T('wallSections', 'Wall sections'), desc: T('wallSectionsDesc', 'Each part of the wall in its own color, held still.'), sw: S.sw, tags: [], pv: S.pv }
      ];
    }
    function sel(d) {
      if (st.pending && new Date().getTime() - st.pending.at < PENDING_MS) return st.pending.id;
      return selNow(d);
    }
    function tagWord(x) {
      return x === 'mic' ? T('tag.mic', 'Mic') : x === 'song' ? T('tag.song', 'Song') : x === 'pi' ? T('tag.pi', 'Pi-drawn') : T('tag.approx', 'Approximate');
    }
    function current(d) {
      var s = sel(d);
      return s === 'off' || isBase(s) ? null : s;
    }
    function briOf(d, m) {
      if (st.bri !== null) return st.bri;
      var n = d && d.now;
      return n && m && n.id === m.id && typeof n.bri === 'number' ? Math.round(n.bri) : (m ? m.bri : 100);
    }
    function pairOn(d) { if (st.pair !== null) return st.pair; var n = d && d.now; return !(n && n.pair === false); }
    // The mood on now plays its sound on the Pi's speaker (now.sound names it).
    function soundOn(d) { if (st.sound !== null) return st.sound; var n = d && d.now; return !!(n && n.sound); }
    function nightOf(d, m) {
      if (!m || !m.night) return null;
      // The Pi's night for today on every Menorah card, the one on too: the
      // night picked today for the family, else tonight's (8 outside Hanukkah).
      var v = st.night !== null ? st.night : (m.night.tonight || m.night.max);
      return Math.max(m.night.min, Math.min(m.night.max, Math.round(v)));
    }

    // The Pi's refusals are English sentences (pi/moods/controller.js); the
    // phone says them in its own words, in the chosen language.
    function failText(msg) {
      var s = String(msg || '');
      if (/slow down/i.test(s)) return T('errBusy', 'Too many presses. Try again in a moment.');
      if (/not set up|WLED_URL/.test(s)) return T('errNotSet', 'The wall isn’t set up on the Pi yet.');
      if (/saved mood|no mood with that id/i.test(s)) return T('errGone', 'That mood isn’t saved on the Pi any more.');
      if (/wall (did not|didn’t) answer|wall refused|wall isn/i.test(s)) return T('errWall', 'The wall didn’t answer. Nothing changed.');
      return T('errPi', 'Couldn’t reach the Pi. Nothing changed.');
    }

    function send(body, done) {
      ctx.call('POST', '/moods/set', body).then(function (j) {
        if (j && j.result === 'failed') throw new Error('the wall did not answer');
        done(null, j);
      }).then(null, function (e) { done(failText(e && e.message)); });
    }

    function apply(id, d) {
      var ms = moodsOf(d);
      var m = isBase(id) ? find(baseCards(), id) : id === 'off' ? null : find(ms, id);
      // A night stepped earlier was for the mood on then; the Menorah moods (one
      // family) share it, so moving between them keeps it (the Pi does the same).
      var was = find(ms, current(d));
      if (current(d) !== id && !(was && m && was.night && m.night && was.family && was.family === m.family)) st.night = null;
      if (current(d) !== id) st.sound = null; // a new mood starts lights only
      st.pending = { id: id, at: new Date().getTime() };
      st.bri = null;
      st.note = { text: T('sending', 'Sending…'), kind: '' };
      draw(true);
      var body = id === 'off' ? { off: true } : m && m.base ? { wall: m.base } : { id: id };
      if (st.pair !== null && !(m && m.base)) body.pair = st.pair;
      // Only a night a person stepped: otherwise the Pi keeps the night on now, or tonight's.
      if (m && m.night && st.night !== null) body.night = nightOf(d, m);
      send(body, function (err, j) {
        if (err) { st.pending = null; st.note = { text: err, kind: 'bad' }; }
        else if (j && j.nothing) { st.pending = null; st.note = { text: T('offNothing', 'No mood was on'), kind: '' }; }
        else if (m && m.base === 'off') st.note = { text: T('wallOffDone', 'The wall is off'), kind: '' };
        else st.note = { text: m ? T('moodOn', '{name} is on', { name: nameOf(m) }) : T('offDone', 'The wall is back to how it was'), kind: '' };
        draw(true);
        ctx.refresh();
      });
    }

    // A control moved for the mood on now: a step (never turns a mood back on).
    function sendFor(id, extra) {
      var body = { id: id, step: true };
      for (var k in extra) if (extra.hasOwnProperty(k)) body[k] = extra[k];
      send(body, function (err) {
        if (err) { st.bri = null; st.night = null; st.sound = null; st.note = { text: err, kind: 'bad' }; draw(true); }
        ctx.refresh();
      });
    }

    function draw(force) {
      var d = ctx.data();
      var sig = JSON.stringify([ctx.lang(), ctx.status(), d && d.now, d && d.state, d && d.problem, st.pending && st.pending.id, st.note && st.note.text, st.bri, st.night, st.pair, st.sound]);
      if (!force && (sig === st.sig || st.dragging)) return;
      st.sig = sig;
      // The Pi's state confirms what was on its way.
      if (st.pending && selNow(d) === st.pending.id) st.pending = null;
      if (st.night !== null && d && d.now && d.now.night === st.night) st.night = null; // the Pi has it
      if (st.sound !== null && d && d.now && !!d.now.sound === st.sound) st.sound = null;
      while (root.firstChild) root.removeChild(root.firstChild);
      if (!d || !isArr(d.moods)) {
        el('div', 'mt-name', root, ctx.status() === 'offline' ? T('offline', 'Can’t reach the Pi') : T('waiting', 'Waiting for the Pi'));
        el('div', 'mt-desc', root, T('waitingHint', 'The moods come from the Pi.'));
        return;
      }
      var ms = moodsOf(d);
      if (d.state === 'notset' || !ms.length) {
        el('div', 'mt-name', root, T('notSet', 'Not set up'));
        el('div', 'mt-desc', root, T('notSetHint', 'The Pi doesn’t know the wall’s address yet.'));
        return;
      }
      var curId = current(d);
      var m = find(ms, curId);
      var selKey = sel(d);
      // What the hero shows: the mood on, else a wall look (Wall sections, Wall off), else Mood off.
      var shown = m || (isBase(selKey) ? find(baseCards(), selKey) : null);
      var lit = !!(shown && shown.base !== 'off');
      var hero = el('div', 'mt-hero', root);
      var wallHost = el('div', 'mt-hero-wall', hero);
      var W = window.HUB_MOODS_WALL;
      if (W && d.wall && d.wall.geometry) {
        var box = el('div', 'md-wallbox', wallHost);
        var view = W.build(box, d.wall);
        W.paint(view, shown ? shown.pv : null, { level: m ? briOf(d, m) / 100 : 1, night: nightOf(d, m) });
      }
      var pend = st.pending && st.pending.id === selKey;
      var chip = el('div', 'md-chip' + (lit ? ' is-on' : ' is-off') + (pend ? ' is-pending' : ''), hero);
      var dot = el('i', 'md-chip-dot', chip);
      if (shown && shown.sw[0]) dot.style.backgroundColor = shown.sw[0];
      el('span', 'md-chip-text', chip, pend ? T('sending', 'Sending…') : lit ? T('onNow', 'On now') : T('offNow', 'Off now'));

      var cap = el('div', 'mt-cap', root);
      el('div', 'mt-name', cap, nameOf(shown));
      el('div', 'mt-desc', cap, descOf(shown));
      var noteText = st.note ? st.note.text : '', noteKind = st.note ? st.note.kind : '';
      if (!noteText && d.state === 'error') { noteText = T('wallAway', 'The wall isn’t answering'); noteKind = 'bad'; }
      else if (!noteText && d.now && d.now.stale) { noteText = T('changed', 'Changed somewhere else'); noteKind = 'warn'; }
      else if (!noteText && d.problem === 'interrupted' && nowId(d)) { noteText = T('lightInterrupted', 'Candle lighting was interrupted. Pick the mood again.'); noteKind = 'warn'; }
      else if (!noteText && d.problem === 'candles' && nowId(d)) { noteText = T('lightCandles', 'Not every candle lit. Pick the mood again.'); noteKind = 'warn'; }
      else if (!noteText && d.problem === 'sunrise' && nowId(d)) { noteText = T('sunriseStopped', 'The sunrise stopped part way. Pick it again.'); noteKind = 'warn'; }
      if (noteText) el('div', 'mt-note' + (noteKind ? ' is-' + noteKind : ''), cap, noteText);

      var ctls = el('div', 'mt-ctls', root);
      // Brightness: a real slider.
      var row = el('label', 'mt-ctl', ctls);
      el('span', 'mt-ctl-label', row, T('bri', 'Brightness'));
      var range = el('input', 'mt-range', row);
      range.type = 'range';
      range.min = '10';
      range.max = '100';
      range.step = '10';
      range.value = String(m ? briOf(d, m) : 100);
      range.disabled = !m;
      range.setAttribute('aria-label', T('bri', 'Brightness'));
      if (m && m.sw[0]) range.style.accentColor = m.sw[0];
      var val = el('span', 'mt-ctl-value', row, m ? T('pct', '{n}%', { n: range.value }) : T('offShort', 'Off'));
      range.addEventListener('input', function () { st.dragging = true; val.textContent = T('pct', '{n}%', { n: range.value }); });
      range.addEventListener('change', function () {
        st.dragging = false;
        st.bri = Number(range.value);
        if (m) sendFor(m.id, { bri: st.bri });
        draw(true);
      });
      // Lamp and bars.
      var prow = el('div', 'mt-ctl', ctls);
      el('span', 'mt-ctl-label', prow, T('pair', 'Lamp and bars'));
      var on = pairOn(d);
      var sw = el('button', 'mt-switch', prow, on ? T('pairWith', 'With the mood') : T('pairLeave', 'Leave as they are'));
      sw.type = 'button';
      sw.setAttribute('aria-pressed', on ? 'true' : 'false');
      sw.addEventListener('click', function () {
        st.pair = !on;
        if (m) sendFor(m.id, { pair: st.pair });
        draw(true);
      });
      // Sound, for a mood that has one: lights only, or its sound on the Pi's speaker too.
      if (m && m.sound) {
        var srow = el('div', 'mt-ctl', ctls);
        el('span', 'mt-ctl-label', srow, T('sound', 'Sound'));
        var son = soundOn(d);
        var ssw = el('button', 'mt-switch', srow, son ? T('soundWith', 'With sound') : T('soundOff', 'Lights only'));
        ssw.type = 'button';
        ssw.setAttribute('aria-pressed', son ? 'true' : 'false');
        ssw.addEventListener('click', function () {
          st.sound = !son;
          sendFor(m.id, { sound: st.sound });
          draw(true);
        });
      }
      // Menorah's night.
      if (m && m.night) {
        var n = nightOf(d, m);
        var nrow = el('div', 'mt-ctl', ctls);
        el('span', 'mt-ctl-label', nrow, T('night', 'Night'));
        var step = el('div', 'mt-step', nrow);
        var dn = el('button', 'mt-step-btn', step, '−');
        dn.type = 'button';
        dn.disabled = n <= m.night.min;
        dn.setAttribute('aria-label', T('nightLess', 'One night less'));
        el('span', 'mt-step-value', step, T('nightOf', '{n} of {max}', { n: n, max: m.night.max }));
        var up = el('button', 'mt-step-btn', step, '+');
        up.type = 'button';
        up.disabled = n >= m.night.max;
        up.setAttribute('aria-label', T('nightMore', 'One night more'));
        var stepBy = function (k) { return function () { st.night = Math.max(m.night.min, Math.min(m.night.max, n + k)); sendFor(m.id, { night: st.night }); draw(true); }; };
        dn.addEventListener('click', stepBy(-1));
        up.addEventListener('click', stepBy(1));
      }

      var groups = [['wall', T('rowWall', 'Whole wall')], ['timelapse', T('rowTimelapse', 'Time lapse')], ['vases', T('rowVases', 'Vases')]];
      for (var g = 0; g < groups.length; g++) {
        var some = false;
        for (var gi = 0; gi < ms.length; gi++) if (ms[gi].group === groups[g][0]) some = true;
        if (g > 0 && !some) continue;
        var sec = el('section', 'mt-sec', root);
        el('h3', 'mt-label', sec, groups[g][1]);
        var cards = el('div', 'mt-cards', sec);
        if (g === 0) {
          card(cards, null, selKey, d);
          var bases = baseCards();
          for (var b = 0; b < bases.length; b++) card(cards, bases[b], selKey, d);
        }
        for (var i = 0; i < ms.length; i++) if (ms[i].group === groups[g][0]) card(cards, ms[i], selKey, d);
      }
    }

    function card(parent, m, selKey, d) {
      var id = m ? m.id : 'off';
      var active = selKey === id;
      var b = el('button', 'mt-card' + (active ? ' is-active' : ''), parent);
      b.type = 'button';
      b.setAttribute('data-mood', id);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      var inner = el('span', 'mt-card-in', b);
      var top = el('span', 'md-card-top', inner);
      if (m && m.sw.length) {
        var row = el('span', 'md-sw md-sw-card', top);
        for (var i = 0; i < 4; i++) {
          var s = el('i', 'md-sw-dot' + (m.sw[i] ? '' : ' is-dark'), row);
          if (m.sw[i]) { s.style.backgroundColor = m.sw[i]; s.style.boxShadow = '0 0 0.45rem ' + rgba(m.sw[i], 0.55); }
        }
      } else {
        el('span', 'md-sw-dot is-dark', top);
      }
      var head = m && m.family ? find(moodsOf(d), m.family) : null;
      if (head) {
        el('span', 'md-fam', top, T('family', '{name} family', { name: nameOf(head) }));
        b.className += ' is-fam';
      }
      el('span', 'md-card-name', inner, nameOf(m));
      el('span', 'md-card-desc', inner, descOf(m));
      var foot = el('span', 'md-tags md-card-foot', inner);
      var sending = st.pending && st.pending.id === id;
      if (sending) el('span', 'md-state is-pending', foot, T('sending', 'Sending…'));
      else if (active) el('span', 'md-state is-on', foot, m && m.base !== 'off' ? T('onNow', 'On now') : T('offNow', 'Off now'));
      var tags = m ? m.tags : [];
      var shown = 0;
      if (m && m.sound && !sending && !active) { el('span', 'md-tag is-sound', foot, T('tag.sound', 'Sound')); shown = 1; }
      for (var k = 0; k < tags.length && k < (sending || active ? 1 : 2) - shown; k++) el('span', 'md-tag', foot, tagWord(tags[k]));
      b.addEventListener('click', function () { if (!active) apply(id, ctx.data()); });
    }

    draw(true);
    return { update: function () { draw(false); }, destroy: function () { while (root.firstChild) root.removeChild(root.firstChild); } };
  }

  var w = {
    id: 'moods',
    title: 'Moods',
    titleKey: 'moods.title',
    resource: 'moods',
    touchIcon: 'M11 3l1.8 4.9L17.5 9.7l-4.7 1.8L11 16.5l-1.8-5L4.5 9.7l4.7-1.8zM18.5 14.5l.8 2.1 2.2.9-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.9z',
    renderTouch: renderTouch,
    summary: function (d, t) {
      var id = nowId(d);
      var m = find(moodsOf(d), id);
      var lang = window.HUB_I18N && window.HUB_I18N.lang ? window.HUB_I18N.lang() : 'en';
      var w = d && d.now ? d.now.wall : '';
      if (!m && w === 'sections') return t('moods.wallSections', 'Wall sections');
      if (!m && w === 'off') return t('moods.wallOff', 'Wall off');
      return m ? (lang === 'es' && m.es ? m.es : m.name) : t('moods.offNone', 'No mood on');
    }
  };
  return w;
})());
