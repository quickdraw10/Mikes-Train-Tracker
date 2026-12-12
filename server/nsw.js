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
