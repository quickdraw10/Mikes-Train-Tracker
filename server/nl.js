// Netherlands: NS's own API (apiportal.ns.nl, product "Ns-App"), key in Railway as NS_KEY.
//
// What it gives: every Dutch station; live departure and arrival boards (times, platforms,
// cancellations, NS's messages); each train's stops with planned and live times; the train's
// make-up (units, coaches, facilities); and train positions.
//
// Positions: only those from OBIS, NS's on-board system on the train itself, and only when NS
// rates them accurate to within 2.5 km. Positions from KV6 (16 or so Arriva trains) are left off:
// we can't confirm they come from the train. Delays aren't in the positions feed, so map dots
// have no delay colour until the train's page is opened.
//
// Station codes in the app: "NL" + NS's code (NLUT = Utrecht Centraal). Train ids: "nl:<number>".
// /api/nl-probe (below) shows the raw shape of NS's replies; the key is never returned.

const GW = 'https://gateway.apiportal.ns.nl';

export async function nsGet(path) {
  const key = process.env.NS_KEY;
  if (!key) throw new Error('No NS key yet (NS_KEY in Railway)');
  const res = await fetch(GW + path, { headers: { 'Ocp-Apim-Subscription-Key': key, Accept: 'application/json', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
  return { status: res.status, body };
}

// A short picture of a JSON value: objects keep their keys, arrays show their length and first item
export function shape(v, depth = 0) {
  if (Array.isArray(v)) return depth > 4 ? `[${v.length}]` : { _array: v.length, first: v.length ? shape(v[0], depth + 1) : null };
  if (v && typeof v === 'object') {
    if (depth > 5) return '{…}';
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) o[k] = shape(x, depth + 1);
    return o;
  }
  if (typeof v === 'string') return v.length > 80 ? v.slice(0, 80) + '…' : v;
  return v;
}

let probeCache = null;
export async function nlProbe() {
  if (probeCache && Date.now() - probeCache.at < 5 * 60000) return probeCache.out;
  const out = { at: new Date().toISOString(), key: Boolean(process.env.NS_KEY), results: {} };
  const tryOne = async (name, path) => {
    try { const r = await nsGet(path); out.results[name] = { path, status: r.status, shape: shape(r.body) }; return r; }
    catch (e) { out.results[name] = { path, error: e.message }; return null; }
  };
  await tryOne('stationsV2', '/reisinformatie-api/api/v2/stations');
  await tryOne('stationsV3', '/nsapp-stations/v3?countryCodes=NL&limit=3');
  const dep = await tryOne('departures', '/reisinformatie-api/api/v2/departures?station=UT&maxJourneys=3');
  await tryOne('arrivals', '/reisinformatie-api/api/v2/arrivals?station=UT&maxJourneys=3');
  const first = dep && dep.body && dep.body.payload && (dep.body.payload.departures || [])[0];
  const num = first && (first.product && first.product.number || first.name && first.name.replace(/\D/g, ''));
  if (num) {
    await tryOne('journey', `/reisinformatie-api/api/v2/journey?train=${encodeURIComponent(num)}`);
    await tryOne('virtualTrainOne', `/virtual-train-api/api/v1/trein/${encodeURIComponent(num)}`);
  }
  await tryOne('disruptions', '/reisinformatie-api/api/v3/disruptions?isActive=true');
  const veh = await tryOne('vehicles', '/virtual-train-api/vehicle');
  // what the positions are made of: source of each, how accurate, and repeat calls to see how often they move
  const list = (r) => (r && r.body && r.body.payload && r.body.payload.treinen) || [];
  const v1 = list(veh);
  const by = (f) => v1.reduce((m, t) => { const k = f(t); m[k] = (m[k] || 0) + 1; return m; }, {});
  const acc = v1.map((t) => t.horizontaleNauwkeurigheid).filter(Number.isFinite).sort((a, b) => a - b);
  const q = (p) => (acc.length ? Math.round(acc[Math.min(acc.length - 1, Math.floor(p * acc.length))]) : null);
  await new Promise((r) => setTimeout(r, 20000));
  const v2 = list(await nsGet('/virtual-train-api/vehicle').catch(() => null));
  const before = new Map(v1.map((t) => [t.ritId, t]));
  const moved = v2.filter((t) => { const b = before.get(t.ritId); return b && (b.lat !== t.lat || b.lng !== t.lng); }).length;
  out.vehicleStats = { count: v1.length, bySource: by((t) => t.bron), byType: by((t) => t.type),
    accuracyMetres: { p10: q(0.1), median: q(0.5), p90: q(0.9), max: acc.length ? Math.round(acc[acc.length - 1]) : null },
    movedIn20s: `${moved} of ${v2.length}`, stoppedNow: v2.filter((t) => t.snelheid < 1).length,
    examples: v1.slice(0, 6).map((t) => ({ train: t.treinNummer, type: t.type, src: t.bron, lat: t.lat, lng: t.lng, kmh: t.snelheid, acc: t.horizontaleNauwkeurigheid })) };
  probeCache = { at: Date.now(), out };
  return out;
}

// ---------------------------------------------------------------- the Dutch layer
export const NL_CREDIT = 'Live from NS (Nederlandse Spoorwegen)';
const NL_TZ = 'Europe/Amsterdam';
const MAX_ACC_M = 2500; // positions NS rates worse than this aren't drawn
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: NL_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null);
const mins = (a, b) => (a && b ? Math.round((Date.parse(a) - Date.parse(b)) / 60000) : null);

export function createNl() {
  return { stations: new Map(), byUic: new Map(), vehicles: [], vehAt: 0, boards: new Map(), journeys: new Map(), error: null, vehError: null, calls: 0 };
}

export function setNlStations(nl, list) {
  nl.stations = new Map(); nl.byUic = new Map();
  for (const s of list || []) {
    if (s.land !== 'NL' || !Number.isFinite(s.lat) || !Number.isFinite(s.lng) || !s.code) continue;
    const c = String(s.code).toUpperCase().replace(/[^A-Z0-9]/g, '');
    // one-letter NS codes (O = Oss) get a 0, so no code is three letters like a British one
    const crs = 'NL' + (c.length === 1 ? '0' + c : c);
    const name = (s.namen && (s.namen.lang || s.namen.middel)) || s.code;
    nl.stations.set(crs, { crs, name, lat: s.lat, lon: s.lng, country: 'nl', nsCode: s.code });
    if (s.UICCode) nl.byUic.set(String(s.UICCode), crs);
  }
  return nl.stations.size;
}
export async function loadNlStations(nl) {
  const r = await nsGet('/reisinformatie-api/api/v2/stations');
  if (r.status !== 200) throw new Error(`NS stations returned ${r.status}`);
  return setNlStations(nl, (r.body && r.body.payload) || []);
}

// ---- positions ----
export function applyVehicles(nl, list, now = Date.now()) {
  nl.vehicles = (list || []).filter((t) => t && Number.isFinite(t.lat) && Number.isFinite(t.lng));
  nl.vehAt = now; nl.vehError = null;
}
export async function pollNlVehicles(nl) {
  const r = await nsGet('/virtual-train-api/vehicle');
  nl.calls++;
  if (r.status !== 200) throw new Error(`NS positions returned ${r.status}`);
  applyVehicles(nl, (r.body && r.body.payload && r.body.payload.treinen) || []);
}
const TYPE = { IC: 'IC', SPR: 'Sprinter', ICE: 'ICE', ARR: 'Arriva' };
export function dutchTrainsIn(nl, box, now = Date.now()) {
  if (!nl.vehAt || now - nl.vehAt > 3 * 60000) return []; // positions not refreshed lately: draw none
  const out = [];
  for (const t of nl.vehicles) {
    if (t.bron !== 'OBIS') continue; // only the train's own on-board system
    if (!Number.isFinite(t.horizontaleNauwkeurigheid) || t.horizontaleNauwkeurigheid > MAX_ACC_M) continue;
    if (t.lat < box.s || t.lat > box.n || t.lng < box.w || t.lng > box.e) continue;
    out.push({ id: `nl:${t.treinNummer}`, code: `${TYPE[t.type] || t.type || ''} ${t.treinNummer}`.trim(), lat: t.lat, lon: t.lng,
      delay: null, cancelled: false, band: null, toc: 'NS', tocCode: null, speed: Number.isFinite(t.snelheid) ? Math.round(t.snelheid) : null,
      heading: Number.isFinite(t.richting) ? Math.round(t.richting) : null, accuracy: Math.round(t.horizontaleNauwkeurigheid), country: 'nl' });
  }
  return out;
}

// ---- boards ----
export function boardFromNs(nl, code, type, payload, now = Date.now(), disruptions = []) {
  const st = nl.stations.get(code);
  const rows = (payload && (type === 'arr' ? payload.arrivals : payload.departures)) || [];
  const services = rows.map((r) => {
    const live = Boolean(r.actualDateTime);
    const late = live ? mins(r.actualDateTime, r.plannedDateTime) : null;
    const num = (r.product && r.product.number) || String(r.name || '').replace(/\D/g, '');
    const cancelled = Boolean(r.cancelled);
    return {
      id: `nl:${num}`, headcode: `${(r.product && r.product.categoryCode) || r.trainCategory || ''} ${num}`.trim(),
      // a replacement bus (NS's category BST, or a product of type BUS)
      bus: (r.product && (r.product.categoryCode === 'BST' || r.product.type === 'BUS')) || r.trainCategory === 'BST',
      booked: clock(r.plannedDateTime),
      expected: cancelled ? 'Cancelled' : !live ? null : late > 0 ? clock(r.actualDateTime) : 'On time',
      delay: live ? late : null, cancelled, place: type === 'arr' ? r.origin : r.direction,
      platform: r.actualTrack || r.plannedTrack || null, platformChanged: Boolean(r.actualTrack && r.plannedTrack && r.actualTrack !== r.plannedTrack),
      toc: (r.product && r.product.operatorName) || null, tocCode: null,
      calls: type === 'dep' ? (r.routeStations || []).map((x) => ({ name: x.mediumName, time: null })).concat(r.direction ? [{ name: r.direction, time: null }] : []) : null,
      reason: (r.messages || []).map((m) => m.message).filter(Boolean).join(' ') || null,
      departed: r.departureStatus === 'DEPARTED', noLive: !live, length: null, next: null
    };
  }).filter((s) => s.booked);
  const messages = (disruptions || []).filter((d) => d && d.isActive !== false).map(nlNotice).filter(Boolean).slice(0, 4);
  return { mode: 'live', source: 'ns', crs: code, name: st ? st.name : code, type, services, messages, credit: NL_CREDIT, timeNote: 'Dutch time', window: 240 };
}
// One line for a station notice: what kind, where, what's happening, why, how much extra time
// ("Engineering works, Lelystad - Zwolle: no trains. Cause: work on the track. Extra travel time up to 30 minutes")
const lbl = (x) => (x && (x.label || x.description || x.shortLabel)) || null;
export function nlNotice(d) {
  const ts = (d.timespans || [])[0] || {};
  const kind = d.type === 'MAINTENANCE' ? 'Engineering works' : d.type === 'DISRUPTION' ? 'Disruption' : null;
  const where = String(d.title || '').replace(/\.$/, '');
  const head = [kind, where].filter(Boolean).join(', ');
  const what = lbl(ts.situation), why = lbl(ts.cause), extra = lbl(ts.additionalTravelTime) || lbl(d.summaryAdditionalTravelTime);
  const parts = [what ? `${head}: ${what.replace(/\.$/, '')}` : head, why && !(what || '').toLowerCase().includes(why.toLowerCase().replace(/\.$/, '')) ? `Cause: ${why.replace(/\.$/, '')}` : null, extra ? extra.replace(/\.$/, '') : null].filter(Boolean);
  return parts.length ? parts.join('. ') + '.' : null;
}

export async function nlBoard(nl, code, type = 'dep') {
  const st = nl.stations.get(code);
  if (!st) return { error: 'Unknown Dutch station.' };
  const ck = code + '|' + type;
  const hit = nl.boards.get(ck);
  if (hit && Date.now() - hit.at < 30000) return hit.board;
  const path = type === 'arr' ? 'arrivals' : 'departures';
  const [r, dis] = await Promise.all([
    nsGet(`/reisinformatie-api/api/v2/${path}?station=${encodeURIComponent(st.nsCode)}&maxJourneys=60&lang=en`),
    nsGet(`/reisinformatie-api/api/v3/disruptions/station/${encodeURIComponent(st.nsCode)}?lang=en`).catch(() => null)
  ]);
  nl.calls += 2;
  if (r.status !== 200) return { error: `NS returned ${r.status}` };
  const board = boardFromNs(nl, code, type, r.body && r.body.payload, Date.now(), dis && dis.status === 200 && Array.isArray(dis.body) ? dis.body : []);
  nl.boards.set(ck, { at: Date.now(), board });
  if (nl.boards.size > 200) nl.boards.delete(nl.boards.keys().next().value);
  return board;
}

// ---- one train ----
const FACILITY = { WIFI: 'Wi-Fi', TOILET: 'toilet', STILTECOUPE: 'quiet coach', STROOM: 'power sockets', FIETS: 'bikes', TOEGANKELIJK: 'step-free access', STILTE: 'quiet coach' };
export function detailFromNs(nl, num, payload, vt, now = Date.now()) {
  const stops = [];
  for (const s of (payload && payload.stops) || []) {
    const a = (s.arrivals || [])[0] || null, d = (s.departures || [])[0] || null;
    const main = a || d;
    if (!main) continue;
    const passing = s.status === 'PASSING';
    const actual = main.actualTime || null;
    const happened = actual && Date.parse(actual) <= now; // NS's live time is in the past: it's what happened
    const uic = s.stop && s.stop.uicCode ? String(s.stop.uicCode) : null;
    stops.push({
      name: (s.stop && s.stop.name) || '?', crs: uic && nl.byUic.get(uic) || null,
      booked: clock(main.plannedTime), actual: happened ? clock(actual) : null, expected: !happened && actual ? clock(actual) : null,
      depBooked: a && d ? clock(d.plannedTime) : null, depActual: a && d && d.actualTime && Date.parse(d.actualTime) <= now ? clock(d.actualTime) : null,
      state: (d && d.actualTime ? Date.parse(d.actualTime) <= now : happened) ? 'passed' : 'due',
      pass: passing, platform: main.actualTrack || main.plannedTrack || null, cancelled: Boolean(main.cancelled),
      late: actual && Number.isFinite(main.delayInSeconds) ? Math.round(main.delayInSeconds / 60) : null
    });
  }
  const passed = stops.filter((x) => x.state === 'passed');
  const lastP = passed[passed.length - 1] || null;
  const next = stops.find((x) => x.state === 'due' && !x.pass && !x.cancelled) || null;
  const delay = lastP && lastP.late != null ? lastP.late : null;
  const v = nl.vehicles.find((t) => String(t.treinNummer) === String(num));
  const gpsOk = v && v.bron === 'OBIS' && v.horizontaleNauwkeurigheid <= MAX_ACC_M && now - nl.vehAt < 3 * 60000;
  const stock = payload && payload.stops && payload.stops.map((s) => s.actualStock).find(Boolean);
  const parts = vt && Array.isArray(vt.materieeldelen) ? vt.materieeldelen : [];
  const facilities = [...new Set(parts.flatMap((p) => p.faciliteiten || []).map((f) => FACILITY[f] || null).filter(Boolean))];
  const stockText = vt || stock ? [
    parts.length ? `${parts.length} unit${parts.length === 1 ? '' : 's'} (${parts.map((p) => p.type).join(' + ')})` : stock && stock.trainType ? stock.trainType : null,
    vt && vt.lengte ? `${vt.lengte} coaches` : null, vt && vt.lengteInMeters ? `${vt.lengteInMeters} m` : null,
    stock && stock.numberOfSeats ? `${stock.numberOfSeats} seats` : null
  ].filter(Boolean).join(', ') + (facilities.length ? `. On board: ${facilities.join(', ')}.` : '.') : null;
  const first = stops[0], end = stops[stops.length - 1];
  return {
    mode: 'live', source: 'ns', natId: `nl:${num}`, code: `${(stock && stock.trainType) || ''} ${num}`.trim(), operator: 'NS',
    origin: first ? first.name : null, dest: end ? end.name : null, delay, cancelled: stops.length > 0 && stops.every((x) => x.cancelled),
    matched: true, stops, next, terminated: Boolean(end && end.actual),
    last: lastP ? { name: lastP.name, event: lastP === end ? 'Arrived' : 'Passed', at: lastP.depActual || lastP.actual } : null,
    length: vt && vt.lengte ? vt.lengte : null,
    gps: gpsOk ? { lat: v.lat, lon: v.lng, speed: Math.round(v.snelheid), accuracy: Math.round(v.horizontaleNauwkeurigheid) } : null,
    liveNote: `Live from NS. Times are Dutch time: for stops already reached, what happened; for stops ahead, NS's forecast.${stockText ? ' Train: ' + stockText : ''}${gpsOk ? ` Map position from the train's own on-board system (NS rates it accurate to about ${Math.round(v.horizontaleNauwkeurigheid)} m), ${Math.round(v.snelheid)} km/h.` : ' No position from the train\'s own system just now, so it isn\'t on the map.'}`,
    credit: NL_CREDIT
  };
}
export async function nlTrain(nl, id) {
  const num = String(id).split(':')[1] || '';
  if (!/^\d{1,6}$/.test(num)) return { error: 'Unknown Dutch train.' };
  const hit = nl.journeys.get(num);
  if (hit && Date.now() - hit.at < 30000) return hit.detail;
  const [j, vt] = await Promise.all([
    nsGet(`/reisinformatie-api/api/v2/journey?train=${num}&lang=en`),
    nsGet(`/virtual-train-api/api/v1/trein/${num}`).catch(() => null)
  ]);
  nl.calls += 2;
  if (j.status !== 200) return { error: j.status === 404 ? 'NS has no details for this train today.' : `NS returned ${j.status}` };
  const detail = detailFromNs(nl, num, j.body && j.body.payload, vt && vt.status === 200 ? vt.body : null);
  nl.journeys.set(num, { at: Date.now(), detail });
  if (nl.journeys.size > 300) nl.journeys.delete(nl.journeys.keys().next().value);
  return detail;
}
