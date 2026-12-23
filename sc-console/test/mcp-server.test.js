'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const mcp = require('../mcp-server');

const MCP_TOKEN = 'mcp-test-token-0123456789abcdef0123456789';
const CONSOLE_TOKEN = 'console-test-token-0123456789abcdef0123456789';

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () { resolve(server.address().port); });
  });
}

function close(server) {
  return new Promise(function (resolve) { server.close(function () { resolve(); }); });
}

function rpc(method, params, id) {
  return { jsonrpc: '2.0', id: id === undefined ? 1 : id, method: method, params: params || {} };
}

function post(port, payload, token) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': String(Buffer.byteLength(body))
  };
  if (token) headers.Authorization = 'Bearer ' + token;
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: '127.0.0.1', port: port, path: '/mcp', method: 'POST', headers: headers }, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (err) { return reject(err); }
        resolve({ status: res.statusCode, headers: res.headers, data: data });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function fixture(t, upstreamHandler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-test-'));
  const requests = [];
  const upstream = http.createServer(function (req, res) {
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization || '' });
    upstreamHandler(req, res);
  });
  const upstreamPort = await listen(upstream);
  const config = {
    token: MCP_TOKEN,
    host: '127.0.0.1',
    port: 0,
    consolePort: upstreamPort,
    consoleToken: CONSOLE_TOKEN,
    auditPath: path.join(dir, 'mcp-audit.jsonl'),
    timeoutMs: 1000
  };
  const server = mcp.createMcpServer(config);
  const port = await listen(server);
  t.after(async function () {
    await close(server);
    await close(upstream);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { port: port, requests: requests, auditPath: config.auditPath };
}

function jsonResponse(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) });
  res.end(body);
}

test('config requires a strong token and loopback-only listeners', function () {
  const config = mcp.configFromEnv({ SC_MCP_TOKEN: MCP_TOKEN });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8193);
  assert.equal(config.consolePort, 8192);
  assert.throws(function () { mcp.configFromEnv({}); }, /SC_MCP_TOKEN/);
  assert.throws(function () { mcp.configFromEnv({ SC_MCP_TOKEN: 'short' }); }, /SC_MCP_TOKEN/);
  assert.throws(function () { mcp.configFromEnv({ SC_MCP_TOKEN: MCP_TOKEN, SC_MCP_HOST: '0.0.0.0' }); }, /SC_MCP_HOST/);
  assert.throws(function () { mcp.configFromEnv({ SC_MCP_TOKEN: MCP_TOKEN, SC_MCP_PORT: '0' }); }, /SC_MCP_PORT/);
  assert.throws(function () { mcp.configFromEnv({ SC_MCP_TOKEN: MCP_TOKEN, SC_CONSOLE_PORT: '0' }); }, /SC_CONSOLE_PORT/);
  assert.throws(function () { mcp.configFromEnv({ SC_MCP_TOKEN: MCP_TOKEN, SC_CONSOLE_PORT: '70000' }); }, /SC_CONSOLE_PORT/);
  assert.equal(mcp.tokenMatches(MCP_TOKEN, MCP_TOKEN), true);
  assert.equal(mcp.tokenMatches(MCP_TOKEN + 'x', MCP_TOKEN), false);
  assert.equal(mcp.tokenMatches('', MCP_TOKEN), false);
});

test('MCP discovers and runs exactly one authenticated autoloop tool', async function (t) {
  const f = await fixture(t, function (req, res) {
    jsonResponse(res, 200, { ok: true, message: 'Runde gestartet' });
  });
  const denied = await post(f.port, rpc('tools/list'), '');
  assert.equal(denied.status, 401);
  assert.match(denied.headers['www-authenticate'], /Bearer/);
  assert.equal(f.requests.length, 0);

  const initialized = await post(f.port, rpc('initialize', { protocolVersion: '2025-03-26' }), MCP_TOKEN);
  assert.equal(initialized.status, 200);
  assert.equal(initialized.data.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.data.result.serverInfo.name, 'sc-console-mcp');

  const listed = await post(f.port, rpc('tools/list'), MCP_TOKEN);
  assert.equal(listed.data.result.tools.length, 1);
  assert.equal(listed.data.result.tools[0].name, 'run_autoloop');
  assert.equal(listed.data.result.tools[0].inputSchema.additionalProperties, false);
  assert.equal(listed.data.result.tools[0].annotations.readOnlyHint, false);

  const invalid = await post(f.port, rpc('tools/call', { name: 'run_autoloop', arguments: { force: true } }), MCP_TOKEN);
  assert.equal(invalid.data.result.isError, true);
  assert.equal(f.requests.length, 0);

  const started = await post(f.port, rpc('tools/call', { name: 'run_autoloop', arguments: {} }), MCP_TOKEN);
  assert.equal(started.status, 200);
  assert.equal(started.data.result.isError, false);
  assert.deepEqual(JSON.parse(started.data.result.content[0].text), { ok: true, message: 'Runde gestartet' });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].method, 'POST');
  assert.equal(f.requests[0].url, '/api/autoloop/run');
  assert.equal(f.requests[0].authorization, 'Bearer ' + CONSOLE_TOKEN);

  const auditText = fs.readFileSync(f.auditPath, 'utf8');
  const audit = auditText.trim().split('\n').map(function (line) { return JSON.parse(line); });
  assert.deepEqual(audit.map(function (entry) { return entry.event; }), ['tool_start', 'tool_end']);
  assert.equal(audit[0].tool, 'run_autoloop');
  assert.equal(audit[1].ok, true);
  assert.equal(auditText.includes(MCP_TOKEN), false);
  assert.equal(auditText.includes(CONSOLE_TOKEN), false);
});

test('upstream conflicts are tool errors and are audited without secrets', async function (t) {
  const f = await fixture(t, function (req, res) {
    jsonResponse(res, 409, { error: 'Es laeuft bereits eine Runde; ' + CONSOLE_TOKEN });
  });
  const response = await post(f.port, rpc('tools/call', { name: 'run_autoloop', arguments: {} }), MCP_TOKEN);
  assert.equal(response.status, 200);
  assert.equal(response.data.result.isError, true);
  assert.match(response.data.result.content[0].text, /409/);
  assert.match(response.data.result.content[0].text, /Es laeuft bereits eine Runde/);
  assert.equal(response.data.result.content[0].text.includes(CONSOLE_TOKEN), false);
  const auditText = fs.readFileSync(f.auditPath, 'utf8');
  const entries = auditText.trim().split('\n').map(function (line) { return JSON.parse(line); });
  assert.equal(entries[1].ok, false);
  assert.equal(auditText.includes(CONSOLE_TOKEN), false);
  assert.equal(auditText.includes(MCP_TOKEN), false);
});

test('unknown tools and notifications never reach the upstream', async function (t) {
  const f = await fixture(t, function (req, res) {
    jsonResponse(res, 200, { ok: true });
  });
  const unknown = await post(f.port, rpc('tools/call', { name: 'redeploy', arguments: { id: 'sc-console' } }), MCP_TOKEN);
  assert.equal(unknown.data.error.code, -32602);
  const notification = rpc('tools/call', { name: 'run_autoloop', arguments: {} }, null);
  const ignored = await post(f.port, notification, MCP_TOKEN);
  assert.equal(ignored.status, 202);
  assert.equal(f.requests.length, 0);
  assert.equal(fs.readFileSync(f.auditPath, 'utf8'), '');
});

test('malformed JSON receives a JSON-RPC parse error', async function (t) {
  const f = await fixture(t, function (req, res) {
    jsonResponse(res, 200, { ok: true });
  });
  const response = await post(f.port, 'not-json', MCP_TOKEN);
  assert.equal(response.status, 200);
  assert.equal(response.data.error.code, -32700);
  assert.equal(f.requests.length, 0);
});
