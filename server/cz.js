// Czech Republic: Prague Integrated Transport (PID) trains, Prague and Central Bohemia. Public feeds
// from Golemio (City of Prague's data platform), CC BY 4.0, no key. Station codes "CZ" + station id;
// train ids "cz:" + trip id. Czech time.
import { gtfsNet } from './gtfsnet.js';

const G = 'https://api.golemio.cz/v2/vehiclepositions/gtfsrt/';
export const pid = gtfsNet({
  cfg: { country: 'cz', tz: 'Europe/Prague', city: 'Prague', who: 'PID (Prague Integrated Transport)', credit: 'PID / Golemio, City of Prague (CC BY 4.0)', source: 'pid',
    code: 'CZ', idp: 'cz', codeOf: (sid) => 'CZ' + String(sid).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), operatorOf: (r) => r.agencyName || 'PID' },
  gtfs: 'https://data.pid.cz/PID_GTFS.zip', vp: [G + 'vehicle_positions.pb'], tu: [G + 'trip_updates.pb']
});
