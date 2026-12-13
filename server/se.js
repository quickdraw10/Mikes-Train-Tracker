// Sweden: Trafikverket's open API (data.trafikverket.se), key in Railway as TRAFIKVERKET_KEY.
// One endpoint takes a small XML query and answers in JSON. This first part is a probe: it asks
// for stations, departures, train positions and messages, trying the known schema versions, and
// reports the shape of what comes back. The key is never returned.

import { shape } from './nl.js';

const URL = 'https://api.trafikinfo.trafikverket.se/v2/data.json';
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

export async function trvQuery(objecttype, version, inner = '', { namespace, limit } = {}) {
  const key = process.env.TRAFIKVERKET_KEY;
  if (!key) throw new Error('No Trafikverket key yet (TRAFIKVERKET_KEY in Railway)');
  const body = `<REQUEST><LOGIN authenticationkey="${esc(key)}"/><QUERY objecttype="${objecttype}" schemaversion="${version}"${namespace ? ` namespace="${namespace}"` : ''}${limit ? ` limit="${limit}"` : ''}>${inner}</QUERY></REQUEST>`;
  const res = await fetch(URL, { method: 'POST', headers: { 'Content-Type': 'text/xml', Accept: 'application/json' }, body, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  const result = json && json.RESPONSE && json.RESPONSE.RESULT && json.RESPONSE.RESULT[0];
  return { status: res.status, result, raw: result ? null : json };
}

let cache = null;
export async function seProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString(), key: Boolean(process.env.TRAFIKVERKET_KEY), results: {} };
  const tryVersions = async (name, type, versions, inner, opts) => {
    for (const [v, ns] of versions) {
      try {
        const r = await trvQuery(type, v, inner, { ...opts, namespace: ns });
        const list = r.result && r.result[type];
        out.results[name] = { version: v, namespace: ns || null, status: r.status, count: Array.isArray(list) ? list.length : null, shape: shape(list || r.result || r.raw) };
        if (r.status === 200 && Array.isArray(list)) return list;
      } catch (e) { out.results[name] = { version: v, error: e.message }; return null; }
    }
    return null;
  };
  const now = new Date().toISOString();
  await tryVersions('stations', 'TrainStation', [['1.5', 'rail.infrastructure'], ['1.4', null]], '<FILTER><EQ name="LocationSignature" value="Cst"/></FILTER>', { limit: 2 });
  await tryVersions('departures', 'TrainAnnouncement', [['1.9', 'rail.trafficinfo'], ['1.8', 'rail.trafficinfo'], ['1.6', null]],
    `<FILTER><AND><EQ name="LocationSignature" value="Cst"/><EQ name="ActivityType" value="Avgang"/><GT name="AdvertisedTimeAtLocation" value="${now}"/></AND></FILTER>`, { limit: 3 });
  const pos = await tryVersions('positions', 'TrainPosition', [['1.1', 'järnväg.trafikinfo'], ['1.1', 'rail.trafficinfo'], ['1.0', 'järnväg.trafikinfo'], ['1.1', null]],
    `<FILTER><GT name="TimeStamp" value="${new Date(Date.now() - 5 * 60000).toISOString()}"/></FILTER>`, {});
  if (pos) {
    const ages = pos.map((p) => Math.round((Date.now() - Date.parse(p.TimeStamp)) / 1000)).filter(Number.isFinite).sort((a, b) => a - b);
    out.positionStats = { count: pos.length, ageSeconds: { min: ages[0], median: ages[Math.floor(ages.length / 2)], max: ages[ages.length - 1] },
      active: pos.filter((p) => p.Status && p.Status.Active).length, withSpeed: pos.filter((p) => p.Speed != null).length, examples: pos.slice(0, 3) };
  }
  await tryVersions('messages', 'TrainMessage', [['1.7', 'rail.trafficinfo'], ['1.7', null], ['1.5', null]], '<FILTER><EQ name="Deleted" value="false"/></FILTER>', { limit: 2 });
  await tryVersions('stationMessages', 'TrainStationMessage', [['1.0', 'rail.trafficinfo'], ['1.0', null]], '<FILTER><EQ name="Deleted" value="false"/></FILTER>', { limit: 2 });
  cache = { at: Date.now(), out };
  return out;
}

// ------------------------------------------------------------------ the Swedish layer
// Stations (TrainStation), boards and whole journeys (TrainAnnouncement: booked, Trafikverket's
// estimate, and the actual time once the train has been there), station messages, and positions
// (TrainPosition: from Trafikverket's train control system, or the train's own GPS where fitted,
// each with its own timestamp; only positions from the last 3 minutes are drawn).
// Codes: "SWE" + Trafikverket's location signature in capitals (SWECST = Stockholm C). Train ids:
// "se:<advertised train number>:<departure date>".

export const SE_CREDIT = 'Live from Trafikverket (Swedish Transport Administration), CC0';
const SE_TZ = 'Europe/Stockholm';
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: SE_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null);
const sinceMin = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 60000);
const seDate = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: SE_TZ });
const POS_FRESH = 3 * 60000;
// 'SWE' + signature: always 4+ characters, so never the same as a British three-letter code
export const seCode = (sig) => 'SWE' + String(sig).toUpperCase().replace(/Å/g, 'AA').replace(/Ä/g, 'AE').replace(/Ö/g, 'OE').replace(/[^A-Z0-9]/g, '');
const point = (wkt) => { const m = /POINT \(([-\d.]+) ([-\d.]+)\)/.exec(wkt || ''); return m ? { lon: +m[1], lat: +m[2] } : null; };

// Trafikverket's standard notices are Swedish; these are its common wordings
const SV_EN = { 'Inställt': 'Cancelled', 'Inställd': 'Cancelled', 'Prel. tid': 'Provisional time', 'Preliminär tid': 'Provisional time', 'Ny tid': 'New time', 'Spårändring': 'Platform change',
  'Buss ersätter': 'Replacement bus', 'Ersätts av buss': 'Replaced by bus', 'Kort tåg': 'Short train', 'Försenat': 'Delayed', 'Försenad': 'Delayed', 'Sen ankomst': 'Late arrival', 'Byte av tåg': 'Change of train',
  'Ändrad avgångstid': 'Changed departure time', 'Ankommer ej': 'Does not arrive', 'Avgår ej': 'Does not depart', 'Stannar ej': 'Does not stop', 'Extra stopp': 'Extra stop', 'Tidig avgång': 'Early departure',
  'Bussar ersätter': 'Replacement buses', 'Taxi ersätter': 'Replacement taxi', 'Ej servering': 'No catering', 'Ingen servering': 'No catering', 'Endast 2 kl': 'Standard class only', 'Byte av fordon': 'Change of vehicle',
  'Signalfel': 'Signal failure', 'Växelfel': 'Points failure', 'Spårfel': 'Track fault', 'Kontaktledningsfel': 'Overhead line fault', 'Fordonsfel': 'Train fault', 'Banarbete': 'Engineering work', 'Obehöriga i spårområdet': 'Unauthorised people on the track',
  'Olycka': 'Accident', 'Personal saknas': 'Staff shortage', 'Väntar på tåg': 'Waiting for a train', 'Hög belastning': 'Heavy traffic', 'Djur på spåret': 'Animals on the track', 'Plattformsbyte': 'Platform change' };
export const svEnglish = (t) => SV_EN[String(t || '').trim().replace(/\.$/, '')] || t;

export function createSweden() {
  return { stations: new Map(), bySig: new Map(), names: new Map(), positions: [], posAt: 0, boards: new Map(), journeys: new Map(), messages: [], msgAt: 0, error: null, posError: null, calls: 0 };
}
export function setSeStations(se, list) {
  se.stations = new Map(); se.bySig = new Map(); se.names = new Map();
  for (const s of list || []) {
    if (!s.LocationSignature) continue;
    se.names.set(s.LocationSignature, s.AdvertisedLocationName || s.OfficialLocationName || s.LocationSignature);
    const p = point(s.Geometry && s.Geometry.WGS84);
    if (!s.Advertised || !p || s.CountryCode !== 'SE') continue;
    const crs = seCode(s.LocationSignature);
    if (se.stations.has(crs)) continue;
    se.stations.set(crs, { crs, name: s.AdvertisedLocationName, lat: p.lat, lon: p.lon, country: 'se', sig: s.LocationSignature });
    se.bySig.set(s.LocationSignature, crs);
  }
  return se.stations.size;
}
export async function loadSeStations(se) {
  const r = await trvQuery('TrainStation', '1.5', '<FILTER><EQ name="Deleted" value="false"/></FILTER>', { namespace: 'rail.infrastructure' });
  se.calls++;
  if (r.status !== 200 || !r.result) throw new Error(`Trafikverket stations returned ${r.status}`);
  return setSeStations(se, r.result.TrainStation);
}

// ---- positions ----
export function applySePositions(se, list, now = Date.now()) {
  se.positions = (list || []).map((p) => ({ ...p, pt: point(p.Position && p.Position.WGS84), ts: Date.parse(p.TimeStamp) }))
    .filter((p) => p.pt && p.ts && now - p.ts <= POS_FRESH && !p.Deleted && (!p.Status || p.Status.Active !== false));
  se.posAt = now; se.posError = null;
}
export async function pollSePositions(se) {
  const r = await trvQuery('TrainPosition', '1.1', `<FILTER><GT name="TimeStamp" value="${new Date(Date.now() - POS_FRESH).toISOString()}"/></FILTER>`, { namespace: 'järnväg.trafikinfo' });
  se.calls++;
  if (r.status !== 200 || !r.result) throw new Error(`Trafikverket positions returned ${r.status}`);
  applySePositions(se, r.result.TrainPosition);
}
const trainIdOf = (p) => { const t = p.Train || {}; const date = (t.OperationalTrainDepartureDate || '').slice(0, 10); return `se:${t.AdvertisedTrainNumber || t.OperationalTrainNumber}:${date}`; };
// Delays for the trains on the map: each train's latest reported arrival or departure (the last hour)
export function applySeDelays(se, anns, now = Date.now()) {
  const m = new Map();
  for (const a of anns || []) {
    if (!a.TimeAtLocation || !a.AdvertisedTimeAtLocation || !a.AdvertisedTrainIdent) continue;
    const key = `se:${a.AdvertisedTrainIdent}:${String(a.ScheduledDepartureDateTime || '').slice(0, 10)}`;
    const at = Date.parse(a.TimeAtLocation);
    const prev = m.get(key);
    if (prev && prev.at >= at) continue;
    m.set(key, { at, delay: Math.round((at - Date.parse(a.AdvertisedTimeAtLocation)) / 60000) });
  }
  se.delays = m; se.delayAt = now;
}
export async function pollSeDelays(se) {
  const since = new Date(Date.now() - 60 * 60000).toISOString();
  const filter = `<FILTER><GT name="TimeAtLocation" value="${since}"/></FILTER>`;
  const inc = ['AdvertisedTrainIdent', 'ScheduledDepartureDateTime', 'AdvertisedTimeAtLocation', 'TimeAtLocation'].map((f) => `<INCLUDE>${f}</INCLUDE>`).join('');
  const r = await trvQuery('TrainAnnouncement', '1.9', filter + inc, { namespace: 'rail.trafficinfo', limit: 10000 });
  se.calls++;
  if (r.status !== 200 || !r.result) throw new Error(`Trafikverket delays returned ${r.status}`);
  applySeDelays(se, r.result.TrainAnnouncement);
}
const delayOf = (se, id, now) => { const d = se.delays && now - (se.delayAt || 0) < 5 * 60000 ? se.delays.get(id) : null; return d ? d.delay : null; };
const POS_NOTE = 'Position from Trafikverket: its train control system, or the train\'s own GPS where fitted.';
export function swedishTrainsIn(se, box, now = Date.now()) {
  if (!se.posAt || now - se.posAt > POS_FRESH) return [];
  return se.positions.filter((p) => now - p.ts <= POS_FRESH && p.pt.lat >= box.s && p.pt.lat <= box.n && p.pt.lon >= box.w && p.pt.lon <= box.e)
    .map((p) => ({ id: trainIdOf(p), code: `Train ${(p.Train || {}).AdvertisedTrainNumber || (p.Train || {}).OperationalTrainNumber}`, lat: p.pt.lat, lon: p.pt.lon, delay: delayOf(se, trainIdOf(p), now), cancelled: false, band: null,
      toc: null, tocCode: null, speed: p.Speed >= 0 ? p.Speed : null, heading: p.Bearing ?? null, ageSec: Math.round((now - p.ts) / 1000), country: 'se' }));
}

// ---- boards ----
const INCLUDES = ['AdvertisedTimeAtLocation', 'EstimatedTimeAtLocation', 'TimeAtLocation', 'AdvertisedTrainIdent', 'ScheduledDepartureDateTime', 'ToLocation', 'FromLocation', 'ViaToLocation',
  'TrackAtLocation', 'Canceled', 'Deviation', 'OtherInformation', 'ProductInformation', 'Operator', 'InformationOwner', 'ActivityType', 'LocationSignature', 'Advertised', 'EstimatedTimeIsPreliminary']
  .map((f) => `<INCLUDE>${f}</INCLUDE>`).join('');
const descs = (list) => (Array.isArray(list) ? list : []).map((x) => (typeof x === 'string' ? x : x && (x.Description || x.Text))).filter(Boolean);
const locs = (list) => (Array.isArray(list) ? list : []).slice().sort((a, b) => (a.Order ?? 0) - (b.Order ?? 0)).map((x) => (typeof x === 'string' ? x : x.LocationName)).filter(Boolean);
const STATION_MSG_WINDOW = 4 * 3600000;

export function boardFromTrv(se, code, type, anns, msgs = [], now = Date.now()) {
  const st = se.stations.get(code);
  const nameOf = (sig) => se.names.get(sig) || sig;
  const services = (anns || []).filter((a) => a.Advertised !== false).map((a) => {
    const actual = a.TimeAtLocation || null, est = a.EstimatedTimeAtLocation || null;
    const cancelled = Boolean(a.Canceled);
    const live = Boolean(actual || est);
    const t = actual || est;
    const late = live ? sinceMin(t, a.AdvertisedTimeAtLocation) : null;
    const date = (a.ScheduledDepartureDateTime || a.AdvertisedTimeAtLocation || '').slice(0, 10);
    const dev = descs(a.Deviation).map(svEnglish);
    const product = descs(a.ProductInformation)[0] || null;
    const ends = type === 'arr' ? locs(a.FromLocation) : locs(a.ToLocation);
    return {
      id: `se:${a.AdvertisedTrainIdent}:${date}`, headcode: `${product ? product + ' ' : ''}${a.AdvertisedTrainIdent}`, bus: dev.some((d) => /bus/i.test(d)) || /buss/i.test(product || ''),
      booked: clock(a.AdvertisedTimeAtLocation), expected: cancelled ? 'Cancelled' : !live ? null : late > 0 ? clock(t) : 'On time',
      delay: live ? late : null, cancelled, noLive: !live && !cancelled, departed: Boolean(actual) && type === 'dep',
      place: ends.length ? nameOf(ends[ends.length - 1]) : null, platform: a.TrackAtLocation || null, platformChanged: dev.includes('Platform change'),
      toc: a.Operator || a.InformationOwner || null, tocCode: null,
      calls: type === 'dep' ? locs(a.ViaToLocation).map((s) => ({ name: nameOf(s), time: null })).concat(ends.length ? [{ name: nameOf(ends[ends.length - 1]), time: null }] : []) : null,
      reason: [...dev.filter((d) => d !== 'Cancelled'), ...descs(a.OtherInformation)].join(' · ') || null, next: null, length: null, _t: Date.parse(a.AdvertisedTimeAtLocation)
    };
  }).sort((x, y) => x._t - y._t).map(({ _t, ...s }) => s);
  const messages = (msgs || []).filter((m) => !m.Deleted && m.FreeText && (!m.EndDateTime || Date.parse(m.EndDateTime) > now) && (!m.StartDateTime || Date.parse(m.StartDateTime) <= now + STATION_MSG_WINDOW))
    .map((m) => String(m.FreeText).replace(/[\u200b]/g, '').replace(/\s*\n\s*/g, ' ').trim()).filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 4);
  return { mode: 'live', source: 'trafikverket', crs: code, name: st ? st.name : code, type, services, messages, credit: SE_CREDIT + (messages.length ? ' · notices in Swedish' : ''), timeNote: 'Swedish time', window: 240 };
}
export async function seBoard(se, code, type = 'dep') {
  const st = se.stations.get(code);
  if (!st) return { error: 'Unknown Swedish station.' };
  const ck = code + '|' + type;
  const hit = se.boards.get(ck);
  if (hit && Date.now() - hit.at < 30000) return hit.board;
  const now = Date.now();
  const filter = `<FILTER><AND><EQ name="LocationSignature" value="${st.sig}"/><EQ name="ActivityType" value="${type === 'arr' ? 'Ankomst' : 'Avgang'}"/><EQ name="Advertised" value="true"/>`
    + `<GT name="AdvertisedTimeAtLocation" value="${new Date(now - 10 * 60000).toISOString()}"/><LT name="AdvertisedTimeAtLocation" value="${new Date(now + 4 * 3600000).toISOString()}"/></AND></FILTER>`;
  const [r, m] = await Promise.all([
    trvQuery('TrainAnnouncement', '1.9', filter + INCLUDES, { namespace: 'rail.trafficinfo', limit: 200 }),
    trvQuery('TrainStationMessage', '1.0', `<FILTER><AND><EQ name="LocationCode" value="${st.sig}"/><EQ name="Deleted" value="false"/></AND></FILTER>`, { namespace: 'rail.trafficinfo', limit: 20 }).catch(() => null)
  ]);
  se.calls += 2;
  if (r.status !== 200 || !r.result) return { error: `Trafikverket returned ${r.status}` };
  const board = boardFromTrv(se, code, type, r.result.TrainAnnouncement, m && m.result ? m.result.TrainStationMessage : [], now);
  se.boards.set(ck, { at: Date.now(), board });
  if (se.boards.size > 300) se.boards.delete(se.boards.keys().next().value);
  return board;
}

// ---- one train: every stop, with actual times where it has been ----
export function detailFromTrv(se, id, anns, now = Date.now()) {
  const nameOf = (sig) => se.names.get(sig) || sig;
  const byLoc = [];
  for (const a of (anns || []).slice().sort((x, y) => Date.parse(x.AdvertisedTimeAtLocation) - Date.parse(y.AdvertisedTimeAtLocation) || (x.ActivityType === 'Ankomst' ? -1 : 1))) {
    const last = byLoc[byLoc.length - 1];
    if (last && last.sig === a.LocationSignature && !last.dep && a.ActivityType === 'Avgang') { last.dep = a; continue; }
    byLoc.push({ sig: a.LocationSignature, arr: a.ActivityType === 'Ankomst' ? a : null, dep: a.ActivityType === 'Avgang' ? a : null });
  }
  const stops = byLoc.map((c, i) => {
    const main = i === 0 ? c.dep || c.arr : c.arr || c.dep;
    const actual = main.TimeAtLocation || null, est = main.EstimatedTimeAtLocation || null;
    const t = actual || est;
    return { name: nameOf(c.sig), crs: se.bySig.get(c.sig) || null, booked: clock(main.AdvertisedTimeAtLocation), actual: clock(actual), expected: actual ? null : clock(est),
      depBooked: c.arr && c.dep ? clock(c.dep.AdvertisedTimeAtLocation) : null, depActual: c.arr && c.dep ? clock(c.dep.TimeAtLocation) : null,
      state: (c.dep ? c.dep.TimeAtLocation : actual) ? 'passed' : 'due', pass: main.Advertised === false, platform: main.TrackAtLocation || null, cancelled: Boolean(main.Canceled),
      late: t ? sinceMin(t, main.AdvertisedTimeAtLocation) : null };
  });
  const passed = stops.filter((s) => s.state === 'passed');
  const lastP = passed[passed.length - 1] || null;
  const end = stops[stops.length - 1];
  const p = se.positions.find((x) => trainIdOf(x) === id && now - x.ts <= POS_FRESH);
  const any = (anns || [])[0] || {};
  const product = descs(any.ProductInformation)[0] || null;
  return {
    mode: 'live', source: 'trafikverket', natId: id, code: `${product ? product + ' ' : ''}${any.AdvertisedTrainIdent || id.split(':')[1]}`, operator: any.Operator || any.InformationOwner || null,
    origin: stops[0] ? stops[0].name : null, dest: end ? end.name : null, delay: lastP ? lastP.late : null, cancelled: stops.length > 0 && stops.every((s) => s.cancelled), matched: true,
    stops, next: stops.find((s) => s.state === 'due' && !s.pass && !s.cancelled) || null, terminated: Boolean(end && end.actual),
    last: lastP ? { name: lastP.name, event: lastP === end ? 'Arrived' : 'Passed', at: lastP.depActual || lastP.actual } : null,
    gps: p ? { lat: p.pt.lat, lon: p.pt.lon, speed: p.Speed >= 0 ? p.Speed : null } : null,
    liveNote: `Live from Trafikverket, Swedish time: actual times where the train has been, Trafikverket's estimate ahead.${p ? ` ${POS_NOTE} Last report ${Math.round((now - p.ts) / 1000)} s ago${p.Speed >= 0 ? `, ${p.Speed} km/h` : ''}.` : ' No position report in the last 3 minutes, so it isn\'t on the map.'}`,
    credit: SE_CREDIT
  };
}
export async function seTrain(se, id) {
  const [, num, date] = String(id).split(':');
  if (!/^\w{1,8}$/.test(num || '') || !/^\d{4}-\d\d-\d\d$/.test(date || '')) return { error: 'Unknown Swedish train.' };
  const hit = se.journeys.get(id);
  if (hit && Date.now() - hit.at < 30000) return hit.detail;
  const day0 = new Date(date + 'T00:00:00Z').getTime();
  const filter = `<FILTER><AND><EQ name="AdvertisedTrainIdent" value="${num}"/><GT name="AdvertisedTimeAtLocation" value="${new Date(day0 - 6 * 3600000).toISOString()}"/><LT name="AdvertisedTimeAtLocation" value="${new Date(day0 + 36 * 3600000).toISOString()}"/></AND></FILTER>`;
  const r = await trvQuery('TrainAnnouncement', '1.9', filter + INCLUDES, { namespace: 'rail.trafficinfo', limit: 400 });
  se.calls++;
  if (r.status !== 200 || !r.result) return { error: `Trafikverket returned ${r.status}` };
  // that day's run only (a train number repeats on other days)
  const anns = (r.result.TrainAnnouncement || []).filter((a) => !a.ScheduledDepartureDateTime || a.ScheduledDepartureDateTime.slice(0, 10) === date);
  if (!anns.length) return { error: 'Trafikverket has no details for this train.' };
  const detail = detailFromTrv(se, id, anns);
  se.journeys.set(id, { at: Date.now(), detail });
  if (se.journeys.size > 300) se.journeys.delete(se.journeys.keys().next().value);
  return detail;
}
