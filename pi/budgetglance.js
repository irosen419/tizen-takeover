/*
 * The budget at a glance, for the phone's Home Screen widget:
 * GET /budget/glance (a touch route in server.js: home and Tailscale
 * addresses only, no token, nothing logged).
 *
 * It answers only what the widget shows, worked out the same way as Budget
 * lab's goal streak (app/budget-lab-math.js goalTrend), never a balance,
 * a merchant or a charge:
 *   { ok, today, goal, streak: { count, open } | null,
 *     spent: dollars today | null, left: goal less spent | null,
 *     days: [{ date, under: true | false | null }] (28 days ending yesterday,
 *       oldest first; null: no entry or no goal that day),
 *     asOf }
 * spent and left are null when the snapshot is from another day (the budget
 * app has not sent today's yet) or there is no goal.
 */
'use strict';

const path = require('path');

// The same file the TV runs. In Docker app/ is mounted at HUB_APP_DIR
// (/webapp, docker-compose.yml); elsewhere it sits beside pi/.
function labPath() {
  const dir = process.env.HUB_APP_DIR || path.join(__dirname, '..', 'app');
  return path.join(dir, 'budget-lab-math.js');
}
// Loaded on the first read, so a missing app/ folder never stops the hub:
// the route answers 503 then.
let LAB = null;
function labMath() {
  if (!LAB) LAB = require(labPath());
  return LAB;
}

function isNum(n) { return typeof n === 'number' && isFinite(n); }

function dateIn(iso, tz) {
  const t = new Date(iso);
  if (!iso || isNaN(t)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

// data: the stored budget snapshot (pace.goals attached), today: 'YYYY-MM-DD'
// in the Pi's time zone, tz: that time zone.
function glance(data, today, tz) {
  const LAB = labMath();
  const d = data && typeof data === 'object' ? data : {};
  const t = LAB.goalTrend(d.pace || null, today);
  const lab = d.lab && typeof d.lab === 'object' ? d.lab : null;
  const labDay = lab ? dateIn(lab.asOf || d.sentAt, tz) : null;
  const spent = lab && labDay === today && isNum(lab.spentToday) ? LAB.toCents(lab.spentToday) : null;
  const goal = isNum(t.goal) ? t.goal : null;
  return {
    ok: true,
    today: today,
    goal: goal,
    streak: t.streak ? { count: t.streak.count, open: t.streak.open } : null,
    spent: goal !== null ? spent : null,
    left: goal !== null && spent !== null ? LAB.toCents(goal - spent) : null,
    days: t.series.slice(-28).map((s) => ({ date: s.date, under: s.over === null ? null : !s.over })),
    asOf: (lab && lab.asOf) || d.sentAt || null
  };
}

module.exports = { glance: glance };
