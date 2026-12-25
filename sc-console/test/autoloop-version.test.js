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

test('latest Tiramisu package wins regardless of console list order', function () {
  const oldApp = {
    fullName: 'Xan.Tiramisu_0.2.54.62_x64__x81jywntpvgne',
    familyName: 'Xan.Tiramisu_x81jywntpvgne'
  };
  const newApp = {
    fullName: 'Xan.Tiramisu_0.2.54.63_x64__x81jywntpvgne',
    familyName: 'Xan.Tiramisu_x81jywntpvgne'
  };
  assert.equal(autoloop.selectTiramisuApp([oldApp, newApp]), newApp);
  assert.equal(autoloop.selectTiramisuApp([newApp, oldApp]), newApp);
  assert.equal(autoloop.selectTiramisuApp([oldApp]), oldApp);
  assert.equal(autoloop.selectTiramisuApp([]), null);
  assert.equal(autoloop.selectTiramisuApp([{ fullName: 'Contoso.Other_1.0.0.0_x64__abc' }]), null);
});
