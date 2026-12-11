/*
 * Home Assistant card for the Vibes dashboard (dev/vibes-ha.js writes the
 * dashboard; this file is copied next to it):
 *
 *   custom:vibes-looks-card   every look, with two switches on top:
 *       Show looks as  Icons / Colours  (the look's colour on its icon, or a band
 *                                        through every colour it shows, as on the
 *                                        hub's Looks cards)
 *       Sort           By colour / A to Z  (colour groups with headings, or one
 *                                        list by name)
 *     Tap a look to run script.<script>. Each device keeps its own two choices
 *     (this browser's localStorage: vibesLookStyle, vibesLookSort), so the phone
 *     and the tablet can differ. Home Assistant's stock cards can't re-sort a
 *     page, so this card does the grouping and sorting itself.
 *       looks:  [{id, script, name, icon, color, colors}]
 *       groups: [{heading, ids: [id, ...]}]      az: [id, ...] (already in order)
 *       label/icons/colours and sortLabel/byColour/azLabel: the switches' words
 *
 * The colour comes from the looks catalog, never from the icon: a new icon keeps
 * its look's colour.
 *
 * Install once (Ian's OK): copy to Home Assistant's config/www/, then
 * Settings, Dashboards, three dots, Resources, Add resource,
 * URL /local/vibes-look-card.js?v=2, type JavaScript module. Undo: delete it.
 * After an update, bump the resource URL's ?v= number so browsers fetch it again.
 * Plain browser JavaScript, no imports. Tests: node dev/vibes-ha-test.js
 */
(function () {
  'use strict';
  var KEY = 'vibesLookStyle';
  var SORT_KEY = 'vibesLookSort';
  var EVENT = 'vibes-look-style';
  var SORT_EVENT = 'vibes-look-sort';
  var HEX = /^#[0-9a-f]{6}$/i;

  // Where storage is refused (private mode), a choice still holds until the page reloads.
  var held = {};
  function read(key) {
    if (key in held) return held[key];
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function getStyle() { return read(KEY) === 'colours' ? 'colours' : 'icons'; }
  function getSort() { return read(SORT_KEY) === 'az' ? 'az' : 'colour'; }
  function remember(key, event, value) {
    held[key] = value;
    try { window.localStorage.setItem(key, value); } catch (e) { /* this page only */ }
    window.dispatchEvent(new CustomEvent(event, { detail: value }));
  }
  // A soft band left to right through the look's colours (the hub's paintBand).
  function band(colors, color) {
    var stops = (colors || []).filter(function (c) { return HEX.test(c); }).slice(0, 4);
    if (!stops.length) stops = [HEX.test(color) ? color : '#ffa957'];
    if (stops.length === 1) stops.push(stops[0]);
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  function seg(row, label, current, opts) {
    return '<div class="row"><span class="lbl">' + esc(label) + '</span><div class="seg" role="group" aria-label="' + esc(label) + '">' +
      opts.map(function (o) {
        return '<button type="button" data-row="' + row + '" data-v="' + o[0] + '" aria-pressed="' + String(o[0] === current) + '"><ha-icon icon="' + o[1] + '"></ha-icon><span>' + esc(o[2]) + '</span></button>';
      }).join('') + '</div></div>';
  }
  function lookButton(l) {
    var color = HEX.test(l.color) ? l.color : 'var(--primary-text-color)';
    return '<button type="button" class="look" data-script="' + esc(l.script) + '" aria-label="' + esc(l.name) + '">' +
      '<span class="mark" aria-hidden="true"><ha-icon icon="' + esc(l.icon || 'mdi:lightbulb') + '" style="color:' + color + '"></ha-icon>' +
      '<span class="band" style="background:' + band(l.colors, l.color) + '"></span></span>' +
      '<span class="name">' + esc(l.name) + '</span></button>';
  }

  var CSS = ':host{display:block}' +
    'ha-card{box-sizing:border-box;padding:0 0 8px;background:none;box-shadow:none;border:0;container-type:inline-size}' +
    '@media (prefers-reduced-motion: reduce){*{transition:none!important}}' +
    // Each switch's label wraps rather than clips (Spanish runs about a quarter longer);
    // on a narrow phone the choices drop their icons to leave it room.
    '.row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 6px 4px 14px;min-height:48px;margin-bottom:8px;box-sizing:border-box;' +
    'background:var(--ha-card-background,var(--card-background-color,#1c1f24));border-radius:var(--ha-card-border-radius,12px)}' +
    '.lbl{flex:1 1 0;min-width:0;overflow-wrap:anywhere;color:var(--secondary-text-color);font-size:14px;line-height:1.3;padding-bottom:2px}' +
    '@container (max-width: 340px){.seg button ha-icon{display:none}.lbl{font-size:13px}}' +
    '.seg{display:flex;flex:none;background:var(--secondary-background-color,rgba(127,127,127,.12));border-radius:10px;padding:3px}' +
    '.seg button{display:flex;align-items:center;gap:6px;border:0;background:none;font:inherit;font-size:14px;line-height:1.35;' +
    'color:var(--secondary-text-color);padding:7px 12px 8px;border-radius:8px;cursor:pointer;' +
    'transition:background-color .18s ease-out,color .18s ease-out;-webkit-tap-highlight-color:transparent}' +
    '.seg button ha-icon{--mdc-icon-size:18px}' +
    '.seg button[aria-pressed=true]{background:var(--primary-color);color:var(--text-primary-color,#fff);font-weight:500}' +
    '.seg button:focus-visible,.look:focus-visible{outline:2px solid var(--primary-color);outline-offset:1px}' +
    '.list{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px}' +
    '.hd{grid-column:1/-1;font-size:16px;font-weight:500;line-height:1.4;padding:10px 4px 2px;color:var(--primary-text-color)}' +
    '.look{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:72px;padding:8px;box-sizing:border-box;' +
    'border:0;font:inherit;color:var(--primary-text-color);cursor:pointer;text-align:center;-webkit-tap-highlight-color:transparent;' +
    'background:var(--ha-card-background,var(--card-background-color,#1c1f24));border-radius:var(--ha-card-border-radius,12px);' +
    'transition:transform .12s ease-out}' +
    '.look:active{transform:scale(.96)}' +
    '.mark{position:relative;display:block;width:100%;height:28px;flex:none}' +
    '.mark>*{position:absolute;left:50%;top:50%;transition:opacity .18s ease-out,transform .18s ease-out}' +
    '.mark ha-icon{--mdc-icon-size:30px;transform:translate(-50%,-50%)}' +
    '.band{width:84%;height:10px;border-radius:5px;transform:translate(-50%,-50%) scaleX(.6);opacity:0}' +
    ':host([data-style=colours]) .band{opacity:1;transform:translate(-50%,-50%) scaleX(1)}' +
    ':host([data-style=colours]) .mark ha-icon{opacity:0;transform:translate(-50%,-50%) scale(.7)}' +
    // Names wrap (Spanish runs longer) and keep room under the line for accents.
    '.name{display:block;font-size:14px;line-height:1.3;padding:0 2px 2px;overflow-wrap:anywhere}';

  class VibesLooksCard extends HTMLElement {
    static getStubConfig() {
      return { looks: [{ id: 'night-light', script: 'vibes_night_light', name: 'Night light', icon: 'mdi:lightbulb-night', color: '#ff6a14', colors: ['#ff6a14'] }],
        groups: [{ heading: 'Warm', ids: ['night-light'] }], az: ['night-light'] };
    }
    setConfig(config) {
      if (!config || !config.looks || !config.looks.length) throw new Error('vibes-looks-card needs looks');
      this._config = config;
      this._by = {};
      for (var i = 0; i < config.looks.length; i++) this._by[config.looks[i].id] = config.looks[i];
      if (!this.shadowRoot) {
        this.attachShadow({ mode: 'open' });
        // One listener for every button, added once: a render replaces the buttons, not the root.
        var self = this;
        this.shadowRoot.addEventListener('click', function (e) { self._tap(e); });
        // A held Enter or Space must not run a look again and again.
        this.shadowRoot.addEventListener('keydown', function (e) { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
      }
      this._render();
    }
    set hass(hass) { this._hass = hass; }
    getCardSize() { return 12; }
    getGridOptions() { return { columns: 'full', min_rows: 4 }; }
    connectedCallback() {
      var self = this;
      this._onChange = function () { self._render(); };
      window.addEventListener(EVENT, this._onChange);
      window.addEventListener(SORT_EVENT, this._onChange);
      // Another tab changed a choice: its value wins. Other keys (Home Assistant writes many) leave the card alone.
      this._onStorage = function (e) {
        if (e && e.key && e.key !== KEY && e.key !== SORT_KEY) return;
        if (e && e.key) delete held[e.key]; else { delete held[KEY]; delete held[SORT_KEY]; }
        self._render();
      };
      window.addEventListener('storage', this._onStorage);
      if (this._config) this._render();
    }
    disconnectedCallback() {
      window.removeEventListener(EVENT, this._onChange);
      window.removeEventListener(SORT_EVENT, this._onChange);
      window.removeEventListener('storage', this._onStorage);
    }
    _list(sort) {
      var by = this._by;
      var c = this._config;
      var pick = function (ids) { return (ids || []).map(function (id) { return by[id]; }).filter(Boolean); };
      if (sort === 'az') return pick(c.az).map(lookButton).join('');
      return (c.groups || []).map(function (g) {
        return '<div class="hd" role="heading" aria-level="3">' + esc(g.heading) + '</div>' + pick(g.ids).map(lookButton).join('');
      }).join('');
    }
    _render() {
      var c = this._config;
      if (!c || !this.shadowRoot) return;
      var style = getStyle();
      var sort = getSort();
      this.setAttribute('data-style', style);
      this.shadowRoot.innerHTML = '<style>' + CSS + '</style><ha-card>' +
        seg('style', c.label || 'Show looks as', style, [['icons', 'mdi:shape-outline', c.icons || 'Icons'], ['colours', 'mdi:palette', c.colours || 'Colours']]) +
        seg('sort', c.sortLabel || 'Sort', sort, [['colour', 'mdi:palette-swatch', c.byColour || 'By colour'], ['az', 'mdi:sort-alphabetical-ascending', c.azLabel || 'A to Z']]) +
        '<div class="list">' + this._list(sort) + '</div></ha-card>';
    }
    _tap(e) {
      var t = e && e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t) return;
      if (t.getAttribute('data-script')) { this._run(t.getAttribute('data-script')); return; }
      var row = t.getAttribute('data-row');
      var v = t.getAttribute('data-v');
      if (row === 'style') remember(KEY, EVENT, v);
      else if (row === 'sort') remember(SORT_KEY, SORT_EVENT, v);
      // The list is drawn again; keep the keyboard's place on the switch.
      var again = row && this.shadowRoot.querySelector('button[data-row="' + row + '"][data-v="' + v + '"]');
      if (again && again.focus) again.focus();
    }
    _run(script) {
      if (!this._hass) return;
      var p = this._hass.callService('script', script, {});
      // A refusal shows as Home Assistant's own toast; the hub's reason comes as a notification.
      var self = this;
      if (p && p.catch) p.catch(function (e) {
        self.dispatchEvent(new CustomEvent('hass-notification', { bubbles: true, composed: true, detail: { message: String((e && e.message) || e) } }));
      });
    }
  }

  if (!customElements.get('vibes-looks-card')) {
    customElements.define('vibes-looks-card', VibesLooksCard);
    window.customCards = window.customCards || [];
    window.customCards.push({ type: 'vibes-looks-card', name: 'Vibes looks', description: 'Every Vibes look, as icons or colours, by colour or A to Z (this device).' });
  }
})();
