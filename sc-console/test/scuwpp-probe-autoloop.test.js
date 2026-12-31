'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mod = require('../scuwpp-probe-autoloop.js');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function asset(name, content) {
  return { name: name, digest: 'sha256:' + sha(content), size: content.length };
}

function makeRelease(tag, publishedAt) {
  return {
    tag_name: tag,
    published_at: publishedAt || '2026-12-29T04:20:00Z',
    draft: false,
    assets: [
      asset('Microsoft.VCLibs.140.00_14.0.33519.0_x64__8wekyb3d8bbwe.appx', 'framework-' + tag),
      asset('SCUWPPGLProbe.msix', 'msix-' + tag),
      asset('SCUWPP-dev.cer', 'cert-' + tag),
      asset('probe-build-info.txt', 'build-' + tag)
    ]
  };
}

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probe-autoloop-test-'));
}

test('Spike-4-Releaseauswahl ist unabhängig von der API-Reihenfolge', function () {
  const older = makeRelease('spike4-b87a6b5', '2026-12-29T03:00:00Z');
  const newer = makeRelease('spike4-93434dc', '2026-12-29T04:00:00Z');
  const draft = makeRelease('spike4-fffffff', '2026-12-29T05:00:00Z');
  draft.draft = true;
  const selected = mod.selectLatestRelease([
    older,
    makeRelease('spike1-a500042', '2026-12-29T06:00:00Z'),
    draft,
    newer,
    makeRelease('spike4-invalid', '2026-12-29T07:00:00Z')
  ], 'spike4-');
  assert.equal(selected.tag_name, 'spike4-93434dc');
  assert.equal(mod.shaFromTag(selected.tag_name), '93434dc');
  assert.equal(mod.shaFromTag('spike4-xyz'), '');
});

test('Probe-Konfiguration übernimmt Framework-Version und geprüfte Asset-Digests', function () {
  const release = makeRelease('spike4-93434dc');
  const probe = mod.probeFromRelease(release, { runSeconds: 90, screenshotsAtSeconds: [20, 60] });
  assert.equal(probe.tag, 'spike4-93434dc');
  assert.equal(probe.familyPrefix, 'BrookLP-hub.SCUWPPGLProbe');
  assert.equal(probe.framework.minVersion, '14.0.33519.0');
  assert.equal(probe.framework.expectedSha256, sha('framework-spike4-93434dc'));
  assert.equal(probe.msix.expectedSha256, sha('msix-spike4-93434dc'));
  assert.equal(probe.cert.expectedSha256, sha('cert-spike4-93434dc'));
  assert.deepEqual(probe.resultFiles, ['scuwpp-gl-result.txt', 'scuwpp-gl-extensions.txt']);
  assert.deepEqual(probe.screenshotsAtSeconds, [20, 60]);
  assert.equal(probe.failurePollSeconds, 2);
});

test('Fehlender Digest blockiert die Probe-Konfiguration', function () {
  const release = makeRelease('spike4-93434dc');
  delete release.assets.find(function (item) { return item.name === 'SCUWPPGLProbe.msix'; }).digest;
  assert.throws(function () { mod.probeFromRelease(release, {}); }, /SHA-256-Digest fehlt/);
});

test('Autoloop deployed ein Release einmal und überspringt den Completed-Tag', async function () {
  const tmp = temporaryDirectory();
  const release = makeRelease('spike4-93434dc');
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
        markers: ['=== SCUWPP Spike 4 GL end: context=PASS frames=1 ==='],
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
    assert.equal(api.status().completedTag, 'spike4-93434dc');
    assert.equal(api.status().pollMinutes, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].repo, 'BrookLP-hub/SCUWPP');
    assert.equal(calls[0].probe.msix.expectedSha256, sha('msix-spike4-93434dc'));
    const repeated = await api.runRound('auto');
    assert.equal(repeated.skipped, true);
    assert.equal(calls.length, 1);
    const manual = await api.runRound('manuell');
    assert.equal(manual.ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(locks, ['scuwpp-probes-auto', 'scuwpp-probes-auto', 'scuwpp-probes-auto']);
    assert.equal(releases, 3);
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Erfolgreicher Einmaljob wird ohne Doppelinstallation übernommen', async function () {
  const tmp = temporaryDirectory();
  const tag = 'spike4-93434dc';
  fs.writeFileSync(path.join(tmp, 'scuwpp-probes-completed.json'), JSON.stringify({
    id: 'scuwpp-spike4-93434dc-frame-stages',
    probes: [{ tag: tag, ok: true }]
  }));
  let probeCalls = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return makeRelease(tag); },
    runProbe: async function () { probeCalls++; return { ok: true }; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const result = await api.runRound('auto');
    assert.equal(result.ok, true);
    assert.equal(result.skipped, true);
    assert.equal(probeCalls, 0);
    assert.equal(api.status().completedTag, tag);
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Fehler pausieren nur den aktuellen Tag und ein neuer Tag setzt retries zurück', async function () {
  const tmp = temporaryDirectory();
  fs.writeFileSync(path.join(tmp, 'scuwpp-probe-autoloop.json'), JSON.stringify({ maxRetries: 2 }));
  let release = makeRelease('spike4-93434dc');
  let probeCalls = 0;
  let releases = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return release; },
    runProbe: async function () {
      probeCalls++;
      return { ok: false, error: 'Finaler Probe-Marker fehlt', steps: ['Logs gesichert'], markers: [] };
    },
    acquireXboxLock: async function () { return function () { releases++; }; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const first = await api.runRound('auto');
    assert.equal(first.ok, false);
    assert.equal(api.status().retries, 1);
    assert.equal(api.status().lastFailedTag, 'spike4-93434dc');
    const second = await api.runRound('auto');
    assert.equal(second.ok, false);
    assert.equal(api.status().retries, 2);
    assert.equal(api.status().enabled, true);
    const paused = await api.runRound('auto');
    assert.equal(paused.skipped, true);
    assert.equal(probeCalls, 2);
    assert.equal(api.status().enabled, true);
    release = makeRelease('spike4-3454015');
    const nextTag = await api.runRound('auto');
    assert.equal(nextTag.ok, false);
    assert.equal(probeCalls, 3);
    assert.equal(api.status().retries, 1);
    assert.equal(api.status().lastFailedTag, 'spike4-3454015');
    assert.equal(api.status().completedTag, '');
    assert.equal(releases, 4);
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Alter globaler Autostop wird migriert und ein neuer Tag startet automatisch', async function () {
  const tmp = temporaryDirectory();
  fs.writeFileSync(path.join(tmp, 'scuwpp-probe-autoloop.json'), JSON.stringify({
    enabled: false,
    maxRetries: 3,
    retries: 3,
    lastRun: { tag: 'spike4-3454015', ok: false }
  }));
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return makeRelease('spike4-1b48d5d'); },
    runProbe: async function () { return { ok: true, steps: [], markers: [] }; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const result = await api.runRound('auto');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.skipped, undefined);
    assert.equal(api.status().enabled, true);
    assert.equal(api.status().exclusive, true);
    assert.equal(api.status().retries, 0);
    assert.equal(api.status().completedTag, 'spike4-1b48d5d');
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Digest-Fehler erreicht den Probe-Runner nicht und gibt den Lock frei', async function () {
  const tmp = temporaryDirectory();
  const release = makeRelease('spike4-93434dc');
  delete release.assets.find(function (item) { return item.name === 'SCUWPP-dev.cer'; }).digest;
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
    assert.equal(api.status().lastRun.tag, 'spike4-93434dc');
    assert.equal(api.status().completedTag, '');
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Auch Ausnahmen pausieren nur den aktuellen Tag und deaktivieren nicht global', async function () {
  const tmp = temporaryDirectory();
  fs.writeFileSync(path.join(tmp, 'scuwpp-probe-autoloop.json'), JSON.stringify({ maxRetries: 2 }));
  let release = makeRelease('spike4-93434dc');
  delete release.assets.find(function (item) { return item.name === 'SCUWPP-dev.cer'; }).digest;
  let probeCalls = 0;
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { return release; },
    runProbe: async function () { probeCalls++; return { ok: true }; },
    acquireXboxLock: async function () { return function () {}; },
    xboxApi: {},
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const first = await api.runRound('auto');
    assert.equal(first.ok, false);
    assert.equal(api.status().retries, 1);
    assert.equal(api.status().enabled, true);
    const second = await api.runRound('auto');
    assert.equal(second.ok, false);
    assert.equal(api.status().retries, 2);
    assert.equal(api.status().enabled, true);
    const paused = await api.runRound('auto');
    assert.equal(paused.skipped, true);
    assert.equal(probeCalls, 0);
    release = makeRelease('spike4-3183a04');
    const nextTag = await api.runRound('auto');
    assert.equal(nextTag.ok, true, JSON.stringify(nextTag));
    assert.equal(probeCalls, 1);
    assert.equal(api.status().retries, 0);
    assert.equal(api.status().enabled, true);
    assert.equal(api.status().completedTag, 'spike4-3183a04');
  } finally {
    api.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Besetzte Xbox wird nach 15 Sekunden erneut geprüft', function () {
  assert.equal(mod.nextPollDelay({ pollMinutes: 5 }, { skipped: true, busy: true }), 15000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 5 }, { skipped: true }), 300000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1 }, null), 60000);
  assert.equal(mod.nextPollDelay({}, null), 60000);
});

test('SCUWPP-Release-Query-Fehler nutzen exponentiellen Backoff bis 15 Minuten', function () {
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 1 }, { releaseQueryFailure: true }), 60000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 2 }, { releaseQueryFailure: true }), 120000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 3 }, { releaseQueryFailure: true }), 240000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 4 }, { releaseQueryFailure: true }), 480000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 5 }, { releaseQueryFailure: true }), 900000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 34 }, { releaseQueryFailure: true }), 900000);
  assert.equal(mod.nextPollDelay({ pollMinutes: 1, retries: 34 }, { ok: false }), 60000);
});

test('SCUWPP-Release-Query-Fehler senden nur die erste automatische Telegram-Nachricht', async function () {
  const tmp = temporaryDirectory();
  const api = mod({
    persistDir: tmp,
    initialPollDelayMs: 3600000,
    latestRelease: async function () { throw new Error('GitHub-Releases HTTP 403'); },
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
