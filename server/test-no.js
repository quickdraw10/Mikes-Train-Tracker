// Norway (Entur): boards, journeys and positions from replies shaped like the real ones
import assert from 'node:assert/strict';
import { createNorway, setNoStations, boardFromEntur, detailFromEntur, applyNoPositions, norwegianTrainsIn } from './no.js';

let passed = 0;
const test = (n, f) => { f(); passed++; console.log('  ✓', n); };
const no = createNorway();
const sp = (id, name) => ({ id: 'NSR:StopPlace:' + id, name, latitude: 59.9, longitude: 10.7 });
setNoStations(no, [{ id: 'VYG:Line:L1', quays: [{ stopPlace: sp(451, 'Lillestrøm stasjon') }, { stopPlace: sp(337, 'Oslo S') }, { stopPlace: sp(1, 'Spikkestad stasjon') }] }]);
const NOW = Date.parse('2026-12-13T16:12:00Z');

test('stations: codes and tidy names', () => {
  assert.equal(no.stations.get('NOR451').name, 'Lillestrøm');
  assert.equal(no.stations.get('NOR337').name, 'Oslo S');
});
const call = (o) => ({ aimedDepartureTime: null, expectedDepartureTime: null, actualDepartureTime: null, aimedArrivalTime: null, expectedArrivalTime: null, actualArrivalTime: null, realtime: true, cancellation: false, predictionInaccurate: false, situations: [], ...o });
const sj = { id: 'VYG:ServiceJourney:2249_792612-R', transportMode: 'rail', transportSubmode: 'local', line: { publicCode: 'L1', name: 'Spikkestad-Oslo S-Lillestrøm', transportMode: 'rail', operator: { name: 'VY' } },
  journeyPattern: { quays: [{ stopPlace: sp(451, 'Lillestrøm stasjon') }, { stopPlace: sp(337, 'Oslo S') }, { stopPlace: sp(1, 'Spikkestad stasjon') }] } };
test('board: live minutes, platform, cancelled, no live, replacement buses only', () => {
  const b = boardFromEntur(no, 'NOR337', 'dep', { name: 'Oslo S', estimatedCalls: [
    call({ aimedDepartureTime: '2026-12-13T17:11:00+01:00', expectedDepartureTime: '2026-12-13T17:12:59+01:00', quay: { publicCode: '7' }, destinationDisplay: { frontText: 'Spikkestad' }, date: '2026-12-13', serviceJourney: sj,
      situations: [{ summary: [{ value: 'Signalfeil', language: 'no' }, { value: 'Signal fault at Asker', language: 'en' }] }] }),
    call({ aimedDepartureTime: '2026-12-13T17:20:00+01:00', expectedDepartureTime: '2026-12-13T17:20:20+01:00', date: '2026-12-13', serviceJourney: { ...sj, id: 'x2' } }),
    call({ aimedDepartureTime: '2026-12-13T17:25:00+01:00', cancellation: true, date: '2026-12-13', serviceJourney: { ...sj, id: 'x3' } }),
    call({ aimedDepartureTime: '2026-12-13T17:30:00+01:00', realtime: false, date: '2026-12-13', serviceJourney: { ...sj, id: 'x4' } }),
    call({ aimedDepartureTime: '2026-12-13T17:35:00+01:00', date: '2026-12-13', serviceJourney: { ...sj, id: 'x5', transportMode: 'bus', transportSubmode: 'railReplacementBus', line: { publicCode: 'L1', transportMode: 'bus' } } }),
    call({ aimedDepartureTime: '2026-12-13T17:36:00+01:00', date: '2026-12-13', serviceJourney: { ...sj, id: 'x6', transportMode: 'bus', transportSubmode: 'localBus', line: { publicCode: '31', transportMode: 'bus' } } })] }, NOW);
  assert.equal(b.services.length, 5);
  const [a, c, d, e, f] = b.services;
  assert.equal(a.expected, '17:12'); assert.equal(a.delay, 2); assert.equal(a.platform, '7'); assert.equal(a.toc, 'Vy');
  assert.deepEqual(a.calls.map((x) => x.name), ['Spikkestad']);
  assert.equal(a.reason, 'Signal fault at Asker');
  assert.equal(c.expected, 'On time');
  assert.equal(d.cancelled, true);
  assert.equal(e.noLive, true); assert.equal(e.expected, null);
  assert.equal(f.bus, true);
  assert.equal(b.timeNote, 'Norwegian time');
});
test('train page: recorded where it has been, forecast ahead', () => {
  const d = detailFromEntur(no, 'no:2026-12-13:' + sj.id, { ...sj, estimatedCalls: [
    call({ aimedDepartureTime: '2026-12-13T16:40:00+01:00', actualDepartureTime: '2026-12-13T16:40:32+01:00', quay: { publicCode: '9', stopPlace: sp(451, 'Lillestrøm stasjon') } }),
    call({ aimedArrivalTime: '2026-12-13T17:09:00+01:00', aimedDepartureTime: '2026-12-13T17:11:00+01:00', actualArrivalTime: '2026-12-13T17:10:59+01:00', expectedDepartureTime: '2026-12-13T17:12:59+01:00', quay: { publicCode: '7', stopPlace: sp(337, 'Oslo S') } }),
    call({ aimedArrivalTime: '2026-12-13T17:50:00+01:00', expectedArrivalTime: '2026-12-13T17:52:00+01:00', quay: { publicCode: '1', stopPlace: sp(1, 'Spikkestad stasjon') } })] }, NOW);
  assert.equal(d.stops[0].state, 'passed'); assert.equal(d.stops[0].actual, '16:40');
  assert.equal(d.stops[1].state, 'passed'); assert.equal(d.stops[1].actual, '17:10'); assert.equal(d.stops[1].crs, 'NOR337');
  assert.equal(d.stops[2].expected, '17:52'); assert.equal(d.next.name, 'Spikkestad');
  assert.equal(d.operator, 'Vy · Spikkestad-Oslo S-Lillestrøm');
});
test('map: fresh positions only, delay in minutes', () => {
  applyNoPositions(no, [{ lastUpdated: new Date(NOW - 60000).toISOString(), delay: 283, location: { latitude: 59.74, longitude: 10.34 }, line: { publicCode: 'L1' }, serviceJourney: { id: 'a', date: '2026-12-13' }, destinationName: 'Spikkestad' },
    { lastUpdated: new Date(NOW - 600000).toISOString(), delay: 0, location: { latitude: 59.9, longitude: 10.7 }, line: { publicCode: 'R10' }, serviceJourney: { id: 'b', date: '2026-12-13' } }], NOW);
  const t = norwegianTrainsIn(no, { s: 57, n: 72, w: 4, e: 32 }, NOW);
  assert.equal(t.length, 1); assert.equal(t[0].delay, 5); assert.equal(t[0].id, 'no:2026-12-13:a');
});
console.log(`\nNorway: ${passed} passed`);
