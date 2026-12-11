/*
 * Home Assistant cards for the Vibes dashboard (dev/vibes-ha.js writes the
 * dashboard; this file is copied next to it). Two cards:
 *
 *   custom:vibes-look-card   one look: its icon in the look's colour (Icons),
 *                            or a band through every colour the look shows, as
 *                            on the hub's Looks cards (Colours). Tap runs
 *                            script.<script>, as the stock button did.
 *       script: vibes_night_light   name: Night light   icon: mdi:lightbulb-night
 *       color: "#ff6a14"            colors: ["#ff6a14", ...]
 *   custom:vibes-look-style-card    the Icons / Colours switch.
 *       label: Show looks as   icons: Icons   colours: Colours
 *
 * Icons or Colours is kept per device (this browser's localStorage), so the
 * phone and the tablet can differ. The colour comes from the looks catalog,
 * never from the icon: a new icon keeps its look's colour.
 *
 * Install once (Ian's OK): copy to Home Assistant's config/www/, then
 * Settings, Dashboards, three dots, Resources, Add resource,
 * URL /local/vibes-look-card.js?v=1, type JavaScript module. Undo: delete both.
 * After an update, bump the resource URL's ?v= number so browsers fetch it again.
 * Plain browser JavaScript, no imports. Tests: node dev/vibes-ha-test.js
 */
(function () {
  'use strict';
  var KEY = 'vibesLookStyle';
  var EVENT = 'vibes-look-style';
  var HEX = /^#[0-9a-f]{6}$/i;

  function getStyle() {
    try { return window.localStorage.getItem(KEY) === 'colours' ? 'colours' : 'icons'; } catch (e) { return 'icons'; }
  }
  function setStyle(s) {
    try { window.localStorage.setItem(KEY, s); } catch (e) { /* private mode: this page only */ }
    window.dispatchEvent(new CustomEvent(EVENT, { detail: s }));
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

  var BASE = ':host{display:block;height:100%}' +
    'ha-card{height:100%;box-sizing:border-box;overflow:hidden}' +
    '@media (prefers-reduced-motion: reduce){*{transition:none!important}}';

  class VibesLookCard extends HTMLElement {
    static getStubConfig() { return { script: 'vibes_night_light', name: 'Night light', icon: 'mdi:lightbulb-night', color: '#ff6a14', colors: ['#ff6a14'] }; }
    setConfig(config) {
      if (!config || !config.script) throw new Error('vibes-look-card needs script');
      this._config = config;
      this._render();
    }
    set hass(hass) { this._hass = hass; }
    getCardSize() { return 2; }
    getGridOptions() { return { columns: 4, rows: 2, min_rows: 2 }; }
    connectedCallback() {
      var self = this;
      this._onStyle = function () { self._apply(); };
      window.addEventListener(EVENT, this._onStyle);
      window.addEventListener('storage', this._onStyle);
      this._apply();
    }
    disconnectedCallback() {
      window.removeEventListener(EVENT, this._onStyle);
      window.removeEventListener('storage', this._onStyle);
    }
    _render() {
      var c = this._config;
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      var color = HEX.test(c.color) ? c.color : 'var(--primary-text-color)';
      this.shadowRoot.innerHTML = '<style>' + BASE +
        'ha-card{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:8px 8px;' +
        'cursor:pointer;text-align:center;transition:transform .12s ease-out;-webkit-tap-highlight-color:transparent;outline:none}' +
        'ha-card:active{transform:scale(.96)}ha-card:focus-visible{box-shadow:0 0 0 2px var(--primary-color)}' +
        '.mark{position:relative;width:100%;height:28px;flex:none}' +
        '.mark>*{position:absolute;left:50%;top:50%;transition:opacity .18s ease-out,transform .18s ease-out}' +
        'ha-icon{--mdc-icon-size:30px;transform:translate(-50%,-50%)}' +
        '.band{width:84%;height:10px;border-radius:5px;transform:translate(-50%,-50%) scaleX(.6);opacity:0}' +
        ':host([data-style=colours]) .band{opacity:1;transform:translate(-50%,-50%) scaleX(1)}' +
        ':host([data-style=colours]) ha-icon{opacity:0;transform:translate(-50%,-50%) scale(.7)}' +
        // Names wrap (Spanish runs longer) and keep room under the line for accents.
        '.name{font-size:14px;line-height:1.3;padding:0 2px 2px;overflow-wrap:anywhere;color:var(--primary-text-color)}' +
        '</style><ha-card tabindex="0" role="button" aria-label="' + esc(c.name) + '">' +
        '<div class="mark" aria-hidden="true"><ha-icon icon="' + esc(c.icon || 'mdi:lightbulb') + '" style="color:' + color + '"></ha-icon>' +
        '<span class="band" style="background:' + band(c.colors, c.color) + '"></span></div>' +
        '<div class="name">' + esc(c.name) + '</div></ha-card>';
      var card = this.shadowRoot.querySelector('ha-card');
      var self = this;
      card.addEventListener('click', function () { self._run(); });
      card.addEventListener('keydown', function (e) {
        if (e.repeat) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); self._run(); }
      });
      this._apply();
    }
    _apply() { this.setAttribute('data-style', getStyle()); }
    _run() {
      if (!this._hass) return;
      var p = this._hass.callService('script', this._config.script, {});
      // A refusal shows as Home Assistant's own toast; the hub's reason comes as a notification.
      var self = this;
      if (p && p.catch) p.catch(function (e) {
        self.dispatchEvent(new CustomEvent('hass-notification', { bubbles: true, composed: true, detail: { message: String((e && e.message) || e) } }));
      });
    }
  }

  class VibesLookStyleCard extends HTMLElement {
    setConfig(config) {
      this._config = config || {};
      this._render();
    }
    set hass(hass) { this._hass = hass; }
    getCardSize() { return 1; }
    getGridOptions() { return { columns: 'full', rows: 1, min_rows: 1 }; }
    connectedCallback() {
      var self = this;
      this._onStyle = function () { self._apply(); };
      window.addEventListener(EVENT, this._onStyle);
      window.addEventListener('storage', this._onStyle);
      this._apply();
    }
    disconnectedCallback() {
      window.removeEventListener(EVENT, this._onStyle);
      window.removeEventListener('storage', this._onStyle);
    }
    _render() {
      var c = this._config;
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      var opt = function (id, icon, text) {
        return '<button type="button" data-v="' + id + '" aria-pressed="false"><ha-icon icon="' + icon + '"></ha-icon><span>' + esc(text) + '</span></button>';
      };
      this.shadowRoot.innerHTML = '<style>' + BASE +
        // The label wraps rather than clips (Spanish runs about a quarter longer);
        // on a narrow phone the two choices drop their icons to leave it room.
        'ha-card{display:flex;align-items:center;gap:6px;padding:6px 6px 6px 14px;min-height:56px;container-type:inline-size}' +
        '.lbl{flex:1 1 0;min-width:0;color:var(--secondary-text-color);font-size:14px;line-height:1.3;padding-bottom:2px}' +
        '@container (max-width: 340px){button ha-icon{display:none}.lbl{font-size:13px}}' +
        '.seg{display:flex;flex:none;background:var(--secondary-background-color,rgba(127,127,127,.12));border-radius:10px;padding:3px}' +
        'button{display:flex;align-items:center;gap:6px;border:0;background:none;font:inherit;font-size:14px;line-height:1.35;' +
        'color:var(--secondary-text-color);padding:7px 12px 8px;border-radius:8px;cursor:pointer;' +
        'transition:background-color .18s ease-out,color .18s ease-out;-webkit-tap-highlight-color:transparent}' +
        'button ha-icon{--mdc-icon-size:18px}' +
        'button[aria-pressed=true]{background:var(--primary-color);color:var(--text-primary-color,#fff);font-weight:500}' +
        'button:focus-visible{outline:2px solid var(--primary-color);outline-offset:1px}' +
        '</style><ha-card><span class="lbl">' + esc(c.label || 'Show looks as') + '</span><div class="seg" role="group" aria-label="' + esc(c.label || 'Show looks as') + '">' +
        opt('icons', 'mdi:shape-outline', c.icons || 'Icons') + opt('colours', 'mdi:palette', c.colours || 'Colours') + '</div></ha-card>';
      var bs = this.shadowRoot.querySelectorAll('button');
      for (var i = 0; i < bs.length; i++) {
        bs[i].addEventListener('click', function () { setStyle(this.getAttribute('data-v')); });
      }
      this._apply();
    }
    _apply() {
      if (!this.shadowRoot) return;
      var s = getStyle();
      var bs = this.shadowRoot.querySelectorAll('button');
      for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', String(bs[i].getAttribute('data-v') === s));
    }
  }

  if (!customElements.get('vibes-look-card')) customElements.define('vibes-look-card', VibesLookCard);
  if (!customElements.get('vibes-look-style-card')) customElements.define('vibes-look-style-card', VibesLookStyleCard);
  window.customCards = window.customCards || [];
  window.customCards.push(
    { type: 'vibes-look-card', name: 'Vibes look', description: 'One Vibes look: icon in its colour, or its colour band.' },
    { type: 'vibes-look-style-card', name: 'Vibes Icons / Colours', description: 'Show Vibes looks as icons or colours (this device).' }
  );
})();
