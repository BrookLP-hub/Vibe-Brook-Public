'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

test('pullLogs downloads hs_err files from drive_c/Temp', async function (t) {
  const originalRequest = https.request;
  const browsePaths = [];
  const reads = [];
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () {};
    req.setTimeout = function () {};
    req.end = function () {
      const url = new URL(opts.path, 'https://xbox.invalid');
      const subPath = url.searchParams.get('path') || '';
      const fileName = url.searchParams.get('filename') || '';
      let body = '';
      if (url.pathname === '/api/filesystem/apps/files') {
        browsePaths.push(subPath);
        const items = subPath === '/LocalState/drive_c/Temp' ? [
          { Name: 'hs_err_pid6024.log', Type: 32 },
          { Name: 'ignore.txt', Type: 32 }
        ] : [];
        body = JSON.stringify({ Items: items });
      } else if (url.pathname === '/api/filesystem/apps/file') {
        reads.push({ path: subPath, name: fileName });
        body = fileName === 'hs_err_pid6024.log' ? '# hs_err test\n' : 'log\n';
      }
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      queueMicrotask(function () {
        callback(res);
        res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const xbox = require('../xbox.js');
  const result = await xbox.pullLogs(
    { host: '127.0.0.1:11443', user: 'user', pass: 'pass' },
    'Xan.Tiramisu_0.2.54.51_x64__x81jywntpvgne',
    dir
  );
  assert.equal(result.ok, true);
  assert.equal(browsePaths.includes('/LocalState/drive_c/Temp'), true);
  assert.equal(reads.some(function (r) {
    return r.path === '/LocalState/drive_c/Temp' && r.name === 'hs_err_pid6024.log';
  }), true);
  const hsErr = result.files.find(function (f) { return f.name === 'hs_err_pid6024.log'; });
  assert.ok(hsErr);
  assert.equal(hsErr.sub, 'drive_c/Temp');
  assert.equal(hsErr.ok, true);
  assert.deepEqual(hsErr.chunkLocals, []);
  assert.equal(fs.readFileSync(hsErr.local, 'utf8'), '# hs_err test\n');
  assert.equal(result.files.some(function (f) { return f.name === 'ignore.txt'; }), false);
});

test('pullLogs downloads VFS whiteout metadata when present', async function (t) {
  const originalRequest = https.request;
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () {};
    req.setTimeout = function () {};
    req.end = function () {
      const url = new URL(opts.path, 'https://xbox.invalid');
      const subPath = url.searchParams.get('path') || '';
      const fileName = url.searchParams.get('filename') || '';
      let body = '';
      if (url.pathname === '/api/filesystem/apps/files') {
        const items = subPath === '/LocalState/drive_c' ? [
          { Name: '_z_whiteouts.idx', Type: 32 },
          { Name: 'ignore.txt', Type: 32 }
        ] : [];
        body = JSON.stringify({ Items: items });
      } else if (url.pathname === '/api/filesystem/apps/file') {
        body = fileName === '_z_whiteouts.idx' ? 'D files/SECT/DRGN22.BIN\nO files/SECT\n' : 'log\n';
      }
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      queueMicrotask(function () {
        callback(res);
        res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-whiteouts-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const xbox = require('../xbox.js');
  const result = await xbox.pullLogs(
    { host: '127.0.0.1:11443', user: 'user', pass: 'pass' },
    'Xan.Tiramisu_0.2.54.62_x64__x81jywntpvgne',
    dir
  );
  const metadata = result.files.find(function (f) { return f.name === '_z_whiteouts.idx'; });
  assert.ok(metadata);
  assert.equal(metadata.sub, 'drive_c');
  assert.equal(metadata.ok, true);
  assert.equal(fs.readFileSync(metadata.local, 'utf8'), 'D files/SECT/DRGN22.BIN\nO files/SECT\n');
  assert.equal(result.files.some(function (f) { return f.name === 'ignore.txt'; }), false);
});

test('pushPath uploads the launch override inside .tiramisu at the game root', async function (t) {
  const originalRequest = https.request;
  const uploads = [];
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    const chunks = [];
    req.write = function (chunk) {
      chunks.push(Buffer.from(chunk));
      return true;
    };
    req.setTimeout = function () {};
    req.end = function () {
      uploads.push({ path: opts.path, body: Buffer.concat(chunks) });
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      queueMicrotask(function () {
        callback(res);
        res.emit('data', '');
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-push-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const launchDir = path.join(dir, '.tiramisu');
  fs.mkdirSync(launchDir);
  const launchContent = 'jdk25\\bin\\java.exe\n.\n';
  fs.writeFileSync(path.join(launchDir, 'steam-launch-exe.txt'), launchContent);
  const xbox = require('../xbox.js');
  const result = await xbox.pushPath(
    { host: '127.0.0.1:11443', user: 'user', pass: 'pass' },
    launchDir,
    'Xan.Tiramisu_0.2.54.51_x64__x81jywntpvgne',
    'games/severedchains',
    false,
    'LocalAppData'
  );
  assert.equal(result.ok, true);
  assert.equal(uploads.length, 1);
  const url = new URL(uploads[0].path, 'https://xbox.invalid');
  assert.equal(url.searchParams.get('path'), '/LocalState/games/severedchains');
  assert.equal(url.searchParams.get('extract'), 'true');
  const body = uploads[0].body.toString('utf8');
  assert.ok(body.includes('.tiramisu/steam-launch-exe.txt'));
  assert.ok(body.includes(launchContent));
});

test('pullLogs writes readable tail and complete chunk sidecars for large logs', async function (t) {
  const originalRequest = https.request;
  const largeBody = 'FIRST-MARKER\n' + 'x'.repeat(262144) + '\nMIDDLE-MARKER\n' + 'ä' + 'y'.repeat(262144) + '\nLAST-MARKER\n';
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () {};
    req.setTimeout = function () {};
    req.end = function () {
      const url = new URL(opts.path, 'https://xbox.invalid');
      const subPath = url.searchParams.get('path') || '';
      const fileName = url.searchParams.get('filename') || '';
      let body = '';
      if (url.pathname === '/api/filesystem/apps/files') {
        const items = subPath === '/LocalState/drive_c/_z_write' ? [
          { Name: 'jvm-info.log', Type: 32 }
        ] : [];
        body = JSON.stringify({ Items: items });
      } else if (url.pathname === '/api/filesystem/apps/file') {
        body = fileName === 'jvm-info.log' ? largeBody : 'log\n';
      }
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      res.pause = function () {};
      res.resume = function () {};
      queueMicrotask(function () {
        callback(res);
        res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-tail-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const xbox = require('../xbox.js');
  const result = await xbox.pullLogs(
    { host: '127.0.0.1:11443', user: 'user', pass: 'pass' },
    'Xan.Tiramisu_0.2.54.51_x64__x81jywntpvgne',
    dir
  );
  const info = result.files.find(function (f) { return f.name === 'jvm-info.log'; });
  assert.ok(info);
  assert.equal(info.ok, true);
  assert.ok(info.tailLocal);
  assert.equal(fs.readFileSync(info.local, 'utf8'), largeBody);
  const tail = fs.readFileSync(info.tailLocal, 'utf8');
  assert.ok(tail.includes('LAST-MARKER'));
  assert.equal(tail.includes('FIRST-MARKER'), false);
  assert.ok(tail.length <= 262144);
  assert.equal(info.chunkLocals.length, 3);
  const chunks = info.chunkLocals.map(function (file) { return fs.readFileSync(file, 'utf8'); });
  assert.equal(chunks.join(''), largeBody);
  assert.ok(chunks[0].includes('FIRST-MARKER'));
  assert.ok(chunks.some(function (chunk) { return chunk.includes('MIDDLE-MARKER'); }));
  assert.ok(chunks[chunks.length - 1].includes('LAST-MARKER'));
  assert.ok(chunks.every(function (chunk) { return Buffer.byteLength(chunk, 'utf8') <= 262144; }));
  assert.equal(chunks.some(function (chunk) { return chunk.includes('\uFFFD'); }), false);
  assert.equal(result.files.some(function (f) { return f.name.endsWith('.tail256k.txt'); }), false);
});

test('pullLogs streams response buffers without string concatenation', async function (t) {
  const originalRequest = https.request;
  const expected = Buffer.concat([
    Buffer.from('fix89: SetupDiEnumDeviceInfo.entry\n'),
    Buffer.alloc(131072, 0x78),
    Buffer.from('\nfix89: SetupDiEnumDeviceInfo.return result=0 err=6\n')
  ]);
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () {};
    req.setTimeout = function () {};
    req.end = function () {
      const url = new URL(opts.path, 'https://xbox.invalid');
      const browse = url.pathname === '/api/filesystem/apps/files';
      const fileName = url.searchParams.get('filename') || '';
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      let paused = false;
      let offset = 0;
      const emitNext = function () {
        if (paused) return;
        if (offset >= expected.length) {
          res.emit('end');
          return;
        }
        const chunk = expected.subarray(offset, Math.min(offset + 4096, expected.length));
        chunk.toString = function () { throw new Error('unexpected string conversion'); };
        offset += chunk.length;
        res.emit('data', chunk);
        queueMicrotask(emitNext);
      };
      res.pause = function () { paused = true; };
      res.resume = function () {
        paused = false;
        queueMicrotask(emitNext);
      };
      queueMicrotask(function () {
        callback(res);
        if (browse) {
          res.emit('data', JSON.stringify({ Items: [] }));
          res.emit('end');
        } else if (fileName === 'tiramisu.log') {
          emitNext();
        } else {
          res.emit('end');
        }
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-stream-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const xbox = require('../xbox.js');
  const result = await xbox.pullLogs(
    { host: '127.0.0.1:11443', user: 'user', pass: 'pass' },
    'Xan.Tiramisu_0.2.54.54_x64__x81jywntpvgne',
    dir
  );
  const log = result.files.find(function (f) { return f.name === 'tiramisu.log'; });
  assert.ok(log);
  assert.equal(log.ok, true);
  assert.equal(log.size, expected.length);
  assert.deepEqual(fs.readFileSync(log.local), expected);
});
