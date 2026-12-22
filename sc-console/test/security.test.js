'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const security = require('../security');

function request(token, remoteAddress) {
  return {
    headers: token ? { authorization: 'Bearer ' + token } : {},
    socket: { remoteAddress: remoteAddress || '127.0.0.1' }
  };
}

test('default bind is loopback with a token', function () {
  const config = security.fromEnv({ SC_API_TOKEN: 'secret' });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.token, 'secret');
  assert.equal(config.allowLoopbackNoAuth, false);
});

test('missing token fails closed', function () {
  assert.throws(function () { security.fromEnv({}); }, /SC_API_TOKEN fehlt/);
});

test('loopback no-auth requires the explicit exception and a loopback peer', function () {
  const config = security.fromEnv({ SC_ALLOW_LOOPBACK_NO_AUTH: '1' });
  assert.equal(config.allowLoopbackNoAuth, true);
  assert.equal(security.isAuthorized(request('', '127.0.0.1'), config), true);
  assert.equal(security.isAuthorized(request('', '192.0.2.10'), config), false);
  assert.equal(security.fromEnv({ SC_ALLOW_LOOPBACK_NO_AUTH: '0', SC_API_TOKEN: 'x' }).allowLoopbackNoAuth, false);
});

test('remote bind needs explicit host and token', function () {
  assert.throws(function () { security.fromEnv({ SC_HOST: '0.0.0.0' }); });
  const config = security.fromEnv({ SC_HOST: '0.0.0.0', SC_API_TOKEN: 'secret' });
  assert.equal(config.host, '0.0.0.0');
  assert.equal(security.isAuthorized(request('secret', '192.0.2.10'), config), true);
});

test('bearer token comparison accepts only the configured token', function () {
  const config = security.fromEnv({ SC_API_TOKEN: 'long-secret' });
  assert.equal(security.isAuthorized(request('long-secret'), config), true);
  assert.equal(security.isAuthorized(request('wrong'), config), false);
  assert.equal(security.isAuthorized(request(''), config), false);
});

test('safe comparison handles different lengths and empty input', function () {
  assert.equal(security.safeEqual('a', 'a'), true);
  assert.equal(security.safeEqual('a', 'longer'), false);
  assert.equal(security.safeEqual('', 'not-empty'), false);
});
