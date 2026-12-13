// Norway: Entur, the national journey planner (NLOD licence, no key; requests identify the app with
// the ET-Client-Name header). Boards and whole journeys from the Journey Planner (live from Bane NOR
// and the train companies), stations from the rail lines, positions from Entur's vehicle service
// where trains report them. Station codes: "NOR" + the stop place number (NOR337 = Oslo S).
// Train ids: "no:<date>:<service journey id>". Norwegian time.

const JP = 'https://api.entur.io/journey-planner/v3/graphql';
const VEH = 'https://api.entur.io/realtime/v2/vehicles/graphql';
const CLIENT = 'mikestraintracker-app';
const TZ = 'Europe/Oslo';
export const NO_CREDIT = 'Entur (Norwegian national journey planner), NLOD';

export async function gql(url, query, variables = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'ET-Client-Name': CLIENT, Accept: 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch { throw new Error(`Entur returned ${res.status}: ${text.slice(0, 160)}`); }
  if (!res.ok || (j.errors && !j.data)) throw new Error(`Entur returned ${res.status}: ${(j.errors || []).map((e) => e.message).join('; ').slice(0, 200)}`);
  return j.data;
}

export const noCode = (nsrId) => 'NOR' + String(nsrId).replace(/^NSR:StopPlace:/, '');
export const nsrOf = (code) => 'NSR:StopPlace:' + String(code).slice(3);
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null);
const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
const lateMins = (exp, aim) => (exp && aim ? Math.round((Date.parse(exp) - Date.parse(aim)) / 60000) : null);
// "Skien stasjon" -> "Skien"; "VY" -> "Vy"
export const nm = (n) => (n ? String(n).replace(/\s+(stasjon|holdeplass)$/i, '') : n);
const opName = (o) => (o && o.name ? (o.name === 'VY' ? 'Vy' : o.name) : null);
const en = (list) => { const l = list || []; const e = l.find((x) => /^en/i.test(x.language || '')); return (e || l[0] || {}).value || null; };

export function createNorway() {
  return { stations: new Map(), byNsr: new Map(), positions: [], posAt: 0, boards: new Map(), trips: new Map(), error: null, posError: null, calls: 0 };
}

// ---- stations: every stop on a rail line ----
const STATIONS_Q = `{ lines(transportModes: [rail]) { id quays { stopPlace { id name latitude longitude } } } }`;
export function setNoStations(no, lines) {
  no.stations = new Map();
  for (const l of lines || []) for (const q of l.quays || []) {
    const sp = q && q.stopPlace;
    if (!sp || !sp.id || sp.latitude == null) continue;
    const code = noCode(sp.id);
    if (!no.stations.has(code)) no.stations.set(code, { crs: code, name: nm(sp.name), lat: sp.latitude, lon: sp.longitude, country: 'no', nsr: sp.id });
  }
  return no.stations.size;
}
export async function loadNoStations(no) {
  const d = await gql(JP, STATIONS_Q);
  no.calls++;
  const n = setNoStations(no, d.lines);
  if (!n) throw new Error('Entur listed no rail stations');
  return n;
}

// ---- positions ----
const VEH_Q = `{ vehicles(mode: RAIL) { vehicleId lastUpdated delay bearing originName destinationName
  location { latitude longitude } line { lineRef publicCode lineName } serviceJourney { id date } operator { operatorRef name } monitored } }`;
export function applyNoPositions(no, vehicles, now = Date.now()) {
  no.positions = (vehicles || []).filter((v) => v && v.location && v.location.latitude != null && v.serviceJourney && v.serviceJourney.id)
    .map((v) => ({ ...v, ts: Date.parse(v.lastUpdated) }));
  no.posAt = now;
}
export async function pollNoPositions(no) {
  const d = await gql(VEH, VEH_Q);
  no.calls++;
  applyNoPositions(no, d.vehicles);
}
const POS_FRESH = 3 * 60000;
export function norwegianTrainsIn(no, box, now = Date.now()) {
  if (!no.posAt || now - no.posAt > POS_FRESH) return [];
  return no.positions.filter((p) => now - p.ts <= POS_FRESH && p.location.latitude >= box.s && p.location.latitude <= box.n && p.location.longitude >= box.w && p.location.longitude <= box.e)
    .map((p) => ({
      id: `no:${p.serviceJourney.date || dayOf(now)}:${p.serviceJourney.id}`, code: (p.line && p.line.publicCode) || 'Train', lat: p.location.latitude, lon: p.location.longitude,
      delay: p.delay != null ? Math.round(p.delay / 60) : null, cancelled: false, band: null, toc: opName(p.operator), tocCode: null,
      origin: nm(p.originName) || null, dest: nm(p.destinationName) || null, heading: p.bearing ?? null, ageSec: Math.round((now - p.ts) / 1000), country: 'no'
    }));
}

// ---- boards ----
const CALL = `aimedDepartureTime expectedDepartureTime actualDepartureTime aimedArrivalTime expectedArrivalTime actualArrivalTime realtime cancellation predictionInaccurate
  quay { publicCode stopPlace { id name } } destinationDisplay { frontText }`;
const BOARD_Q = `query ($id: String!, $n: Int!, $range: Int!, $ad: ArrivalDeparture!) { stopPlace(id: $id) { id name
  estimatedCalls(numberOfDepartures: $n, timeRange: $range, arrivalDeparture: $ad, whiteListedModes: [rail, bus], includeCancelledTrips: true) { ${CALL}
    date serviceJourney { id transportMode transportSubmode line { publicCode name transportMode operator { name } }
      journeyPattern { quays { stopPlace { id name } } } }
    situations { summary { value language } description { value language } } } } }`;

export function boardFromEntur(no, code, type, sp, now = Date.now()) {
  const st = no.stations.get(code);
  const services = [];
  const msgs = new Set();
  for (const c of (sp && sp.estimatedCalls) || []) {
    const sj = c.serviceJourney || {};
    const line = sj.line || {};
    // trains, and buses only where they replace trains
    const bus = sj.transportMode === 'bus' || line.transportMode === 'bus';
    if (bus && !/railReplacement/i.test(sj.transportSubmode || '')) continue;
    const aim = type === 'arr' ? c.aimedArrivalTime : c.aimedDepartureTime;
    if (!aim) continue;
    const exp = c.actualDepartureTime && type === 'dep' ? c.actualDepartureTime : c.actualArrivalTime && type === 'arr' ? c.actualArrivalTime : type === 'arr' ? c.expectedArrivalTime : c.expectedDepartureTime;
    const live = Boolean(c.realtime);
    const late = live ? lateMins(exp, aim) : null;
    const departed = Boolean(type === 'dep' ? c.actualDepartureTime : c.actualArrivalTime);
    const stops = ((sj.journeyPattern || {}).quays || []).map((q) => q.stopPlace).filter(Boolean);
    const here = stops.findIndex((s) => s.id === (st && st.nsr));
    const id = `no:${c.date}:${sj.id}`;
    const reason = [...new Set((c.situations || []).map((s) => en(s.summary)).filter(Boolean))];
    reason.forEach((r) => msgs.add(r));
    const row = {
      id, headcode: line.publicCode || (bus ? 'Bus' : ''), bus, booked: clock(aim),
      expected: c.cancellation ? 'Cancelled' : !live ? null : late >= 1 ? clock(exp) : 'On time', delay: live ? late : null,
      cancelled: Boolean(c.cancellation), noLive: !live && !c.cancellation, departed,
      place: nm(type === 'arr' ? (stops[0] ? stops[0].name : null) : (c.destinationDisplay && c.destinationDisplay.frontText) || (stops.length ? stops[stops.length - 1].name : null)),
      platform: (c.quay && c.quay.publicCode) || null, toc: opName(line.operator), tocCode: null,
      calls: type === 'dep' && here >= 0 ? stops.slice(here + 1).map((s) => ({ name: nm(s.name), time: null })) : null,
      reason: reason.join(' · ') || (c.predictionInaccurate && live ? 'Live times may be less certain' : null)
    };
    services.push(row);
  }
  return { mode: 'live', source: 'entur', crs: code, name: st ? st.name : nm(sp && sp.name) || code, type, services, messages: [...msgs].slice(0, 3), credit: NO_CREDIT, timeNote: 'Norwegian time', window: 180 };
}
export async function noBoard(no, code, type = 'dep') {
  const st = no.stations.get(code);
  if (!st) return { error: 'Unknown Norwegian station.' };
  const key = code + '|' + type;
  const hit = no.boards.get(key);
  if (hit && Date.now() - hit.at < 45000) return hit.b;
  const d = await gql(JP, BOARD_Q, { id: st.nsr, n: 80, range: 3 * 3600, ad: type === 'arr' ? 'arrivals' : 'departures' });
  no.calls++;
  const b = boardFromEntur(no, code, type, d.stopPlace);
  no.boards.set(key, { at: Date.now(), b });
  if (no.boards.size > 300) no.boards.delete(no.boards.keys().next().value);
  return b;
}

// ---- a train's whole journey ----
const TRAIN_Q = `query ($id: String!, $date: Date!) { serviceJourney(id: $id) { id transportMode line { publicCode name operator { name } }
  estimatedCalls(date: $date) { ${CALL} situations { summary { value language } } } } }`;
export function detailFromEntur(no, id, sj, now = Date.now()) {
  if (!sj || !(sj.estimatedCalls || []).length) return null;
  const calls = sj.estimatedCalls;
  const n = calls.length;
  const stops = calls.map((c, i) => {
    const first = i === 0;
    const aim = first ? c.aimedDepartureTime : c.aimedArrivalTime || c.aimedDepartureTime;
    const act = first ? c.actualDepartureTime : c.actualArrivalTime || c.actualDepartureTime;
    const exp = first ? c.expectedDepartureTime : c.expectedArrivalTime || c.expectedDepartureTime;
    const passed = Boolean(act || (i < n - 1 && calls[i].actualDepartureTime));
    const sp = (c.quay && c.quay.stopPlace) || {};
    return {
      name: nm(sp.name) || '?', crs: sp.id && no.stations.has(noCode(sp.id)) ? noCode(sp.id) : null, booked: clock(aim),
      actual: act ? clock(act) : null, expected: !act && c.realtime && exp ? (lateMins(exp, aim) >= 1 ? clock(exp) : 'On time') : null,
      depBooked: !first && i < n - 1 && c.aimedDepartureTime !== c.aimedArrivalTime ? clock(c.aimedDepartureTime) : null, depActual: !first && c.actualDepartureTime ? clock(c.actualDepartureTime) : null,
      state: passed ? 'passed' : 'due', pass: false, platform: (c.quay && c.quay.publicCode) || null, cancelled: Boolean(c.cancellation),
      late: c.realtime ? lateMins(act || exp, aim) : null, noLive: !c.realtime
    };
  });
  const passedIdx = stops.map((s) => s.state).lastIndexOf('passed');
  const lastP = passedIdx >= 0 ? stops[passedIdx] : null;
  const next = stops.find((s, i) => i > passedIdx && !s.cancelled) || null;
  const pos = no.positions.find((p) => p.serviceJourney && p.serviceJourney.id === sj.id && now - p.ts <= POS_FRESH);
  const reasons = [...new Set(calls.flatMap((c) => (c.situations || []).map((s) => en(s.summary))).filter(Boolean))];
  const line = sj.line || {};
  return {
    mode: 'live', source: 'entur', natId: id, code: line.publicCode || 'Train', operator: `${opName(line.operator) || ''}${line.name ? ' · ' + line.name : ''}`.replace(/^ · /, ''),
    origin: stops[0].name, dest: stops[n - 1].name, delay: next ? next.late : lastP ? lastP.late : null, cancelled: calls.every((c) => c.cancellation), matched: true,
    stops, next, terminated: passedIdx === n - 1, last: lastP ? { name: lastP.name, event: passedIdx === n - 1 ? 'Arrived' : 'Left', at: lastP.depActual || lastP.actual } : null,
    gps: pos ? { lat: pos.location.latitude, lon: pos.location.longitude } : null, delayReason: reasons.slice(0, 2).join(' · ') || null,
    liveNote: `Live from Entur (Norway's national journey planner), Norwegian time: recorded times where the train has been, the live forecast ahead. ${pos ? 'Position from Entur\'s vehicle service, reported in the last 3 minutes.' : 'No live position for this train just now.'}`,
    credit: NO_CREDIT
  };
}
export async function noTrain(no, id) {
  const m = /^no:(\d{4}-\d{2}-\d{2}):(.+)$/.exec(id);
  if (!m) return { error: 'Unknown Norwegian train.' };
  const hit = no.trips.get(id);
  if (hit && Date.now() - hit.at < 30000) return hit.d;
  const d = await gql(JP, TRAIN_Q, { id: m[2], date: m[1] });
  no.calls++;
  const out = detailFromEntur(no, id, d.serviceJourney);
  if (!out) return { error: 'Entur has no details for this train right now.' };
  no.trips.set(id, { at: Date.now(), d: out });
  if (no.trips.size > 300) no.trips.delete(no.trips.keys().next().value);
  return out;
}

// ---- probe ----
let cache = null;
export async function noProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString() };
  const tryIt = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; } };
  await tryIt('stations', async () => { const d = await gql(JP, STATIONS_Q); const no = createNorway(); return { lines: d.lines.length, stations: setNoStations(no, d.lines), sample: [...no.stations.values()].slice(0, 3) }; });
  await tryIt('vehicles', async () => { const d = await gql(VEH, VEH_Q); const v = d.vehicles || []; const now = Date.now();
    return { count: v.length, fresh3min: v.filter((x) => now - Date.parse(x.lastUpdated) < 180000).length, withDelay: v.filter((x) => x.delay != null).length,
      operators: [...new Set(v.map((x) => x.operator && x.operator.name))].slice(0, 10), examples: v.slice(0, 2) }; });
  await tryIt('board', async () => { const d = await gql(JP, BOARD_Q, { id: 'NSR:StopPlace:337', n: 3, range: 7200, ad: 'departures' }); return d.stopPlace; });
  await tryIt('train', async () => { const b = out.board && out.board.estimatedCalls && out.board.estimatedCalls[0]; if (!b) return null; const d = await gql(JP, TRAIN_Q, { id: b.serviceJourney.id, date: b.date }); return { calls: d.serviceJourney.estimatedCalls.length, first: d.serviceJourney.estimatedCalls[0] }; });
  cache = { at: Date.now(), out };
  return out;
}
