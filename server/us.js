// USA, New York: MTA Long Island Rail Road and Metro-North (public feeds, no key). Station codes
// "NYL"/"NYM" + stop id; train ids "nyl:"/"nym:" + trip id. New York time.
import { gtfsNet } from './gtfsnet.js';

const MTA = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/';
const base = { country: 'us', tz: 'America/New_York', city: 'New York', who: 'the MTA', credit: 'MTA (Metropolitan Transportation Authority) open data', longAsLine: true, source: 'mta' };
export const lirr = gtfsNet({
  cfg: { ...base, rename: { 'Grand Central': 'Grand Central Madison' }, code: 'NYL', idp: 'nyl', codeOf: (sid) => 'NYL' + sid, operatorOf: () => 'Long Island Rail Road' },
  gtfs: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip', vp: [MTA + 'lirr%2Fgtfs-lirr'], tu: [MTA + 'lirr%2Fgtfs-lirr']
});
// Metro-North puts each train's position in the same entry as its trip update, keyed by the train
// number: the position is moved onto the timetable trip so the two line up.
export const mnr = gtfsNet({
  cfg: { ...base, rename: { 'Grand Central': 'Grand Central Terminal' }, code: 'NYM', idp: 'nym', codeOf: (sid) => 'NYM' + sid, operatorOf: () => 'Metro-North Railroad' },
  gtfs: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip', vp: [MTA + 'mnr%2Fgtfs-mnr'], tu: [MTA + 'mnr%2Fgtfs-mnr'],
  // Metro-North's live trip ids are its own; the train number (the entry's id) and date find the
  // timetable trip. The position in the same entry is moved onto that trip.
  fix: (f, net) => {
    if (!net.byShort || net.byShortAt !== net.loadedAt) {
      net.byShort = new Map();
      for (const t of net.trips.values()) { if (!net.byShort.has(t.short)) net.byShort.set(t.short, []); net.byShort.get(t.short).push(t); }
      net.byShortAt = net.loadedAt;
    }
    for (const e of f.entity || []) {
      const num = String((e.vehicle && e.vehicle.vehicle && e.vehicle.vehicle.label) || e.id || '');
      const tu = e.tripUpdate && e.tripUpdate.trip;
      const sd = tu && tu.startDate ? `${tu.startDate.slice(0, 4)}-${tu.startDate.slice(4, 6)}-${tu.startDate.slice(6, 8)}` : null;
      const t = (net.byShort.get(num) || []).find((x) => !sd || x.on.includes(sd));
      if (!t) continue;
      if (tu) tu.tripId = t.id;
      if (e.vehicle) e.vehicle.trip = { tripId: t.id, startDate: tu && tu.startDate };
    }
    return f;
  }
});
