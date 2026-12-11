// The Network Rail feeds watchdog: reconnects when the feeds go quiet (they never should for long)
import assert from 'node:assert/strict';
process.env.NR_HOST = '127.0.0.1'; process.env.NR_PORT = '1'; // nothing there: no real connection
const { connectFeeds } = await import('./feeds.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
let clock = 1_000_000;
const logs = [];
const ctl = connectFeeds({ user: 'x', pass: 'y', onMessage: () => {}, log: (...a) => logs.push(a.join(' ')), now: () => clock, checkEvery: 1e9 });

test('all quiet for 4 minutes: leave it be', () => {
  clock += 4 * 60000; ctl.check();
  assert.equal(ctl.status.restarts, 0);
});
test('nothing for over 5 minutes: reconnect from scratch, and say why', () => {
  clock += 2 * 60000; ctl.check();
  assert.equal(ctl.status.restarts, 1);
  assert.match(ctl.status.lastReason, /nothing from Network Rail for 6 min/);
  assert.ok(logs.some((l) => /reconnecting from scratch/.test(l)));
});
test('only one restart at a time, however often it checks', () => {
  ctl.check(); ctl.check();
  assert.equal(ctl.status.restarts, 1);
});
ctl.stop();
console.log(`\n${passed} feeds watchdog tests passed`);
process.exit(0);
