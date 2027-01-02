'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { moduleFixture } = require('./helpers');

function fixture(t) {
  const f = moduleFixture(t);
  f.binary = Buffer.alloc(300000);
  for (let i = 0; i < f.binary.length; i++) f.binary[i] = i % 251;
  fs.writeFileSync(path.join(f.root, 'photo.png'), f.binary);
  fs.writeFileSync(path.join(f.root, 'empty.png'), Buffer.alloc(0));
  fs.writeFileSync(path.join(f.root, 'log.txt'), Array.from({ length: 500 }, (_, i) => 'line-' + i).join('\n') + '\n');
  fs.writeFileSync(path.join(f.root, 'config.json'), '{"secret":true}');
  fs.writeFileSync(path.join(f.root, 'disc.bin'), 'not readable');
  fs.writeFileSync(path.join(f.outside, 'secret.png'), 'outside');
  fs.symlinkSync(path.join(f.outside, 'secret.png'), path.join(f.root, 'escape.png'));
  return f;
}

test('binary stat and bounded chunks reassemble with the expected SHA-256', async (t) => {
  const f = fixture(t);
  const stat = await f.registry.call('files_stat', { root: 'artifacts', path: 'photo.png' }, f.context);
  assert.equal(stat.size, f.binary.length);
  assert.equal(stat.sha256, crypto.createHash('sha256').update(f.binary).digest('hex'));
  assert.equal(stat.mimeType, 'image/png');
  const chunks = [];
  let offset = 0;
  let eof = false;
  while (!eof) {
    const chunk = await f.registry.call('files_read_chunk', { root: 'artifacts', path: 'photo.png', offset, length: 131072 }, f.context);
    assert.equal(chunk.offset, offset);
    chunks.push(Buffer.from(chunk.data, 'base64'));
    offset = chunk.nextOffset;
    eof = chunk.eof;
  }
  assert.equal(chunks.length, 3);
  assert.deepEqual(Buffer.concat(chunks), f.binary);
  const empty = await f.registry.call('files_read_chunk', { root: 'artifacts', path: 'empty.png' }, f.context);
  assert.equal(empty.bytes, 0);
  assert.equal(empty.eof, true);
  assert.equal(empty.data, '');
});

test('text windows use line offsets and directory listing does not follow symlinks', async (t) => {
  const f = fixture(t);
  const window = await f.registry.call('files_read_text', { root: 'artifacts', path: 'log.txt', offset: 100, limit: 25 }, f.context);
  assert.equal(window.lineCount, 500);
  assert.equal(window.lines[0], 'line-100');
  assert.equal(window.lines[24], 'line-124');
  assert.equal(window.nextOffset, 125);
  assert.equal(window.eof, false);
  const last = await f.registry.call('files_read_text', { root: 'artifacts', path: 'log.txt', offset: 490, limit: 20 }, f.context);
  assert.equal(last.lines.length, 10);
  assert.equal(last.eof, true);
  const listing = await f.registry.call('files_list', { root: 'artifacts' }, f.context);
  assert.equal(listing.entries.find((entry) => entry.name === 'escape.png').type, 'symlink');
  assert.ok(listing.entries.some((entry) => entry.name === 'photo.png' && entry.size === f.binary.length));
});

test('traversal, absolute paths, sensitive files and symlink escapes fail closed', async (t) => {
  const f = fixture(t);
  for (const filePath of ['../outside/secret.png', '/etc/passwd', 'config.json', 'disc.bin', 'escape.png', 'missing.png']) {
    await assert.rejects(f.registry.call('files_stat', { root: 'artifacts', path: filePath }, f.context), undefined, filePath);
  }
  await assert.rejects(f.registry.call('files_stat', { root: 'unknown', path: 'photo.png' }, f.context), /Unknown root/);
  await assert.rejects(f.registry.call('files_read_chunk', { root: 'artifacts', path: 'photo.png', length: 131073 }, f.context), /length/);
  f.config.textBytes = 1024;
  await assert.rejects(f.registry.call('files_read_text', { root: 'artifacts', path: 'log.txt', limit: 1000 }, f.context), /response limit/);
  f.config.maxFileBytes = 1024;
  await assert.rejects(f.registry.call('files_stat', { root: 'artifacts', path: 'photo.png' }, f.context), /size limit/);
});
