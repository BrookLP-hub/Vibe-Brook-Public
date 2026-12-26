'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { compareDirectories, hashFile } = require('../jobs/disc4-diff.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-disc4-diff-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const oldRoot = path.join(root, 'old');
  const newRoot = path.join(root, 'new');
  fs.mkdirSync(path.join(oldRoot, 'nested'), { recursive: true });
  fs.mkdirSync(path.join(newRoot, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'same.bin'), 'same');
  fs.writeFileSync(path.join(newRoot, 'same.bin'), 'same');
  fs.writeFileSync(path.join(oldRoot, 'nested', 'child.bin'), 'child');
  fs.writeFileSync(path.join(newRoot, 'nested', 'child.bin'), 'child');
  fs.writeFileSync(path.join(oldRoot, 'report.json'), 'old report');
  fs.writeFileSync(path.join(newRoot, 'report.json'), 'new report');
  return { oldRoot: oldRoot, newRoot: newRoot };
}

test('disc4 diff accepts identical trees and ignores report.json', async function (t) {
  const roots = fixture(t);
  const result = await compareDirectories(roots.oldRoot, roots.newRoot);
  assert.equal(result.ok, true);
  assert.equal(result.identical, true);
  assert.equal(result.differenceCount, 0);
  assert.equal(result.hashedFiles, 2);
  assert.deepEqual(result.excluded, ['report.json']);
});

test('disc4 diff reports missing, size and content differences', async function (t) {
  const roots = fixture(t);
  fs.writeFileSync(path.join(roots.oldRoot, 'old-only.bin'), 'old');
  fs.writeFileSync(path.join(roots.newRoot, 'new-only.bin'), 'new');
  fs.writeFileSync(path.join(roots.oldRoot, 'size.bin'), 'a');
  fs.writeFileSync(path.join(roots.newRoot, 'size.bin'), 'bb');
  fs.writeFileSync(path.join(roots.oldRoot, 'same.bin'), 'old');
  fs.writeFileSync(path.join(roots.newRoot, 'same.bin'), 'new');
  const result = await compareDirectories(roots.oldRoot, roots.newRoot);
  assert.equal(result.identical, false);
  assert.equal(result.differences.missingInNew, 1);
  assert.equal(result.differences.missingInOld, 1);
  assert.equal(result.differences.sizeChanged, 1);
  assert.equal(result.differences.contentChanged, 1);
  assert.equal(result.differenceCount, 4);
  assert.equal(result.examples.contentChanged[0].path, 'same.bin');
});

test('disc4 diff detects type changes', async function (t) {
  const roots = fixture(t);
  fs.rmSync(path.join(roots.newRoot, 'nested'), { recursive: true, force: true });
  fs.writeFileSync(path.join(roots.newRoot, 'nested'), 'now a file');
  const result = await compareDirectories(roots.oldRoot, roots.newRoot);
  assert.equal(result.differences.typeChanged >= 1, true);
  assert.equal(result.identical, false);
});

test('hashFile computes SHA-256', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-disc4-hash-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const file = path.join(root, 'file.bin');
  fs.writeFileSync(file, '123456789');
  assert.equal(await hashFile(file), '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225');
});
