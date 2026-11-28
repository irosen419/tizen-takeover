'use strict';
/*
 * The Hebrew calendar, pure arithmetic (no table, no clock), for Menorah's
 * automatic night. The method is the standard one (Reingold and Dershowitz,
 * "Calendrical Calculations"): the molad of Tishri, the four postponements, and
 * day numbers counted from a fixed epoch (day 1 = 0001-01-01 Gregorian).
 *
 *   fixedFromGregorian({ y, m, d }) -> day number     gregorianFromFixed(n) -> { y, m, d }
 *   fixedFromHebrew({ y, m, d }) -> day number        hebrewFromFixed(n) -> { y, m, d }
 *   kislev25(gregorianYear) -> { y, m, d }   25 Kislev that falls in that Gregorian year's
 *                                            November or December (Hebrew year y + 3761)
 *   hanukkahNight({ y, m, d }) -> 1..8 | null   the night whose candles are lit on the
 *                                            evening of that civil date (null for a date
 *                                            that does not exist, like 11-31)
 *   isGregorianDate({ y, m, d }) -> boolean
 *
 * Hebrew months are numbered from Nisan: 1 Nisan ... 6 Elul, 7 Tishri, 8 Heshvan,
 * 9 Kislev, 10 Tevet, 11 Shevat, 12 Adar (Adar I in a leap year), 13 Adar II.
 *
 * Hanukkah is 25 Kislev to 2 or 3 Tevet; the first candle is lit on the evening
 * before 25 Kislev. A Hebrew day starts at nightfall, so the evening of civil
 * date D already belongs to the next Hebrew day. hanukkahNight therefore says,
 * for a civil date, which night's candles are lit that evening: night 1 on the
 * civil date of 24 Kislev (2026-12-04, as Ian's first evening), night 8 on the
 * date of 1 or 2 Tevet. It is a date-only rule: before nightfall on that date
 * the right count is the previous night, which a person can still pick (the
 * night is settable on every door).
 */

const EPOCH = -1373427; // fixed day number of 1 Tishri, year 1
const NISAN = 1;
const TISHRI = 7;
const HESHVAN = 8;
const KISLEV = 9;
const ADAR = 12;
const ADAR2 = 13;

const fdiv = (a, b) => Math.floor(a / b);
const mod = (a, b) => a - b * Math.floor(a / b);

function isGregorianLeap(y) {
  return mod(y, 4) === 0 && [100, 200, 300].indexOf(mod(y, 400)) < 0;
}

// A real civil date: whole numbers, and the day within that month (no 11-31, no 2027-02-29).
function isGregorianDate(g) {
  if (!g || !Number.isInteger(g.y) || !Number.isInteger(g.m) || !Number.isInteger(g.d)) return false;
  if (g.m < 1 || g.m > 12 || g.d < 1) return false;
  const len = [31, isGregorianLeap(g.y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][g.m - 1];
  return g.d <= len;
}

function fixedFromGregorian(g) {
  const y = g.y, m = g.m, d = g.d;
  const leapFix = m <= 2 ? 0 : (isGregorianLeap(y) ? -1 : -2);
  return 365 * (y - 1) + fdiv(y - 1, 4) - fdiv(y - 1, 100) + fdiv(y - 1, 400) + fdiv(367 * m - 362, 12) + leapFix + d;
}

function gregorianYearFromFixed(n) {
  const d0 = n - 1;
  const n400 = fdiv(d0, 146097);
  const d1 = mod(d0, 146097);
  const n100 = fdiv(d1, 36524);
  const d2 = mod(d1, 36524);
  const n4 = fdiv(d2, 1461);
  const d3 = mod(d2, 1461);
  const n1 = fdiv(d3, 365);
  const year = 400 * n400 + 100 * n100 + 4 * n4 + n1;
  return n100 === 4 || n1 === 4 ? year : year + 1;
}

function gregorianFromFixed(n) {
  const y = gregorianYearFromFixed(n);
  const priorDays = n - fixedFromGregorian({ y, m: 1, d: 1 });
  const correction = n < fixedFromGregorian({ y, m: 3, d: 1 }) ? 0 : (isGregorianLeap(y) ? 1 : 2);
  const m = fdiv(12 * (priorDays + correction) + 373, 367);
  const d = n - fixedFromGregorian({ y, m, d: 1 }) + 1;
  return { y, m, d };
}

function isHebrewLeap(y) { return mod(7 * y + 1, 19) < 7; }
function lastMonthOf(y) { return isHebrewLeap(y) ? ADAR2 : ADAR; }

// Days from the epoch to the molad-based new year of y, with the first postponement.
function elapsedDays(y) {
  const months = fdiv(235 * y - 234, 19);
  const parts = 12084 + 13753 * months;
  const days = 29 * months + fdiv(parts, 25920);
  return mod(3 * (days + 1), 7) < 3 ? days + 1 : days;
}

// The other postponements: a year may not be 356 days long or 382 days long.
function yearLengthCorrection(y) {
  const ny0 = elapsedDays(y - 1);
  const ny1 = elapsedDays(y);
  const ny2 = elapsedDays(y + 1);
  if (ny2 - ny1 === 356) return 2;
  if (ny1 - ny0 === 382) return 1;
  return 0;
}

function newYear(y) { return EPOCH + elapsedDays(y) + yearLengthCorrection(y); }
function daysInYear(y) { return newYear(y + 1) - newYear(y); }
const longHeshvan = (y) => mod(daysInYear(y), 10) === 5;
const shortKislev = (y) => mod(daysInYear(y), 10) === 3;

function lastDayOfMonth(m, y) {
  if ([2, 4, 6, 10, ADAR2].indexOf(m) >= 0) return 29;
  if (m === ADAR && !isHebrewLeap(y)) return 29;
  if (m === HESHVAN && !longHeshvan(y)) return 29;
  if (m === KISLEV && shortKislev(y)) return 29;
  return 30;
}

function fixedFromHebrew(h) {
  const y = h.y, m = h.m, d = h.d;
  let n = newYear(y) + d - 1;
  if (m < TISHRI) {
    for (let k = TISHRI; k <= lastMonthOf(y); k++) n += lastDayOfMonth(k, y);
    for (let k = NISAN; k < m; k++) n += lastDayOfMonth(k, y);
  } else {
    for (let k = TISHRI; k < m; k++) n += lastDayOfMonth(k, y);
  }
  return n;
}

function hebrewFromFixed(n) {
  let y = fdiv(n - EPOCH, 35975351 / 98496) - 1;
  while (newYear(y + 1) <= n) y += 1;
  const start = n < fixedFromHebrew({ y, m: NISAN, d: 1 }) ? TISHRI : NISAN;
  let m = start;
  while (n > fixedFromHebrew({ y, m, d: lastDayOfMonth(m, y) })) m += 1;
  const d = n - fixedFromHebrew({ y, m, d: 1 }) + 1;
  return { y, m, d };
}

// 25 Kislev in the given Gregorian year (Hebrew year gy + 3761 starts that autumn).
function kislev25(gy) {
  return gregorianFromFixed(fixedFromHebrew({ y: gy + 3761, m: KISLEV, d: 25 }));
}

function hanukkahNight(date) {
  if (!isGregorianDate(date)) return null;
  const day = fixedFromGregorian(date);
  // This autumn's Hanukkah, or last year's when it runs into January.
  const years = [date.y + 3761, date.y + 3760];
  for (let i = 0; i < years.length; i++) {
    const first = fixedFromHebrew({ y: years[i], m: KISLEV, d: 25 }) - 1; // the evening of 24 Kislev
    const n = day - first + 1;
    if (n >= 1 && n <= 8) return n;
  }
  return null;
}

module.exports = {
  fixedFromGregorian, gregorianFromFixed, fixedFromHebrew, hebrewFromFixed,
  isGregorianDate, isHebrewLeap, lastDayOfMonth, daysInYear, kislev25, hanukkahNight,
  TISHRI, KISLEV, ADAR, ADAR2, NISAN
};
