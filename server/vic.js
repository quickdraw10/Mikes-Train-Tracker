// Australia, Victoria: Transport Victoria Open Data (CC BY 4.0). Key in Railway as VIC_KEY, sent as the
// "Ocp-Apim-Subscription-Key" header (and KeyID, which older docs name). Metro Trains Melbourne and
// V/Line: timetable (GTFS, folders 2 and 1 of the big zip) and live (GTFS-Realtime). Limit: 24 calls a
// minute per feed. The key is never returned by anything here.

import { Unzip, UnzipInflate } from 'fflate';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

export const VIC_RT = 'https://api.opendata.transport.vic.gov.au/opendata/public-transport/gtfs/realtime/v1/';
export const VIC_GTFS = process.env.VIC_GTFS_URL || 'https://opendata.transport.vic.gov.au/dataset/3f4e292e-7f8a-4ffe-831f-1953be0fe448/resource/8af7737c-5c9e-4022-aa98-911aa04370a7/download/gtfs.zip';
const hdr = () => { const k = process.env.VIC_KEY; if (!k) throw new Error('No Transport Victoria key yet (VIC_KEY in Railway)'); return { 'Ocp-Apim-Subscription-Key': k.trim(), KeyID: k.trim(), 'user-agent': 'MikesTrainTracker/1.0' }; };

export async function vicFeed(path) {
  const res = await fetch(VIC_RT + path, { headers: hdr(), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Transport Victoria ${path} returned ${res.status}${res.status === 401 || res.status === 403 ? ' (key not accepted)' : res.status === 429 ? ' (too many requests)' : ''}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf), { longs: Number, enums: String });
}

// Stream the big zip, keeping only the files wanted (by name), without holding all 300 MB
export async function vicZipFiles(want, onName) {
  const res = await fetch(VIC_GTFS, { headers: { 'user-agent': 'MikesTrainTracker/1.0' }, redirect: 'follow', signal: AbortSignal.timeout(600000) });
  if (!res.ok) throw new Error(`Transport Victoria timetable returned ${res.status}`);
  const files = {}, done = [];
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (f) => {
    if (onName) onName(f.name, f.originalSize);
    if (!want(f.name)) return;
    const parts = [];
    done.push(new Promise((resolve, reject) => { f.ondata = (err, chunk, final) => { if (err) return reject(err); parts.push(chunk); if (final) { let n = 0; for (const p of parts) n += p.length; const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } files[f.name] = out; resolve(); } }; }));
    f.start();
  };
  let bytes = 0;
  for await (const chunk of res.body) { bytes += chunk.length; unzip.push(chunk); }
  unzip.push(new Uint8Array(0), true);
  await Promise.all(done);
  return { files, bytes };
}

const trim = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'string' && v.length > 100 ? v.slice(0, 100) + '…' : v)));
let cache = null;
export async function vicProbe() {
  if (cache && Date.now() - cache.at < 10 * 60000) return cache.out;
  const out = { at: new Date().toISOString(), key: Boolean(process.env.VIC_KEY) };
  const nowS = Date.now() / 1000;
  for (const p of ['metro/vehicle-positions', 'metro/trip-updates', 'metro/service-alerts', 'vline/vehicle-positions', 'vline/trip-updates']) {
    try {
      const f = await vicFeed(p); const ents = f.entity || [];
      const ages = ents.map((e) => (e.vehicle && e.vehicle.timestamp) || (e.tripUpdate && e.tripUpdate.timestamp)).filter(Boolean).map((t) => Math.round(nowS - t)).sort((a, b) => a - b);
      out[p] = { header: f.header, count: ents.length, ageMedian: ages[Math.floor(ages.length / 2)] ?? null, ageMax: ages[ages.length - 1] ?? null,
        examples: ents.slice(0, 2).map((e) => trim({ ...e, tripUpdate: e.tripUpdate && { ...e.tripUpdate, stopTimeUpdate: (e.tripUpdate.stopTimeUpdate || []).slice(0, 3) } })) };
    } catch (e) { out[p] = { error: e.message }; }
  }
  try {
    const names = [];
    const { files, bytes } = await vicZipFiles((n) => /^[12]\/[^/]*$/.test(n) && !/\.zip$/i.test(n) ? false : /^[12]\/.*\.zip$/i.test(n), (n, size) => names.push([n, size]));
    out.timetable = { bytes, entries: names.slice(0, 60), inner: {} };
    const { unzipSync, strFromU8 } = await import('fflate');
    for (const [n, buf] of Object.entries(files)) {
      const inner = unzipSync(buf, { filter: (f) => !/shapes/.test(f.name) });
      out.timetable.inner[n] = { bytes: buf.length, files: Object.fromEntries(Object.entries(inner).map(([k, v]) => [k, v.length])),
        samples: Object.fromEntries(['agency.txt', 'routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt'].map((k) => [k, inner[k] ? strFromU8(inner[k].subarray(0, 1200)).split(/\r?\n/).slice(0, 4) : null])) };
    }
  } catch (e) { out.timetable = { error: e.message }; }
  cache = { at: Date.now(), out };
  return out;
}

// ------------------------------------------------------------------ the Victorian layer
// Same machinery as NSW (server/nsw.js), with Victoria's settings. Station codes: "VIC" + the
// station's short code (VICFSS = Flinders Street). Train ids: "vic:<trip id>". Melbourne time.
import { createNsw, readNswZip, finishNsw, applyNswRt, nswDate } from './nsw.js';

export const VIC_CFG = {
  tz: 'Australia/Melbourne', code: 'VIC', idp: 'vic', source: 'ptv', who: 'Transport Victoria', city: 'Melbourne', credit: 'Transport Victoria Open Data (CC BY 4.0)',
  codeOf: (sid) => 'VIC' + String(sid).replace(/^vic:rail:/i, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(),
  operatorOf: (r) => (/^aus:vic:vic-01-/.test(r.id || '') ? 'V/Line' : 'Metro Trains Melbourne'),
  showVehicle: (v) => (/^V\d+$/.test(v) ? `Train ${v}.` : /\d+[MT]/.test(v) ? `Carriages: ${v.split('-').join(', ')}.` : '')
};
export const createVic = () => createNsw(VIC_CFG);

export async function loadVic(vic, now = Date.now()) {
  const dates = [-1, 0, 1].map((d) => nswDate(now + d * 86400000, VIC_CFG.tz));
  const { files } = await vicZipFiles((n) => /^[12]\/google_transit\.zip$/i.test(n));
  if (!files['1/google_transit.zip'] && !files['2/google_transit.zip']) throw new Error('Transport Victoria timetable: train folders missing from the zip');
  const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
  for (const n of ['2/google_transit.zip', '1/google_transit.zip']) if (files[n]) { await readNswZip(vic, files[n], dates, acc); delete files[n]; }
  for (const [id, r] of acc.routes) r.id = id;
  if (!acc.trips.size) throw new Error('Transport Victoria timetable had no trains for these dates');
  finishNsw(vic, acc, dates);
  return { stations: vic.stations.size, trips: vic.trips.size };
}
export async function pollVicRt(vic) {
  const get = (p) => vicFeed(p).then((f) => { vic.feeds[p] = null; return f; }).catch((e) => { vic.feeds[p] = e.message; return null; });
  const [v1, v2, t1, t2, al] = await Promise.all(['metro/vehicle-positions', 'vline/vehicle-positions', 'metro/trip-updates', 'vline/trip-updates', 'metro/service-alerts'].map(get));
  if (!v1 && !t1) throw new Error(vic.feeds['metro/trip-updates'] || 'Metro Trains live feed unavailable');
  applyNswRt(vic, { vp: [v1, v2].filter(Boolean), tu: [t1, t2].filter(Boolean), al });
}
