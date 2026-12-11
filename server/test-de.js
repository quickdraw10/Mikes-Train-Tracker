// Germany (DB OpenBoards): boards from samples shaped like DB's replies
import assert from 'node:assert/strict';
import { createGermany, loadGermanStations, boardFromDb, deTrain, deEnglish } from './de.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const de = createGermany();
test('German stations from the bundled list: DE + DB station number', () => {
  assert.ok(loadGermanStations(de) > 6000);
  assert.equal(de.stations.get('DE8000105').name, 'Frankfurt (Main) Hbf');
  assert.equal(de.stations.get('DE8000105').country, 'de');
});
const T = (h, m) => `2026-12-11T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`;
const body = {
  administrations: [{ administrationId: '80', operatorName: 'DB Fernverkehr AG' }, { administrationId: '800528', operatorName: 'DB Regio AG S-Bahn Rhein-Main' }],
  stopPlaces: [{ evaNumber: '8000105', localizedNames: [{ language: 'deu', name: 'Frankfurt(Main)Hbf' }] }, { evaNumber: '8000250', localizedNames: [{ language: 'deu', name: 'Wiesbaden Hbf' }] },
    { evaNumber: '8000240', localizedNames: [{ language: 'deu', name: 'Mainz Hbf' }] }, { evaNumber: '8002548', localizedNames: [{ language: 'deu', name: 'Hamburg Dammtor' }] }, { evaNumber: '9999999', localizedNames: [{ language: 'deu', name: 'Nur im Board' }] }],
  messages: { risCauseCodes: [{ code: '31', messageID: 5, descriptions: [{ language: 'deu', text: 'Bauarbeiten' }] }],
    notes: [{ messageID: 1, descriptions: [{ language: 'eng', text: 'Advance notice: construction work…', textShort: 'Advance notice: Construction work on S-Bahn lines S1 and S2' }] }] },
  departures: [
    { journeyId: 'J1', timeSchedule: T(23, 4), time: T(23, 9), timeType: 'PREVIEW', platform: { name: '9' }, platformSchedule: { name: '9' }, messages: [5],
      journeyInfo: { origin: { evaNumber: '8002548' }, destination: { evaNumber: '8000250' } }, transport: { administrationId: '80', journeyDescription: 'ICE 79', type: 'HIGH_SPEED_TRAIN', via: [{ evaNumber: '8000240' }] } },
    { journeyId: 'J2', timeSchedule: T(23, 10), time: T(23, 10), timeType: 'SCHEDULE', platform: { name: '102' }, platformSchedule: { name: '101' }, messages: [1],
      journeyInfo: { origin: { evaNumber: '8000105' }, destination: { evaNumber: '8000240' } }, transport: { administrationId: '800528', journeyDescription: 'S8', type: 'CITY_TRAIN', via: [] } },
    { journeyId: 'J3', timeSchedule: T(23, 20), time: T(23, 20), timeType: 'PREVIEW', cancelled: true, journeyInfo: { destination: { evaNumber: '8000250' } }, transport: { journeyDescription: 'RE 4', type: 'REGIONAL_TRAIN' } },
    { journeyId: 'J4', timeSchedule: T(23, 30), time: T(23, 30), timeType: 'PREVIEW', journeyInfo: { destination: { evaNumber: '8000250' } }, transport: { journeyDescription: 'Bus SEV', type: 'BUS' } }
  ]
};
test('departure board: German time, live only for DB forecasts, cancellations, platform change, operator, causes in English', () => {
  const b = boardFromDb(de, 'DE8000105', 'dep', body);
  const [ice, s8, re, bus] = b.services;
  assert.deepEqual([ice.headcode, ice.booked, ice.expected, ice.delay, ice.place, ice.platform, ice.toc, ice.reason], ['ICE 79', '23:04', '23:09', 5, 'Wiesbaden Hbf', '9', 'DB Fernverkehr AG', 'Construction work']);
  assert.deepEqual(ice.calls.map((c) => c.name), ['Mainz Hbf', 'Wiesbaden Hbf']);
  assert.equal(b.services[0].place, 'Wiesbaden Hbf');
  assert.deepEqual([s8.expected, s8.noLive, s8.platform, s8.platformChanged], [null, true, '102', true]); // timetable only: no live claim
  assert.deepEqual([re.expected, re.cancelled], ['Cancelled', true]);
  assert.equal(bus.bus, true);
  assert.deepEqual(b.messages, ['Advance notice: Construction work on S-Bahn lines S1 and S2']);
  assert.equal(b.timeNote, 'German time');
});
test('train page from the board: time here, via stations, and a plain note on what DB\'s free data lacks', () => {
  const d = deTrain(de, 'de:J1');
  assert.deepEqual([d.code, d.origin, d.dest, d.delay, d.delayReason], ['ICE 79', 'Hamburg Dammtor', 'Wiesbaden Hbf', 5, 'Construction work']);
  assert.deepEqual(d.stops.map((s) => s.name), ['Frankfurt (Main) Hbf', 'Mainz Hbf', 'Wiesbaden Hbf']);
  assert.equal(d.stops[0].expected, '23:09');
  assert.match(d.liveNote, /not its times further along/);
  assert.match(deTrain(de, 'de:nope').error, /from a station board/);
});
test('German cause wordings translate; unknown ones stay as DB wrote them', () => {
  assert.equal(deEnglish('Signalstörung'), 'Signal failure');
  assert.equal(deEnglish('Warten auf Anschlussreisende'), 'Waiting for connecting passengers');
  assert.equal(deEnglish('Heute: 1. Klasse vorne'), 'Today: first class at the front');
  assert.equal(deEnglish('Etwas Neues'), 'Etwas Neues');
});
console.log(`\n${passed} Germany tests passed`);
