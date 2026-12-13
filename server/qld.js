// Australia, Queensland: Translink South East Queensland (CC BY 4.0, no key). Queensland Rail's
// Citytrain network (Brisbane, Gold Coast, Sunshine Coast, Ipswich). Same machinery as NSW
// (server/nsw.js). Station codes: "QLD" + the station's code; train ids "qld:<trip id>". Brisbane
// time (no daylight saving).

import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { createNsw, readNswZip, finishNsw, applyNswRt, nswDate } from './nsw.js';

const RT = 'https://gtfsrt.api.translink.com.au/api/realtime/SEQ/';
const GTFS_URLS = () => [process.env.QLD_GTFS_URL, 'https://gtfsrt.api.translink.com.au/GTFS/SEQ_GTFS.zip',
  'https://www.data.qld.gov.au/dataset/general-transit-feed-specification-gtfs-translink/resource/e43b6b9f-fc2b-4630-a7c9-86dd5483552b/download/seq_gtfs.zip'].filter(Boolean);
const UA = { 'user-agent': 'MikesTrainTracker/1.0' };

export const QLD_CFG = {
  tz: 'Australia/Brisbane', preferLong: true, code: 'QLD', idp: 'qld', source: 'translink', who: 'Translink', city: 'Brisbane', credit: 'Translink, Queensland Government (CC BY 4.0)',
  codeOf: (sid) => 'QLD' + String(sid).replace(/^place_/i, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(),
  operatorOf: () => 'Queensland Rail'
};
export const createQld = () => createNsw(QLD_CFG);

export async function qldFeed(path) {
  const res = await fetch(RT + path, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Translink ${path} returned ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf), { longs: Number, enums: String });
}
export async function loadQld(qld, now = Date.now()) {
  const dates = [-1, 0, 1].map((d) => nswDate(now + d * 86400000, QLD_CFG.tz));
  const tried = [];
  for (const url of GTFS_URLS()) {
    try {
      const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(300000) });
      if (!res.ok) { tried.push(`${res.status}`); continue; }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf[0] !== 0x50 || buf[1] !== 0x4b) { tried.push('not a zip'); continue; }
      const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
      await readNswZip(qld, buf, dates, acc);
      if (!acc.trips.size) { tried.push('no trains for these dates'); continue; }
      finishNsw(qld, acc, dates);
      qld.gtfsUrl = url;
      return { stations: qld.stations.size, trips: qld.trips.size };
    } catch (e) { tried.push(e.message.slice(0, 100)); }
  }
  throw new Error('Translink timetable unavailable: ' + tried.join('; '));
}
export async function pollQldRt(qld) {
  const get = (p) => qldFeed(p).then((f) => { qld.feeds[p] = null; return f; }).catch((e) => { qld.feeds[p] = e.message; return null; });
  const [vp, tu, al] = await Promise.all(['VehiclePositions/Rail', 'TripUpdates/Rail', 'alerts'].map(get));
  qld.raw = { positions: vp ? (vp.entity || []).length : null, tripUpdates: tu ? (tu.entity || []).length : null, sampleTrip: tu && tu.entity && tu.entity[0] && tu.entity[0].tripUpdate ? tu.entity[0].tripUpdate.trip.tripId : null };
  if (!vp && !tu) throw new Error(qld.feeds['TripUpdates/Rail'] || 'Translink live feed unavailable');
  // alerts cover buses and ferries too: only those naming a train line are kept (by route, below)
  if (al) al.entity = (al.entity || []).filter((e) => e.alert && (e.alert.informedEntity || []).some((x) => x.routeId && qld.routes.has(x.routeId)));
  applyNswRt(qld, { vp: vp ? [vp] : [], tu: tu ? [tu] : [], al });
}
