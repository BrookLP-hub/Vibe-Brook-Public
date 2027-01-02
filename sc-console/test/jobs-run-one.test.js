'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const runOne = require('../jobs/run-one.js');

const PENDING = path.join(__dirname, '..', 'jobs', 'pending.json');
const PENDING_BACKUP = PENDING + '.test-backup';
if (fs.existsSync(PENDING)) fs.renameSync(PENDING, PENDING_BACKUP);

function cleanup() {
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'jobs'))) {
    if (f === 'pending.json' || /^done-/.test(f) || /^result/.test(f)) {
      try { fs.unlinkSync(path.join(__dirname, '..', 'jobs', f)); } catch (e) {}
    }
  }
}

test.after(function () {
  cleanup();
  if (fs.existsSync(PENDING_BACKUP)) fs.renameSync(PENDING_BACKUP, PENDING);
});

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
  assert.ok(fs.readdirSync(path.join(__dirname, '..', 'jobs')).some(f => /^done-/.test(f)));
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
  const result = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'jobs', 'result.json'), 'utf8'));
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
  const result = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'jobs', 'result.json'), 'utf8'));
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

test('run-one: dw1-native-release dispatches the pinned private boot job', async function () {
  cleanup();
  const asset = function (name, content) {
    return {
      name: name,
      digest: 'sha256:' + crypto.createHash('sha256').update(content).digest('hex'),
      url: 'https://api.github.com/repos/BrookLP-hub/BrookLP-hub-DW1UWPP-Engine/releases/assets/' + name
    };
  };
  const release = {
    tag_name: 'dw1-8773520',
    draft: false,
    assets: [
      asset('Microsoft.VCLibs.140.00_14.0.33519.0_x64__8wekyb3d8bbwe.appx', 'framework'),
      asset('DW1UWP.msix', 'msix'),
      asset('DW1UWP-dev.cer', 'cert')
    ]
  };
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-dw1-native',
    mode: 'dw1-native-release',
    repo: 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine',
    tag: 'dw1-8773520'
  }));
  const calls = { kill: [], install: [], launch: [], log: [], shot: [] };
  const locks = [];
  let lockReleases = 0;
  const r = await runOne({
    xboxApi: makeXboxApi(calls),
    xboxCfg: {},
    latestRelease: async function () { return release; },
    runProbe: async function (ctx, repo, probe) {
      assert.equal(repo, 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine');
      assert.equal(probe.forcedMode, 'boot');
      assert.ok(probe.resultFiles.includes('dw1-native-result.json'));
      return { ok: true, steps: ['native boot tested'], resultFiles: {} };
    },
    acquireXboxLock: async function (owner) {
      locks.push(owner);
      return function () { lockReleases++; };
    }
  }).run();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.tag, 'dw1-8773520');
  assert.equal(r.record.ok, true);
  assert.deepEqual(locks, ['dw1-native-boot']);
  assert.equal(lockReleases, 1);
  assert.equal(calls.install.length, 0);
  assert.equal(fs.existsSync(PENDING), false);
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

test('dw1-kill-only stops only the newest DW1UWP package and releases the lock', async function () {
  const calls = [];
  const locks = [];
  let lockReleases = 0;
  const xboxApi = {
    listApps: async function () {
      calls.push('list');
      return { apps: [
        { fullName: 'BrookLP-hub.DW1UWP_0.1.17.0_x64__aysdzfxtv0dtw', familyName: 'BrookLP-hub.DW1UWP_aysdzfxtv0dtw' },
        { fullName: 'BrookLP-hub.DW1UWP_0.1.18.0_x64__aysdzfxtv0dtw', familyName: 'BrookLP-hub.DW1UWP_aysdzfxtv0dtw' },
        { fullName: 'SCUWPP.Probe_0.1.0.3_x64__jgt2thyfy5ex2', familyName: 'SCUWPP.Probe_jgt2thyfy5ex2' }
      ] };
    },
    killApp: async function (cfg, pfn) { calls.push('kill:' + pfn); return { ok: true }; },
    installAppx: async function () { throw new Error('install verboten'); },
    launchApp: async function () { throw new Error('launch verboten'); },
    screenshot: async function () { throw new Error('screenshot verboten'); },
    readFile: async function () { throw new Error('read verboten'); }
  };
  const result = await require('../jobs/dw1-kill-only.js').run({
    xboxApi: xboxApi,
    xboxCfg: {},
    acquireXboxLock: async function (owner) {
      locks.push(owner);
      return function () { lockReleases++; };
    }
  }, { family: 'BrookLP-hub.DW1UWP' });
  assert.equal(result.ok, true);
  assert.equal(result.stopped, true);
  assert.deepEqual(calls, ['list', 'kill:BrookLP-hub.DW1UWP_0.1.18.0_x64__aysdzfxtv0dtw']);
  assert.deepEqual(locks, ['dw1-kill-only']);
  assert.equal(lockReleases, 1);
});

test('dw1-kill-only rejects every other package family before Xbox access', async function () {
  let accessed = false;
  await assert.rejects(require('../jobs/dw1-kill-only.js').run({
    xboxApi: { listApps: async function () { accessed = true; return []; } },
    xboxCfg: {}
  }, { family: 'SCUWPP.Probe' }), /nur fuer BrookLP-hub\.DW1UWP/);
  assert.equal(accessed, false);
});

test('run-one: dw1-kill-only dispatches one stop without install launch log or screenshot', async function () {
  cleanup();
  fs.writeFileSync(PENDING, JSON.stringify({
    name: 'test-dw1-kill-only',
    mode: 'dw1-kill-only',
    family: 'BrookLP-hub.DW1UWP'
  }));
  const calls = [];
  const xboxApi = {
    listApps: async function () {
      calls.push('list');
      return { apps: [{ fullName: 'BrookLP-hub.DW1UWP_0.1.18.0_x64__aysdzfxtv0dtw', familyName: 'BrookLP-hub.DW1UWP_aysdzfxtv0dtw' }] };
    },
    killApp: async function (cfg, pfn) { calls.push('kill:' + pfn); return { ok: true }; },
    installAppx: async function () { throw new Error('install verboten'); },
    launchApp: async function () { throw new Error('launch verboten'); },
    screenshot: async function () { throw new Error('screenshot verboten'); },
    readFile: async function () { throw new Error('read verboten'); }
  };
  const result = await runOne({ xboxApi: xboxApi, xboxCfg: {} }).run();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.stopped, true);
  assert.deepEqual(calls, ['list', 'kill:BrookLP-hub.DW1UWP_0.1.18.0_x64__aysdzfxtv0dtw']);
  assert.equal(fs.existsSync(PENDING), false);
  cleanup();
});
