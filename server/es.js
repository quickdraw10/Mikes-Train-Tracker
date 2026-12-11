// Spain: Renfe's open data for Cercanías / Rodalies (commuter trains). No key.
// Timetable (GTFS): https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip
// Live (GTFS-Realtime): https://gtfsrt.renfe.com/{vehicle_positions,trip_updates,alerts}.pb
// This first part is a probe: it fetches each and reports what's in it (counts, field names,
// how old the positions are, a few trimmed examples), so the layer is built on Renfe's real data.

import { unzipSync, strFromU8 } from 'fflate';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

export const ES_STATIC = process.env.ES_STATIC_URL || 'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip';
export const ES_RT = 'https://gtfsrt.renfe.com/';
const UA = { 'user-agent': 'MikesTrainTracker/1.0' };

export async function esFeed(name) {
  const res = await fetch(ES_RT + name + '.pb', { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Renfe ${name} returned ${res.status}`);
  return GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(
    GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(await res.arrayBuffer())), { longs: Number, enums: String });
}

const trim = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'string' && v.length > 80 ? v.slice(0, 80) + '…' : v)));

let cache = null;
export async function esProbe() {
  if (cache && Date.now() - cache.at < 5 * 60000) return cache.out;
  const out = { at: new Date().toISOString() };
  const nowS = Date.now() / 1000;
  try {
    const f = await esFeed('vehicle_positions');
    const ents = f.entity || [];
    const ages = ents.map((e) => e.vehicle && e.vehicle.timestamp ? Math.round(nowS - e.vehicle.timestamp) : null).filter((x) => x != null).sort((a, b) => a - b);
    const q = (p) => (ages.length ? ages[Math.min(ages.length - 1, Math.floor(p * ages.length))] : null);
    const has = (fn) => ents.filter(fn).length;
    out.positions = { header: f.header, count: ents.length, ageSeconds: { min: ages[0] ?? null, median: q(0.5), p90: q(0.9), max: ages[ages.length - 1] ?? null },
      withTrip: has((e) => e.vehicle && e.vehicle.trip && e.vehicle.trip.tripId), withSpeed: has((e) => e.vehicle && e.vehicle.position && e.vehicle.position.speed != null),
      withBearing: has((e) => e.vehicle && e.vehicle.position && e.vehicle.position.bearing != null),
      statuses: ents.reduce((m, e) => { const s = e.vehicle && e.vehicle.currentStatus; m[s] = (m[s] || 0) + 1; return m; }, {}),
      examples: ents.slice(0, 4).map((e) => trim(e)) };
    await new Promise((r) => setTimeout(r, 30000));
    const f2 = await esFeed('vehicle_positions');
    const before = new Map(ents.map((e) => [e.id, e.vehicle && e.vehicle.position]));
    out.positions.movedIn30s = (f2.entity || []).filter((e) => { const b = before.get(e.id), p = e.vehicle && e.vehicle.position; return b && p && (b.latitude !== p.latitude || b.longitude !== p.longitude); }).length;
  } catch (e) { out.positions = { error: e.message }; }
  try {
    const f = await esFeed('trip_updates');
    const ents = f.entity || [];
    out.tripUpdates = { header: f.header, count: ents.length, withStops: ents.filter((e) => e.tripUpdate && (e.tripUpdate.stopTimeUpdate || []).length).length,
      withDelay: ents.filter((e) => e.tripUpdate && e.tripUpdate.delay != null).length,
      cancelled: ents.filter((e) => e.tripUpdate && e.tripUpdate.trip && e.tripUpdate.trip.scheduleRelationship === 'CANCELED').length,
      examples: ents.slice(0, 3).map((e) => trim({ ...e, tripUpdate: e.tripUpdate && { ...e.tripUpdate, stopTimeUpdate: (e.tripUpdate.stopTimeUpdate || []).slice(0, 2) } })) };
  } catch (e) { out.tripUpdates = { error: e.message }; }
  try {
    const f = await esFeed('alerts');
    out.alerts = { count: (f.entity || []).length, examples: (f.entity || []).slice(0, 2).map((e) => trim(e)) };
  } catch (e) { out.alerts = { error: e.message }; }
  try {
    const res = await fetch(ES_STATIC, { headers: UA, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`Renfe timetable returned ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const files = unzipSync(buf);
    const head = (name, n = 3) => (files[name] ? strFromU8(files[name]).split(/\r?\n/).slice(0, n) : null);
    out.timetable = { zipBytes: buf.length, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.length])),
      lines: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v).split('\n').length])),
      samples: Object.fromEntries(['agency.txt', 'routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt'].map((n) => [n, head(n)])) };
  } catch (e) { out.timetable = { error: e.message }; }
  cache = { at: Date.now(), out };
  return out;
}

// ------------------------------------------------------------------ the Spanish layer
// Station codes: "ES" + Renfe's stop id (ES18000 = Madrid Atocha Cercanías). Train ids:
// "es:<trip id>". Times are Spanish time. Renfe's commuter timetable is very large (the stop
// times alone are about 275 MB unzipped), so it's streamed and only yesterday, today and tomorrow
// are kept.

import { Unzip, UnzipInflate, DecodeUTF8 } from 'fflate';

export const ES_CREDIT = 'Renfe Cercanías open data (timetable and live)';
const ES_TZ = 'Europe/Madrid';
const esDate = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: ES_TZ });
const hm = (sec) => { const m = Math.floor(sec / 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const secsOf = (t) => { const m = /^\s*(\d+):(\d\d):(\d\d)/.exec(t || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
// midnight in Madrid for a date, as ms
function midnight(ymd) {
  const guess = Date.parse(ymd + 'T00:00:00Z');
  const off = new Date(guess).toLocaleString('en-US', { timeZone: ES_TZ, hour12: false, hour: '2-digit', minute: '2-digit' });
  const [h, m] = off.split(':').map(Number);
  return guess - ((h % 24) * 60 + m) * 60000;
}

export function createSpain() {
  return { stations: new Map(), stops: new Map(), routes: new Map(), trips: new Map(), byStop: new Map(), dates: [],
    positions: new Map(), delays: new Map(), nextStop: new Map(), alerts: [], loadedAt: 0, rtAt: 0, error: null, rtError: null };
}

// CSV line splitter for Renfe's files (simple: no quoted commas in them; fields are space-padded)
const cells = (line) => line.split(',').map((x) => x.trim());

// Read files out of a zip (already downloaded, ~16 MB) line by line, without unzipping it all at
// once. Called once per group of files, so the order inside the zip doesn't matter.
async function streamZip(buf, handlers) {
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
        if (!header) { header = cells(line.replace(/^\uFEFF/, '')); continue; }
        // a quick look at the first field lets a handler skip rows it doesn't want (most stop times)
        if (h.want && !h.want(line.slice(0, line.indexOf(',')).trim())) continue;
        const c = cells(line);
        const row = {};
        header.forEach((k, i) => { row[k] = c[i]; });
        h(row);
      }
    });
    done.push(new Promise((resolve, reject) => {
      file.ondata = (err, chunk, final) => { if (err) return reject(err); dec.push(chunk, final); if (final) resolve(); };
    }));
    file.start();
  };
  // feed it in small pieces, pausing between them, so memory is tidied up as it goes
  const STEP = 1 << 16;
  for (let i = 0; i < buf.length; i += STEP) {
    unzip.push(buf.subarray(i, Math.min(buf.length, i + STEP)), i + STEP >= buf.length);
    if ((i / STEP) % 16 === 15) await new Promise((r) => setImmediate(r));
  }
  await Promise.all(done);
}

async function download(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(`Renfe timetable returned ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function loadSpain(es, now = Date.now()) {
  const dates = [-1, 0, 1].map((d) => esDate(now + d * 86400000));
  const stops = new Map(), routes = new Map(), services = new Map(), trips = new Map();
  const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const dowOf = (ymd) => DOW[new Date(ymd + 'T12:00:00Z').getUTCDay()];
  // the small files first (the zip lists them before stop_times), then stop times for running trips only
  const buf = await download(ES_STATIC);
  // first the small files (stations, lines, calendar, trips), then the stop times for those trips
  await streamZip(buf, {
    'stops.txt': (r) => { const lat = +r.stop_lat, lon = +r.stop_lon; if (r.stop_id && Number.isFinite(lat) && Number.isFinite(lon)) stops.set(r.stop_id, { name: r.stop_name, lat, lon }); },
    'routes.txt': (r) => routes.set(r.route_id, { short: r.route_short_name, long: r.route_long_name, color: r.route_color ? '#' + r.route_color : null }),
    'calendar.txt': (r) => {
      const on = dates.filter((d) => { const ymd = d.replace(/-/g, ''); return ymd >= r.start_date && ymd <= r.end_date && r[dowOf(d)] === '1'; });
      if (on.length) services.set(r.service_id, on);
    },
    'trips.txt': (r) => { const on = services.get(r.service_id); if (on) trips.set(r.trip_id, { id: r.trip_id, route: r.route_id, on, headsign: r.trip_headsign || '', stops: [] }); }
  });
  // calendar before trips matters too: if trips came first, read them again now the calendar is known
  if (!trips.size && services.size) await streamZip(buf, { 'trips.txt': (r) => { const on = services.get(r.service_id); if (on) trips.set(r.trip_id, { id: r.trip_id, route: r.route_id, on, headsign: r.trip_headsign || '', stops: [] }); } });
  await streamZip(buf, {
    'stop_times.txt': Object.assign((r) => {
      const t = trips.get(r.trip_id);
      if (!t) return;
      t.stops.push([r.stop_id, secsOf(r.arrival_time), secsOf(r.departure_time), +r.stop_sequence]);
    }, { want: (tripId) => trips.has(tripId) }) // stop_times starts with trip_id
  });
  if (!trips.size) throw new Error('Renfe timetable had no trips for these dates (files out of order or out of date)');
  const byStop = new Map();
  for (const t of trips.values()) {
    t.stops.sort((a, b) => a[3] - b[3]);
    t.stops.forEach(([sid], i) => { if (!byStop.has(sid)) byStop.set(sid, []); byStop.get(sid).push([t.id, i]); });
    const m = /^\d+V(\d+)/.exec(t.id); t.num = m ? m[1] : t.id;
  }
  es.stops = stops; es.routes = routes; es.trips = trips; es.byStop = byStop; es.dates = dates;
  es.stations = new Map();
  for (const [sid, s] of stops) if (byStop.has(sid)) es.stations.set('ES' + sid, { crs: 'ES' + sid, name: s.name, lat: s.lat, lon: s.lon, country: 'es', sid });
  es.loadedAt = Date.now(); es.error = null;
  return { stations: es.stations.size, trips: trips.size };
}

// ---- live ----
export function applyEsRt(es, vp, tu, al, now = Date.now()) {
  const positions = new Map(), delays = new Map(), nextStop = new Map();
  for (const e of (vp && vp.entity) || []) {
    const v = e.vehicle; if (!v || !v.position || !v.trip || !v.trip.tripId) continue;
    positions.set(v.trip.tripId, { lat: v.position.latitude, lon: v.position.longitude, status: v.currentStatus || null, stopId: v.stopId || null, ts: (v.timestamp || 0) * 1000, label: v.vehicle && v.vehicle.label });
  }
  for (const e of (tu && tu.entity) || []) {
    const t = e.tripUpdate; if (!t || !t.trip) continue;
    if (t.trip.scheduleRelationship === 'CANCELED') { delays.set(t.trip.tripId, { cancelled: true }); continue; }
    const st = (t.stopTimeUpdate || [])[0];
    const d = t.delay != null ? t.delay : st && st.arrival && st.arrival.delay != null ? st.arrival.delay : null;
    delays.set(t.trip.tripId, { delay: d, cancelled: false });
    if (st && st.stopId) nextStop.set(t.trip.tripId, st.stopId);
  }
  if (vp) { es.positions = positions; es.nextStop = nextStop.size ? nextStop : es.nextStop; }
  if (tu) es.delays = delays;
  if (al) es.alerts = ((al && al.entity) || []).map((e) => e.alert).filter(Boolean).map((a) => ({
    routes: new Set((a.informedEntity || []).map((x) => x.routeId).filter(Boolean)),
    text: ((a.descriptionText && a.descriptionText.translation) || []).map((x) => x.text).filter(Boolean)[0] || ((a.headerText && a.headerText.translation) || []).map((x) => x.text)[0] || null
  })).filter((a) => a.text);
  es.rtAt = now; es.rtError = null;
}
export async function pollSpainRt(es) {
  const [vp, tu, al] = await Promise.all([esFeed('vehicle_positions'), esFeed('trip_updates').catch(() => null), esFeed('alerts').catch(() => null)]);
  applyEsRt(es, vp, tu, al);
}

const lineOf = (es, t) => (es.routes.get(t.route) || {});
const labelOf = (es, t) => `${lineOf(es, t).short || ''} ${t.num}`.trim();
const lastName = (es, t) => { const s = t.stops[t.stops.length - 1]; return s ? (es.stops.get(s[0]) || {}).name || null : null; };
const firstName = (es, t) => { const s = t.stops[0]; return s ? (es.stops.get(s[0]) || {}).name || null : null; };
const POS_NOTE = 'Position from Renfe: GPS on the train and trackside beacons; Renfe adjusts it when a train is in a tunnel or out of signal.';

export function spanishTrainsIn(es, box, now = Date.now()) {
  if (!es.rtAt || now - es.rtAt > 3 * 60000) return [];
  const out = [];
  for (const [tripId, p] of es.positions) {
    if (p.lat < box.s || p.lat > box.n || p.lon < box.w || p.lon > box.e) continue;
    const t = es.trips.get(tripId); const d = es.delays.get(tripId);
    const delay = d && d.delay != null ? Math.round(d.delay / 60) : null;
    out.push({ id: `es:${tripId}`, code: t ? labelOf(es, t) : (p.label || tripId), lat: p.lat, lon: p.lon, delay, cancelled: Boolean(d && d.cancelled), band: null,
      toc: 'Renfe Cercanías', tocCode: null, origin: t ? firstName(es, t) : null, dest: t ? lastName(es, t) : null,
      next: p.stopId && es.stops.get(p.stopId) ? es.stops.get(p.stopId).name : null, lastEvent: p.status === 'STOPPED_AT' ? 'At' : null,
      last: p.status === 'STOPPED_AT' && es.stops.get(p.stopId) ? es.stops.get(p.stopId).name : null, lineColor: t ? lineOf(es, t).color : null, country: 'es' });
  }
  return out;
}

// ---- boards ----
export function esBoard(es, code, type = 'dep', now = Date.now()) {
  const st = es.stations.get(code);
  if (!st) return { error: 'Unknown Spanish station.' };
  const services = [];
  const lines = new Set();
  for (const [tripId, i] of es.byStop.get(st.sid) || []) {
    const t = es.trips.get(tripId);
    const last = i === t.stops.length - 1;
    if (type === 'dep' ? last : i === 0) continue;
    const [, arr, dep] = t.stops[i];
    const secs = type === 'dep' ? dep ?? arr : arr ?? dep;
    if (secs == null) continue;
    for (const ymd of t.on) {
      const at = midnight(ymd) + secs * 1000;
      const d = es.delays.get(tripId);
      // live only for a train Renfe is reporting now (its trip is in today's live feed)
      const live = d && es.positions.has(tripId) && ymd === esDate(now) ? d : d && d.cancelled ? d : null;
      const delayS = live && live.delay != null ? live.delay : null;
      const shown = at + (delayS || 0) * 1000;
      if (shown < now - 10 * 60000 || at > now + 4 * 3600000) continue;
      const route = lineOf(es, t);
      lines.add(t.route);
      services.push({ _t: at, id: `es:${tripId}`, headcode: labelOf(es, t), booked: hm(secs),
        expected: live && live.cancelled ? 'Cancelled' : delayS == null ? null : delayS >= 60 ? hm(secs + delayS) : 'On time',
        delay: delayS == null ? null : Math.round(delayS / 60), cancelled: Boolean(live && live.cancelled), noLive: delayS == null && !(live && live.cancelled),
        place: type === 'dep' ? lastName(es, t) : firstName(es, t), platform: null, toc: 'Renfe Cercanías', tocCode: null, lineColor: route.color,
        calls: type === 'dep' ? t.stops.slice(i + 1).map(([sid, a]) => ({ name: (es.stops.get(sid) || {}).name, time: a != null ? hm(a) : null })) : null });
    }
  }
  services.sort((a, b) => a._t - b._t);
  const messages = es.alerts.filter((a) => [...a.routes].some((r) => lines.has(r))).map((a) => a.text).slice(0, 4);
  return { mode: 'live', source: 'renfe', crs: code, name: st.name, type, services: services.map(({ _t, ...s }) => s), messages, credit: ES_CREDIT + (messages.length ? ' · notices in Spanish' : ''), timeNote: 'Spanish time', window: 240 };
}

// ---- one train ----
export function esTrain(es, id, now = Date.now()) {
  const tripId = String(id).slice(3);
  const t = es.trips.get(tripId);
  if (!t) return { error: 'That Renfe train isn\'t in the timetable just now.' };
  const d = es.delays.get(tripId); const p = es.positions.get(tripId);
  const nextSid = (p && p.stopId) || es.nextStop.get(tripId) || null;
  const nextIdx = nextSid ? t.stops.findIndex(([sid]) => sid === nextSid) : -1;
  const delayS = d && d.delay != null && p ? d.delay : null;
  const stops = t.stops.map(([sid, a, dp], i) => {
    const s = es.stops.get(sid) || {};
    const main = i === 0 ? dp ?? a : a ?? dp;
    // where Renfe says the train is: stops before its next (or current) stop are behind it
    const passed = nextIdx >= 0 && i < nextIdx;
    return { name: s.name || sid, crs: es.stations.has('ES' + sid) ? 'ES' + sid : null, booked: main != null ? hm(main) : null,
      actual: null, expected: !passed && delayS != null && main != null && delayS >= 60 ? hm(main + delayS) : null,
      state: passed ? 'passed' : 'due', pass: false, platform: null, cancelled: Boolean(d && d.cancelled), late: !passed && delayS != null ? Math.round(delayS / 60) : null };
  });
  const next = nextIdx >= 0 ? stops[nextIdx] : null;
  const route = lineOf(es, t);
  return {
    mode: 'live', source: 'renfe', natId: `es:${tripId}`, code: labelOf(es, t), operator: `Renfe Cercanías${route.short ? ' · line ' + route.short : ''}`,
    origin: firstName(es, t), dest: lastName(es, t), delay: delayS != null ? Math.round(delayS / 60) : null, cancelled: Boolean(d && d.cancelled),
    matched: true, stops, next, terminated: false, last: nextIdx > 0 ? { name: stops[nextIdx - 1].name, event: 'Passed', at: null } : null,
    gps: p ? { lat: p.lat, lon: p.lon } : null,
    liveNote: `Renfe's timetable and live delay, in Spanish time. Renfe gives one delay for the train, applied to the stops ahead.${p ? ' ' + POS_NOTE : ' Renfe isn\'t reporting this train\'s position just now.'}`,
    credit: ES_CREDIT
  };
}
