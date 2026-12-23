'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const autoloop = require('../autoloop.js');

test('Fix 92c mods placeholder creates mods/placeholder.txt and is idempotent', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mods-'));
  const modsDir = path.join(dir, 'sc-mods', 'mods');
  const keep = autoloop.ensureModsPlaceholder(modsDir);
  assert.equal(path.basename(keep), 'placeholder.txt');
  assert.ok(fs.statSync(keep).isFile());
  assert.equal(fs.statSync(keep).size, 0);
  assert.equal(path.basename(path.dirname(keep)), 'mods');
  const before = fs.statSync(keep).mtimeMs;
  autoloop.ensureModsPlaceholder(modsDir);
  assert.equal(fs.statSync(keep).mtimeMs, before);
});
