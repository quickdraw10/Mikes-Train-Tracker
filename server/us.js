// USA, New York: MTA Long Island Rail Road and Metro-North (public feeds, no key). Station codes
// "NYL"/"NYM" + stop id; train ids "nyl:"/"nym:" + trip id. New York time.
import { gtfsNet } from './gtfsnet.js';

const MTA = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/';
const base = { country: 'us', tz: 'America/New_York', city: 'New York', who: 'the MTA', credit: 'MTA (Metropolitan Transportation Authority) open data', longAsLine: true, source: 'mta' };
export const lirr = gtfsNet({
  cfg: { ...base, code: 'NYL', idp: 'nyl', codeOf: (sid) => 'NYL' + sid, operatorOf: () => 'Long Island Rail Road' },
  gtfs: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip', vp: [MTA + 'lirr%2Fgtfs-lirr'], tu: [MTA + 'lirr%2Fgtfs-lirr']
});
// Metro-North puts each train's position in the same entry as its trip update, keyed by the train
// number: the position is moved onto the timetable trip so the two line up.
export const mnr = gtfsNet({
  cfg: { ...base, code: 'NYM', idp: 'nym', codeOf: (sid) => 'NYM' + sid, operatorOf: () => 'Metro-North Railroad' },
  gtfs: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip', vp: [MTA + 'mnr%2Fgtfs-mnr'], tu: [MTA + 'mnr%2Fgtfs-mnr'],
  fix: (f) => { for (const e of f.entity || []) if (e.vehicle && e.tripUpdate && e.tripUpdate.trip) e.vehicle.trip = { ...e.tripUpdate.trip }; return f; }
});
