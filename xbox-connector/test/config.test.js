'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const test = require('node:test');

const { configFromEnv, normalizePort, packagePrefixesFromEnv } = require('../lib/config');
const { tempDir } = require('./helpers');

const TOKEN = 'config-test-token-0123456789abcdef0123456789';

function env(extra) {
  return Object.assign({ XBOX_CONNECTOR_TOKEN: TOKEN }, extra || {});
}

test('config defaults to loopback and read-only operation', function () {
  const config = configFromEnv(env());
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8194);
  assert.equal(config.wdp.port, 11443);
  assert.equal(config.allowWrites, false);
  assert.deepEqual(config.packagePrefixes, []);
  assert.equal(config.allowedRoot, '');
});

test('config rejects weak tokens, public listeners and invalid ports', function () {
  assert.throws(function () { configFromEnv({}); }, /XBOX_CONNECTOR_TOKEN/);
  assert.throws(function () { configFromEnv(env({ XBOX_CONNECTOR_TOKEN: 'short' })); }, /XBOX_CONNECTOR_TOKEN/);
  assert.throws(function () { configFromEnv(env({ XBOX_CONNECTOR_HOST: '0.0.0.0' })); }, /XBOX_CONNECTOR_HOST/);
  assert.throws(function () { configFromEnv(env({ XBOX_CONNECTOR_PORT: '0' })); }, /XBOX_CONNECTOR_PORT/);
  assert.throws(function () { configFromEnv(env({ XBOX_PORT: '70000' })); }, /XBOX_PORT/);
  assert.throws(function () { normalizePort('abc', 1, 'TEST_PORT'); }, /TEST_PORT/);
});

test('write configuration fails closed without package prefixes', function (t) {
  assert.throws(function () {
    configFromEnv(env({ XBOX_CONNECTOR_ALLOW_WRITES: '1' }));
  }, /Paket-Prefix/);
  const dir = tempDir(t);
  const config = configFromEnv(env({
    XBOX_CONNECTOR_ALLOW_WRITES: '1',
    XBOX_CONNECTOR_PACKAGE_PREFIXES: 'Contoso.App, Fabrikam.App',
    XBOX_CONNECTOR_ALLOWED_ROOT: dir
  }));
  assert.equal(config.allowWrites, true);
  assert.deepEqual(config.packagePrefixes, ['Contoso.App', 'Fabrikam.App']);
  assert.equal(config.allowedRoot, path.resolve(dir));
});

test('config rejects URL-shaped Xbox hosts and excessive prefix lists', function () {
  assert.throws(function () {
    configFromEnv(env({ XBOX_HOST: 'https://xbox.invalid' }));
  }, /XBOX_HOST/);
  assert.throws(function () {
    packagePrefixesFromEnv(Array.from({ length: 33 }, function (_, index) { return 'App' + index; }).join(','));
  }, /PACKAGE_PREFIXES/);
});

test('config loads an explicit CA without disabling TLS verification', function (t) {
  const dir = tempDir(t);
  const caFile = path.join(dir, 'ca.pem');
  fs.writeFileSync(caFile, 'test-ca');
  const config = configFromEnv(env({ XBOX_CA_FILE: caFile, XBOX_TLS_SERVERNAME: 'xbox.invalid' }));
  assert.equal(config.wdp.ca.toString(), 'test-ca');
  assert.equal(config.wdp.servername, 'xbox.invalid');
});
