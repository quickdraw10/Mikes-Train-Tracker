// Where the map, boards and area movements come from: the data service when
// it's reachable, otherwise the in-browser demo. Calls wait until app.js has
// decided which.

import { createNationalSim } from './national-sim.js';

let base = null;
let sim = null;
let mode = null; // 'server' | 'demo' | 'offline'
let decide;
const ready = new Promise((r) => { decide = r; });
const set = (m) => { mode = m; decide(m); };

export function useServer(apiBase) { base = apiBase; set('server'); }
export function useDemo() {
  if (!sim) { sim = createNationalSim(); setInterval(() => sim.tick(), 10000); }
  set('demo');
}
// The live service can't be reached: say so, never show invented trains instead
export function useOffline(apiBase) { base = apiBase; set('offline'); }
export const OFFLINE = { error: 'Can\'t reach the live data right now. It will reconnect automatically.', offline: true };

// How many requests are on their way: the app shows a moving bar at the top while any is
// slower than a moment, so a wait never looks like a failure.
let busy = 0;
const busyChanged = () => window.dispatchEvent(new CustomEvent('mtt:busy', { detail: busy }));
export async function track(promise) {
  busy++; busyChanged();
  try { return await promise; } finally { busy--; busyChanged(); }
}
async function get(path, cache = 'no-store') {
  return track(getNow(path, cache));
}
async function getNow(path, cache) {
  const res = await fetch(base + path, { cache });
  const body = await res.json().catch(() => ({ error: 'The data service sent something unexpected.' }));
  if (!res.ok && !body.error) body.error = 'The data service returned ' + res.status;
  return body;
}

// only: 'tfl' for the London Underground map view
export async function trains(box, max, only) {
  await ready;
  if (mode === 'offline') return { ...OFFLINE };
  if (mode === 'demo') return only ? { mode: 'demo', total: 0, trains: [] } : sim.trains(box);
  return get(`/api/trains?w=${box.w}&s=${box.s}&e=${box.e}&n=${box.n}${max ? '&max=' + max : ''}${only ? '&only=' + only : ''}`);
}

export async function board(crs, type) {
  await ready;
  if (mode === 'offline') return { ...OFFLINE };
  if (mode === 'demo') return sim.board(crs, type);
  return get(`/api/board/${encodeURIComponent(crs)}?type=${type}`);
}

export async function moves(lat, lon, km = 15) {
  await ready;
  if (mode === 'offline') return { ...OFFLINE };
  if (mode === 'demo') return sim.moves(lat, lon, km);
  return get(`/api/moves?lat=${lat}&lon=${lon}&km=${km}`);
}

export async function train(id) {
  await ready;
  if (mode === 'offline') return { ...OFFLINE };
  if (mode === 'demo') return sim.train(id);
  return get(`/api/train/${encodeURIComponent(id)}`);
}

// One train from a station board (National Rail's own record of its calls)
export async function service(crs, type, id) {
  await ready;
  if (mode === 'offline') return { ...OFFLINE };
  if (mode === 'demo') return sim.service(crs, type, id);
  return get(`/api/service/${encodeURIComponent(crs)}?type=${type}&id=${encodeURIComponent(id)}`);
}

// Stations outside Great Britain the live service covers
export async function extraStations() {
  await ready;
  if (mode !== 'server') return [];
  const r = await get('/api/stations-extra', 'no-cache').catch(() => null); // kept by the phone, re-sent only when changed
  return (r && r.stations) || [];
}

// London line status (TfL)
// Trains on each line, placed by their own timetable and TRUST reports; null if the server can't (demo, timetable loading)
export async function routeTrains(lines) {
  await ready;
  if (mode !== 'server') return null;
  const r = await get('/api/route-trains?r=' + lines.map(([id, crs]) => `${encodeURIComponent(id)}:${crs.join('-')}`).join(';'));
  return r && r.routes ? r : null;
}
// "the 17:34 from Glasgow": today's trains booked from these stations at (or near) that time
export async function findTrain(crs, time, day = 0, to = []) {
  await ready;
  if (mode !== 'server') return { error: 'Finding a train needs the live feed.' };
  return get(`/api/find-train?crs=${crs.join(',')}&time=${encodeURIComponent(time)}&day=${day}${to.length ? '&to=' + to.join(',') : ''}`);
}
// a station's platforms over the next two hours
export async function platforms(crs) {
  await ready;
  if (mode !== 'server') return { error: 'The platform view needs the live feed.' };
  return get(`/api/platforms/${encodeURIComponent(crs)}`);
}
// timing points (junctions, yards...) and their boards
export async function locations(q) {
  await ready;
  if (mode !== 'server') return { results: [] };
  return get(`/api/locations?q=${encodeURIComponent(q)}`);
}
export async function locationBoard(tiploc) {
  await ready;
  if (mode !== 'server') return { error: 'Location boards need the live feed.' };
  return get(`/api/location/${encodeURIComponent(tiploc)}`);
}
export async function delays() {
  await ready;
  if (mode !== 'server') return null;
  return get('/api/delays');
}
export async function tflLines() {
  await ready;
  if (mode !== 'server') return null;
  const r = await get('/api/tfl-lines');
  return r && r.lines && r.lines.length ? r : null;
}
export async function tflStatus() {
  await ready;
  if (mode !== 'server') return null;
  return get('/api/tfl-status').catch(() => null);
}

// which countries are running: { gb: true, nl: true, ... }
export const countries = async () => { await ready; if (mode !== 'server') return {}; return get('/api/countries'); };
