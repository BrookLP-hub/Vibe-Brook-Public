'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gameArtifact = require('../game-artifact.js');

test('existing-files JAR is staged into the ROM directory', function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-artifact-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const artifacts = path.join(dir, 'artifacts');
  const romDir = path.join(dir, 'Roms');
  fs.mkdirSync(artifacts);
  fs.mkdirSync(romDir);
  fs.writeFileSync(path.join(artifacts, gameArtifact.JAR_NAME), 'new jar');
  fs.writeFileSync(path.join(romDir, gameArtifact.JAR_NAME), 'stale');

  const target = gameArtifact.stageExistingFilesJar(romDir, artifacts);

  assert.equal(target, path.join(romDir, gameArtifact.JAR_NAME));
  assert.equal(fs.readFileSync(target, 'utf8'), 'new jar');
});

test('staging is a no-op when the optional JAR is absent', function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-artifact-missing-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const romDir = path.join(dir, 'Roms');

  assert.equal(gameArtifact.stageExistingFilesJar(romDir, path.join(dir, 'missing')), null);
  assert.equal(fs.existsSync(romDir), false);
});

test('existing-files config merge preserves all other settings', function () {
  const current = '# game config\nwindow_width=1280\nuse_existing_files=false\nlow_memory_unpacker=true\n';
  const updated = gameArtifact.withExistingFilesEnabled(current);

  assert.equal(updated, '# game config\nwindow_width=1280\nuse_existing_files=true\nlow_memory_unpacker=true\n');
});

test('existing-files config merge appends a missing property', function () {
  const updated = gameArtifact.withExistingFilesEnabled('window_height=720\n');

  assert.equal(updated, 'window_height=720\nuse_existing_files=true\n');
});

test('existing-files config merge can disable direct mode without changing other settings', function () {
  const current = 'window_width=1280\nuse_existing_files=true\nlow_memory_unpacker=true\n';
  const updated = gameArtifact.withExistingFilesValue(current, false);

  assert.equal(updated, 'window_width=1280\nuse_existing_files=false\nlow_memory_unpacker=true\n');
});
