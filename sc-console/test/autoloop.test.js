'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const startAutoloop = require('../autoloop');

function packageFor(version) {
  return 'Xan.Tiramisu_' + version + '_x64__x81jywntpvgne';
}

function harness(t, options) {
  const opts = options || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-autoloop-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const releaseVersion = opts.releaseVersion || '0.2.54.49';
  let consoleVersion = Object.prototype.hasOwnProperty.call(opts, 'consoleVersion') ? opts.consoleVersion : '0.2.54.48';
  const statePath = path.join(dir, 'autoloop.json');
  const initialState = Object.assign({
    enabled: false,
    repo: 'BrookLP-hub/Tiramisu',
    game: 'severedchains',
    runSeconds: 0,
    pollMinutes: 5,
    saveRoot: dir,
    installedVersion: '',
    maxRetries: 3
  }, opts.state || {});
  fs.writeFileSync(statePath, JSON.stringify(initialState));
  const logFile = path.join(dir, 'tiramisu.log');
  fs.writeFileSync(logFile, '---- tiramisu session ----\ntiramisu boot: pkg=' + packageFor(releaseVersion) + '\n');
  const msix = path.join(dir, 'Tiramisu.msix');
  const cer = path.join(dir, 'dev.cer');
  fs.writeFileSync(msix, 'msix');
  fs.writeFileSync(cer, 'cer');
  const calls = { latest: 0, download: 0, install: 0, launch: 0, post: 0, pull: 0 };
  const xbox = {
    listApps: async function () {
      return { apps: consoleVersion ? [{ fullName: packageFor(consoleVersion), familyName: 'Xan.Tiramisu_x81jywntpvgne', rid: 'Xan.Tiramisu_x81jywntpvgne!App' }] : [] };
    },
    killApp: async function () { return { ok: true }; },
    installAppx: async function () {
      calls.install += 1;
      if (opts.installUpdates !== false) consoleVersion = releaseVersion;
      return { ok: true, message: 'Install-State Code 0' };
    },
    pushPath: async function () { return { ok: true }; },
    launchApp: async function () { calls.launch += 1; return { ok: true }; },
    pullLogs: async function () {
      calls.pull += 1;
      if (opts.noLogs) return { files: [], dir: dir, message: '0 Dateien' };
      return { files: [{ ok: true, name: 'tiramisu.log', local: logFile, size: fs.statSync(logFile).size }], dir: dir, message: '1 Datei' };
    }
  };
  const api = startAutoloop({
    persistDir: dir,
    xboxApi: xbox,
    xboxCfg: { host: '192.0.2.1:11443' },
    botCfg: {},
    automaticAllowed: opts.automaticAllowed === true,
    scheduleTimers: false,
    sleep: async function () {},
    latestRelease: async function () {
      calls.latest += 1;
      return { tag: 'v' + releaseVersion, assets: [] };
    },
    downloadAssets: async function () {
      calls.download += 1;
      return [msix, cer];
    },
    tiramisuPoll: async function () { return true; },
    tiramisuPost: async function () {
      calls.post += 1;
      if (opts.gameStartFails) throw new Error('HTTP 500 launch failed');
      return '';
    }
  });
  return {
    api: api,
    calls: calls,
    dir: dir,
    releaseVersion: releaseVersion,
    readState: function () { return JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  };
}

test('package version parser reads the real package identity', function () {
  assert.equal(startAutoloop.versionFromPackageFullName(packageFor('0.2.54.49')), '0.2.54.49');
  assert.equal(startAutoloop.versionFromPackageFullName('invalid'), '');
  assert.equal(startAutoloop.cmpVersion('v0.2.54.50', '0.2.54.49') > 0, true);
});

test('automation fails closed even when persisted state says enabled', async function (t) {
  const h = harness(t, { state: { enabled: true, installedVersion: '0.2.54.49' } });
  assert.equal(h.api.status().automaticAllowed, false);
  assert.equal(h.api.status().enabled, false);
  assert.equal(h.api.status().configuredEnabled, true);
  assert.throws(function () { h.api.setEnabled(true); }, /SC_AUTOLOOP=1/);
  assert.equal(await h.api.pollOnce(), null);
  assert.equal(h.calls.latest, 0);
});

test('false WDP success cannot start or mark a new version installed', async function (t) {
  const h = harness(t, { installUpdates: false });
  const result = await h.api.runRound('test');
  const state = h.readState();
  assert.equal(result.ok, false);
  assert.match(result.error, /Paketversions-Mismatch/);
  assert.equal(state.installedVersion, '0.2.54.48');
  assert.equal(state.lastRun.ok, false);
  assert.equal(state.lastRun.version, '0.2.54.49');
  assert.equal(h.calls.launch, 0);
  assert.equal(h.calls.post, 0);
  assert.equal(h.calls.pull, 0);
});

test('manual diagnostics work while automation is locked', async function (t) {
  const h = harness(t);
  const result = await h.api.runRound('manual');
  const state = h.readState();
  assert.equal(result.ok, true);
  assert.equal(state.installedVersion, h.releaseVersion);
  assert.equal(state.lastRun.ok, true);
  assert.equal(state.lastRun.versionVerified, true);
  assert.equal(state.lastRun.pulledFiles, 1);
  assert.equal(h.calls.post, 1);
});

test('same verified version is not reinstalled', async function (t) {
  const h = harness(t, { consoleVersion: '0.2.54.49' });
  const result = await h.api.runRound('manual');
  assert.equal(result.ok, true);
  assert.equal(h.calls.install, 0);
  assert.equal(h.calls.download, 0);
});

test('missing logs make the round unsuccessful with structured warnings', async function (t) {
  const h = harness(t, { noLogs: true });
  const result = await h.api.runRound('manual');
  const state = h.readState();
  assert.equal(result.ok, false);
  assert.equal(state.lastRun.ok, false);
  assert.equal(state.lastRun.versionVerified, true);
  assert.equal(state.lastRun.pulledFiles, 0);
  assert.equal(state.lastRun.warnings.length >= 2, true);
});

test('failed game start makes the round unsuccessful even with logs', async function (t) {
  const h = harness(t, { gameStartFails: true });
  const result = await h.api.runRound('manual');
  const state = h.readState();
  assert.equal(result.ok, false);
  assert.equal(state.lastRun.ok, false);
  assert.equal(state.lastRun.pulledFiles, 1);
  assert.match(state.lastRun.gameStart, /fehlgeschlagen/);
  assert.equal(state.lastRun.warnings.some(function (warning) { return warning.includes('Spielstart'); }), true);
});

test('poll compares the release with the console instead of trusting state', async function (t) {
  const h = harness(t, {
    automaticAllowed: true,
    state: { enabled: true, installedVersion: '0.2.54.49' }
  });
  const result = await h.api.pollOnce();
  assert.equal(result.ok, true);
  assert.equal(h.calls.latest, 2);
  assert.equal(h.calls.download, 1);
  assert.equal(h.readState().installedVersion, '0.2.54.49');
});

test('poll skips automation when the console version is unreadable', async function (t) {
  const h = harness(t, {
    automaticAllowed: true,
    consoleVersion: null,
    state: { enabled: true, installedVersion: '' }
  });
  assert.equal(await h.api.pollOnce(), null);
  assert.equal(h.calls.latest, 1);
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.install, 0);
});
