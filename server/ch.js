// Switzerland: opentransportdata.swiss. OJP 2.0 (Open Journey Planner: live boards, journeys,
// stations), token in Railway as SWISS_OJP_KEY; Train Formation Service (coach layouts) as
// SWISS_FORMATION_KEY. This first part is a probe: it shows the raw shape of the replies.
// The tokens are never returned.

const OJP = 'https://api.opentransportdata.swiss/ojp20';
const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

export async function ojp(inner) {
  const key = process.env.SWISS_OJP_KEY;
  if (!key) throw new Error('No Swiss OJP token yet (SWISS_OJP_KEY in Railway)');
  const now = new Date().toISOString();
  const body = `<?xml version="1.0" encoding="UTF-8"?><OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest><siri:RequestTimestamp>${now}</siri:RequestTimestamp><siri:RequestorRef>MikesTrainTracker</siri:RequestorRef>${inner.replace(/__NOW__/g, now)}</siri:ServiceRequest></OJPRequest></OJP>`;
  const res = await fetch(OJP, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/xml', Accept: 'application/xml' }, body, signal: AbortSignal.timeout(20000) });
  return { status: res.status, text: await res.text() };
}
export const stopEventXml = (ref, type = 'departure', n = 40, when = null) => `<OJPStopEventRequest><siri:RequestTimestamp>__NOW__</siri:RequestTimestamp><Location><PlaceRef><StopPlaceRef>${xmlEsc(ref)}</StopPlaceRef></PlaceRef><DepArrTime>${when || '__NOW__'}</DepArrTime></Location><Params><NumberOfResults>${n}</NumberOfResults><StopEventType>${type}</StopEventType><IncludePreviousCalls>false</IncludePreviousCalls><IncludeOnwardCalls>true</IncludeOnwardCalls><UseRealtimeData>explanatory</UseRealtimeData></Params></OJPStopEventRequest>`;

let cache = null;
export async function chProbe() {
  if (cache && Date.now() - cache.at < 60000) return cache.out;
  const out = { at: new Date().toISOString(), ojpKey: Boolean(process.env.SWISS_OJP_KEY), formationKey: Boolean(process.env.SWISS_FORMATION_KEY), results: {} };
  const trim = (t) => t.replace(/>\s+</g, '><').slice(0, 6000);
  try { const r = await ojp(stopEventXml('8507000', 'departure', 3)); const t = r.text.replace(/>\s+</g, '><'); const i = t.indexOf('<StopEventResult>'); out.results.boardStopPlace = { status: r.status, xml: i >= 0 ? t.slice(i, i + 7000) : trim(r.text) }; } catch (e) { out.results.boardStopPlace = { error: e.message }; }
  if (0) try { const r = await ojp(stopEventXml('8507000', 'departure', 2).replace(/StopPlaceRef/g, 'StopPointRef')); out.results.boardStopPoint = { status: r.status, xml: trim(r.text).slice(0, 1500) }; } catch (e) { out.results.boardStopPoint = { error: e.message }; }
  const fkey = process.env.SWISS_FORMATION_KEY;
  if (fkey) {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' });
    for (const [n, path] of [['f1', `/formation/v1/formations_stop_based?evu=SBBP&operationDate=${day}&trainNumber=1`], ['f2', `/formation/v1/formations_full?evu=SBBP&operationDate=${day}&trainNumber=1`], ['f3', '/formation/v1/']]) {
      try {
        const res = await fetch('https://api.opentransportdata.swiss' + path, { headers: { Authorization: 'Bearer ' + fkey, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        out.results[n] = { path, status: res.status, body: (await res.text()).slice(0, 1500) };
      } catch (e) { out.results[n] = { path, error: e.message }; }
    }
  }
  cache = { at: Date.now(), out };
  return out;
}
