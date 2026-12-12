// Switzerland (OJP 2.0): stations, boards, journeys — samples shaped like the real replies
import assert from 'node:assert/strict';
import { createSwitzerland, loadBundledSwiss, setStations, stationsFromServicePoints, boardFromOjp, detailFromOjp, xText, chId } from './ch.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const ch = createSwitzerland();

test('bundled main stations load with CH + number codes', () => {
  assert.ok(loadBundledSwiss(ch) > 300);
  assert.match(ch.stations.get('CH8507000').name, /^Bern/);
  assert.equal(ch.stations.get('CH8503000').name, 'Zürich HB');
  for (const c of ch.stations.keys()) assert.ok(c.length > 3, c);
});
test('official list: trains only, in Switzerland, with a location', () => {
  const csv = '﻿number;designationOfficial;meansOfTransport;isoCountryCode;wgs84East;wgs84North\n' +
    '8507000;Bern;TRAIN;CH;7.43913;46.94883\n8576510;Grindelwald, Bahnhof;BUS;CH;8.03;46.62\n' +
    '8501689;Zermatt;TRAIN|BUS;CH;7.74;46.02\n8500010;"Basel SBB";TRAIN;CH;7.589;47.547\n8000105;Frankfurt;TRAIN;DE;8.66;50.1\n8509999;No place;TRAIN;CH;;';
  const l = stationsFromServicePoints(csv);
  assert.deepEqual(l.map((x) => x[1]), ['Bern', 'Zermatt', 'Basel SBB']);
  setStations(ch, l, 'official');
  assert.equal(ch.stations.get('CH8507000').name, 'Bern');
  assert.throws(() => stationsFromServicePoints('a;b\n1;2'), /unexpected columns/);
});
test('xml text: English preferred, entities decoded', () => {
  assert.equal(xText('<Name><Text xml:lang="de">Zug</Text><Text xml:lang="en">Train</Text></Name>', 'Name'), 'Train');
  assert.equal(xText('<X><Text xml:lang="de">Gen&#232;ve &amp; Co</Text></X>', 'X'), 'Genève & Co');
});

const call = (ref, name, quay, arr, dep, extra = '') => `<CallAtStop><siri:StopPointRef>${ref}</siri:StopPointRef><StopPointName><Text xml:lang="de">${name}</Text></StopPointName><PlannedQuay><Text xml:lang="de">${quay}</Text></PlannedQuay>${extra}` +
  (arr ? `<ServiceArrival><TimetabledTime>${arr[0]}</TimetabledTime>${arr[1] ? `<EstimatedTime>${arr[1]}</EstimatedTime>` : ''}</ServiceArrival>` : '') +
  (dep ? `<ServiceDeparture><TimetabledTime>${dep[0]}</TimetabledTime>${dep[1] ? `<EstimatedTime>${dep[1]}</EstimatedTime>` : ''}</ServiceDeparture>` : '') + '<Order>1</Order></CallAtStop>';
const service = (ref, num, mode, cat, pub, from, to, extra = '') => `<Service><OperatingDayRef>2026-12-12</OperatingDayRef><JourneyRef>${ref}</JourneyRef><PublicCode>${pub}</PublicCode><Mode><PtMode>${mode}</PtMode>${mode === 'bus' ? '<siri:BusSubmode>railReplacementBus</siri:BusSubmode>' : ''}</Mode><ProductCategory><Name><Text xml:lang="de">x</Text></Name><ShortName><Text xml:lang="de">${cat}</Text></ShortName></ProductCategory><PublishedServiceName><Text xml:lang="de">${pub}</Text></PublishedServiceName><TrainNumber>${num}</TrainNumber><OriginText><Text xml:lang="de">${from}</Text></OriginText><siri:OperatorRef>ojp:11</siri:OperatorRef><DestinationText><Text xml:lang="de">${to}</Text></DestinationText>${extra}</Service>`;
const T = (h, m, s = 0) => `2026-12-12T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}Z`;
const result = (here, onward, svc) => `<StopEventResult><Id>x</Id><StopEvent><ThisCall>${here}</ThisCall>${onward.map((o) => `<OnwardCall>${o}</OnwardCall>`).join('')}${svc}</StopEvent></StopEventResult>`;
const reply = `<?xml version="1.0"?><OJP><OJPResponse><siri:ServiceDelivery><OJPStopEventDelivery><StopEventResponseContext><Situations><PtSituation><siri:SituationNumber>s1</siri:SituationNumber><siri:Summary xml:lang="de">Bauarbeiten</siri:Summary><siri:Summary xml:lang="en">Construction work between Olten and Aarau</siri:Summary></PtSituation></Situations></StopEventResponseContext>` +
  result(call('ch:1:sloid:7000:4:8', 'Bern', '8', null, [T(12, 0), T(12, 0, 36)]), [call('a', 'Olten', '7', [T(12, 27), T(12, 27)], [T(12, 32)]), call('b', 'Zürich HB', '34', [T(13, 3)], null)], service('ch:1:sjyid:100001:749-001', '749', 'rail', 'IR', 'IR15', 'Genève-Aéroport', 'Zürich HB', '<SituationFullRefs><SituationFullRef><siri:SituationNumber>s1</siri:SituationNumber></SituationFullRef></SituationFullRefs>')) +
  result(call('c', 'Bern', '5', null, [T(12, 5), T(12, 9, 10)]), [], service('ch:1:sjyid:2', '1234', 'rail', 'S', 'S1', 'Fribourg', 'Thun')) +
  result(call('d', 'Bern', '3', null, [T(12, 10)]), [], service('ch:1:sjyid:3', '55', 'rail', 'RE', 'RE', 'Bern', 'Biel', '<Cancelled>true</Cancelled>')) +
  result(call('e', 'Bern', '12', null, [T(12, 12)]), [], service('ch:1:sjyid:4', '9', 'rail', 'R', 'R7', 'Bern', 'Langnau')) +
  result(call('f', 'Bern', 'B', null, [T(12, 15), T(12, 15)]), [], service('ch:1:sjyid:5', '', 'bus', 'EV', 'EV', 'Bern', 'Burgdorf')) +
  result(call('g', 'Bern', 'K', null, [T(12, 20), T(12, 20)]), [], service('ch:1:sjyid:6', '', 'tram', 'T', '9', 'Wabern', 'Wankdorf')) +
  '</OJPStopEventDelivery></siri:ServiceDelivery></OJPResponse></OJP>';

test('board: times, platforms, live and not-live, cancelled, replacement bus, no trams', () => {
  const b = boardFromOjp(ch, 'CH8507000', 'dep', [reply]);
  assert.equal(b.name, 'Bern');
  assert.equal(b.services.length, 5);
  const [ir, s1, re, r7, bus] = b.services;
  assert.equal(ir.headcode, 'IR15');
  assert.equal(ir.booked, '13:00');
  assert.equal(ir.expected, 'On time'); // 36 seconds late counts as on time in Switzerland
  assert.equal(ir.platform, '8');
  assert.equal(ir.place, 'Zürich HB');
  assert.deepEqual(ir.calls.map((c) => c.name), ['Olten', 'Zürich HB']);
  assert.equal(ir.reason, 'Construction work between Olten and Aarau');
  assert.equal(ir.id, chId('2026-12-12', 'ch:1:sjyid:100001:749-001'));
  assert.equal(s1.headcode, 'S1');
  assert.equal(s1.delay, 4);
  assert.equal(s1.expected, '13:09');
  assert.equal(re.cancelled, true);
  assert.equal(re.expected, 'Cancelled');
  assert.equal(r7.noLive, true); // no live time: never "On time"
  assert.equal(r7.expected, null);
  assert.equal(bus.bus, true);
  assert.deepEqual(b.messages, ['Construction work between Olten and Aarau']);
});

const trip = `<OJP><OJPTripInfoDelivery><TripInfoResult>` +
  `<PreviousCall><siri:StopPointRef>x</siri:StopPointRef><StopPointName><Text xml:lang="de">Genève-Aéroport</Text></StopPointName><PlannedQuay><Text>2</Text></PlannedQuay><ServiceDeparture><TimetabledTime>${T(10, 30)}</TimetabledTime><EstimatedTime>${T(10, 32, 10)}</EstimatedTime></ServiceDeparture><Order>1</Order></PreviousCall>` +
  `<PreviousCall><siri:StopPointRef>y</siri:StopPointRef><StopPointName><Text xml:lang="de">Bern</Text></StopPointName><PlannedQuay><Text>8</Text></PlannedQuay><EstimatedQuay><Text>9</Text></EstimatedQuay><ServiceArrival><TimetabledTime>${T(11, 56)}</TimetabledTime><EstimatedTime>${T(11, 58)}</EstimatedTime></ServiceArrival><ServiceDeparture><TimetabledTime>${T(12, 0)}</TimetabledTime><EstimatedTime>${T(12, 1)}</EstimatedTime></ServiceDeparture><Order>2</Order></PreviousCall>` +
  `<OnwardCall><siri:StopPointRef>z</siri:StopPointRef><StopPointName><Text xml:lang="de">Olten</Text></StopPointName><ServiceArrival><TimetabledTime>${T(12, 27)}</TimetabledTime><EstimatedTime>${T(12, 29)}</EstimatedTime></ServiceArrival><Order>3</Order></OnwardCall>` +
  `<OnwardCall><siri:StopPointRef>w</siri:StopPointRef><StopPointName><Text xml:lang="de">Zürich HB</Text></StopPointName><ServiceArrival><TimetabledTime>${T(13, 3)}</TimetabledTime></ServiceArrival><Order>4</Order></OnwardCall>` +
  service('ch:1:sjyid:100001:749-001', '749', 'rail', 'IR', 'IR15', 'Genève-Aéroport', 'Zürich HB') + '</TripInfoResult></OJPTripInfoDelivery></OJP>';

test('train page: every stop, been-there times as actual, forecast ahead, platform change, no invented times', () => {
  const id = chId('2026-12-12', 'ch:1:sjyid:100001:749-001');
  const d = detailFromOjp(ch, id, trip);
  assert.equal(d.code, 'IR15 (train 749)');
  assert.equal(d.stops.length, 4);
  assert.equal(d.origin, 'Genève-Aéroport');
  assert.equal(d.dest, 'Zürich HB');
  const [g, bern, olten, zh] = d.stops;
  assert.equal(g.state, 'passed');
  assert.equal(g.late, 2);
  assert.equal(bern.platform, '9');
  assert.equal(bern.actual, '12:58');
  assert.equal(bern.depActual, '13:01');
  assert.equal(bern.crs, 'CH8507000');
  assert.equal(olten.state, 'due');
  assert.equal(olten.expected, '13:29');
  assert.equal(olten.actual, null);
  assert.equal(zh.expected, null);
  assert.equal(zh.noLive, true);
  assert.equal(d.last.name, 'Bern');
  assert.equal(d.next.name, 'Olten');
  assert.equal(detailFromOjp(ch, id, '<OJP></OJP>'), null);
});

console.log(`\nSwitzerland: ${passed} passed`);
