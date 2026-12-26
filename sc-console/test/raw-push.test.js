'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const xbox = require('../xbox.js');

test('pushEntries chunks large file sets and confirms every extraction', async function (t) {
  const originalRequest = https.request;
  const posts = [];
  const deletes = [];
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () { return true; };
    req.setTimeout = function () {};
    req.end = function () {
      const method = String(opts.method || 'GET').toUpperCase();
      if (method === 'POST') posts.push(opts.path);
      if (method === 'DELETE') deletes.push(opts.path);
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      let body = '';
      if (method === 'GET' && String(opts.path).includes('/api/filesystem/apps/files')) {
        body = JSON.stringify({ Items: [1, 2, 3].map(function (i) { return { Name: 'raw-boot-test-' + i + '.txt', Type: 32 }; }) });
      }
      queueMicrotask(function () {
        callback(res);
        if (body) res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-push-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const entries = [];
  for (let i = 0; i < 5; i++) {
    const full = path.join(dir, 'file' + i + '.bin');
    fs.writeFileSync(full, Buffer.alloc(32, i));
    entries.push({ full: full, name: 'files/file' + i + '.bin' });
  }
  const result = await xbox.pushEntries({ host: '127.0.0.1:11443' }, entries, 'pfn', 'drive_c/_z_write', { token: 'test', markerDir: 'files', maxCount: 2, maxBytes: 1000000 });
  assert.equal(result.ok, true);
  assert.equal(result.chunks, 3);
  assert.equal(result.files, 5);
  assert.equal(posts.length, 3);
  assert.equal(deletes.length, 3);
  assert.equal(posts.every(function (p) { return p.includes('extract=true'); }), true);
});

test('pushEntries resumes confirmed chunks and records unconfirmed ones', async function (t) {
  const originalRequest = https.request;
  const posts = [];
  const deletes = [];
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () { return true; };
    req.setTimeout = function () {};
    req.end = function () {
      const method = String(opts.method || 'GET').toUpperCase();
      if (method === 'POST') posts.push(opts.path);
      if (method === 'DELETE') deletes.push(opts.path);
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      let body = '';
      if (method === 'GET' && String(opts.path).includes('/api/filesystem/apps/files')) {
        body = JSON.stringify({ Items: [{ Name: 'raw-boot-test-1.txt', Type: 32 }] });
      }
      queueMicrotask(function () {
        callback(res);
        if (body) res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-resume-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const entries = [];
  for (let i = 0; i < 5; i++) {
    const full = path.join(dir, 'file' + i + '.bin');
    fs.writeFileSync(full, Buffer.alloc(16, i));
    entries.push({ full: full, name: 'files/file' + i + '.bin' });
  }
  const result = await xbox.pushEntries({ host: '127.0.0.1:11443' }, entries, 'pfn', 'drive_c/_z_write', { token: 'test', markerDir: 'files', maxCount: 2, maxBytes: 1000000, markerPolls: 1, resume: true });
  assert.equal(result.ok, false);
  assert.equal(result.chunks, 3);
  assert.equal(result.confirmedChunks, 1);
  assert.deepEqual(result.failedChunks, [2, 3]);
  assert.equal(posts.length, 2);
  assert.equal(deletes.length, 0);
});

test('pushEntries assumes confirmed chunks and splits only the requested chunk', async function (t) {
  const originalRequest = https.request;
  const posts = [];
  const deletes = [];
  https.request = function (opts, callback) {
    const req = new EventEmitter();
    req.write = function () { return true; };
    req.setTimeout = function () {};
    req.end = function () {
      const method = String(opts.method || 'GET').toUpperCase();
      if (method === 'POST') posts.push(opts.path);
      if (method === 'DELETE') deletes.push(opts.path);
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      let body = '';
      if (method === 'GET' && String(opts.path).includes('/api/filesystem/apps/files')) {
        const items = [];
        if (posts.length >= 1) items.push({ Name: 'raw-boot-test-2-1.txt', Type: 32 });
        if (posts.length >= 2) items.push({ Name: 'raw-boot-test-2-2.txt', Type: 32 });
        body = JSON.stringify({ Items: items });
      }
      queueMicrotask(function () {
        callback(res);
        if (body) res.emit('data', body);
        res.emit('end');
      });
    };
    return req;
  };
  t.after(function () { https.request = originalRequest; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-split-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const entries = [];
  for (let i = 0; i < 5; i++) {
    const full = path.join(dir, 'file' + i + '.bin');
    fs.writeFileSync(full, Buffer.alloc(16, i));
    entries.push({ full: full, name: 'files/file' + i + '.bin' });
  }
  const result = await xbox.pushEntries({ host: '127.0.0.1:11443' }, entries, 'pfn', 'drive_c/_z_write', {
    token: 'test', markerDir: 'files', maxCount: 2, maxBytes: 1000000, markerPolls: 1,
    resume: true, assumeConfirmedChunks: [1, 3], splitChunks: [2], subchunkMaxCount: 1
  });
  assert.equal(result.ok, true);
  assert.equal(result.chunks, 3);
  assert.equal(result.confirmedChunks, 3);
  assert.deepEqual(result.assumedChunks, [1, 3]);
  assert.deepEqual(result.failedChunks, []);
  assert.deepEqual(result.failedParts, []);
  assert.equal(posts.length, 2);
  assert.equal(deletes.length, 2);
});

test('crc32File matches the standard CRC-32', async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-crc-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'crc.bin');
  fs.writeFileSync(file, '123456789');
  assert.equal(await xbox.crc32File(file), 0xcbf43926);
  const large = path.join(dir, 'large.bin');
  const content = Buffer.alloc(1024 * 1024, 7);
  fs.writeFileSync(large, content);
  assert.equal(await xbox.crc32File(large), 0xa4f67ef7);
});
