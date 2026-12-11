// Spain: Renfe's open data for Cercanías / Rodalies (commuter trains). No key.
// Timetable (GTFS): https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip
// Live (GTFS-Realtime): https://gtfsrt.renfe.com/{vehicle_positions,trip_updates,alerts}.pb
// This first part is a probe: it fetches each and reports what's in it (counts, field names,
// how old the positions are, a few trimmed examples), so the layer is built on Renfe's real data.

import { unzipSync, strFromU8 } from 'fflate';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

export const ES_STATIC = 'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip';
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
