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
  if (cache && Date.now() - cache.at < 5 * 60000) return cache.out;
  const out = { at: new Date().toISOString(), keys: Boolean(process.env.DB_CLIENT_ID && process.env.DB_API_KEY), results: {} };
  const tryOne = async (name, path, opts) => {
    try { const r = await dbFetch(path, opts); out.results[name] = { path, status: r.status, shape: shape(r.body) }; return r; }
    catch (e) { out.results[name] = { path, error: e.message }; return null; }
  };
  const timeStart = new Date().toISOString();
  const body = { stopPlaceOrStation: { evaNumbers: ['8000105'] }, timeWindow: { timeStart }, maxViaStops: 30, maxEntriesPerTransportType: 50, languages: ['eng'] };
  await tryOne('departures', '/open-boards/v1/departures', { method: 'POST', body });
  await tryOne('arrivals', '/open-boards/v1/arrivals', { method: 'POST', body });
  await tryOne('departures4h', '/open-boards/v1/departures', { method: 'POST', body: { ...body, timeWindow: { timeStart, timeEnd: new Date(Date.now() + 4 * 3600000).toISOString() } } });
  for (const [n, p] of [['st1', '/open-station/v1/stop-places?limit=2'], ['st2', '/open-station/v1/stations?limit=2'], ['st3', '/open-station/v1/stop-places/8000105'],
    ['st4', '/open-station/v1/stop-places/by-name/Frankfurt?limit=2'], ['st5', '/open-station/v1/stations/by-name/Frankfurt?limit=2'], ['st6', '/open-station/v1/stop-places/by-position?latitude=50.107&longitude=8.663&radius=500']]) await tryOne(n, p);
  cache = { at: Date.now(), out };
  return out;
}
