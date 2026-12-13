// Australia, New South Wales: Transport for NSW Open Data Hub (CC BY 4.0). Token in Railway as NSW_KEY,
// sent as "Authorization: apikey <token>". Sydney Trains and NSW TrainLink: timetable (GTFS) and
// live (GTFS-Realtime: positions, trip updates, alerts). The token is never returned by anything here.

import { unzipSync, strFromU8 } from 'fflate';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

export const NSW_API = 'https://api.transport.nsw.gov.au';
const auth = () => { const k = process.env.NSW_KEY; if (!k) throw new Error('No Transport for NSW token yet (NSW_KEY in Railway)'); return { Authorization: 'apikey ' + k.replace(/^apikey\s+/i, '').trim(), 'user-agent': 'MikesTrainTracker/1.0' }; };

export async function nswRaw(path, ms = 30000) {
  const res = await fetch(NSW_API + path, { headers: auth(), signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`Transport for NSW ${path} returned ${res.status}${res.status === 401 || res.status === 403 ? ' (token not accepted)' : ''}`);
  return new Uint8Array(await res.arrayBuffer());
}
export async function nswFeed(path) {
  const buf = await nswRaw(path);
  return GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf), { longs: Number, enums: String });
}
const trim = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'string' && v.length > 100 ? v.slice(0, 100) + '…' : v)));

let cache = null;
export async function nswProbe() {
  if (cache && Date.now() - cache.at < 5 * 60000) return cache.out;
  const out = { at: new Date().toISOString(), key: Boolean(process.env.NSW_KEY) };
  const nowS = Date.now() / 1000;
  for (const [name, p] of [['sydneyPositions', '/v2/gtfs/vehiclepos/sydneytrains'], ['regionalPositions', '/v1/gtfs/vehiclepos/nswtrains']]) {
    try {
      const f = await nswFeed(p); const ents = f.entity || [];
      const ages = ents.map((e) => e.vehicle && e.vehicle.timestamp ? Math.round(nowS - e.vehicle.timestamp) : null).filter((x) => x != null).sort((a, b) => a - b);
      out[name] = { path: p, header: f.header, count: ents.length, ageMedian: ages[Math.floor(ages.length / 2)] ?? null, ageMax: ages[ages.length - 1] ?? null,
        withTrip: ents.filter((e) => e.vehicle && e.vehicle.trip && e.vehicle.trip.tripId).length,
        fresh3min: ents.filter((e) => e.vehicle && nowS - (e.vehicle.timestamp || 0) < 180).length,
        timetabled: ents.filter((e) => e.vehicle && e.vehicle.trip && !/^NonTimetabled/.test(e.vehicle.trip.tripId || '')).length,
        timetabledFresh: ents.filter((e) => e.vehicle && e.vehicle.trip && !/^NonTimetabled/.test(e.vehicle.trip.tripId || '') && nowS - (e.vehicle.timestamp || 0) < 180).length,
        examples: [...ents.filter((e) => e.vehicle && e.vehicle.trip && !/^NonTimetabled/.test(e.vehicle.trip.tripId || '')).slice(0, 3), ...ents.slice(0, 1)].map(trim) };
    } catch (e) { out[name] = { path: p, error: e.message }; }
  }
  for (const [name, p] of [['sydneyUpdates', '/v2/gtfs/realtime/sydneytrains'], ['regionalUpdates', '/v1/gtfs/realtime/nswtrains'], ['alerts', '/v2/gtfs/alerts/sydneytrains']]) {
    try {
      const f = await nswFeed(p); const ents = f.entity || [];
      out[name] = { path: p, count: ents.length, withStops: ents.filter((e) => e.tripUpdate && (e.tripUpdate.stopTimeUpdate || []).length).length,
        examples: [...ents.filter((e) => e.tripUpdate && (e.tripUpdate.stopTimeUpdate || []).length).slice(0, 2), ...ents.filter((e) => e.tripUpdate && e.tripUpdate.trip && e.tripUpdate.trip.scheduleRelationship !== 'SCHEDULED').slice(0, 2)].map((e) => trim({ ...e, tripUpdate: e.tripUpdate && { ...e.tripUpdate, stopTimeUpdate: (e.tripUpdate.stopTimeUpdate || []).slice(0, 3) } })) };
    } catch (e) { out[name] = { path: p, error: e.message }; }
  }
  for (const [name, p] of [['sydneyTimetable', '/v1/gtfs/schedule/sydneytrains'], ['regionalTimetable', '/v1/gtfs/schedule/nswtrains']]) {
    try {
      const buf = await nswRaw(p, 180000);
      const files = unzipSync(buf, { filter: (f) => !/shapes/.test(f.name) });
      const head = (n) => (files[n] ? strFromU8(files[n].subarray(0, 1500)).split(/\r?\n/).slice(0, 5) : null);
      const grep = (n, re, k = 6) => (files[n] ? strFromU8(files[n].subarray(0, Math.min(files[n].length, 3e6))).split(/\r?\n/).filter((l) => re.test(l)).slice(0, k) : null);
      out[name] = { path: p, zipBytes: buf.length, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.length])),
        samples: Object.fromEntries(['agency.txt', 'routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt', 'vehicle_categories.txt'].map((n) => [n, head(n)])),
        central: grep('stops.txt', /Central Station/), routeTypes: files['routes.txt'] ? [...new Set(strFromU8(files['routes.txt']).split(/\r?\n/).slice(1).map((l) => l.split('","')[5]))] : null };
    } catch (e) { out[name] = { path: p, error: e.message }; }
  }
  cache = { at: Date.now(), out };
  return out;
}

// ------------------------------------------------------------------ the NSW layer
// Two timetables: "sydneytrains" (Sydney Trains plus the Intercity trains) and "nswtrains" (NSW
// TrainLink regional trains, which also has coaches: those are left out). Station codes: "NSW" +
// the station's stop id (NSW200060 = Central). Train ids: "nsw:<trip id>". Times are Sydney time.
// Live: Sydney Trains positions, trip updates (delays, cancellations, skipped stops) and alerts.

import { Unzip, UnzipInflate, DecodeUTF8 } from 'fflate';

export const NSW_CREDIT = 'Transport for NSW Open Data (CC BY 4.0)';
const NSW_TZ = 'Australia/Sydney';
const RAIL_TYPES = new Set(['2', '100', '101', '102', '103', '106', '109', '400']);
export const nswDate = (ms, tz = NSW_TZ) => new Date(ms).toLocaleDateString('en-CA', { timeZone: tz });
const hm = (sec) => { const m = Math.floor(sec / 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const secsOf = (t) => { const m = /^\s*(\d+):(\d\d):(\d\d)/.exec(t || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
const clockOf = (ms, tz = NSW_TZ) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// GTFS times count from noon minus 12 hours, which is midnight except on clock-change days
export function noonMinus12(ymd, tz = NSW_TZ) {
  // the zone's offset at local noon that day (works either side of UTC and across month ends)
  const guess = Date.parse(ymd + 'T12:00:00Z');
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const offMs = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - guess;
  return guess - offMs - 12 * 3600000;
}
export const splitCsv = (line) => {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  out.push(cur.trim());
  return out;
};
const firstField = (line) => { const i = line.indexOf(','); return (i < 0 ? line : line.slice(0, i)).replace(/"/g, '').trim(); };

export async function streamZip(buf, handlers) {
  const done = [];
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (file) => {
    const h = handlers[file.name];
    if (!h) return;
    let header = null, rest = '';
    const dec = new DecodeUTF8((text, final) => {
      const lines = (rest + text).split(/\r?\n/);
      rest = final ? '' : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        if (!header) { header = splitCsv(line.replace(/^﻿/, '')); continue; }
        if (h.want && !h.want(firstField(line))) continue;
        const c = splitCsv(line);
        const row = {};
        header.forEach((k, i) => { row[k] = c[i]; });
        h(row);
      }
    });
    done.push(new Promise((resolve, reject) => { file.ondata = (err, chunk, final) => { if (err) return reject(err); dec.push(chunk, final); if (final) resolve(); }; }));
    file.start();
  };
  const STEP = 1 << 16;
  for (let i = 0; i < buf.length; i += STEP) {
    unzip.push(buf.subarray(i, Math.min(buf.length, i + STEP)), i + STEP >= buf.length);
    if ((i / STEP) % 16 === 15) await new Promise((r) => setImmediate(r));
  }
  await Promise.all(done);
}

export const NSW_CFG = { tz: NSW_TZ, code: 'NSW', idp: 'nsw', source: 'tfnsw', who: 'Transport for NSW', city: 'Sydney', credit: 'Transport for NSW Open Data (CC BY 4.0)',
  codeOf: (sid) => 'NSW' + sid,
  operatorOf: (r) => (r.agency === 'SydneyTrains' ? 'Sydney Trains' : r.agency === 'NSWTrains' || r.agency === 'NSWTICT' ? 'NSW TrainLink Intercity' : 'NSW TrainLink') };
export function createNsw(cfg = NSW_CFG) {
  return { cfg, stations: new Map(), stops: new Map(), parentOf: new Map(), routes: new Map(), trips: new Map(), byStation: new Map(), cats: new Map(), dates: [],
    positions: new Map(), updates: new Map(), alerts: [], loadedAt: 0, rtAt: 0, error: null, rtError: null, feeds: {} };
}

// Read one timetable zip into the store (rail trips running yesterday, today or tomorrow)
export async function readNswZip(nsw, buf, dates, acc) {
  const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const dowOf = (ymd) => DOW[new Date(ymd + 'T12:00:00Z').getUTCDay()];
  const services = new Map(), railRoutes = new Set(), pending = [];
  const addTrip = (r) => {
    if (!railRoutes.has(r.route_id) || /^empty/i.test(r.trip_headsign || '')) return;
    const on = services.get(r.service_id);
    if (!on || !on.size) return;
    acc.trips.set(r.trip_id, { id: r.trip_id, route: r.route_id, on: [...on].sort(), headsign: r.trip_headsign || '', short: r.trip_short_name || '', cat: r.vehicle_category_id || null, stops: [] });
  };
  await streamZip(buf, {
    'stops.txt': (r) => {
      const lat = +r.stop_lat, lon = +r.stop_lon;
      if (!r.stop_id || !Number.isFinite(lat)) return;
      const had = acc.stops.get(r.stop_id); // the same stop can be in two timetables, one with its platform
      acc.stops.set(r.stop_id, { name: r.stop_name, lat, lon, parent: r.parent_station || (had && had.parent) || null, type: r.location_type || '0', platform: r.platform_code || (had && had.platform) || null });
    },
    'routes.txt': (r) => { if (RAIL_TYPES.has(r.route_type)) { railRoutes.add(r.route_id); acc.routes.set(r.route_id, { short: r.route_short_name, long: r.route_long_name, desc: r.route_desc, color: r.route_color ? '#' + r.route_color : null, agency: r.agency_id }); } },
    'calendar.txt': (r) => {
      const on = new Set(dates.filter((d) => { const ymd = d.replace(/-/g, ''); return ymd >= r.start_date && ymd <= r.end_date && r[dowOf(d)] === '1'; }));
      services.set(r.service_id, on);
    },
    'calendar_dates.txt': (r) => pending.push(r),
    'vehicle_categories.txt': (r) => acc.cats.set(r.vehicle_category_id, r.vehicle_category_name),
    'agency.txt': (r) => { if (!acc.agencies) acc.agencies = new Map(); acc.agencies.set(r.agency_id || '', r.agency_name); },
    'trips.txt': (r) => pending.push(['trip', r])
  });
  // exceptions after the calendar, trips after both (whatever order the zip had them in)
  for (const r of pending) if (!Array.isArray(r)) {
    const d = `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}`;
    if (!dates.includes(d)) continue;
    if (!services.has(r.service_id)) services.set(r.service_id, new Set());
    if (r.exception_type === '1') services.get(r.service_id).add(d); else services.get(r.service_id).delete(d);
  }
  for (const r of pending) if (Array.isArray(r)) addTrip(r[1]);
  pending.length = 0;
  await streamZip(buf, {
    'stop_times.txt': Object.assign((r) => {
      const t = acc.trips.get(r.trip_id);
      if (!t) return;
      t.stops.push([r.stop_id, secsOf(r.arrival_time), secsOf(r.departure_time), +r.stop_sequence, r.pickup_type === '1' && r.drop_off_type === '1']);
    }, { want: (tripId) => acc.trips.has(tripId) })
  });
}

export function finishNsw(nsw, acc, dates) {
  // platforms point at their station; where the station itself isn't listed, the first platform stands in for it
  for (const [, s] of [...acc.stops]) if (s.parent && !acc.stops.has(s.parent)) acc.stops.set(s.parent, { name: s.name, lat: s.lat, lon: s.lon, parent: null, type: '1', platform: null });
  const parentOf = (sid) => { const s = acc.stops.get(sid); return s && s.parent && acc.stops.has(s.parent) ? s.parent : sid; };
  const byStation = new Map();
  const busRoute = (t) => /replacement bus/i.test((acc.routes.get(t.route) || {}).short || '');
  // trains first; replacement buses only add to stations the trains already use (no bus-stop "stations")
  for (const pass of [false, true]) for (const t of acc.trips.values()) {
    if (busRoute(t) !== pass) continue;
    // stops the train only runs through (no pick-up or set-down) aren't calls
    t.stops = t.stops.filter((s) => !s[4]).sort((a, b) => a[3] - b[3]);
    if (t.stops.length < 2) { acc.trips.delete(t.id); continue; }
    t.stops.forEach(([sid], i) => { const p = parentOf(sid); if (!byStation.has(p)) { if (pass) return; byStation.set(p, []); } byStation.get(p).push([t.id, i]); });
  }
  nsw.agencies = acc.agencies || new Map();
  nsw.stops = acc.stops; nsw.routes = acc.routes; nsw.trips = acc.trips; nsw.cats = acc.cats; nsw.byStation = byStation; nsw.dates = dates;
  nsw.parentOf = parentOf;
  nsw.stations = new Map();
  for (const sid of byStation.keys()) {
    const s = acc.stops.get(sid);
    if (s) nsw.stations.set(nsw.cfg.codeOf(sid), { crs: nsw.cfg.codeOf(sid), name: ((nsw.cfg.rename || {})[s.name] || s.name).replace(/( Railway| Train)? Station$| Train$/i, ''), lat: s.lat, lon: s.lon, country: nsw.cfg.country || 'au', sid });
  }
  nsw.loadedAt = Date.now(); nsw.error = null;
}

export async function loadNsw(nsw, now = Date.now()) {
  const dates = [-1, 0, 1].map((d) => nswDate(now + d * 86400000));
  const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
  for (const p of ['/v1/gtfs/schedule/sydneytrains', '/v1/gtfs/schedule/nswtrains']) {
    const buf = await nswRaw(p, 300000);
    await readNswZip(nsw, buf, dates, acc);
  }
  if (!acc.trips.size) throw new Error('Transport for NSW timetable had no trains for these dates');
  finishNsw(nsw, acc, dates);
  return { stations: nsw.stations.size, trips: nsw.trips.size };
}

// ---- live ----
// a notice's headline, or its description when the headline is only a label like "Planned Works"
const plain = (tr) => [].concat((tr && tr.translation) || []).filter((x) => x.language !== 'en/html').map((x) => x.text).filter(Boolean)[0] || null;
function alertText(a) {
  const head = plain(a.headerText), desc = plain(a.descriptionText);
  if (head && (head.length >= 30 || !desc)) return head;
  if (!desc) return null;
  const first = desc.replace(/\s+/g, ' ').trim();
  const cut = first.length > 220 ? first.slice(0, 217).replace(/\s+\S*$/, '') + '…' : first;
  return head ? `${head}: ${cut}` : cut;
}
export function applyNswRt(nsw, { vp = [], tu = [], al = null }, now = Date.now()) {
  const positions = new Map();
  for (const f of vp) for (const e of (f && f.entity) || []) {
    const v = e.vehicle;
    if (!v || !v.position || !v.trip || !v.trip.tripId || !nsw.trips.has(v.trip.tripId)) continue;
    positions.set(v.trip.tripId, { lat: v.position.latitude, lon: v.position.longitude, ts: (v.timestamp || 0) * 1000, seq: v.currentStopSequence || null,
      status: v.currentStatus || null, occ: v.occupancyStatus || null, vehicle: (v.vehicle && v.vehicle.id) || null, speed: v.position.speed != null ? v.position.speed : null });
  }
  const updates = new Map();
  for (const f of tu) for (const e of (f && f.entity) || []) {
    const t = e.tripUpdate;
    if (!t || !t.trip || !nsw.trips.has(t.trip.tripId)) continue;
    updates.set(t.trip.tripId, {
      // (JSON feeds may give enums as numbers and a single update as an object rather than a list)
      cancelled: t.trip.scheduleRelationship === 'CANCELED' || t.trip.scheduleRelationship === 3, ts: (t.timestamp || 0) * 1000,
      stus: [].concat(t.stopTimeUpdate || []).map((s) => ({ stopId: s.stopId != null ? String(s.stopId) : null, seq: s.stopSequence || null, skipped: s.scheduleRelationship === 'SKIPPED' || s.scheduleRelationship === 1,
        arrDelay: s.arrival && s.arrival.delay != null ? s.arrival.delay : null, depDelay: s.departure && s.departure.delay != null ? s.departure.delay : null,
        arrTime: s.arrival && s.arrival.time ? s.arrival.time * 1000 : null, depTime: s.departure && s.departure.time ? s.departure.time * 1000 : null }))
    });
  }
  if (vp.length) nsw.positions = positions;
  if (tu.length) nsw.updates = updates;
  if (al) nsw.alerts = ((al && al.entity) || []).map((e) => e.alert).filter(Boolean).filter((a) => !(a.activePeriod || []).length || a.activePeriod.some((p) => (!p.start || p.start * 1000 <= now + 4 * 3600000) && (!p.end || p.end * 1000 >= now))).map((a) => ({
    routes: new Set((a.informedEntity || []).map((x) => x.routeId).filter((x) => x != null).map(String)), stops: new Set((a.informedEntity || []).map((x) => x.stopId).filter((x) => x != null).map(String)),
    text: alertText(a)
  })).filter((a) => a.text);
  nsw.rtAt = now; nsw.rtError = null;
}
export async function pollNswRt(nsw) {
  const get = (p) => nswFeed(p).then((f) => { nsw.feeds[p] = null; return f; }).catch((e) => { nsw.feeds[p] = e.message; return null; });
  const [v1, v2, t1, t2, al] = await Promise.all(['/v2/gtfs/vehiclepos/sydneytrains', '/v1/gtfs/vehiclepos/nswtrains', '/v2/gtfs/realtime/sydneytrains', '/v1/gtfs/realtime/nswtrains', '/v2/gtfs/alerts/sydneytrains'].map(get));
  if (!v1 && !t1) throw new Error(nsw.feeds['/v2/gtfs/realtime/sydneytrains'] || 'Sydney Trains live feed unavailable');
  applyNswRt(nsw, { vp: [v1, v2].filter(Boolean), tu: [t1, t2].filter(Boolean), al });
}

// The live picture for one trip: per stop, the delay that applies (GTFS-Realtime: a stop's delay
// carries on to the stops after it until another stop says otherwise), and which stops are behind it.
// which day's run of a trip is the current one (a trip id can run on several of the loaded days)
export function baseOf(t, now = Date.now(), tz = NSW_TZ) {
  const first = t.stops[0][2] ?? t.stops[0][1], last = t.stops[t.stops.length - 1][1] ?? t.stops[t.stops.length - 1][2];
  for (const d of t.on) { const b = noonMinus12(d, tz); if (now >= b + first * 1000 - 3 * 3600000 && now <= b + last * 1000 + 3 * 3600000) return b; }
  return noonMinus12(t.on.includes(nswDate(now, tz)) ? nswDate(now, tz) : t.on[0], tz);
}
export function liveOf(nsw, t, now = Date.now(), base = baseOf(t, now, nsw.cfg.tz)) {
  const u = nsw.updates.get(t.id);
  const p = nsw.positions.get(t.id);
  const fresh = p && now - p.ts < 3 * 60000 ? p : null;
  const n = t.stops.length;
  const per = new Array(n).fill(null);
  const skipped = new Array(n).fill(false);
  let firstIdx = -1;
  if (u && !u.cancelled) {
    let carry = null;
    const idxOf = (s) => { if (s.seq != null) { const i = t.stops.findIndex((x) => x[3] === s.seq); if (i >= 0) return i; } return t.stops.findIndex((x) => x[0] === s.stopId); };
    const at = new Map();
    for (const s of u.stus) { const i = idxOf(s); if (i >= 0) at.set(i, s); }
    for (let i = 0; i < n; i++) {
      const s = at.get(i);
      if (s) {
        if (firstIdx < 0) firstIdx = i;
        skipped[i] = s.skipped;
        // some feeds give only the expected clock time: the delay is that minus the timetable
        const [, sa, sd] = t.stops[i];
        const ad = s.arrDelay ?? (s.arrTime && sa != null ? Math.round((s.arrTime - (base + sa * 1000)) / 1000) : null);
        const dd = s.depDelay ?? (s.depTime && sd != null ? Math.round((s.depTime - (base + sd * 1000)) / 1000) : null);
        const d = ad ?? dd;
        if (d != null && !s.skipped) carry = { arr: ad ?? dd, dep: dd ?? ad };
      }
      if (firstIdx >= 0) per[i] = carry;
    }
  }
  // which stops are behind the train: the position's stop sequence, else the stops before the first update
  let behind = -1;
  if (fresh && fresh.seq != null) { const i = t.stops.findIndex((x) => x[3] === fresh.seq); if (i >= 0) behind = i - 1; }
  // (only once that earlier stop's time has gone, in case the feed simply skipped unchanged stops)
  else if (firstIdx > 0) {
    const prev = t.stops[firstIdx - 1], ps = prev[2] ?? prev[1];
    if (ps != null && base + ps * 1000 < now) behind = firstIdx - 1;
  }
  return { live: Boolean(u && (u.cancelled || firstIdx >= 0)), cancelled: Boolean(u && u.cancelled), per, skipped, behind, pos: fresh, upd: u };
}

const routeOf = (nsw, t) => nsw.routes.get(t.route) || {};
const stName = (nsw, sid) => { const p = nsw.parentOf(sid); const s = nsw.stops.get(p) || nsw.stops.get(sid); return s ? ((nsw.cfg.rename || {})[s.name] || s.name).replace(/( Railway| Train)? Station$| Train$/i, '') : sid; };
const platformOf = (nsw, sid) => {
  const s = nsw.stops.get(sid);
  if (!s) return null;
  if (s.platform) return s.platform;
  const m = /Platform\s+(\S+)$/i.exec(s.name);
  return m ? m[1] : null;
};
const lineName = (nsw, t) => { const r = routeOf(nsw, t); if (nsw.cfg.lineNames && nsw.cfg.lineNames[r.short]) return nsw.cfg.lineNames[r.short];
  return isBus(nsw, t) ? 'Bus' : nsw.cfg.preferLong && (r.long || r.desc) ? (r.long || r.desc).replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+-\s+/g, ' – ') : r.short || (r.agency === 'NSWTTLT' ? 'NSW TrainLink' : nsw.cfg.longAsLine ? r.long || '' : ''); };
const isBus = (nsw, t) => /replacement bus/i.test(routeOf(nsw, t).short || '');
const operatorOf = (nsw, t) => { const r = routeOf(nsw, t); return nsw.cfg.operatorOf({ ...r, agencyName: nsw.agencies && nsw.agencies.get(r.agency || '') }); };
const OCC = { EMPTY: 'empty', MANY_SEATS_AVAILABLE: 'plenty of seats', FEW_SEATS_AVAILABLE: 'few seats', STANDING_ROOM_ONLY: 'standing room only', CRUSHED_STANDING_ROOM_ONLY: 'very crowded', FULL: 'full' };

export function nswTrainsIn(nsw, box, now = Date.now()) {
  const tz = nsw.cfg.tz;
  const out = [];
  for (const [tripId, p] of nsw.positions) {
    if (now - p.ts > 3 * 60000) continue; // only positions reported in the last 3 minutes
    if (p.lat < box.s || p.lat > box.n || p.lon < box.w || p.lon > box.e) continue;
    const t = nsw.trips.get(tripId);
    const L = liveOf(nsw, t, now);
    const nextI = L.behind + 1 < t.stops.length ? L.behind + 1 : null;
    const d = nextI != null && L.per[nextI] ? Math.round(L.per[nextI].arr / 60) : null;
    out.push({ id: `${nsw.cfg.idp}:${tripId}`, code: lineName(nsw, t), lat: p.lat, lon: p.lon, delay: d, cancelled: L.cancelled, band: null, toc: operatorOf(nsw, t), tocCode: null,
      origin: stName(nsw, t.stops[0][0]), dest: stName(nsw, t.stops[t.stops.length - 1][0]), next: nextI != null ? stName(nsw, t.stops[nextI][0]) : null,
      lastEvent: null, last: null, lineColor: routeOf(nsw, t).color, country: nsw.cfg.country || 'au' });
  }
  return out;
}

export function nswBoard(nsw, code, type = 'dep', now = Date.now()) {
  const tz = nsw.cfg.tz;
  const st = nsw.stations.get(code);
  if (!st) return { error: 'Unknown station.' };
  const services = [];
  const routes = new Set();
  for (const [tripId, i] of nsw.byStation.get(st.sid) || []) {
    const t = nsw.trips.get(tripId);
    if (type === 'dep' ? i === t.stops.length - 1 : i === 0) continue;
    const [sid, arr, dep] = t.stops[i];
    const secs = type === 'dep' ? dep ?? arr : arr ?? dep;
    if (secs == null) continue;
    const ymd = t.on.find((d) => { const at = noonMinus12(d, tz) + secs * 1000; return at > now - 3 * 3600000 && at < now + 5 * 3600000; });
    if (!ymd) continue;
    const at = noonMinus12(ymd, tz) + secs * 1000;
    const L = noonMinus12(ymd, tz) === baseOf(t, now, tz) ? liveOf(nsw, t, now, noonMinus12(ymd, tz)) : { live: false, per: [], skipped: [], behind: -1 };
    const dl = L.per[i] ? (type === 'dep' ? L.per[i].dep : L.per[i].arr) : null;
    const gone = L.behind >= i;
    const shown = at + (dl || 0) * 1000;
    if (shown < now - 10 * 60000 || at > now + 4 * 3600000) continue;
    const cancelled = Boolean(L.cancelled || L.skipped[i]);
    routes.add(t.route);
    services.push({ _t: at, id: `${nsw.cfg.idp}:${tripId}`, headcode: lineName(nsw, t), bus: isBus(nsw, t), booked: hm(secs),
      expected: cancelled ? 'Cancelled' : dl == null ? (gone && L.live ? 'Departed' : null) : dl >= 60 ? clockOf(at + dl * 1000, tz) : 'On time',
      delay: dl == null ? null : Math.round(dl / 60), cancelled, noLive: dl == null && !cancelled, departed: gone,
      place: type === 'dep' ? stName(nsw, t.stops[t.stops.length - 1][0]) : stName(nsw, t.stops[0][0]),
      platform: platformOf(nsw, sid), toc: operatorOf(nsw, t), tocCode: null, lineColor: routeOf(nsw, t).color,
      calls: type === 'dep' ? t.stops.slice(i + 1).map(([s, a]) => ({ name: stName(nsw, s), time: a != null ? hm(a) : null })) : null,
      reason: L.skipped && L.skipped[i] && !L.cancelled ? 'Not stopping here' : null });
  }
  services.sort((a, b) => a._t - b._t);
  const messages = [...new Set(nsw.alerts.filter((a) => [...a.routes].some((r) => routes.has(r)) || a.stops.has(st.sid)).map((a) => a.text))].slice(0, 4);
  return { mode: 'live', source: nsw.cfg.source, crs: code, name: st.name, type, services: services.map(({ _t, ...s }) => s), messages, credit: nsw.cfg.credit, timeNote: nsw.cfg.city + ' time', window: 240 };
}

export function nswTrain(nsw, id, now = Date.now()) {
  const tz = nsw.cfg.tz;
  const tripId = String(id).slice(nsw.cfg.idp.length + 1);
  const t = nsw.trips.get(tripId);
  if (!t) return { error: 'That train isn\'t in the timetable just now.' };
  const base = baseOf(t, now, tz);
  const L = liveOf(nsw, t, now, base);
  const stops = t.stops.map(([sid, a, dp], i) => {
    const first = i === 0;
    const main = first ? dp ?? a : a ?? dp;
    const d = L.per[i] ? (first ? L.per[i].dep : L.per[i].arr) : null;
    const passed = i <= L.behind;
    const late = d != null ? Math.round(d / 60) : null;
    return { name: stName(nsw, sid), crs: nsw.stations.has(nsw.cfg.codeOf(nsw.parentOf(sid))) ? nsw.cfg.codeOf(nsw.parentOf(sid)) : null, booked: main != null ? hm(main) : null,
      actual: passed && d != null && main != null ? clockOf(base + (main + d) * 1000, tz) : null,
      expected: !passed && d != null && main != null ? (d >= 60 ? clockOf(base + (main + d) * 1000, tz) : 'On time') : null,
      depBooked: !first && a != null && dp != null && dp !== a ? hm(dp) : null,
      state: passed ? 'passed' : 'due', pass: false, platform: platformOf(nsw, sid), cancelled: L.cancelled || L.skipped[i], late, noLive: d == null };
  });
  const r = routeOf(nsw, t);
  const nextI = stops.findIndex((s, i) => i > L.behind && !s.cancelled);
  const lastP = L.behind >= 0 ? stops[L.behind] : null;
  const cat = t.cat && nsw.cats.get(t.cat);
  const notes = [];
  if (cat) notes.push(`Train: ${cat}.`);
  if (L.pos && L.pos.occ && OCC[L.pos.occ]) notes.push(`Seats: ${OCC[L.pos.occ]}.`);
  if (nsw.cfg.showVehicle && L.pos && L.pos.vehicle) notes.push(nsw.cfg.showVehicle(L.pos.vehicle));
  const msgs = [...new Set(nsw.alerts.filter((a) => a.routes.has(t.route)).map((a) => a.text))];
  return {
    mode: 'live', source: nsw.cfg.source, natId: `${nsw.cfg.idp}:${tripId}`, code: `${lineName(nsw, t)}${t.short && t.short !== lineName(nsw, t) ? ' ' + t.short : ''}`.trim() || 'Train',
    operator: `${operatorOf(nsw, t)}${r.long ? ' · ' + r.long : ''}`, origin: stops[0].name, dest: stops[stops.length - 1].name,
    delay: nextI >= 0 ? stops[nextI].late : null, cancelled: L.cancelled, matched: true, stops, next: nextI >= 0 ? stops[nextI] : null,
    terminated: L.behind >= stops.length - 1, last: lastP ? { name: lastP.name, event: 'Left', at: lastP.actual } : null,
    gps: L.pos ? { lat: L.pos.lat, lon: L.pos.lon } : null, delayReason: msgs.slice(0, 2).join(' · ') || null,
    liveNote: `Timetable and live times from ${nsw.cfg.who}, in ${nsw.cfg.city} time. ${notes.join(' ')} ${L.pos ? `Position from ${nsw.cfg.who}'s live feed, reported in the last 3 minutes.` : 'No live position for this train just now.'}${L.live ? '' : ' No live times for this train yet: times shown are the timetable.'}`.replace(/\s+/g, ' ').trim(),
    credit: nsw.cfg.credit
  };
}
