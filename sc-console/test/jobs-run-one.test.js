'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const SOURCE_ROOT = path.join(__dirname, '..');
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-run-one-tests-'));
const SOURCE_JOBS = path.join(SOURCE_ROOT, 'jobs');
fs.cpSync(SOURCE_JOBS, path.join(TEMP_ROOT, 'jobs'), {
  recursive: true,
  filter: function (source) {
    const relative = path.relative(SOURCE_JOBS, source);
    return !/^(pending\.json|done-.*|result\.json)$/.test(relative);
  }
});
for (const name of fs.readdirSync(SOURCE_ROOT)) {
  if (name.endsWith('.js')) fs.copyFileSync(path.join(SOURCE_ROOT, name), path.join(TEMP_ROOT, name));
}
const runOne = require(path.join(TEMP_ROOT, 'jobs', 'run-one.js'));
const PENDING = path.join(TEMP_ROOT, 'jobs', 'pending.json');
process.once('exit', function () { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }); });

function cleanup() {
  for (const f of fs.readdirSync(path.join(TEMP_ROOT, 'jobs'))) {
    if (/^(pending|done-|result)/.test(f)) {
      try { fs.unlinkSync(path.join(TEMP_ROOT, 'jobs', f)); } catch (e) {}
    }
  }
}

function makeXboxApi(calls, lockedFirstRead) {
  let firstRead = true;
  return {
    killApp: async function (cfg, pfn) { calls.kill.push(pfn); return { ok: true }; },
    installAppx: async function (cfg, files) { calls.install.push(files); return { ok: true, files: files.length }; },
    launchApp: async function (cfg, rid, fam, pfn) { calls.launch.push(pfn); return { ok: true, message: 'gestartet ' + pfn }; },
    readFile: async function (cfg, folder, pfn, sub, name) {
      if (lockedFirstRead && firstRead) { firstRead = false; throw new Error('Portal HTTP 423: locked'); }
      calls.log.push({ pfn: pfn, sub: sub, name: name });
      return { content: 'SCUWPP_PROBE stage=ok' };
    },
    screenshot: async function (cfg, out) { calls.shot.push(out); return { ok: true }; }
  };
}

test('run-one: ohne pending.json kein Lauf und keine Fehler', async function () {
  cleanup();
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const r = await runOne({ xboxApi: makeXboxApi(calls), xboxCfg: {} }).run();
  assert.equal(r.ran, false);
  assert.equal(calls.install.length, 0);
  cleanup();
});

test('run-one: Hash-Gate blockt abweichenden SHA und entfernt pending.json', async function () {
  cleanup();
  const msixPath = path.join(os.tmpdir(), 'job-msix.bin');
  fs.writeFileSync(msixPath, 'payload-0.1.0.3');
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-hash-gate',
    msixPath: msixPath,
    expectedSha256: crypto.createHash('sha256').update('anders').digest('hex'),
    packageFullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2',
    packageFamilyName: 'SCUWPP.Probe_jgt2thyfy5ex2',
    waitMs: 1
  }));
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const r = await runOne({ xboxApi: makeXboxApi(calls), xboxCfg: {} }).run();
  assert.equal(r.ok, false);
  assert.match(r.error, /HASH-STIMMT-NICHT/);
  assert.equal(calls.install.length, 0);
  assert.equal(fs.existsSync(PENDING), false);
  assert.ok(fs.readdirSync(path.join(TEMP_ROOT, 'jobs')).some(f => /^done-/.test(f)));
  cleanup();
  fs.unlinkSync(msixPath);
});

test('run-one: korrekter Hash -> kill/install/launch/log/screenshot, One-Shot', async function () {
  cleanup();
  const msixPath = path.join(os.tmpdir(), 'job-msix.bin');
  fs.writeFileSync(msixPath, 'payload-0.1.0.3');
  const sha = crypto.createHash('sha256').update('payload-0.1.0.3').digest('hex');
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-voller-lauf',
    msixPath: msixPath,
    expectedSha256: sha,
    killPackageFullName: 'SCUWPP.Probe_0.1.0.2_x64__jgt2thyfy5ex2',
    packageFullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2',
    packageFamilyName: 'SCUWPP.Probe_jgt2thyfy5ex2',
    logSubPath: 'LocalState/SCUWPP/probe',
    logFileName: 'scuwpp_probe.log',
    waitMs: 1
  }));
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const r = await runOne({ xboxApi: makeXboxApi(calls), xboxCfg: {} }).run();
  assert.equal(r.ok, true);
  assert.deepEqual(calls.kill, ['SCUWPP.Probe_0.1.0.2_x64__jgt2thyfy5ex2']);
  assert.equal(calls.install.length, 1);
  assert.deepEqual(calls.launch, ['SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2']);
  assert.equal(calls.log.length, 1);
  assert.equal(calls.shot.length, 1);
  assert.match(r.logContent, /stage=ok/);
  const result = JSON.parse(fs.readFileSync(path.join(TEMP_ROOT, 'jobs', 'result.json'), 'utf8'));
  assert.equal(result.ok, true);
  const second = await runOne({ xboxApi: makeXboxApi(calls), xboxCfg: {} }).run();
  assert.equal(second.ran, false);
  cleanup();
  fs.unlinkSync(msixPath);
});

test('run-one: killAfterWait holt das gesperrte Log nach dem Force-Stop', async function () {
  cleanup();
  const msixPath = path.join(os.tmpdir(), 'job-msix.bin');
  fs.writeFileSync(msixPath, 'payload-0.1.0.3');
  const sha = crypto.createHash('sha256').update('payload-0.1.0.3').digest('hex');
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-kill-after-wait',
    msixPath: msixPath,
    expectedSha256: sha,
    killPackageFullName: 'SCUWPP.Probe_0.1.0.2_x64__jgt2thyfy5ex2',
    packageFullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2',
    packageFamilyName: 'SCUWPP.Probe_jgt2thyfy5ex2',
    logSubPath: 'LocalState/SCUWPP/probe',
    logFileName: 'scuwpp_probe.log',
    killAfterWait: true,
    waitMs: 1
  }));
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const r = await runOne({ xboxApi: makeXboxApi(calls, true), xboxCfg: {} }).run();
  assert.equal(r.ok, true);
  assert.equal(r.logContent, undefined);
  assert.match(r.logContentAfterKill, /stage=ok/);
  assert.deepEqual(calls.kill.slice(-2), ['SCUWPP.Probe_0.1.0.2_x64__jgt2thyfy5ex2', 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2']);
  assert.equal(calls.log.length, 1);
  const result = JSON.parse(fs.readFileSync(path.join(TEMP_ROOT, 'jobs', 'result.json'), 'utf8'));
  assert.equal(result.ok, true);
  cleanup();
  fs.unlinkSync(msixPath);
});

test('run-one: mode log killt ohne Installation und liest das Log', async function () {
  cleanup();
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-log-only',
    mode: 'log',
    killPackageFullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2',
    packageFullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2',
    logSubPath: 'LocalState/SCUWPP/probe',
    logFileName: 'scuwpp_probe.log'
  }));
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const r = await runOne({ xboxApi: makeXboxApi(calls), xboxCfg: {} }).run();
  assert.equal(r.ok, true);
  assert.equal(calls.install.length, 0);
  assert.equal(calls.launch.length, 0);
  assert.deepEqual(calls.kill, ['SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2', 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2']);
  assert.match(r.logContent, /stage=ok/);
  cleanup();
});

test('run-one: release mode installs before the injected controlled raw boot', async function () {
  cleanup();
  const order = [];
  const sha = crypto.createHash('sha256').update('release-msix').digest('hex');
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-release-raw-boot',
    mode: 'sc-release-raw-boot',
    releaseTag: 'v0.2.54.69',
    msixUrl: 'https://example.invalid/Tiramisu.msix',
    certUrl: 'https://example.invalid/dev.cer',
    expectedSha256: sha,
    rawBoot: {
      skipRawPush: true,
      expectedJarSha256: 'f6bd71b91efd5a7f2679ca10640b2f63bc11671a474c53a80ee99626a4c89e4a'
    }
  }));
  const deps = {
    downloadFile: async function (url, dest) {
      order.push('download:' + url);
      fs.writeFileSync(dest, url.endsWith('.msix') ? 'release-msix' : 'release-cert');
    },
    rawBootRun: async function (ctx, job, out) {
      order.push('boot');
      assert.equal(job.skipRawPush, true);
      out.ok = true;
      return out;
    }
  };
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const xboxApi = makeXboxApi(calls);
  const originalInstall = xboxApi.installAppx;
  xboxApi.installAppx = async function (cfg, files) {
    order.push('install');
    return originalInstall(cfg, files);
  };
  const r = await runOne({ xboxApi: xboxApi, xboxCfg: {}, releaseRawBootDeps: deps }).run();
  assert.equal(r.ok, true);
  assert.equal(r.msixSha256, sha);
  assert.deepEqual(order, [
    'download:https://example.invalid/Tiramisu.msix',
    'download:https://example.invalid/dev.cer',
    'install',
    'boot'
  ]);
  assert.equal(calls.install.length, 1);
  assert.equal(fs.existsSync(calls.install[0][0]), false);
  cleanup();
});
