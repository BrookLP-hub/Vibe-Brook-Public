'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fromEnv, rootsFromEnv } = require('../src/config');
const { mcpUrl } = require('../src/client');
const { safeEqual } = require('../src/security');
const { createRegistry } = require('../src/registry');
const { TOKEN } = require('./helpers');

test('config requires strong auth, loopback and explicit absolute roots', () => {
  const config = fromEnv({
    HOMEDROID_BRIDGE_TOKEN: TOKEN,
    HOMEDROID_BRIDGE_ROOTS: '{"artifacts":"/storage/emulated/0/XboxLogs/dw1"}'
  });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8194);
  assert.equal(config.chunkBytes, 131072);
  assert.equal(config.roots.artifacts, '/storage/emulated/0/XboxLogs/dw1');
  assert.throws(() => fromEnv({}), /TOKEN/);
  assert.throws(() => fromEnv({ HOMEDROID_BRIDGE_TOKEN: 'short' }), /TOKEN/);
  assert.throws(() => fromEnv({ HOMEDROID_BRIDGE_TOKEN: TOKEN, HOMEDROID_BRIDGE_HOST: '0.0.0.0' }), /HOST/);
  assert.throws(() => fromEnv({ HOMEDROID_BRIDGE_TOKEN: TOKEN, HOMEDROID_BRIDGE_CHUNK_BYTES: '131073' }), /CHUNK_BYTES/);
  assert.throws(() => rootsFromEnv({ HOMEDROID_BRIDGE_ROOTS: '{bad' }), /JSON object/);
  assert.throws(() => rootsFromEnv({ HOMEDROID_BRIDGE_ROOTS: '{"Bad":"/tmp"}' }), /root name/);
  assert.throws(() => rootsFromEnv({ HOMEDROID_BRIDGE_ROOTS: '{"artifacts":"relative"}' }), /absolute path/);
});

test('token comparison and client transport reject insecure alternatives', () => {
  assert.equal(safeEqual(TOKEN, TOKEN), true);
  assert.equal(safeEqual(TOKEN + 'x', TOKEN), false);
  assert.equal(safeEqual('', TOKEN), false);
  assert.equal(mcpUrl('http://127.0.0.1:8194').pathname, '/mcp');
  assert.equal(mcpUrl('https://bridge.example.test').protocol, 'https:');
  assert.throws(() => mcpUrl('http://bridge.example.test'), /HTTPS/);
  assert.throws(() => mcpUrl('https://user:pass@bridge.example.test'), /credentials/);
  assert.throws(() => mcpUrl('https://bridge.example.test/?token=' + TOKEN), /query/);
});

test('registry rejects duplicate capability names', () => {
  const module = { name: 'duplicate', tools: [{ name: 'same', handler: async () => ({}) }] };
  assert.throws(() => createRegistry([module, module]), /Duplicate tool/);
});

test('proxy hosts and origins require explicit validated allowlists', () => {
  const config = fromEnv({
    HOMEDROID_BRIDGE_TOKEN: TOKEN,
    HOMEDROID_BRIDGE_ALLOWED_HOSTS: '["127.0.0.1","bridge.example.test"]',
    HOMEDROID_BRIDGE_ALLOWED_ORIGINS: '["https://bridge.example.test"]'
  });
  assert.deepEqual(config.allowedHosts[1], { hostname: 'bridge.example.test', port: '' });
  assert.deepEqual(config.allowedOrigins, ['https://bridge.example.test']);
  assert.throws(() => fromEnv({
    HOMEDROID_BRIDGE_TOKEN: TOKEN,
    HOMEDROID_BRIDGE_ALLOWED_ORIGINS: '["http://bridge.example.test"]'
  }), /HTTPS/);
  assert.throws(() => fromEnv({
    HOMEDROID_BRIDGE_TOKEN: TOKEN,
    HOMEDROID_BRIDGE_ALLOWED_HOSTS: '["*.example.test"]'
  }), /host allowance/);
});
