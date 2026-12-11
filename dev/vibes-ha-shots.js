/*
 * Pictures of the Home Assistant Vibes dashboard (dev/vibes-ha.js), drawn from
 * the generated dashboard itself in a plain look-alike of Home Assistant's
 * dark "sections" view (not Home Assistant: its real cards, icons and spacing
 * differ a little). Sample state: Rainforest on, two favourites, Undo open.
 *
 *   node dev/vibes-ha-shots.js --out <folder> [--scale 2]
 *
 * Writes <lang>-<view>-phone.png (430 wide) and <lang>-looks-wide.png (1280 wide).
 * Icons are a coloured dot (no icon font offline). Never touches a light.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const ha = require('./vibes-ha');
const roomLooks = require('../pi/roomlooks');

const args = process.argv.slice(2);
function arg(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; }
const OUT = path.resolve(arg('--out') || path.join(os.tmpdir(), 'vibes-ha-shots'));
const SCALE = Number(arg('--scale')) || 2;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colourOf = {};
roomLooks.SCREEN_LOOKS.forEach((l) => { colourOf['script.vibes_' + l.id.replace(/-/g, '_')] = l.color; });

// Sample state for the picture.
const FAVS = ['rainforest', 'chill'];
const STATE = {
  'switch.vibes_room_power': 'on', 'switch.vibes_room_wall': 'on', 'switch.vibes_room_lamp': 'on',
  'switch.vibes_room_bars': 'on', 'switch.vibes_room_kitchen': 'off',
  'light.vibes_floor_lamp': 'on', 'light.vibes_bar_1': 'on', 'light.vibes_bar_2': 'off',
  'sensor.vibes_now': 'undo', 'select.vibes_follow_music': 'Off'
};
for (let n = 1; n <= ha.FAV_SLOTS; n++) STATE['sensor.vibes_favourite_' + n] = FAVS[n - 1] || 'none';

function visible(card) {
  return (card.visibility || []).every((c) => (c.state !== undefined ? STATE[c.entity] === c.state : STATE[c.entity] !== c.state_not));
}

function nowText(lang) {
  const es = lang === 'es';
  const w = (k) => ha.word(k, lang);
  return [
    w('wall') + ': <b>' + (es ? roomLooks.lookById('rainforest').es : 'Rainforest') + '</b>',
    w('lamps') + ': <b>' + (es ? roomLooks.lookById('rainforest').es : 'Rainforest') + '</b>',
    w('roomLights') + ': ' + w('someOn').replace('{n}', '2').replace('{m}', '5'),
    w('sound') + ': ' + w('quiet'),
    w('follow') + ': ' + w('off')
  ].join('<br>');
}

function card(c, lang) {
  if (!visible(c)) return '';
  const span = (c.grid_options && c.grid_options.columns) || 12;
  const st = 'grid-column: span ' + span;
  if (c.type === 'heading') return '<div class="hd ' + (c.heading_style || 'title') + '" style="grid-column: span 12">' + esc(c.heading) + '</div>';
  if (c.type === 'markdown') return '<div class="cd md" style="grid-column: span 12">' + (c.content.indexOf('{%') >= 0 ? nowText(lang) : esc(c.content).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/&lt;br&gt;/g, '<br>')) + '</div>';
  if (c.type === 'button') {
    const col = colourOf[c.tap_action.perform_action] || '#9aa4b2';
    return '<div class="cd bt" style="' + st + '"><i style="background:' + col + '"></i><span>' + esc(c.name) + '</span></div>';
  }
  // The looks card (dev/vibes-look-card.js): both switches, then the looks by colour (Icons shows the look's colour as a dot here).
  if (c.type === 'custom:vibes-looks-card') {
    const by = {};
    c.looks.forEach((l) => { by[l.id] = l; });
    const sw = (label, a, b) => '<div class="cd seg" style="grid-column: span 12"><span>' + esc(label) + '</span><b class="on">' + esc(a) + '</b><b>' + esc(b) + '</b></div>';
    return sw(c.label, c.icons, c.colours) + sw(c.sortLabel, c.byColour, c.azLabel) + c.groups.map((g) =>
      '<div class="hd title" style="grid-column: span 12">' + esc(g.heading) + '</div>' + g.ids.map((id) =>
        '<div class="cd bt" style="grid-column: span 4"><i style="background:' + by[id].color + '"></i><span>' + esc(by[id].name) + '</span></div>').join('')).join('');
  }
  if (c.type === 'tile') {
    const on = STATE[c.entity] === 'on';
    let val = on ? (lang === 'es' ? 'Encendido' : 'On') : (lang === 'es' ? 'Apagado' : 'Off');
    if (c.entity === 'select.vibes_follow_music') val = ha.word('modeOff', lang);
    if (/^sensor\.vibes_favourite_/.test(c.entity)) {
      const l = roomLooks.lookById(STATE[c.entity]);
      val = l ? (lang === 'es' ? l.es : l.name) : '';
    }
    const lit = on || /^sensor/.test(c.entity);
    const feat = (c.features || []).map((f) => (f.type === 'select-options'
      ? '<div class="ft sel">' + esc(STATE[c.entity]) + '</div>'
      : '<div class="ft ' + f.type + (on ? ' on' : '') + '"></div>')).join('');
    return '<div class="cd tl' + (c.vertical ? ' vt' : '') + '" style="' + st + '"><div class="row"><i class="' + (lit ? 'lit' : '') + '"></i><div><b>' + esc(c.name) + '</b><small>' + esc(val) + '</small></div></div>' + feat + '</div>';
  }
  return '';
}

function page(lang, viewIx) {
  const d = ha.dashboardData(lang);
  const v = d.views[viewIx];
  const tabs = d.views.map((x, i) => '<span class="' + (i === viewIx ? 'on' : '') + '">' + esc(x.title) + '</span>').join('');
  const secs = v.sections.map((s) => '<section>' + s.cards.map((c) => card(c, lang)).join('') + '</section>').join('');
  return '<!doctype html><html lang="' + lang + '"><meta charset="utf-8"><style>' +
    'body{margin:0;background:#111418;color:#e3e6ea;font:15px/1.35 Roboto,"Segoe UI",system-ui,sans-serif}' +
    'header{background:#1c1f24;padding:14px 16px 0}header h1{margin:0 0 8px;font-size:20px;font-weight:500}' +
    '.tabs span{display:inline-block;padding:8px 12px;color:#9aa4b2}.tabs span.on{color:#fff;border-bottom:2px solid #03a9f4}' +
    'main{display:flex;flex-wrap:wrap;gap:16px;padding:16px;align-items:flex-start}' +
    'section{flex:1 1 360px;max-width:520px;display:grid;grid-template-columns:repeat(12,1fr);gap:8px}' +
    '.hd{font-size:18px;font-weight:500;padding:10px 2px 2px}.hd.subtitle{font-size:14px;color:#9aa4b2;padding-top:12px}' +
    '.cd{background:#1c1f24;border-radius:12px;padding:12px;box-sizing:border-box;min-width:0}' +
    '.seg{display:flex;align-items:center;gap:6px;padding:6px 6px 6px 14px}.seg span{flex:1;color:#9aa4b2}.seg b{font-weight:400;padding:7px 12px;border-radius:8px;color:#9aa4b2}.seg b.on{background:#03a9f4;color:#fff}' +
    '.md{line-height:1.6}.md b{color:#fff}' +
    '.bt{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;min-height:96px;justify-content:center}' +
    '.bt i{width:26px;height:26px;border-radius:50%;flex:none}.bt span{overflow-wrap:anywhere;padding-bottom:2px}' +
    '.tl .row{display:flex;gap:10px;align-items:center}.tl i{width:34px;height:34px;border-radius:50%;background:#2c3036;flex:none}' +
    '.tl i.lit{background:#ffb74d}.tl b{display:block;font-weight:500}.tl small{color:#9aa4b2;font-size:13px}' +
    '.tl.vt .row{flex-direction:column;text-align:center;gap:6px}' +
    '.ft{height:36px;border-radius:10px;background:#2c3036;margin-top:10px}.ft.light-brightness.on{background:linear-gradient(90deg,#ffb74d 60%,#2c3036 60%)}' +
    '.ft.sel{padding:8px 12px;box-sizing:border-box;color:#e3e6ea}.ft.sel:after{content:" \\25BE";color:#9aa4b2}' +
    '.ft.toggle{display:flex;padding:3px;box-sizing:border-box}.ft.toggle:before{content:"";flex:0 0 50%;border-radius:8px;background:#3a3f46}.ft.toggle.on:before{margin-left:50%;background:#ffb74d}' +
    '</style><header><h1>' + esc(d.title) + '</h1><div class="tabs">' + tabs + '</div></header><main>' + secs + '</main></html>';
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const shots = [];
  for (const lang of ['en', 'es']) {
    for (const [w, vi, name] of [[430, 0, 'looks-phone'], [430, 1, 'lamp-and-bars-phone'], [430, 2, 'follow-music-phone'], [1280, 0, 'looks-wide']]) {
      const p = await browser.newPage({ viewport: { width: w, height: 900 }, deviceScaleFactor: SCALE });
      await p.setContent(page(lang, vi));
      const f = path.join(OUT, lang + '-' + name + '.png');
      await p.screenshot({ path: f, fullPage: true });
      shots.push(f);
      await p.close();
    }
  }
  await browser.close();
  console.log(shots.join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
