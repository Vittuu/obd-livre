// Tests for tests/virtual-clock.js: the clock other test files rely on to make timer order
// deterministic. If these rules break, those files would pass or fail for the wrong reasons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useVirtualClock } from './virtual-clock.js';

useVirtualClock();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('timers fire in deadline order, ties in creation order; 0 and bad delays count as 1 ms', async () => {
  const order = [];
  const start = Date.now();
  setTimeout(() => order.push(['c', Date.now() - start]), 30);
  setTimeout(() => order.push(['a', Date.now() - start]), 10);
  setTimeout(() => order.push(['b', Date.now() - start]), 10);
  setTimeout(() => order.push(['zero', Date.now() - start]), 0);
  setTimeout(() => order.push(['nan', Date.now() - start]), Number.NaN);
  await sleep(31);
  assert.deepEqual(order, [['zero', 1], ['nan', 1], ['a', 10], ['b', 10], ['c', 30]]);
});

test('promise work started by one timer settles before the next timer fires (like Node)', async () => {
  const seen = [];
  setTimeout(async () => {
    await null;
    await null;
    seen.push('chain of the first timer done');
  }, 5);
  setTimeout(() => seen.push('second timer'), 5);
  await sleep(6);
  assert.deepEqual(seen, ['chain of the first timer done', 'second timer']);
});

test('clearTimeout cancels; arguments are passed; refresh() restarts the delay', async () => {
  const seen = [];
  const t = setTimeout(() => seen.push('cancelled'), 5);
  clearTimeout(t);
  setTimeout((x, y) => seen.push(x + y), 5, 'a', 'b');
  const r = setTimeout(() => seen.push(`refreshed at ${Date.now() - start}`), 10);
  const start = Date.now();
  await sleep(8);
  r.refresh();
  await sleep(20);
  assert.deepEqual(seen, ['ab', 'refreshed at 18']);
});

test('long waits cost no real time; Date follows the virtual clock', async () => {
  const realStart = performance.now();
  const before = Date.now();
  await sleep(60_000);
  assert.equal(Date.now() - before, 60_000);
  assert.equal(new Date().getTime(), Date.now());
  assert.ok(performance.now() - realStart < 5_000, 'a minute of virtual time is not waited for');
});
