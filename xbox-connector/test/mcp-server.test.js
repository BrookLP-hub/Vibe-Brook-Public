'use strict';

const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const test = require('node:test');

const { createMcpServer, tokenMatches } = require('../lib/mcp-server');
const { WdpClient } = require('../lib/wdp-client');
const { close, jsonResponse, listen, post, rpc, tempDir } = require('./helpers');

const MCP_TOKEN = 'mcp-test-token-0123456789abcdef0123456789';
const WDP_PASS = 'wdp-secret';
const PACKAGE = 'Contoso.App_1.0.0.0_x64__abc';

function defaultRoute(req, res) {
  const url = new URL(req.url, 'http://xbox.invalid');
  if (url.pathname === '/ext/xbox/info') {
    res.setHeader('Set-Cookie', 'CSRF-Token=mcp-csrf; Path=/');
    return jsonResponse(res, 200, { DeviceType: 'Windows.Xbox' });
  }
  if (url.pathname === '/api/app/packagemanager/packages') {
    return jsonResponse(res, 200, { InstalledPackages: [{ PackageFullName: PACKAGE, PackageFamilyName: 'Contoso.App' }] });
  }
  if (url.pathname === '/api/taskmanager/list') {
    return jsonResponse(res, 200, { Processes: [{ Name: 'Contoso.App' }] });
  }
  if (url.pathname === '/api/app/packagemanager/state') return jsonResponse(res, 200, { Code: 0 });
  if (url.pathname === '/api/filesystem/apps/files') {
    return jsonResponse(res, 200, { Items: [{ Name: 'log.txt', Type: 32 }] });
  }
  if (url.pathname === '/api/filesystem/apps/file') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('FIRST\nLAST\n');
    return;
  }
  if (url.pathname === '/ext/screenshot') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return;
  }
  if (url.pathname === '/api/taskmanager/app') return jsonResponse(res, 200, {});
  if (url.pathname === '/api/app/packagemanager/package') return jsonResponse(res, 202, {});
  jsonResponse(res, 404, {});
}

async function fixture(t, options) {
  const opts = options || {};
  const dir = tempDir(t);
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  const requests = [];
  const upstream = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (chunk) { chunks.push(chunk); });
    req.on('end', function () {
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: body });
      if (opts.handler && opts.handler(req, res, body)) return;
      defaultRoute(req, res);
    });
  });
  const upstreamPort = await listen(upstream);
  const config = {
    token: MCP_TOKEN,
    host: '127.0.0.1',
    port: 0,
    auditPath: path.join(dir, 'audit.jsonl'),
    allowWrites: opts.allowWrites === undefined ? true : opts.allowWrites,
    packagePrefixes: opts.packagePrefixes || ['Contoso.App'],
    allowedRoot: root,
    wdp: {
      host: '127.0.0.1',
      port: upstreamPort,
      user: 'user',
      pass: WDP_PASS,
      timeoutMs: 1000
    }
  };
  const wdp = new WdpClient(Object.assign({}, config.wdp, { transport: http }));
  const server = createMcpServer(config, { wdp: wdp });
  const port = await listen(server);
  t.after(async function () {
    await close(server);
    await close(upstream);
  });
  return {
    port: port,
    requests: requests,
    dir: dir,
    root: root,
    auditPath: config.auditPath,
    call: function (method, params, token, id) {
      return post(port, rpc(method, params, id), token === undefined ? MCP_TOKEN : token);
    }
  };
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

test('MCP requires auth and exposes static read and write tools', async function (t) {
  const f = await fixture(t);
  const denied = await post(f.port, rpc('tools/list'), '');
  assert.equal(denied.status, 401);
  assert.match(denied.headers['www-authenticate'], /Bearer/);
  assert.equal(f.requests.length, 0);
  const initialized = await f.call('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(initialized.data.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.data.result.serverInfo.name, 'vibe-xbox-connector');
  const listed = await f.call('tools/list');
  const tools = listed.data.result.tools;
  assert.deepEqual(tools.map(function (tool) { return tool.name; }), [
    'get_device_info',
    'list_installed_apps',
    'list_running_apps',
    'get_install_state',
    'list_app_files',
    'read_app_file',
    'capture_screenshot',
    'launch_app',
    'stop_app',
    'install_package'
  ]);
  assert.equal(tools.every(function (tool) { return tool.inputSchema.additionalProperties === false; }), true);
  assert.equal(tools.slice(0, 7).every(function (tool) { return tool.annotations.readOnlyHint === true; }), true);
  assert.equal(tools.slice(7).every(function (tool) { return tool.annotations.readOnlyHint === false; }), true);
  assert.equal(f.requests.length, 0);
});

test('read tools return structured data from the mock WDP', async function (t) {
  const f = await fixture(t);
  const apps = await f.call('tools/call', { name: 'list_installed_apps', arguments: {} });
  assert.equal(apps.data.result.isError, false);
  assert.equal(apps.data.result.structuredContent.apps[0].PackageFullName, PACKAGE);
  const running = await f.call('tools/call', { name: 'list_running_apps', arguments: {} });
  assert.equal(running.data.result.structuredContent.processes.length, 1);
  const info = await f.call('tools/call', { name: 'get_device_info', arguments: {} });
  assert.equal(info.data.result.structuredContent.DeviceType, 'Windows.Xbox');
  const state = await f.call('tools/call', { name: 'get_install_state', arguments: {} });
  assert.equal(state.data.result.structuredContent.Code, 0);
  assert.equal(f.requests.length, 4);
  assert.equal(f.requests[0].headers.authorization, 'Basic ' + Buffer.from('user:' + WDP_PASS).toString('base64'));
});

test('file tools normalize LocalState and reject traversal before WDP calls', async function (t) {
  const f = await fixture(t);
  const listed = await f.call('tools/call', {
    name: 'list_app_files',
    arguments: { packageFullName: PACKAGE, path: 'logs' }
  });
  assert.equal(listed.data.result.structuredContent.path, '/LocalState/logs');
  const listedUrl = new URL(f.requests[0].url, 'http://xbox.invalid');
  assert.equal(listedUrl.searchParams.get('path'), '/LocalState/logs');
  const read = await f.call('tools/call', {
    name: 'read_app_file',
    arguments: { packageFullName: PACKAGE, path: 'logs', fileName: 'log.txt', maxChars: 5 }
  });
  assert.equal(read.data.result.structuredContent.content, 'LAST\n');
  assert.equal(read.data.result.structuredContent.truncated, true);
  const count = f.requests.length;
  const traversal = await f.call('tools/call', {
    name: 'list_app_files',
    arguments: { packageFullName: PACKAGE, path: '../outside' }
  });
  assert.equal(traversal.data.result.isError, true);
  const absolute = await f.call('tools/call', {
    name: 'list_app_files',
    arguments: { packageFullName: PACKAGE, path: '/etc' }
  });
  assert.equal(absolute.data.result.isError, true);
  const fileTraversal = await f.call('tools/call', {
    name: 'read_app_file',
    arguments: { packageFullName: PACKAGE, fileName: '../secret' }
  });
  assert.equal(fileTraversal.data.result.isError, true);
  assert.equal(f.requests.length, count);
});

test('screenshots are returned as MCP image content', async function (t) {
  const f = await fixture(t);
  const response = await f.call('tools/call', { name: 'capture_screenshot', arguments: {} });
  assert.equal(response.data.result.isError, false);
  assert.equal(response.data.result.content[0].type, 'image');
  assert.equal(response.data.result.content[0].mimeType, 'image/png');
  assert.equal(response.data.result.content[0].data, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));
  assert.equal(response.data.result.structuredContent.size, 4);
});

test('write tools enforce package scope and use CSRF', async function (t) {
  const f = await fixture(t);
  const denied = await f.call('tools/call', {
    name: 'launch_app',
    arguments: { packageFullName: 'Other.App_1', appId: 'Other.App!App' }
  });
  assert.equal(denied.data.result.isError, true);
  assert.equal(f.requests.length, 0);
  const launched = await f.call('tools/call', {
    name: 'launch_app',
    arguments: { packageFullName: PACKAGE, appId: 'Contoso.App!App' }
  });
  assert.equal(launched.data.result.isError, false);
  const launch = f.requests.find(function (request) { return request.method === 'POST'; });
  assert.equal(launch.headers['x-csrf-token'], 'mcp-csrf');
  const launchUrl = new URL(launch.url, 'http://xbox.invalid');
  assert.equal(Buffer.from(launchUrl.searchParams.get('package'), 'base64').toString(), PACKAGE);
  const stopped = await f.call('tools/call', {
    name: 'stop_app',
    arguments: { packageFullName: PACKAGE }
  });
  assert.equal(stopped.data.result.isError, false);
  assert.equal(f.requests.some(function (request) { return request.method === 'DELETE'; }), true);
});

test('read-only configuration rejects launch, stop and install before WDP access', async function (t) {
  const f = await fixture(t, { allowWrites: false });
  const launched = await f.call('tools/call', {
    name: 'launch_app',
    arguments: { packageFullName: PACKAGE, appId: 'Contoso.App!App' }
  });
  assert.equal(launched.data.result.isError, true);
  const stopped = await f.call('tools/call', {
    name: 'stop_app',
    arguments: { packageFullName: PACKAGE }
  });
  assert.equal(stopped.data.result.isError, true);
  const installed = await f.call('tools/call', {
    name: 'install_package',
    arguments: { packageFamily: 'Contoso.App', packagePath: 'missing.msix', packageSha256: '0'.repeat(64) }
  });
  assert.equal(installed.data.result.isError, true);
  assert.equal(f.requests.length, 0);
});

test('install verifies both hashes and uploads package and certificate', async function (t) {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'Contoso.App.msix'), 'msix-content');
  fs.writeFileSync(path.join(f.root, 'Contoso.App.cer'), 'certificate-content');
  const response = await f.call('tools/call', {
    name: 'install_package',
    arguments: {
      packageFamily: 'Contoso.App',
      packagePath: 'Contoso.App.msix',
      packageSha256: sha256('msix-content'),
      certificatePath: 'Contoso.App.cer',
      certificateSha256: sha256('certificate-content')
    }
  });
  assert.equal(response.data.result.isError, false);
  assert.equal(response.data.result.structuredContent.accepted, true);
  assert.equal(response.data.result.structuredContent.packageSha256, sha256('msix-content'));
  const upload = f.requests.find(function (request) {
    return new URL(request.url, 'http://xbox.invalid').pathname === '/api/app/packagemanager/package';
  });
  assert.equal(upload.method, 'POST');
  assert.match(upload.body.toString('utf8'), /msix-content/);
  assert.match(upload.body.toString('utf8'), /certificate-content/);
  const state = await f.call('tools/call', { name: 'get_install_state', arguments: {} });
  assert.equal(state.data.result.structuredContent.Code, 0);
});

test('install rejects wrong hashes, root escapes and incomplete certificate data', async function (t) {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.root, 'Contoso.App.msix'), 'msix-content');
  fs.writeFileSync(path.join(f.dir, 'outside.msix'), 'outside');
  const wrongHash = await f.call('tools/call', {
    name: 'install_package',
    arguments: { packageFamily: 'Contoso.App', packagePath: 'Contoso.App.msix', packageSha256: '0'.repeat(64) }
  });
  assert.equal(wrongHash.data.result.isError, true);
  const outside = await f.call('tools/call', {
    name: 'install_package',
    arguments: { packageFamily: 'Contoso.App', packagePath: '../outside.msix', packageSha256: sha256('outside') }
  });
  assert.equal(outside.data.result.isError, true);
  const incompleteCertificate = await f.call('tools/call', {
    name: 'install_package',
    arguments: {
      packageFamily: 'Contoso.App',
      packagePath: 'Contoso.App.msix',
      packageSha256: sha256('msix-content'),
      certificatePath: 'Contoso.App.cer'
    }
  });
  assert.equal(incompleteCertificate.data.result.isError, true);
  assert.equal(f.requests.length, 0);
});

test('protocol errors, notifications, content type and origin are handled without WDP access', async function (t) {
  const f = await fixture(t);
  const malformed = await post(f.port, 'not-json', MCP_TOKEN);
  assert.equal(malformed.data.error.code, -32700);
  const unknown = await f.call('tools/call', { name: 'unknown_tool', arguments: {} });
  assert.equal(unknown.data.error.code, -32602);
  const batch = await post(f.port, [rpc('ping'), rpc('ping', {}, 2)], MCP_TOKEN);
  assert.equal(batch.data.error.code, -32600);
  const notification = await f.call('tools/call', {
    name: 'launch_app',
    arguments: { packageFullName: PACKAGE, appId: 'Contoso.App!App' }
  }, MCP_TOKEN, null);
  assert.equal(notification.status, 202);
  const wrongType = await post(f.port, rpc('tools/list'), MCP_TOKEN, { 'Content-Type': 'text/plain' });
  assert.equal(wrongType.status, 415);
  const wrongOrigin = await post(f.port, rpc('tools/list'), MCP_TOKEN, { Origin: 'https://evil.invalid' });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(f.requests.length, 0);
  assert.equal(fs.readFileSync(f.auditPath, 'utf8'), '');
});

test('unknown arguments never reach WDP', async function (t) {
  const f = await fixture(t);
  const response = await f.call('tools/call', {
    name: 'list_installed_apps',
    arguments: { force: true }
  });
  assert.equal(response.data.result.isError, true);
  assert.match(response.data.result.content[0].text, /Unbekanntes Argument/);
  assert.equal(f.requests.length, 0);
});

test('tool errors and audit entries redact connector and WDP secrets', async function (t) {
  const f = await fixture(t, {
    handler: function (req, res) {
      const url = new URL(req.url, 'http://xbox.invalid');
      if (url.pathname === '/api/taskmanager/app' && req.method === 'POST') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('failure ' + WDP_PASS);
        return true;
      }
      return false;
    }
  });
  const response = await f.call('tools/call', {
    name: 'launch_app',
    arguments: { packageFullName: PACKAGE, appId: 'Contoso.App!App' }
  });
  assert.equal(response.data.result.isError, true);
  assert.match(response.data.result.content[0].text, /\[redacted\]/);
  assert.equal(response.data.result.content[0].text.includes(WDP_PASS), false);
  const auditText = fs.readFileSync(f.auditPath, 'utf8');
  assert.equal(auditText.includes(MCP_TOKEN), false);
  assert.equal(auditText.includes(WDP_PASS), false);
  const entries = auditText.trim().split('\n').map(function (line) { return JSON.parse(line); });
  assert.deepEqual(entries.map(function (entry) { return entry.event; }), ['tool_start', 'tool_end']);
  assert.equal(entries[1].ok, false);
});

test('token comparison accepts only the complete expected token', function () {
  assert.equal(tokenMatches(MCP_TOKEN, MCP_TOKEN), true);
  assert.equal(tokenMatches(MCP_TOKEN + 'x', MCP_TOKEN), false);
  assert.equal(tokenMatches('', MCP_TOKEN), false);
});
