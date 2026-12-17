// New Zealand: Auckland Transport's trains (AT Metro). Timetable from AT's public GTFS; live
// positions, delays and alerts from AT's realtime API (key in Railway as AT_KEY, sent as the
// Ocp-Apim-Subscription-Key header, protobuf). Station codes "AKL" + stop id; train ids "akl:" + trip.
import { gtfsNet } from './gtfsnet.js';

const RT = 'https://api.at.govt.nz/realtime/legacy/';
export const akl = gtfsNet({
  cfg: { country: 'nz', tz: 'Pacific/Auckland', city: 'Auckland', who: 'Auckland Transport',
    // AT's timetable only has the codes: the names are AT's own for the lines since City Rail Link
    lineNames: { 'E-W': 'East West Line', 'S-C': 'South City Line', 'O-W': 'Onehunga West Line' }, credit: 'Auckland Transport open data (CC BY 4.0)', source: 'at', longAsLine: true,
    code: 'AKL', idp: 'akl', codeOf: (sid) => 'AKL' + String(sid).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), operatorOf: () => 'Auckland One Rail (AT Metro)' },
  gtfs: 'https://gtfs.at.govt.nz/gtfs.zip',
  // AT allows 35,000 calls a week: one combined feed (positions, delays and alerts together) once a
  // minute is about 10,000 a week, leaving room for restarts
  all: [RT.replace(/\/$/, '')], pollMs: 60000,
  headers: () => ({ 'Ocp-Apim-Subscription-Key': (process.env.AT_KEY || '').trim(), Accept: 'application/x-protobuf' }),
  // the feeds cover buses and ferries too: keep only alerts naming a train line
  fix: (f, net) => { if ((f.entity || []).some((e) => e.alert)) f.entity = f.entity.filter((e) => !e.alert || (e.alert.informedEntity || []).some((x) => x.routeId != null && net.routes.has(String(x.routeId)))); return f; }
});

// Wellington: Metlink trains (Kāpiti, Hutt Valley, Melling, Johnsonville, Wairarapa). Public GTFS;
// live from Metlink's open data API (key in Railway as METLINK_KEY, sent as x-api-key).
const MET = 'https://api.opendata.metlink.org.nz/v1/gtfs-rt/';
export const wlg = gtfsNet({
  cfg: { country: 'nz', tz: 'Pacific/Auckland', city: 'Wellington', who: 'Metlink', preferLong: true, credit: 'Metlink, Greater Wellington Regional Council (CC BY 4.0)', source: 'metlink', longAsLine: true,
    code: 'WLG', idp: 'wlg', codeOf: (sid) => 'WLG' + String(sid).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), operatorOf: () => 'Metlink (Transdev)' },
  gtfs: 'https://static.opendata.metlink.org.nz/v1/gtfs/full.zip',
  vp: [MET + 'vehiclepositions'], tu: [MET + 'tripupdates'], al: [MET + 'servicealerts'],
  headers: () => ({ 'x-api-key': (process.env.METLINK_KEY || '').trim(), Accept: 'application/x-protobuf, application/json' }),
  fix: (f, net) => { if ((f.entity || []).some((e) => e.alert)) f.entity = f.entity.filter((e) => !e.alert || (e.alert.informedEntity || []).some((x) => x.routeId != null && net.routes.has(String(x.routeId)))); return f; }
});
