// Sweden: Trafikverket's open API (data.trafikverket.se), key in Railway as TRAFIKVERKET_KEY.
// One endpoint takes a small XML query and answers in JSON. This first part is a probe: it asks
// for stations, departures, train positions and messages, trying the known schema versions, and
// reports the shape of what comes back. The key is never returned.

import { shape } from './nl.js';

const URL = 'https://api.trafikinfo.trafikverket.se/v2/data.json';
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

export async function trvQuery(objecttype, version, inner = '', { namespace, limit } = {}) {
  const key = process.env.TRAFIKVERKET_KEY;
  if (!key) throw new Error('No Trafikverket key yet (TRAFIKVERKET_KEY in Railway)');
  const body = `<REQUEST><LOGIN authenticationkey="${esc(key)}"/><QUERY objecttype="${objecttype}" schemaversion="${version}"${namespace ? ` namespace="${namespace}"` : ''}${limit ? ` limit="${limit}"` : ''}>${inner}</QUERY></REQUEST>`;
  const res = await fetch(URL, { method: 'POST', headers: { 'Content-Type': 'text/xml', Accept: 'application/json' }, body, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  const result = json && json.RESPONSE && json.RESPONSE.RESULT && json.RESPONSE.RESULT[0];
  return { status: res.status, result, raw: result ? null : json };
}

let cache = null;
export async function seProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString(), key: Boolean(process.env.TRAFIKVERKET_KEY), results: {} };
  const tryVersions = async (name, type, versions, inner, opts) => {
    for (const [v, ns] of versions) {
      try {
        const r = await trvQuery(type, v, inner, { ...opts, namespace: ns });
        const list = r.result && r.result[type];
        out.results[name] = { version: v, namespace: ns || null, status: r.status, count: Array.isArray(list) ? list.length : null, shape: shape(list || r.result || r.raw) };
        if (r.status === 200 && Array.isArray(list)) return list;
      } catch (e) { out.results[name] = { version: v, error: e.message }; return null; }
    }
    return null;
  };
  const now = new Date().toISOString();
  await tryVersions('stations', 'TrainStation', [['1.5', 'rail.infrastructure'], ['1.4', null]], '<FILTER><EQ name="LocationSignature" value="Cst"/></FILTER>', { limit: 2 });
  await tryVersions('departures', 'TrainAnnouncement', [['1.9', 'rail.trafficinfo'], ['1.8', 'rail.trafficinfo'], ['1.6', null]],
    `<FILTER><AND><EQ name="LocationSignature" value="Cst"/><EQ name="ActivityType" value="Avgang"/><GT name="AdvertisedTimeAtLocation" value="${now}"/></AND></FILTER>`, { limit: 3 });
  const pos = await tryVersions('positions', 'TrainPosition', [['1.1', 'järnväg.trafikinfo'], ['1.1', 'rail.trafficinfo'], ['1.0', 'järnväg.trafikinfo'], ['1.1', null]],
    `<FILTER><GT name="TimeStamp" value="${new Date(Date.now() - 5 * 60000).toISOString()}"/></FILTER>`, {});
  if (pos) {
    const ages = pos.map((p) => Math.round((Date.now() - Date.parse(p.TimeStamp)) / 1000)).filter(Number.isFinite).sort((a, b) => a - b);
    out.positionStats = { count: pos.length, ageSeconds: { min: ages[0], median: ages[Math.floor(ages.length / 2)], max: ages[ages.length - 1] },
      active: pos.filter((p) => p.Status && p.Status.Active).length, withSpeed: pos.filter((p) => p.Speed != null).length, examples: pos.slice(0, 3) };
  }
  await tryVersions('messages', 'TrainMessage', [['1.7', 'rail.trafficinfo'], ['1.7', null], ['1.5', null]], '<FILTER><EQ name="Deleted" value="false"/></FILTER>', { limit: 2 });
  await tryVersions('stationMessages', 'TrainStationMessage', [['1.0', 'rail.trafficinfo'], ['1.0', null]], '<FILTER><EQ name="Deleted" value="false"/></FILTER>', { limit: 2 });
  cache = { at: Date.now(), out };
  return out;
}
