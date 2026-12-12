// Victoria: Transport Victoria's GTFS shape (unquoted headers, platforms pointing at station codes that
// have no row of their own, route type 400, replacement buses), carriages and "Planned Works" notices.
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { readNswZip, finishNsw, applyNswRt, nswBoard, nswTrain, noonMinus12 } from './nsw.js';
import { createVic } from './vic.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };
const D = '2026-12-12';
const NOW = noonMinus12(D) + 22 * 3600000 + 30 * 60000; // 22:30 Melbourne
const q = (rows) => [rows[0].join(','), ...rows.slice(1).map((r) => r.map((x) => `"${x}"`).join(','))].join('\n');

const metro = zipSync({
  'routes.txt': strToU8(q([['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type', 'route_color'],
    ['aus:vic:vic-02-UFD:', '', 'Upfield', 'Upfield Line', '400', '152C6B'], ['aus:vic:vic-02-UFD-R:', '', 'Replacement Bus', 'Upfield Line', '400', 'FE5000']])),
  'stops.txt': strToU8(q([['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'stop_url', 'location_type', 'parent_station', 'wheelchair_boarding', 'level_id', 'platform_code'],
    ['11212', 'Flinders Street Station', '-37.818', '144.966', '', '', 'vic:rail:FSS', '1', '', '4'], ['11213', 'Flinders Street Station', '-37.818', '144.966', '', '', 'vic:rail:FSS', '1', '', '5'],
    ['19970', 'North Melbourne Station', '-37.807', '144.942', '', '', 'vic:rail:NME', '1', '', '3'], ['19999', 'Upfield Station', '-37.66', '144.94', '', '', 'vic:rail:UFD', '1', '', '1'],
    ['90001', 'Brunswick Rd/Sydney Rd', '-37.77', '144.96', '', '', '', '1', '', '']])),
  'trips.txt': strToU8(q([['route_id', 'service_id', 'trip_id', 'shape_id', 'trip_headsign', 'direction_id'],
    ['aus:vic:vic-02-UFD:', 'T2', '02-UFD--1-T2-1', '', 'North Melbourne', '0'], ['aus:vic:vic-02-UFD-R:', 'T2', '02-UFD-R-1-T2-2', '', 'Upfield', '0']])),
  'stop_times.txt': strToU8(q([['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'stop_headsign', 'pickup_type', 'drop_off_type'],
    ['02-UFD--1-T2-1', '22:40:00', '22:40:00', '11212', '1', '', '0', '0'], ['02-UFD--1-T2-1', '22:47:00', '22:47:00', '19970', '2', '', '0', '0'],
    ['02-UFD-R-1-T2-2', '22:50:00', '22:50:00', '19970', '1', '', '0', '0'], ['02-UFD-R-1-T2-2', '23:10:00', '23:10:00', '90001', '2', '', '0', '0'], ['02-UFD-R-1-T2-2', '23:30:00', '23:30:00', '19999', '3', '', '0', '0']])),
  'calendar.txt': strToU8(q([['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['T2', '0', '0', '0', '0', '0', '1', '0', '20261211', '20261217']])),
  'calendar_dates.txt': strToU8('service_id,date,exception_type\n')
});

const vic = createVic();
await test('stations from station codes, trains and replacement buses, no bus-stop stations', async () => {
  const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
  await readNswZip(vic, metro, ['2026-12-11', D, '2026-12-13'], acc);
  for (const [id, r] of acc.routes) r.id = id;
  finishNsw(vic, acc, ['2026-12-11', D, '2026-12-13']);
  assert.deepEqual([...vic.stations.keys()].sort(), ['VICFSS', 'VICNME']); // Upfield only has buses in this sample
  assert.equal(vic.stations.get('VICFSS').name, 'Flinders Street');
});
await test('board: platform, replacement bus marked, Planned Works notice uses its description', () => {
  applyNswRt(vic, { vp: [{ entity: [{ vehicle: { trip: { tripId: '02-UFD--1-T2-1' }, position: { latitude: -37.81, longitude: 144.95 }, timestamp: NOW / 1000 - 20, vehicle: { id: '125M-126M-1363T' } } }] }],
    tu: [{ entity: [{ tripUpdate: { trip: { tripId: '02-UFD--1-T2-1' }, stopTimeUpdate: [{ stopSequence: 2, stopId: '19970', arrival: { delay: 120 } }] } }] }],
    al: { entity: [{ alert: { informedEntity: [{ routeId: 'aus:vic:vic-02-UFD:' }], headerText: { translation: [{ text: 'Planned Works', language: 'en' }] }, descriptionText: { translation: [{ text: 'Buses replace trains between North Melbourne and Upfield until last train Sunday.', language: 'en' }] } } }] } }, NOW);
  const b = nswBoard(vic, 'VICNME', 'dep', NOW);
  assert.equal(b.services.length, 1);
  assert.equal(b.services[0].bus, true);
  assert.equal(b.services[0].headcode, 'Bus');
  assert.deepEqual(b.services[0].calls.map((c) => c.name), ['Brunswick Rd/Sydney Rd', 'Upfield']);
  assert.equal(b.timeNote, 'Melbourne time');
  const a = nswBoard(vic, 'VICNME', 'arr', NOW);
  assert.equal(a.services[0].expected, '22:49');
  assert.equal(a.services[0].platform, '3');
  assert.deepEqual(a.messages, ['Planned Works: Buses replace trains between North Melbourne and Upfield until last train Sunday.']);
});
await test('train page: Metro Trains, carriage numbers, station links', () => {
  const d = nswTrain(vic, 'vic:02-UFD--1-T2-1', NOW);
  assert.match(d.operator, /^Metro Trains Melbourne/);
  assert.match(d.liveNote, /Carriages: 125M, 126M, 1363T/);
  assert.equal(d.stops[1].crs, 'VICNME');
  assert.equal(d.natId, 'vic:02-UFD--1-T2-1');
});
console.log(`\nVictoria: ${passed} passed`);
