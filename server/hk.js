// Hong Kong: MTR's official "Next Train" open data (DATA.GOV.HK, free to reuse, no key). MTR gives
// the next four trains at each platform, live, but no individual train journeys or positions and no
// delay minutes. Lines and stations from MTR's own list; station locations from OpenStreetMap
// (ODbL), matched by name. Station codes "HK" + MTR's code (HKADM = Admiralty). Hong Kong time.

const UA = { 'user-agent': 'MikesTrainTracker/1.0' };
export const HK_CREDIT = 'MTR Corporation via DATA.GOV.HK; station locations © OpenStreetMap contributors';
export const LINES = {
  AEL: ['Airport Express', '#00888A'], TCL: ['Tung Chung Line', '#F7943E'], TML: ['Tuen Ma Line', '#923011'], TKL: ['Tseung Kwan O Line', '#7D499D'],
  EAL: ['East Rail Line', '#5EB6E4'], SIL: ['South Island Line', '#BAC429'], TWL: ['Tsuen Wan Line', '#ED1D24'], ISL: ['Island Line', '#0075C2'],
  KTL: ['Kwun Tong Line', '#00AB4E'], DRL: ['Disneyland Resort Line', '#F173AC']
};
const norm = (s) => String(s || '').toLowerCase().replace(/\bstation\b/g, '').replace(/[^a-z]/g, '');

export function createHongKong() { return { stations: new Map(), names: new Map(), lines: new Map(), boards: new Map(), unmatched: [], error: null, calls: 0 }; }

// MTR's list: "Line Code","Direction","Station Code","Station ID","Chinese Name","English Name","Sequence"
export function linesFromCsv(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).filter(Boolean).map((l) => (l.match(/"([^"]*)"|[^,]+/g) || []).map((x) => x.replace(/^"|"$/g, '')));
  const byCode = new Map();
  for (const [line, , code, , zh, en] of rows) {
    if (!LINES[line] || !code) continue;
    if (!byCode.has(code)) byCode.set(code, { code, en, zh, lines: new Set() });
    byCode.get(code).lines.add(line);
  }
  return byCode;
}
// station locations from OpenStreetMap stations in Hong Kong, matched on the English name
export function placeStations(hk, byCode, osm) {
  const spots = new Map();
  for (const e of osm || []) {
    const t = e.tags || {};
    for (const n of [t['name:en'], t.name, t['official_name:en']]) { const k = norm(n); if (k && !spots.has(k)) spots.set(k, { lat: e.lat, lon: e.lon }); }
  }
  hk.stations = new Map(); hk.names = new Map(); hk.unmatched = [];
  for (const s of byCode.values()) {
    hk.names.set(s.code, s.en);
    const p = spots.get(norm(s.en));
    if (!p) { hk.unmatched.push(s.en); continue; }
    hk.stations.set('HK' + s.code, { crs: 'HK' + s.code, name: s.en, lat: p.lat, lon: p.lon, country: 'hk', code: s.code, lines: [...s.lines] });
  }
  return hk.stations.size;
}
export async function loadHongKong(hk) {
  const csv = await fetch('https://opendata.mtr.com.hk/data/mtr_lines_and_stations.csv', { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!csv.ok) throw new Error(`MTR station list returned ${csv.status}`);
  const byCode = linesFromCsv(await csv.text());
  const q = '[out:json][timeout:90];(nwr["railway"="station"](22.15,113.83,22.57,114.45);nwr["public_transport"="station"](22.15,113.83,22.57,114.45););out center tags;';
  // OpenStreetMap's public query servers: the main one, then two well-known mirrors
  let o = null;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try { o = await fetch(host, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(120000) }); } catch { o = null; }
    if (o && o.ok) break;
  }
  if (!o || !o.ok) throw new Error(`OpenStreetMap lookup returned ${o ? o.status : 'no reply'}`);
  const els = ((await o.json()).elements || []).map((e) => (e.center ? { ...e, lat: e.center.lat, lon: e.center.lon } : e));
  hk.osmCount = els.length;
  const n = placeStations(hk, byCode, els);
  if (!n) throw new Error('No MTR stations could be placed');
  hk.error = null;
  return n;
}

const hhmm = (s) => (/\d\d:\d\d/.exec(s || '') || [null])[0];
export function boardFromMtr(hk, code, type, replies) {
  const st = hk.stations.get(code);
  const services = [], messages = [];
  for (const [line, r] of replies) {
    const d = r && r.data && r.data[`${line}-${st.code}`];
    if (r && r.isdelay === 'Y') messages.push(`MTR reports delays on the ${LINES[line][0]}.`);
    if (!d) continue;
    for (const dir of ['UP', 'DOWN']) for (const t of d[dir] || []) {
      if (t.valid === 'N') continue;
      const mins = Number(t.ttnt);
      services.push({ _t: t.time, id: `hk:${line}:${st.code}:${dir}:${t.seq}`, headcode: line, lineColor: LINES[line][1], booked: hhmm(t.time),
        expected: mins <= 0 ? (type === 'arr' ? 'Arriving' : 'Departing') : mins <= 60 ? `${mins} min` : null, delay: null, cancelled: false, noLive: false, departed: false,
        place: hk.names.get(t.dest) || t.dest, platform: t.plat || null, toc: 'MTR', tocCode: null, calls: null, reason: null });
    }
  }
  services.sort((a, b) => String(a._t).localeCompare(String(b._t)));
  return { mode: 'live', source: 'mtr', crs: code, name: st.name, type, services: services.map(({ _t, ...s }) => s), messages,
    credit: HK_CREDIT, timeNote: 'Hong Kong time · MTR shows the next four trains each way', window: 30 };
}
export async function hkBoard(hk, code, type = 'dep') {
  const st = hk.stations.get(code);
  if (!st) return { error: 'Unknown MTR station.' };
  const hit = hk.boards.get(code);
  if (hit && Date.now() - hit.at < 20000) return boardFromMtr(hk, code, type, hit.replies);
  const replies = await Promise.all(st.lines.map(async (line) => {
    const r = await fetch(`https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=${line}&sta=${st.code}&lang=EN`, { headers: UA, signal: AbortSignal.timeout(15000) });
    hk.calls++;
    return [line, r.ok ? await r.json() : null];
  }));
  if (replies.every(([, r]) => !r)) return { error: 'Could not reach MTR just now.' };
  hk.boards.set(code, { at: Date.now(), replies });
  if (hk.boards.size > 200) hk.boards.delete(hk.boards.keys().next().value);
  return boardFromMtr(hk, code, type, replies);
}
export const hkTrain = () => ({ error: 'MTR publishes the next trains at each station, but not the journeys of individual trains, so there is no train page for MTR services.' });
