// NSW: timetable zips shaped like Transport for NSW's (quoted CSV, platforms as child stops, coaches
// mixed in), live updates, boards and train pages. Clock pinned to 18:00 Sydney time.
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { createNsw, readNswZip, finishNsw, applyNswRt, nswBoard, nswTrain, nswTrainsIn, noonMinus12, splitCsv } from './nsw.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };
const D = '2026-12-12';
const base = noonMinus12(D);
const NOW = base + 18 * 3600000;
const csv = (rows) => rows.map((r) => r.map((x) => `"${x}"`).join(',')).join('\n');

const sydney = zipSync({
  'agency.txt': strToU8(csv([['agency_id', 'agency_name'], ['SydneyTrains', 'Sydney Trains']])),
  'routes.txt': strToU8(csv([['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_desc', 'route_type', 'route_url', 'route_color'], ['APS_1a', 'SydneyTrains', 'T8', 'City Circle to Macarthur via Airport', 'T8 Airport & South Line', '2', '', '00954C'], ['RTTA_REV', 'SydneyTrains', '', 'Empty', '', '2', '', '']])),
  'trips.txt': strToU8(csv([['route_id', 'service_id', 'trip_id', 'trip_headsign', 'trip_short_name', 'direction_id', 'block_id', 'shape_id', 'wheelchair_accessible', 'vehicle_category_id'],
    ['APS_1a', 'S1', 'T1.S1', 'Macarthur', '', '0', '', '', '0', 'B8'], ['APS_1a', 'S1', 'T2.S1', 'Macarthur', '', '0', '', '', '0', 'A8'], ['APS_1a', 'S1', 'T3.S1', 'Macarthur', '', '0', '', '', '0', ''],
    ['RTTA_REV', 'S1', 'E1.S1', 'Empty Train', '', '0', '', '', '0', ''], ['APS_1a', 'S2', 'T9.S2', 'Macarthur', '', '0', '', '', '0', '']])),
  'stops.txt': strToU8(csv([['stop_id', 'stop_code', 'stop_name', 'stop_desc', 'stop_lat', 'stop_lon', 'zone_id', 'stop_url', 'location_type', 'parent_station'],
    ['200060', '', 'Central Station', '', '-33.8838', '151.2058', '', '', '1', ''], ['2000336', '', 'Central Station Platform 16', '', '-33.884', '151.2067', '', '', '0', '200060'],
    ['202010', '', 'Airport Station', '', '-33.93', '151.18', '', '', '1', ''], ['2020101', '', 'Airport Station Platform 1', '', '-33.93', '151.18', '', '', '0', '202010'],
    ['256010', '', 'Macarthur Station', '', '-34.07', '150.79', '', '', '1', ''], ['2560102', '', 'Macarthur Station Platform 2', '', '-34.07', '150.79', '', '', '0', '256010']])),
  'stop_times.txt': strToU8(csv([['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'stop_headsign', 'pickup_type', 'drop_off_type'],
    ['T1.S1', '17:50:00', '17:50:00', '2000336', '1', '', '0', '0'], ['T1.S1', '18:05:00', '18:05:00', '2020101', '2', '', '0', '0'], ['T1.S1', '18:50:00', '18:50:00', '2560102', '3', '', '0', '0'],
    ['T2.S1', '18:10:00', '18:10:00', '2000336', '1', '', '0', '0'], ['T2.S1', '18:25:00', '18:25:00', '2020101', '2', '', '0', '0'], ['T2.S1', '19:10:00', '19:10:00', '2560102', '3', '', '0', '0'],
    ['T3.S1', '18:20:00', '18:20:00', '2000336', '1', '', '0', '0'], ['T3.S1', '18:35:00', '18:35:00', '2020101', '2', '', '1', '1'], ['T3.S1', '19:20:00', '19:20:00', '2560102', '3', '', '0', '0'],
    ['E1.S1', '18:00:00', '18:00:00', '2000336', '1', '', '1', '1'], ['E1.S1', '18:30:00', '18:30:00', '2560102', '2', '', '1', '1'],
    ['T9.S2', '18:30:00', '18:30:00', '2000336', '1', '', '0', '0'], ['T9.S2', '19:30:00', '19:30:00', '2560102', '2', '', '0', '0']])),
  'calendar.txt': strToU8(csv([['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['S1', '0', '0', '0', '0', '0', '1', '0', '20261212', '20261212'], ['S2', '0', '0', '0', '0', '0', '0', '1', '20261213', '20261213']])),
  'vehicle_categories.txt': strToU8(csv([['vehicle_category_id', 'vehicle_category_name'], ['B8', '8 car Waratah Series 2'], ['A8', '8 car Waratah']]))
});
// regional: trips listed before the calendar, a coach route that must be left out, platform_code
const regional = zipSync({
  'trips.txt': strToU8(csv([['route_id', 'service_id', 'trip_id', 'trip_headsign', 'trip_short_name'], ['4T.T.NT31', 'R1', 'NT31.R1', 'Brisbane', 'NT31'], ['4T.C.135', 'R1', 'C135.R1', 'Taree Town', '135']])),
  'routes.txt': strToU8(csv([['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_desc', 'route_type', 'route_color'], ['4T.T.NT31', 'NSWTTLT', '', 'North Coast', '', '106', 'F6891F'], ['4T.C.135', 'NSWTTLT', '135', 'North Coast NSW', '', '204', '732A82']])),
  'stops.txt': strToU8(csv([['stop_id', 'stop_code', 'stop_name', 'stop_lat', 'stop_lon', 'location_type', 'parent_station', 'wheelchair_boarding', 'platform_code'],
    ['200060', '', 'Central Station', '-33.8838', '151.2062', '1', '', '0', ''], ['2000323', '', 'Central Station, Platform 3', '-33.88', '151.2', '0', '200060', '1', '3'],
    ['400001', '', 'Brisbane Roma Street Station', '-27.46', '153.02', '1', '', '0', ''], ['4000011', '', 'Brisbane Roma Street Station, Platform 10', '-27.46', '153.02', '0', '400001', '0', '10'],
    ['229268', '', 'Broadmeadow, Coach Bay', '-32.9', '151.7', '0', '', '0', ''], ['230246', '', 'Taree Town', '-31.9', '152.4', '0', '', '0', '']])),
  'stop_times.txt': strToU8(csv([['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'stop_headsign', 'pickup_type', 'drop_off_type'],
    ['NT31.R1', '07:24:00', '07:24:00', '2000323', '1', '', '0', '1'], ['NT31.R1', '21:57:00', '21:57:00', '4000011', '2', '', '1', '0'],
    ['C135.R1', '17:50:00', '17:50:00', '229268', '1', '', '0', '0'], ['C135.R1', '18:05:00', '18:05:00', '230246', '2', '', '0', '0']])),
  'calendar.txt': strToU8(csv([['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['R1', '1', '1', '1', '1', '1', '1', '1', '20261201', '20261231']])),
  'calendar_dates.txt': strToU8(csv([['service_id', 'date', 'exception_type']]))
});

const nsw = createNsw();
const dates = ['2026-12-11', D, '2026-12-13'];

await test('quoted CSV with commas inside', () => {
  assert.deepEqual(splitCsv('"200060","Central Station, Platform 1","1"'), ['200060', 'Central Station, Platform 1', '1']);
});
await test('timetables: rail only, no empty trains or coaches, stations from parent stops', async () => {
  const acc = { stops: new Map(), routes: new Map(), trips: new Map(), cats: new Map() };
  await readNswZip(nsw, sydney, dates, acc);
  await readNswZip(nsw, regional, dates, acc);
  finishNsw(nsw, acc, dates);
  assert.deepEqual([...nsw.trips.keys()].sort(), ['NT31.R1', 'T1.S1', 'T2.S1', 'T3.S1', 'T9.S2']);
  assert.equal(nsw.stations.get('NSW200060').name, 'Central');
  assert.ok(nsw.stations.has('NSW400001'));
  assert.ok(!nsw.stations.has('NSW230246'), 'coach stop not a station');
  assert.equal(nsw.trips.get('T3.S1').stops.length, 2, 'runs through Airport without stopping');
  assert.deepEqual(nsw.trips.get('NT31.R1').on, dates);
  for (const c of nsw.stations.keys()) assert.ok(c.length > 3);
});

const feed = (entity) => ({ entity });
await test('board before live data: timetable only, never "On time"', () => {
  const b = nswBoard(nsw, 'NSW200060', 'dep', NOW);
  assert.deepEqual(b.services.map((s) => s.booked), ['17:50', '18:10', '18:20']);
  assert.ok(b.services.every((s) => s.noLive && s.expected === null));
  assert.equal(b.services[1].platform, '16');
  assert.equal(b.services[1].headcode, 'T8');
  assert.equal(b.services[1].place, 'Macarthur');
});
await test('live: delays carry on to later stops, cancellations, skipped stops, alerts', () => {
  applyNswRt(nsw, {
    vp: [feed([{ vehicle: { trip: { tripId: 'T1.S1' }, position: { latitude: -33.9, longitude: 151.19 }, timestamp: NOW / 1000 - 30, occupancyStatus: 'MANY_SEATS_AVAILABLE' } },
      { vehicle: { trip: { tripId: 'T2.S1' }, position: { latitude: -33.88, longitude: 151.2 }, timestamp: NOW / 1000 - 3600 } },
      { vehicle: { trip: { tripId: 'NonTimetabled.X' }, position: { latitude: -33.88, longitude: 151.2 }, timestamp: NOW / 1000 } }])],
    tu: [feed([{ tripUpdate: { trip: { tripId: 'T1.S1' }, stopTimeUpdate: [{ stopId: '2020101', arrival: { delay: 240 }, departure: { delay: 240 } }] } },
      { tripUpdate: { trip: { tripId: 'T2.S1' }, stopTimeUpdate: [{ stopId: '2000336', departure: { delay: 30 } }, { stopId: '2020101', scheduleRelationship: 'SKIPPED' }] } },
      { tripUpdate: { trip: { tripId: 'T3.S1', scheduleRelationship: 'CANCELED' } } }])],
    al: feed([{ alert: { informedEntity: [{ routeId: 'APS_1a' }], headerText: { translation: [{ text: 'Buses replace trains between Cronulla and Sutherland', language: 'en' }, { text: '<b>x</b>', language: 'en/html' }] } } },
      { alert: { activePeriod: [{ start: NOW / 1000 + 86400 * 3 }], informedEntity: [{ routeId: 'APS_1a' }], headerText: { translation: [{ text: 'Next week', language: 'en' }] } } }])
  }, NOW);
  const b = nswBoard(nsw, 'NSW200060', 'dep', NOW);
  const [t1c, t2, t3] = b.services;
  assert.equal(t1c.departed, true);
  assert.equal(t2.expected, 'On time'); // 30 seconds
  assert.equal(t3.cancelled, true);
  assert.deepEqual(b.messages, ['Buses replace trains between Cronulla and Sutherland']);
  const air = nswBoard(nsw, 'NSW202010', 'dep', NOW);
  const t1 = air.services.find((s) => s.id === 'nsw:T1.S1');
  assert.equal(t1.expected, '18:09');
  assert.equal(t1.delay, 4);
  const t2a = air.services.find((s) => s.id === 'nsw:T2.S1');
  assert.equal(t2a.cancelled, true);
  assert.equal(t2a.reason, 'Not stopping here');
  const mac = nswBoard(nsw, 'NSW256010', 'arr', NOW);
  assert.equal(mac.services.find((s) => s.id === 'nsw:T1.S1').expected, '18:54'); // 4 late carried on
});
await test('map: only fresh positions of passenger trains', () => {
  const on = nswTrainsIn(nsw, { s: -40, n: -25, w: 140, e: 155 }, NOW);
  assert.deepEqual(on.map((x) => x.id), ['nsw:T1.S1']);
  assert.equal(on[0].next, 'Airport');
  assert.equal(on[0].delay, 4);
});
await test('train page: passed stops, live forecast, train type and seats', () => {
  const d = nswTrain(nsw, 'nsw:T1.S1', NOW);
  assert.equal(d.stops[0].state, 'passed');
  assert.equal(d.stops[1].expected, '18:09');
  assert.equal(d.stops[2].expected, '18:54');
  assert.equal(d.next.name, 'Airport');
  assert.match(d.liveNote, /8 car Waratah Series 2/);
  assert.match(d.liveNote, /plenty of seats/);
  const r = nswTrain(nsw, 'nsw:NT31.R1', NOW);
  assert.equal(r.stops[1].platform, '10');
  assert.equal(r.stops[0].noLive, true);
  assert.match(r.liveNote, /No live times/);
});

console.log(`\nNSW: ${passed} passed`);
