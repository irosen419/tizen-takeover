/*
 * Budget lab's cap on the wall tablet (tablet mode, a touch screen):
 * node dev/budget-lab-touch-test.js
 *
 * Runs the real hub in headless Chromium against the real hub server from
 * pi/, with the clock at the real now and every date relative to today,
 * fingers sent as CDP touch events (as Chrome 52 gets them). Checks:
 *   - the cap shows a knob on its line, a Save button and the drag hint;
 *   - a tap on the big number, the label, the hint or a merchant row never
 *     saves (the Pi's goal file stays as it was);
 *   - a tap on the line sets the cap there ($5 steps); a drag along it
 *     scrubs it and the saved $60 mark catches it ("Saved"); a sideways drag
 *     from the big number moves it by the finger's distance; an up or down
 *     swipe leaves it alone; a tap on an arrow moves it $1;
 *   - Save right after a drag is ignored; a deliberate Save saves the cap
 *     on the slider as the daily goal and says "Saved";
 *   - Guest mode: no Save button, a drag and an arrow change nothing, OK on
 *     the remote saves nothing;
 *   - the TV (no tablet mode): no knob and no Save, Right and OK as before;
 *   - Put it somewhere's buckets (the split): on the TV Down reaches each
 *     bucket, Right and Left move it $5 inside what the cap frees (up from
 *     Unassigned first, then from the buckets under it), OK saves the cap
 *     and then the split (POST /budget/split, passed to a stand-in budget
 *     app), a split the budget app refuses leaves the cap saved and says so,
 *     Fit cap to my split sets the cap at which the pool equals the split;
 *     on the tablet a tap on a bucket's arrow moves it $5 and never saves,
 *     Save saves both; in Guest mode nothing moves and nothing is sent;
 *   - Spanish, and Spanish 25% longer: the Save button and the hint whole,
 *     accents whole, nothing outside the cap's box; the buckets, Unassigned
 *     and Fit cap whole and inside the panel.
 * Needs Playwright and port 8095 free. Prints one line per check and
 * "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');
const H = require('./awws-harness');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

const AT = Date.now();
function chicagoToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: H.sample.TZ }).format(new Date(AT)); }
function day(offset) {
  const t = Date.parse(chicagoToday() + 'T12:00:00Z') + offset * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

const LAYOUT = [{ widget: 'budget-lab', x: 0, y: 0, w: 4, h: 3 }, { widget: 'budget-room', x: 4, y: 0, w: 4, h: 3 }];

function snapshot() {
  const sentAt = new Date(AT - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  const t = new Date(Date.parse(chicagoToday() + 'T12:00:00Z'));
  return {
    v: 1, sentAt: sentAt,
    lab: {
      room: 4000, spentToday: 20, daysLeft: 10, cardDate: day(10), monthDay: t.getUTCDate(),
      merchants: [{ label: 'DoorDash', spent: 120, count: 6 }, { label: 'Amazon', spent: 90, count: 3 }]
    },
    // The goal history reaches the lab through pace (the Pi adds pace.goals).
    pace: { asOf: sentAt, days: [-7, -6, -5, -4, -3, -2, -1].map((o) => ({ date: day(o), spent: 40 + 3 * o * o, cap: 70 })) }
  };
}

// What the cap shows now.
function cap(page) {
  return page.evaluate(() => {
    const T = window.HUB_BUDGET_LAB_TEST;
    const r = T.result();
    const save = document.querySelector('#panel .bl-save');
    return {
      cap: r && r.cap, capMax: r && r.capMax, c0: r && r.c0,
      big: (document.querySelector('#panel .bl-big') || {}).textContent,
      save: save ? { text: save.textContent, cls: save.className, shown: getComputedStyle(save).display !== 'none' } : null,
      knob: !!document.querySelector('#panel .bl-knob') && getComputedStyle(document.querySelector('#panel .bl-knob')).display !== 'none'
    };
  });
}
function rectOf(page, sel) {
  return page.evaluate((s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel);
}
function goalFile(env) {
  try { return fs.readFileSync(path.join(env.dataDir, 'budget-goal.json'), 'utf8'); } catch (e) { return ''; }
}
function lastGoal(env) {
  const h = JSON.parse(goalFile(env) || '{"history":[]}').history || [];
  return h.length ? h[h.length - 1].goal : null;
}
function toast(page) {
  return page.evaluate(() => { const t = document.getElementById('toast'); return t && t.classList.contains('show') ? t.textContent : (t ? t.textContent : ''); });
}

async function finger(cdp, pts, gap) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0].x, y: pts[0].y }] });
  for (let i = 1; i < pts.length; i++) {
    await H.sleep(gap || 16);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pts[i].x, y: pts[i].y }] });
  }
  await H.sleep(20);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await H.sleep(120);
}
function line(a, b, n) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
  return out;
}
async function tap(cdp, x, y) { await finger(cdp, [{ x: x, y: y }]); }

async function openLab(page) {
  await H.sleep(800);
  await H.openPanel(page, 'budget-lab');
  if (await page.evaluate(() => window.HUB_TEST.mode()) !== 'full') await H.fullScreen(page);
  await H.sleep(300);
}

// A stand-in budget app for POST /api/lab/split: answers with the split, or fails.
function fakeBudgetApp() {
  const app = { seen: [], fail: 0 };
  app.srv = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      app.seen.push({ method: req.method, url: req.url, body: body });
      const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (app.fail) return send(app.fail, { error: 'no' });
      send(200, { ok: true, split: ['savings', 'awws', 'buffer'].map((k) => ({ key: k, amount: body[k] })) });
    });
  });
  return new Promise((resolve) => app.srv.listen(0, '127.0.0.1', () => { app.port = app.srv.address().port; resolve(app); }));
}

// Put it somewhere as it stands: the split's figures, the focused row, the texts.
function split(page) {
  return page.evaluate(() => {
    const r = window.HUB_BUDGET_LAB_TEST.result();
    const f = document.querySelector('#panel .is-focused');
    const text = (s) => { const n = document.querySelector('#panel ' + s); return n ? n.textContent : null; };
    return {
      cap: r.cap, pool: r.split.pool, unassigned: r.split.unassigned, over: r.split.over, changed: r.split.changed,
      plans: r.split.rows.map((x) => x.plan), fit: r.split.fit,
      session: window.HUB_BUDGET_LAB_TEST.session().split || null,
      focused: f ? f.getAttribute('data-key') : null,
      extra: text('.bl-dextra'), fitText: text('.bl-fit-text'),
      vals: Array.prototype.map.call(document.querySelectorAll('#panel .bl-dmove .bl-dval'), (n) => n.textContent)
    };
  });
}
async function focusKey(page, key) {
  for (const dir of ['ArrowDown', 'ArrowUp']) {
    for (let i = 0; i < 25; i++) {
      if ((await split(page)).focused === key) return;
      await H.key(page, dir);
    }
  }
  throw new Error('never reached ' + key);
}

async function main() {
  const app = await fakeBudgetApp();
  const env = await H.start({ at: AT, snapshot: false, calendars: false, budgetGoals: [{ from: day(-20), goal: 60 }],
    budgetApp: { url: 'http://127.0.0.1:' + app.port, token: 'budget-app-token' } });
  try {
    await env.setBudget(snapshot());
    let page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      const cdp = await page.ctx.newCDPSession(page);
      const before = goalFile(env);

      await check('tablet: a knob on the line, a Save button with the cap, the drag hint', async () => {
        const c = await cap(page);
        assert.ok(c.knob, 'no knob');
        assert.ok(c.save && c.save.shown, JSON.stringify(c.save));
        assert.ok(c.capMax >= 300, 'want a wide slider, got ' + c.capMax);
        assert.strictEqual(c.save.text, 'Save $' + Math.floor(c.cap));
        const hint = await page.evaluate(() => document.querySelector('#panel .bl-hint').textContent);
        assert.ok(/^Drag along the line/.test(hint), hint);
        assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#panel .bl-hero .bl-keyhint').length), 0);
      });

      await check('tablet: taps on the number, the label, the hint and a merchant row never save', async () => {
        const c0 = await cap(page);
        for (const sel of ['#panel .bl-big', '#panel .bl-label', '#panel .bl-hint', '#panel .bl-result', '#panel .bl-cut']) {
          const r = await rectOf(page, sel);
          if (!r) { if (sel === '#panel .bl-cut') continue; throw new Error('no ' + sel); }
          await tap(cdp, r.x + r.w / 2, r.y + r.h / 2);
          await tap(cdp, r.x + r.w / 2 + 3, r.y + r.h / 2);      // a quick second tap
        }
        await H.sleep(400);
        assert.strictEqual(goalFile(env), before, 'the goal changed');
        assert.strictEqual((await cap(page)).cap, c0.cap);
        assert.strictEqual(await page.evaluate(() => window.HUB_TEST.open()), 'budget-lab');
      });

      const tr = await rectOf(page, '#panel .bl-track');
      const at = (f) => ({ x: tr.x + tr.w * f, y: tr.y + tr.h / 2 });

      await check('tablet: a tap on the line sets the cap there, in $5 steps', async () => {
        const p = at(0.25);
        await tap(cdp, p.x, p.y);
        const c = await cap(page);
        assert.strictEqual(c.cap % 5 === 0 || c.cap === c.capMax, true, String(c.cap));
        assert.ok(Math.abs(c.cap - 0.25 * c.capMax) <= 5, c.cap + ' vs ' + 0.25 * c.capMax);
        assert.strictEqual(goalFile(env), before);
      });

      await check('tablet: a tap just under the drawn line still lands on it (a wide touch area)', async () => {
        const p = at(0.5);
        await tap(cdp, p.x, p.y + tr.h / 2 + 18);
        const c = await cap(page);
        assert.ok(Math.abs(c.cap - 0.5 * c.capMax) <= 5, c.cap + ' vs ' + 0.5 * c.capMax);
      });

      await check('tablet: a drag along the line scrubs the cap; the saved $60 mark catches it and Save says Saved', async () => {
        const c1 = await cap(page);
        const to = at(61 / c1.capMax);
        await finger(cdp, line(at(0.8), to, 14));
        let c = await cap(page);
        assert.strictEqual(c.cap, 60);
        assert.strictEqual(c.big, '$60');
        assert.ok(/\bis-done\b/.test(c.save.cls) && c.save.text === 'Saved', JSON.stringify(c.save));
        // From 560-ish down to 60 is one drag, not hundreds of taps.
        await finger(cdp, line(at(0.5), at(0.6), 6));
        c = await cap(page);
        assert.ok(c.cap > 60 && c.save.text === 'Save $' + Math.floor(c.cap), JSON.stringify(c));
        assert.strictEqual(goalFile(env), before);
      });

      await check('tablet: a sideways drag from the big number moves the cap by the finger\'s distance', async () => {
        await tap(cdp, at(0.5).x, at(0.5).y);
        const c1 = await cap(page);
        const b = await rectOf(page, '#panel .bl-big');
        const from = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
        await finger(cdp, line(from, { x: from.x - tr.w * 0.1, y: from.y + 4 }, 8));
        const c = await cap(page);
        assert.ok(Math.abs((c1.cap - c.cap) - 0.1 * c.capMax) <= 6, c1.cap + ' -> ' + c.cap);
      });

      await check('tablet: an up or down swipe on the cap leaves it alone', async () => {
        const c1 = await cap(page);
        const p = at(0.3);
        await finger(cdp, line({ x: p.x, y: p.y - 10 }, { x: p.x + 6, y: p.y - 160 }, 8));
        assert.strictEqual((await cap(page)).cap, c1.cap);
        // The swipe scrolled the page: back to the top for the next checks.
        await page.evaluate(() => { document.querySelector('#panel .panel-body').scrollTop = 0; });
        await H.sleep(100);
      });

      await check('tablet: a tap on an arrow moves the cap $1, never saves', async () => {
        const c1 = await cap(page);
        const a = await rectOf(page, '#panel .bl-arrow.is-right');
        await page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2);
        await H.sleep(150);
        assert.strictEqual((await cap(page)).cap, Math.floor(c1.cap) + 1);
        assert.strictEqual(goalFile(env), before);
      });

      await check('tablet: Save right after a drag is ignored; a deliberate Save saves the cap as the daily goal', async () => {
        await finger(cdp, line(at(0.2), at(0.15), 4));
        const c1 = await cap(page);
        const s = await rectOf(page, '#panel .bl-save');
        await page.touchscreen.tap(s.x + s.w / 2, s.y + s.h / 2);       // within 400 ms of the drag
        await H.sleep(150);
        assert.strictEqual(goalFile(env), before, 'saved too soon');
        await H.sleep(500);
        await page.touchscreen.tap(s.x + s.w / 2, s.y + s.h / 2);
        await H.until(() => lastGoal(env) === Math.floor(c1.cap), 4000, 'the goal was not saved').catch(async (e) => { throw new Error(e.message + ' ' + JSON.stringify({ c1: c1, now: await cap(page), file: goalFile(env), toast: await toast(page) })); });
        await H.until(() => cap(page).then((c) => c.save && c.save.text === 'Saved'), 4000, 'Save never said Saved');
        assert.ok(/Your cap saved/.test(await toast(page)), await toast(page));
      });

      await check('tablet: no console errors', async () => {
        assert.deepStrictEqual(H.errorsOf(page, true), []);
      });
    } finally { await page.ctx.close(); }

    // Guest mode: read only.
    page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', storage: { 'homeHub.budget.seen.v1': '[]', 'homeHub.guest.v1': 'on' } });
    try {
      await openLab(page);
      const cdp = await page.ctx.newCDPSession(page);
      await check('guest: no Save button; a drag, a tap on the line, an arrow and OK change and save nothing', async () => {
        const before = goalFile(env);
        const c1 = await cap(page);
        assert.ok(c1.save && !c1.save.shown, JSON.stringify(c1.save));
        const tr = await rectOf(page, '#panel .bl-track');
        await finger(cdp, line({ x: tr.x + tr.w * 0.7, y: tr.y }, { x: tr.x + tr.w * 0.1, y: tr.y }, 10));
        await tap(cdp, tr.x + tr.w * 0.3, tr.y);
        const a = await rectOf(page, '#panel .bl-arrow.is-left');
        await page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2);
        await H.sleep(200);
        assert.strictEqual((await cap(page)).cap, c1.cap);
        await H.key(page, 'Enter');
        await H.sleep(500);
        assert.strictEqual(goalFile(env), before);
        assert.ok(/Guest mode is on/.test(await toast(page)), await toast(page));
      });
    } finally { await page.ctx.close(); }

    // The TV: as before.
    page = await env.newPage({ layout: LAYOUT, storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      await check('TV: no knob, no Save, the key hint; Right moves the cap $1 and OK saves it', async () => {
        const c1 = await cap(page);
        assert.strictEqual(c1.save, null);
        assert.strictEqual(c1.knob, false);
        assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#panel .bl-hero .bl-keyhint').length), 1);
        assert.ok(/^Hold/.test(await page.evaluate(() => document.querySelector('#panel .bl-hint').textContent)));
        await H.key(page, 'ArrowRight');
        const c2 = await cap(page);
        assert.strictEqual(c2.cap, Math.floor(c1.cap) + 1);
        await H.key(page, 'Enter');
        await H.until(() => lastGoal(env) === c2.cap, 4000, 'OK did not save');
      });
    } finally { await page.ctx.close(); }

    // Put it somewhere on the TV: the buckets move inside what the cap frees.
    page = await env.newPage({ layout: LAYOUT, storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      await check('TV split: at the calculated cap nothing is freed; the split needs more, Fit cap names the cap', async () => {
        const s = await split(page);
        assert.strictEqual(s.pool, 0);
        assert.deepStrictEqual(s.plans, [500, 150, 350]);
        assert.strictEqual(s.over, 1000);
        assert.ok(/needs \$1,000 more/.test(s.extra), s.extra);
        assert.ok(s.fit.ok && /^Fit cap to my split: \$\d+ a day$/.test(s.fitText), s.fitText);
      });
      await check('TV split: Down reaches each bucket; Right takes from Unassigned, then from the buckets under it; Left gives back', async () => {
        // The cap $200 under the calculated one: $2,000 freed, $1,000 unassigned.
        await focusKey(page, 'cap');
        const c0 = (await split(page)).cap;
        for (let i = 0; i < 200; i++) await page.keyboard.press('ArrowLeft');
        await H.sleep(200);
        let s = await split(page);
        assert.strictEqual(s.cap, c0 - 200);
        assert.deepStrictEqual([s.pool, s.unassigned, s.over], [2000, 1000, 0]);
        assert.ok(/^Unassigned: \$1,000$/.test(s.extra), s.extra);
        await focusKey(page, 'split-awws');
        await H.key(page, 'ArrowRight');
        s = await split(page);
        assert.deepStrictEqual(s.session, { savings: 500, awws: 155, buffer: 350 });
        assert.strictEqual(s.unassigned, 995);
        assert.strictEqual(s.vals[1], '$155 of $155');
        // Savings to the whole pool: Unassigned first, then buffer, then AWWS.
        await focusKey(page, 'split-savings');
        for (let i = 0; i < 300; i++) await page.keyboard.press('ArrowRight');
        await H.sleep(200);
        s = await split(page);
        assert.deepStrictEqual(s.session, { savings: 2000, awws: 0, buffer: 0 });
        assert.strictEqual(s.unassigned, 0);
        await H.key(page, 'ArrowLeft', 2);
        s = await split(page);
        assert.deepStrictEqual([s.session.savings, s.unassigned], [1990, 10]);
      });
      await check('TV split: OK saves the cap and then the split; the new split comes back in the snapshot', async () => {
        const s = await split(page);
        await H.key(page, 'Enter');
        await H.until(() => lastGoal(env) === Math.floor(s.cap), 4000, 'the cap was not saved');
        await H.until(() => app.seen.length === 1, 4000, 'the split was not sent');
        assert.deepStrictEqual(app.seen[0], { method: 'POST', url: '/api/lab/split', body: { savings: 1990, awws: 0, buffer: 0 } });
        await H.until(() => split(page).then((x) => !x.changed && x.plans[0] === 1990), 4000, 'the new split did not come back');
        assert.ok(/^Saved: your cap, \$\d+ a day, and your split$/.test(await toast(page)), await toast(page));
      });
      await check('TV split: a split the budget app refuses leaves the cap saved, and the toast says so', async () => {
        app.fail = 500;
        await focusKey(page, 'split-awws');
        await H.key(page, 'ArrowRight');
        await focusKey(page, 'cap');
        await H.key(page, 'ArrowRight');
        const s = await split(page);
        await focusKey(page, 'split-awws');
        await H.key(page, 'Enter');
        await H.until(() => lastGoal(env) === Math.floor(s.cap), 4000, 'the cap was not saved');
        await H.until(() => toast(page).then((t) => /Your cap saved, but not your split/.test(t)), 4000, 'no toast');
        assert.strictEqual(app.seen.length, 2);
        assert.ok((await split(page)).changed, 'the unsaved split stays on screen to try again');
        app.fail = 0;
      });
      await check('TV split: Fit cap to my split sets the cap at which the freed money equals the split', async () => {
        await focusKey(page, 'fitsplit');
        let s = await split(page);
        assert.ok(s.fit.ok, JSON.stringify(s.fit));
        await H.key(page, 'Enter');
        s = await split(page);
        assert.strictEqual(s.pool, s.plans.reduce((a, b) => a + b, 0));
        assert.deepStrictEqual([s.unassigned, s.over, s.fit.reason], [0, 0, 'fits']);
        assert.ok(/already fits/.test(await page.evaluate(() => document.querySelector('#panel .bl-fit-why').textContent)));
        assert.strictEqual(app.seen.length, 2, 'Fit cap never saves');
      });
      await check('TV split: OK while the cap is still saving is ignored, never stuck; OK works again after the answer', async () => {
        // Hold the cap's save for a moment.
        await page.route('**/budget/goal', async (route) => { await H.sleep(1500); await route.continue(); });
        const n = app.seen.length;
        await focusKey(page, 'split-savings');
        await H.key(page, 'ArrowLeft');
        const first = (await split(page)).session;
        await H.key(page, 'Enter');                 // the cap is on its way
        await H.key(page, 'ArrowLeft');
        await H.key(page, 'Enter');                 // ignored: a save is on its way
        await H.until(() => app.seen.length === n + 1, 6000, 'the first split was not sent');
        assert.deepStrictEqual(app.seen[n].body, first);
        await H.until(() => page.evaluate(() => /Saved: your cap/.test((document.getElementById('toast') || {}).textContent || '')), 4000, 'no toast');
        await H.sleep(800);
        assert.strictEqual(app.seen.length, n + 1, 'the ignored OK sent something');
        // Still a change on screen (the second Left): OK now saves it.
        const second = (await split(page)).session;
        assert.ok(second && second.savings === first.savings - 5, JSON.stringify(second));
        await H.key(page, 'Enter');
        await H.until(() => app.seen.length === n + 2, 6000, 'OK was stuck after the first save');
        assert.deepStrictEqual(app.seen[n + 1].body, second);
        await H.until(() => split(page).then((x) => !x.changed), 4000, 'the second split did not come back');
        // A cap-only save on its way (no split change), then a split change and OK: never stuck.
        await focusKey(page, 'cap');
        await H.key(page, 'ArrowRight');
        await H.key(page, 'Enter');
        await focusKey(page, 'split-savings');
        await H.key(page, 'ArrowLeft');
        await H.key(page, 'Enter');                 // ignored: the cap is on its way
        await H.until(() => page.evaluate(() => /Your cap saved/.test((document.getElementById('toast') || {}).textContent || '')), 6000, 'the cap was not saved');
        assert.strictEqual(app.seen.length, n + 2);
        const third = (await split(page)).session;
        await H.key(page, 'Enter');
        await H.until(() => app.seen.length === n + 3, 6000, 'OK was stuck after a cap-only save');
        assert.deepStrictEqual(app.seen[n + 2].body, third);
        await page.unroute('**/budget/goal');
      });
      await check('TV split: closing the lab drops a split that was not saved', async () => {
        await focusKey(page, 'split-buffer');
        await H.key(page, 'ArrowLeft');
        assert.ok((await split(page)).session);
        await H.key(page, 'Escape');
        await H.until(() => page.evaluate(() => window.HUB_TEST.open() === null), 4000, 'did not close');
        assert.strictEqual(await page.evaluate(() => window.HUB_BUDGET_LAB_TEST.session().split || null), null);
        assert.deepStrictEqual(H.errorsOf(page, true), []);
      });
    } finally { await page.ctx.close(); }

    // The tablet: a bucket's arrows, and Save for both.
    page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      await check('tablet split: a tap on a bucket\'s arrow moves it $5 and never saves; Save saves the cap and the split', async () => {
        const tr = await rectOf(page, '#panel .bl-track');
        const cdp = await page.ctx.newCDPSession(page);
        await tap(cdp, tr.x + tr.w * 0.1, tr.y + tr.h / 2);   // a low cap: money freed
        await H.sleep(500);
        const n = app.seen.length;
        const before = goalFile(env);
        await page.evaluate(() => document.querySelector('#panel .bl-dmove[data-key="split-buffer"]').scrollIntoView({ block: 'center' }));
        await H.sleep(200);
        const b0 = (await split(page)).plans[2];
        const a = await rectOf(page, '#panel .bl-dmove[data-key="split-buffer"] .bl-dstep:last-of-type');
        assert.ok(a.w >= 40 && a.h >= 40, 'a finger-sized arrow: ' + JSON.stringify(a));
        await page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2);
        await H.sleep(200);
        let s = await split(page);
        assert.strictEqual(s.session && s.session.buffer, b0 + 5, JSON.stringify(s));
        assert.strictEqual(s.focused, 'split-buffer');
        const row = await rectOf(page, '#panel .bl-dmove[data-key="split-buffer"] .bl-dname');
        await page.touchscreen.tap(row.x + 4, row.y + row.h / 2);
        await H.sleep(500);
        assert.strictEqual(goalFile(env), before, 'a tap saved the cap');
        assert.strictEqual(app.seen.length, n, 'a tap sent the split');
        await page.evaluate(() => { document.querySelector('#panel .panel-body').scrollTop = 0; });
        await H.sleep(500);
        const sv = await rectOf(page, '#panel .bl-save');
        await page.touchscreen.tap(sv.x + sv.w / 2, sv.y + sv.h / 2);
        await H.until(() => app.seen.length === n + 1, 4000, 'Save did not send the split');
        assert.strictEqual(app.seen[n].body.buffer, b0 + 5);
        s = await split(page);
        await H.until(() => lastGoal(env) === Math.floor(s.cap), 4000, 'Save did not save the cap');
      });
    } finally { await page.ctx.close(); }

    // Guest mode: read only.
    page = await env.newPage({ layout: LAYOUT, storage: { 'homeHub.budget.seen.v1': '[]', 'homeHub.guest.v1': 'on' } });
    try {
      await openLab(page);
      await check('guest split: a bucket does not move, OK and Fit cap save and send nothing, the figures are blurred', async () => {
        const n = app.seen.length;
        const before = goalFile(env);
        await focusKey(page, 'split-savings');
        const s0 = await split(page);
        await H.key(page, 'ArrowRight', 3);
        await H.key(page, 'ArrowLeft');
        const s = await split(page);
        assert.deepStrictEqual(s.session, null);
        assert.deepStrictEqual(s.plans, s0.plans);
        await H.key(page, 'Enter');
        await focusKey(page, 'fitsplit');
        await H.key(page, 'Enter');
        await H.sleep(600);
        assert.strictEqual(goalFile(env), before);
        assert.strictEqual(app.seen.length, n);
        assert.strictEqual((await split(page)).cap, s0.cap);
        assert.ok(/Guest mode is on/.test(await toast(page)), await toast(page));
        const blurred = await page.evaluate(() => Array.prototype.every.call(document.querySelectorAll('#panel .bl-dmove .bl-dval'), (n) => !!n.querySelector('.guest-blur') || /guest-blur/.test(n.className)));
        assert.ok(blurred, 'the bucket figures are not blurred');
        assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('#panel .bl-dkeys')).display), 'none');
      });
    } finally { await page.ctx.close(); }

    for (const longer of [false, true]) {
      page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', lang: 'es', storage: { 'homeHub.lang': 'es', 'homeHub.budget.seen.v1': '[]' },
        config: longer ? function () {
          // Runs before app/i18n.js: wrap localize as it arrives.
          let held;
          Object.defineProperty(window, 'HUB_I18N', { configurable: true, get: () => held, set: (t) => {
            held = t;
            const orig = t.localize;
            t.localize = function (en, prefix, l) {
              const out = orig.call(t, en, prefix, l);
              if (prefix !== 'budgetLab') return out;
              ['capHintTouch', 'saveCap', 'savedCap', 'capLabel', 'destKeysTouch', 'destUnassigned', 'destOver', 'destOverShort', 'fitSplit', 'fitSplitTo', 'fitFits'].forEach((k) => { const v = out[k]; out[k] = v.replace(/ \{n\}$/, '') + ' ÁÉñ' + v.replace(/\{n\}/g, '').slice(0, Math.ceil(v.length / 4)) + (/\{n\}/.test(v) ? ' {n}' : ''); });
              return out;
            };
          } });
        } : undefined });
      try {
        await openLab(page);
        await check('Spanish' + (longer ? ' 25% longer' : '') + ': Save and the hint whole, accents whole, inside the cap', async () => {
          const out = await page.evaluate(() => {
            const box = document.querySelector('#panel .bl-hero').getBoundingClientRect();
            const bad = [];
            ['.bl-save', '.bl-hint', '.bl-label', '.bl-big'].forEach((s) => {
              const big = s === '.bl-big';     // big digits: line height 1.1 by design
              const n = document.querySelector('#panel ' + s);
              const r = n.getBoundingClientRect();
              if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(s + ' outside');
              if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflow === 'hidden') bad.push(s + ' clipped');
              const cs = getComputedStyle(n);
              if (!big && parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) < 1.25) bad.push(s + ' line height');
            });
            return { bad: bad, save: document.querySelector('#panel .bl-save').textContent, hint: document.querySelector('#panel .bl-hint').textContent };
          });
          assert.deepStrictEqual(out.bad, [], JSON.stringify(out));
          assert.ok(longer ? /^Guardar ÁÉñ.* \$\d/.test(out.save) : /^Guardar \$\d/.test(out.save), out.save);
          assert.ok(/^Arrastra por la línea/.test(out.hint), out.hint);
        });
        await check('Spanish' + (longer ? ' 25% longer' : '') + ': the buckets, Unassigned and Fit cap whole, accents whole, inside the panel', async () => {
          await page.evaluate(() => document.querySelector('#panel .bl-dest').scrollIntoView({ block: 'center' }));
          await H.sleep(200);
          const out = await page.evaluate(() => {
            const box = document.querySelector('#panel .bl-dest').getBoundingClientRect();
            const bad = [];
            ['.bl-dmove .bl-dname', '.bl-dmove .bl-dval', '.bl-dextra', '.bl-dkeys', '.bl-fit-text', '.bl-dstep'].forEach((s) => {
              Array.prototype.forEach.call(document.querySelectorAll('#panel ' + s), (n) => {
                const r = n.getBoundingClientRect();
                if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(s + ' outside');
                if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflow === 'hidden') bad.push(s + ' clipped');
                const cs = getComputedStyle(n);
                if (s !== '.bl-dstep' && parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) < 1.25) bad.push(s + ' line height');
              });
            });
            return { bad: bad, fit: document.querySelector('#panel .bl-fit-text').textContent, extra: document.querySelector('#panel .bl-dextra').textContent,
              names: Array.prototype.map.call(document.querySelectorAll('#panel .bl-dmove .bl-dname'), (n) => n.textContent) };
          });
          assert.deepStrictEqual(out.bad, [], JSON.stringify(out));
          assert.ok(/^Ajustar el tope a mi reparto/.test(out.fit), out.fit);
          assert.deepStrictEqual(out.names, ['Ahorro', 'AWWS', 'Colchón']);
        });
      } finally { await page.ctx.close(); }
    }
  } finally {
    await env.stop();
    try { app.srv.close(); } catch (e) { /* closed */ }
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL  ' + (e && e.stack || e)); process.exit(1); });
