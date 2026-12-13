// Probe for the next networks: New York (MTA LIRR / Metro-North), Prague (PID), Hong Kong (MTR).
// Fetches public feeds only; nothing secret is involved.
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { unzipSync, strFromU8 } from 'fflate';

const UA = { 'user-agent': 'MikesTrainTracker/1.0' };
const decode = (buf) => GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf), { longs: Number, enums: String });
const trim = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'string' && v.length > 120 ? v.slice(0, 120) + '…' : Array.isArray(v) && v.length > 4 ? v.slice(0, 4) : v)));
async function rt(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) return { status: res.status, body: (await res.text()).slice(0, 300) };
  const f = decode(new Uint8Array(await res.arrayBuffer()));
  const e = f.entity || [];
  const nowS = Date.now() / 1000;
  return { status: res.status, header: f.header, count: e.length, vehicles: e.filter((x) => x.vehicle).length, withPos: e.filter((x) => x.vehicle && x.vehicle.position).length,
    freshPos: e.filter((x) => x.vehicle && x.vehicle.position && nowS - (x.vehicle.timestamp || 0) < 180).length, updates: e.filter((x) => x.tripUpdate).length, alerts: e.filter((x) => x.alert).length,
    examples: [...e.filter((x) => x.vehicle).slice(0, 1), ...e.filter((x) => x.tripUpdate).slice(0, 1)].map(trim) };
}
async function zip(url, names) {
  const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(180000) });
  if (!res.ok) return { status: res.status };
  const buf = new Uint8Array(await res.arrayBuffer());
  const files = unzipSync(buf, { filter: (f) => !/shapes|stop_times/.test(f.name) });
  return { bytes: buf.length, files: Object.keys(files), samples: Object.fromEntries(names.map((n) => [n, files[n] ? strFromU8(files[n].subarray(0, 900)).split(/\r?\n/).slice(0, 4) : null])) };
}
let cache = null;
export async function probe5() {
  if (cache && Date.now() - cache.at < 5 * 60000) return cache.out;
  const out = { at: new Date().toISOString() };
  const t = async (k, f) => { try { out[k] = await f(); } catch (e) { out[k] = { error: e.message }; } };
  await Promise.all([
    t('lirr', () => rt('https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr')),
    t('mnr', () => rt('https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr')),
    t('pidVehicles', () => rt('https://api.golemio.cz/v2/vehiclepositions/gtfsrt/vehicle_positions.pb')),
    t('pidUpdates', () => rt('https://api.golemio.cz/v2/vehiclepositions/gtfsrt/trip_updates.pb')),
    t('hk', async () => { const r = await fetch('https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=TML&sta=HUH&lang=EN', { headers: UA, signal: AbortSignal.timeout(20000) }); return { status: r.status, body: (await r.text()).slice(0, 1500) }; }),
    t('hkStations', async () => { const r = await fetch('https://opendata.mtr.com.hk/data/mtr_lines_and_stations.csv', { headers: UA, signal: AbortSignal.timeout(20000) }); return { status: r.status, body: (await r.text()).slice(0, 800) }; })
  ]);
  await t('lirrGtfs', () => zip('https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip', ['routes.txt', 'stops.txt', 'trips.txt', 'calendar.txt', 'calendar_dates.txt', 'agency.txt']));
  await t('pidGtfs', async () => { const r = await fetch('https://data.pid.cz/PID_GTFS.zip', { method: 'HEAD', headers: UA, signal: AbortSignal.timeout(20000) }); return { status: r.status, size: r.headers.get('content-length') }; });
  cache = { at: Date.now(), out };
  return out;
}
