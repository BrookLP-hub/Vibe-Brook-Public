'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const start = require('../autoloop.js');

test('Fix 88 digest markers cover direct returns and SDL input sync', function () {
  const sets = start.fix88MarkerSets;
  assert.ok(Array.isArray(sets));
  const direct = sets.find(function (entry) { return entry[0] === 'fix88-direct'; });
  assert.ok(direct);
  assert.ok(direct[2] >= 32);
  const directLines = [
    'fix88: SetEvent.entry tid=1048 value=25b0002e4 seq=1',
    'fix88: SetEvent.return tid=1048 value=25b0002e4 seq=1',
    'fix88: CoCreateInstance.entry tid=1048 value=0 seq=1',
    'fix88: CoCreateInstance.return tid=1048 value=0 seq=1',
    'fix88: DirectInput8ComFactory.entry tid=1048 value=0 seq=1',
    'fix88: DirectInput8ComFactory.return tid=1048 value=0 seq=1',
    'fix88: DirectInput8Create.entry tid=1048 value=0 seq=1',
    'fix88: DirectInput8Create.return tid=1048 value=0 seq=1'
  ];
  for (const line of directLines) assert.ok(direct[1].test(line), line);
  assert.equal(direct[1].test('gap: trace #1 tid=1048 SetEvent x1'), false);

  const sync = sets.find(function (entry) { return entry[0] === 'sdl-input-sync'; });
  assert.ok(sync);
  const syncLines = [
    '[tid=1048] sync: SetEvent handle=25b0002e4 tid=1048 sets=1',
    '[tid=1048] ole: CoCreateInstance -> personality 0',
    '[tid=1048] dinput8: CoCreateInstance(CLSID_DirectInput8) -> E_NOINTERFACE'
  ];
  for (const line of syncLines) assert.ok(sync[1].test(line), line);
});
