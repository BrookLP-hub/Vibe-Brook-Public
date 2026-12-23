'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const autoloop = require('../autoloop.js');

test('Fix 92d mods placeholder wipes the dir and leaves only placeholder.txt', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mods-'));
  const modsDir = path.join(dir, 'sc-mods', 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  fs.writeFileSync(path.join(modsDir, '.keep'), '');
  fs.writeFileSync(path.join(modsDir, 'stale.txt'), '');
  const keep = autoloop.ensureModsPlaceholder(modsDir);
  assert.equal(path.basename(keep), 'placeholder.txt');
  assert.ok(fs.statSync(keep).isFile());
  assert.deepEqual(fs.readdirSync(modsDir), ['placeholder.txt']);
  autoloop.ensureModsPlaceholder(modsDir);
  assert.deepEqual(fs.readdirSync(modsDir), ['placeholder.txt']);
});
