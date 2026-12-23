'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const autoloop = require('../autoloop.js');

test('console version replaces stale installed version without an installation', function () {
  const state = { installedVersion: '0.2.54.58' };
  assert.equal(autoloop.syncInstalledVersion(state, '0.2.54.62'), true);
  assert.equal(state.installedVersion, '0.2.54.62');
  assert.equal(autoloop.syncInstalledVersion(state, '0.2.54.62'), false);
  assert.equal(autoloop.syncInstalledVersion(state, ''), false);
  assert.equal(state.installedVersion, '0.2.54.62');

  const empty = {};
  assert.equal(autoloop.syncInstalledVersion(empty, '0.2.54.60'), true);
  assert.equal(empty.installedVersion, '0.2.54.60');
});
