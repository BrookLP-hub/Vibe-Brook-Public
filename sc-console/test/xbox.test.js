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
  assert.equal(fs.readFileSync(hsErr.local, 'utf8'), '# hs_err test\n');
  assert.equal(result.files.some(function (f) { return f.name === 'ignore.txt'; }), false);
});
