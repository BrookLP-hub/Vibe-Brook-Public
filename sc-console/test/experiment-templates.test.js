'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const TEMPLATE_DIR = path.join(__dirname, '..', 'jobs', 'templates');

function loadTemplates() {
  return fs.readdirSync(TEMPLATE_DIR).filter(function (name) { return name.endsWith('.json'); }).sort().map(function (name) {
    return { name: name, job: JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, name), 'utf8')) };
  });
}

test('experiment templates are valid, unique and fail closed on installation', function () {
  const templates = loadTemplates();
  assert.equal(templates.length, 3);
  assert.equal(new Set(templates.map(function (entry) { return entry.job.name; })).size, 3);
  assert.equal(new Set(templates.map(function (entry) { return entry.job.rawBoot.token; })).size, 3);
  for (const entry of templates) {
    assert.equal(entry.job.mode, 'sc-release-raw-boot');
    assert.equal(entry.job.releaseTag, 'v0.2.54.72');
    assert.equal(entry.job.skipInstallIfPresent, true);
    assert.match(entry.job.expectedSha256, /^[0-9a-f]{64}$/);
    assert.equal(entry.job.rawBoot.skipRawPush, true);
    assert.match(entry.job.rawBoot.expectedJarSha256, /^[0-9a-f]{64}$/);
    assert.equal(entry.job.rawBoot.freshLogs, true);
  }
});

test('experiment templates make GC explicit and vary only the intended CPU setting', function () {
  const templates = loadTemplates();
  const byName = new Map(templates.map(function (entry) { return [entry.name, entry.job.rawBoot.extraJvmArgs]; }));
  assert.equal(byName.get('sc-072-explicit-serial-onecpu.json'), '-XX:-ClassUnloading -XX:ActiveProcessorCount=1 -XX:+UseSerialGC');
  assert.equal(byName.get('sc-072-explicit-g1-onecpu.json'), '-XX:-ClassUnloading -XX:ActiveProcessorCount=1 -XX:+UseG1GC');
  assert.equal(byName.get('sc-072-explicit-serial-defaultcpu.json'), '-XX:-ClassUnloading -XX:+UseSerialGC');
  for (const args of byName.values()) {
    assert.equal((args.match(/-XX:\+Use(?:Serial|G1)GC/g) || []).length, 1);
  }
});

test('experiment matrix documents every inactive template', function () {
  const document = fs.readFileSync(path.join(__dirname, '..', 'artifacts', 'serial-reflections', 'experiment-matrix.md'), 'utf8');
  for (const entry of loadTemplates()) assert.ok(document.includes(entry.name));
  assert.ok(document.includes('noch nicht ausgeführte'));
});
