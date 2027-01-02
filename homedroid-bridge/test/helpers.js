'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createApplication } = require('../src/server');
const { createFilesModule } = require('../src/modules/files');
const { createRegistry } = require('../src/registry');

const TOKEN = 'homedroid-bridge-test-token-0123456789abcdef';

function rpc(method, params, id) {
  return { jsonrpc: '2.0', id: id === undefined ? 1 : id, method, params: params || {} };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function post(port, payload, token, extraHeaders) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: Object.assign({
        Authorization: 'Bearer ' + (token === undefined ? TOKEN : token),
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body))
      }, extraHeaders || {})
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (err) { return reject(err); }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function callTool(port, name, args) {
  const response = await post(port, rpc('tools/call', { name, arguments: args || {} }));
  assert.equal(response.status, 200);
  assert.equal(response.data.result.isError, false, JSON.stringify(response.data));
  return JSON.parse(response.data.result.content[0].text);
}

async function serverFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homedroid-bridge-http-'));
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  const config = {
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    roots: { artifacts: root },
    maxFileBytes: 16777216,
    chunkBytes: 131072,
    textBytes: 262144,
    auditPath: path.join(dir, 'audit.jsonl')
  };
  const application = createApplication(config);
  const port = await listen(application.server);
  t.after(async () => {
    await close(application.server);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, root, config, port, baseUrl: 'http://127.0.0.1:' + port, auditPath: config.auditPath };
}

function moduleFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homedroid-bridge-files-'));
  const root = path.join(dir, 'root');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  const config = {
    token: TOKEN,
    roots: { artifacts: root },
    maxFileBytes: 16777216,
    chunkBytes: 131072,
    textBytes: 262144
  };
  const registry = createRegistry([createFilesModule()]);
  const context = { config, registry };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, root, outside, config, registry, context };
}

module.exports = { TOKEN, rpc, post, callTool, serverFixture, moduleFixture, listen, close };
