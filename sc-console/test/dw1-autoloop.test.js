'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mod = require('../dw1-autoloop.js');
const probes = require('../jobs/scuwpp-probes.js');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function asset(name, content) {
  return { name: name, digest: 'sha256:' + sha(content), size: content.length };
}

function makeRelease(tag, publishedAt) {
  return {
    tag_name: tag,
    published_at: publishedAt || '2026-12-31T04:20:00Z',
    draft: false,
    assets: [
      asset('Microsoft.VCLibs.140.00_14.0.33519.0_x64__8wekyb3d8bbwe.appx', 'framework-' + tag),
      asset('DW1UWP.msix', 'msix-' + tag),
      asset('DW1UWP-dev.cer', 'cert-' + tag),
      asset('dw1-build-info.txt', 'build-' + tag),
      asset('SHA256SUMS.txt', 'sums-' + tag)
    ]
  };
}

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-autoloop-test-'));
}

test('DW1-Releaseauswahl ist unabhaengig von der API-Reihenfolge', function () {
  const older = makeRelease('dw1-b87a6b5', '2026-12-31T03:00:00Z');
  const newer = makeRelease('dw1-93434dc', '2026-12-31T04:00:00Z');
  const draft = makeRelease('dw1-fffffff', '2026-12-31T05:00:00Z');
  draft.draft = true;
  const selected = mod.selectLatestRelease([
    older,
    makeRelease('spike4-93434dc', '2026-12-31T06:00:00Z'),
    draft,
    newer,
    makeRelease('dw1-invalid', '2026-12-31T07:00:00Z')
  ], 'dw1-');
  assert.equal(selected.tag_name, 'dw1-93434dc');
  assert.equal(mod.shaFromTag(selected.tag_name), '93434dc');
  assert.equal(mod.shaFromTag('dw1-xyz'), '');
  assert.equal(mod.shaFromTag('spike4-93434dc'), '');
});

test('DW1-Probekonfiguration enthaelt eigene Dateien, Marker und geprüfte Digests', function () {
  const release = makeRelease('dw1-93434dc');
  const apiUrl = 'https://api.github.com/repos/BrookLP-hub/DW1UWPP/releases/assets/12345';
  release.assets.find(function (item) { return item.name === 'DW1UWP.msix'; }).url = apiUrl;
  const probe = mod.probeFromRelease(release, { runSeconds: 90, screenshotsAtSeconds: [20, 60] });
  assert.equal(probe.tag, 'dw1-93434dc');
  assert.equal(probe.familyPrefix, 'BrookLP-hub.DW1UWP');
  assert.equal(probe.framework.minVersion, '14.0.33519.0');
  assert.equal(probe.framework.expectedSha256, sha('framework-dw1-93434dc'));
  assert.equal(probe.installFramework, false);
  assert.equal(probe.msix.expectedSha256, sha('msix-dw1-93434dc'));
  assert.equal(probe.msix.url, apiUrl);
  assert.equal(probes.assetUrl('BrookLP-hub/DW1UWPP', probe.tag, probe.msix), apiUrl);
  assert.equal(probe.cert.expectedSha256, sha('cert-dw1-93434dc'));
  assert.deepEqual(probe.resultFiles, ['dw1-result.txt', 'dw1-disc-result.json']);
  assert.deepEqual(probe.optionalResultFiles, ['dw1-disc-result.json']);
  assert.deepEqual(probe.successResultFiles, ['dw1-result.txt', 'dw1-disc-result.json']);
  assert.equal(probe.installMaxAttempts, 3);
  assert.equal(probe.installRetryDelayMs, 5000);
  assert.equal(probe.requireInstallSuccess, true);
  assert.equal(probe.markerPrefix, '=== DW1UWP runtime probe end:');
  assert.equal(probe.logFile, 'dw1.log');
  assert.equal(probe.modeFile, 'dw1-probe-mode.txt');
  assert.equal(probe.defaultMode, 'runtime');
  assert.equal(probe.screenshotPrefix, 'dw1');
  assert.deepEqual(probe.failureMarkers, ['DW1UWP-FATAL']);
  assert.deepEqual(probe.successMarkers, ['DW1UWP-RUNTIME-OK', 'DW1UWP-BOOT-PASS']);
  assert.equal(probe.saveRoot, '/storage/emulated/0/XboxLogs/dw1');
  assert.deepEqual(probe.screenshotsAtSeconds, [20, 60]);
  assert.equal(probe.failurePollSeconds, 2);
});

test('DW1-State migriert einmal vom nativen Engine-Repo zum oeffentlichen Data-only-Repo', function () {
  const tmp = temporaryDirectory();
  fs.writeFileSync(path.join(tmp, 'dw1-autoloop.json'), JSON.stringify({
    repo: 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine',
    stateVersion: 2,
    completedTag: 'dw1-8773520',
    lastFailedTag: '(release-query)',
    retries: 99,
    runSeconds: 900
  }));
  const api = mod({ persistDir: tmp, initialPollDelayMs: 3600000, xboxApi: {}, xboxCfg: {}, botCfg: {} });
  try {
    const status = api.status();
    assert.equal(status.repo, 'BrookLP-hub/DW1UWPP');
    assert.equal(status.completedTag, '');
    assert.equal(status.lastFailedTag, '');
    assert.equal(status.retries, 0);
    assert.equal(status.runSeconds, 90);
    api.setSettings({ repo: 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine' });
    assert.equal(api.status().repo, 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine');
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'dw1-autoloop.json'), 'utf8'));
    assert.equal(saved.stateVersion, 3);
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Fehlender DW1-Digest blockiert die Probekonfiguration', function () {
  const release = makeRelease('dw1-93434dc');
  delete release.assets.find(function (item) { return item.name === 'DW1UWP.msix'; }).digest;
  assert.throws(function () { mod.probeFromRelease(release, {}); }, /SHA-256-Digest fehlt/);
});

test('DW1-Autoloop deployed ein Release einmal und gibt den FIFO-Lock frei', async function () {
  const tmp = temporaryDirectory();
  const release = makeRelease('dw1-93434dc');
  const calls = [];
  const locks = [];
  let releases = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return release; },
    runProbe: async function (ctx, repo, probe) {
      calls.push({ repo: repo, probe: probe });
      return {
        ok: true,
        steps: ['MSIX installiert', 'App gestartet', 'Logs gesichert'],
        markers: ['=== DW1UWP runtime probe end: PASS ==='],
        resultFiles: {},
        msixSha256: probe.msix.expectedSha256,
        certSha256: probe.cert.expectedSha256
      };
    },
    acquireXboxLock: async function (owner) {
      locks.push(owner);
      return function () { releases++; };
    },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const first = await api.runRound('auto');
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(api.status().completedTag, 'dw1-93434dc');
    assert.equal(api.status().saveRoot, '/storage/emulated/0/XboxLogs/dw1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].repo, 'BrookLP-hub/DW1UWPP');
    assert.equal(calls[0].probe.msix.expectedSha256, sha('msix-dw1-93434dc'));
    const repeated = await api.runRound('auto');
    assert.equal(repeated.skipped, true);
    assert.equal(calls.length, 1);
    const manual = await api.runRound('manuell');
    assert.equal(manual.ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(locks, ['dw1-auto', 'dw1-auto', 'dw1-auto']);
    assert.equal(releases, 3);
    assert.equal(fs.existsSync(path.join(tmp, 'dw1-autoloop.json')), true);
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DW1-Fehler pausieren nur den aktuellen Tag', async function () {
  const tmp = temporaryDirectory();
  fs.writeFileSync(path.join(tmp, 'dw1-autoloop.json'), JSON.stringify({ maxRetries: 2 }));
  let release = makeRelease('dw1-93434dc');
  let probeCalls = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return release; },
    runProbe: async function () {
      probeCalls++;
      return { ok: false, error: 'Finaler Probe-Marker fehlt', steps: [], markers: [] };
    },
    acquireXboxLock: async function () { return function () {}; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const first = await api.runRound('auto');
    assert.equal(first.ok, false);
    assert.equal(api.status().retries, 1);
    const second = await api.runRound('auto');
    assert.equal(second.ok, false);
    assert.equal(api.status().retries, 2);
    const paused = await api.runRound('auto');
    assert.equal(paused.skipped, true);
    assert.equal(probeCalls, 2);
    release = makeRelease('dw1-3454015');
    const nextTag = await api.runRound('auto');
    assert.equal(nextTag.ok, false);
    assert.equal(probeCalls, 3);
    assert.equal(api.status().retries, 1);
    assert.equal(api.status().lastFailedTag, 'dw1-3454015');
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DW1-Digest-Fehler erreicht den Runner nicht und gibt den Lock frei', async function () {
  const tmp = temporaryDirectory();
  const release = makeRelease('dw1-93434dc');
  delete release.assets.find(function (item) { return item.name === 'DW1UWP-dev.cer'; }).digest;
  let probeCalls = 0;
  let releases = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return release; },
    runProbe: async function () { probeCalls++; return { ok: true }; },
    acquireXboxLock: async function () { return function () { releases++; }; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const result = await api.runRound('auto');
    assert.equal(result.ok, false);
    assert.match(result.error, /SHA-256-Digest/);
    assert.equal(probeCalls, 0);
    assert.equal(releases, 1);
    assert.equal(api.status().lastRun.tag, 'dw1-93434dc');
    assert.equal(api.status().completedTag, '');
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Gemeinsamer Worker akzeptiert DW1-Tags und liest die DW1-Modusdatei', async function () {
  const url = probes.releaseUrl('BrookLP-hub/DW1UWPP', 'dw1-93434dc', 'DW1UWP.msix');
  assert.equal(url, 'https://github.com/BrookLP-hub/DW1UWPP/releases/download/dw1-93434dc/DW1UWP.msix');
  assert.equal(probes.assetUrl('BrookLP-hub/DW1UWPP', 'dw1-93434dc', { asset: 'DW1UWP.msix' }), url);
  assert.throws(function () { probes.assetUrl('BrookLP-hub/DW1UWPP', 'dw1-93434dc', { asset: 'DW1UWP.msix', url: 'https://example.invalid/asset' }); }, /Ungueltige Asset-URL/);
  assert.throws(function () { probes.releaseUrl('BrookLP-hub/DW1UWPP', 'dw1-invalid', 'DW1UWP.msix'); }, /Ungueltiger Release-Tag/);
  let requested = '';
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      readFile: async function (cfg, folder, pfn, sub, name) {
        requested = name;
        return { content: 'boot\n' };
      }
    }
  };
  const mode = await probes.readProbeMode(ctx, { modeFile: 'dw1-probe-mode.txt', defaultMode: 'runtime' }, { pfn: 'package' });
  assert.equal(requested, 'dw1-probe-mode.txt');
  assert.equal(mode, 'boot');
  const legacyMode = await probes.readProbeMode(ctx, { pfn: 'package' });
  assert.equal(legacyMode, 'boot');
  assert.deepEqual(probes.probeTiming({ runSeconds: 90, screenshotsAtSeconds: [20, 60] }, mode), {
    mode: 'boot', runSeconds: 900, shots: [20, 60, 180, 600, 840]
  });
});

test('DW1-Token wird nur fuer das private Engine-Repo verwendet', function () {
  assert.equal(mod.tokenForRepo('BrookLP-hub/DW1UWPP', 'test-token'), '');
  assert.equal(mod.tokenForRepo('BrookLP-hub/BrookLP-hub-DW1UWPP-Engine', 'test-token'), 'test-token');
  assert.equal(mod.tokenForRepo('BrookLP-hub/BrookLP-hub-DW1UWPP-Engine', ''), '');
});

test('DW1-GitHub-Token wird nur fuer die API-Anfrage gesetzt', async function () {
  const originalFetch = global.fetch;
  let seenHeaders = null;
  global.fetch = async function (url, options) {
    seenHeaders = options.headers;
    return { ok: true, json: async function () { return []; } };
  };
  try {
    await mod.latestRelease('BrookLP-hub/DW1UWPP', 'dw1-', 'test-token');
    assert.equal(seenHeaders.Authorization, 'Bearer test-token');
    await mod.latestRelease('BrookLP-hub/DW1UWPP', 'dw1-', '');
    assert.equal(seenHeaders.Authorization, undefined);
  } finally {
    global.fetch = originalFetch;
  }
});

test('DW1-Releasefehler enthalten Rate-Limit-Diagnose ohne Secrets', async function () {
  const originalFetch = global.fetch;
  const secret = 'github_pat_12345678901234567890';
  global.fetch = async function () {
    const headers = {
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '1798914000',
      'x-github-request-id': 'req-123'
    };
    return {
      ok: false,
      status: 403,
      headers: { get: function (name) { return headers[name] || null; } },
      text: async function () {
        return '{"message":"Bad credentials","token":"' + secret +
          '","detail":"Bearer abcdefghijklmnopqrstuvwxyz ghp_abcdefghijklmnopqrstuvwxyz ?access_token=querysecret"}';
      }
    };
  };
  try {
    await assert.rejects(mod.latestRelease('BrookLP-hub/BrookLP-hub-DW1UWPP-Engine', 'dw1-', secret), function (error) {
      assert.match(error.message, /HTTP 403 auth=token/);
      assert.match(error.message, /rateLimitRemaining=0/);
      assert.match(error.message, /rateLimitReset=1798914000/);
      assert.match(error.message, /requestId=req-123/);
      assert.match(error.message, /<redacted>/);
      assert.doesNotMatch(error.message, /github_pat_/);
      assert.doesNotMatch(error.message, /ghp_/);
      assert.doesNotMatch(error.message, /abcdefghijklmnopqrstuvwxyz/);
      assert.doesNotMatch(error.message, /querysecret/);
      return true;
    });
    await assert.rejects(mod.latestRelease('BrookLP-hub/DW1UWPP', 'dw1-', ''), /HTTP 403 auth=anonymous/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('DW1-Runner durchläuft API-Download, Installation, Marker und dw1-log-Pull', async function () {
  const tmp = temporaryDirectory();
  const msixUrl = 'https://api.github.com/repos/BrookLP-hub/DW1UWPP/releases/assets/101';
  const certUrl = 'https://api.github.com/repos/BrookLP-hub/DW1UWPP/releases/assets/102';
  const downloads = [];
  const apps = [];
  const probe = {
    tag: 'dw1-93434dc',
    familyPrefix: 'BrookLP-hub.DW1UWP',
    runSeconds: 1,
    screenshotsAtSeconds: [],
    failurePollSeconds: 1,
    markerPrefix: '=== DW1UWP runtime probe end:',
    resultFiles: ['dw1-result.txt', 'dw1-disc-result.json'],
    optionalResultFiles: ['dw1-disc-result.json'],
    successResultFiles: ['dw1-result.txt', 'dw1-disc-result.json'],
    installMaxAttempts: 3,
    installRetryDelayMs: 5000,
    requireInstallSuccess: true,
    logFile: 'dw1.log',
    modeFile: 'dw1-probe-mode.txt',
    defaultMode: 'runtime',
    screenshotPrefix: 'dw1',
    failureMarkers: ['DW1UWP-FATAL'],
    successMarkers: ['DW1UWP-RUNTIME-OK'],
    saveRoot: tmp,
    installFramework: false,
    framework: {
      asset: 'framework.appx',
      url: 'https://api.github.com/repos/BrookLP-hub/DW1UWPP/releases/assets/103',
      expectedSha256: sha('framework'),
      familyPrefix: 'Microsoft.VCLibs.140.00',
      minVersion: '14.0.33519.0'
    },
    msix: { asset: 'DW1UWP.msix', url: msixUrl, expectedSha256: sha('msix') },
    cert: { asset: 'DW1UWP-dev.cer', url: certUrl, expectedSha256: sha('cert') }
  };
  const ctx = {
    xboxCfg: {},
    downloadFile: async function (url, dest) {
      downloads.push(url);
      fs.writeFileSync(dest, url === msixUrl ? 'msix' : 'cert');
    },
    sleep: async function () {},
    xboxApi: {
      listApps: async function () { return { apps: apps.slice() }; },
      killApp: async function () { return { ok: true }; },
      deleteFile: async function () { return { ok: true }; },
      installAppx: async function () {
        apps.push({ fullName: 'BrookLP-hub.DW1UWP_0.1.1.0_x64__test', familyName: 'BrookLP-hub.DW1UWP_test', rid: 'App' });
        return { ok: true };
      },
      launchApp: async function () { return { ok: true }; },
      screenshot: async function (cfg, out) { fs.writeFileSync(out, 'png'); return { ok: true }; },
      readFile: async function (cfg, folder, pfn, sub, name) {
        if (name === 'dw1-result.txt') return { content: 'DW1UWP-RUNTIME-OK memoryLimitMB=5120 gamepads=1 localState=PASS disc=PASS graphics=PASS presentCount=1\n' };
        throw new Error('HTTP 404 not found');
      },
      pullLogs: async function () {
        const dir = fs.mkdtempSync(path.join(tmp, 'pull-'));
        const logPath = path.join(dir, 'dw1.log');
        fs.writeFileSync(logPath, '=== DW1UWP runtime probe start ===\n=== DW1UWP runtime probe end: PASS ===\n');
        return { ok: true, dir: dir, files: [{ name: 'dw1.log', local: logPath, ok: true }] };
      },
      readFileFull: async function (cfg, folder, pfn, sub, name, local) {
        const content = name === 'dw1-disc-result.json' ?
          '{"ok":true,"bytes":381771936,"sectors":162318,"crc32":"E6FDD00E","sha1":"5611645da66183e30d11fb6c11a2784ff47e1fdb","boot":"SLUS_010.32","error":""}\n' :
          'DW1UWP-RUNTIME-OK memoryLimitMB=5120 gamepads=1 localState=PASS disc=PASS graphics=PASS presentCount=1\n';
        fs.writeFileSync(local, content);
        return { ok: true };
      }
    }
  };
  try {
    const record = await probes.runProbe(ctx, 'BrookLP-hub/DW1UWPP', probe);
    assert.equal(record.ok, true, JSON.stringify(record));
    assert.deepEqual(downloads, [msixUrl, certUrl]);
    assert.equal(record.probeMode, 'runtime');
    assert.equal(record.terminalSuccess.success, true);
    assert.equal(record.framework.skipped, true);
    assert.equal(record.framework.reason, 'ALREADY_PROVISIONED');
    assert.equal(record.resultFiles['dw1-result.txt'].truncated, false);
    assert.equal(record.resultFiles['dw1-disc-result.json'].truncated, false);
    assert.match(record.resultFiles['dw1-disc-result.json'].content, /"crc32":"E6FDD00E"/);
    assert.ok(record.screenshots[0].indexOf('dw1-dw1-93434dc-') >= 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DW1-Release-Query-Fehler nutzen exponentiellen Backoff bis 15 Minuten', function () {
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 1 }, { releaseQueryFailure: true }), 60000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 2 }, { releaseQueryFailure: true }), 120000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 3 }, { releaseQueryFailure: true }), 240000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 4 }, { releaseQueryFailure: true }), 480000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 5 }, { releaseQueryFailure: true }), 900000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 10 }, { releaseQueryFailure: true }), 900000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 10 }, { ok: false }), 60000);
});

test('DW1-Release-Query-Fehler senden nur die erste automatische Telegram-Nachricht', async function () {
  const tmp = temporaryDirectory();
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { throw new Error('GitHub-Releases HTTP 404'); },
    acquireXboxLock: async function () { return function () {}; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: { token: 'test-token', chatId: 'test-chat' }
  });
  const originalFetch = global.fetch;
  const notifications = [];
  global.fetch = async function (url, options) {
    notifications.push({ url: String(url), options: options });
    return { ok: true };
  };
  try {
    const first = await api.runAndNotify('auto');
    assert.equal(first.releaseQueryFailure, true);
    assert.equal(notifications.length, 1);
    const second = await api.runAndNotify('auto');
    assert.equal(second.releaseQueryFailure, true);
    assert.equal(notifications.length, 1);
    assert.equal(api.status().retries, 2);
    const manual = await api.runAndNotify('manuell');
    assert.equal(manual.releaseQueryFailure, true);
    assert.equal(notifications.length, 2);
  } finally {
    global.fetch = originalFetch;
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
