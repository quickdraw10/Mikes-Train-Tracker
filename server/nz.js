// New Zealand: Auckland Transport's trains (AT Metro). Timetable from AT's public GTFS; live
// positions, delays and alerts from AT's realtime API (key in Railway as AT_KEY, sent as the
// Ocp-Apim-Subscription-Key header, protobuf). Station codes "AKL" + stop id; train ids "akl:" + trip.
import { gtfsNet } from './gtfsnet.js';

const RT = 'https://api.at.govt.nz/realtime/legacy/';
export const akl = gtfsNet({
  cfg: { country: 'nz', tz: 'Pacific/Auckland', city: 'Auckland', who: 'Auckland Transport', credit: 'Auckland Transport open data (CC BY 4.0)', source: 'at', longAsLine: true,
    code: 'AKL', idp: 'akl', codeOf: (sid) => 'AKL' + String(sid).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), operatorOf: () => 'Auckland One Rail (AT Metro)' },
  gtfs: 'https://gtfs.at.govt.nz/gtfs.zip',
  vp: [RT + 'vehiclelocations'], tu: [RT + 'tripupdates'], al: [RT + 'servicealerts'],
  headers: () => ({ 'Ocp-Apim-Subscription-Key': (process.env.AT_KEY || '').trim(), Accept: 'application/x-protobuf' }),
  // the feeds cover buses and ferries too: keep only alerts naming a train line
  fix: (f, net) => { if ((f.entity || []).some((e) => e.alert)) f.entity = f.entity.filter((e) => !e.alert || (e.alert.informedEntity || []).some((x) => x.routeId && net.routes.has(x.routeId))); return f; }
});
