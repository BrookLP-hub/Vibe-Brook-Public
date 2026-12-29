'use strict';

const test = require('node:test');
const assert = require('node:assert');
const createXboxLock = require('../xbox-lock');

function nextTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

test('Xbox-Lock erlaubt nur einen Besitzer', async () => {
  const lock = createXboxLock();
  const releaseA = await lock.acquire('a');
  let acquiredB = false;
  const pendingB = lock.acquire('b').then(release => {
    acquiredB = true;
    return release;
  });

  await nextTurn();
  assert.strictEqual(acquiredB, false);
  assert.deepStrictEqual(lock.status(), { owner: 'a', queued: ['b'] });

  releaseA();
  const releaseB = await pendingB;
  assert.strictEqual(acquiredB, true);
  assert.deepStrictEqual(lock.status(), { owner: 'b', queued: [] });
  releaseB();
  assert.deepStrictEqual(lock.status(), { owner: null, queued: [] });
});

test('Xbox-Lock bedient Wartende in FIFO-Reihenfolge', async () => {
  const lock = createXboxLock();
  const events = [];
  const releaseA = await lock.acquire('a');
  const pendingB = lock.acquire('b').then(release => {
    events.push('b');
    return release;
  });
  const pendingC = lock.acquire('c').then(release => {
    events.push('c');
    return release;
  });

  releaseA();
  const releaseB = await pendingB;
  assert.deepStrictEqual(events, ['b']);
  assert.deepStrictEqual(lock.status(), { owner: 'b', queued: ['c'] });

  releaseB();
  const releaseC = await pendingC;
  assert.deepStrictEqual(events, ['b', 'c']);
  assert.deepStrictEqual(lock.status(), { owner: 'c', queued: [] });
  releaseC();
});

test('Xbox-Lock Release ist idempotent', async () => {
  const lock = createXboxLock();
  const releaseA = await lock.acquire('a');
  const pendingB = lock.acquire('b');
  releaseA();
  releaseA();
  const releaseB = await pendingB;
  assert.deepStrictEqual(lock.status(), { owner: 'b', queued: [] });
  releaseB();
  releaseB();
  assert.deepStrictEqual(lock.status(), { owner: null, queued: [] });
});
