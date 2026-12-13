// The app: design A (signal box panel), design C (route line) and the tabs.
// Gets live updates from the data service; if it can't reach one,
// it runs demo trains in the browser so there's always something to see.

import { COUNTRIES, flagSVG } from './countries.js';
import { API_BASE } from './config.js';
import { buildView, band } from './model.js';
import { createSim } from './sim.js';
import * as api from './api.js';
import { closeCustomSheet, openSheet as openCustom, toast, bandOf, opBadge } from './ui.js';
import { showMap, trainSheet, stationSheet, focusTrain, isLuMode } from './mapview.js';
import * as route from './route.js';
import { BY_CRS, searchStations, addStations } from './geo.js';
import { showBoards } from './boards.js';
import { showNetwork, showNetworkPage } from './network.js';

const $view = document.getElementById('view');
const $sheet = document.getElementById('sheet');
const $sheetCard = $sheet.querySelector('.sheet-card');

let savedPanel = 0;
try { savedPanel = Number(localStorage.getItem('mtt.panel')) || 0; } catch { /* default */ }
const ui = { tab: 'panel', panel: savedPanel, route: 0, selected: null, view: null, source: 'wait' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const hhmm = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const lateText = (d, cancelled) => cancelled ? 'Cancelled' : d == null ? 'No timing yet' : d >= 1 ? `${d} min late` : d <= -1 ? `${-d} min early` : 'On time';
const shortLate = (d, cancelled) => cancelled ? 'Canc' : d == null ? '–' : d >= 1 ? `+${d}` : 'On time';

// ---------- data ----------
function startDemo() {
  if (ui.source === 'demo') return;
  ui.source = 'demo';
  api.useDemo();
  const sim = createSim();
  const update = () => { ui.view = buildView(sim.raw); render(); };
  update();
  setInterval(() => { sim.tick(); update(); }, 4000);
}

// With a live service configured the app only ever shows real data: if the
// service can't be reached it says so and keeps trying, rather than showing
// demo trains. Demo trains are only for a copy of the app with no service.
// Mobile data matters: the signal-panel stream (the biggest flow of data) is only open while the
// Signals tab is on screen, and carries just the panel being shown. Everything else asks the data
// service when it needs to, and stops while the app is in the background.
let stream = null, streamPanel = -1;
function connect() {
  if (API_BASE === null || typeof EventSource === 'undefined') return startDemo();
  // (a plain timer rather than AbortSignal.timeout, which older iPhones don't have)
  const timed = (url) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 8000); return fetch(url, { cache: 'no-store', signal: c.signal }).finally(() => clearTimeout(t)); };
  const check = () => api.track(timed(API_BASE + '/api/health'))
    .then((r) => { if (!r.ok) throw new Error(); api.useServer(API_BASE); if (ui.source !== 'server') { ui.source = 'server'; render(); } syncStream(); })
    .catch(() => { if (ui.source !== 'offline') { ui.source = 'offline'; api.useOffline(API_BASE); render(); } setTimeout(check, 15000); });
  check();
}
function syncStream() {
  if (API_BASE === null || typeof EventSource === 'undefined' || ui.source === 'wait') return;
  const want = ui.tab === 'panel' && !document.hidden;
  if (stream && (!want || streamPanel !== ui.panel)) { stream.close(); stream = null; }
  if (!want || stream) return;
  streamPanel = ui.panel;
  stream = new EventSource(API_BASE + '/api/stream?panel=' + ui.panel);
  stream.onmessage = (e) => {
    if (ui.source !== 'server') { api.useServer(API_BASE); ui.source = 'server'; }
    ui.view = JSON.parse(e.data);
    render();
  };
}
document.addEventListener('visibilitychange', syncStream);

// the moving bar at the top: appears when something has taken more than a third of a second
const busyBar = document.getElementById('busybar');
let busyTimer = null;
window.addEventListener('mtt:busy', (e) => {
  if (e.detail > 0) { if (!busyTimer && busyBar.hidden) busyTimer = setTimeout(() => { busyTimer = null; busyBar.hidden = false; }, 350); }
  else { clearTimeout(busyTimer); busyTimer = null; busyBar.hidden = true; }
});

// ---------- shared bits ----------
function statusLine(v) {
  const live = v.mode === 'live';
  return `<span class="pill ${live ? 'live' : 'demo'}">${live ? 'Live' : 'Demo trains'}</span><span>${live ? 'from signalling' : 'invented for testing'} · ${clock(v.updated)}</span>`;
}

function findTrain(code) {
  const v = ui.view;
  for (const r of v.routes) { const t = r.trains.find((x) => x.code === code); if (t) return t; }
  for (const p of v.panels) for (const tr of p.tracks) { const b = tr.berths.find((x) => x.code === code); if (b) return { code, delay: b.delay, band: b.band, desc: null, last: null, track: tr.name, area: p.name }; }
  return null;
}

// ---------- A: signal box panel ----------
// Design A, drawn like a signaller's IECC screen: black background, grey track,
// occupied track lit white, headcodes in boxes coloured by delay, tiny signal heads.
const PW = 760; // the panel is drawn landscape, at least this wide
// width-to-height of the space the panel gets: the screen in landscape, the long side in portrait
function panelAspect() {
  const w = window.innerWidth, h = window.innerHeight;
  if (w > h) return Math.max(1.6, (w - 24) / Math.max(200, h - 70 - 52));
  return Math.max(1.6, (h - 260) / Math.max(200, w - 24));
}

function panelChips() {
  return `<div class="pchips" role="tablist" aria-label="Choose a signal panel">${ui.view.panels.map((x, i) => `<button role="tab" class="pchip" data-panel="${i}" aria-selected="${i === ui.panel}">${esc(x.name)}</button>`).join('')}</div>`;
}

function renderPanel() {
  if (ui.panel >= ui.view.panels.length) ui.panel = 0;
  const p = ui.view.panels[ui.panel];
  if (!p) return '';
  const quiet = p.quietMins === null
    ? `<div class="sub"><span class="pill wait">Waiting for area ${esc(p.area)}</span></div>`
    : p.quietMins >= 5 ? `<div class="sub"><span class="pill wait c-bad">No signalling messages from ${esc(p.area)} for ${p.quietMins} min</span></div>` : '';
  const head = panelChips() + `<header class="head"><h1>${esc(p.name)}</h1><div class="sub">${esc(p.subtitle)}</div><div class="sub">${statusLine(ui.view)}</div>${quiet}</header>`;
  if (!p.tracks.length) {
    return head + `<div class="iecc-wrap"><div class="iecc-empty">${esc(p.note || 'Building the layout from Network Rail\'s berth data…')}</div></div>`;
  }

  const n = p.tracks.length;
  const cols = p.cols || 8, edges = p.edges || null;
  const ROW = 30, TOPY = 52;
  const rowY = (i) => TOPY + i * ROW + ROW / 2;
  const H = TOPY + n * ROW + 34;
  // as wide as the screen allows, and only the columns that have track in them,
  // so the station spreads right across the panel
  const W = Math.max(PW, Math.round(H * panelAspect()));
  const used = [...new Set(p.tracks.flatMap((t) => t.berths.map((b) => b.col)))].sort((a, b) => a - b);
  const slot = new Map(used.map((c, i) => [c, i]));
  const M = edges ? 66 : 16;                         // side margins: trains further out are listed there
  const cw = (W - 2 * M) / Math.max(1, used.length), bw = Math.min(34, cw - 6);
  const cx = (c) => M + ((slot.get(c) ?? 0) + 0.5) * cw;
  const L = 6, R = W - 6;
  let g = '';

  // roads
  p.tracks.forEach((t, i) => {
    if (!t.berths.length) return;
    const minCol = Math.min(...t.berths.map((b) => b.col)), maxCol = Math.max(...t.berths.map((b) => b.col));
    const start = cx(minCol) - cw / 2 + 1, end = cx(maxCol) + cw / 2 - 1;
    g += `<line x1="${start}" y1="${rowY(i)}" x2="${end}" y2="${rowY(i)}" class="tk"/>`;
    if (minCol > 0) g += `<line x1="${start}" y1="${rowY(i) - 5}" x2="${start}" y2="${rowY(i) + 5}" class="tk"/>`;
    if (maxCol < cols - 1) g += `<line x1="${end}" y1="${rowY(i) - 5}" x2="${end}" y2="${rowY(i) + 5}" class="tk"/>`;
  });

  if (!edges) {
    // demo layout: each road fans into the main lines at both ends
    const lx = cx(0) - cw / 2 - 4, rx = cx(cols - 1) + cw / 2 + 4, mains = 4;
    const mainY = (k) => TOPY + (n * ROW) * (k + 0.5) / mains;
    p.tracks.forEach((t, i) => {
      const k = Math.min(mains - 1, Math.floor(i * mains / n));
      const minCol = Math.min(...t.berths.map((b) => b.col)), maxCol = Math.max(...t.berths.map((b) => b.col));
      if (minCol === 0) g += `<path d="M${L + 10} ${mainY(k)} L${lx} ${rowY(i)}" class="tk"/>`;
      if (maxCol === cols - 1) g += `<path d="M${rx} ${rowY(i)} L${R - 10} ${mainY(k)}" class="tk"/>`;
    });
    for (let k = 0; k < mains; k++) g += `<line x1="${L}" y1="${mainY(k)}" x2="${L + 10}" y2="${mainY(k)}" class="tk"/><line x1="${R - 10}" y1="${mainY(k)}" x2="${R}" y2="${mainY(k)}" class="tk"/>`;
  }

  // platforms
  p.tracks.forEach((t, i) => {
    const pc = t.berths.filter((b) => b.kind === 'platform').map((b) => b.col);
    if (!pc.length) return;
    const x1 = cx(Math.min(...pc)) - cw / 2 + 2, x2 = cx(Math.max(...pc)) + cw / 2 - 2;
    g += `<rect x="${x1}" y="${rowY(i) + 9}" width="${x2 - x1}" height="4" class="i-plat"/>`;
    g += `<text x="${(x1 + x2) / 2}" y="${rowY(i) + 13}" class="pnum" text-anchor="middle" dy="0.1em">${esc(t.name)}</text>`;
  });

  // trains further out than drawn, at each edge, nearest first
  if (edges) {
    p.tracks.forEach((t, i) => {
      for (const b of t.berths) {
        if (b.col !== 0 && b.col !== cols - 1) continue; // only the outermost approaches have trains beyond
        const list = edges[i + ':' + b.col];
        if (!list || !list.length) continue;
        const left = b.col === 0, y = rowY(i);
        const x = left ? M / 2 : W - M / 2;
        g += `<line x1="${left ? 4 : cx(b.col) + cw / 2}" y1="${y}" x2="${left ? cx(b.col) - cw / 2 : W - 4}" y2="${y}" class="tk"/>`;
        const tr = list[0];
        if (list.length === 1) {
          g += `<g class="hcbox b-${tr.band}" data-train="${esc(tr.code)}" tabindex="0" role="button" aria-label="${esc(tr.code)}, ${tr.dist} sections further out, ${esc(lateText(tr.delay, tr.cancelled))}">
            <rect x="${x - 17}" y="${y - 7.5}" width="34" height="15" rx="1.5"/><text x="${x}" y="${y + 3.6}" text-anchor="middle">${esc(tr.code)}</text></g>`;
        } else {
          // several trains on this line: one box, tap for the list (like the map's bubbles)
          const worst = list.reduce((w, t) => (({ bad: 3, mid: 2, ok: 1, none: 0 })[t.band] > ({ bad: 3, mid: 2, ok: 1, none: 0 })[w.band] ? t : w), list[0]);
          g += `<g class="hcbox grp b-${worst.band}" data-edge="${i}:${b.col}" tabindex="0" role="button" aria-label="${list.length} trains on this line beyond road ${esc(t.name)}">
            <rect x="${x - 25}" y="${y - 7.5}" width="50" height="15" rx="7.5"/><text x="${x}" y="${y + 3.6}" text-anchor="middle">${list.length} trains</text></g>`;
        }
      }
    });
  }

  // berths: occupied track, signal heads, headcodes
  p.tracks.forEach((t, i) => {
    const y = rowY(i);
    for (const b of t.berths) {
      const x = cx(b.col);
      if (b.code) g += `<line x1="${x - cw / 2 + 2}" y1="${y}" x2="${x + cw / 2 - 2}" y2="${y}" class="i-occglow"/><line x1="${x - cw / 2 + 2}" y1="${y}" x2="${x + cw / 2 - 2}" y2="${y}" class="i-occ"/>`;
      const sx = b.col < cols / 2 ? x + cw / 2 - 2 : x - cw / 2 + 2;
      const cls = b.signal === 'on' ? 'on' : b.signal === 'off' ? 'off' : 'unk';
      g += `<line x1="${sx}" y1="${y - 2}" x2="${sx}" y2="${y - 8}" class="stem"/><circle cx="${sx}" cy="${y - 10.5}" r="2.8" class="sg ${cls}"><title>Signal ${esc(p.area + b.id)}</title></circle>`;
      if (b.code) {
        g += `<g class="hcbox b-${b.band}" data-train="${esc(b.code)}" tabindex="0" role="button" aria-label="${esc(b.code)} at platform road ${esc(t.name)}, ${esc(lateText(b.delay))}">
          <rect x="${x - bw / 2}" y="${y - 7.5}" width="${bw}" height="15" rx="1.5"/><text x="${x}" y="${y + 3.6}" text-anchor="middle">${esc(b.code)}</text></g>`;
      } else {
        g += `<rect x="${x - bw / 2}" y="${y - 7.5}" width="${bw}" height="15" rx="1.5" class="berth-empty"><title>Berth ${esc(b.id)}</title></rect>`;
      }
    }
  });

  // labels
  g += `<text x="${W / 2}" y="20" class="lbl big" text-anchor="middle">${esc(p.name.toUpperCase())}</text>`;
  g += `<text x="${L + 4}" y="38" class="lbl">◀ ${esc(p.ends[0])}</text><text x="${R - 4}" y="38" class="lbl" text-anchor="end">${esc(p.ends[1])} ▶</text>`;
  g += `<text x="${L + 4}" y="${H - 12}" class="clock">${new Date(ui.view.updated).toLocaleTimeString('en-GB', { timeZone: 'Europe/London' })}</text>`;
  g += `<text x="${R - 4}" y="${H - 12}" class="lbl small" text-anchor="end">TD ${esc((p.areas || [p.area]).join(' · '))}</text>`;

  const late = p.late.length
    ? p.late.map((t) => `<button class="row" data-train="${esc(t.code)}"><span class="hc b-${band(t)}">${esc(t.code)}</span><span class="what">${esc(t.desc || 'Platform road ' + t.track)}</span><span class="mins c-${band(t)}">${esc(shortLate(t.delay, t.cancelled))}</span></button>`).join('')
    : `<div class="empty">Nothing running late here right now.</div>`;

  return `${head}
    <p class="turn-hint">Turn your phone sideways for the panel</p>
    <div class="landbox"><div class="iecc-wrap land" data-aspect="${(W / H).toFixed(4)}"><svg class="iecc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Signal panel for ${esc(p.name)}">${g}</svg></div></div>
    <p class="note">Tap a headcode for that train. ${edges ? 'Trains further out are listed at each edge, nearest first. ' : ''}Pinch to zoom in.</p>
    ${legend()}
    <section class="list"><div class="list-h">Late on this panel</div>${late}</section>`;
}

function legend() {
  const extra = ui.tab === 'route'
    ? '<span><i class="b-none"></i>No recent trains</span>'
    : '<span><b class="sig on" style="position:static;transform:none"></b>Signal on</span><span><b class="sig off" style="position:static;transform:none"></b>Signal off</span>';
  return `<div class="legend"><span><i class="b-ok"></i>On time</span><span><i class="b-mid"></i>2–9 late</span><span><i class="b-bad"></i>10+ late</span>${extra}</div>`;
}

// ---------- C: route line (any route you choose) ----------
let routeData = null;
let routeTimer = null;
const ROUTE_POLL_MS = 20000;

async function loadRoute() {
  const r = route.currentRoute();
  const d = await route.refresh(r).catch(() => null);
  if (d && d.id === route.currentRoute().id) { routeData = d; if (ui.tab === 'route') render(); }
}
function startRoute() {
  if (routeTimer) return;
  loadRoute();
  routeTimer = setInterval(() => { if (ui.tab === 'route' && !document.hidden) loadRoute(); }, ROUTE_POLL_MS);
}
function useRoute(r) {
  const c = route.setRoute(r);
  if (!c) return;
  routeData = null;
  closeCustomSheet();
  switchTab('route');
  loadRoute();
}

function renderRoute() {
  const r = route.currentRoute();
  const d = routeData && routeData.id === r.id && !routeData.error ? routeData : null;
  const first = esc(BY_CRS.get(r.crs[0]).name), last = esc(BY_CRS.get(r.crs[r.crs.length - 1]).name);
  const head = `<header class="head route-head"><div class="rh-top"><h1>${esc(r.name)}</h1><div class="rh-btns"><button class="change" data-act-route="pick">Change</button></div></div>
    <div class="sub">${r.crs.length} stations · ${route.routeKm(r)} km${d ? ' · ' + (d.mode === 'live' ? '<span class="pill live">Live</span>' : '<span class="pill demo">Demo</span>') + ' ' + hhmm(d.updated) : ''}</div></header>`;
  if (routeData && routeData.error && routeData.id === r.id) return head + `<div class="empty">${esc(routeData.error)}</div>`;
  if (!d) return head + `<div class="empty">Finding trains on this route…</div>`;

  // Each section is tall enough for the trains in it, so busy stretches open up
  const n = r.crs.length;
  const counts = d.sections.down.map((s, i) => s.count + d.sections.up[i].count);
  const gaps = counts.map((c) => Math.max(70, 40 + c * 38));
  const ys = [12];
  for (let i = 0; i < n - 1; i++) ys.push(ys[i] + gaps[i]);
  const yAt = (pos) => { const i = Math.min(n - 2, Math.floor(pos)); return ys[i] + (pos - i) * gaps[i]; };
  // Railway convention: Up is towards London, drawn on the left; Down on the right.
  // Internally 'down' means towards the bottom of the screen (the end of the station list).
  const LON = BY_CRS.get('CHX') || { lat: 51.5074, lon: -0.1278 };
  const dist = (c) => { const p = BY_CRS.get(c); return Math.hypot(p.lat - LON.lat, (p.lon - LON.lon) * 0.62); };
  const upIsToTop = dist(r.crs[0]) <= dist(r.crs[n - 1]);
  const railUp = upIsToTop ? 'up' : 'down';           // which internal direction is the railway's Up
  const xOf = (dir) => (dir === railUp ? 14 : 42);    // Up line left, Down line right
  const upEnd = upIsToTop ? first : last, downEnd = upIsToTop ? last : first;
  let html = '';
  for (const dir of ['down', 'up']) {
    d.sections[dir].forEach((s, i) => {
      html += `<div class="seg b-${s.band}" style="left:${xOf(dir)}px;top:${ys[i] + 6}px;height:${gaps[i]}px"></div>`;
    });
  }
  d.stations.forEach((name, i) => {
    const y = ys[i];
    html += `<div class="stn" style="left:10px;top:${y}px"></div><div class="stn" style="left:38px;top:${y}px"></div>`;
    html += `<button class="sname" data-act-route="station" data-crs="${esc(d.crs[i])}" style="top:${y - 3}px">${esc(name)}</button>`;
  });
  // only trains whose direction is known go in the up / down columns (no guessing); all count in the averages
  const placed = d.trains.filter((t) => t.dir).map((t) => ({ t, y: 7 + yAt(t.pos) })).sort((a, b) => a.y - b.y);
  let lastChip = -Infinity;
  for (const { t, y } of placed) {
    html += `<div class="tdot b-${t.band}" style="left:${xOf(t.dir) - 6}px;top:${y - 9}px"></div>`;
    let cy = Math.max(y - 16, lastChip + 36);
    // keep chips off the station names
    for (const sy of ys) if (cy < sy + 18 && cy + 32 > sy - 8) cy = sy + 18;
    lastChip = cy;
    html += `<button class="chip" data-rtrain="${esc(t.id)}" style="top:${cy}px" aria-label="${esc(t.code)} towards ${t.dir === 'down' ? last : first}, ${esc(lateText(t.delay, t.cancelled))}">
      <span class="arrow">${t.dir === 'down' ? '↓' : '↑'}</span><span class="code">${esc(t.code)}</span><span class="late b-${t.band}">${esc(shortLate(t.delay, t.cancelled))}</span>${t.dest ? `<span class="cdest">${esc(t.dest)}</span>` : ''}</button>`;
  }
  const s = d.summary;
  const avgBand = s.avg == null ? 'none' : band({ delay: s.avg });
  const worst = s.worst && s.worst.delay >= 2 ? `Worst: ${esc(s.worst.code)} ${esc(shortLate(s.worst.delay))}${s.worst.last ? ' near ' + esc(s.worst.last) : ''}` : 'Nothing badly late';
  const height = Math.max(ys[n - 1] + 40, lastChip + 44);

  return `${head}
    <button class="summary" data-act-route="late" aria-label="List the trains on this route">
      <div class="avg b-${avgBand}"><b>${s.avg == null ? '–' : '+' + s.avg}</b><small>MIN AVG</small></div>
      <div class="sum-text"><div class="t1">${s.lateCount} of ${s.total} trains running late</div><div class="t2">${worst}</div></div>
      <span class="sum-chev" aria-hidden="true">›</span>
    </button>
    <div class="cols"><span class="updn">${flipButton(r, upIsToTop, last)}</span><span>Station</span></div>
    <div class="strip" style="height:${height}px">${html}</div>
    ${legend()}
    <p class="note">Left line: Up, towards ${upEnd}. Right line: Down, towards ${downEnd}. Tap the arrows to swap top and bottom (N marks the northern end), or a station for its board. Trains are placed by the last point Network Rail reported them at, including junctions and passing points between the stations shown; a section keeps the colour of the last train through it for 20 minutes.</p>`;
}

// The trains on the route, late ones first; tap one for its train screen
function routeTrainsSheet() {
  if (!routeData || !routeData.trains) return;
  const r = route.currentRoute();
  const top = BY_CRS.get(r.crs[0]).name, bottom = BY_CRS.get(r.crs[r.crs.length - 1]).name;
  const all = [...routeData.trains].sort((a, b) => (b.cancelled - a.cancelled) || (b.delay ?? -99) - (a.delay ?? -99));
  const late = all.filter((t) => t.cancelled || t.delay >= 2), rest = all.filter((t) => !(t.cancelled || t.delay >= 2));
  const row = (t) => {
    const bd = bandOf(t.delay, t.cancelled);
    return `<button class="row" data-act="train" data-arg="${esc(t.id)}"><span class="hc b-${bd}">${esc(t.code)}</span>
      <span class="what">${t.dest ? 'to ' + esc(t.dest) : t.dir ? 'towards ' + esc(t.dir === 'down' ? bottom : top) : 'on this route'}<small class="sub-line">${opBadge(t.toc)}${esc([t.last ? 'last seen ' + t.last : null, t.toc].filter(Boolean).join(' · '))}</small></span><span class="mins c-${bd}">${esc(shortLate(t.delay, t.cancelled))}</span></button>`;
  };
  openCustom(`<div class="st-head"><div><div class="meta">${esc(r.name)}</div><h2 id="sheet-title">${late.length} of ${all.length} trains running late</h2></div></div>
    <div class="sheet-body list flush">
      ${late.length ? `<div class="list-h">Late</div>${late.map(row).join('')}` : '<div class="empty">Nothing running late on this route right now.</div>'}
      ${rest.length ? `<div class="list-h">On time</div>${rest.map(row).join('')}` : ''}
    </div>`, {
    train: (id) => { const t = all.find((x) => x.id === id); if (t) trainSheet(t); }
  });
}

// Swap which end is at the top
// The swap button: left arrow = the Up line's direction, right arrow = the Down line's (they swap sides
// when the route is flipped); N sits by the arrow pointing to the northern end of the route.
function flipButton(r, upIsToTop, last) {
  const top = BY_CRS.get(r.crs[0]), bottom = BY_CRS.get(r.crs[r.crs.length - 1]);
  const northTop = top.lat >= bottom.lat;
  const arrow = (toTop) => `<span class="fa${toTop === northTop ? ' n' + (northTop ? 't' : 'b') : ''}"><i>${toTop ? '↑' : '↓'}</i>${toTop === northTop ? '<em>N</em>' : ''}</span>`;
  return `<button class="flip" data-act-route="flip" aria-label="Swap top and bottom: put ${last} at the top. North is at the ${northTop ? 'top' : 'bottom'}.">${arrow(upIsToTop)}${arrow(!upIsToTop)}</button>`;
}

function flipRoute() {
  const cur = route.currentRoute();
  useRoute({ id: cur.id.endsWith('~r') ? cur.id.slice(0, -2) : cur.id + '~r', name: cur.name.includes(' – ') ? cur.name.split(' – ').reverse().join(' – ') : cur.name, crs: [...cur.crs].reverse() });
}

// Choosing a route: main lines, your recent routes, or build one
function routePicker() {
  const cur = route.currentRoute();
  const row = (r, act) => `<button class="row" data-act="${act}" data-arg="${esc(r.id)}"><span class="what"><b>${esc(r.name)}</b><small class="sub-line">${r.crs.length} stations · ${route.routeKm(r)} km</small></span>${r.id === cur.id ? '<span class="tick">✓</span>' : ''}</button>`;
  const recent = route.recentRoutes();
  openCustom(`<div class="st-head"><div><div class="meta">Route tab</div><h2 id="sheet-title">Choose a route</h2></div></div>
    <div class="sheet-body list flush">
      <div class="list-h">Build your own</div>
      <button class="row" data-act="build"><span class="what"><b>Pick stations in order</b><small class="sub-line">Or open a train and tap "Make this my route"</small></span><span class="tick">＋</span></button>
      <button class="row" data-act="reverse"><span class="what"><b>Flip this route</b><small class="sub-line">${esc(route.nameFor([...cur.crs].reverse()))}</small></span><span class="tick">⇅</span></button>
      ${recent.length ? `<div class="list-h">Your recent routes</div>${recent.map((r) => row(r, 'recent')).join('')}` : ''}
      <div class="list-h">Main lines</div>${route.PRESETS.map((r) => row(r, 'preset')).join('')}
    </div>`, {
    preset: (id) => useRoute(route.PRESETS.find((r) => r.id === id)),
    recent: (id) => useRoute(recent.find((r) => r.id === id)),
    reverse: () => flipRoute(),
    build: () => routeBuilder()
  });
}

function routeBuilder(startCrs) {
  const picked = startCrs ? [startCrs] : [];
  const listHTML = () => picked.length
    ? picked.map((c, i) => `<div class="rb-stop"><i></i><span>${esc(BY_CRS.get(c).name)}</span><button data-act="remove" data-arg="${i}" aria-label="Remove ${esc(BY_CRS.get(c).name)}">✕</button></div>`).join('')
    : '<div class="empty">Add the stations in the order the trains run.</div>';
  openCustom(`<div class="st-head"><div><div class="meta">Build a route</div><h2 id="sheet-title">Pick stations in order</h2></div></div>
    <div class="sheet-body">
      <div id="rb-list" class="rb-list"></div>
      <label class="search rb-search" for="rb-q"><input id="rb-q" type="search" placeholder="Add a station" autocomplete="off" enterkeyhint="done"></label>
      <ul id="rb-results" class="results inline" hidden></ul>
      <p class="note">Tip: add the main stations along the line. Trains between them are placed on the route automatically.</p>
    </div>
    <div class="sheet-actions one"><button data-act="use" id="rb-use">Use this route</button></div>`, {
    remove: (i) => { picked.splice(Number(i), 1); draw(); },
    add: (crs) => { if (picked[picked.length - 1] !== crs) picked.push(crs); q.value = ''; results.hidden = true; draw(); q.focus(); },
    use: () => { if (picked.length >= 2) useRoute({ crs: picked }); }
  });
  const q = document.getElementById('rb-q'), results = document.getElementById('rb-results');
  const draw = () => {
    document.getElementById('rb-list').innerHTML = listHTML();
    const use = document.getElementById('rb-use');
    use.disabled = picked.length < 2;
    use.textContent = picked.length < 2 ? `Add ${2 - picked.length} more station${picked.length === 1 ? '' : 's'}` : `Use this route (${picked.length} stations)`;
  };
  q.addEventListener('input', () => {
    const hits = searchStations(q.value, 6);
    results.innerHTML = hits.map((h) => `<li><button data-act="add" data-arg="${h.crs}"><b>${esc(h.name)}</b><small>${h.crs}</small></button></li>`).join('');
    results.hidden = !hits.length;
  });
  draw();
  if (!startCrs) setTimeout(() => q.focus(), 50);
}

window.addEventListener('mtt:route', (e) => { useRoute(e.detail.route); toast(e.detail.quiet ? `${e.detail.route.name} is now on the Route tab` : `Route set from ${e.detail.train}'s stops`); });
window.addEventListener('mtt:tubemap', () => showNetworkPage('status'));
window.addEventListener('mtt:showtrain', (e) => { switchTab('map'); focusTrain(e.detail.train); });
window.addEventListener('mtt:build', (e) => { switchTab('route'); routeBuilder(e.detail.crs); });

// ---------- train sheet ----------
function openSheet(code) {
  // A panel headcode linked to a real train (same headcode, near this station) opens the full train screen
  const p = ui.view.panels[ui.panel];
  if (p && ui.tab === 'panel') {
    const all = [...p.tracks.flatMap((t) => t.berths), ...p.late, ...Object.values(p.edges || {}).flat()];
    const hit = all.find((b) => b.code === code && b.natId);
    if (hit) return trainSheet({ id: hit.natId, code, delay: hit.delay, cancelled: hit.cancelled });
  }
  ui.selected = code;
  $sheet.dataset.kind = '';
  renderSheet();
  $sheet.hidden = false;
  $sheetCard.querySelector('.close')?.focus();
}
function closeSheet() { ui.selected = null; $sheet.hidden = true; }
function renderSheet() {
  if (!ui.selected) return;
  const t = findTrain(ui.selected);
  const b = t ? t.band : 'none';
  const last = t && t.last ? `${esc(t.last.event)} ${esc(t.last.name)} at ${hhmm(t.last.at)}` : t && t.track ? `In the ${esc(t.area)} panel on ${esc(t.track)}` : 'Not seen recently';
  $sheetCard.innerHTML = `
    <div class="grab"></div>
    <div class="sheet-top">
      <div class="big b-${b}">${t ? esc(shortLate(t.delay, t.cancelled)) : '–'}</div>
      <div><div class="meta">${esc(ui.selected)}</div><h2 id="sheet-title">${esc((t && t.desc) || 'Train ' + ui.selected)}</h2><p>${t ? esc(lateText(t.delay, t.cancelled)) : ''}</p></div>
    </div>
    <p>${last}</p>
    <p class="note" style="padding:0">Not matched to a timetabled train yet: no train with this headcode has reported near here. Freight and short-notice trains often aren't in the timetable.</p>
    <button class="close">Close</button>`;
}

// The trains further out on one line at the edge of the panel, nearest first
function edgeSheet(id) {
  const p = ui.view.panels[ui.panel];
  const list = (p && p.edges && p.edges[id]) || [];
  const [road, col] = id.split(':').map(Number);
  const side = col === 0 ? p.ends[0] : p.ends[1];
  const rows = list.map((t) => {
    const bd = bandOf(t.delay, t.cancelled);
    return `<button class="row" data-act="train" data-arg="${esc(t.code)}"><span class="hc b-${bd}">${esc(t.code)}</span>
      <span class="what">${t.dist + 5} sections from the platform<small class="sub-line">${esc(side)} side · beyond road ${esc(p.tracks[road] ? p.tracks[road].name : '')}</small></span>
      <span class="mins c-${bd}">${esc(t.delay == null && !t.cancelled ? '–' : shortLate(t.delay, t.cancelled))}</span></button>`;
  }).join('');
  openCustom(`<div class="st-head"><div><div class="meta">${esc(p.name)} · ${col === 0 ? '◀' : '▶'} ${esc(side)}</div><h2 id="sheet-title">${list.length} trains on this line</h2></div></div>
    <div class="sheet-body list flush">${rows || '<div class="empty">No trains here now.</div>'}</div>`, {
    train: (code) => { closeCustomSheet(); openSheet(code); }
  });
}

// The panel is landscape. In portrait it's drawn turned on its side, filling the width,
// so turning the phone shows it the right way up; in landscape it fits the screen height.
function fitPanel() {
  const box = $view.querySelector('.landbox'), wrap = box && box.querySelector('.iecc-wrap');
  if (!wrap) return;
  const aspect = Number(wrap.dataset.aspect) || 1.8;
  const portrait = window.innerHeight > window.innerWidth;
  document.body.classList.toggle('panel-portrait', portrait);
  if (portrait) {
    const w = box.clientWidth;
    const long = w * aspect;
    box.style.height = long + 'px';
    Object.assign(wrap.style, { position: 'absolute', top: '0', left: '0', width: long + 'px', margin: '0', transformOrigin: 'top left', transform: `translateX(${w}px) rotate(90deg)` });
  } else {
    box.style.height = '';
    Object.assign(wrap.style, { position: '', top: '', left: '', width: '', margin: '', transformOrigin: '', transform: '' });
  }
}
let lastShape = '';
window.addEventListener('resize', () => {
  if (ui.tab !== 'panel') return;
  const shape = window.innerWidth > window.innerHeight ? 'l' : 'p';
  if (shape !== lastShape) { lastShape = shape; render(); centrePanel(); } else fitPanel();
});
// After turning the phone, bring the panel to the middle of the screen (iPhone settles its size
// a moment after the turn, so this runs twice)
function centrePanel() {
  const go = () => {
    if (ui.tab !== 'panel') return;
    const wrap = $view.querySelector('.landbox .iecc-wrap') || $view.querySelector('.landbox');
    if (!wrap) return;
    const r = wrap.getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + r.top + r.height / 2 - window.innerHeight / 2), behavior: 'auto' });
  };
  setTimeout(go, 120);
  setTimeout(go, 450);
}

// Irish (and later other countries') stations, once the live service is connected
api.extraStations().then(addStations).catch(() => {});

// ---------- render & events ----------
function render() {
  const light = ui.tab === 'route';
  document.body.dataset.theme = light ? 'light' : 'dark';
  document.body.dataset.tab = ui.tab;
  document.querySelector('meta[name="theme-color"]').content = light ? '#FFFFFF' : '#0B0D12';
  document.getElementById('mapview').hidden = ui.tab !== 'map';
  document.getElementById('boardsview').hidden = ui.tab !== 'boards';
  document.getElementById('netview').hidden = ui.tab !== 'network';
  document.getElementById('infoview').hidden = ui.tab !== 'info';
  $view.hidden = ui.tab !== 'panel' && ui.tab !== 'route';
  if ($view.hidden) return;
  if (!ui.view && ui.tab === 'panel') {
    const msg = ui.source === 'offline' ? '<span class="pill wait c-bad">Offline</span><span>Can\'t reach the live data. Retrying automatically.</span>' : '<span class="pill wait">Connecting…</span>';
    $view.innerHTML = `<header class="head"><h1>Train Tracker</h1><div class="sub">${msg}</div></header>`;
    return;
  }
  // keep your place on the page when live updates redraw it (otherwise the page jumps to the top)
  const keepY = window.scrollY;
  $view.innerHTML = ui.tab === 'panel' ? renderPanel() : renderRoute();
  if (ui.tab === 'panel') fitPanel();
  if (keepY) window.scrollTo(0, keepY);
  if (ui.selected) renderSheet();
}

function switchTab(tab) {
  if (tab !== 'info') ui.lastTab = tab;
  ui.tab = tab;
  document.body.dataset.tab = tab; // the LU colours apply on the map only while the LU view is on
  document.querySelectorAll('.tab').forEach((t) => { if (t.dataset.tab === tab) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  render();
  syncStream();
  if (tab === 'panel' && window.innerWidth > window.innerHeight) centrePanel();
  if (tab === 'map') showMap();
  if (tab === 'boards') showBoards();
  if (tab === 'route') startRoute();
  if (tab === 'network') {
    showNetwork(document.getElementById('netview'), { train: trainSheet, station: (crs) => stationSheet(crs) });
    if (isLuMode()) requestAnimationFrame(() => showNetworkPage('status', false)); // coming from the Underground map: open at Tube status
  }
}

document.getElementById('info-btn').addEventListener('click', () => { fillGuideCountries(); switchTab('info'); });

// The guide's Countries card, from the same list as the map's Countries dropdown
function fillGuideCountries() {
  const el = document.getElementById('guide-countries');
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  el.innerHTML = COUNTRIES.map((c) => `<div class="gc-row">${flagSVG(c.id, 'big')}<div><b>${c.name}</b><small>${c.operators.join(', ')}</small>
    <small>${c.map ? 'Trains on the map, live boards' : 'Live boards (no train positions published)'}${c.extra ? ' · ' + c.extra : ''}</small></div></div>`).join('');
}
document.getElementById('info-back').addEventListener('click', () => switchTab(ui.lastTab || 'map'));

document.querySelector('.tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (btn) switchTab(btn.dataset.tab);
});
$view.addEventListener('click', (e) => {
  const eg = e.target.closest('[data-edge]');
  if (eg) return edgeSheet(eg.dataset.edge);
  const pc = e.target.closest('[data-panel]');
  if (pc) { ui.panel = Number(pc.dataset.panel); try { localStorage.setItem('mtt.panel', String(ui.panel)); } catch { /* not saved */ } render(); syncStream(); return; }
  const rt = e.target.closest('[data-rtrain]');
  if (rt) { const t = routeData && routeData.trains.find((x) => x.id === rt.dataset.rtrain); if (t) trainSheet(t); return; }
  const ra = e.target.closest('[data-act-route]');
  if (ra) {
    if (ra.dataset.actRoute === 'pick') routePicker();
    else if (ra.dataset.actRoute === 'flip') flipRoute();
    else if (ra.dataset.actRoute === 'late') routeTrainsSheet();
    else stationSheet(ra.dataset.crs);
    return;
  }
  const el = e.target.closest('[data-train]');
  if (el) openSheet(el.dataset.train);
});
$sheet.addEventListener('click', (e) => { if (e.target === $sheet || e.target.closest('.close')) closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$sheet.hidden) { closeCustomSheet(); closeSheet(); } });

switchTab('map');
connect();
