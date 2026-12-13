// Sweden (Trafikverket): stations, positions, boards, journeys — samples shaped like its replies
import assert from 'node:assert/strict';
import { createSweden, setSeStations, applySePositions, swedishTrainsIn, applySeDelays, boardFromTrv, detailFromTrv, seCode, svEnglish } from './se.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const now = Date.parse('2026-12-11T13:00:00Z'); // 14:00 in Stockholm
const iso = (m) => new Date(now + m * 60000).toISOString().replace('Z', '+00:00');
const sv = (m) => new Date(now + m * 60000).toLocaleTimeString('en-GB', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const se = createSweden();
setSeStations(se, [
  { LocationSignature: 'Cst', AdvertisedLocationName: 'Stockholm C', Advertised: true, CountryCode: 'SE', Geometry: { WGS84: 'POINT (18.0573 59.3300)' } },
  { LocationSignature: 'U', AdvertisedLocationName: 'Uppsala C', Advertised: true, CountryCode: 'SE', Geometry: { WGS84: 'POINT (17.6464 59.8586)' } },
  { LocationSignature: 'Mr', AdvertisedLocationName: 'Mora', Advertised: true, CountryCode: 'SE', Geometry: { WGS84: 'POINT (14.54 61.00)' } },
  { LocationSignature: 'Sci', AdvertisedLocationName: 'Solna', Advertised: false, CountryCode: 'SE', Geometry: { WGS84: 'POINT (18.0 59.36)' } },
  { LocationSignature: 'Kh', AdvertisedLocationName: 'København H', Advertised: true, CountryCode: 'DK', Geometry: { WGS84: 'POINT (12.56 55.67)' } }
]);
test('stations: advertised Swedish stations, SE + signature in capitals; names kept for all', () => {
  assert.equal(se.stations.size, 3);
  assert.equal(se.stations.get('SWECST').name, 'Stockholm C');
  assert.equal(seCode('Ör'), 'SWEOER');
  assert.equal(seCode('M'), 'SWEM'); // never three letters like a British code
  assert.equal(se.names.get('Sci'), 'Solna');
});
test('map: positions from the last 3 minutes, with speed and heading', () => {
  applySePositions(se, [
    { Train: { AdvertisedTrainNumber: '575', OperationalTrainDepartureDate: '2026-12-11T00:00:00.000+01:00' }, Position: { WGS84: 'POINT (17.9 59.5)' }, TimeStamp: iso(-0.3), Status: { Active: true }, Speed: 160, Bearing: 340 },
    { Train: { AdvertisedTrainNumber: '577', OperationalTrainDepartureDate: '2026-12-11T00:00:00.000+01:00' }, Position: { WGS84: 'POINT (17.8 59.6)' }, TimeStamp: iso(-6), Status: { Active: true } }
  ], now);
  const t = swedishTrainsIn(se, { w: 10, s: 55, e: 25, n: 70 }, now);
  assert.deepEqual(t.map((x) => [x.id, x.code, x.lat, x.lon, x.speed]), [['se:575:2026-12-11', 'Train 575', 59.5, 17.9, 160]]);
});
const ann = (o) => ({ ActivityType: 'Avgang', Advertised: true, LocationSignature: 'Cst', AdvertisedTrainIdent: '575', ScheduledDepartureDateTime: '2026-12-11T00:00:00.000+01:00',
  ToLocation: [{ LocationName: 'Mr', Priority: 1, Order: 0 }], ViaToLocation: [{ LocationName: 'U', Priority: 1, Order: 0 }], ProductInformation: [{ Code: 'PNA054', Description: 'SJ Regional' }], Operator: 'SJ', ...o });
test('board: Swedish time, track, live only with an estimate or actual, deviations in English', () => {
  const b = boardFromTrv(se, 'SWECST', 'dep', [
    ann({ AdvertisedTimeAtLocation: iso(10), EstimatedTimeAtLocation: iso(16), TrackAtLocation: '14', Deviation: [{ Code: 'ANA027', Description: 'Spårändring' }] }),
    ann({ AdvertisedTrainIdent: '577', AdvertisedTimeAtLocation: iso(40), TrackAtLocation: '15' }),
    ann({ AdvertisedTrainIdent: '579', AdvertisedTimeAtLocation: iso(70), Canceled: true, Deviation: [{ Description: 'Inställt' }] })
  ], [{ FreeText: 'Tåg mot Mora avgår från spår 14.', StartDateTime: iso(-5), EndDateTime: iso(30) }], now);
  const [a, n, c] = b.services;
  assert.deepEqual([a.headcode, a.booked, a.expected, a.delay, a.place, a.platform, a.platformChanged, a.toc, a.reason], ['SJ Regional 575', sv(10), sv(16), 6, 'Mora', '14', true, 'SJ', 'Platform change']);
  assert.deepEqual(a.calls.map((x) => x.name), ['Uppsala C', 'Mora']);
  assert.deepEqual([n.expected, n.noLive], [null, true]);
  assert.deepEqual([c.expected, c.cancelled], ['Cancelled', true]);
  assert.deepEqual(b.messages, ['Tåg mot Mora avgår från spår 14.']);
});
test('train page: actual times where it has been, estimate ahead; position source stated', () => {
  const d = detailFromTrv(se, 'se:575:2026-12-11', [
    ann({ AdvertisedTimeAtLocation: iso(-30), TimeAtLocation: iso(-28) }),
    ann({ ActivityType: 'Ankomst', LocationSignature: 'U', AdvertisedTimeAtLocation: iso(5), EstimatedTimeAtLocation: iso(8) }),
    ann({ LocationSignature: 'U', AdvertisedTimeAtLocation: iso(7), EstimatedTimeAtLocation: iso(10) }),
    ann({ ActivityType: 'Ankomst', LocationSignature: 'Mr', AdvertisedTimeAtLocation: iso(160) })
  ], now);
  assert.deepEqual(d.stops.map((s) => [s.name, s.booked, s.actual, s.expected, s.state]), [['Stockholm C', sv(-30), sv(-28), null, 'passed'], ['Uppsala C', sv(5), null, sv(8), 'due'], ['Mora', sv(160), null, null, 'due']]);
  assert.equal(d.delay, 2); assert.equal(d.next.name, 'Uppsala C'); assert.equal(d.code, 'SJ Regional 575');
  assert.match(d.liveNote, /train control system, or the train's own GPS/);
});
test('Swedish wordings', () => { assert.equal(svEnglish('Prel. tid'), 'Provisional time'); assert.equal(svEnglish('Något annat'), 'Något annat'); });
test('map delays: latest report per train, matched by number and date', () => {
  const se2 = createSweden();
  const now = Date.parse('2026-12-13T12:00:00Z');
  applySePositions(se2, [{ Train: { AdvertisedTrainNumber: '575', OperationalTrainDepartureDate: '2026-12-13T00:00:00.000+01:00' }, Position: { WGS84: 'POINT (17.9 59.5)' }, TimeStamp: new Date(now - 20000).toISOString(), Speed: 120 }], now);
  applySeDelays(se2, [
    { AdvertisedTrainIdent: '575', ScheduledDepartureDateTime: '2026-12-13T00:00:00.000+01:00', AdvertisedTimeAtLocation: '2026-12-13T12:30:00.000+01:00', TimeAtLocation: '2026-12-13T12:34:00.000+01:00' },
    { AdvertisedTrainIdent: '575', ScheduledDepartureDateTime: '2026-12-13T00:00:00.000+01:00', AdvertisedTimeAtLocation: '2026-12-13T12:50:00.000+01:00', TimeAtLocation: '2026-12-13T12:56:00.000+01:00' },
    { AdvertisedTrainIdent: '575', ScheduledDepartureDateTime: '2026-12-12T00:00:00.000+01:00', AdvertisedTimeAtLocation: '2026-12-12T12:50:00.000+01:00', TimeAtLocation: '2026-12-12T13:56:00.000+01:00' }], now);
  const t = swedishTrainsIn(se2, { s: 55, n: 69, w: 10, e: 25 }, now);
  assert.equal(t.length, 1);
  assert.equal(t[0].delay, 6);
});
console.log(`\n${passed} Sweden tests passed`);
