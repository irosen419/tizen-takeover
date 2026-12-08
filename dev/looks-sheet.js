#!/usr/bin/env node
'use strict';
/*
 * The Looks catalog as one picture: every whole-room look (pi/roomlooks.js)
 * with its parts as plain colour chips: the wall's four swatches, the floor
 * lamp, Bar 1, Bar 2 and the two kitchen bulbs (Kitchen 2 the main bulb,
 * Kitchen 1). A light fired as a Govee app snapshot says so (its colours are
 * the app's). English only; dark rounded cards (DESIGN.md, docs/design-tokens.css).
 *
 *   node dev/looks-sheet.js [--out <file.png>] [--html <file.html>] [--fx]
 *   --fx: only the wall effect and board preset looks (their wall chips are
 *   the effect's colours; the board draws the motion).
 *   --presets: only the looks with a lamp and bars preset (the Chill pair,
 *   Rainforest, Thunderstorm, Octane, Warm drift and the moods using them).
 *
 * Default out: /mnt/project-files/looks-catalog/looks-sheet.png.
 * Needs Playwright (require('playwright')).
 */
const fs = require('fs');
const path = require('path');
const roomLooks = require('../pi/roomlooks');

const DEFAULT_OUT = path.join('/mnt/project-files/', 'looks-catalog', 'looks-sheet.png');
const COLS = 3;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function chips(colors) {
  return '<span class="chips">' + colors.map((c) => '<i style="background:' + esc(c) + '"></i>').join('') + '</span>';
}

function lightRow(label, L) {
  if (!L) return '<div class="row"><b>' + label + '</b><span class="note">none</span></div>';
  const body = L.snapshot ? '<span class="note">Govee app snapshot</span>' : chips(L.colors || []);
  return '<div class="row"><b>' + label + '</b>' + body + '<span class="pct">' + (L.brightness === null || L.brightness === undefined ? '' : L.brightness + '%') + '</span></div>';
}

function card(l) {
  const p = l.parts;
  const k = p.kitchen;
  const tags = [];
  if (l.preset) tags.push('preset ' + l.preset);
  if (l.kind) tags.push(l.kind === 'preset' ? 'board preset' : l.kind === 'lights' ? 'lamp and bars preset' : 'wall effect');
  if (p.motion && p.motion !== 'still') tags.push(p.motion);
  return '<div class="card">' +
    '<div class="head"><span class="name">' + esc(l.name) + '</span><span class="id">' + esc(l.id) + (tags.length ? ' · ' + esc(tags.join(' · ')) : '') + '</span></div>' +
    '<div class="row"><b>Wall</b>' + chips(p.wall.swatches) + '<span class="pct">' + (p.wall.bri ? p.wall.bri + '%' : '') + '</span></div>' +
    lightRow('Lamp', p.lamp) + lightRow('Bar 1', p.bar1) + lightRow('Bar 2', p.bar2) +
    '<div class="row"><b>Kitchen 2</b>' + chips([k.kitchen2]) + '<b class="k1">Kitchen 1</b>' + chips([k.kitchen1]) + '<span class="pct">' + (k.pct2 != null && k.pct1 !== k.pct2 ? k.pct2 + '% / ' + k.pct1 : k.pct) + '%</span></div>' +
    '</div>';
}

// only 'fx': the wall effect and board preset looks alone; 'presets': looks with a lamp and bars preset.
function html(only) {
  const list = roomLooks.catalog().filter((l) => only === 'fx' ? l.kind === 'effect' || l.kind === 'preset' : only === 'presets' ? !!l.preset : true);
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
    'body{margin:0;background:#050506;color:#f4f5f7;font-family:"Helvetica Neue",Arial,sans-serif;padding:28px;width:' + (COLS * 440 + (COLS - 1) * 16) + 'px}' +
    'h1{font-size:26px;font-weight:500;margin:0 0 6px}' +
    '.sub{color:#a4a8b3;font-size:15px;margin:0 0 20px;line-height:1.3}' +
    '.grid{font-size:0}' +
    '.card{display:inline-block;vertical-align:top;width:440px;box-sizing:border-box;margin:0 16px 16px 0;padding:14px 16px;background:#0e0f12;border:1px solid rgba(255,255,255,0.10);border-radius:18px;font-size:14px}' +
    '.card:nth-child(' + COLS + 'n){margin-right:0}' +
    '.head{margin-bottom:8px;line-height:1.3}.name{font-size:18px;font-weight:500;margin-right:8px}.id{color:#6c7180;font-size:13px}' +
    '.row{height:26px;line-height:26px;white-space:nowrap}' +
    '.row b{display:inline-block;width:74px;color:#a4a8b3;font-weight:500;font-size:13px;vertical-align:middle}' +
    '.row b.k1{width:66px;margin-left:16px}' +
    '.chips{display:inline-block;vertical-align:middle;line-height:0}' +
    '.chips i{display:inline-block;width:30px;height:18px;border-radius:6px;margin-right:4px;border:1px solid rgba(255,255,255,0.12)}' +
    '.note{color:#6c7180;font-size:13px;vertical-align:middle}' +
    '.pct{color:#6c7180;font-size:12px;margin-left:6px;vertical-align:middle}' +
    '</style></head><body>' +
    '<h1>' + (only === 'fx' ? 'Wall effects and board presets as looks: ' : only === 'presets' ? 'Lamp and bars presets as looks: ' : 'Looks catalog: ') + list.length + ' looks</h1>' +
    '<p class="sub">Each look\'s parts: wall swatches, floor lamp, Bar 1, Bar 2 (sections in order, a run of one colour shown once) and the kitchen bulbs. Percent is brightness; a wall with no percent keeps the mood\'s or effect\'s own.</p>' +
    '<div class="grid">' + list.map(card).join('') + '</div></body></html>';
}

async function main(argv) {
  const oi = argv.indexOf('--out');
  const out = oi >= 0 ? argv[oi + 1] : DEFAULT_OUT;
  const hi = argv.indexOf('--html');
  const page = html(argv.indexOf('--fx') >= 0 ? 'fx' : argv.indexOf('--presets') >= 0 ? 'presets' : '');
  if (hi >= 0) fs.writeFileSync(argv[hi + 1], page);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    await p.setContent(page);
    await p.screenshot({ path: out, fullPage: true });
  } finally {
    await browser.close();
  }
  console.log('wrote ' + out);
}

module.exports = { html };

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e && e.message); process.exit(1); });
