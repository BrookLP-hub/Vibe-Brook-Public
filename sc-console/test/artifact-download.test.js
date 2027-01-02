'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const createArtifactDownload = require('../artifact-download');

async function createServer(t, options) {
  const settings = options || {};
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-download-'));
  const root = settings.root === undefined ? temporaryRoot : settings.root;
  const handler = createArtifactDownload({
    root: root,
    token: settings.token === undefined ? 'test-token' : settings.token,
    maxBytes: settings.maxBytes
  });
  const server = http.createServer(function (req, res) {
    handler(req, res, new URL(req.url, 'http://localhost'));
  });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  t.after(async function () {
    await new Promise(function (resolve) { server.close(resolve); });
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  });
  return { root: temporaryRoot, port: server.address().port };
}

function request(port, requestPath, token, method) {
  return new Promise(function (resolve, reject) {
    const headers = {};
    if (token !== undefined) headers.Authorization = 'Bearer ' + token;
    const req = http.request({
      host: '127.0.0.1',
      port: port,
      path: requestPath,
      method: method || 'GET',
      headers: headers
    }, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('artifact download streams binary content and HEAD metadata with auth', async function (t) {
  const harness = await createServer(t);
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
  fs.writeFileSync(path.join(harness.root, 'shot.png'), payload);

  const response = await request(harness.port, '/api/artifact?path=shot.png', 'test-token');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, payload);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.equal(response.headers['content-length'], String(payload.length));
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.match(response.headers['content-disposition'], /shot\.png/);

  const head = await request(harness.port, '/api/artifact?path=shot.png', 'test-token', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-length'], String(payload.length));
});

test('artifact download rejects missing and wrong auth and fails closed without configuration', async function (t) {
  const harness = await createServer(t);
  fs.writeFileSync(path.join(harness.root, 'shot.png'), Buffer.from([1, 2, 3]));

  assert.equal((await request(harness.port, '/api/artifact?path=shot.png')).status, 401);
  assert.equal((await request(harness.port, '/api/artifact?path=shot.png', 'wrong')).status, 401);

  const unconfigured = await createServer(t, { token: '' });
  assert.equal((await request(unconfigured.port, '/api/artifact?path=shot.png', 'test-token')).status, 503);
  const withoutRoot = await createServer(t, { root: '' });
  assert.equal((await request(withoutRoot.port, '/api/artifact?path=shot.png', 'test-token')).status, 503);
  const relativeRoot = await createServer(t, { root: 'relative-root' });
  assert.equal((await request(relativeRoot.port, '/api/artifact?path=shot.png', 'test-token')).status, 503);
});

test('artifact download blocks traversal, absolute paths, symlinks and sensitive files', async function (t) {
  const harness = await createServer(t, { maxBytes: 4 });
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-outside-'));
  t.after(function () { fs.rmSync(outsideDir, { recursive: true, force: true }); });
  const outsideFile = path.join(outsideDir, 'outside.png');
  fs.writeFileSync(outsideFile, Buffer.from([9, 9, 9]));
  fs.writeFileSync(path.join(harness.root, 'config.json'), '{"token":"secret"}');
  fs.writeFileSync(path.join(harness.root, 'disc.bin'), Buffer.from([1, 2, 3]));
  fs.writeFileSync(path.join(harness.root, 'large.png'), Buffer.from([1, 2, 3, 4, 5]));
  fs.symlinkSync(outsideFile, path.join(harness.root, 'link.png'));

  const traversal = '../' + path.basename(outsideDir) + '/outside.png';
  assert.equal((await request(harness.port, '/api/artifact?path=' + encodeURIComponent(traversal), 'test-token')).status, 403);
  assert.equal((await request(harness.port, '/api/artifact?path=' + encodeURIComponent(outsideFile), 'test-token')).status, 403);
  assert.equal((await request(harness.port, '/api/artifact?path=link.png', 'test-token')).status, 403);
  assert.equal((await request(harness.port, '/api/artifact?path=config.json', 'test-token')).status, 403);
  assert.equal((await request(harness.port, '/api/artifact?path=disc.bin', 'test-token')).status, 403);
  assert.equal((await request(harness.port, '/api/artifact?path=large.png', 'test-token')).status, 413);
  assert.equal((await request(harness.port, '/api/artifact?path=missing.png', 'test-token')).status, 404);
});

test('artifact download allows text logs in subdirectories', async function (t) {
  const harness = await createServer(t);
  const directory = path.join(harness.root, '2027-01-02T18-46-54-052Z');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'dw1.log'), 'DW1UWP-TITLE-FRAME\n');

  const response = await request(harness.port, '/api/artifact?path=' + encodeURIComponent('2027-01-02T18-46-54-052Z/dw1.log'), 'test-token');
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.body.toString('utf8'), 'DW1UWP-TITLE-FRAME\n');
});

test('server integration uses the artifact route and removes the config download root', function () {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.example.json'), 'utf8'));
  assert.match(server, /url\.pathname === '\/api\/artifact'/);
  assert.match(server, /SC_ARTIFACT_TOKEN/);
  assert.doesNotMatch(server, /var roots = \['\/storage\/emulated\/0\/XboxLogs', PERSIST_CONFIG_DIR\]/);
  assert.equal(example.artifactToken, '');
});
