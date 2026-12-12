// Switzerland: opentransportdata.swiss. OJP 2.0 (Open Journey Planner: live boards, whole journeys),
// token in Railway as SWISS_OJP_KEY; Train Formation Service (coach layouts) as SWISS_FORMATION_KEY.
// Stations: the official Swiss service-point list (opentransportdata.swiss), trains only; if that
// can't be fetched, a bundled list of main stations (Trainline, ODbL).
// No positions: Switzerland doesn't publish measured train positions in its open data.
// The tokens are never returned by anything here.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OJP = 'https://api.opentransportdata.swiss/ojp20';
const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
export const CH_CREDIT = 'Live from opentransportdata.swiss (Swiss public transport)';
const CH_TZ = 'Europe/Zurich';

export async function ojp(inner) {
  const key = process.env.SWISS_OJP_KEY;
  if (!key) throw new Error('No Swiss OJP token yet (SWISS_OJP_KEY in Railway)');
  const now = new Date().toISOString();
  const body = `<?xml version="1.0" encoding="UTF-8"?><OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest><siri:ServiceRequestContext><siri:Language>en</siri:Language></siri:ServiceRequestContext><siri:RequestTimestamp>${now}</siri:RequestTimestamp><siri:RequestorRef>MikesTrainTracker</siri:RequestorRef>${inner.replace(/__NOW__/g, now)}</siri:ServiceRequest></OJPRequest></OJP>`;
  const res = await fetch(OJP, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/xml', Accept: 'application/xml' }, body, signal: AbortSignal.timeout(20000) });
  return { status: res.status, text: await res.text() };
}
export const stopEventXml = (ref, type = 'departure', n = 40, when = null) => `<OJPStopEventRequest><siri:RequestTimestamp>__NOW__</siri:RequestTimestamp><Location><PlaceRef><StopPlaceRef>${xmlEsc(ref)}</StopPlaceRef></PlaceRef><DepArrTime>${when || '__NOW__'}</DepArrTime></Location><Params><NumberOfResults>${n}</NumberOfResults><StopEventType>${type}</StopEventType><IncludePreviousCalls>${type === 'arrival'}</IncludePreviousCalls><IncludeOnwardCalls>${type !== 'arrival'}</IncludeOnwardCalls><UseRealtimeData>explanatory</UseRealtimeData></Params></OJPStopEventRequest>`;
export const tripInfoXml = (journeyRef, day) => `<OJPTripInfoRequest><siri:RequestTimestamp>__NOW__</siri:RequestTimestamp><JourneyRef>${xmlEsc(journeyRef)}</JourneyRef><OperatingDayRef>${xmlEsc(day)}</OperatingDayRef><Params><IncludeCalls>true</IncludeCalls><IncludeService>true</IncludeService></Params></OJPTripInfoRequest>`;

// ------------------------------------------------------------------ small XML readers
const reOf = (tag, g) => new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, g ? 'g' : '');
export const xAll = (x, tag) => [...String(x || '').matchAll(reOf(tag, true))].map((m) => m[1] ?? '');
export const xOne = (x, tag) => { const m = reOf(tag).exec(String(x || '')); return m ? m[1] ?? '' : null; };
const unent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
// a plain value, or the best <Text> inside (English if there is one)
export function xText(x, tag) {
  const v = tag ? xOne(x, tag) : x;
  if (v == null) return null;
  const texts = [...v.matchAll(/<(?:\w+:)?Text\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Text>/g)];
  const raw = texts.length ? (texts.find((t) => /lang="en/.test(t[1])) || texts[0])[2] : v.replace(/<[^>]+>/g, '');
  const out = unent(raw).trim();
  return out || null;
}
// siri text blocks (Summary, Description) come once per language
function langText(x, tag) {
  const list = [...String(x || '').matchAll(new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*)>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g'))];
  if (!list.length) return null;
  const best = list.find((t) => /lang="en/.test(t[1])) || list.find((t) => !/lang=/.test(t[1])) || list[0];
  return unent(best[2].replace(/<[^>]+>/g, '')).trim() || null;
}

// ------------------------------------------------------------------ state and stations
export function createSwitzerland() {
  return { stations: new Map(), boards: new Map(), rows: new Map(), trips: new Map(), calls: 0, error: null, stationSource: null, stationNote: null };
}
export const chCode = (num) => 'CH' + String(num);
export function setStations(ch, list, source) {
  ch.stations = new Map(list.map(([num, name, lat, lon]) => [chCode(num), { crs: chCode(num), name, lat, lon, country: 'ch', num: String(num) }]));
  ch.byName = new Map([...ch.stations.values()].map((x) => [x.name, x.crs]));
  ch.stationSource = source;
  return ch.stations.size;
}
export function loadBundledSwiss(ch, file) {
  const f = file || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'ch-stations.json');
  return setStations(ch, JSON.parse(fs.readFileSync(f, 'utf8')).stations, 'bundled');
}
const splitCsv = (line, d) => {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === d) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
};
// The official list has every Swiss stop; keep the ones trains call at, in Switzerland, with a location
export function stationsFromServicePoints(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const d = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
  const head = splitCsv(lines[0], d).map((h) => h.trim());
  const col = (...names) => { for (const n of names) { const i = head.findIndex((h) => h.toLowerCase() === n.toLowerCase()); if (i >= 0) return i; } return -1; };
  const iNum = col('number', 'didok', 'didokCode', 'uicCode'), iName = col('designationOfficial', 'designationofficial', 'name'),
    iLat = col('wgs84North', 'lat', 'latitude'), iLon = col('wgs84East', 'lon', 'longitude'), iMeans = col('meansOfTransport', 'meansoftransport'),
    iCountry = col('isoCountryCode', 'country'), iStop = col('stopPoint', 'isStopPoint');
  if (iNum < 0 || iName < 0 || iLat < 0 || iLon < 0 || iMeans < 0) throw new Error('Swiss station list has unexpected columns: ' + head.slice(0, 40).join(','));
  const out = new Map();
  for (let k = 1; k < lines.length; k++) {
    if (!lines[k]) continue;
    const c = splitCsv(lines[k], d);
    if (!/TRAIN|RACK_RAILWAY/.test(c[iMeans] || '')) continue;
    if (iCountry >= 0 && c[iCountry] && c[iCountry] !== 'CH') continue;
    if (iStop >= 0 && /^false$/i.test(c[iStop] || '')) continue;
    const num = String(c[iNum] || '').trim(), lat = Number(c[iLat]), lon = Number(c[iLon]);
    if (!/^85\d{5}$/.test(num) || !lat || !lon) continue;
    out.set(num, [num, c[iName].trim(), Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]);
  }
  return [...out.values()];
}
const LIST_URLS = () => [process.env.CH_STATIONS_URL, 'https://data.opentransportdata.swiss/en/dataset/service-points-actual-date/permalink',
  'https://data.opentransportdata.swiss/dataset/39e5f264-257a-4f3f-bccc-5322c37058c5/resource/18e4a62f-2422-431b-b0d1-e5b8323bbcd8/download/actual-date-swiss-service-point.csv'].filter(Boolean);
export async function loadSwissStations(ch) {
  const tried = [];
  for (const url of LIST_URLS()) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
      if (!res.ok) { tried.push(`${res.status}`); continue; }
      const buf = new Uint8Array(await res.arrayBuffer());
      let text;
      if (buf[0] === 0x50 && buf[1] === 0x4b) {
        const { unzipSync, strFromU8 } = await import('fflate');
        const files = unzipSync(buf, { filter: (f) => /\.csv$/i.test(f.name) });
        const name = Object.keys(files).find((n) => /swiss/i.test(n)) || Object.keys(files)[0];
        if (!name) { tried.push('zip without csv'); continue; }
        text = strFromU8(files[name]);
      } else text = new TextDecoder().decode(buf);
      if (/^\s*</.test(text)) { tried.push('web page, not a list'); continue; }
      const list = stationsFromServicePoints(text);
      if (list.length < 500) { tried.push(`only ${list.length} rows`); continue; }
      ch.stationNote = null;
      return setStations(ch, list, 'official');
    } catch (e) { tried.push(e.message.slice(0, 120)); }
  }
  ch.stationNote = 'Official list unavailable (' + tried.join('; ') + '), using main stations only';
  if (!ch.stations.size) loadBundledSwiss(ch);
  return ch.stations.size;
}

// ------------------------------------------------------------------ boards
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: CH_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null);
// Swiss boards count whole minutes late (36 seconds late is on time)
const lateMins = (est, tt) => (est && tt ? Math.trunc((Date.parse(est) - Date.parse(tt)) / 60000) : null);
const OCC = { manySeatsAvailable: 'plenty of seats', fewSeatsAvailable: 'few seats', standingRoomOnly: 'standing room only', full: 'full' };

function readCall(c) {
  const arr = xOne(c, 'ServiceArrival'), dep = xOne(c, 'ServiceDeparture');
  const occ = {};
  for (const o of xAll(c, 'ExpectedDepartureOccupancy')) occ[/first/i.test(xText(o, 'FareClass') || '') ? 1 : 2] = (xText(o, 'OccupancyLevel') || '').trim();
  return {
    ref: xText(c, 'StopPointRef'), name: xText(c, 'StopPointName'),
    plannedQuay: xText(c, 'PlannedQuay'), estimatedQuay: xText(c, 'EstimatedQuay'),
    arrTt: arr && xText(arr, 'TimetabledTime'), arrEst: arr && xText(arr, 'EstimatedTime'),
    depTt: dep && xText(dep, 'TimetabledTime'), depEst: dep && xText(dep, 'EstimatedTime'),
    notServiced: xText(c, 'NotServicedStop') === 'true', unplanned: xText(c, 'UnplannedStop') === 'true', occ
  };
}
function readService(s) {
  const mode = xOne(s, 'Mode') || '';
  const short = xText(xOne(s, 'ProductCategory'), 'ShortName') || xText(mode, 'ShortName') || '';
  const pub = xText(s, 'PublishedServiceName') || '';
  return {
    day: xText(s, 'OperatingDayRef'), journeyRef: xText(s, 'JourneyRef'), trainNumber: xText(s, 'TrainNumber'),
    ptMode: xText(mode, 'PtMode'), busSub: xText(mode, 'BusSubmode'), railSub: xText(mode, 'RailSubmode'),
    product: xText(xOne(s, 'ProductCategory'), 'Name'), line: pub && short && pub.startsWith(short) ? pub : `${short} ${pub}`.trim(),
    origin: xText(s, 'OriginText'), dest: xText(s, 'DestinationText'),
    cancelled: xText(s, 'Cancelled') === 'true', unplanned: xText(s, 'Unplanned') === 'true', deviation: xText(s, 'Deviation') === 'true',
    situations: xAll(s, 'SituationNumber').map((v) => unent(v).trim())
  };
}
export function situationsOf(xml) {
  const m = new Map();
  for (const p of xAll(xml, 'PtSituation')) {
    const num = xText(p, 'SituationNumber');
    if (!num) continue;
    const summary = langText(p, 'Summary'), desc = langText(p, 'Description');
    m.set(num, summary || desc);
  }
  return m;
}
const keep = (svc) => svc.ptMode === 'rail' || (svc.ptMode === 'bus' && /railReplacement/i.test(svc.busSub || ''));
const occText = (occ) => { const a = OCC[occ[1]], b = OCC[occ[2]]; return a || b ? (a === b ? `Expected: ${a}` : [a && `1st class ${a}`, b && `2nd class ${b}`].filter(Boolean).join(', ')) : null; };
export const chId = (day, ref) => `ch:${day}:${ref}`;

export function boardFromOjp(ch, code, type, xmls, now = Date.now()) {
  const st = ch.stations.get(code);
  const sits = new Map();
  for (const x of xmls) for (const [k, v] of situationsOf(x)) sits.set(k, v);
  const seen = new Set();
  const services = [];
  for (const x of xmls) for (const r of xAll(x, 'StopEventResult')) {
    const svc = readService(xOne(r, 'Service') || '');
    if (!keep(svc)) continue;
    const here = readCall(xOne(xOne(r, 'ThisCall') || '', 'CallAtStop') || '');
    const tt = type === 'arr' ? here.arrTt : here.depTt, est = type === 'arr' ? here.arrEst : here.depEst;
    if (!tt) continue;
    const id = chId(svc.day, svc.journeyRef);
    if (seen.has(id + tt)) continue;
    seen.add(id + tt);
    const cancelled = svc.cancelled || here.notServiced;
    const live = Boolean(est);
    const late = live ? lateMins(est, tt) : null;
    const onward = xAll(r, 'OnwardCall').map((c) => readCall(xOne(c, 'CallAtStop') || ''));
    const reasons = svc.situations.map((n) => sits.get(n)).filter(Boolean);
    const row = {
      id, headcode: svc.line || svc.trainNumber || '', bus: svc.ptMode === 'bus',
      booked: clock(tt), expected: cancelled ? 'Cancelled' : !live ? null : late > 0 ? clock(est) : 'On time',
      delay: live ? late : null, cancelled, noLive: !live && !cancelled, departed: false,
      place: type === 'arr' ? svc.origin : svc.dest,
      platform: here.estimatedQuay || here.plannedQuay || null, platformChanged: Boolean(here.estimatedQuay && here.plannedQuay && here.estimatedQuay !== here.plannedQuay),
      toc: null, tocCode: null,
      calls: type === 'dep' ? onward.filter((c) => !c.notServiced).map((c) => ({ name: c.name, time: clock(c.arrTt) })) : null,
      reason: [...new Set([...(svc.unplanned ? ['Extra train'] : []), ...reasons])].join(' · ') || null, next: null, length: null
    };
    services.push(row);
    ch.rows.set(id, { at: now, row, station: st ? st.name : code, type, svc, occ: occText(here.occ) });
  }
  if (ch.rows.size > 5000) for (const [k, v] of ch.rows) if (now - v.at > 3 * 3600000) ch.rows.delete(k);
  const all = [...sits.values()].filter(Boolean);
  return { mode: 'live', source: 'ojp', crs: code, name: st ? st.name : code, type, services, messages: [...new Set(all)].slice(0, 3), credit: CH_CREDIT, timeNote: 'Swiss time', window: 120 };
}
const ojpError = (r) => (r.status === 429 ? 'The Swiss data service is busy (request limit). Try again in a moment.' : `The Swiss data service returned ${r.status}: ${xText(r.text, 'ErrorText') || r.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);

// Asks for the next trains, then again from where that left off, until it reaches 2 hours ahead
export async function chBoard(ch, code, type = 'dep') {
  const st = ch.stations.get(code);
  if (!st) return { error: 'Unknown Swiss station.' };
  const ck = code + '|' + type;
  const hit = ch.boards.get(ck);
  if (hit && Date.now() - hit.at < 60000) return hit.board;
  const now = Date.now(), until = now + 2 * 3600000;
  const xmls = [];
  let when = null;
  for (let i = 0; i < 3; i++) {
    const r = await ojp(stopEventXml(st.num, type === 'arr' ? 'arrival' : 'departure', 60, when));
    ch.calls++;
    if (r.status !== 200) { if (!xmls.length) return { error: ojpError(r) }; break; }
    if (/<(?:\w+:)?ErrorCondition/.test(r.text) && !/<(?:\w+:)?StopEventResult/.test(r.text)) { if (!xmls.length) return { error: 'The Swiss data service: ' + (xText(r.text, 'Description') || xText(r.text, 'ErrorText') || 'no trains found') }; break; }
    xmls.push(r.text);
    const times = xAll(r.text, 'ThisCall').map((t) => xText(xOne(t, type === 'arr' ? 'ServiceArrival' : 'ServiceDeparture') || '', 'TimetabledTime')).filter(Boolean).map(Date.parse);
    const last = Math.max(...times);
    if (!times.length || last >= until) break;
    when = new Date(last).toISOString();
  }
  const board = boardFromOjp(ch, code, type, xmls, now);
  ch.boards.set(ck, { at: Date.now(), board });
  if (ch.boards.size > 300) ch.boards.delete(ch.boards.keys().next().value);
  return board;
}

// ------------------------------------------------------------------ a train's whole journey
export function detailFromOjp(ch, id, xml, now = Date.now()) {
  const res = xOne(xml, 'TripInfoResult');
  if (!res) return null;
  const svc = readService(xOne(res, 'Service') || '');
  const sits = situationsOf(xml);
  const prev = xAll(res, 'PreviousCall').map((c) => ({ ...readCall(c), done: true }));
  const next = xAll(res, 'OnwardCall').map((c) => ({ ...readCall(c), done: false }));
  const calls = [...prev, ...next];
  const stops = calls.map((c, i) => {
    const first = i === 0;
    const tt = first ? c.depTt || c.arrTt : c.arrTt || c.depTt;
    const est = first ? c.depEst || c.arrEst : c.arrEst || c.depEst;
    // where the train has already been, SBB's live time is what happened; ahead, it is a forecast
    const late = est ? lateMins(est, tt) : null;
    return {
      name: c.name, crs: null, booked: clock(tt), actual: c.done && est ? clock(est) : null, expected: !c.done && est ? clock(est) : null,
      depBooked: !first && c.arrTt && c.depTt ? clock(c.depTt) : null, depActual: c.done && !first && c.arrTt && c.depEst ? clock(c.depEst) : null,
      state: c.done ? 'passed' : 'due', pass: false, platform: c.estimatedQuay || c.plannedQuay || null, cancelled: c.notServiced || svc.cancelled,
      late, noLive: !est
    };
  });
  for (const s of stops) s.crs = (ch.byName && ch.byName.get(s.name)) || null;
  const passed = stops.filter((s) => s.state === 'passed');
  const lastP = passed[passed.length - 1] || null, end = stops[stops.length - 1];
  const h = ch.rows.get(id);
  const reasons = svc.situations.map((n) => sits.get(n)).filter(Boolean);
  return {
    mode: 'live', source: 'ojp', natId: id, code: `${svc.line || ''}${svc.trainNumber ? ` (train ${svc.trainNumber})` : ''}`.trim(), operator: null,
    origin: stops[0] ? stops[0].name : svc.origin, dest: end ? end.name : svc.dest, delay: lastP ? lastP.late : null, cancelled: svc.cancelled, matched: true,
    stops, next: stops.find((s) => s.state === 'due' && !s.cancelled) || null, terminated: Boolean(end && end.state === 'passed'),
    last: lastP ? { name: lastP.name, event: lastP === end ? 'Arrived' : 'Left', at: lastP.depActual || lastP.actual } : null,
    delayReason: reasons.join(' · ') || null,
    liveNote: `Live from the Swiss journey planner (OJP), Swiss time: the latest times where the train has been, the live forecast ahead. Swiss boards count whole minutes, so under a minute late shows as on time.${h && h.occ ? ` Seats at ${h.station}: ${h.occ}.` : ''} Switzerland doesn't publish train positions, so Swiss trains aren't on the map.`,
    credit: CH_CREDIT
  };
}
export async function chTrain(ch, id) {
  const m = /^ch:(\d{4}-\d{2}-\d{2}):(.+)$/.exec(id);
  if (!m) return { error: 'Unknown Swiss train.' };
  const hit = ch.trips.get(id);
  if (hit && Date.now() - hit.at < 30000) return hit.d;
  const r = await ojp(tripInfoXml(m[2], m[1]));
  ch.calls++;
  if (r.status !== 200) return { error: ojpError(r) };
  const d = detailFromOjp(ch, id, r.text);
  if (!d) return { error: 'The Swiss data service has no details for this train right now.' };
  ch.trips.set(id, { at: Date.now(), d });
  if (ch.trips.size > 300) ch.trips.delete(ch.trips.keys().next().value);
  return d;
}

// ------------------------------------------------------------------ probe
let cache = null;
export async function chProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString(), ojpKey: Boolean(process.env.SWISS_OJP_KEY), formationKey: Boolean(process.env.SWISS_FORMATION_KEY), results: {} };
  try {
    const r = await ojp(stopEventXml('8507000', 'departure', 3));
    const t = r.text.replace(/>\s+</g, '><');
    const i = t.indexOf('<StopEventResult>');
    out.results.boardStopPlace = { status: r.status, xml: i >= 0 ? t.slice(i, i + 4000) : t.slice(0, 3000), situations: t.includes('PtSituation') ? t.slice(t.indexOf('<PtSituation') - 0, t.indexOf('<PtSituation') + 2500) : null };
    const ref = xText(t, 'JourneyRef'), day = xText(t, 'OperatingDayRef');
    if (ref) { const q = await ojp(tripInfoXml(ref, day)); out.results.tripInfo = { status: q.status, xml: q.text.replace(/>\s+</g, '><').slice(0, 3000) }; }
  } catch (e) { out.results.boardStopPlace = { error: e.message }; }
  const fkey = process.env.SWISS_FORMATION_KEY;
  if (fkey) {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: CH_TZ });
    for (const [n, p] of [['f1', `/formation/v1/formations_stop_based?evu=SBBP&operationDate=${day}&trainNumber=1`]]) {
      try {
        const res = await fetch('https://api.opentransportdata.swiss' + p, { headers: { Authorization: 'Bearer ' + fkey, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        out.results[n] = { path: p, status: res.status, body: (await res.text()).slice(0, 1500) };
      } catch (e) { out.results[n] = { path: p, error: e.message }; }
    }
  }
  cache = { at: Date.now(), out };
  return out;
}
