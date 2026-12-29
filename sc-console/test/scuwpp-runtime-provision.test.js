'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const provision = require('../jobs/scuwpp-runtime-provision.js');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function testFiles() {
  return [
    { path: 'gfx/fonts/default.json', sha256: sha('font'), content: 'font' },
    { path: 'gfx/shaders/simple.fsh', sha256: sha('shader'), content: 'shader' }
  ];
}

function walk(root, current, output) {
  const dir = current ? path.join(root, current) : root;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = current ? current + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(root, relative, output);
    else output.push(relative);
  }
  return output;
}

function makeHarness(root, files) {
  const remote = new Map();
  const calls = { listApps: 0, downloads: [], pushes: [], reads: [], releases: 0, sleeps: [] };
  const apps = [
    { name: 'SCUWPP Probe', fullName: 'SCUWPP.Probe_0.1.0.9_x64__jgt2thyfy5ex2', familyName: 'SCUWPP.Probe_jgt2thyfy5ex2', rid: 'App' },
    { name: 'SCUWPP Spike 1', fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.39.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba', rid: 'App' },
    { name: 'SCUWPP GL Probe', fullName: 'BrookLP-hub.SCUWPPGLProbe_0.1.22.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPGLProbe_khq91b3d51dba', rid: 'App' },
    { name: 'SCUWPP Audio Probe', fullName: 'BrookLP-hub.SCUWPPAudioProbe_0.1.6.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPAudioProbe_khq91b3d51dba', rid: 'App' }
  ];
  const ctx = {
    persistDir: root,
    runtimeFiles: files,
    xboxCfg: {},
    sleep: async function (ms) { calls.sleeps.push(ms); },
    acquireXboxLock: async function () { return function () { calls.releases += 1; }; },
    downloadFile: async function (url, dest) {
      calls.downloads.push(url);
      const file = files.find(function (entry) { return url.endsWith('/' + entry.path); });
      if (!file) throw new Error('Unerwarteter Download: ' + url);
      fs.writeFileSync(dest, file.content);
    },
    xboxApi: {
      listApps: async function () { calls.listApps += 1; return { apps: apps }; },
      listFiles: async function () { return { items: [] }; },
      pushPath: async function (cfg, source, pfn, dest, makePath, folder) {
        calls.pushes.push({ source: source, pfn: pfn, dest: dest, makePath: makePath, folder: folder });
        for (const relative of walk(source, '', [])) {
          remote.set('gfx/' + relative, fs.readFileSync(path.join(source, relative)));
        }
        return { ok: true };
      },
      readFileFull: async function (cfg, folder, pfn, sub, name, local) {
        const key = (sub ? sub + '/' : '') + name;
        calls.reads.push(key);
        if (!remote.has(key)) throw new Error('Datei fehlt: ' + key);
        fs.writeFileSync(local, remote.get(key));
        return { ok: true, local: local };
      }
    }
  };
  return { ctx: ctx, calls: calls, remote: remote };
}

test('Runtime-Manifest enthaelt genau die 15 gepinnten Desktop-Dateien', function () {
  assert.equal(provision.RUNTIME_FILES.length, 15);
  assert.equal(new Set(provision.RUNTIME_FILES.map(function (file) { return file.path; })).size, 15);
  assert.ok(provision.RUNTIME_FILES.some(function (file) { return file.path === 'gfx/fonts/default.png'; }));
  for (const file of provision.RUNTIME_FILES) {
    assert.doesNotThrow(function () { provision.validateRuntimeFile(file); });
    assert.match(provision.runtimeUrl(file), new RegExp(provision.RUNTIME_PIN));
  }
});

test('Provisionierung waehlt GL Probe, setzt ein Minuten-Polling und verifiziert die Xbox-Kopien', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const files = testFiles();
  const harness = makeHarness(root, files);
  const outputPath = path.join(root, 'result.json');
  fs.writeFileSync(path.join(root, 'scuwpp-probe-autoloop.json'), JSON.stringify({
    enabled: true,
    pollMinutes: 5,
    retries: 3,
    lastFailedTag: 'spike4-7d5d529',
    completedTag: 'spike4-850ef80'
  }));
  const job = { id: 'test-provision', pollMinutes: 1, resetProbeRetries: true, listPaths: [], outputPath: outputPath };
  const out = { steps: [] };
  const result = await provision.run(harness.ctx, job, out);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.packages.length, 4);
  assert.equal(result.target.fullName, 'BrookLP-hub.SCUWPPGLProbe_0.1.22.0_x64__khq91b3d51dba');
  assert.equal(result.verified, 2);
  assert.equal(harness.calls.downloads.length, 2);
  assert.equal(harness.calls.pushes.length, 1);
  assert.equal(harness.calls.pushes[0].dest, '');
  assert.equal(harness.calls.pushes[0].makePath, true);
  assert.equal(harness.calls.pushes[0].folder, 'LocalAppData');
  assert.deepEqual(Array.from(harness.remote.keys()).sort(), ['gfx/fonts/default.json', 'gfx/shaders/simple.fsh']);
  const savedState = JSON.parse(fs.readFileSync(path.join(root, 'scuwpp-probe-autoloop.json'), 'utf8'));
  assert.equal(savedState.pollMinutes, 1);
  assert.equal(savedState.retries, 0);
  assert.equal(savedState.lastFailedTag, '');
  assert.equal(savedState.completedTag, 'spike4-850ef80');
  assert.equal(savedState.enabled, true);
  assert.equal(result.probeSettings.previous.pollMinutes, 5);
  assert.equal(harness.calls.releases, 1);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).verified, 2);

  const repeated = await provision.run(harness.ctx, job, { steps: [] });
  assert.equal(repeated.skipped, true);
  assert.equal(harness.calls.listApps, 1);
  assert.equal(harness.calls.downloads.length, 2);
  assert.equal(harness.calls.releases, 1);
});

test('Ein Download-Hashfehler blockiert jeden Xbox-Push und gibt den Lock frei', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const files = testFiles();
  files[0].sha256 = sha('anderer Inhalt');
  const harness = makeHarness(root, files);
  const outputPath = path.join(root, 'result.json');
  await assert.rejects(provision.run(harness.ctx, { id: 'test-hash', listPaths: [], outputPath: outputPath }, { steps: [] }), /HASH-STIMMT-NICHT/);
  assert.equal(harness.calls.pushes.length, 0);
  assert.equal(harness.calls.releases, 1);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).ok, false);
});

test('Ein Hashfehler der Xbox-Ruecklesung verhindert den Erfolgsstatus', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const files = testFiles();
  const harness = makeHarness(root, files);
  const pushPath = harness.ctx.xboxApi.pushPath;
  harness.ctx.xboxApi.pushPath = async function () {
    const result = await pushPath.apply(null, arguments);
    harness.remote.set('gfx/shaders/simple.fsh', Buffer.from('veraendert'));
    return result;
  };
  const outputPath = path.join(root, 'result.json');
  await assert.rejects(provision.run(harness.ctx, { id: 'test-remote-hash', listPaths: [], outputPath: outputPath }, { steps: [] }), /Xbox-HASH-STIMMT-NICHT/);
  assert.equal(harness.calls.pushes.length, 1);
  assert.equal(harness.calls.releases, 1);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).ok, false);
});
