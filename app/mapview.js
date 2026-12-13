// The Map tab: a real zoomable map of every train, a station search, a
// "where am I" arrow, station boards, and areas to keep an eye on.
// Zoomed out you see every train as a dot coloured by delay; zoom in and
// they become headcode chips, and stations appear.

import * as api from './api.js';
import { STATIONS } from './stations.js';
import { BY_CRS, nearest, searchStations } from './geo.js';
import { routeFromStops } from './route.js';
import { statusSheet } from './tflstatus.js';
import { findTrainSheet } from './findsheet.js';
import { COUNTRIES, flagSVG } from './countries.js';
import { opBadge, esc, hhmm, lateText, shortLate, bandOf, openSheet, updateSheet, sheetOpen, closeCustomSheet, loadList, saveList, toast, boardHTML, luBoardHTML, textOn } from './ui.js';

const AREAS_KEY = 'mtt.areas';
const STATIONS_KEY = 'mtt.stations';
const COLORS = { ok: '#8FB0F0', mid: '#F59E42', bad: '#F2555A', none: '#C9D3E8' };
const CHIP_ZOOM = 11;      // headcode chips from here in
const STATION_ZOOM = 11;   // station dots from here in
const LABEL_ZOOM = 13;     // station names from here in

let map, trainLayer, stationLayer, meLayer, pathLayer, luLineLayer;
let railLayer = null;
let started = false;
let refreshTimer, sheetTimer;

export function showMap() {
  if (!started) start();
  setTimeout(() => map.invalidateSize(), 0);
}

function start() {
  started = true;
  if (!window.L) {
    document.getElementById('map').innerHTML = '<div class="empty" style="padding:24px">The map could not load. Check your connection and reopen the app.</div>';
    return;
  }
  map = L.map('map', { zoomControl: false, attributionControl: true, minZoom: 5, maxZoom: 17, worldCopyJump: false })
    .setView([53.0, -1.6], 6);
  // Base map: OpenFreeMap's 'Fiord' style (OpenStreetMap data; free, no key, no limits), drawn by
  // MapLibre and dimmed over Vouch navy in style.css. If the phone can't draw it, OpenStreetMap's
  // own map, darkened, so there's always a map.
  const osmFallback = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, className: 'osm-dark',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  let gl = null; // the MapLibre map, when the vector map is drawing
  try {
    if (!L.maplibreGL || !window.maplibregl) throw new Error('MapLibre not loaded');
    const base = L.maplibreGL({
      style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#102347' } }] }, // navy until the map arrives
      attributionControl: false, // credits are set on the map below (the bridge would blank them)
    }).addTo(map);
    gl = base.getMaplibreMap();
    window.mttMap = gl; // for checking from the browser console
    map.attributionControl.addAttribution('<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>, <a href="https://www.naturalearthdata.com/" target="_blank">Natural Earth</a>');
    // the map's own colours darkened towards navy (rather than dimming the whole picture, which
    // would dim the gold tracks too)
    gl.setStyle('https://tiles.openfreemap.org/styles/fiord', { diff: false, transformStyle: (prev, next) => darkenStyle(next, 0.62) });
  } catch (e) { console.log('[map] vector map unavailable, using OpenStreetMap tiles:', e.message); osmFallback(); }

  // Tracks, one gold line per route, from real mapped railways:
  //  - zoomed out (below zoom 8): Natural Earth's railway map (public domain), simplified for this scale
  //    (zoom here is MapLibre's; the app's Leaflet zoom is one higher)
  //  - zoom 8 and in: the map's own OpenStreetMap railways (main lines simplified to zoom 12, every
  //    track from zoom 13)
  // Without the vector map, OpenRailwayMap's tiles instead.
  const GOLD = '#E3B53A';
  const RAIL_LAYERS = [
    // A clean hand-over at zoom 8, no crossfade: the two maps' lines don't sit in exactly the same place,
    // so showing both (Leaflet's zoom 9 is MapLibre's 8, right in the old fade) drew doubled 'ghost' lines.
    { id: 'mtt-rail-lo', type: 'line', source: 'mtt-ne-rail', maxzoom: 8,
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: { 'line-color': GOLD, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 7, 0.8], 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1, 5, 1.6, 8, 2.2] } },
    { id: 'mtt-rail', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 8,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: { 'line-color': GOLD, 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.2, 11, 2.6, 14, 3, 17, 4] } }
  ];
  let railsOn = false;
  try { railsOn = localStorage.getItem('mtt-rails') === '1'; } catch { /* private browsing */ }
  const railBtn = document.getElementById('rails');
  const showGlRails = () => {
    if (!gl) return false;
    if (!glStyleReady) return false; // added once the map's style has loaded
    if (!gl.getSource('mtt-ne-rail')) gl.addSource('mtt-ne-rail', { type: 'geojson', data: 'rail-lines.json' });
    const firstLabel = (gl.getStyle().layers || []).find((l) => l.type === 'symbol');
    for (const layer of RAIL_LAYERS) if (!gl.getLayer(layer.id)) gl.addLayer(layer, firstLabel ? firstLabel.id : undefined); // under place names
    for (const layer of RAIL_LAYERS) gl.setLayoutProperty(layer.id, 'visibility', railsOn ? 'visible' : 'none');
    return true;
  };
  let glStyleReady = false;
  // the real map (not the navy placeholder) has loaded: its OpenStreetMap source is there
  if (gl) gl.on('style.load', () => { if (!gl.getSource('openmaptiles')) return; glStyleReady = true; showGlRails(); });
  if (!gl) {
    map.createPane('rails').style.zIndex = 250;
    railLayer = L.tileLayer('https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png', {
      subdomains: 'abc', maxZoom: 19, pane: 'rails', className: 'rail-tiles',
      attribution: 'Tracks: <a href="https://www.openrailwaymap.org/">OpenRailwayMap</a> (CC-BY-SA)'
    });
  }
  const setRails = (on) => {
    railsOn = on;
    if (gl) showGlRails();
    else if (on) railLayer.addTo(map); else railLayer.remove();
    railBtn.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem('mtt-rails', on ? '1' : '0'); } catch { /* fine */ }
  };
  setRails(railsOn);
  railBtn.addEventListener('click', () => setRails(!railsOn));
  map.createPane('lulines').style.zIndex = 390; // Tube lines sit under the stops and trains
  luLineLayer = L.layerGroup().addTo(map);
  stationLayer = L.layerGroup().addTo(map);
  pathLayer = L.layerGroup().addTo(map);
  trainLayer = L.layerGroup().addTo(map);
  meLayer = L.layerGroup().addTo(map);
  map.on('moveend', () => { drawStations(); loadTrains(); });
  map.on('zoomend', drawLuLines);
  drawLuLines();
  refreshTimer = setInterval(() => loadTrains('timer'), 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadTrains(); });
  loadTrains();
  wireSearch();
  document.getElementById('locate').addEventListener('click', locate);
  document.getElementById('zoom-in').addEventListener('click', () => map.zoomIn());
  document.getElementById('zoom-out').addEventListener('click', () => map.zoomOut());
  drawAreas();
}

// ---------- London Underground view ----------
// The main map is the railway; the LU button switches the map to Tube, DLR and trams only.
let luMode = false;
try { luMode = localStorage.getItem('mtt.lu') === '1'; } catch { /* default off */ }
const luBtn = document.getElementById('lu-btn');
function setLu(on) {
  luMode = on;
  try { localStorage.setItem('mtt.lu', on ? '1' : '0'); } catch { /* not saved */ }
  luBtn.setAttribute('aria-pressed', String(on));
  luBtn.setAttribute('aria-label', on ? 'Back to the railway map' : 'Show the London Underground only');
  document.body.classList.toggle('lu-mode', on);
  drawLinePicker();
  if (selected) clearSelection();
  if (!map) return;
  // jump to London the first time the Tube view is opened somewhere else
  if (on && !L.latLngBounds([[51.28, -0.6], [51.72, 0.35]]).contains(map.getCenter())) map.setView([51.512, -0.12], 12);
  drawLuLines();
  drawStations();
  loadTrains();
}

// The Tube lines drawn in their own colours, from TfL's route data (only in the LU view)
let luShapes = null;
async function drawLuLines() {
  if (!map || !luLineLayer) return;
  luLineLayer.clearLayers();
  if (!luMode) return;
  if (!luShapes) { luShapes = await api.tflLines().catch(() => null); if (!luShapes || !luMode) return; luLineLayer.clearLayers(); }
  const z = map.getZoom(), w = z >= 15 ? 6 : z >= 13 ? 4.5 : 3;
  for (const l of luShapes.lines || []) {
    if (luLines.length && !luLines.includes(l.id)) continue;
    for (const p of l.paths) L.polyline(p, { pane: 'lulines', color: l.color, weight: w, opacity: luLines.length ? 0.95 : 0.8, interactive: false }).addTo(luLineLayer);
  }
}
// Line filter: pick up to 3 lines to show on their own (none picked = every line)
export const LU_LINES = {
  bakerloo: { short: 'BAK', name: 'Bakerloo', color: '#B36305' }, central: { short: 'CEN', name: 'Central', color: '#E32017' },
  circle: { short: 'CIR', name: 'Circle', color: '#FFD300' }, district: { short: 'DIS', name: 'District', color: '#00782A' },
  'hammersmith-city': { short: 'H&C', name: 'Hammersmith & City', color: '#F3A9BB' }, jubilee: { short: 'JUB', name: 'Jubilee', color: '#A0A5A9' },
  metropolitan: { short: 'MET', name: 'Metropolitan', color: '#9B0056' }, northern: { short: 'NOR', name: 'Northern', color: '#000000' },
  piccadilly: { short: 'PIC', name: 'Piccadilly', color: '#003688' }, victoria: { short: 'VIC', name: 'Victoria', color: '#0098D4' },
  'waterloo-city': { short: 'W&C', name: 'Waterloo & City', color: '#95CDBA' }, dlr: { short: 'DLR', name: 'DLR', color: '#00A4A7' },
  tram: { short: 'TRM', name: 'Trams', color: '#84B817' }
};
const MAX_LINES = 3;
let luLines = [];
try { luLines = JSON.parse(localStorage.getItem('mtt.lulines') || '[]').filter((l) => LU_LINES[l]).slice(0, MAX_LINES); } catch { /* none */ }
const $lines = document.getElementById('lu-lines');
// little "hats" above and below the list when there are more lines to scroll to
const $up = document.getElementById('lu-up'), $down = document.getElementById('lu-down');
function moreArrows() {
  const can = luMode && !$lines.hidden;
  $up.hidden = !can || $lines.scrollTop <= 2;
  $down.hidden = !can || $lines.scrollTop + $lines.clientHeight >= $lines.scrollHeight - 2;
}
$lines.addEventListener('scroll', moreArrows, { passive: true });
window.addEventListener('resize', moreArrows);
if (window.ResizeObserver) new ResizeObserver(moreArrows).observe($lines); // e.g. coming back to the Map tab
$up.addEventListener('click', () => $lines.scrollBy({ top: -$lines.clientHeight * 0.7, behavior: 'smooth' }));
$down.addEventListener('click', () => $lines.scrollBy({ top: $lines.clientHeight * 0.7, behavior: 'smooth' }));
// line status button (LU view): an amber dot when any line has problems
const $stat = document.getElementById('lu-status');
$stat.addEventListener('click', () => statusSheet());
async function statusDot() {
  $stat.hidden = !luMode;
  if (!luMode) return;
  const r = await api.tflStatus().catch(() => null);
  const bad = r && r.lines ? r.lines.filter((l) => l.severity !== 10).length : 0;
  $stat.innerHTML = $stat.innerHTML.replace(/<span class="dot"><\/span>/, '') + (bad ? '<span class="dot"></span>' : '');
  $stat.setAttribute('aria-label', bad ? `London line status: ${bad} line${bad === 1 ? '' : 's'} with problems` : 'London line status: good service');
}
setInterval(() => { if (luMode && !document.hidden) statusDot(); }, 120000);
function drawLinePicker() {
  $lines.hidden = !luMode;
  statusDot();
  requestAnimationFrame(moreArrows);
  if (!luMode) return;
  $lines.innerHTML = `<button class="lul all" data-line="" aria-pressed="${!luLines.length}">All</button>` +
    Object.entries(LU_LINES).map(([id, l]) => `<button class="lul" data-line="${id}" aria-pressed="${luLines.includes(id)}" aria-label="${esc(l.name)}" style="--lc:${l.color};--lt:${textOn(l.color)}"><i></i>${esc(l.short)}</button>`).join('');
}
$lines.addEventListener('click', (e) => {
  const b = e.target.closest('[data-line]');
  if (!b) return;
  const id = b.dataset.line;
  if (!id) luLines = [];
  else if (luLines.includes(id)) luLines = luLines.filter((x) => x !== id);
  else if (luLines.length >= MAX_LINES) { toast(`Up to ${MAX_LINES} lines at a time. Tap one to remove it.`); return; }
  else luLines = [...luLines, id];
  try { localStorage.setItem('mtt.lulines', JSON.stringify(luLines)); } catch { /* not saved */ }
  if (selected && luLines.length && selected.line && !luLines.includes(selected.line)) clearSelection();
  drawLinePicker();
  if (map) { drawLuLines(); drawStations(); if (lastRes) drawTrains(lastRes); }
});

// The LU button works on the Map (switches to the Underground map) and on Network (jumps to Tube status)
luBtn.addEventListener('click', () => {
  const tab = document.body.dataset.tab;
  if (tab === 'network') { window.dispatchEvent(new CustomEvent('mtt:tubemap')); return; }
  if (tab === 'map') setLu(!luMode);
});
export const isLuMode = () => luMode;
luBtn.setAttribute('aria-pressed', String(luMode));
document.body.classList.toggle('lu-mode', luMode);
drawLinePicker();

// ---------- trains ----------
let loading = false;
let tick = 0;
async function loadTrains(e) {
  if (loading || !map) return;
  // nothing while the app is in the background or the map isn't on screen (saves mobile data)
  if (document.hidden || document.getElementById('mapview').hidden) return;
  // zoomed right out (hundreds of trains), every 30 seconds instead of 15
  if (e === 'timer' && lastRes && (lastRes.trains || []).length > 250 && (++tick % 2)) return;
  loading = true;
  try {
    const b = map.getBounds();
    const res = await api.trains({ w: b.getWest(), s: b.getSouth(), e: b.getEast(), n: b.getNorth() }, undefined, luMode ? 'tfl' : undefined);
    drawTrains(res);
  } catch { /* keep the last picture */ }
  loading = false;
}

let lastRes = null;
function drawTrains(res) {
  if (res && res.error) {
    // Never leave old positions up as if they were current
    lastRes = null;
    trainLayer.clearLayers();
    document.getElementById('map-count').innerHTML = `<span class="pill wait c-bad">${res.offline ? 'Offline' : 'No data'}</span> ${esc(res.error)}`;
    return;
  }
  // every country's trains coloured the same way: by how late they are (no live delay: the pale dot)
  for (const t of res.trains || []) if (!t.band && !t.color) t.band = bandOf(t.delay, t.cancelled);
  lastRes = res;
  trainLayer.clearLayers();
  const z = map.getZoom();
  const list = (res.trains || []).filter((t) => !luMode || !luLines.length || luLines.includes(t.line));
  if (z >= CHIP_ZOOM) {
    // Trains drawn on top of each other (e.g. waiting at the same station) become one bubble
    // the selected train always gets its own chip, on top
    const sel = selected && list.find((t) => t.id === selected.id);
    for (const group of groupByScreen(list.filter((t) => t !== sel), 34)) {
      if (group.length === 1) drawChip(group[0]);
      else drawGroup(group);
    }
    if (sel) drawChip(sel);
  } else {
    for (const t of list) {
      const c = t.color || COLORS[t.band] || COLORS.none;
      const sel = selected && selected.id === t.id;
      L.circleMarker([t.lat, t.lon], { radius: sel ? 8 : z <= 7 ? 3 : 5, color: sel ? '#E3B53A' : '#0C1B38', weight: sel ? 3 : 1, fillColor: c, fillOpacity: 0.95 })
        .on('click', () => selectTrain(t)).addTo(trainLayer);
    }
  }
  const count = document.getElementById('map-count');
  const total = luMode && luLines.length ? list.length : res.total || 0;
  const shown = list.length < total ? `${list.length} of ${total}` : `${list.length}`;
  const late = list.filter((t) => t.band === 'mid' || t.band === 'bad').length;
  // Network Rail's feeds stopped? Say so instead of 'Live' (British trains would be frozen where they were)
  const quietMin = res.mode === 'live' && res.feedsAt ? Math.round(((res.serverNow || Date.now()) - res.feedsAt) / 60000) : 0;
  const stale = quietMin >= 5;
  const pill = stale ? `<span class="pill stale" title="No updates from Network Rail since ${hhmmLocal(res.feedsAt)}">GB data stopped ${hhmmLocal(res.feedsAt)}</span>`
    : `<span class="pill ${res.mode === 'live' ? 'live' : 'demo'}">${res.mode === 'live' ? 'Live' : 'Demo'}</span>`;
  count.innerHTML = `${pill} ${luMode ? (luLines.length ? esc(luLines.map((l) => LU_LINES[l].short).join(' · ')) + ' · ' : 'Underground · ') : ''}${shown} train${total === 1 ? '' : 's'} in view${luMode ? '' : ` · <span class="c-mid">${late} late</span>`}${list.length < total ? ' · zoom in for all' : ''}<span class="chev" aria-hidden="true">▾</span>`;
}

function groupByScreen(list, px) {
  const groups = [];
  for (const t of list) {
    const pt = map.latLngToContainerPoint([t.lat, t.lon]);
    const g = groups.find((x) => Math.abs(x.pt.x - pt.x) < px * 3.4 && Math.abs(x.pt.y - pt.y) < px * 1.2);
    if (g) g.items.push(t); else groups.push({ pt, items: [t] });
  }
  return groups.map((g) => g.items);
}

const RANK = { bad: 3, mid: 2, ok: 1, none: 0 };
function drawChip(t) {
  const c = COLORS[t.band] || COLORS.none;
  const icon = L.divIcon({
    className: 'tchip-wrap',
    // TfL trains have no "minutes late": they carry their line's colour instead
    html: t.color
      ? `<span class="tchip line${selected && selected.id === t.id ? ' sel' : ''}"><b style="background:${t.color};color:${['#FFD300', '#F3A9BB', '#A0A5A9', '#95CDBA', '#84B817'].includes(t.color) ? '#0B0D12' : '#FFFFFF'}">${esc(t.code)}</b><i>${esc(t.next ? '→ ' + t.next : '')}</i></span>`
      : `<span class="tchip${selected && selected.id === t.id ? ' sel' : ''}"><b>${esc(t.code)}</b><i style="background:${c}">${esc(shortLate(t.delay, t.cancelled))}</i></span>`,
    iconSize: null, iconAnchor: [0, 14]
  });
  L.marker([t.lat, t.lon], { icon, keyboard: true, title: t.color ? `${t.toc} line train, ${t.last || ''}` : `${t.code} ${lateText(t.delay, t.cancelled)}` })
    .on('click', () => selectTrain(t)).addTo(trainLayer);
}

function drawGroup(items) {
  const worst = items.reduce((w, t) => (RANK[t.band] > RANK[w.band] ? t : w), items[0]);
  const late = items.filter((t) => t.band === 'mid' || t.band === 'bad').length;
  const lat = items.reduce((s, t) => s + t.lat, 0) / items.length, lon = items.reduce((s, t) => s + t.lon, 0) / items.length;
  const icon = L.divIcon({
    className: 'tchip-wrap',
    html: `<span class="tgroup"><b>${items.length} trains</b>${late ? `<i style="background:${COLORS[worst.band]}">${late} late</i>` : ''}</span>`,
    iconSize: null, iconAnchor: [0, 14]
  });
  L.marker([lat, lon], { icon, keyboard: true, title: `${items.length} trains here` })
    .on('click', () => groupSheet(items)).addTo(trainLayer);
}

// The trains-in-view list behind the Live pill: most late first, capped when zoomed out
const LIST_CAP = 50;
function listSheet() {
  if (!lastRes) return;
  const all = [...(lastRes.trains || [])].sort((a, b) => RANK[b.band] - RANK[a.band] || (b.delay ?? 0) - (a.delay ?? 0) || a.code.localeCompare(b.code));
  const items = all.slice(0, LIST_CAP);
  const more = (lastRes.total || all.length) - items.length;
  const rows = items.map((t) => {
    const bd = bandOf(t.delay, t.cancelled);
    const where = t.dest ? 'to ' + t.dest : t.next ? 'next ' + t.next : t.last ? 'at ' + t.last : '';
    return `<button class="row" data-act="train" data-arg="${esc(t.id)}"><span class="hc b-${bd}">${esc(t.code)}</span>
      <span class="what">${esc(where)}${t.toc ? `<small class="sub-line">${opBadge(t.toc)}${esc(t.toc)}</small>` : ''}</span><span class="mins c-${bd}">${esc(shortLate(t.delay, t.cancelled))}</span></button>`;
  }).join('');
  openSheet(`<div class="st-head"><div><div class="meta">${lastRes.mode === 'live' ? 'Live' : 'Demo'} · ${luMode ? 'London Underground' : 'most late first'}</div><h2 id="sheet-title">${lastRes.total || 0} trains in view</h2></div></div>
    <div class="sheet-body list flush">${rows || '<div class="empty">No trains in view. Zoom out or move the map.</div>'}
    ${more > 0 ? `<p class="note">Showing the ${items.length} most late. Zoom in to see the other ${more}.</p>` : ''}</div>`, {
    train: (id) => { const t = items.find((x) => x.id === id); if (t) { closeCustomSheet(); selectTrain(t); } }
  }, null, luMode ? 'lu' : null);
}
document.getElementById('map-count').addEventListener('click', listSheet);

// The time on the left of the "x trains" list: when it's due to leave (or arrive, if it ends
// here) from the timetable, or when it left. Tube trains: when due at the next station.
function dueHTML(t, bd) {
  const d = t.due;
  if (d && d.type === 'left') return `<span class="gtime"><b>${esc(d.time)}</b><small>left</small></span>`;
  if (d && d.booked) return `<span class="gtime"><b${d.expected ? ' class="was"' : ''}>${esc(d.booked)}</b>${d.expected ? `<small class="c-${bd}">exp ${esc(d.expected)}</small>` : `<small>${d.type === 'arr' ? 'arr' : 'dep'}</small>`}</span>`;
  if (t.country === 'tfl') return '<span class="gtime"></span>'; // the Tube has no timetable per train
  return '<span class="gtime"><b class="c-none">–</b><small>no time</small></span>';
}

export function groupSheet(items) {
  const here = items[0].last;
  // in time order, like a departure board (trains with no time at the end)
  const tkey = (t) => (t.due && (t.due.time || t.due.booked)) || '99:99';
  const rows = [...items].sort((a, b) => tkey(a).localeCompare(tkey(b)) || RANK[b.band] - RANK[a.band]).map((t) => {
    const bd = bandOf(t.delay, t.cancelled);
    return `<button class="row grow" data-act="train" data-arg="${esc(t.id)}">${dueHTML(t, bd)}
      <span class="what">${esc(t.dest ? 'to ' + t.dest : t.next ? 'next ' + t.next : 'at ' + t.last)}${t.toc ? `<small class="sub-line">${opBadge(t.toc)}${esc(t.toc)}</small>` : ''}</span>
      <span class="gright"><span class="mins c-${bd}">${esc(shortLate(t.delay, t.cancelled))}</span>${t.code ? `<small class="hc-small">${esc(t.code)}</small>` : ''}</span></button>`;
  }).join('');
  openSheet(`<div class="st-head"><div><div class="meta">${items.length} trains</div><h2 id="sheet-title">${esc(here ? 'At or near ' + here : 'Trains here')}</h2></div></div>
    <div class="sheet-body list flush">${rows}</div>`, {
    train: (id) => { const t = items.find((x) => x.id === id); if (t) { closeCustomSheet(); selectTrain(t); } }
  }, null, luMode ? 'lu' : null);
}

// ---------- selecting a train: its route so far on the map ----------
// First tap: the stations it has reported at since it started, joined up and highlighted.
// Tap it again (or its headcode in the bar) for the full train screen. "Clear map" removes it.
let selected = null, selTimer = null;
// the selected train's route: warm ivory over a navy edge, so it stands out from the gold track lines
const ROUTE = '#F3E7C9', ROUTE_CASE = '#0C1B38';
function selectTrain(t, open = false) {
  if (selected && selected.id === t.id && !open) return trainSheet(t);
  selected = t;
  drawSelBar(null);
  loadPath(true);
  clearInterval(selTimer);
  selTimer = setInterval(() => { if (!document.hidden) loadPath(false); }, 30000);
  if (lastRes) drawTrains(lastRes);
  if (open) trainSheet(t);
}
// From any train screen: show this train on the map, with its route so far
export function focusTrain(t) {
  if (!started) start();
  setTimeout(() => { map.invalidateSize(); selected = null; selectTrain(t); }, 50);
}
async function loadPath(fit) {
  if (!selected) return;
  const id = selected.id;
  const d = await api.train(id).catch(() => null);
  if (!selected || selected.id !== id) return;
  pathLayer.clearLayers();
  const pts = d && !d.error && d.path ? d.path : [];
  // where it is now, if it has moved on from the last reported station
  const now = lastRes && (lastRes.trains || []).find((x) => x.id === id);
  // Trains outside Britain have no station-by-station reports: their route comes from the stops on
  // the train page (known stations only), solid where the train has been and dashed for the rest.
  const ahead = [];
  if (!pts.length && d && !d.error && d.stops) {
    for (const s of d.stops) {
      const st = s.crs && BY_CRS.get(s.crs);
      if (!st || s.cancelled) continue;
      const at = typeof s.actual === 'number' ? s.actual : null;
      (s.state === 'passed' ? pts : ahead).push({ lat: st.lat, lon: st.lon, name: st.name, at, time: s.actual || s.expected || s.booked });
    }
  }
  const line = pts.map((p) => [p.lat, p.lon]);
  if (now && (!line.length || line[line.length - 1][0] !== now.lat || line[line.length - 1][1] !== now.lon)) line.push([now.lat, now.lon]);
  const rest = ahead.map((p) => [p.lat, p.lon]);
  if (rest.length && line.length) rest.unshift(line[line.length - 1]);
  if (rest.length > 1) {
    L.polyline(rest, { color: ROUTE_CASE, weight: 8, opacity: 0.75, interactive: false }).addTo(pathLayer);
    L.polyline(rest, { color: ROUTE, weight: 3, opacity: 0.8, dashArray: '7 7', lineCap: 'butt', interactive: false }).addTo(pathLayer);
  }
  if (line.length > 1) {
    L.polyline(line, { color: ROUTE_CASE, weight: 9, opacity: 0.9, interactive: false }).addTo(pathLayer);
    L.polyline(line, { color: ROUTE, weight: 4.5, opacity: 1, interactive: false }).addTo(pathLayer);
  }
  pts.forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], { radius: i === 0 ? 7 : 4.5, color: ROUTE, weight: 2, fillColor: i === 0 ? ROUTE : ROUTE_CASE, fillOpacity: 1 })
      .bindTooltip(`${esc(p.name)}${p.at ? ' · ' + hhmm(p.at) : p.time ? ' · ' + esc(p.time) : ''}`, { direction: 'top', offset: [0, -6], className: 'stn-label' })
      .addTo(pathLayer);
  });
  ahead.forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], { radius: i === ahead.length - 1 ? 6 : 2.5, color: ROUTE, weight: 1.5, opacity: 0.85, fillColor: ROUTE_CASE, fillOpacity: 1 })
      .bindTooltip(`${esc(p.name)}${p.time ? ' · ' + esc(p.time) : ''}`, { direction: 'top', offset: [0, -6], className: 'stn-label' })
      .addTo(pathLayer);
  });
  drawSelBar(d && !d.error ? d : null, pts);
  const all = [...line, ...rest];
  if (fit && all.length) map.flyToBounds(L.latLngBounds(all).pad(0.25), { maxZoom: 13, duration: 0.6 });
  else if (fit && selected.lat != null) map.flyTo([selected.lat, selected.lon], 13, { duration: 0.6 });
}
function drawSelBar(d, pts = []) {
  const bar = document.getElementById('sel-bar');
  if (!selected) { bar.hidden = true; bar.innerHTML = ''; return; }
  const t = selected;
  const delay = d ? d.delay : t.delay, cancelled = d ? d.cancelled : t.cancelled;
  const bd = bandOf(delay, cancelled);
  const from = (d && d.origin) || t.origin || (pts[0] && pts[0].name);
  const to = (d && d.dest) || t.dest;
  // People know a train by its departure time and where it's going: the booked time from where it
  // started, crossed out with the actual (or expected) time when it's running late
  const o = d && d.stops && d.stops[0];
  const booked = o && o.booked;
  const actual = o ? (typeof o.actual === 'number' ? hhmm(o.actual) : o.actual) : null;
  const late = o && typeof o.late === 'number' ? o.late : null;
  const newTime = actual && actual !== booked && (late == null || late >= 1) ? { t: actual, w: 'left' } : !actual && o && o.expected && o.expected !== booked && /\d/.test(o.expected) ? { t: o.expected, w: 'exp' } : null;
  const lu = isLu(t) && LU_LINES[t.line];
  const timeBox = lu ? `<button class="sel-time lu" data-sel="open" style="background:${lu.color};color:${textOn(lu.color)}">${esc(lu.short)}</button>`
    : booked ? `<button class="sel-time" data-sel="open" aria-label="Open the ${esc(booked)} train">${newTime
      ? `<small class="was">${esc(booked)}</small><b class="c-${bd}">${esc(newTime.t)}</b><small>${newTime.w === 'left' ? 'left' : 'expected'}</small>`
      : `<b>${esc(booked)}</b><small>${actual ? 'left' : 'departs'}</small>`}</button>`
    : `<button class="sel-time" data-sel="open"><b class="c-none">${d ? '–' : '…'}</b><small>${d ? 'no time' : ''}</small></button>`;
  const nm = (x) => esc(String(x || '').replace(/\s+International$/, ''));
  const title = from && to ? `${nm(from)} → ${nm(to)}` : to ? `To ${esc(to)}` : from ? `From ${esc(from)}` : !d ? 'Loading its route…' : 'Train ' + esc(t.code);
  const sub = !d ? '' : d.path ? (pts.length ? `${pts.length} station${pts.length === 1 ? '' : 's'} reported` : 'No station reports yet') : d.stops ? `${d.stops.length} stops` : '';
  bar.innerHTML = `${timeBox}
    <span class="sel-what" data-sel="open"><span class="sel-title">${title}</span>
      <small>${[t.code && !lu ? `<span class="hc-pill b-${bd}">${esc(t.code)}</span>` : '', cancelled ? '<span class="c-bad">Cancelled</span>' : delay >= 1 ? `<span class="c-${bd}">+${delay} late</span>` : '', sub ? esc(sub) : ''].filter(Boolean).join('<i class="dot">·</i>')}</small></span>
    <button class="sel-clear" data-sel="clear">Clear map</button>`;
  bar.hidden = false;
}
function clearSelection() {
  selected = null;
  clearInterval(selTimer);
  pathLayer.clearLayers();
  drawSelBar();
  if (lastRes) drawTrains(lastRes);
}
document.getElementById('sel-bar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sel]');
  if (!b) return;
  if (b.dataset.sel === 'clear') clearSelection();
  else if (selected) trainSheet(selected);
});

// A board row as a train for the train screen, looked up from the board itself
// Is this an Underground/DLR/tram train or stop? Those get the LU colours.
export const isLu = (t) => !!t && (t.country === 'tfl' || /^tflp?:/.test(t.id || '') || /^tflp?:/.test((t.boardRef && t.boardRef.id) || ''));
const isLuStation = (crs) => (BY_CRS.get(crs) || {}).country === 'tfl';

// Scale every colour in a MapLibre style by f (0..1): darker land, water and roads, same layout
const colourCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
function darkenColour(str, f) {
  if (!colourCtx) return str;
  colourCtx.fillStyle = '#000'; colourCtx.fillStyle = str;
  const v = colourCtx.fillStyle; // '#rrggbb' or 'rgba(r, g, b, a)'
  let r, g, b, a = 1;
  if (v[0] === '#') { r = parseInt(v.slice(1, 3), 16); g = parseInt(v.slice(3, 5), 16); b = parseInt(v.slice(5, 7), 16); }
  else { const m = v.match(/[\d.]+/g); if (!m) return str; [r, g, b] = m.map(Number); a = m[3] != null ? Number(m[3]) : 1; }
  return `rgba(${Math.round(r * f)},${Math.round(g * f)},${Math.round(b * f)},${a})`;
}
function darkenValue(v, f, isColour) {
  if (typeof v === 'string') return isColour && /^(#|rgb|hsl)/i.test(v.trim()) ? darkenColour(v, f) : v;
  if (Array.isArray(v)) return v.map((x) => darkenValue(x, f, isColour));
  if (v && typeof v === 'object' && Array.isArray(v.stops)) return { ...v, stops: v.stops.map(([z, c]) => [z, darkenValue(c, f, isColour)]) };
  return v;
}
export function darkenStyle(style, f) {
  for (const layer of style.layers || []) {
    if (!layer.paint || layer.type === 'symbol') continue; // place names stay readable
    for (const k of Object.keys(layer.paint)) if (/-color$/.test(k)) layer.paint[k] = darkenValue(layer.paint[k], f, true);
  }
  return style;
}

const hhmmLocal = (ms) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function boardTrain(row, crs, type, back) {
  // a row from the timetable (beyond the live board) opens the train's timetable page
  if (row.timetable) return { id: row.id, code: row.headcode || '', delay: null, cancelled: false, toc: row.toc, dest: type === 'dep' ? row.place : null, origin: type === 'arr' ? row.place : null, back: back || null };
  return { id: null, code: row.headcode || '', delay: row.delay, cancelled: row.cancelled, toc: row.toc,
    dest: type === 'dep' ? row.place : null, origin: type === 'arr' ? row.place : null,
    boardRef: { crs, type, id: row.id }, back: back || null, line: row.line || null, color: row.lineColor || null };
}

// "14:32", "14:37" -> 5, across midnight; null if either is missing
function minsLate(booked, actual) {
  const m = (x) => { const r = /^(\d\d):(\d\d)/.exec(x || ''); return r ? Number(r[1]) * 60 + Number(r[2]) : null; };
  const b = m(booked), a = m(actual);
  if (b == null || a == null) return null;
  let d = a - b;
  if (d < -720) d += 1440;
  if (d > 720) d -= 1440;
  return d;
}

// ---------- the train screen: from, to, next stop, on time, every stop ----------
// A location board: any timing point (junction, yard, loop or station) with every train booked
// through it from an hour ago to two hours ahead, and what TRUST actually reported there.
export async function locationSheet(tiploc, back = null) {
  clearInterval(sheetTimer);
  let b = null;
  const tidy = (n) => String(n || '').toLowerCase().replace(/(^|[\s(/-])(\w)/g, (m, a, c) => a + c.toUpperCase()).replace(/\bJn\b/g, 'Jn');
  const html = () => {
    const rows = !b ? '<div class="empty">Loading…</div>' : b.error ? `<div class="empty">${esc(b.error)}</div>` : !b.rows.length ? '<div class="empty">No trains booked through here between an hour ago and two hours ahead.</div>'
      : b.rows.map((r, i) => {
        const lt = r.state === 'passed' ? r.late : r.nowLate;
        const bd = r.state === 'cancelled' ? 'bad' : lt == null ? 'none' : bandOf(lt);
        const right = r.state === 'passed' ? `${esc(r.actual)}${r.src === 'MANUAL' ? '<em class="src man">manual</em>' : ''}<small class="c-${bd}">${lt >= 1 ? '+' + lt : lt <= -1 ? -lt + ' early' : 'on time'}</small>`
          : r.state === 'running' ? `<small class="c-${bd}">${lt > 0 ? '+' + lt + ' now' : 'running'}</small><small>${esc(r.at || '')}</small>`
          : r.state === 'cancelled' ? '<small class="c-bad">Cancelled</small>' : r.state === 'noreport' ? '<small class="c-none">no report</small>' : '<small class="c-none">due</small>';
        return `<button class="row grow" data-act="ltrain" data-arg="${i}"><span class="gtime"><b>${esc(r.booked)}</b><small>${esc(r.kind)}</small></span>
          <span class="what">${esc(r.from)} → ${esc(r.to)}<small class="sub-line">${r.freight ? 'Freight / empty · ' : ''}${esc(r.operator || '')}${r.line ? ' · Line ' + esc(r.line) : ''}</small></span>
          <span class="gright"><span class="lact">${right}</span><small class="hc-small">${esc(r.headcode || '')}</small></span></button>`;
      }).join('');
    const name = b && b.name ? tidy(b.name) : tiploc;
    return `${back ? '<button class="back-link" data-act="back">‹ Back</button>' : ''}
      <div class="st-head"><div><div class="meta">Location · ${esc(tiploc)}</div><h2 id="sheet-title">${esc(name)}</h2></div></div>
      <div class="sheet-body"><section class="list">${rows}</section>
      <p class="note">Every train booked through here, passenger, empty and freight, from the working timetable. Times on the right are what Network Rail reported here; trains not here yet show how late they're running now.</p></div>
      <div class="sheet-actions">${b && b.crs && BY_CRS.has(b.crs) ? '<button data-act="board">Station board</button>' : ''}</div>`;
  };
  const load = async () => { b = await api.locationBoard(tiploc).catch((e) => ({ error: e.message })); if (sheetOpen()) updateSheet(html()); };
  openSheet(html(), {
    back: () => { if (back) back(); },
    board: () => stationSheet(b.crs, 'dep', () => locationSheet(tiploc, back)),
    ltrain: (i) => { const r = b && b.rows[+i]; if (r) trainSheet({ id: r.id, code: r.headcode, origin: r.from, dest: r.to, toc: r.operator, back: () => locationSheet(tiploc, back) }); }
  }, () => clearInterval(sheetTimer));
  load();
  sheetTimer = setInterval(() => { if (!document.hidden) load(); }, 60000);
}

// Platform view: one row per platform, time across the top (10 minutes ago to 2 hours ahead). A train
// calling here is a bar from arrival to departure; one starting or ending here is a marker at the
// end we know (we don't guess how long it waits). Times are actual, else Darwin's expected, else
// booked; colour shows how late it is there.
function platformsHTML(p) {
  if (!p) return '<div class="empty">Loading platforms…</div>';
  if (p.error) return `<div class="empty">${esc(p.error)}</div>`;
  if (!p.platforms.length) return '<div class="empty">No platform information for the next two hours.</div>';
  const now = new Date(), nowM = now.getHours() * 60 + now.getMinutes();
  const from = nowM - 10, span = 130, W = 1000, rowH = 34, left = 54, top = 22;
  const mOf = (hhmm) => { const m = /^(\d\d):(\d\d)/.exec(hhmm || ''); if (!m) return null; let v = +m[1] * 60 + +m[2]; if (v < from - 600) v += 1440; return v; };
  const x = (m) => left + ((m - from) / span) * (W - left - 8);
  const lateOf = (t) => (t && t.booked && /\d/.test(t.time) ? minsLate(t.booked, t.time) : null);
  const H = top + p.platforms.length * rowH + 6;
  let g = '';
  for (let m = Math.ceil(from / 30) * 30; m <= from + span; m += 30) g += `<line x1="${x(m)}" y1="${top - 6}" x2="${x(m)}" y2="${H}" class="pl-grid"/><text x="${x(m)}" y="12" class="pl-tick">${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}</text>`;
  g += `<line x1="${x(nowM)}" y1="${top - 6}" x2="${x(nowM)}" y2="${H}" class="pl-now"/>`;
  p.platforms.forEach((pl, i) => {
    const y = top + i * rowH;
    g += `<rect x="0" y="${y}" width="${W}" height="${rowH - 4}" class="pl-row"/><text x="8" y="${y + rowH / 2 + 2}" class="pl-name">${esc(pl)}</text>`;
    for (const t of p.trains.filter((tt) => tt.platform === pl)) {
      const a = t.arr ? mOf(t.arr.time) : null, dd = t.dep ? mOf(t.dep.time) : null;
      const late = lateOf(t.dep) ?? lateOf(t.arr);
      const bd = t.cancelled ? 'bad' : late == null ? 'none' : bandOf(late);
      const label = esc((t.headcode ? t.headcode + ' ' : '') + (t.endsHere ? 'from ' + t.from : t.to));
      const hidden = t.platformHidden ? ' hid' : '';
      if (a != null && dd != null) {
        const x1 = Math.max(left, x(a)), x2 = Math.min(W - 8, Math.max(x(dd), x1 + 6));
        if (x2 < left || x1 > W) continue;
        g += `<g class="pl-t b-${bd}${hidden}" data-act="ptrain" data-arg="${esc(t.id)}"><rect x="${x1}" y="${y + 3}" width="${x2 - x1}" height="${rowH - 10}" rx="5"/><text class="out" x="${x2 + 5}" y="${y + rowH / 2 + 2}">${label}</text></g>`;
      } else {
        const m = dd ?? a;
        if (m == null || x(m) < left || x(m) > W) continue;
        const xx = x(m);
        // one end only: a marker, pointing out (starts here) or in (ends here)
        const tri = dd != null ? `${xx},${y + 3} ${xx + 12},${y + rowH / 2 - 2} ${xx},${y + rowH - 7}` : `${xx},${y + 3} ${xx - 12},${y + rowH / 2 - 2} ${xx},${y + rowH - 7}`;
        g += `<g class="pl-t b-${bd}${hidden}" data-act="ptrain" data-arg="${esc(t.id)}"><polygon points="${tri}"/><text class="out" x="${dd != null ? xx + 15 : xx + 4}" y="${y + rowH / 2 + 2}">${dd != null ? 'starts · ' : 'ends · '}${label}</text></g>`;
      }
    }
  });
  return `<div class="pl-wrap"><svg class="pl" viewBox="0 0 ${W} ${H}" role="img" aria-label="Platforms at ${esc(p.name)} over the next two hours">${g}</svg></div>
    <div class="legend"><span><i class="b-ok"></i>On time</span><span><i class="b-mid"></i>2–9 late</span><span><i class="b-bad"></i>10+ late / cancelled</span><span><i class="b-none"></i>No live time</span></div>
    <p class="note">Bars run from arrival to departure. ▶ starts here, ◀ ends here (only the end we know is drawn). Faded: platform not shown to the public yet.${p.unplatformed ? ` ${p.unplatformed} train${p.unplatformed === 1 ? ' has' : 's have'} no platform yet.` : ''} Tap a train for its page.</p>
    <p class="credit">${esc(p.credit || '')}</p>`;
}

// The train itself: a coach-by-coach picture from National Rail's formation data (class, toilets
// and whether they work, how busy each coach is), or just the coach count if that's all that's
// published. Plus how the timetable says it's timed and what's on board.
const CLASS_NAMES = { '390': 'Pendolino', '800': 'Azuma / IET', '801': 'Azuma / IET', '802': 'Azuma / IET / Nova 1', '805': 'Evero', '807': 'Evero', '810': 'Aurora',
  '395': 'Javelin', '91': 'InterCity 225', '43': 'HST', '220': 'Voyager', '221': 'Super Voyager', '222': 'Meridian', '397': 'Nova 2', '345': 'Elizabeth line' };
const CATERING = { C: 'buffet', F: 'restaurant for first class', H: 'hot food', M: 'meal for first class', R: 'restaurant', T: 'trolley' };
function trainInfoHTML(d) {
  const tm = d.timing || {}, ob = d.onboard || {};
  const kind = { EMU: 'electric unit', DMU: 'diesel unit', 'D': 'diesel loco', E: 'electric loco', ED: 'electro-diesel', HST: 'HST', DEM: 'diesel-electric unit', EML: 'electric loco' }[tm.power] || tm.power;
  const cls = tm.load && /^\d{2,3}/.exec(tm.load) ? /^\d{2,3}/.exec(tm.load)[0] : null;
  const timed = tm.power || tm.load ? `Timed as ${cls ? 'Class ' + cls + (CLASS_NAMES[cls] ? ' (' + CLASS_NAMES[cls] + ')' : '') + ' ' : ''}${kind || ''}${tm.speed ? ' at ' + tm.speed + ' mph' : ''}` : null;
  const extras = [ob.firstClass === true ? 'First & Standard' : ob.firstClass === false ? 'Standard only' : null,
    ob.catering ? [...ob.catering].map((c) => CATERING[c]).filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) : null,
    ob.reservations === 'A' ? 'Reservations compulsory' : ob.reservations === 'R' ? 'Reservations recommended' : ob.reservations === 'S' ? 'Reservations possible' : null,
    ob.sleepers ? 'Sleeper' : null].filter(Boolean);
  const f = d.formation;
  let pic = '';
  const n = f ? f.coaches.length : d.length || 0;
  if (n) {
    const W = 1000, cw = Math.min(110, (W - 20) / n), h = 46, y = 26, H = f ? 118 : 80;
    let g = '';
    for (let i = 0; i < n; i++) {
      const c = f ? f.coaches[i] : {};
      const x = 10 + i * cw, w = cw - 6;
      const first = i === 0, last = i === n - 1;
      const r = first || last ? 18 : 6;
      const fill = c.cls === 'first' ? 'tr-first' : c.cls === 'mixed' ? 'tr-mixed' : 'tr-std';
      g += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" class="tr-coach ${fill}"/>`;
      // windows
      g += `<rect x="${x + 8}" y="${y + 10}" width="${w - 16}" height="10" rx="3" class="tr-win"/>`;
      // how busy (operator-reported), as a bar along the bottom
      if (c.loading != null) g += `<rect x="${x + 6}" y="${y + h - 9}" width="${w - 12}" height="5" rx="2" class="tr-loadbg"/><rect x="${x + 6}" y="${y + h - 9}" width="${Math.max(2, (w - 12) * c.loading / 100)}" height="5" rx="2" class="tr-load ${c.loading >= 70 ? 'busy' : c.loading >= 40 ? 'some' : 'quiet'}"/>`;
      if (c.number) g += `<text x="${x + w / 2}" y="${y - 8}" class="tr-num">${esc(c.number)}</text>`;
      if (c.cls === 'first' || c.cls === 'mixed') g += `<text x="${x + w / 2}" y="${y + h - 14}" class="tr-cls">${c.cls === 'first' ? '1st' : '1st/Std'}</text>`;
      if (c.toilet && c.toilet.kind && c.toilet.kind !== 'none') g += `<text x="${x + w / 2}" y="${y + h + 26}" class="tr-wc${c.toilet.working ? '' : ' out'}">${c.toilet.kind === 'accessible' ? '♿ WC' : 'WC'}</text>${c.toilet.working ? '' : `<line x1="${x + w / 2 - 16}" y1="${y + h + 28}" x2="${x + w / 2 + 16}" y2="${y + h + 12}" class="tr-out"/>`}`;
    }
    pic = `<div class="tr-wrap"><svg class="tr" viewBox="0 0 ${W} ${H}" role="img" aria-label="${n} coaches">${g}</svg></div>
      ${f ? `<div class="legend tr-legend"><span><i class="tr-k first"></i>First</span><span><i class="tr-k std"></i>Standard</span>${f.coaches.some((c) => c.loading != null) ? '<span><i class="tr-k quiet"></i>Quiet</span><span><i class="tr-k some"></i>Busy</span><span><i class="tr-k busy"></i>Very busy</span>' : ''}</div>
      <p class="note">Coaches in the order National Rail publishes them.${f.coaches.some((c) => c.toilet && !c.toilet.working) ? ' A crossed-out WC is reported out of order.' : ''}</p>` : `<p class="note">${n} coaches. The coach-by-coach layout isn't published for this train.</p>`}`;
  }
  if (!timed && !extras.length && !pic) return '';
  return `<section class="trinfo">${timed ? `<div class="tr-timed">${esc(timed)}</div>` : ''}${extras.length ? `<div class="tr-extras">${extras.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}${pic}</section>`;
}

// Detailed view: every timing point the train is booked through (stations, junctions, passing
// points) with the working timetable (half minutes as ½), platform and line, and each actual time
// from TRUST with how it was reported: automatically by the signalling, or keyed in by staff
// (a single manual report is worth checking against the next ones).
function detailHTML(points) {
  const src = (x) => (x === 'MANUAL' ? '<em class="src man" title="Keyed in by staff">manual</em>' : x === 'AUTOMATIC' ? '<em class="src auto" title="Reported automatically by the signalling">auto</em>' : '');
  const rows = points.map((p) => {
    const kind = p.kind === 'pass' ? 'passes' : p.kind === 'origin' ? 'starts' : p.kind === 'dest' ? 'ends' : p.kind === 'stop' ? 'stops' : 'calls (not public)';
    const wtt = p.kind === 'pass' ? 'pass ' + p.wtt.pass : [p.wtt.arr, p.wtt.dep].filter(Boolean).join('<br>');
    const pub = [p.pub.arr, p.pub.dep].filter(Boolean).join('<br>');
    const act = p.actual ? [p.actual.arr ? `${esc(p.actual.arr)}${src(p.actual.srcArr)}` : null, p.actual.dep ? `${esc(p.actual.dep)}${src(p.actual.srcDep)}` : null].filter(Boolean).join('<br>') : '';
    const late = typeof p.late === 'number' ? `<small class="c-${bandOf(p.late)}">${p.late >= 1 ? '+' + p.late : p.late <= -1 ? -p.late + ' early' : 'on time'}</small>` : '';
    const where = [p.platform ? 'Plat ' + esc(p.platform) : null, p.line ? 'Line ' + esc(p.line) : null].filter(Boolean).join(' · ');
    // stations open their board; junctions and other timing points open their location board
    const nameEl = p.crs && BY_CRS.has(p.crs) ? `<button class="sn-link" data-act="stn" data-arg="${esc(p.crs)}">${esc(p.name)}</button>`
      : p.tiploc ? `<button class="sn-link" data-act="loc" data-arg="${esc(p.tiploc)}">${esc(p.name)}</button>` : esc(p.name);
    return `<div class="dp k-${p.kind}${p.passed ? ' reached' : ''}"><span class="dn">${nameEl}<small>${kind}${where ? ' · ' + where : ''}</small></span><span class="dpub">${pub}</span><span class="dw">${wtt || ''}</span><span class="da">${act || (p.passed ? '<small class="c-none">no report</small>' : '')}${late}</span></div>`;
  }).join('');
  return `<div class="dhead"><span>Location</span><span>Public</span><span>WTT</span><span>Actual</span></div><div class="dpoints">${rows}</div>
    <p class="note">Every timing point in the working timetable. Public: the times in the public timetable. WTT: the working timetable the signallers use (½ = half a minute). Actual times are Network Rail's reports: <em class="src auto">auto</em> from the signalling, <em class="src man">manual</em> keyed in by staff.</p>`;
}

export async function trainSheet(t) {
  clearInterval(sheetTimer);
  let d = null;
  let detailed = false;
  let view = 'journey'; // 'journey' (stops as a strip) or 'detail' (every timing point, working times, sources)
  const html = () => {
    const delay = d && d.delay !== undefined ? d.delay : t.delay, cancelled = d && d.cancelled !== undefined ? d.cancelled : t.cancelled;
    const bd = bandOf(delay, cancelled);
    const origin = (d && d.origin) || t.origin, dest = (d && d.dest) || t.dest;
    const title = origin && dest ? `${esc(origin)} → ${esc(dest)}` : dest ? `To ${esc(dest)}` : origin ? `From ${esc(origin)}` : 'Train ' + esc(t.code);
    const op = (d && d.operator) || t.toc;
    let next = '';
    if (d && d.next) {
      next = `<div class="nextstop"><span class="lbl">Next stop</span><b>${esc(d.next.name)}</b><span class="c-${bd}">${d.next.expected && d.next.expected !== d.next.booked ? `exp ${esc(d.next.expected)} <s>${esc(d.next.booked)}</s>` : esc(d.next.booked || '')}${d.next.platform ? ' · Plat ' + esc(d.next.platform) : ''}</span></div>`;
    } else if (d && d.terminated) {
      next = `<div class="nextstop"><span class="lbl">Journey</span><b>Arrived at ${esc(dest || t.last)}</b></div>`;
    } else if (!d || !d.matched) {
      const nx = (d && d.nextReport) || t.next;
      next = `<div class="nextstop"><span class="lbl">${nx ? 'Next timing point' : 'Last seen'}</span><b>${esc(nx || t.last || '–')}</b></div>`;
    }
    const last = (d && d.last) || (t.last ? { name: t.last, event: t.lastEvent, at: t.lastAt } : null);
    const shown = d && d.stops ? d.stops.filter((s) => detailed || !s.pass) : [];
    const passCount = d && d.stops ? d.stops.filter((s) => s.pass).length : 0;
    // lateness at each stop it has reached (TRUST's figure there), to show where time was lost or gained
    let prevLate = null;
    const lateAt = shown.map((s) => (s.state === 'passed' && typeof s.late === 'number' ? s.late : null));
    const stops = shown.length && view === 'journey' ? `<div class="stops strip">${shown.map((s, si) => {
      const isNext = d.next && s === d.next;
      const lt = lateAt[si];
      let delta = '';
      if (lt != null && prevLate != null && Math.abs(lt - prevLate) >= 2) delta = lt > prevLate ? `<span class="dchip lost">lost ${lt - prevLate}</span>` : `<span class="dchip gain">gained ${prevLate - lt}</span>`;
      if (lt != null) prevLate = lt;
      const seg = s.state !== 'passed' ? 'due' : lt == null ? 'none' : bandOf(lt);
      const cls = [s.state === 'passed' ? 'passed' : '', isNext ? 'next' : '', s.cancelled ? 'cancelled' : '', s.pass ? 'pass' : ''].join(' ');
      const actual = typeof s.actual === 'number' ? hhmm(s.actual) : s.actual;
      let right;
      if (s.cancelled || (d.cancelled && s.state !== 'passed')) right = '<span class="c-bad">Cancelled</span>';
      else if (s.state === 'passed') {
        // the time it actually got there and how late it was at that point
        const late = typeof s.late === 'number' ? s.late : minsLate(s.pass ? (s.working || s.booked) : s.booked, actual);
        const lb = late == null || !actual ? '' : `<small class="c-${bandOf(late)}">${late >= 1 ? '+' + late : late <= -1 ? -late + ' early' : 'On time'}</small>`;
        right = actual ? `${esc(actual)}${lb}` : '<small class="c-none">No report</small>';
      }
      else if (s.expected && s.expected !== s.booked && /\d/.test(s.expected)) right = `<span class="c-${bd}">${esc(s.expected)}</span>`;
      else if (s.expected === 'Delayed') right = '<span class="c-mid">Delayed</span>';
      // "On time" only on live evidence: the source says so, or the train has started and is running to time
      else if (s.pass) right = 'pass';
      else if (s.expected === 'On time' || (s.expected && s.expected === s.booked) || (typeof d.delay === 'number' && d.delay <= 0 && d.stops.some((x) => x.state === 'passed'))) right = 'On time';
      else right = '<small class="c-none">No live time</small>';
      const plat = s.platform ? `Plat ${esc(s.platform)}` : s.hiddenPlatform ? `Plat ${esc(s.hiddenPlatform)} <em>(not shown to public)</em>` : '';
      const booked = s.pass ? (s.working || s.booked || '') : (s.booked || '');
      const nameEl = s.crs && BY_CRS.has(s.crs) ? `<button class="sn-link" data-act="stn" data-arg="${esc(s.crs)}">${esc(s.name)}</button>` : esc(s.name);
      return `<div class="stop ${cls} seg-${seg}"><i></i><span class="sn">${nameEl}${s.pass ? '<small>passes</small>' : plat ? `<small>${plat}</small>` : ''}${delta}</span><span class="sb">${esc(booked)}</span><span class="sa">${right}</span></div>`;
    }).join('')}</div>` : view === 'detail' && d && d.points ? detailHTML(d.points) : (d && d.note ? `<p class="note">${esc(d.note)}</p>` : '');
    const views = d && d.points ? `<div class="segctl tview" role="tablist"><button role="tab" data-act="view" data-arg="journey" aria-selected="${view === 'journey'}">Journey</button><button role="tab" data-act="view" data-arg="detail" aria-selected="${view === 'detail'}">Detailed</button></div>` : '';
    const extras = d ? [
      d.length || d.firstClass ? esc([d.length ? d.length + ' coaches' : null, d.firstClass].filter(Boolean).join(' · ')) : null,
      d.cancelReason ? esc(d.cancelReason) : d.delayReason ? esc(d.delayReason) : null
    ].filter(Boolean) : [];
    const toggle = passCount ? `<button class="detail-toggle" data-act="detail" aria-pressed="${detailed}">${detailed ? 'Hide' : 'Show'} ${passCount} passing point${passCount === 1 ? '' : 's'}</button>` : '';
    const source = d && d.source === 'darwin' ? '<p class="credit">Stops ahead live from National Rail</p>' : d && d.liveNote ? `<p class="credit">${esc(d.liveNote)}</p>` : '';
    const code = (d && d.code) || t.code || '';
    // Tube trains: the line's colour and code in place of minutes late (the Tube has no per-train timetable)
    const ln = isLu(t) && LU_LINES[t.line] ? LU_LINES[t.line] : null;
    const bigBox = ln ? `<div class="big lu-big" style="background:${ln.color};color:${textOn(ln.color)}">${esc(ln.short)}</div>` : `<div class="big b-${bd}">${esc(shortLate(delay, cancelled))}</div>`;
    const sub = ln ? `<p class="c-none">${esc(ln.name)}${/DLR|Trams/.test(ln.name) ? '' : ' line'} · live predictions</p>` : `<p class="c-${bd === 'none' ? 'none' : bd}">${esc(lateText(delay, cancelled))}</p>`;
    return `${t.back ? '<button class="back-link" data-act="back">‹ Back</button>' : ''}<div class="sheet-top">${bigBox}
      <div><div class="meta">${esc(code)}${op ? ' · ' + opBadge(op, d && d.operatorCode) + esc(op) : ''}</div><h2 id="sheet-title">${title}</h2>${sub}</div></div>
      ${next}
      ${last ? `<p class="lastseen">${esc(last.event || 'Seen')} ${esc(last.name)}${last.at ? ' at ' + hhmm(last.at) : ''}</p>` : ''}
      ${extras.map((x) => `<p class="lastseen">${x}</p>`).join('')}
      <div class="sheet-body">${!d ? '<div class="empty">Loading stops…</div>' : trainInfoHTML(d) + views + stops + (view === 'journey' ? toggle : '') + source}</div>
      <div class="sheet-actions">${t.id ? '<button data-act="onmap">Show on map</button>' : ''}${d && d.stops && routeFromStops(d.stops) ? '<button data-act="route">Make this my route</button>' : ''}</div>`;
  };
  const load = async () => {
    if (t.boardRef) {
      const r = t.boardRef;
      d = await api.service(r.crs, r.type, r.id).catch(() => null);
      if (d && d.natId) t.id = d.natId; // the train we're tracking: lets it be shown on the map
    } else d = await api.train(t.id).catch(() => null);
    if (d && d.error) { if (t.boardRef && sheetOpen()) updateSheet(html().replace('Loading stops…', esc(d.error))); d = null; return; }
    if (sheetOpen()) updateSheet(html());
  };
  openSheet(html(), {
    detail: () => { detailed = !detailed; updateSheet(html()); },
    view: (v) => { view = v; updateSheet(html()); },
    stn: (crs) => { const keep = t; stationSheet(crs, 'dep', () => trainSheet(keep)); },
    loc: (tip) => { const keep = t; locationSheet(tip, () => trainSheet(keep)); },
    back: () => { if (t.back) t.back(); },
    onmap: () => { closeCustomSheet(); window.dispatchEvent(new CustomEvent('mtt:showtrain', { detail: { train: t } })); },
    route: () => {
      const origin = (d && d.origin) || t.origin, dest = (d && d.dest) || t.dest;
      const r = routeFromStops(d && d.stops, origin && dest ? `${origin} – ${dest}` : null);
      if (r) { closeCustomSheet(); window.dispatchEvent(new CustomEvent('mtt:route', { detail: { route: r, train: t.code } })); }
    }
  }, () => clearInterval(sheetTimer), isLu(t) ? 'lu' : null, isLu(t) && LU_LINES[t.line] ? LU_LINES[t.line].color : null);
  load();
  sheetTimer = setInterval(() => { if (!document.hidden) load(); }, 30000);
}

// ---------- stations ----------
// Landmark stations named on the Underground map when zoomed out: big interchanges and termini,
// spread across zones 1–2 so you can find your way. Everything else is named when you zoom in.
export const LU_KEY = new Set(["king's cross st. pancras", 'euston', 'paddington', 'baker street', 'oxford circus', 'bank', 'liverpool street',
  'waterloo', 'victoria', 'london bridge', 'westminster', 'stratford', 'canary wharf', 'tottenham court road', 'earl\'s court',
  'notting hill gate', 'camden town', 'elephant & castle', 'brixton', 'finsbury park', 'wimbledon', 'hammersmith', 'tower hill', 'green park']);
export const luShort = (n) => String(n || '').replace(/\s*\((Underground|DLR|Tram)\)$/, '');

function drawStations() {
  stationLayer.clearLayers();
  const z = map.getZoom();
  if (z < STATION_ZOOM) return;
  const b = map.getBounds();
  const labelled = new Set(); // one label per name (Bank has Underground and DLR stops)
  for (const [crs, name, lat, lon] of STATIONS) {
    if (!b.contains([lat, lon])) continue;
    // railway stations on the main map, Underground/DLR/tram stops in the LU view
    const isTfl = (BY_CRS.get(crs) || {}).country === 'tfl';
    if (isTfl !== luMode) continue;
    if (luMode && luLines.length && !((BY_CRS.get(crs) || {}).lines || []).some((l) => luLines.includes(l))) continue;
    let m;
    if (luMode) {
      // Underground: small white stops; names only for a few landmark stations until zoomed right in.
      // Every stop can still be tapped for its name and board.
      const short = luShort(name);
      // a stop on one line is ringed in that line's colour; an interchange is white with a dark ring
      const st = BY_CRS.get(crs) || {};
      const own = (st.lines || []).filter((l) => !luLines.length || luLines.includes(l));
      const ring = own.length === 1 && LU_LINES[own[0]] ? LU_LINES[own[0]].color : '#0A1240';
      m = L.circleMarker([lat, lon], { radius: z >= 15 ? 5 : 4, color: ring, weight: own.length > 1 ? 2.5 : 3, fillColor: '#FFFFFF', fillOpacity: 1 });
      // with lines chosen there are far fewer stops, so they're all named from zoom 13
      const show = z >= 16 || (luLines.length && z >= 13) || (z >= 15 && (st.nLines || 1) >= 2) || (z >= 12 && LU_KEY.has(short.toLowerCase()));
      if (show && !labelled.has(short)) { labelled.add(short); m.bindTooltip(short, { permanent: true, direction: 'right', offset: [7, 0], className: 'stn-label lu-label' }); }
      else m.bindTooltip(short, { direction: 'top', offset: [0, -6], className: 'stn-label lu-label' });
    } else {
      m = L.circleMarker([lat, lon], { radius: 6, color: '#E3B53A', weight: 2, fillColor: '#0C1B38', fillOpacity: 1 });
      if (z >= LABEL_ZOOM) m.bindTooltip(name, { permanent: true, direction: 'right', offset: [8, 0], className: 'stn-label' });
    }
    m.on('click', () => stationSheet(crs));
    m.addTo(stationLayer);
  }
}

// back: optional, to return to where you came from (e.g. the train you tapped the station on)
export async function stationSheet(crs, type = 'dep', back = null) {
  const st = BY_CRS.get(crs);
  if (!st) return;
  clearInterval(sheetTimer);
  const lu = isLuStation(crs);
  // TfL gives one list of predicted trains, so an Underground station has one board, not two
  let current = lu ? 'dep' : type;
  let bound = null; // Underground: which direction's tab is open
  let data = null;
  const areas = loadList(AREAS_KEY);
  const saved = loadList(STATIONS_KEY);
  const html = () => `${back ? '<button class="back-link" data-act="back">‹ Back to the train</button>' : ''}
    <div class="st-head"><div><div class="meta">${lu ? esc((/\((Underground|DLR|Tram)\)$/.exec(st.name) || [, 'Underground'])[1]) : st.country === 'ez' ? 'Eurostar' : st.country === 'fi' ? 'Finland · Fintraffic' : st.country === 'nl' ? 'Netherlands · NS' : st.country === 'es' ? 'Spain · Renfe Cercanías' : st.country === 'de' ? 'Germany · Deutsche Bahn' : st.country === 'se' ? 'Sweden · Trafikverket' : st.country === 'ch' ? 'Switzerland · opentransportdata.swiss' : st.country === 'no' ? 'Norway · Entur' : st.country === 'us' ? (/^NYL/.test(crs) ? 'USA · Long Island Rail Road' : 'USA · Metro-North') : st.country === 'cz' ? 'Czech Republic · PID' : st.country === 'hk' ? 'Hong Kong · MTR' : st.country === 'nz' ? (/^WLG/.test(crs) ? 'New Zealand · Metlink' : 'New Zealand · Auckland Transport') : st.country === 'au' ? (/^VIC/.test(crs) ? 'Australia · Transport Victoria' : /^QLD/.test(crs) ? 'Australia · Translink' : 'Australia · Transport for NSW') : st.country === 'ie' ? 'Ireland · Iarnród Éireann' : esc(crs)}</div><h2 id="sheet-title">${esc(lu ? luShort(st.name) : st.name)}</h2></div></div>
    ${lu ? luView().tabs : `<div class="segctl" role="tablist"${!st.country ? ' style="grid-template-columns: repeat(3, minmax(0, 1fr))"' : ''}>
      <button role="tab" data-act="type" data-arg="dep" aria-selected="${current === 'dep'}">Departures</button>
      <button role="tab" data-act="type" data-arg="arr" aria-selected="${current === 'arr'}">Arrivals</button>
      ${!st.country ? `<button role="tab" data-act="type" data-arg="plat" aria-selected="${current === 'plat'}">Platforms</button>` : ''}
    </div>`}
    <div class="sheet-body">${lu ? luView().body : current === 'plat' ? platformsHTML(data) : boardHTML(data, current)}</div>
    <div class="sheet-actions">
      <button data-act="watch">${areas.some((a) => a.crs === crs) ? 'Watching area' : 'Watch this area'}</button>
      <button data-act="save">${saved.some((s) => s.crs === crs) ? 'Saved' : 'Save station'}</button>
    </div>
    <div class="sheet-actions">${!st.country ? '<button data-act="find">Find a train from here</button>' : ''}<button data-act="build">Build a route from here</button></div>`;
  const luView = () => { const v = luBoardHTML(data, bound); if (v.bound) bound = v.bound; return v; };
  async function load() {
    data = await (current === 'plat' ? api.platforms(crs) : api.board(crs, current)).catch((e) => ({ error: e.message }));
    if (sheetOpen()) updateSheet(html());
  }
  openSheet(html(), {
    type: (t) => { current = t; data = null; updateSheet(html()); load(); },
    back: () => { if (back) back(); },
    find: () => findTrainSheet({ crs: [crs], label: st.name }),
    bound: (b) => { bound = b; updateSheet(html()); },
    watch: () => { watchArea(st); updateSheet(html()); },
    // a train on the board: its own screen, with a way back to this board
    svc: (id) => { const row = data && data.services && data.services.find((x) => x.id === id); if (row) trainSheet(boardTrain(row, crs, current, () => stationSheet(crs, current, back))); },
    ptrain: (id) => {
      const p = data && data.trains && data.trains.find((x) => x.id === id);
      if (!p) return;
      const row = { id: p.id, headcode: p.headcode, booked: (p.dep || p.arr || {}).booked, place: p.endsHere ? p.from : p.to, toc: p.operator, platform: p.platform };
      trainSheet(boardTrain(row, crs, p.endsHere ? 'arr' : 'dep', () => stationSheet(crs, 'plat', back)));
    },
    build: () => { closeCustomSheet(); window.dispatchEvent(new CustomEvent('mtt:build', { detail: { crs } })); },
    save: () => {
      const list = loadList(STATIONS_KEY);
      if (!list.some((s) => s.crs === crs)) { list.unshift({ crs, name: st.name }); saveList(STATIONS_KEY, list.slice(0, 12)); toast(`${st.name} saved to Boards`); }
      updateSheet(html());
    }
  }, () => clearInterval(sheetTimer), lu ? 'lu' : null);
  load();
  sheetTimer = setInterval(() => { if (!document.hidden) load(); }, lu ? 30000 : 60000);
}

// ---------- areas to keep an eye on ----------
function watchArea(st) {
  const list = loadList(AREAS_KEY);
  if (!list.some((a) => a.crs === st.crs)) {
    list.push({ crs: st.crs, name: st.name, lat: st.lat, lon: st.lon });
    saveList(AREAS_KEY, list.slice(-8));
    toast(`Watching the ${st.name} area`);
  }
  drawAreas();
}

// ---------- the map's two dropdowns: saved areas, and the countries in the app ----------
let openDrop = null;      // 'saved' | 'ctry' | null
let liveCountries = null; // which countries are running (from the server)
const dropPanel = document.getElementById('drop-panel');
function dropHTML() {
  if (openDrop === 'saved') {
    const list = loadList(AREAS_KEY);
    return `<div class="drop-h">Saved areas</div>` + (list.length
      ? list.map((a) => `<button class="drop-row" data-area="${esc(a.crs)}"><span class="drop-ico">★</span><span class="drop-txt"><b>${esc(a.name)}</b><small>Trains moving within 15 km</small></span><span class="mins">›</span></button>`).join('')
      : '<p class="drop-empty">Nothing saved yet. Open a station on the map and tap <b>Watch this area</b> to keep it here.</p>');
  }
  if (openDrop === 'ctry') {
    return `<div class="drop-h">Countries in the app</div>` + COUNTRIES.map((c) => {
      const on = !liveCountries || liveCountries[c.id] !== false;
      return `<button class="drop-row${on ? '' : ' off'}" data-ctry="${c.id}"${on ? '' : ' disabled'}>${flagSVG(c.id, 'big')}
        <span class="drop-txt"><b>${esc(c.name)}</b><small>${c.operators.map((o) => `<span class="op-pill">${esc(o)}</span>`).join('')}</small>
        <small class="drop-tags">${c.map ? '<span class="tag on">Trains on map</span>' : '<span class="tag">No positions published</span>'}<span class="tag on">Live boards</span>${c.extra ? `<span class="tag">${esc(c.extra)}</span>` : ''}${on ? '' : '<span class="tag warn">Not connected</span>'}</small></span><span class="mins">›</span></button>`;
    }).join('') + '<p class="drop-empty">Trains appear on the map only where the country publishes real positions.</p>';
  }
  return '';
}
function renderDrop() {
  dropPanel.innerHTML = dropHTML();
  dropPanel.hidden = !openDrop;
  document.body.classList.toggle('drop-open', Boolean(openDrop)); // map buttons step aside while a list is open
  document.getElementById('saved-btn').setAttribute('aria-expanded', String(openDrop === 'saved'));
  document.getElementById('ctry-btn').setAttribute('aria-expanded', String(openDrop === 'ctry'));
}
function drawAreas() {
  const n = loadList(AREAS_KEY).length;
  document.getElementById('saved-n').textContent = n ? String(n) : '';
  const live = liveCountries ? COUNTRIES.filter((c) => liveCountries[c.id] !== false).length : COUNTRIES.length;
  document.getElementById('ctry-n').textContent = String(live);
  if (openDrop) renderDrop();
}
const toggleDrop = (which) => { openDrop = openDrop === which ? null : which; renderDrop(); };
document.getElementById('saved-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleDrop('saved'); });
document.getElementById('ctry-btn').addEventListener('click', (e) => {
  e.stopPropagation(); toggleDrop('ctry');
  api.countries().then((c) => { liveCountries = c; drawAreas(); }).catch(() => {});
});
dropPanel.addEventListener('click', (e) => {
  e.stopPropagation();
  const a = e.target.closest('[data-area]'), c = e.target.closest('[data-ctry]');
  if (a) { const x = loadList(AREAS_KEY).find((y) => y.crs === a.dataset.area); openDrop = null; renderDrop(); if (x) openArea(x); }
  if (c) { const x = COUNTRIES.find((y) => y.id === c.dataset.ctry); openDrop = null; renderDrop(); if (x) map.flyToBounds(x.bounds, { duration: 0.9 }); }
});
document.addEventListener('click', () => { if (openDrop) { openDrop = null; renderDrop(); } });
// After an update the big timetables take a few minutes to reload: say which, and check again
let loadTimer = null;
function loadCountries() {
  return api.countries().then((c) => {
    liveCountries = c; drawAreas();
    const note = document.getElementById('loading-note');
    const list = (c && c.loading) || [];
    note.hidden = !list.length;
    if (list.length) note.innerHTML = `<span class="spin" aria-hidden="true"></span><span>Still loading ${esc(list.length > 4 ? list.slice(0, 4).join(', ') + ' and ' + (list.length - 4) + ' more' : list.join(', '))}. This takes a few minutes after an update.</span>`;
    clearTimeout(loadTimer);
    if (list.length) loadTimer = setTimeout(loadCountries, 30000);
  }).catch(() => {});
}
loadCountries();
{ const mc = document.getElementById('map-count'); if (!mc.innerHTML) mc.innerHTML = '<span class="pill wait-conn">Connecting</span> Getting live trains…'; }

async function openArea(a) {
  map.flyTo([a.lat, a.lon], 12, { duration: 0.8 });
  clearInterval(sheetTimer);
  let data = null;
  const html = () => {
    const rows = !data ? '<div class="empty">Loading…</div>'
      : data.error ? `<div class="empty">${esc(data.error)}</div>`
      : !data.moves.length ? '<div class="empty">No train movements reported within 15 km in the last hour.</div>'
      : data.moves.map((m) => {
        const bd = bandOf(m.delay);
        return `<button class="mrow" data-act="train" data-arg="${esc(m.id || m.code)}"><span class="btime">${hhmm(m.at)}</span><span class="hc b-${bd}">${esc(m.code)}</span>
          <span class="bplace"><b>${esc(m.event)} ${esc(m.name)}</b><small>${opBadge(m.toc)}${esc([m.dest ? 'to ' + m.dest : null, m.toc].filter(Boolean).join(' · '))}</small></span>
          <span class="mins c-${bd}">${esc(shortLate(m.delay))}</span></button>`;
      }).join('');
    return `<div class="st-head"><div><div class="meta">Watching · 15 km around</div><h2 id="sheet-title">${esc(a.name)}</h2></div></div>
      <div class="sheet-body">${rows}</div>
      <div class="sheet-actions"><button data-act="board">${esc(a.name)} board</button><button data-act="unwatch">Stop watching</button></div>`;
  };
  async function load() {
    data = await api.moves(a.lat, a.lon, 15).catch((e) => ({ error: e.message }));
    if (sheetOpen()) updateSheet(html());
  }
  openSheet(html(), {
    board: () => stationSheet(a.crs),
    // first tap: show the train's route so far on the map; tap again for its details
    train: (id) => {
      const m = data && data.moves && data.moves.find((x) => (x.id || x.code) === id);
      if (!m) return;
      closeCustomSheet();
      selectTrain({ id, code: m.code, delay: m.delay, toc: m.toc, dest: m.dest, last: m.name });
    },
    unwatch: () => { saveList(AREAS_KEY, loadList(AREAS_KEY).filter((x) => x.crs !== a.crs)); drawAreas(); closeCustomSheet(); }
  }, () => clearInterval(sheetTimer));
  load();
  sheetTimer = setInterval(() => { if (!document.hidden) load(); }, 20000);
}

// ---------- search ----------
// The Find button works even if the map itself hasn't loaded
document.getElementById('find-btn').addEventListener('click', (e) => {
  e.preventDefault();
  const list = document.getElementById('map-results');
  if (list) list.hidden = true;
  document.getElementById('map-q').blur();
  findTrainSheet();
});
function wireSearch() {
  const input = document.getElementById('map-q');
  const list = document.getElementById('map-results');
  const show = () => {
    const hits = searchStations(input.value);
    // first option: find a specific train (from a station, optionally to another, around a time)
    list.innerHTML = `<li><button data-find="1" class="find-opt"><b>Find a train…</b><small>by where &amp; when</small></button></li>` +
      hits.map((h) => `<li><button data-crs="${h.crs}"><b>${esc(h.name)}</b><small>${h.crs}</small></button></li>`).join('');
    list.hidden = false;
  };
  input.addEventListener('input', show);
  input.addEventListener('focus', show);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = list.querySelector('button[data-crs]'); if (first) first.click(); }
    if (e.key === 'Escape') { list.hidden = true; input.blur(); }
  });
  list.addEventListener('click', (e) => {
    if (e.target.closest('button[data-find]')) {
      list.hidden = true; input.blur();
      // if a station is already typed and matches exactly, start the search from it
      const hit = searchStations(input.value)[0];
      return findTrainSheet(hit && input.value.trim().length >= 3 && hit.name.toLowerCase().startsWith(input.value.trim().toLowerCase()) ? { crs: [hit.crs], label: hit.name } : null);
    }
    const b = e.target.closest('button[data-crs]');
    if (!b) return;
    const st = BY_CRS.get(b.dataset.crs);
    input.value = st.name;
    list.hidden = true;
    input.blur();
    map.flyTo([st.lat, st.lon], 13, { duration: 0.8 });
    stationSheet(st.crs);
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.map-search')) list.hidden = true; });
}

// ---------- where am I ----------
function locate() {
  if (!navigator.geolocation) return toast('This browser cannot share your location.');
  const btn = document.getElementById('locate');
  btn.classList.add('busy');
  navigator.geolocation.getCurrentPosition((pos) => {
    btn.classList.remove('busy');
    const { latitude: lat, longitude: lon } = pos.coords;
    meLayer.clearLayers();
    L.circleMarker([lat, lon], { radius: 8, color: '#FFFFFF', weight: 3, fillColor: '#2F80FF', fillOpacity: 1 }).addTo(meLayer);
    map.flyTo([lat, lon], 13, { duration: 0.8 });
    const n = nearest(lat, lon, 1)[0];
    if (n) toast(`Nearest station: ${n.name} (${n.km.toFixed(1)} km)`);
  }, (err) => {
    btn.classList.remove('busy');
    toast(err.code === 1 ? 'Location is turned off for this app. Allow it in Settings › Safari › Location.' : 'Could not find your location just now.');
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
}
