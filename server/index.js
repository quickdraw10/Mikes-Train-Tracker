// The data service. Listens to the signalling (TD) and movement (TRUST)
// feeds, keeps the current picture in memory, and streams it to the app.
//
//   GET /api/view     the current picture (JSON)
//   GET /api/stream   live updates (Server-Sent Events)
//   GET /api/health   status
//   anything else     the app itself (files in ../app)
//
// With NR_USER and NR_PASS set it runs live; without them it runs on demo trains.

import zlib from 'node:zlib';
import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { YORK, STATION_PANELS } from '../app/layout.js';
import { emptyState, buildView } from '../app/model.js';
import { createSim } from '../app/sim.js';
import { handleTd } from './td.js';
import { handleSClass } from './sclass.js';
import { handleTrust, buildStanoxIndex, prune } from './trust.js';
import { applyStanox, loadStanoxCrs, loadTiplocCrs, downloadCorpus, haveCorpus } from './corpus.js';
import { createNational, handleNational, trainsIn, movesNear, pruneNational, attachAll, liveDetailOf, linkPanelTrains, pathOf } from './national.js';
import { staffBoard, loadReasons, reasonsStatus } from './staff.js';
import { createTimetable, loadTimetable } from './timetable.js';
import { downloadSmart, buildStationPanel, smartDebug, smartFind } from './panelbuild.js';
import { createDecoder } from './decode.js';
import { getBoard, serviceDetail } from './ldb.js';
import { extendBoard } from './ttboard.js';
import { createTfl, loadTflStations, pollTfl, pollTflStatus, tflTrainsIn, tflBoard, tflTrain, trackernetAuth, loadTflShapes } from './tfl.js';
import { trainsOnLine, lineDebug, lineCheck } from './linepos.js';
import { findTrains, scheduleOnly } from './findtrain.js';
import { platformsAt } from './platforms.js';
import { searchLocations, locationBoard } from './location.js';
import { trainDetail } from './timetable.js';
import { LINES, PRESETS } from '../app/lines.js';
import { band as bandOf } from '../app/model.js';
import { vicProbe, createVic, loadVic, pollVicRt } from './vic.js';
import { createQld, loadQld, pollQldRt } from './qld.js';
import { probe5 } from './probe5.js';
import { lirr, mnr } from './us.js';
import { pid } from './cz.js';
import { akl, wlg } from './nz.js';
import { createHongKong, loadHongKong, hkBoard, hkTrain } from './hk.js';
import { noProbe, createNorway, loadNoStations, pollNoPositions, norwegianTrainsIn, noBoard, noTrain } from './no.js';
import { nswProbe, createNsw, loadNsw, pollNswRt, nswTrainsIn, nswBoard, nswTrain, nswDate } from './nsw.js';
import { chProbe, createSwitzerland, loadSwissStations, loadBundledSwiss, chBoard, chTrain } from './ch.js';
import { seProbe, createSweden, loadSeStations, pollSePositions, pollSeDelays, swedishTrainsIn, seBoard, seTrain } from './se.js';
import { deProbe, createGermany, loadGermanStations, deBoard, deTrain } from './de.js';
import { esProbe, createSpain, loadSpain, pollSpainRt, spanishTrainsIn, esBoard, esTrain } from './es.js';
import { nlProbe, createNl, loadNlStations, pollNlVehicles, dutchTrainsIn, nlBoard, nlTrain } from './nl.js';
import { createFinland, loadFiStations, pollFiTrains, pollFiGps, finnishTrainsIn, fiBoard, fiTrain } from './fi.js';
import { createEurostar, loadEurostar, pollEurostarRt, ezBoard, ezTrain } from './eurostar.js';
import { createIrish, loadStations as loadIrishStations, pollTrains as pollIrish, irishTrainsIn, irishBoard, irishTrain } from './ie.js';
import { BY_CRS } from '../app/geo.js';
import { createNationalSim } from '../app/national-sim.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(here, '..', 'app');
const PORT = Number(process.env.PORT || 8080);
const { NR_USER: user, NR_PASS: pass } = process.env;
const live = Boolean(user && pass);

let raw;
let national; // the map, station boards and area movements
let feedCtl = null;
let stats = { td: 0, trust: 0, lastTd: null, lastTrust: null, started: Date.now() };

let livePanels = null; // panel layouts built from SMART (live only)
let ieState = null;
let tflState = null;
let ezState = null;
let fiState = null;
let nlState = null;
let esState = null;
let deState = null;
let seState = null;
let chState = null;
let nswState = null;
let vicState = null;
let qldState = null;
let noState = null;
let gtfsNets = [];
let hkState = null;
let natState = null; // Great Britain trains, for /api/route-trains
let panelDebug = null;
let smartNames = null; // SMART station names / areas / STANOX, for /api/smart-find

if (live) {
  raw = emptyState();
  raw.mode = 'live';
  // Hosts like Railway start each deploy with a fresh disk, so fetch station codes when missing
  if (!haveCorpus()) {
    try { await downloadCorpus(user, pass); } catch (e) { console.log('[corpus] could not download:', e.message); }
  }
  applyStanox();
  const stanoxIndex = buildStanoxIndex();
  const stanoxCrs = loadStanoxCrs();
  const tt = createTimetable();
  tt.stanoxCrs = stanoxCrs; // so line placement can find a station for timing points without a station code
  tt.tiplocCrs = loadTiplocCrs();
  const nat = createNational(tt);
  natState = nat;
  // Finished trains' reports survive a restart if Railway has a volume mounted (DATA_DIR, e.g. /data)
  if (process.env.DATA_DIR) {
    const file = path.join(process.env.DATA_DIR, 'history.json');
    try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); nat.history = new Map(saved); console.log(`[history] ${nat.history.size} finished trains loaded`); } catch { /* first run */ }
    setInterval(() => { try { fs.writeFileSync(file + '.tmp', JSON.stringify([...(nat.history || new Map())])); fs.renameSync(file + '.tmp', file); } catch (e) { console.log('[history] could not save:', e.message); } }, 10 * 60000);
  }

  // ---- signal panels (York, Clapham Junction, Crewe): layouts from SMART, signals learnt from the feed ----
  const crsStanox = {};
  for (const [sx, crs] of Object.entries(stanoxCrs)) (crsStanox[crs] ||= []).push(sx);
  const areas = new Set([YORK.area]);
  raw.signalMap = {};
  const sigFile = (a) => path.join(here, 'data', `signals-${a}.json`);
  const addArea = (a) => {
    if (!a || raw.signalMap[a]) return;
    areas.add(a);
    raw.signalMap[a] = {};
    try { if (fs.existsSync(sigFile(a))) raw.signalMap[a] = JSON.parse(fs.readFileSync(sigFile(a), 'utf8')).signals || {}; } catch { /* start fresh */ }
  };
  addArea(YORK.area);
  panelDebug = {};
  livePanels = STATION_PANELS.map((cfg) => ({ ...cfg, style: 'iecc', tracks: [], note: `Building the ${cfg.name} layout from Network Rail's berth data…` }));
  const loadPanel = async () => {
    try {
      const smart = await downloadSmart(user, pass);
      smartNames = smartFind(smart, ''); // a small index of names, not the whole file
      livePanels = STATION_PANELS.map((cfg) => {
        const c = { ...cfg, stanox: crsStanox[cfg.crs] || null };
        const built = buildStationPanel(smart, c);
        panelDebug[cfg.id] = { built: built.source, ...smartDebug(smart, c) };
        for (const a of built.areas || []) addArea(a);
        console.log(`[panel] ${cfg.name}: ${built.tracks.length} platform roads, areas ${(built.areas || []).join(',')} from ${built.source.stationRows} SMART rows`);
        return built.tracks.length ? built : { ...built, note: `No platforms for ${cfg.name} found in Network Rail's berth data.` };
      });
      schedulePush();
    } catch (e) {
      console.log('[panel] SMART failed:', e.message, '— retrying in 15 min');
      for (const p of livePanels) p.note = 'Could not download the berth data yet. Retrying shortly.';
      setTimeout(loadPanel, 15 * 60000);
    }
  };
  loadPanel();

  const decoder = createDecoder();
  setInterval(() => {
    const found = decoder.results().signals || {};
    let any = false;
    for (const [a, sigs] of Object.entries(found)) {
      if (!areas.has(a) || !Object.keys(sigs).length) continue;
      raw.signalMap[a] = { ...(raw.signalMap[a] || {}), ...sigs };
      any = true;
      try { fs.mkdirSync(path.dirname(sigFile(a)), { recursive: true }); fs.writeFileSync(sigFile(a), JSON.stringify({ area: a, updated: new Date().toISOString(), signals: raw.signalMap[a] })); } catch { /* disk is optional */ }
    }
    stats.signalsMapped = Object.fromEntries(Object.entries(raw.signalMap).map(([a, m]) => [a, Object.keys(m).length]));
    if (any) schedulePush();
  }, 5 * 60000);

  // ---- timetable: load now, then each morning after the new file is out (~06:00) ----
  let ttLoading = false;
  const loadTt = async () => {
    if (ttLoading) return;
    ttLoading = true;
    try { await loadTimetable(tt, { user, pass }); attachAll(nat); stats.timetable = { schedules: tt.schedules, dates: tt.dates }; }
    catch (e) { console.log('[timetable] failed:', e.message, '— retrying in 30 min'); setTimeout(loadTt, 30 * 60000); }
    finally { ttLoading = false; }
  };
  loadTt();
  // Reload just after midnight, so 'tomorrow' is always the real tomorrow, and again at 6am when
  // Network Rail's fresh file (with the latest short-notice changes) is out.
  setInterval(() => {
    const now = new Date();
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: 'numeric', hourCycle: 'h23' }).format(now));
    const today = now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    if (tt.dates.length && tt.dates[1] !== today) return loadTt(); // a new day has started
    if (h === 6 && Date.now() - (tt.loadedAt || 0) > 5 * 3600000) loadTt();
  }, 10 * 60000);

  const { connectFeeds } = await import('./feeds.js');
  feedCtl = connectFeeds({
    user, pass,
    onMessage: (topic, batch) => {
      const now = Date.now();
      let changed = false;
      if (topic === 'td') {
        stats.td += batch.length; stats.lastTd = now;
        changed = handleTd(batch, raw, areas);
        for (const item of batch) { const m = item.CA_MSG; if (m && areas.has(m.area_id)) decoder.noteStep(m.area_id, m.from, now); }
        const sChanges = handleSClass(batch, raw, areas);
        if (sChanges.length) { decoder.noteChanges(sChanges, now); changed = true; }
        decoder.settle(now, raw.sbits);
      } else {
        stats.trust += batch.length; stats.lastTrust = now;
        changed = handleTrust(batch, raw, stanoxIndex, now);
        handleNational(batch, nat, stanoxCrs, now);
      }
      if (changed) { raw.updated = now; schedulePush(); }
    }
  });
  setInterval(() => { prune(raw); pruneNational(nat); }, 10 * 60 * 1000);
  // Darwin's reason code list, for the meaning of delay and cancellation codes
  const reasons = () => loadReasons().then((r) => console.log('[reasons]', r.loaded ? `${r.count} reason codes` : 'not available: ' + JSON.stringify(r.tried)));
  reasons();
  setInterval(reasons, 24 * 3600000);
  // match panel headcodes to real trains (by headcode and place) every few seconds
  setInterval(() => { linkPanelTrains(nat, raw, livePanels || []); }, 5000);
  national = {
    trains: (box, max) => trainsIn(nat, box, Date.now(), max),
    moves: (lat, lon, r) => movesNear(nat, lat, lon, r),
    board: async (crs, type) => extendBoard(await getBoard(crs, type), tt, crs, type),
    service: async (crs, type, id) => {
      const st = BY_CRS.get(crs) || { name: crs, crs };
      const d = await serviceDetail(crs, type, id, st);
      // link to the train we're tracking, for its route on the map
      if (!d.error && d.uid) { for (const t of nat.trains.values()) if (t.uid === d.uid && (!d.code || t.code === d.code)) { d.natId = t.id; d.path = pathOf(nat, t); break; } }
      return d;
    },
    train: (id) => (String(id).startsWith('sch:') ? (() => { const r = scheduleOnly(nat, id, trainDetail); return r.redirect ? liveDetailOf(nat, r.redirect) : r; })() : liveDetailOf(nat, id))
  };

  // ---- Ireland: Irish Rail's public real-time service ----
  const ie = createIrish();
  ieState = ie;
  const ieStations = () => loadIrishStations(ie).then((n) => console.log(`[ie] ${n} stations`)).catch((e) => { ie.error = e.message; console.log('[ie] stations failed:', e.message); setTimeout(ieStations, 10 * 60000); });
  ieStations();
  setInterval(ieStations, 24 * 3600000);
  const iePoll = () => pollIrish(ie).catch((e) => { ie.error = e.message; });
  iePoll();
  setInterval(iePoll, 30000);
  const gb = national;
  const isIrish = (code) => ie.stations.has(code) || code.length > 3;
  national = {
    ...gb,
    trains: (box, max = 600) => {
      const r = gb.trains(box, max);
      // only ask about Ireland when the view reaches it
      if (box.w > -5.3 || box.s > 55.5 || box.n < 51.3) return r;
      const extra = irishTrainsIn(ie, box);
      const trains = [...r.trains, ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max);
      return { ...r, total: r.total + extra.length, trains };
    },
    board: (crs, type) => (isIrish(crs) ? irishBoard(ie, crs, type) : gb.board(crs, type)),
    train: (id) => (String(id).startsWith('ie:') ? irishTrain(ie, id) : gb.train(id)),
    service: (crs, type, id) => (isIrish(crs) ? irishTrain(ie, id) : gb.service(crs, type, id))
  };

  // ---- London: TfL (Tube, DLR, Trams) ----
  const tfl = createTfl();
  tflState = tfl;
  const tflShapes = () => loadTflShapes(tfl).then((n) => console.log(`[tfl] ${n} line shapes`)).catch(() => setTimeout(tflShapes, 10 * 60000));
  tflShapes();
  const tflStations = () => loadTflStations(tfl).then((n) => console.log(`[tfl] ${n} stations`)).catch((e) => { tfl.error = e.message; setTimeout(tflStations, 10 * 60000); });
  tflStations().then(() => pollTfl(tfl)).catch(() => {});
  setInterval(tflStations, 24 * 3600000);
  setInterval(() => { if (tfl.byLine.size) pollTfl(tfl).catch((e) => { tfl.error = e.message; }); }, 60000); // TfL caches for about a minute
  const tflStatus = () => pollTflStatus(tfl).catch((e) => { tfl.error = e.message; });
  tflStatus();
  setInterval(tflStatus, 120000);
  const withIe = national;
  national = {
    ...withIe,
    // The main map shows the railway; the London Underground has its own map view (only=tfl)
    trains: (box, max = 600, only) => {
      if (only === 'tfl') { const t = tflTrainsIn(tfl, box); return { mode: 'live', total: t.length, trains: t.slice(0, max) }; }
      return withIe.trains(box, max);
    },
    board: (crs, type) => (tfl.stations.has(crs) ? tflBoard(tfl, crs) : withIe.board(crs, type)),
    train: (id) => (String(id).startsWith('tfl:') ? tflTrain(tfl, id) : withIe.train(id)),
    service: (crs, type, id) => (String(id).startsWith('tfl:') ? tflTrain(tfl, id) : String(id).startsWith('tflp:') ? { error: 'TfL doesn\'t give a train number for this one, so its other stops aren\'t available.' } : withIe.service(crs, type, id))
  };

  // ---- Eurostar: its own open timetable and live feed (no train positions published) ----
  const ez = createEurostar();
  ezState = ez;
  const ezLoad = () => loadEurostar(ez).then((n) => { ez.error = null; console.log(`[eurostar] ${n} stations`); })
    .catch((e) => { ez.error = e.message; console.log('[eurostar]', e.message); setTimeout(ezLoad, 30 * 60000); });
  ezLoad();
  setInterval(ezLoad, 12 * 3600000); // republished nightly at 22:00 Paris time
  const ezPoll = () => pollEurostarRt(ez).catch((e) => { ez.rtError = e.message; });
  ezPoll();
  setInterval(ezPoll, 60000);
  const isEz = (code) => /^EZ[A-Z0-9]+$/.test(String(code));
  const withTfl = national;
  national = {
    ...withTfl,
    board: (crs, type) => (isEz(crs) ? ezBoard(ez, crs, type) : withTfl.board(crs, type)),
    train: (id) => (String(id).startsWith('ez:') ? ezTrain(ez, id) : withTfl.train(id)),
    service: (crs, type, id) => (String(id).startsWith('ez:') ? ezTrain(ez, id) : withTfl.service(crs, type, id))
  };

  // ---- Finland: Fintraffic (digitraffic.fi). Trains on the map by their own GPS ----
  const fi = createFinland();
  fiState = fi;
  const fiStations = () => loadFiStations(fi).then((n) => console.log(`[fi] ${n} stations`))
    .catch((e) => { fi.error = e.message; console.log('[fi] stations failed:', e.message); setTimeout(fiStations, 10 * 60000); });
  fiStations();
  setInterval(fiStations, 24 * 3600000);
  const fiTrains = () => pollFiTrains(fi).catch((e) => { fi.error = e.message; });
  fiTrains();
  setInterval(fiTrains, 30000);
  const fiGps = () => pollFiGps(fi).catch((e) => { fi.gpsError = e.message; });
  fiGps();
  setInterval(fiGps, 15000);
  const isFi = (code) => fi.stations.has(code);
  const withEz = national;
  national = {
    ...withEz,
    trains: (box, max = 600, only) => {
      const r = withEz.trains(box, max, only);
      // only ask about Finland when the view reaches it
      if (only || box.e < 19.4 || box.w > 31.6 || box.n < 59.6 || box.s > 70.1) return r;
      const extra = finnishTrainsIn(fi, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isFi(crs) ? fiBoard(fi, crs, type) : withEz.board(crs, type)),
    train: (id) => (String(id).startsWith('fi:') ? fiTrain(fi, id) : withEz.train(id)),
    service: (crs, type, id) => (String(id).startsWith('fi:') ? fiTrain(fi, id) : withEz.service(crs, type, id))
  };

  // ---- Netherlands: NS (key NS_KEY). Trains on the map from NS's on-board system ----
  const nl = createNl();
  nlState = nl;
  if (process.env.NS_KEY) {
    const nlStations = () => loadNlStations(nl).then((n) => { nl.error = null; console.log(`[nl] ${n} stations`); })
      .catch((e) => { nl.error = e.message; setTimeout(nlStations, 15 * 60000); });
    nlStations();
    setInterval(nlStations, 24 * 3600000);
    const nlVeh = () => pollNlVehicles(nl).catch((e) => { nl.vehError = e.message; });
    nlVeh();
    setInterval(nlVeh, 15000);
  } else nl.error = 'No NS key yet (NS_KEY in Railway)';
  const isNl = (code) => nl.stations.has(code);
  const withFi = national;
  national = {
    ...withFi,
    trains: (box, max = 600, only) => {
      const r = withFi.trains(box, max, only);
      // only ask about the Netherlands when the view reaches it
      if (only || box.e < 3.3 || box.w > 7.3 || box.n < 50.7 || box.s > 53.6) return r;
      const extra = dutchTrainsIn(nl, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isNl(crs) ? nlBoard(nl, crs, type) : withFi.board(crs, type)),
    train: (id) => (String(id).startsWith('nl:') ? nlTrain(nl, id) : withFi.train(id)),
    service: (crs, type, id) => (String(id).startsWith('nl:') ? nlTrain(nl, id) : withFi.service(crs, type, id))
  };

  // ---- Spain: Renfe Cercanías open data (no key). Timetable streamed in; live every 30 s ----
  const es = createSpain();
  esState = es;
  const esLoad = () => loadSpain(es).then((r) => console.log(`[es] ${r.stations} stations, ${r.trips} trips`))
    .catch((e) => { es.error = e.message; console.log('[es] timetable failed:', e.message); setTimeout(esLoad, 30 * 60000); });
  esLoad();
  // reload when Spain's date moves on (so 'tomorrow' is always there)
  setInterval(() => { const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' }); if (es.dates.length && es.dates[1] !== today) esLoad(); }, 10 * 60000);
  const esPoll = () => pollSpainRt(es).catch((e) => { es.rtError = e.message; });
  esPoll();
  setInterval(esPoll, 30000);
  const isEs = (code) => es.stations.has(code);
  const withNl = national;
  national = {
    ...withNl,
    trains: (box, max = 600, only) => {
      const r = withNl.trains(box, max, only);
      // only ask about Spain when the view reaches it
      if (only || box.e < -9.5 || box.w > 3.5 || box.n < 36 || box.s > 43.9) return r;
      const extra = spanishTrainsIn(es, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isEs(crs) ? esBoard(es, crs, type) : /^ES\d+$/.test(crs) && !es.stations.size ? { error: es.error || 'The Spanish timetable is still loading (a few minutes after an update). Try again shortly.' } : withNl.board(crs, type)),
    train: (id) => (String(id).startsWith('es:') ? esTrain(es, id) : withNl.train(id)),
    service: (crs, type, id) => (String(id).startsWith('es:') ? esTrain(es, id) : withNl.service(crs, type, id))
  };

  // ---- Germany: DB OpenBoards (keys DB_CLIENT_ID, DB_API_KEY). Boards only, no positions ----
  const de = createGermany();
  deState = de;
  try { console.log(`[de] ${loadGermanStations(de)} stations`); } catch (e) { de.error = e.message; }
  if (!process.env.DB_CLIENT_ID || !process.env.DB_API_KEY) { de.error = 'No DB keys yet (DB_CLIENT_ID and DB_API_KEY in Railway)'; de.stations = new Map(); }
  const isDe = (code) => de.stations.has(code);
  const withEs = national;
  national = {
    ...withEs,
    board: (crs, type) => (isDe(crs) ? deBoard(de, crs, type) : withEs.board(crs, type)),
    train: (id) => (String(id).startsWith('de:') ? deTrain(de, id) : withEs.train(id)),
    service: (crs, type, id) => (String(id).startsWith('de:') ? deTrain(de, id) : withEs.service(crs, type, id))
  };

  // ---- Sweden: Trafikverket (key TRAFIKVERKET_KEY). Boards, whole journeys, positions ----
  const se = createSweden();
  seState = se;
  if (process.env.TRAFIKVERKET_KEY) {
    const seStations = () => loadSeStations(se).then((n) => { se.error = null; console.log(`[se] ${n} stations`); })
      .catch((e) => { se.error = e.message; setTimeout(seStations, 15 * 60000); });
    seStations();
    setInterval(seStations, 24 * 3600000);
    const sePos = () => pollSePositions(se).catch((e) => { se.posError = e.message; });
    sePos();
    setInterval(sePos, 15000);
    // delays for the map: each train's latest reported time against its timetable, every minute
    const seDel = () => pollSeDelays(se).catch((e) => { se.delayError = e.message; });
    seDel();
    setInterval(seDel, 60000);
  } else se.error = 'No Trafikverket key yet (TRAFIKVERKET_KEY in Railway)';
  const isSe = (code) => se.stations.has(code);
  const withDe = national;
  national = {
    ...withDe,
    trains: (box, max = 600, only) => {
      const r = withDe.trains(box, max, only);
      // only ask about Sweden when the view reaches it
      if (only || box.e < 10.9 || box.w > 24.2 || box.n < 55.3 || box.s > 69.1) return r;
      const extra = swedishTrainsIn(se, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isSe(crs) ? seBoard(se, crs, type) : withDe.board(crs, type)),
    train: (id) => (String(id).startsWith('se:') ? seTrain(se, id) : withDe.train(id)),
    service: (crs, type, id) => (String(id).startsWith('se:') ? seTrain(se, id) : withDe.service(crs, type, id))
  };

  // ---- Switzerland: OJP 2.0 (key SWISS_OJP_KEY). Boards and whole journeys, no positions ----
  const ch = createSwitzerland();
  chState = ch;
  if (process.env.SWISS_OJP_KEY) {
    try { loadBundledSwiss(ch); } catch (e) { ch.error = e.message; }
    const chStations = () => loadSwissStations(ch).then((n) => console.log(`[ch] ${n} stations (${ch.stationSource})`)).catch((e) => { ch.stationNote = e.message; });
    chStations();
    setInterval(chStations, 24 * 3600000);
  } else ch.error = 'No Swiss OJP token yet (SWISS_OJP_KEY in Railway)';
  const isCh = (code) => ch.stations.has(code);
  const withSe = national;
  national = {
    ...withSe,
    board: (crs, type) => (isCh(crs) ? chBoard(ch, crs, type) : withSe.board(crs, type)),
    train: (id) => (String(id).startsWith('ch:') ? chTrain(ch, id) : withSe.train(id)),
    service: (crs, type, id) => (String(id).startsWith('ch:') ? chTrain(ch, id) : withSe.service(crs, type, id))
  };

  // ---- Australia, New South Wales: Transport for NSW (key NSW_KEY). Timetable + live every 30 s ----
  const nsw = createNsw();
  nswState = nsw;
  if (process.env.NSW_KEY) {
    const nswLoad = () => loadNsw(nsw).then((r) => console.log(`[nsw] ${r.stations} stations, ${r.trips} trips`))
      .catch((e) => { nsw.error = e.message; console.log('[nsw] timetable failed:', e.message); setTimeout(nswLoad, 30 * 60000); });
    // start after Spain's big timetable has had time to load, so the two don't peak together
    setTimeout(nswLoad, 3 * 60000);
    setInterval(() => { if (nsw.dates.length && nsw.dates[1] !== nswDate(Date.now())) nswLoad(); }, 10 * 60000);
    const nswPoll = () => (nsw.trips.size ? pollNswRt(nsw).catch((e) => { nsw.rtError = e.message; }) : null);
    setInterval(nswPoll, 30000);
  } else nsw.error = 'No Transport for NSW token yet (NSW_KEY in Railway)';
  const isNsw = (code) => nsw.stations.has(code);
  const withCh = national;
  national = {
    ...withCh,
    trains: (box, max = 600, only) => {
      const r = withCh.trains(box, max, only);
      if (only || box.e < 140.5 || box.w > 154 || box.n < -38 || box.s > -27) return r;
      const extra = nswTrainsIn(nsw, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isNsw(crs) ? nswBoard(nsw, crs, type) : /^NSW\d+$/.test(crs) ? { error: nsw.error || 'The Sydney timetable is still loading (a few minutes after an update). Try again shortly.' } : withCh.board(crs, type)),
    train: (id) => (String(id).startsWith('nsw:') ? nswTrain(nsw, id) : withCh.train(id)),
    service: (crs, type, id) => (String(id).startsWith('nsw:') ? nswTrain(nsw, id) : withCh.service(crs, type, id))
  };

  // ---- Australia, Victoria: Transport Victoria (key VIC_KEY). Same machinery as NSW ----
  const vic = createVic();
  vicState = vic;
  if (process.env.VIC_KEY) {
    const vicLoad = () => loadVic(vic).then((r) => console.log(`[vic] ${r.stations} stations, ${r.trips} trips`))
      .catch((e) => { vic.error = e.message; console.log('[vic] timetable failed:', e.message); setTimeout(vicLoad, 30 * 60000); });
    setTimeout(vicLoad, 6 * 60000); // after Spain and NSW, so the big downloads don't overlap
    setInterval(() => { if (vic.dates.length && vic.dates[1] !== nswDate(Date.now())) vicLoad(); }, 10 * 60000);
    // Victoria allows 24 calls a minute per feed; every 30 s is 2
    setInterval(() => (vic.trips.size ? pollVicRt(vic).catch((e) => { vic.rtError = e.message; }) : null), 30000);
  } else vic.error = 'No Transport Victoria key yet (VIC_KEY in Railway)';
  const isVic = (code) => vic.stations.has(code);
  const withNsw = national;
  national = {
    ...withNsw,
    trains: (box, max = 600, only) => {
      const r = withNsw.trains(box, max, only);
      if (only || box.e < 140.5 || box.w > 150.5 || box.n < -39.5 || box.s > -33.5) return r;
      const extra = nswTrainsIn(vic, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isVic(crs) ? nswBoard(vic, crs, type) : /^VIC[A-Z0-9]+$/.test(crs) && !vic.stations.size ? { error: vic.error || 'The Melbourne timetable is still loading (a few minutes after an update). Try again shortly.' } : withNsw.board(crs, type)),
    train: (id) => (String(id).startsWith('vic:') ? nswTrain(vic, id) : withNsw.train(id)),
    service: (crs, type, id) => (String(id).startsWith('vic:') ? nswTrain(vic, id) : withNsw.service(crs, type, id))
  };

  // ---- Australia, Queensland: Translink (no key). Same machinery as NSW ----
  const qld = createQld();
  qldState = qld;
  {
    const qldLoad = () => loadQld(qld).then((r) => { qld.error = null; console.log(`[qld] ${r.stations} stations, ${r.trips} trips`); })
      .catch((e) => { qld.error = e.message; console.log('[qld] timetable failed:', e.message); setTimeout(qldLoad, 30 * 60000); });
    setTimeout(qldLoad, 9 * 60000); // after the other big timetables
    setInterval(() => { if (qld.dates.length && qld.dates[1] !== nswDate(Date.now(), 'Australia/Brisbane')) qldLoad(); }, 10 * 60000);
    setInterval(() => (qld.trips.size ? pollQldRt(qld).catch((e) => { qld.rtError = e.message; }) : null), 30000);
  }
  const isQld = (code) => qld.stations.has(code);
  const withVic = national;
  national = {
    ...withVic,
    trains: (box, max = 600, only) => {
      const r = withVic.trains(box, max, only);
      if (only || box.e < 151.5 || box.w > 154 || box.n < -28.5 || box.s > -26) return r;
      const extra = nswTrainsIn(qld, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isQld(crs) ? nswBoard(qld, crs, type) : /^QLD[A-Z0-9]+$/.test(crs) && !qld.stations.size ? { error: qld.error || 'The Brisbane timetable is still loading (a few minutes after an update). Try again shortly.' } : withVic.board(crs, type)),
    train: (id) => (String(id).startsWith('qld:') ? nswTrain(qld, id) : withVic.train(id)),
    service: (crs, type, id) => (String(id).startsWith('qld:') ? nswTrain(qld, id) : withVic.service(crs, type, id))
  };

  // ---- Norway: Entur (no key). Stations daily, positions every 20 s, boards and journeys on demand ----
  const nor = createNorway();
  noState = nor;
  {
    const noStations = () => loadNoStations(nor).then((n) => { nor.error = null; console.log(`[no] ${n} stations`); })
      .catch((e) => { nor.error = e.message; setTimeout(noStations, 15 * 60000); });
    noStations();
    setInterval(noStations, 24 * 3600000);
    const noPos = () => pollNoPositions(nor).catch((e) => { nor.posError = e.message; });
    noPos();
    setInterval(noPos, 20000);
  }
  const isNo = (code) => nor.stations.has(code);
  const withQld = national;
  national = {
    ...withQld,
    trains: (box, max = 600, only) => {
      const r = withQld.trains(box, max, only);
      if (only || box.e < 4.5 || box.w > 31.5 || box.n < 57.8 || box.s > 71.5) return r;
      const extra = norwegianTrainsIn(nor, box);
      return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
    },
    board: (crs, type) => (isNo(crs) ? noBoard(nor, crs, type) : withQld.board(crs, type)),
    train: (id) => (String(id).startsWith('no:') ? noTrain(nor, id) : withQld.train(id)),
    service: (crs, type, id) => (String(id).startsWith('no:') ? noTrain(nor, id) : withQld.service(crs, type, id))
  };

  // ---- New York (LIRR, Metro-North) and Prague (PID trains): public GTFS + live feeds, no keys ----
  // bounds: [south, west, north, east] where each network's trains can be
  const NETS = [
    { net: lirr, name: 'lirr', label: 'the MTA', bounds: [40.5, -74.1, 41.2, -71.8], delay: 11 * 60000 },
    { net: mnr, name: 'mnr', label: 'the MTA', bounds: [40.7, -74.3, 42.0, -72.8], delay: 12 * 60000 },
    { net: pid, name: 'pid', label: 'PID', bounds: [49.4, 13.3, 50.6, 15.6], delay: 13 * 60000 },
    ...(process.env.AT_KEY ? [{ net: akl, name: 'akl', label: 'Auckland Transport', bounds: [-37.4, 174.4, -36.6, 175.1], delay: 14 * 60000 }] : []),
    ...(process.env.METLINK_KEY ? [{ net: wlg, name: 'wlg', label: 'Metlink', bounds: [-41.4, 174.6, -40.6, 175.8], delay: 15 * 60000 }] : [])
  ];
  gtfsNets = NETS;
  for (const n of NETS) {
    n.net.start(n.delay, (m) => console.log(`[${n.name}] ${m}`));
    const prev = national;
    const re = new RegExp('^' + n.net.cfg.code + '[A-Z0-9]+$');
    national = {
      ...prev,
      trains: (box, max = 600, only) => {
        const r = prev.trains(box, max, only);
        const [S, W, N, E] = n.bounds;
        if (only || box.e < W || box.w > E || box.n < S || box.s > N) return r;
        const extra = nswTrainsIn(n.net, box);
        return { ...r, total: (r.total || 0) + extra.length, trains: [...(r.trains || []), ...extra].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99)).slice(0, max) };
      },
      board: (crs, type) => (n.net.stations.has(crs) ? nswBoard(n.net, crs, type) : re.test(crs) && !n.net.stations.size ? { error: n.net.error || 'This timetable is still loading (a few minutes after an update). Try again shortly.' } : prev.board(crs, type)),
      train: (id) => (String(id).startsWith(n.net.cfg.idp + ':') ? nswTrain(n.net, id) : prev.train(id)),
      service: (crs, type, id) => (String(id).startsWith(n.net.cfg.idp + ':') ? nswTrain(n.net, id) : prev.service(crs, type, id))
    };
  }

  // ---- Hong Kong: MTR next trains (no key). Boards only ----
  const hk = createHongKong();
  hkState = hk;
  {
    const hkLoad = () => loadHongKong(hk).then((n) => console.log(`[hk] ${n} stations`)).catch((e) => { hk.error = e.message; setTimeout(hkLoad, 5 * 60000); });
    hkLoad();
    setInterval(hkLoad, 7 * 24 * 3600000);
  }
  {
    const prev = national;
    national = {
      ...prev,
      board: (crs, type) => (hk.stations.has(crs) ? hkBoard(hk, crs, type) : prev.board(crs, type)),
      train: (id) => (String(id).startsWith('hk:') ? hkTrain() : prev.train(id)),
      service: (crs, type, id) => (String(id).startsWith('hk:') ? hkTrain() : prev.service(crs, type, id))
    };
  }
} else {
  const sim = createSim();
  raw = sim.raw;
  setInterval(() => { sim.tick(); schedulePush(); }, 4000);
  const nsim = createNationalSim();
  setInterval(() => nsim.tick(), 10000);
  national = { trains: (box) => nsim.trains(box), moves: nsim.moves, board: nsim.board, train: nsim.train, service: (crs, type, id) => nsim.service(crs, type, id) };
  console.log('No NR_USER / NR_PASS set — running on demo trains.');
}

// ---- live updates to connected phones ----
const view = () => buildView(raw, Date.now(), livePanels || undefined);
// Networks set up but whose stations or timetable haven't arrived yet (right after a restart the big
// timetables take a few minutes), so the app can say "still loading" rather than look broken.
function stillLoading() {
  if (raw.mode !== 'live') return [];
  const nets = [['Ireland', ieState], ['Eurostar', ezState], ['Finland', fiState], ['Netherlands', nlState], ['Spain', esState], ['Germany', deState], ['Sweden', seState],
    ['Switzerland', chState], ['Norway', noState], ['Sydney', nswState], ['Melbourne', vicState], ['Brisbane', qldState], ['Hong Kong', hkState],
    ...gtfsNets.map((n) => [{ pid: 'Prague', lirr: 'Long Island Rail Road', mnr: 'Metro-North', akl: 'Auckland', wlg: 'Wellington' }[n.name] || n.name, n.net])];
  return nets.filter(([, st]) => st && st.stations && st.stations.size === 0 && !(st.error && /No .* (key|token)/i.test(st.error))).map(([name]) => name);
}
// each phone gets only the panel it is showing (the rest by name only), at most every 2 seconds
const clients = new Map();
const forPanel = (v, i) => (i == null ? v : { ...v, panels: v.panels.map((p, j) => (j === i ? p : { name: p.name, subtitle: p.subtitle, area: p.area, tracks: [], note: 'Loading this panel…', stub: true })) });
let pushTimer = null;
function schedulePush() {
  if (pushTimer || !clients.size) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const v = view();
    const cache = new Map();
    for (const [res, i] of clients) {
      if (!cache.has(i)) cache.set(i, 'data: ' + JSON.stringify(forPanel(v, i)) + '\n\n');
      res.write(cache.get(i));
    }
  }, 2000);
}
setInterval(() => { for (const res of clients.keys()) res.write(': ping\n\n'); }, 20000);

// ---- http ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOW_ORIGIN || '*');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  cors(res);
  if (url.pathname === '/api/view') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(view()));
  }
  if (url.pathname === '/api/stream') {
    // compressed too, each message pushed out straight away (about a tenth of the data)
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
    if (gz) {
      const z = zlib.createGzip({ level: 6 });
      z.pipe(res);
      const socket = res;
      res = { write: (d) => { z.write(d); z.flush(zlib.constants.Z_SYNC_FLUSH); return true; }, end: () => z.end() };
      req.on('close', () => { z.destroy(); socket.destroy(); });
    }
    const pi = url.searchParams.has('panel') ? Math.max(0, Number(url.searchParams.get('panel')) || 0) : null;
    res.write('retry: 5000\n\ndata: ' + JSON.stringify(forPanel(view(), pi)) + '\n\n');
    clients.set(res, pi);
    req.on('close', () => clients.delete(res));
    return;
  }
  // replies are compressed when the phone accepts it (they shrink to about a sixth), which matters on mobile data
  const gzipOk = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const json = (code, body, extra = {}) => {
    const text = JSON.stringify(body);
    const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...extra };
    if (gzipOk && text.length > 1024) { res.writeHead(code, { ...head, 'Content-Encoding': 'gzip' }); return res.end(zlib.gzipSync(text, { level: 6 })); }
    res.writeHead(code, head); res.end(text);
  };
  const num = (k) => Number(url.searchParams.get(k));
  if (url.pathname === '/api/trains') {
    const box = { w: num('w'), s: num('s'), e: num('e'), n: num('n') };
    if (![box.w, box.s, box.e, box.n].every(Number.isFinite)) return json(400, { error: 'Need w, s, e, n' });
    const max = Math.max(1, Math.min(2500, num('max') || 600));
    // feedsAt: when Network Rail last sent anything, so the app can say when British data has stopped
    const r = national.trains(box, max, url.searchParams.get('only') || undefined);
    const feedsAt = Math.max(stats.lastTd || 0, stats.lastTrust || 0) || null;
    return json(200, r && r.mode === 'live' ? { ...r, feedsAt, serverNow: Date.now() } : r);
  }
  if (url.pathname === '/api/delays') {
    // Average delay by operator, across every Great Britain train running now with a live report.
    // Early trains count as 0 late; trains with no live delay figure are counted but not averaged.
    const res = national.trains({ w: -8.7, s: 49.8, e: 2.0, n: 61.0 }, 100000);
    const by = new Map();
    for (const t of res.trains || []) {
      if (t.country === 'ie' || t.country === 'tfl' || !t.toc) continue;
      const o = by.get(t.toc) || by.set(t.toc, { name: t.toc, code: t.tocCode || null, trains: 0, timed: 0, sum: 0, onTime: 0, late5: 0, late15: 0, cancelled: 0 }).get(t.toc);
      o.trains++;
      if (t.cancelled) { o.cancelled++; continue; }
      if (typeof t.delay !== 'number') continue;
      const d = Math.max(0, t.delay);
      o.timed++; o.sum += d;
      if (d <= 1) o.onTime++;
      if (d >= 5) o.late5++;
      if (d >= 15) o.late15++;
    }
    const operators = [...by.values()].map(({ sum, ...o }) => ({ ...o, avg: o.timed ? Math.round((sum / o.timed) * 10) / 10 : null }))
      .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || b.trains - a.trains);
    const all = operators.reduce((m, o) => ({ trains: m.trains + o.trains, timed: m.timed + o.timed, sum: m.sum + (o.avg || 0) * o.timed, late5: m.late5 + o.late5, cancelled: m.cancelled + o.cancelled }), { trains: 0, timed: 0, sum: 0, late5: 0, cancelled: 0 });
    return json(200, { mode: res.mode, at: new Date().toISOString(), overall: { trains: all.trains, timed: all.timed, avg: all.timed ? Math.round((all.sum / all.timed) * 10) / 10 : null, late5: all.late5, cancelled: all.cancelled }, operators });
  }
  if (url.pathname === '/api/moves') {
    const lat = num('lat'), lon = num('lon'), r = Math.min(50, num('km') || 15);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(400, { error: 'Need lat and lon' });
    return json(200, national.moves(lat, lon, r));
  }
  if (url.pathname === '/api/stations-extra') {
    // stations outside Great Britain the app can show. It's large and rarely changes: phones keep
    // their copy and only download it again when it has changed.
    const sig = [ieState, tflState, ezState, fiState, nlState, esState, deState, seState, chState, nswState, vicState, qldState, noState, ...gtfsNets.map((n) => n.net), hkState].map((x) => (x && x.stations ? x.stations.size : 0)).join('.') + '.' + Math.floor(Date.now() / 86400000);
    const tag = '"x' + sig + '"';
    if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache' }); return res.end(); }
    return json(200, { stations: [...(ieState ? ieState.stations.values() : []), ...(tflState ? [...tflState.stations.values()].map(({ lines, ...s }) => ({ ...s, lines, nLines: lines.length })) : []), ...(ezState ? [...ezState.stations.values()].map(({ id, tz, ...s }) => ({ ...s, name: s.name + ' (Eurostar)' })) : []), ...(fiState ? fiState.stations.values() : []), ...(nlState ? nlState.stations.values() : []), ...(esState ? [...esState.stations.values()].map(({ sid, ...s }) => s) : []), ...(deState ? [...deState.stations.values()].map(({ eva, ...s }) => s) : []), ...(seState ? [...seState.stations.values()].map(({ sig, ...s }) => s) : []), ...(chState ? [...chState.stations.values()].map(({ num, ...s }) => s) : []), ...(nswState ? [...nswState.stations.values()].map(({ sid, ...s }) => s) : []), ...(vicState ? [...vicState.stations.values()].map(({ sid, ...s }) => s) : []), ...(qldState ? [...qldState.stations.values()].map(({ sid, ...s }) => s) : []), ...(noState ? [...noState.stations.values()].map(({ nsr, ...s }) => s) : []), ...gtfsNets.flatMap((n) => [...n.net.stations.values()].map(({ sid, ...s }) => s)), ...(hkState ? [...hkState.stations.values()].map(({ code, lines, ...s }) => s) : [])] }, { ETag: tag, 'Cache-Control': 'no-cache' });
  }
  if (url.pathname === '/api/ni-raw') {
    // Fetch Translink's open data (or its Worldline backup) as the server sees it, to
    // check the format. Only these two sites, read-only, first 20,000 characters.
    const want = url.searchParams.get('u') || 'https://apis.opendatani.gov.uk/translink/';
    let target;
    try { target = new URL(want); } catch { return json(400, { error: 'Bad address' }); }
    if (!['apis.opendatani.gov.uk', 'tiger.worldline.global', 'tiger-api-portal.worldline.global'].includes(target.hostname)) return json(400, { error: 'Only Translink open data addresses' });
    fetch(target, { headers: { 'user-agent': 'MikesTrainTracker/1.0' }, signal: AbortSignal.timeout(15000) })
      .then(async (r) => {
        const text = await r.text();
        const out = { url: target.href, status: r.status, type: r.headers.get('content-type'), cached: r.headers.get('x-cached'), length: text.length };
        // grep: the snippets around a pattern, for finding the data addresses inside a big script
        const g = url.searchParams.get('grep');
        if (g) {
          const re = new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\|/g, '|'), 'gi');
          const hits = [];
          let m;
          while ((m = re.exec(text)) && hits.length < 30) hits.push(text.slice(Math.max(0, m.index - 60), m.index + 90));
          out.hits = hits;
        } else out.body = text.slice(0, 20000);
        json(200, out);
      })
      .catch((e) => json(200, { url: target.href, error: e.message }));
    return;
  }
  if (url.pathname === '/api/ni-probe') {
    // Find how Worldline's NI Railways site gets its data: the API addresses inside its
    // app, and what a few likely ones return. Read-only, Worldline's public site only.
    (async () => {
      const get = async (u, accept = 'application/json') => {
        try {
          const r = await fetch(u, { headers: { accept, origin: 'https://tiger.worldline.global', 'user-agent': 'Mozilla/5.0 MikesTrainTracker' }, signal: AbortSignal.timeout(10000) });
          const t = await r.text();
          return { url: u, status: r.status, type: r.headers.get('content-type'), body: t.slice(0, 1500) };
        } catch (e) { return { url: u, error: e.message }; }
      };
      const shell = await get('https://tiger.worldline.global/toc/NIR', 'text/html');
      const main = /src="(main\.[^"]+\.js)"/.exec(shell.body || '');
      let strings = [];
      if (main) {
        try {
          const js = await (await fetch('https://tiger.worldline.global/' + main[1], { signal: AbortSignal.timeout(10000) })).text();
          const found = new Set();
          for (const m of js.matchAll(/["'`]([^"'`\s]{0,80}(?:tiger-api|\/services|\/toc|\/stations?|\/api\/)[^"'`\s]{0,80})["'`]/g)) found.add(m[1]);
          strings = [...found].slice(0, 60);
        } catch (e) { strings = ['error: ' + e.message]; }
      }
      const tries = await Promise.all([
        'https://tiger-api-portal.worldline.global/toc/NIR',
        'https://tiger-api-portal.worldline.global/tocs/NIR',
        'https://tiger-api-portal.worldline.global/stations/NIR',
        'https://tiger-api-portal.worldline.global/toc/NIR/stations',
        'https://tiger-api-portal.worldline.global/services/BELFASTC',
        'https://tiger-api-portal.worldline.global/services/LEYTNMR'
      ].map((u) => get(u)));
      json(200, { main: main ? main[1] : null, strings, tries });
    })().catch((e) => json(200, { error: e.message }));
    return;
  }
  if (url.pathname === '/api/tfl-lines') return json(200, { lines: tflState && tflState.shapes ? Object.values(tflState.shapes) : [] });
  if (url.pathname === '/api/tfl-status') return json(200, { lines: tflState ? tflState.status : [] });
  if (url.pathname === '/api/tfl-debug') return json(200, tflState ? { stations: tflState.stations.size, lines: tflState.byLine.size, trains: tflState.trains.size, viaTrackernet: [...tflState.trains.values()].filter((t) => t.source === 'trackernet').length, at: tflState.at ? new Date(tflState.at).toISOString() : null, key: Boolean(process.env.TFL_KEY), trackernetKey: process.env.TFL_TRACKERNET_KEY ? 'own key' : 'using main key', trackernetAuth: trackernetAuth(), shapes: Object.keys(tflState.shapes || {}).length, byLine: [...tflState.trains.values()].reduce((m, t) => ((m[t.line] = (m[t.line] || 0) + 1), m), {}), error: tflState.error, status: tflState.status.slice(0, 4), sample: [...tflState.trains.values()].slice(0, 4).map(({ stops, ...t }) => ({ ...t, stops: stops ? stops.length : null })) } : { note: 'Not running (demo mode)' });
  const pm = /^\/api\/platforms\/([A-Za-z]{3})$/.exec(url.pathname);
  if (pm) {
    // which train is in which platform over the next two hours (live, from Darwin)
    if (!process.env.LDB_STAFF_KEY) return json(200, { error: 'The platform view needs the National Rail staff feed (LDB_STAFF_KEY).' });
    return platformsAt(pm[1].toUpperCase()).then((r) => json(200, r)).catch((e) => json(502, { error: 'Could not reach National Rail: ' + e.message }));
  }
  if (url.pathname === '/api/locations') {
    // search timing points (junctions, yards, loops, stations) by name or code
    if (!natState || !natState.tt || !natState.tt.loadedAt) return json(200, { results: [], note: 'Timetable still loading (or demo mode)' });
    return json(200, { results: searchLocations(natState.tt, url.searchParams.get('q')) });
  }
  const lm = /^\/api\/location\/([A-Za-z0-9]{2,8})$/.exec(url.pathname);
  if (lm) {
    if (!natState) return json(200, { error: 'Location boards need the live feed (not in demo mode).' });
    return json(200, locationBoard(natState, lm[1].toUpperCase()));
  }
  if (url.pathname === '/api/find-train') {
    // ?crs=GLC,GLQ&time=17:34 -> today's passenger trains booked to leave there at (or near) that time
    if (!natState) return json(200, { error: 'Finding a train needs the live feed (not in demo mode).' });
    const crs = String(url.searchParams.get('crs') || '').toUpperCase().split(',').filter((c) => /^[A-Z]{3}$/.test(c)).slice(0, 40);
    if (!crs.length) return json(400, { error: 'Pick a station.' });
    const day = Math.max(-1, Math.min(1, Number(url.searchParams.get('day')) || 0));
    const to = String(url.searchParams.get('to') || '').toUpperCase().split(',').filter((c) => /^[A-Z]{3}$/.test(c)).slice(0, 40);
    return json(200, findTrains(natState, crs, url.searchParams.get('time'), Date.now(), day, to));
  }
  if (url.pathname === '/api/lines-check') {
    // every Network line and Route preset, stretch by stretch (?problems=1 for just the stretches with a problem)
    if (!natState || !natState.tt || !natState.tt.loadedAt) return json(200, { note: natState ? 'Timetable still loading' : 'Demo mode' });
    const only = url.searchParams.get('problems');
    if (url.searchParams.get('short')) {
      // plain text, one line per problem stretch: easy to read or screenshot on a phone
      const rows = [...LINES.map((l) => ({ ...l, kind: 'network' })), ...PRESETS.map((p) => ({ ...p, kind: 'route' }))]
        .map((l) => ({ kind: l.kind, ...lineCheck(natState, l, bandOf) }))
        .flatMap((l) => l.stretches.filter((x) => x.problem).map((x) => `${l.kind === 'route' ? 'R ' : ''}${l.id}: ${x.from}-${x.to} (${x.pointsBetween} pts, ${x.trainsNow} now)`));
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(`${rows.length} problem stretches\n\n${rows.join('\n')}\n`);
    }
    const all = [...LINES.map((l) => ({ ...l, kind: 'network' })), ...PRESETS.map((p) => ({ ...p, kind: 'route' }))].map((l) => ({ kind: l.kind, ...lineCheck(natState, l, bandOf) }));
    return json(200, { at: new Date().toISOString(), lines: all.length, withProblems: all.filter((l) => l.problems).length,
      results: only ? all.filter((l) => l.problems).map((l) => ({ ...l, stretches: l.stretches.filter((x) => x.problem) })) : all });
  }
  if (url.pathname === '/api/route-trains') {
    // ?r=ecml:KGX-SVG-...;hml:GLQ-STG-... -> the trains on each line's stretches, placed by their
    // own timetable and TRUST reports (every timing point counts, not just the stations drawn)
    if (!natState || !natState.tt || !natState.tt.loadedAt) return json(200, { unsupported: true, note: natState ? 'Timetable still loading' : 'Demo mode' });
    const routes = {}, memo = new Map(), now = Date.now();
    for (const part of String(url.searchParams.get('r') || '').split(';').slice(0, 60)) {
      const [id, list] = part.split(':');
      const crs = String(list || '').split('-').filter((c) => /^[A-Z]{3}$/.test(c));
      if (!/^[\w~.-]{1,40}$/.test(id || '') || crs.length < 2) continue; // '~r' = the same route flipped
      routes[id] = url.searchParams.get('debug') ? lineDebug(natState, crs) : trainsOnLine(natState, crs, bandOf, now, memo) || [];
    }
    return json(200, { mode: 'live', at: new Date().toISOString(), routes });
  }
  if (url.pathname === '/api/ez-debug') return json(200, ezState ? { stations: ezState.stations.size, sample: [...ezState.stations.values()].slice(0, 4).map((s) => `${s.crs} ${s.name}`), trips: ezState.trips.size, timetableLoaded: ezState.loadedAt ? new Date(ezState.loadedAt).toISOString() : null, liveTrips: ezState.rt.size, alerts: ezState.alerts.length, liveAt: ezState.rtAt ? new Date(ezState.rtAt).toISOString() : null, error: ezState.error, liveError: ezState.rtError } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/nl-debug') return json(200, nlState ? { key: Boolean(process.env.NS_KEY), stations: nlState.stations.size, sample: [...nlState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), positions: nlState.vehicles.length, onMap: dutchTrainsIn(nlState, { w: 3, s: 50.5, e: 7.5, n: 54 }).length, positionsAt: nlState.vehAt ? new Date(nlState.vehAt).toISOString() : null, callsSinceStart: nlState.calls, error: nlState.error, positionsError: nlState.vehError, sampleOnMap: dutchTrainsIn(nlState, { w: 3, s: 50.5, e: 7.5, n: 54 }).slice(0, 2) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/es-debug') return json(200, esState ? { stations: esState.stations.size, sample: [...esState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trips: esState.trips.size, dates: esState.dates, timetableLoaded: esState.loadedAt ? new Date(esState.loadedAt).toISOString() : null, positions: esState.positions.size, delays: esState.delays.size, alerts: esState.alerts.length, liveAt: esState.rtAt ? new Date(esState.rtAt).toISOString() : null, error: esState.error, liveError: esState.rtError, memoryMB: Math.round(process.memoryUsage().rss / 1e6), sampleOnMap: spanishTrainsIn(esState, { w: -10, s: 35, e: 4.5, n: 44 }).slice(0, 2) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/de-debug') return json(200, deState ? { keys: Boolean(process.env.DB_CLIENT_ID && process.env.DB_API_KEY), stations: deState.stations.size, sample: [...deState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), boardsCached: deState.boards.size, callsSinceStart: deState.calls, error: deState.error } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/countries') return json(200, raw.mode !== 'live' ? { gb: true } : {
    gb: true, ie: Boolean(ieState && ieState.stations.size), ez: Boolean(ezState && ezState.stations.size), nl: Boolean(nlState && nlState.stations.size),
    de: Boolean(deState && deState.stations.size), es: Boolean(esState && esState.stations.size), se: Boolean(seState && seState.stations.size), ch: Boolean(chState && chState.stations.size), no: Boolean(noState && noState.stations.size), us: gtfsNets.some((n) => (n.name === 'lirr' || n.name === 'mnr') && n.net.stations.size), cz: gtfsNets.some((n) => n.name === 'pid' && n.net.stations.size), nz: gtfsNets.some((n) => (n.name === 'akl' || n.name === 'wlg') && n.net.stations.size), hk: Boolean(hkState && hkState.stations.size), au: Boolean((nswState && nswState.stations.size) || (vicState && vicState.stations.size) || (qldState && qldState.stations.size)), fi: Boolean(fiState && fiState.stations.size), loading: stillLoading() });
  if (url.pathname === '/api/se-debug') return json(200, seState ? { key: Boolean(process.env.TRAFIKVERKET_KEY), stations: seState.stations.size, sample: [...seState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), positions: seState.positions.length, positionsAt: seState.posAt ? new Date(seState.posAt).toISOString() : null, callsSinceStart: seState.calls, error: seState.error, positionsError: seState.posError, sampleOnMap: swedishTrainsIn(seState, { w: 10, s: 55, e: 25, n: 70 }).slice(0, 2) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/ch-debug') return json(200, chState ? { key: Boolean(process.env.SWISS_OJP_KEY), stations: chState.stations.size, stationSource: chState.stationSource, stationNote: chState.stationNote, sample: [...chState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), callsSinceStart: chState.calls, error: chState.error } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/ch-probe') return chProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/nsw-debug') return json(200, nswState ? { key: Boolean(process.env.NSW_KEY), stations: nswState.stations.size, sample: [...nswState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trips: nswState.trips.size, dates: nswState.dates, timetableLoaded: nswState.loadedAt ? new Date(nswState.loadedAt).toISOString() : null, positions: nswState.positions.size, onMapNow: nswTrainsIn(nswState, { s: -40, n: -25, w: 140, e: 155 }).length, updates: nswState.updates.size, alerts: nswState.alerts.length, liveAt: nswState.rtAt ? new Date(nswState.rtAt).toISOString() : null, feedErrors: Object.fromEntries(Object.entries(nswState.feeds).filter(([, v]) => v)), error: nswState.error, liveError: nswState.rtError, memoryMB: Math.round(process.memoryUsage().rss / 1e6) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/vic-debug') return json(200, vicState ? { key: Boolean(process.env.VIC_KEY), stations: vicState.stations.size, sample: [...vicState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trips: vicState.trips.size, dates: vicState.dates, timetableLoaded: vicState.loadedAt ? new Date(vicState.loadedAt).toISOString() : null, positions: vicState.positions.size, onMapNow: nswTrainsIn(vicState, { s: -40, n: -33, w: 140, e: 151 }).length, updates: vicState.updates.size, alerts: vicState.alerts.length, liveAt: vicState.rtAt ? new Date(vicState.rtAt).toISOString() : null, feedErrors: Object.fromEntries(Object.entries(vicState.feeds).filter(([, v]) => v)), error: vicState.error, liveError: vicState.rtError, memoryMB: Math.round(process.memoryUsage().rss / 1e6) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/qld-debug') return json(200, qldState ? { stations: qldState.stations.size, sample: [...qldState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trips: qldState.trips.size, dates: qldState.dates, gtfsUrl: qldState.gtfsUrl || null, timetableLoaded: qldState.loadedAt ? new Date(qldState.loadedAt).toISOString() : null, positions: qldState.positions.size, onMapNow: nswTrainsIn(qldState, { s: -29, n: -25, w: 151, e: 154 }).length, updates: qldState.updates.size, alerts: qldState.alerts.length, liveAt: qldState.rtAt ? new Date(qldState.rtAt).toISOString() : null, raw: qldState.raw || null, sampleTimetableTrip: [...qldState.trips.keys()][0] || null, feedErrors: Object.fromEntries(Object.entries(qldState.feeds).filter(([, v]) => v)), error: qldState.error, liveError: qldState.rtError, memoryMB: Math.round(process.memoryUsage().rss / 1e6) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/no-debug') return json(200, noState ? { stations: noState.stations.size, sample: [...noState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), positions: noState.positions.length, onMapNow: norwegianTrainsIn(noState, { s: 57, n: 72, w: 4, e: 32 }).length, positionsAt: noState.posAt ? new Date(noState.posAt).toISOString() : null, callsSinceStart: noState.calls, error: noState.error, posError: noState.posError } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/hk-debug') return json(200, hkState ? { stations: hkState.stations.size, osmPlaces: hkState.osmCount ?? null, unmatched: hkState.unmatched, sample: [...hkState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name} ${s.lat},${s.lon}`), calls: hkState.calls, error: hkState.error } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/nets-debug') return json(200, Object.fromEntries(gtfsNets.map((n) => [n.name, n.net.debug({ s: n.bounds[0], w: n.bounds[1], n: n.bounds[2], e: n.bounds[3] }, nswTrainsIn)])));
  if (url.pathname === '/api/probe5') return probe5().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/no-probe') return noProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/vic-probe') return vicProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/nsw-probe') return nswProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/se-probe') return seProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/de-probe') return deProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/es-probe') return esProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/nl-probe') return nlProbe().then((o) => json(200, o)).catch((e) => json(500, { error: e.message }));
  if (url.pathname === '/api/fi-debug') return json(200, fiState ? { stations: fiState.stations.size, sample: [...fiState.stations.values()].slice(0, 3).map((s) => `${s.crs} ${s.name}`), trains: fiState.trains.size, running: [...fiState.trains.values()].filter((t) => t.sum.running).length, withGps: fiState.gps.size, gpsAt: fiState.gpsAt ? new Date(fiState.gpsAt).toISOString() : null, trainsAt: fiState.at ? new Date(fiState.at).toISOString() : null, version: fiState.version, error: fiState.error, gpsError: fiState.gpsError, sampleOnMap: finnishTrainsIn(fiState, { w: 19, s: 59, e: 32, n: 71 }).slice(0, 3) } : { note: 'Not running (demo mode)' });
  if (url.pathname === '/api/ie-debug') return json(200, ieState ? { trains: ieState.trains.size, stations: ieState.stations.size, at: ieState.at ? new Date(ieState.at).toISOString() : null, error: ieState.error, feed: ieState.feed || null, sample: [...ieState.trains.values()].slice(0, 3) } : { note: 'Not running (demo mode)' });
  const tm = /^\/api\/train\/([A-Za-z0-9:%._ -]{4,80})$/.exec(decodeURIComponent(url.pathname));
  if (tm) {
    Promise.resolve(national.train(tm[1])).then((d) => json(200, d || { error: 'Unknown train' })).catch((e) => json(500, { error: e.message }));
    return;
  }
  const sd = /^\/api\/staff-debug\/([A-Za-z]{3})$/.exec(url.pathname);
  if (sd) {
    staffBoard(sd[1].toUpperCase(), { raw: true })
      .then((b) => { const svcs = (b && b.trainServices) || []; json(200, { ...b, trainServices: svcs.slice(0, 2), servicesShown: Math.min(2, svcs.length), servicesTotal: svcs.length }); })
      .catch((e) => json(500, { error: e.message }));
    return;
  }
  if (url.pathname === '/api/reasons-debug') return json(200, reasonsStatus());
  if (url.pathname === '/api/smart-find') {
    // how a station appears in Network Rail's SMART berth data, e.g. ?q=HULL
    if (!smartNames) return json(200, { note: 'SMART not loaded yet (or demo mode)' });
    const q = (url.searchParams.get('q') || '').toUpperCase().replace(/[^A-Z0-9& ]/g, '').trim(); // ignore stray punctuation
    return json(200, { q, matches: smartNames.filter((m) => !q || m.stanme.toUpperCase().includes(q) || m.stanox === q).slice(0, 40) });
  }
  if (url.pathname === '/api/panel-debug') {
    if (!panelDebug) return json(200, { note: 'Demo mode' });
    const id = url.searchParams.get('id');
    if (id) return json(200, panelDebug[id] || { note: 'Still loading SMART, or no such panel. Panels: ' + STATION_PANELS.map((p) => p.id).join(', ') });
    return json(200, Object.fromEntries(Object.entries(panelDebug).map(([k, v]) => [k, { areas: v.areas, stationRows: v.stationRows, built: v.built, more: `/api/panel-debug?id=${k}` }])));
  }
  const sv = /^\/api\/service\/([A-Za-z0-9]{3,14})$/.exec(url.pathname);
  if (sv) {
    const type = url.searchParams.get('type') === 'arr' ? 'arr' : 'dep';
    Promise.resolve(national.service(sv[1].toUpperCase(), type, url.searchParams.get('id') || ''))
      .then((d) => json(200, d)).catch((e) => json(502, { error: e.message }));
    return;
  }
  const bm = /^\/api\/board\/([A-Za-z0-9]{3,14})$/.exec(url.pathname);
  if (bm) {
    const type = url.searchParams.get('type') === 'arr' ? 'arr' : 'dep';
    Promise.resolve(national.board(bm[1].toUpperCase(), type))
      .then((b) => json(b.error ? (b.needsKey ? 503 : 502) : 200, b))
      .catch((e) => json(502, { error: (fiState && fiState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Fintraffic: ' : nlState && nlState.stations.has(bm[1].toUpperCase()) ? 'Could not reach NS: ' : esState && esState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Renfe: ' : deState && deState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Deutsche Bahn: ' : seState && seState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Trafikverket: ' : chState && chState.stations.has(bm[1].toUpperCase()) ? 'Could not reach the Swiss data service: ' : nswState && nswState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Transport for NSW: ' : vicState && vicState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Transport Victoria: ' : qldState && qldState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Translink: ' : noState && noState.stations.has(bm[1].toUpperCase()) ? 'Could not reach Entur: ' : gtfsNets.some((n) => n.net.stations.has(bm[1].toUpperCase())) ? 'Could not reach the live data service: ' : 'Could not reach National Rail: ') + e.message }));
    return;
  }
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ mode: raw.mode, trains: Object.keys(raw.trains).length, berths: Object.keys(raw.berths).length, clients: clients.size, ...stats,
      // plain-English feed state, and what the watchdog has done
      lastTdAt: stats.lastTd ? new Date(stats.lastTd).toISOString() : null, lastTrustAt: stats.lastTrust ? new Date(stats.lastTrust).toISOString() : null,
      feedsMinutesQuiet: stats.lastTd || stats.lastTrust ? Math.round((Date.now() - Math.max(stats.lastTd || 0, stats.lastTrust || 0)) / 60000) : null,
      watchdog: feedCtl ? { connects: feedCtl.status.connects, restarts: feedCtl.status.restarts, lastRestart: feedCtl.status.lastRestart ? new Date(feedCtl.status.lastRestart).toISOString() : null, lastReason: feedCtl.status.lastReason } : null }));
  }
  // static app files
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (!p) p = 'index.html';
  const file = path.join(APP_DIR, p);
  if (!file.startsWith(APP_DIR)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (serr, st) => {
    if (serr || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    // no-cache + a version tag: phones check for a newer version each time (updates show straight
    // away) but only download a file again when it has changed
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const head = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      // text files go compressed (the railway lines file is about a quarter the size)
      if (/\.(js|css|html|json|svg|webmanifest)$/.test(file) && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && buf.length > 1024) {
        const key = file + etag;
        let gz = gzCache.get(key);
        if (!gz) { gz = zlib.gzipSync(buf); gzCache.set(key, gz); if (gzCache.size > 200) gzCache.delete(gzCache.keys().next().value); }
        res.writeHead(200, { ...head, 'Content-Encoding': 'gzip' });
        return res.end(gz);
      }
      res.writeHead(200, head);
      res.end(buf);
    });
  });
});

const gzCache = new Map();
server.listen(PORT, () => console.log(`Train tracker on http://localhost:${PORT} (${raw.mode} mode)`));
