// A train network from a public GTFS timetable plus GTFS-Realtime feeds, using the same machinery
// as NSW (server/nsw.js). Used for New York (LIRR, Metro-North) and Prague (PID).
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { createNsw, readNswZip, finishNsw, applyNswRt, nswDate } from './nsw.js';

const camel = (o) => (Array.isArray(o) ? o.map(camel) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), camel(v)])) : typeof o === 'string' && /^\d{9,11}$/.test(o) ? Number(o) : o);
const UA = { 'user-agent': 'MikesTrainTracker/1.0' };
async function feed(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}${res.status === 401 || res.status === 403 ? ' (key not accepted)' : ''}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // some services (Metlink) answer in JSON: the same fields, written with underscores
  if (buf[0] === 0x7b) return camel(JSON.parse(new TextDecoder().decode(buf)));
  return GtfsRealtimeBindings.transit_realtime.FeedMessage.toObject(GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf), { longs: Number, enums: String });
}

// spec: { cfg, gtfs: url, vp: [urls], tu: [urls], al: [urls] or all: [urls], pollMs, fix(feed, net), headers() }
export function gtfsNet(spec) {
  const net = createNsw(spec.cfg);
  net.load = async (now = Date.now()) => {
    const dates = [-1, 0, 1].map((d) => nswDate(now + d * 86400000, spec.cfg.tz));
    const res = await fetch(spec.gtfs, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(300000) });
    if (!res.ok) throw new Error(`timetable returned ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
    await readNswZip(net, buf, dates, acc);
    for (const [id, r] of acc.routes) r.id = id;
    if (!acc.trips.size) throw new Error('the timetable had no trains for these dates');
    finishNsw(net, acc, dates);
    net.error = null;
    return { stations: net.stations.size, trips: net.trips.size };
  };
  net.poll = async () => {
    const get = (u) => feed(u, spec.headers ? spec.headers() : {}).then((f) => { net.feeds[u] = null; return spec.fix ? spec.fix(f, net) : f; }).catch((e) => { net.feeds[u] = e.message; return null; });
    // a network whose positions, delays and alerts all come in one feed is fetched once
    const [vp, tu, al] = spec.all ? await Promise.all(spec.all.map(get)).then((l) => [l, l, l]) : await Promise.all([spec.vp || [], spec.tu || [], spec.al || []].map((list) => Promise.all(list.map(get))));
    const ok = (l) => l.filter(Boolean);
    const e0 = (ok(tu)[0] || {}).entity || [];
    net.rawSample = { liveTrips: e0.slice(0, 3).map((e) => e.tripUpdate && e.tripUpdate.trip), timetableTrips: [...net.trips.values()].slice(0, 3).map((t) => ({ id: t.id, short: t.short })) };
    if (!ok(vp).length && !ok(tu).length) throw new Error(Object.values(net.feeds).find(Boolean) || 'live feed unavailable');
    applyNswRt(net, { vp: ok(vp), tu: ok(tu), al: ok(al)[0] || null });
  };
  net.start = (delayMs, log) => {
    const load = () => net.load().then((r) => log(`${r.stations} stations, ${r.trips} trips`)).catch((e) => { net.error = e.message; log('timetable failed: ' + e.message); setTimeout(load, 30 * 60000); });
    setTimeout(load, delayMs);
    setInterval(() => { if (net.dates.length && net.dates[1] !== nswDate(Date.now(), spec.cfg.tz)) load(); }, 10 * 60000);
    setInterval(() => (net.trips.size ? net.poll().catch((e) => { net.rtError = e.message; }) : null), spec.pollMs || 30000);
  };
  net.debug = (box, trainsIn) => ({ stations: net.stations.size, sample: [...net.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trips: net.trips.size, dates: net.dates,
    timetableLoaded: net.loadedAt ? new Date(net.loadedAt).toISOString() : null, positions: net.positions.size, onMapNow: trainsIn(net, box).length, updates: net.updates.size, alerts: net.alerts.length,
    liveAt: net.rtAt ? new Date(net.rtAt).toISOString() : null, feedErrors: Object.fromEntries(Object.entries(net.feeds).filter(([, v]) => v)), error: net.error, liveError: net.rtError, rawSample: net.rawSample || null, positionAgesSec: [...net.positions.values()].map((p) => Math.round((Date.now() - p.ts) / 1000)).sort((a, b) => a - b).slice(0, 8), routes: [...net.routes.entries()].slice(0, 12).map(([id, r]) => ({ id, short: r.short, long: r.long, desc: r.desc })) });
  return net;
}
