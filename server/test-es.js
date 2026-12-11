// Spain (Renfe Cercanías): timetable streamed from a zip, live positions/delays/alerts, boards, train pages
import assert from 'node:assert/strict';
import http from 'node:http';
import { zipSync, strToU8 } from 'fflate';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };
const MAD = 'Europe/Madrid';
// midday in Madrid today, so the tests never straddle midnight
const today = new Date().toLocaleDateString('en-CA', { timeZone: MAD });
const now = Date.parse(`${today}T11:00:00Z`);
const minsNow = (() => { const [h, m] = new Date(now).toLocaleTimeString('en-GB', { timeZone: MAD, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':'); return +h * 60 + +m; })();
const t = (min) => { const s = (minsNow + min) * 60; return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:00`; };
const hm = (min) => t(min).slice(0, 5);
// Renfe pads its fields with spaces, and its zip lists stop_times.txt before trips.txt; keep both
const zip = zipSync({
  'stops.txt': strToU8('stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding\n18000,Madrid-Atocha Cercanías   ,40.406,-3.690,1\n17000,Madrid-Chamartín   ,40.472,-3.682,1\n10000,Aeropuerto T4,40.491,-3.593,1\n99999,Sin servicio,40.1,-3.1,1\n'),
  'routes.txt': strToU8('route_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n10T0001C1  ,C1  ,Principe Pio-Aeropuerto T4  ,2,75B6E0,FFFFFF\n'),
  'calendar.txt': strToU8(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n1044V,1,1,1,1,1,1,1,20200101,20991231\n9044V,1,1,1,1,1,1,1,20200101,20200102\n`),
  'stop_times.txt': strToU8(`trip_id,arrival_time,departure_time,stop_id,stop_sequence\n1044V19799C1  ,${t(-5)},${t(-5)},18000,1\n1044V19799C1  ,${t(5)},${t(6)},17000,2\n1044V19799C1  ,${t(20)},${t(20)},10000,3\n1044V19801C1  ,${t(30)},${t(30)},18000,1\n1044V19801C1  ,${t(40)},${t(41)},17000,2\n1044V19801C1  ,${t(55)},${t(55)},10000,3\n9044V00001C1  ,${t(10)},${t(10)},18000,1\n9044V00001C1  ,${t(20)},${t(20)},10000,2\n`)
,
  'trips.txt': strToU8('route_id,service_id,trip_id,trip_headsign,wheelchair_accessible,block_id,shape_id\n10T0001C1  ,1044V,1044V19799C1  ,   ,1,1,10_C1\n10T0001C1  ,1044V,1044V19801C1  ,   ,1,1,10_C1\n10T0001C1  ,9044V,9044V00001C1  ,   ,1,1,10_C1\n')
});
const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/zip' }); res.end(Buffer.from(zip)); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.ES_STATIC_URL = `http://127.0.0.1:${srv.address().port}/x.zip`;
const { createSpain, loadSpain, applyEsRt, esBoard, esTrain, spanishTrainsIn } = await import('./es.js');
const es = createSpain();

await test('timetable: only services running now are kept; stations coded ES + stop id; padding trimmed', async () => {
  const r = await loadSpain(es, now);
  assert.equal(r.trips, 2); // the 9044V service ended in 2020
  assert.equal(es.stations.get('ES18000').name, 'Madrid-Atocha Cercanías');
  assert.equal(es.stations.get('ES18000').country, 'es');
  assert.ok(!es.stations.has('ES99999')); // no trains: not a station on the map
});

const feeds = (delayS) => [
  { entity: [{ id: 'VP', vehicle: { trip: { tripId: '1044V19799C1' }, position: { latitude: 40.44, longitude: -3.686 }, currentStatus: 'IN_TRANSIT_TO', stopId: '17000', timestamp: Math.round(now / 1000), vehicle: { label: 'C1-19799' } } }] },
  { entity: [{ id: 'TU', tripUpdate: { trip: { tripId: '1044V19799C1', scheduleRelationship: 'SCHEDULED' }, stopTimeUpdate: [{ arrival: { delay: delayS }, stopId: '17000' }], delay: delayS } }] },
  { entity: [{ id: 'A', alert: { informedEntity: [{ routeId: '10T0001C1' }], descriptionText: { translation: [{ text: '#MadC1 Obras el sábado', language: 'es' }] } } }] }
];

await test('departure board: line and train number, Spanish time; live delay only for a train Renfe is reporting; alerts', async () => {
  assert.ok(es.loadedAt, 'timetable loaded');
  applyEsRt(es, ...feeds(240), now);
  const b = esBoard(es, 'ES17000', 'dep', now);
  const [a, n] = b.services;
  assert.deepEqual([a.headcode, a.booked, a.expected, a.delay, a.place, a.lineColor], ['C1 19799', hm(6), hm(10), 4, 'Aeropuerto T4', '#75B6E0']);
  assert.deepEqual([n.headcode, n.expected, n.noLive], ['C1 19801', null, true]); // not running yet: no live claim
  assert.deepEqual(a.calls.map((c) => `${c.name} ${c.time}`), [`Aeropuerto T4 ${hm(20)}`]);
  assert.deepEqual(b.messages, ['#MadC1 Obras el sábado']);
  assert.equal(b.timeNote, 'Spanish time');
});

await test('under a minute late is "On time"', async () => {
  assert.ok(es.loadedAt, 'timetable loaded');
  applyEsRt(es, ...feeds(30), now);
  assert.equal(esBoard(es, 'ES17000', 'dep', now).services[0].expected, 'On time');
});

await test('train page: stops behind it passed, Renfe\'s delay on the stops ahead; position labelled with how Renfe gets it', async () => {
  assert.ok(es.loadedAt, 'timetable loaded');
  applyEsRt(es, ...feeds(240), now);
  const d = esTrain(es, 'es:1044V19799C1', now);
  assert.deepEqual(d.stops.map((s) => s.state), ['passed', 'due', 'due']);
  assert.deepEqual([d.stops[1].expected, d.stops[2].expected, d.delay, d.next.name], [hm(9), hm(24), 4, 'Madrid-Chamartín']);
  assert.match(d.liveNote, /GPS on the train and trackside beacons; Renfe adjusts it/);
  assert.match(esTrain(es, 'es:1044V19801C1', now).liveNote, /isn't reporting this train's position/);
});

await test('map: Renfe\'s positions with line colour and delay; none once the live feed is old', async () => {
  assert.ok(es.loadedAt, 'timetable loaded');
  const m = spanishTrainsIn(es, { w: -10, s: 35, e: 4.5, n: 44 }, now);
  assert.deepEqual([m.length, m[0].id, m[0].code, m[0].delay, m[0].lineColor, m[0].next], [1, 'es:1044V19799C1', 'C1 19799', 4, '#75B6E0', 'Madrid-Chamartín']);
  assert.equal(spanishTrainsIn(es, { w: -10, s: 35, e: 4.5, n: 44 }, now + 4 * 60000).length, 0);
});

srv.close();
console.log(`\n${passed} Spain tests passed`);
