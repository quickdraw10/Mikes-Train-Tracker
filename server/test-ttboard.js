// Station boards beyond the live window: the next four hours from the timetable, clearly marked
import assert from 'node:assert/strict';
import { timetableServices, extendBoard, msOfBoardTime } from './ttboard.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
// a fixed afternoon in London (winter, so London = UTC)
const now = Date.parse('2026-12-08T14:00:00Z');
const today = '2026-12-08', tomorrow = '2026-12-09';
const tiplocs = new Map([['KNGX', { crs: 'KGX', name: 'London Kings Cross' }], ['PBRO', { crs: 'PBO', name: 'Peterborough' }], ['YORK', { crs: 'YRK', name: 'York' }], ['EDINBUR', { crs: 'EDB', name: 'Edinburgh' }], ['HFDN', { crs: null, name: 'Hatfield North' }]]);
const m = (h, mi) => h * 60 + mi;
const az = (uid, dep, hc) => ({ uid, atoc: 'GR', cat: 'XX', headcode: hc, locs: [
  { t: 'KNGX', dep, pdep: dep, plat: '3' }, { t: 'HFDN', pass: dep + 15 },
  { t: 'PBRO', arr: dep + 47, dep: dep + 48, parr: dep + 47, pdep: dep + 48 }, { t: 'YORK', arr: dep + 122, dep: dep + 124, parr: dep + 122, pdep: dep + 124 },
  { t: 'EDINBUR', arr: dep + 280, parr: dep + 280 }] });
const s1 = az('A1', m(14, 30), '1S11'), s2 = az('A2', m(16, 30), '1S15'), s3 = az('A3', m(17, 55), '1S17'), late = az('A4', m(19, 0), '1S19');
const freight = { uid: 'F1', atoc: 'ZZ', cat: 'EE', headcode: '6E00', locs: [{ t: 'KNGX', dep: m(16, 40) }, { t: 'YORK', arr: m(19, 0) }] };
const tt = { loadedAt: 1, tiplocs, byDate: new Map([[today, new Map([['A1', s1], ['A2', s2], ['A3', s3], ['A4', late], ['F1', freight]])], [tomorrow, new Map()]]) };

test('timetable rows: booked time, platform, destination, operator, calling points; no live claim', () => {
  const r = timetableServices(tt, 'KGX', 'dep', now + 120 * 60000, now + 240 * 60000);
  assert.deepEqual(r.map((x) => x.booked), ['16:30', '17:55']); // 14:30 is before the window, 19:00 after it; freight left out
  const t = r[0];
  assert.equal(t.timetable, true); assert.equal(t.expected, null); assert.equal(t.delay, null);
  assert.equal(t.place, 'Edinburgh'); assert.equal(t.platform, '3'); assert.equal(t.headcode, '1S15'); assert.equal(t.id, `sch:A2:${today}`);
  assert.deepEqual(t.calls.map((c) => `${c.name} ${c.time}`), ['Peterborough 17:17', 'York 18:32', 'Edinburgh 21:10']); // passing points left out
});

test('arrivals: from where, at the arrival time', () => {
  const r = timetableServices(tt, 'YRK', 'arr', now + 120 * 60000, now + 240 * 60000);
  assert.deepEqual(r.map((x) => `${x.booked} ${x.place}`), ['16:32 London Kings Cross']); // the 16:30 reaches York at 18:32, past the window
});

test('the live board is extended only past what it covers, without repeating its trains', () => {
  const live = { mode: 'live', window: 110, services: [{ id: 'x', uid: 'A1', booked: '14:30', expected: '14:33' }, { id: 'y', uid: 'A2', booked: '16:30', expected: 'On time' }] };
  const b = extendBoard(live, tt, 'KGX', 'dep', now);
  assert.deepEqual(b.services.map((s) => s.booked), ['14:30', '16:30', '17:55']);
  assert.equal(b.services[1].expected, 'On time'); // the live row is kept as it is
  assert.equal(b.timetableFrom, '17:55');
});

test('a full live board (hit its row limit) is extended from its last train, not from its window', () => {
  const live = { mode: 'live', window: 110, full: true, services: [{ id: 'x', uid: 'A1', booked: '14:30' }] };
  assert.deepEqual(extendBoard(live, tt, 'KGX', 'dep', now).services.map((s) => s.booked), ['14:30', '16:30', '17:55']);
});

test('errors and empty timetables pass through untouched', () => {
  assert.deepEqual(extendBoard({ error: 'x' }, tt, 'KGX', 'dep', now), { error: 'x' });
  assert.equal(extendBoard({ services: [], window: 110 }, { loadedAt: 0 }, 'KGX', 'dep', now).services.length, 0);
});

test('across midnight: tomorrow\'s early trains count', () => {
  const t23 = Date.parse('2026-12-08T23:00:00Z');
  const early = az('E1', m(0, 40), '1S01');
  const tt2 = { ...tt, loadedAt: 2, byDate: new Map([[today, new Map()], [tomorrow, new Map([['E1', early]])]]) };
  const r = timetableServices(tt2, 'KGX', 'dep', t23, t23 + 240 * 60000);
  assert.deepEqual(r.map((x) => x.booked), ['00:40']);
  assert.equal(r[0].id, `sch:E1:${tomorrow}`);
});

test('board times read back to the right moment', () => {
  assert.equal(msOfBoardTime('16:30', now), now + 150 * 60000);
  assert.equal(msOfBoardTime('13:50', now), now - 10 * 60000);
});

console.log(`\n${passed} timetable board tests passed`);
