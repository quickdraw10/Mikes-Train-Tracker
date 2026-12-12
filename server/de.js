// Germany: Deutsche Bahn's OpenBoards (live departure/arrival boards) and OpenStation (stations),
// from the DB API Marketplace, free plans. Keys in Railway as DB_CLIENT_ID and DB_API_KEY.
// This first part is a probe: it calls DB's services and reports the shape of each reply
// (field names and one trimmed example). The keys are never returned.

import { shape } from './nl.js';

const BASE = 'https://apis.deutschebahn.com/db-api-marketplace/apis';

export async function dbFetch(path, { method = 'GET', body } = {}) {
  const id = process.env.DB_CLIENT_ID, key = process.env.DB_API_KEY;
  if (!id || !key) throw new Error('No DB keys yet (DB_CLIENT_ID and DB_API_KEY in Railway)');
  const res = await fetch(BASE + path, {
    method, headers: { 'DB-Client-Id': id, 'DB-Api-Key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  return { status: res.status, body: json };
}

let cache = null;
export async function deProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString(), keys: Boolean(process.env.DB_CLIENT_ID && process.env.DB_API_KEY), results: {} };
  const tryOne = async (name, path, opts) => {
    try { const r = await dbFetch(path, opts); out.results[name] = { path, status: r.status, shape: shape(r.body) }; return r; }
    catch (e) { out.results[name] = { path, error: e.message }; return null; }
  };
  const timeStart = new Date().toISOString();
  const body = { stopPlaceOrStation: { evaNumbers: ['8000105'] }, timeWindow: { timeStart }, maxViaStops: 30, maxEntriesPerTransportType: 50, languages: ['eng'] };
  await tryOne('departures', '/open-boards/v1/departures', { method: 'POST', body });
  await tryOne('arrivals', '/open-boards/v1/arrivals', { method: 'POST', body });
  for (const [n, b] of [['back10', { ...body, timeWindow: { timeStart: new Date(Date.now() - 600000).toISOString(), timeEnd: new Date(Date.now() + 4 * 3600000).toISOString() } }],
    ['entries120', { ...body, maxEntriesPerTransportType: 120 }], ['via40', { ...body, maxViaStops: 40 }], ['twoLangs', { ...body, languages: ['eng', 'deu'] }]]) {
    try { const r = await dbFetch('/open-boards/v1/departures', { method: 'POST', body: b }); out.results[n] = { status: r.status, body: r.status === 200 ? 'ok' : r.body }; } catch (e) { out.results[n] = { error: e.message }; }
  }
  const d4 = await tryOne('departures4h', '/open-boards/v1/departures', { method: 'POST', body: { ...body, timeWindow: { timeStart, timeEnd: new Date(Date.now() + 4 * 3600000).toISOString() } } });
  // one whole departure (long text trimmed), the top-level keys, and the spread of time types
  if (d4 && d4.body && typeof d4.body === 'object') {
    const deps = d4.body.departures || [];
    out.topKeys = Object.keys(d4.body);
    out.timeTypes = deps.reduce((m, x) => { m[x.timeType] = (m[x.timeType] || 0) + 1; return m; }, {});
    out.firstLong = JSON.parse(JSON.stringify(deps.find((x) => x.transport && /ICE|IC/.test(x.transport.category || '')) || deps[0] || null, (k, v) => (typeof v === 'string' && v.length > 120 ? v.slice(0, 120) + '…' : v)));
    out.otherTop = Object.fromEntries(Object.entries(d4.body).filter(([k]) => k !== 'departures' && k !== 'administrations').map(([k, v]) => [k, shape(v)]));
  }
  for (const [n, p] of [['st1', '/open-station/v1/stop-places?limit=2'], ['st2', '/open-station/v1/stations?limit=2'], ['st3', '/open-station/v1/stop-places/8000105'],
    ['st4', '/open-station/v1/stop-places/by-name/Frankfurt?limit=2'], ['st5', '/open-station/v1/stations/by-name/Frankfurt?limit=2'], ['st6', '/open-station/v1/stop-places/by-position?latitude=50.107&longitude=8.663&radius=500']]) await tryOne(n, p);
  cache = { at: Date.now(), out };
  return out;
}

// ------------------------------------------------------------------ the German layer
// Boards only: DB's free plans give live boards (OpenBoards) but not train positions or whole
// journeys (those are paid RIS APIs). A German train's page shows what the board knows: its times
// at that station, platform, the stations it runs via, and DB's messages.
// Stations: Trainline's open station list (ODbL) for names, locations and DB's station numbers.
// Codes: "DE" + DB's EVA number (DE8000105 = Frankfurt (Main) Hbf). Train ids: "de:<journey id>".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DE_CREDIT = 'Live from Deutsche Bahn (OpenBoards)';
const DE_TZ = 'Europe/Berlin';
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: DE_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null);
const minsBetween = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 60000);

// DB's delay causes and train notices come in German only; these are DB's standard wordings
const DE_EN = {
  'Bauarbeiten': 'Construction work', 'Verspätung eines vorausfahrenden Zuges': 'Delay of a train ahead', 'Verspätung aus vorheriger Fahrt': 'Delay from its previous journey',
  'Warten auf Fahrgäste aus einem anderen Zug': 'Waiting for passengers from another train', 'Warten auf einen entgegenkommenden Zug': 'Waiting for an oncoming train',
  'Warten auf verspätete Zugteile': 'Waiting for late-running parts of the train', 'Vorfahrt eines anderen Zuges': 'Another train given priority', 'Verzögerungen im Betriebsablauf': 'Operational delays',
  'Technische Störung am Zug': 'Technical fault on the train', 'Reparatur am Zug': 'Repair on the train', 'Technische Störung an einem anderen Zug': 'Technical fault on another train',
  'Störung an der Weiche': 'Points failure', 'Reparatur an der Weiche': 'Points repair', 'Signalstörung': 'Signal failure', 'Störung am Signal': 'Signal failure', 'Stellwerksstörung': 'Signal box fault',
  'Technische Störung am Stellwerk': 'Signal box fault', 'Störung an der Oberleitung': 'Overhead line fault', 'Reparatur an der Oberleitung': 'Overhead line repair', 'Störung am Bahnübergang': 'Level crossing fault',
  'Reparatur am Gleis': 'Track repair', 'Reparatur an einer Brücke': 'Bridge repair', 'Streckensperrung': 'Line closed', 'Polizeieinsatz': 'Police operation', 'Polizeiliche Ermittlung': 'Police investigation',
  'Feuerwehreinsatz an der Strecke': 'Fire brigade on the line', 'Notarzteinsatz am Gleis': 'Emergency doctor on the track', 'Notarzteinsatz am Zug': 'Medical emergency on the train', 'Personen im Gleis': 'People on the track',
  'Personen auf der Strecke': 'People on the line', 'Unwetter': 'Severe weather', 'Witterungsbedingte Störung': 'Weather-related disruption', 'Sturm': 'Storm', 'Hitze': 'Heat', 'Schnee und Eis': 'Snow and ice',
  'Kurzfristiger Personalausfall': 'Short-notice staff shortage', 'Hohes Fahrgastaufkommen': 'High passenger numbers', 'Erhöhtes Fahrgastaufkommen': 'High passenger numbers', 'Beschädigung am Zug': 'Damage to the train',
  'Fahrzeuge fehlen': 'Coaches missing', 'Ein Wagen fehlt': 'One coach missing', 'Ein Zugteil fehlt': 'Part of the train missing', 'Andere Reihenfolge der Wagen': 'Coaches in a different order',
  'Umgekehrte Wagenreihung': 'Coaches in reverse order', 'Fahrradmitnahme begrenzt möglich': 'Limited space for bikes', 'Fahrradmitnahme reservierungspflichtig': 'Bike reservation required',
  'Halt entfällt': 'Stop cancelled', 'Zusätzlicher Halt': 'Extra stop', 'Fahrt fällt aus': 'Cancelled', 'Ersatzverkehr': 'Replacement transport', 'Schienenersatzverkehr': 'Rail replacement service',
  'Reparatur an einer Weiche': 'Points repair', 'Störung an einer Weiche': 'Points failure', 'Reparatur an einem Signal': 'Signal repair', 'Störung an einem Signal': 'Signal failure',
  'Störung am Stellwerk': 'Signal box fault', 'Reparatur an der Strecke': 'Track repair', 'Technische Störung an der Strecke': 'Technical fault on the line', 'Störung an einem Bahnübergang': 'Level crossing fault',
  'Reparatur an einem Bahnübergang': 'Level crossing repair', 'Unfall an einem Bahnübergang': 'Accident at a level crossing', 'Reparatur an einem anderen Zug': 'Repair on another train',
  'Warten auf Anschlussreisende': 'Waiting for connecting passengers', 'Warten auf Anschluss': 'Waiting for a connection', 'Verspätung im Ausland': 'Delay abroad',
  'Unbefugte Personen auf der Strecke': 'Unauthorised people on the line', 'Tiere auf der Strecke': 'Animals on the line', 'Bäume auf der Strecke': 'Trees on the line',
  'Umgestürzter Baum auf der Strecke': 'Fallen tree on the line', 'Gegenstände auf der Strecke': 'Objects on the line', 'Vandalismus': 'Vandalism', 'Behördliche Maßnahme': 'Action by the authorities',
  'Bombenentschärfung': 'Bomb disposal', 'Ärztliche Versorgung eines Fahrgastes': 'Medical help for a passenger', 'Betätigen der Notbremse': 'Emergency brake pulled', 'Beschädigung einer Brücke': 'Bridge damage',
  'Universaltoilette fehlt': 'Accessible toilet missing', 'Toilette gestört': 'Toilet out of order', 'WC gestört': 'Toilet out of order', 'Klimaanlage ausgefallen': 'Air conditioning not working',
  'Bordrestaurant fehlt': 'Restaurant car missing', 'Bordbistro fehlt': 'Bistro missing', 'Fahrradmitnahme nicht möglich': 'No bikes', 'Abweichende Wagenreihung': 'Coaches in a different order',
  'Zug verkehrt in umgekehrter Wagenreihung': 'Coaches in reverse order', 'Reservierungsanzeige gestört': 'Seat reservation displays not working',
  'Bordrestaurant': 'Restaurant car', 'Bordbistro': 'Bistro', 'Kein Bordrestaurant': 'No restaurant car', 'Kein Bordbistro': 'No bistro', 'Reservierung nicht möglich': 'No reservations', 'Ohne Reservierungsanzeige': 'Seat reservation displays not working'
};
// "Heute: 1. Klasse vorne" style notices: which part of the train is where today
const PART = { '1. Klasse': 'first class', '2. Klasse': 'second class', Mehrzweckabteil: 'multi-purpose area', Fahrradabteil: 'bike area', Ruhebereich: 'quiet zone', Familienbereich: 'family area', Bordrestaurant: 'restaurant car', Bordbistro: 'bistro', Kleinkindabteil: 'small children area' };
const WHERE = { vorne: 'at the front', hinten: 'at the rear', 'in der Mitte': 'in the middle' };
export const deEnglish = (t) => {
  const s = String(t || '').trim().replace(/\.$/, '');
  if (DE_EN[s]) return DE_EN[s];
  const m = /^Heute: (.+?) (vorne|hinten|in der Mitte)$/.exec(s);
  if (m && PART[m[1]]) return `Today: ${PART[m[1]]} ${WHERE[m[2]]}`;
  return t;
};

export function createGermany() {
  return { stations: new Map(), boards: new Map(), rows: new Map(), calls: 0, error: null };
}
export function loadGermanStations(de, file) {
  const f = file || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'de-stations.json');
  const { stations } = JSON.parse(fs.readFileSync(f, 'utf8'));
  de.stations = new Map(stations.map(([eva, name, lat, lon]) => ['DE' + eva, { crs: 'DE' + eva, name, lat, lon, country: 'de', eva }]));
  return de.stations.size;
}

const pick = (descs, prefer = ['eng', 'deu']) => { const d = (descs || []).slice().sort((a, b) => prefer.indexOf(a.language) - prefer.indexOf(b.language))[0]; return d ? d.textShort || d.text || d.name || null : null; };

export function boardFromDb(de, code, type, body, now = Date.now()) {
  const st = de.stations.get(code);
  const names = new Map(((body && body.stopPlaces) || []).map((s) => [s.evaNumber, pick(s.localizedNames, ['deu', 'eng'])]).filter(([, n]) => n));
  // the station list's names read better ("Frankfurt (Main) Hbf"); DB's own as a fallback
  const nameOf = (eva) => (de.stations.get('DE' + eva) || {}).name || names.get(eva) || null;
  const admin = new Map(((body && body.administrations) || []).map((a) => [a.administrationId, a.operatorName]));
  // message number -> { kind, text }
  const msgs = new Map();
  const m = (body && body.messages) || {};
  for (const [kind, list] of Object.entries(m)) for (const x of list || []) if (x && x.messageID != null) msgs.set(x.messageID, { kind, text: pick(x.descriptions) });
  const rows = (body && (type === 'arr' ? body.arrivals : body.departures)) || [];
  const services = rows.map((x) => {
    const tr = x.transport || {}, ji = x.journeyInfo || {};
    const live = x.timeType === 'PREVIEW' || x.timeType === 'REAL';
    const cancelled = Boolean(x.cancelled || x.canceled);
    const late = live && x.time && x.timeSchedule ? minsBetween(x.time, x.timeSchedule) : null;
    const endEva = type === 'arr' ? (ji.origin || {}).evaNumber : ((ji.differingDestination || {}).evaNumber || (ji.destination || {}).evaNumber);
    const mine = (x.messages || []).map((id) => msgs.get(id)).filter(Boolean);
    const reasons = mine.filter((y) => y.kind === 'risCauseCodes' || y.kind === 'risQualityDeviations').map((y) => deEnglish(y.text)).filter(Boolean);
    const notes = mine.filter((y) => y.kind === 'notes' || y.kind === 'attributes' && /^Heute:/.test(y.text || '')).map((y) => deEnglish(y.text)).filter(Boolean);
    const id = `de:${x.journeyId}`;
    const row = {
      id, headcode: tr.journeyDescription || `${tr.category || ''} ${tr.journeyNumber || ''}`.trim(), bus: /BUS/.test(tr.type || ''),
      booked: clock(x.timeSchedule), expected: cancelled ? 'Cancelled' : !live ? null : late > 0 ? clock(x.time) : 'On time',
      delay: live ? late : null, cancelled, noLive: !live && !cancelled, departed: x.timeType === 'REAL' && type === 'dep',
      place: nameOf(endEva), platform: (x.platform && x.platform.name) || (x.platformSchedule && x.platformSchedule.name) || null,
      platformChanged: Boolean(x.platform && x.platformSchedule && x.platform.name !== x.platformSchedule.name),
      toc: admin.get(tr.administrationId) || null, tocCode: null,
      calls: type === 'dep' ? (tr.via || []).map((v) => ({ name: nameOf(v.evaNumber), time: null })).filter((c) => c.name).concat(endEva ? [{ name: nameOf(endEva), time: null }] : []) : null,
      reason: [...reasons, ...notes].join(' · ') || null, next: null, length: null
    };
    // keep enough to open the train's page from this board
    de.rows.set(id, { at: now, row, code, station: st ? st.name : code, type, origin: nameOf((ji.origin || {}).evaNumber), dest: nameOf(((ji.differingDestination || {}).evaNumber || (ji.destination || {}).evaNumber)), timeType: x.timeType, time: x.time, timeSchedule: x.timeSchedule });
    return row;
  }).filter((s) => s.booked);
  if (de.rows.size > 5000) for (const [k, v] of de.rows) if (now - v.at > 2 * 3600000) de.rows.delete(k);
  const notices = [...new Set(((m.notes) || []).map((x) => pick(x.descriptions)).filter(Boolean))].slice(0, 4);
  return { mode: 'live', source: 'db', crs: code, name: st ? st.name : code, type, services, messages: notices, credit: DE_CREDIT, timeNote: 'German time', window: 240 };
}
// what to ask DB for: from 10 minutes ago to 4 hours ahead, with every via station (settings in env for tuning)
export const deRequest = (eva, now = Date.now()) => ({
  stopPlaceOrStation: { evaNumbers: [eva] },
  timeWindow: { timeStart: new Date(now - Number(process.env.DB_BACK_MIN ?? 10) * 60000).toISOString(), timeEnd: new Date(now + 4 * 3600000).toISOString() },
  maxViaStops: Number(process.env.DB_MAX_VIA ?? 30), maxEntriesPerTransportType: Number(process.env.DB_MAX_ENTRIES ?? 50), languages: ['eng']
});
export async function deBoard(de, code, type = 'dep') {
  const st = de.stations.get(code);
  if (!st) return { error: 'Unknown German station.' };
  const ck = code + '|' + type;
  const hit = de.boards.get(ck);
  if (hit && Date.now() - hit.at < 60000) return hit.board;
  const now = Date.now();
  const r = await dbFetch(`/open-boards/v1/${type === 'arr' ? 'arrivals' : 'departures'}`, { method: 'POST', body: deRequest(st.eva, now) });
  de.calls++;
  if (r.status !== 200) return { error: r.status === 429 ? 'Deutsche Bahn is busy (request limit). Try again in a moment.' : `Deutsche Bahn returned ${r.status}${r.body && typeof r.body === 'object' ? ': ' + JSON.stringify(r.body).slice(0, 200) : ''}` };
  const board = boardFromDb(de, code, type, r.body, now);
  de.boards.set(ck, { at: Date.now(), board });
  if (de.boards.size > 300) de.boards.delete(de.boards.keys().next().value);
  return board;
}
// A German train's page: what the board showed (DB's free plan has no whole-journey data)
export function deTrain(de, id) {
  const h = de.rows.get(id);
  if (!h) return { error: 'Open German trains from a station board: Deutsche Bahn\'s free data has no journey look-up.' };
  const r = h.row;
  // link stops to the station list by name (DB writes them a little differently: spaces, brackets)
  const key = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
  if (!de.byKey || de.byKey.size !== de.stations.size) { de.byKey = new Map(); for (const st of de.stations.values()) if (!de.byKey.has(key(st.name))) de.byKey.set(key(st.name), st.crs); }
  const crsOf = (n) => de.byKey.get(key(n)) || null;
  const here = { name: h.station, crs: h.code || crsOf(h.station), booked: r.booked, actual: h.timeType === 'REAL' ? clock(h.time) : null, expected: h.timeType === 'PREVIEW' ? clock(h.time) : null,
    state: h.timeType === 'REAL' ? 'passed' : 'due', pass: false, platform: r.platform, cancelled: r.cancelled, late: r.delay };
  const stops = h.type === 'dep'
    ? [here, ...(r.calls || []).map((c) => ({ name: c.name, crs: crsOf(c.name), booked: null, actual: null, expected: null, state: 'due', pass: false, platform: null, cancelled: false, late: null }))]
    : [{ name: h.origin, crs: crsOf(h.origin), booked: null, actual: null, expected: null, state: 'passed', pass: false, platform: null, cancelled: false, late: null }, here];
  return { mode: 'live', source: 'db', natId: id, code: r.headcode, operator: r.toc, origin: h.origin, dest: h.dest, delay: r.delay, cancelled: r.cancelled, matched: true,
    stops, next: null, terminated: false, last: null, delayReason: r.reason,
    liveNote: `From ${h.station}'s live board (Deutsche Bahn), German time. Deutsche Bahn's free data gives this train's time at ${h.station} and the stations it runs via, but not its times further along or where it is now.`,
    credit: DE_CREDIT };
}
