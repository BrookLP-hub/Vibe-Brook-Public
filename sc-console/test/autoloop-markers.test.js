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

test('Fix 89 digest markers cover the complete SetupDi call chain', function () {
  const sets = start.fix89MarkerSets;
  assert.ok(Array.isArray(sets));
  const setupdi = sets.find(function (entry) { return entry[0] === 'fix89-setupdi'; });
  assert.ok(setupdi);
  assert.ok(setupdi[2] >= 64);
  const lines = [
    'fix89: SetupDiGetClassDevsW.entry tid=4816 seq=1 cls_guid=248fb154050 enumerator=0 hwnd_parent=0 flags=12 err=0',
    'fix89: SetupDiGetClassDevsW.return tid=4816 seq=1 result=53440001 err=0',
    'fix89: SetupDiEnumDeviceInfo.entry tid=4816 seq=1 dev_info=53440001 index=0 data_out=c1c4ffeb90 cb_size=28 err=0',
    'fix89: SetupDiEnumDeviceInfo.return tid=4816 seq=1 dev_info=53440001 index=0 data_out=c1c4ffeb90 cb_size=28 result=0 err=6',
    'fix89: SetupDiDestroyDeviceInfoList.entry tid=4816 seq=1 dev_info=53440001 err=0',
    'fix89: SetupDiDestroyDeviceInfoList.return tid=4816 seq=1 dev_info=53440001 result=1 err=0'
  ];
  for (const line of lines) assert.ok(setupdi[1].test(line), line);
  assert.equal(setupdi[1].test('fix88: SetEvent.return tid=4816 value=25b0002e4 seq=1'), false);
  assert.equal(setupdi[1].test('fix89: SetupDiEnumDeviceInterfaces.entry tid=4816 seq=1'), false);
});
