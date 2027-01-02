'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const test = require('node:test');

const { WdpClient, parseJson } = require('../lib/wdp-client');
const { close, jsonResponse, listen, tempDir } = require('./helpers');

async function fixture(t, handler) {
  const requests = [];
  const server = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (chunk) { chunks.push(chunk); });
    req.on('end', function () {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks)
      });
      handler(req, res, Buffer.concat(chunks));
    });
  });
  const port = await listen(server);
  const client = new WdpClient({
    host: '127.0.0.1',
    port: port,
    user: 'user',
    pass: 'wdp-secret',
    transport: http,
    timeoutMs: 1000
  });
  t.after(async function () { await close(server); });
  return { client: client, requests: requests, port: port };
}

function deviceInfo(res, token) {
  res.setHeader('Set-Cookie', 'CSRF-Token=' + (token || 'csrf-test') + '; Path=/');
  jsonResponse(res, 200, { DeviceType: 'Windows.Xbox' });
}

test('GET requests use Basic Auth and retain the CSRF cookie', async function (t) {
  const f = await fixture(t, function (req, res) {
    const url = new URL(req.url, 'http://xbox.invalid');
    if (url.pathname === '/ext/xbox/info') return deviceInfo(res);
    if (url.pathname === '/api/app/packagemanager/packages') return jsonResponse(res, 200, { InstalledPackages: [] });
    jsonResponse(res, 404, {});
  });
  const info = await f.client.getDeviceInfo();
  assert.equal(info.DeviceType, 'Windows.Xbox');
  await f.client.listInstalledApps();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].headers['csrf-token'], 'Fetch');
  assert.equal(f.requests[0].headers.authorization, 'Basic ' + Buffer.from('user:wdp-secret').toString('base64'));
  assert.equal(f.requests[1].headers['csrf-token'], 'csrf-test');
  assert.equal(f.requests[1].headers.cookie, 'CSRF-Token=csrf-test');
});

test('launch primes CSRF and encodes package and app identifiers', async function (t) {
  const f = await fixture(t, function (req, res) {
    const url = new URL(req.url, 'http://xbox.invalid');
    if (url.pathname === '/ext/xbox/info') return deviceInfo(res, 'csrf-launch');
    if (url.pathname === '/api/taskmanager/app' && req.method === 'POST') return jsonResponse(res, 200, {});
    jsonResponse(res, 404, {});
  });
  const response = await f.client.launchApp('Contoso.App_1.0.0.0_x64__abc', 'Contoso.App!App');
  assert.equal(response.status, 200);
  assert.equal(f.requests.length, 2);
  const launch = f.requests[1];
  const url = new URL(launch.url, 'http://xbox.invalid');
  assert.equal(Buffer.from(url.searchParams.get('appid'), 'base64').toString(), 'Contoso.App!App');
  assert.equal(Buffer.from(url.searchParams.get('package'), 'base64').toString(), 'Contoso.App_1.0.0.0_x64__abc');
  assert.equal(launch.headers['x-csrf-token'], 'csrf-launch');
  assert.equal(launch.headers.cookie, 'CSRF-Token=csrf-launch');
});

test('stop uses DELETE with forcestop and never touches another app', async function (t) {
  const f = await fixture(t, function (req, res) {
    const url = new URL(req.url, 'http://xbox.invalid');
    if (url.pathname === '/ext/xbox/info') return deviceInfo(res);
    if (url.pathname === '/api/taskmanager/app' && req.method === 'DELETE') return jsonResponse(res, 200, {});
    jsonResponse(res, 404, {});
  });
  await f.client.stopApp('Contoso.App_1.0.0.0_x64__abc');
  const stop = f.requests[1];
  const url = new URL(stop.url, 'http://xbox.invalid');
  assert.equal(stop.method, 'DELETE');
  assert.equal(url.searchParams.get('forcestop'), 'yes');
  assert.equal(Buffer.from(url.searchParams.get('package'), 'base64').toString(), 'Contoso.App_1.0.0.0_x64__abc');
});

test('package installation streams multipart files with the correct length', async function (t) {
  const dir = tempDir(t);
  const packagePath = path.join(dir, 'Contoso.App.msix');
  const certificatePath = path.join(dir, 'Contoso.App.cer');
  fs.writeFileSync(packagePath, 'msix-content');
  fs.writeFileSync(certificatePath, 'certificate-content');
  const f = await fixture(t, function (req, res) {
    const url = new URL(req.url, 'http://xbox.invalid');
    if (url.pathname === '/ext/xbox/info') return deviceInfo(res);
    if (url.pathname === '/api/app/packagemanager/package' && req.method === 'POST') return jsonResponse(res, 202, {});
    jsonResponse(res, 404, {});
  });
  const response = await f.client.installPackage([{ path: packagePath }, { path: certificatePath }]);
  assert.equal(response.status, 202);
  const upload = f.requests[1];
  const url = new URL(upload.url, 'http://xbox.invalid');
  assert.equal(url.searchParams.get('package'), 'Contoso.App.msix');
  assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.equal(Number(upload.headers['content-length']), upload.body.length);
  assert.match(upload.body.toString('utf8'), /msix-content/);
  assert.match(upload.body.toString('utf8'), /certificate-content/);
  assert.match(upload.body.toString('utf8'), /Contoso\.App\.msix/);
  assert.match(upload.body.toString('utf8'), /Contoso\.App\.cer/);
});

test('CSRF priming falls back to package listing when device info is unavailable', async function (t) {
  const f = await fixture(t, function (req, res) {
    const url = new URL(req.url, 'http://xbox.invalid');
    if (url.pathname === '/ext/xbox/info') return jsonResponse(res, 404, {});
    if (url.pathname === '/api/app/packagemanager/packages') return deviceInfo(res, 'csrf-fallback');
    if (url.pathname === '/api/taskmanager/app') return jsonResponse(res, 200, {});
    jsonResponse(res, 404, {});
  });
  await f.client.launchApp('Contoso.App_1', 'Contoso.App!App');
  assert.deepEqual(f.requests.map(function (request) { return new URL(request.url, 'http://xbox.invalid').pathname; }), [
    '/ext/xbox/info',
    '/api/app/packagemanager/packages',
    '/api/taskmanager/app'
  ]);
});

test('WDP errors retain the status and redact the password', async function (t) {
  const f = await fixture(t, function (req, res) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('failure wdp-secret');
  });
  await assert.rejects(f.client.getDeviceInfo(), function (err) {
    assert.equal(err.statusCode, 500);
    assert.match(err.message, /HTTP 500/);
    assert.match(err.message, /\[redacted\]/);
    assert.equal(err.message.includes('wdp-secret'), false);
    return true;
  });
});

test('invalid JSON responses are rejected explicitly', function () {
  assert.throws(function () { parseJson({ body: Buffer.from('not-json') }); }, /JSON/);
  assert.deepEqual(parseJson({ body: Buffer.alloc(0) }), {});
});
