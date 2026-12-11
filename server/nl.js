// Netherlands: NS's own API (apiportal.ns.nl, product "Ns-App"), key in Railway as NS_KEY.
// This first part is a probe: it calls NS's services and reports the shape of what comes back
// (field names and one trimmed example), so the Dutch layer is built against NS's real data.
// The key is never included in anything it returns.

const GW = 'https://gateway.apiportal.ns.nl';

export async function nsGet(path) {
  const key = process.env.NS_KEY;
  if (!key) throw new Error('No NS key yet (NS_KEY in Railway)');
  const res = await fetch(GW + path, { headers: { 'Ocp-Apim-Subscription-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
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
