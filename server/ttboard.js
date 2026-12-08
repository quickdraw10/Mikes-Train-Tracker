// Station boards beyond what National Rail's live board covers: the rest of the next four hours
// straight from Network Rail's timetable (the day's schedules, with short-notice changes and
// cancellations applied). These rows carry booked times only and say "Timetable": no live
// claim is made until the train is on the live board.

import { hhmmOf, nameOfTiploc, OPERATORS } from './timetable.js';

const FREIGHT = /^(E|J|P|D|B|H)/;
const isPassenger = (s) => s.atoc && s.atoc !== 'ZZ' && !FREIGHT.test(s.cat || '');
const ukDate = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const ukMins = (ms) => { const [h, m] = new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':'); return +h * 60 + +m; };
const crsOf = (tt, tip) => { const t = tt.tiplocs.get(tip); return t ? t.crs || (tt.tiplocCrs && tt.tiplocCrs[tip]) || null : null; };

// station code -> [{ s, i }] for one day, built once per timetable load
function indexFor(tt, date) {
  if (tt._crsIdxAt !== tt.loadedAt) { tt._crsIdx = new Map(); tt._crsIdxAt = tt.loadedAt; }
  if (tt._crsIdx.has(date)) return tt._crsIdx.get(date);
  const idx = new Map();
  for (const s of (tt.byDate.get(date) || new Map()).values()) {
    if (!isPassenger(s)) continue;
    s.locs.forEach((l, i) => {
      const c = crsOf(tt, l.t);
      if (!c) return;
      if (!idx.has(c)) idx.set(c, []);
      idx.get(c).push({ s, i });
    });
  }
  tt._crsIdx.set(date, idx);
  return idx;
}

// public calls after stop i, for the "Calling at" list
function callsAfter(tt, s, i) {
  const out = [];
  for (let j = i + 1; j < s.locs.length; j++) {
    const l = s.locs[j];
    const t = l.parr ?? l.pdep;
    if (t == null || l.pass != null) continue;
    out.push({ name: nameOfTiploc(tt, l.t), time: hhmmOf(t) });
  }
  return out;
}

// fromMs..toMs: the stretch the live board doesn't cover. skip: schedule UIDs already on it.
export function timetableServices(tt, crs, type, fromMs, toMs, skip = new Set()) {
  if (!tt || !tt.loadedAt || toMs <= fromMs) return [];
  const out = [];
  const seen = new Set();
  const d0 = ukDate(fromMs), d1 = ukDate(toMs);
  const days = d0 === d1 ? [[d0, 0]] : [[d0, 0], [d1, 1440]];
  // the window in minutes from midnight at the start of d0
  const lo = ukMins(fromMs), hi = lo + Math.round((toMs - fromMs) / 60000);
  for (const [date, offset] of days) {
    if (!tt.byDate.has(date)) continue;
    for (const { s, i } of indexFor(tt, date).get(crs) || []) {
      if (skip.has(s.uid) || seen.has(s.uid + date)) continue;
      const last = i === s.locs.length - 1, first = i === 0;
      if (type === 'dep' ? last : first) continue;
      const l = s.locs[i];
      let m = type === 'dep' ? l.pdep : l.parr;
      if (m == null) continue; // not a public stop here
      const start = s.locs[0].pdep ?? s.locs[0].dep;
      if (start != null && m < start) m += 1440; // after midnight on a train that started the day before
      const at = m + offset;
      if (at < lo || at > hi) continue;
      seen.add(s.uid + date);
      const o = s.locs[0], d = s.locs[s.locs.length - 1];
      out.push({
        id: `sch:${s.uid}:${date}`, uid: s.uid, headcode: s.headcode || null, _at: at,
        booked: hhmmOf(m), expected: null, timetable: true, delay: null, cancelled: false,
        place: type === 'dep' ? nameOfTiploc(tt, d.t) : nameOfTiploc(tt, o.t),
        platform: l.plat || null, toc: OPERATORS[s.atoc] || s.atoc, tocCode: s.atoc,
        calls: type === 'dep' ? callsAfter(tt, s, i) : null
      });
    }
  }
  return out.sort((a, b) => a._at - b._at).map(({ _at, ...r }) => r);
}

// "14:27" on a board fetched at now -> ms (the next time it's 14:27, allowing for a little past)
export function msOfBoardTime(hhmm, now = Date.now()) {
  const m = /^(\d\d):(\d\d)$/.exec(hhmm || '');
  if (!m) return null;
  let diff = (+m[1] * 60 + +m[2]) - ukMins(now);
  if (diff < -720) diff += 1440;
  if (diff > 720) diff -= 1440;
  return now + diff * 60000;
}

// Add timetable rows to a live board for the rest of the next four hours
export function extendBoard(board, tt, crs, type, now = Date.now(), aheadMins = 240) {
  if (!board || board.error || !Array.isArray(board.services)) return board;
  const lastBooked = board.services.length ? msOfBoardTime(board.services[board.services.length - 1].booked, now) : null;
  // the live board covers up to its window, or only to its last train if it hit its row limit
  const covered = board.full && lastBooked ? lastBooked : now + (board.window || 0) * 60000;
  const end = now + aheadMins * 60000;
  if (covered >= end) return board;
  const skip = new Set(board.services.map((s) => s.uid).filter(Boolean));
  // with train IDs to match on, start at the last live time; without, a minute after it
  const extra = timetableServices(tt, crs, type, skip.size ? covered : covered + 60000, end, skip);
  return { ...board, services: [...board.services, ...extra], timetableFrom: extra.length ? extra[0].booked : null };
}
