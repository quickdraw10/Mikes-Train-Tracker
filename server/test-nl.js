// Netherlands (NS): stations, positions, boards and train pages, from samples shaped like NS's replies
import assert from 'node:assert/strict';
import { createNl, setNlStations, applyVehicles, dutchTrainsIn, boardFromNs, detailFromNs, shape, nlNotice } from './nl.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const now = Date.parse('2026-12-11T22:20:00Z'); // 23:20 in Amsterdam
const iso = (m) => new Date(now + m * 60000).toISOString().replace(/\.\d+Z$/, '+0000');
const nlt = (m) => new Date(now + m * 60000).toLocaleTimeString('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const nl = createNl();
setNlStations(nl, [
  { code: 'UT', UICCode: '8400621', land: 'NL', lat: 52.089, lng: 5.110, namen: { lang: 'Utrecht Centraal', middel: 'Utrecht C.', kort: 'Utrecht C' } },
  { code: 'NM', UICCode: '8400471', land: 'NL', lat: 51.843, lng: 5.853, namen: { lang: 'Nijmegen' } },
  { code: 'DB', UICCode: '8400180', land: 'NL', lat: 52.06, lng: 5.29, namen: { lang: 'Driebergen-Zeist' } },
  { code: 'O', UICCode: '8400493', land: 'NL', lat: 51.765, lng: 5.532, namen: { lang: 'Oss' } },
  { code: 'ASWA', UICCode: '8001057', land: 'D', lat: 53.5, lng: 10.48, namen: { lang: 'Schwarzenbek' } }
]);

test('Dutch stations only, coded NL + NS code, with NS\'s long name', () => {
  assert.equal(nl.stations.size, 4);
  assert.equal(nl.stations.get('NL0O').name, 'Oss'); // never three letters like a British code
  assert.equal(nl.stations.get('NLUT').name, 'Utrecht Centraal');
  assert.equal(nl.stations.get('NLUT').country, 'nl');
  assert.ok(!nl.stations.has('NLASWA'));
  assert.equal(nl.byUic.get('8400471'), 'NLNM');
});

test('map: only positions from the train\'s own system (OBIS), and only when NS rates them within 2.5 km', () => {
  applyVehicles(nl, [
    { treinNummer: 3085, ritId: '3085', lat: 52.0, lng: 5.2, snelheid: 120.4, richting: 90, horizontaleNauwkeurigheid: 194.4, type: 'IC', bron: 'OBIS' },
    { treinNummer: 6581, ritId: '6581', lat: 51.47, lng: 5.66, snelheid: 5, richting: 71, horizontaleNauwkeurigheid: 7311, type: 'SPR', bron: 'OBIS' },
    { treinNummer: 30970, ritId: '30970', lat: 52.3, lng: 6.0, snelheid: 60, richting: 10, horizontaleNauwkeurigheid: 100, type: 'ARR', bron: 'KV6' }
  ], now);
  const t = dutchTrainsIn(nl, { w: 3, s: 50.5, e: 7.5, n: 54 }, now);
  assert.equal(t.length, 1);
  assert.deepEqual([t[0].id, t[0].code, t[0].lat, t[0].lon, t[0].speed, t[0].delay], ['nl:3085', 'IC 3085', 52.0, 5.2, 120, null]);
  assert.equal(dutchTrainsIn(nl, { w: 3, s: 50.5, e: 7.5, n: 54 }, now + 4 * 60000).length, 0); // positions gone stale: none drawn
});

const dep = (o) => ({ direction: 'Nijmegen', name: 'NS  3085', plannedDateTime: iso(5), plannedTrack: '19', product: { number: '3085', categoryCode: 'IC', operatorName: 'NS' }, cancelled: false, routeStations: [{ uicCode: '8400180', mediumName: 'Driebergen-Zeist' }], messages: [], departureStatus: 'INCOMING', ...o });

test('departure board: Dutch time, platform, "On time" only with a live time, late shown with its expected time', () => {
  const b = boardFromNs(nl, 'NLUT', 'dep', { departures: [
    dep({ actualDateTime: iso(5), actualTrack: '19' }),
    dep({ name: 'NS  3087', product: { number: '3087', categoryCode: 'IC', operatorName: 'NS' }, plannedDateTime: iso(35), actualDateTime: iso(39), actualTrack: '18' }),
    dep({ name: 'NS  7487', product: { number: '7487', categoryCode: 'SPR', operatorName: 'NS' }, plannedDateTime: iso(50) }),
    dep({ name: 'NS  3089', product: { number: '3089', categoryCode: 'IC', operatorName: 'NS' }, plannedDateTime: iso(65), cancelled: true, messages: [{ message: 'Rijdt niet', style: 'WARNING' }] }),
    dep({ name: 'BST 926803', product: { number: '926803', categoryCode: 'BST', operatorName: 'NS', type: 'BUS' }, plannedDateTime: iso(80) })
  ] }, now, [{ title: 'Werkzaamheden tussen Utrecht en Arnhem' }]);
  const [a, l, n, c] = b.services;
  assert.deepEqual([a.booked, a.expected, a.platform, a.id, a.headcode], [nlt(5), 'On time', '19', 'nl:3085', 'IC 3085']);
  assert.deepEqual([l.expected, l.delay, l.platform, l.platformChanged], [nlt(39), 4, '18', true]);
  assert.deepEqual([n.expected, n.noLive, n.delay], [null, true, null]);
  assert.deepEqual([c.expected, c.cancelled, c.reason], ['Cancelled', true, 'Rijdt niet']);
  assert.equal(b.services[4].bus, true); assert.equal(a.bus, false); // replacement bus flagged, trains not
  assert.deepEqual(a.calls.map((x) => x.name), ['Driebergen-Zeist', 'Nijmegen']);
  assert.deepEqual(b.messages, ['Werkzaamheden tussen Utrecht en Arnhem.']);
  assert.equal(b.timeNote, 'Dutch time');
});

test('train page: stops reached show what happened, stops ahead show NS\'s forecast; units and facilities; position note', () => {
  const st = (name, uic, status, arr, depT) => ({ stop: { name, uicCode: uic }, status, arrivals: arr ? [arr] : [], departures: depT ? [depT] : [], actualStock: { trainType: 'VIRM', numberOfSeats: 374, numberOfParts: 2 } });
  const t = (pl, ac, track, delayS) => ({ plannedTime: iso(pl), actualTime: ac == null ? undefined : iso(ac), plannedTrack: track, actualTrack: track, delayInSeconds: delayS, cancelled: false });
  const payload = { stops: [
    st('Utrecht Centraal', '8400621', 'ORIGIN', null, t(-30, -28, '19', 120)),
    st('Bunnik', '8400140', 'PASSING', t(-24, -22, '', 120), t(-24, -22, '', 120)),
    st('Driebergen-Zeist', '8400180', 'STOP', t(-20, -17, '2', 180), t(-19, -16, '2', 180)),
    st('Nijmegen', '8400471', 'DESTINATION', t(25, 28, '3', 180), null)
  ] };
  const vt = { lengte: 8, lengteInMeters: 216, materieeldelen: [{ type: 'VIRM IV', faciliteiten: ['WIFI', 'TOILET'] }, { type: 'VIRM IV', faciliteiten: ['WIFI', 'STROOM'] }] };
  const d = detailFromNs(nl, '3085', payload, vt, now);
  const [u, b, dz, nm] = d.stops;
  assert.deepEqual([u.actual, u.state, u.crs, u.late], [nlt(-28), 'passed', 'NLUT', 2]);
  assert.equal(b.pass, true); assert.equal(b.crs, null);
  assert.deepEqual([dz.actual, dz.depActual, dz.platform], [nlt(-17), nlt(-16), '2']);
  assert.deepEqual([nm.actual, nm.expected, nm.state, nm.late], [null, nlt(28), 'due', 3]);
  assert.equal(d.delay, 3); assert.equal(d.next.name, 'Nijmegen'); assert.equal(d.last.name, 'Driebergen-Zeist');
  assert.equal(d.length, 8);
  assert.match(d.liveNote, /2 units \(VIRM IV \+ VIRM IV\), 8 coaches, 216 m, 374 seats\. On board: Wi-Fi, toilet, power sockets\./);
  assert.match(d.liveNote, /own on-board system \(NS rates it accurate to about 194 m\), 120 km\/h/);
  assert.match(detailFromNs(nl, '9999', payload, null, now).liveNote, /isn't on the map/);
});

test('probe shapes never carry more than a trimmed sample', () => {
  const s = shape({ a: [1, 2, 3], b: 'x'.repeat(200) });
  assert.deepEqual(s.a, { _array: 3, first: 1 }); assert.ok(s.b.length < 90);
});

test('station notices say what kind, where, what is happening, why and the extra time', () => {
  assert.equal(nlNotice({ type: 'MAINTENANCE', title: 'Lelystad - Zwolle.', timespans: [{ situation: { label: 'No trains.' }, cause: { label: 'work on the track' }, additionalTravelTime: { label: 'Extra travel time up to 30 minutes' } }] }),
    'Engineering works, Lelystad - Zwolle: No trains. Cause: work on the track. Extra travel time up to 30 minutes.');
  assert.equal(nlNotice({ type: 'CALAMITY', title: 'Timetable 2027 starts on 13 December' }), 'Timetable 2027 starts on 13 December.');
});

console.log(`\n${passed} Netherlands tests passed`);
