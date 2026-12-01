/*
 * Budget lab's movable lines (Savings, AWWS, Buffer inside what the cap
 * frees): node dev/budget-lab-split-test.js
 *
 * Runs the real hub in headless Chromium against the real hub server from
 * pi/ and a stand-in budget app (POST /api/lab/split), the clock at the real
 * now and every date relative to today. Checks:
 *   - the TV: three focusable lines, the pool in the head, Unassigned (or
 *     how far past the pool the lines are) and "Fit cap to my split";
 *   - Fit cap sets the cap that frees the lines and focuses the cap;
 *   - Left frees money as unassigned, Right takes unassigned then the lines
 *     below and never passes the pool;
 *   - OK on a line saves the split through the Pi; the answer comes back as
 *     lab.split; Guest mode saves nothing;
 *   - the tablet: a drag on a line's bar, its arrows, Save split; Guest mode
 *     hides Save and a drag changes nothing;
 *   - Spanish, and Spanish 25% longer: every word of the section whole,
 *     accents whole, nothing outside the section.
 * Needs Playwright and port 8095 free. Prints one line per check and
 * "N passed, M failed"; exits 1 on a failure.
 */
'use strict';

const http = require('http');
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

// Room $2,000 over 10 days: $200 a day calculated; the lines ask for $1,000,
// so "Fit cap to my split" is $100 a day.
function snapshot(split) {
  const sentAt = new Date(AT - 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  const t = new Date(Date.parse(chicagoToday() + 'T12:00:00Z'));
  return {
    v: 1, sentAt: sentAt,
    lab: {
      room: 2000, spentToday: 0, daysLeft: 10, cardDate: day(10), monthDay: t.getUTCDate(),
      split: split || [{ key: 'savings', amount: 500 }, { key: 'awws', amount: 150 }, { key: 'buffer', amount: 350 }]
    },
    pace: { asOf: sentAt, days: [-3, -2, -1].map((o) => ({ date: day(o), spent: 40, cap: 70 })) }
  };
}

function fakeBudgetApp() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      seen.push({ url: req.url, body: body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, split: ['savings', 'awws', 'buffer'].map((k) => ({ key: k, amount: body[k] })) }));
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv: srv, port: srv.address().port, seen: seen })));
}

// The section as it shows now.
function view(page) {
  return page.evaluate(() => {
    const T = window.HUB_BUDGET_LAB_TEST;
    const r = T.result();
    const q = (s) => document.querySelector('#panel ' + s);
    const lines = Array.prototype.map.call(document.querySelectorAll('#panel .bl-split'), (n) => ({
      key: n.getAttribute('data-key'), val: n.querySelector('.bl-dval').textContent, focused: n.classList.contains('is-focused')
    }));
    const fit = q('.bl-fit');
    const save = q('.bl-dhead .bl-save');
    return {
      cap: r.cap, pool: r.split.pool, amounts: r.split.items.map((i) => i.amount), changed: r.split.changed,
      head: (q('.bl-dpool') || {}).textContent, lines: lines,
      un: q('.bl-unassigned .bl-dname').textContent, unVal: q('.bl-unassigned .bl-dval').textContent,
      fit: fit && getComputedStyle(fit).display !== 'none' ? fit.textContent : null,
      focus: (document.querySelector('#panel .is-focused') || { getAttribute: () => null }).getAttribute('data-key'),
      save: save ? { text: save.textContent, shown: getComputedStyle(save).display !== 'none', cls: save.className } : null
    };
  });
}
function toast(page) {
  return page.evaluate(() => { const t = document.getElementById('toast'); return t ? t.textContent : ''; });
}
async function focusOn(page, key) {
  for (let i = 0; i < 20; i++) {
    if ((await view(page)).focus === key) return;
    await H.key(page, 'ArrowDown');
  }
  throw new Error('never reached ' + key + ', at ' + (await view(page)).focus);
}
function rectOf(page, sel) {
  return page.evaluate((s) => {
    const n = document.querySelector(s);
    if (!n) return null;
    n.scrollIntoView({ block: 'center' });
    const r = n.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, sel);
}
async function finger(cdp, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0].x, y: pts[0].y }] });
  for (let i = 1; i < pts.length; i++) {
    await H.sleep(16);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pts[i].x, y: pts[i].y }] });
  }
  await H.sleep(20);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await H.sleep(150);
}
async function openLab(page) {
  await H.sleep(800);
  await H.openPanel(page, 'budget-lab');
  if (await page.evaluate(() => window.HUB_TEST.mode()) !== 'full') await H.fullScreen(page);
  await H.sleep(300);
}

async function main() {
  const app = await fakeBudgetApp();
  const env = await H.start({ at: AT, snapshot: false, calendars: false, budgetGoals: [{ from: day(-20), goal: 60 }],
    budgetApp: { url: 'http://127.0.0.1:' + app.port, token: 'x' } });
  try {
    await env.setBudget(snapshot());
    let page = await env.newPage({ layout: LAYOUT, storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      await check('TV: three lines, the pool in the head, how far past it the lines are, and Fit cap', async () => {
        const v = await view(page);
        assert.deepStrictEqual(v.lines.map((l) => l.key), ['split-savings', 'split-awws', 'split-buffer']);
        assert.strictEqual(v.head, '$0 freed');
        assert.deepStrictEqual(v.lines.map((l) => l.val), ['$0 of $500', '$0 of $150', '$0 of $350']);
        assert.strictEqual(v.un, 'Your lines are $1,000 past what this cap frees');
        assert.ok(/^Fit cap to my split: \$100\sa\sday/.test(v.fit), v.fit);
      });

      await check('TV: OK on Fit cap sets the cap that frees the lines and focuses the cap', async () => {
        await focusOn(page, 'fit');
        await H.key(page, 'Enter');
        await H.sleep(200);
        const v = await view(page);
        assert.strictEqual(v.cap, 100);
        assert.strictEqual(v.pool, 1000);
        assert.strictEqual(v.head, '$1,000 freed');
        assert.deepStrictEqual([v.un, v.unVal], ['Unassigned, stays in checking', '$0']);
        assert.strictEqual(v.fit, null, 'Fit cap is gone once it fits');
        assert.strictEqual(v.focus, 'cap');
        assert.ok(/Cap set to \$100 a day/.test(await toast(page)), await toast(page));
      });

      await check('TV: Left frees money, Right takes unassigned then the lines below, never past the pool', async () => {
        await focusOn(page, 'split-savings');
        await H.key(page, 'ArrowLeft');
        await H.sleep(300);
        await H.key(page, 'ArrowLeft');
        let v = await view(page);
        assert.deepStrictEqual(v.amounts, [490, 150, 350]);
        assert.strictEqual(v.unVal, '$10');
        await H.sleep(300);
        await focusOn(page, 'split-awws');
        for (let i = 0; i < 4; i++) { await H.key(page, 'ArrowRight'); await H.sleep(300); }
        v = await view(page);
        assert.deepStrictEqual(v.amounts, [490, 170, 340], '10 unassigned, then 10 from Buffer');
        await focusOn(page, 'split-buffer');
        await H.key(page, 'ArrowRight');
        v = await view(page);
        assert.deepStrictEqual(v.amounts, [490, 170, 340], 'Buffer only takes unassigned');
        assert.ok(v.changed);
      });

      await check('TV: OK on a line saves the split through the Pi; lab.split comes back', async () => {
        await H.key(page, 'Enter');
        await H.until(() => app.seen.length === 1, 4000, 'nothing reached the budget app');
        assert.deepStrictEqual(app.seen[0], { url: '/api/lab/split', body: { savings: 490, awws: 170, buffer: 340 } });
        await H.until(() => view(page).then((v) => !v.changed), 4000, 'the saved split never came back');
        const v = await view(page);
        assert.deepStrictEqual(v.amounts, [490, 170, 340]);
        assert.ok(/Split saved: Savings \$490, AWWS \$170, Buffer \$340/.test(await toast(page)), await toast(page));
        assert.strictEqual(await page.evaluate(() => window.HUB_TEST.open()), 'budget-lab');
      });

      await check('TV: no console errors', async () => {
        assert.deepStrictEqual(H.errorsOf(page, true), []);
      });
    } finally { await page.ctx.close(); }

    page = await env.newPage({ layout: LAYOUT, storage: { 'homeHub.budget.seen.v1': '[]', 'homeHub.guest.v1': 'on' } });
    try {
      await openLab(page);
      await check('guest (TV): the amounts are blurred and OK on a line saves nothing', async () => {
        const blurred = await page.evaluate(() => document.querySelectorAll('#panel .bl-dest .guest-blur').length);
        assert.ok(blurred >= 4, 'blurred ' + blurred);
        await focusOn(page, 'split-awws');
        await H.key(page, 'Enter');
        await H.sleep(500);
        assert.strictEqual(app.seen.length, 1);
        assert.ok(/Guest mode is on: the split/.test(await toast(page)), await toast(page));
      });
    } finally { await page.ctx.close(); }

    await env.setBudget(snapshot([{ key: 'savings', amount: 0 }, { key: 'awws', amount: 0 }, { key: 'buffer', amount: 0 }]));
    page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', storage: { 'homeHub.budget.seen.v1': '[]' } });
    try {
      await openLab(page);
      const cdp = await page.ctx.newCDPSession(page);
      await check('tablet: drag a line, tap its arrows, then Save split', async () => {
        // A $100 cap frees $1,000.
        await page.evaluate(() => {
          const r = window.HUB_BUDGET_LAB_TEST.result();
          return r;
        });
        let v = await view(page);
        assert.ok(v.save && v.save.shown && v.save.text === 'Saved', JSON.stringify(v.save));
        // Lower the cap with the remote's Left (tablets can have keys too): $1 steps are slow, so fit instead.
        // The lines are all $0, so Fit cap is $200 (frees $0): drag the cap's line to the middle instead.
        const tr = await rectOf(page, '#panel .bl-track');
        await finger(cdp, [{ x: tr.x + tr.w * 0.25, y: tr.y + tr.h / 2 }]);
        v = await view(page);
        assert.ok(v.pool > 400, 'pool ' + v.pool);
        const st = await rectOf(page, '#panel .bl-split[data-key="split-awws"] .bl-strack');
        const y = st.y + st.h / 2;
        await finger(cdp, [0.1, 0.2, 0.3, 0.4, 0.5].map((f) => ({ x: st.x + st.w * f, y: y })));
        v = await view(page);
        const half = Math.round(v.pool * 0.5 / 5) * 5;
        assert.ok(Math.abs(v.amounts[1] - half) <= 5, v.amounts[1] + ' vs ' + half);
        const a = await rectOf(page, '#panel .bl-split[data-key="split-awws"] .bl-sarrow.is-right');
        await page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2);
        await H.sleep(200);
        const v2 = await view(page);
        assert.strictEqual(v2.amounts[1], v.amounts[1] + 5);
        assert.ok(v2.save.text === 'Save split', JSON.stringify(v2.save));
        await H.sleep(500);
        const s = await rectOf(page, '#panel .bl-dhead .bl-save');
        await page.touchscreen.tap(s.x + s.w / 2, s.y + s.h / 2);
        await H.until(() => app.seen.length === 2, 4000, 'Save split did not save');
        assert.deepStrictEqual(app.seen[1].body, { savings: 0, awws: v2.amounts[1], buffer: 0 });
        await H.until(() => view(page).then((x) => x.save.text === 'Saved'), 4000, 'Save never said Saved');
      });
      await check('tablet: no console errors', async () => {
        assert.deepStrictEqual(H.errorsOf(page, true), []);
      });
    } finally { await page.ctx.close(); }

    page = await env.newPage({ layout: LAYOUT, touch: true, query: 'as=tablet', storage: { 'homeHub.budget.seen.v1': '[]', 'homeHub.guest.v1': 'on' } });
    try {
      await openLab(page);
      const cdp = await page.ctx.newCDPSession(page);
      await check('guest (tablet): no Save split, a drag and an arrow change nothing', async () => {
        const v1 = await view(page);
        assert.ok(v1.save && !v1.save.shown, JSON.stringify(v1.save));
        const st = await rectOf(page, '#panel .bl-split[data-key="split-savings"] .bl-strack');
        await finger(cdp, [0.1, 0.3, 0.6].map((f) => ({ x: st.x + st.w * f, y: st.y + st.h / 2 })));
        const a = await rectOf(page, '#panel .bl-split[data-key="split-savings"] .bl-sarrow.is-right');
        await page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2);
        await H.sleep(200);
        assert.deepStrictEqual((await view(page)).amounts, v1.amounts);
        assert.strictEqual(app.seen.length, 2);
      });
    } finally { await page.ctx.close(); }

    await env.setBudget(snapshot());
    for (const longer of [false, true]) {
      for (const tablet of [false, true]) {
        page = await env.newPage({ layout: LAYOUT, touch: tablet, query: tablet ? 'as=tablet' : undefined, lang: 'es', storage: { 'homeHub.lang': 'es', 'homeHub.budget.seen.v1': '[]' },
          config: longer ? function () {
            let held;
            Object.defineProperty(window, 'HUB_I18N', { configurable: true, get: () => held, set: (t) => {
              held = t;
              const orig = t.localize;
              t.localize = function (en, prefix, l) {
                const out = orig.call(t, en, prefix, l);
                if (prefix !== 'budgetLab') return out;
                ['destPool', 'splitSub', 'splitSubShort', 'splitTouch', 'unassigned', 'splitOver', 'fitCap', 'saveSplit', 'savedSplit', 'destHead', 'destHeadBy'].forEach((k) => {
                  const v = out[k];
                  out[k] = v + ' ÁÉñ' + v.replace(/\{\w+\}/g, '').slice(0, Math.ceil(v.length / 4));
                });
                out.dest = Object.assign({}, out.dest, { savings: out.dest.savings + ' ÁÉñ ahorro', buffer: out.dest.buffer + ' ÁÉñ colch' });
                return out;
              };
            } });
          } : undefined });
        try {
          await openLab(page);
          await check('Spanish' + (longer ? ' 25% longer' : '') + (tablet ? ', tablet' : ', TV') + ': the section whole, accents whole, inside its box', async () => {
            const out = await page.evaluate(() => {
              const box = document.querySelector('#panel .bl-dest').getBoundingClientRect();
              const bad = [];
              const sels = ['.bl-dhead .bu-label', '.bl-dpool', '.bl-dest > .bl-msub', '.bl-split .bl-dname', '.bl-split .bl-dval', '.bl-unassigned .bl-dname', '.bl-fit-text', '.bl-dhead .bl-save'];
              sels.forEach((s) => {
                Array.prototype.forEach.call(document.querySelectorAll('#panel ' + s), (n) => {
                  if (getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden') return;
                  const r = n.getBoundingClientRect();
                  if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(s + ' outside');
                  if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflow !== 'visible') bad.push(s + ' clipped');
                  const cs = getComputedStyle(n);
                  if (parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) < 1.25) bad.push(s + ' line height');
                });
              });
              return { bad: bad, un: document.querySelector('#panel .bl-unassigned .bl-dname').textContent, fit: document.querySelector('#panel .bl-fit-text').textContent };
            });
            assert.deepStrictEqual(out.bad, [], JSON.stringify(out));
            assert.ok(/^Tus líneas pasan en \$1,000|^\$1,000 más/.test(out.un), out.un);
            assert.ok(/^Ajustar/.test(out.fit), out.fit);
          });
        } finally { await page.ctx.close(); }
      }
    }
  } finally {
    await env.stop();
    app.srv.close();
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FAIL  ' + (e && e.stack || e)); process.exit(1); });
