'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const probes = require('../jobs/scuwpp-probes.js');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeJob(tmp) {
  return {
    id: 'test-scuwpp-probes',
    repo: 'BrookLP-hub/SCUWPP',
    probes: [
      {
        tag: 'spike4-aaaaaaa',
        familyPrefix: 'BrookLP-hub.SCUWPPGLProbe',
        saveRoot: tmp,
        runSeconds: 2,
        screenshotsAtSeconds: [1],
        markerPrefix: '=== SCUWPP Spike 4 GL end:',
        resultFiles: ['scuwpp-gl-result.txt', 'scuwpp-gl-extensions.txt'],
        framework: {
          asset: 'Microsoft.VCLibs.appx',
          familyPrefix: 'Microsoft.VCLibs.140.00',
          minVersion: '14.0.33519.0',
          expectedSha256: sha('framework')
        },
        msix: { asset: 'GL.msix', expectedSha256: sha('gl-msix') },
        cert: { asset: 'dev.cer', expectedSha256: sha('cert') }
      },
      {
        tag: 'spike5-bbbbbbb',
        familyPrefix: 'BrookLP-hub.SCUWPPAudioProbe',
        saveRoot: tmp,
        runSeconds: 1,
        markerPrefix: '=== SCUWPP Spike 5 audio end:',
        resultFiles: ['scuwpp-audio-result.txt', 'openal-soft.log'],
        msix: { asset: 'Audio.msix', expectedSha256: sha('audio-msix') },
        cert: { asset: 'dev.cer', expectedSha256: sha('cert') }
      }
    ]
  };
}

function makeHarness(tmp) {
  const apps = [];
  const calls = { downloads: [], install: [], launch: [], kill: [], pulls: [], results: [], shots: [], sleeps: [], locks: [], deletes: [] };
  let releases = 0;
  function addApp(prefix, version) {
    const family = prefix + '_khq91b3d51dba';
    apps.push({ fullName: prefix + '_' + version + '_x64__khq91b3d51dba', familyName: family, rid: 'App' });
  }
  const xboxApi = {
    listApps: async function () { return { apps: apps.slice() }; },
    killApp: async function (cfg, pfn) { calls.kill.push(pfn); return { ok: true }; },
    deleteFile: async function (cfg, folder, pfn, sub, name) { calls.deletes.push({ pfn: pfn, name: name }); return { ok: true }; },
    installAppx: async function (cfg, files) {
      const names = files.map(function (file) { return path.basename(file); });
      calls.install.push(names);
      if (names[0] === 'Microsoft.VCLibs.appx') addApp('Microsoft.VCLibs.140.00', '14.0.33519.0');
      if (names[0] === 'GL.msix') addApp('BrookLP-hub.SCUWPPGLProbe', '0.1.4.0');
      if (names[0] === 'Audio.msix') addApp('BrookLP-hub.SCUWPPAudioProbe', '0.1.6.0');
      return { ok: true, message: names[0] };
    },
    launchApp: async function (cfg, rid, family, pfn) {
      calls.launch.push({ rid: rid, family: family, pfn: pfn });
      return { ok: true };
    },
    screenshot: async function (cfg, out) {
      calls.shots.push(out);
      fs.writeFileSync(out, 'png');
      return { ok: true };
    },
    pullLogs: async function (cfg, pfn) {
      calls.pulls.push(pfn);
      const dir = fs.mkdtempSync(path.join(tmp, 'logs-'));
      const logPath = path.join(dir, 'scuwpp.log');
      const marker = pfn.indexOf('GLProbe') >= 0 ?
        '=== SCUWPP Spike 4 GL end: context=PASS basic=PASS input=CONNECTED frames=60 ===' :
        '=== SCUWPP Spike 5 audio end: device=PASS backend=WASAPI context=PASS api=PASS audible=NOT_VERIFIED ===';
      fs.writeFileSync(logPath, '19:00:00 ' + marker + '\n');
      return { ok: true, dir: dir, files: [{ name: 'scuwpp.log', local: logPath, ok: true }], message: 'ok' };
    },
    readFileFull: async function (cfg, folder, pfn, sub, name, local) {
      calls.results.push({ pfn: pfn, name: name });
      let content = 'GL_CONTEXT=PASS\n';
      if (name === 'scuwpp-gl-extensions.txt') content = 'GL_EXTENSIONS\n';
      if (name === 'scuwpp-audio-result.txt') content = 'DEVICE=PASS\nBACKEND=WASAPI\n';
      if (name === 'openal-soft.log') content = 'Added "wasapi" for playback\n';
      fs.writeFileSync(local, content);
      return { ok: true };
    }
  };
  const ctx = {
    persistDir: tmp,
    xboxApi: xboxApi,
    xboxCfg: {},
    sleep: async function (ms) { calls.sleeps.push(ms); },
    downloadFile: async function (url, dest) {
      calls.downloads.push(url);
      let content = 'cert';
      if (url.indexOf('Microsoft.VCLibs') >= 0) content = 'framework';
      if (url.indexOf('GL.msix') >= 0) content = 'gl-msix';
      if (url.indexOf('Audio.msix') >= 0) content = 'audio-msix';
      fs.writeFileSync(dest, content);
    },
    acquireXboxLock: async function (owner) {
      calls.locks.push(owner);
      return function () { releases++; };
    }
  };
  return {
    apps: apps,
    calls: calls,
    ctx: ctx,
    addApp: addApp,
    releases: function () { return releases; }
  };
}

test('selectPackage filtert nach Familie und vergleicht Versionen numerisch', function () {
  const apps = [
    { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.39.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba' },
    { fullName: 'BrookLP-hub.SCUWPPGLProbe_0.1.4.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPGLProbe_khq91b3d51dba' },
    { fullName: 'BrookLP-hub.SCUWPPGLProbe_0.1.10.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPGLProbe_khq91b3d51dba' },
    { fullName: 'BrookLP-hub.SCUWPPAudioProbe_0.1.6.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPAudioProbe_khq91b3d51dba' }
  ];
  assert.equal(probes.packageVersion(probes.selectPackage(apps, 'BrookLP-hub.SCUWPPGLProbe')), '0.1.10.0');
  assert.equal(probes.selectPackage(apps, 'Microsoft.VCLibs.140.00'), null);
  assert.ok(probes.compareVersions('14.0.33519.0', '14.0.9.0') > 0);
});

test('zwei Probes laufen seriell mit Framework, Screenshots, Logs und Wiederholungsschutz', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const out = { steps: [] };
    const result = await probes.run(harness.ctx, job, out);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.probes.length, 2);
    assert.ok(result.probes.every(function (probe) { return probe.ok; }));
    assert.deepEqual(harness.calls.install, [
      ['Microsoft.VCLibs.appx'],
      ['GL.msix', 'dev.cer'],
      ['Audio.msix', 'dev.cer']
    ]);
    assert.equal(harness.calls.launch.length, 2);
    assert.match(harness.calls.launch[0].pfn, /SCUWPPGLProbe_0\.1\.4\.0/);
    assert.match(harness.calls.launch[1].pfn, /SCUWPPAudioProbe_0\.1\.6\.0/);
    assert.equal(harness.calls.shots.length, 1);
    assert.ok(fs.existsSync(harness.calls.shots[0]));
    assert.deepEqual(harness.calls.results.map(function (entry) { return entry.name; }), [
      'scuwpp-gl-result.txt',
      'scuwpp-gl-extensions.txt',
      'scuwpp-audio-result.txt',
      'openal-soft.log'
    ]);
    assert.match(result.probes[0].markers[0], /Spike 4 GL end/);
    assert.match(result.probes[1].markers[0], /Spike 5 audio end/);
    assert.deepEqual(harness.calls.locks, ['scuwpp-probes']);
    assert.equal(harness.releases(), 1);
    assert.ok(fs.existsSync(path.join(tmp, 'scuwpp-probes-completed.json')));

    const installCount = harness.calls.install.length;
    const launchCount = harness.calls.launch.length;
    const repeated = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(repeated.ok, true);
    assert.equal(repeated.skipped, true);
    assert.equal(harness.calls.install.length, installCount);
    assert.equal(harness.calls.launch.length, launchCount);
    assert.equal(harness.releases(), 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('vorhandenes Framework wird nicht erneut installiert', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    harness.addApp('Microsoft.VCLibs.140.00', '14.0.33519.0');
    const job = makeJob(tmp);
    job.id = 'test-framework-present';
    job.probes = [job.probes[0]];
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.probes[0].framework.skipped, true);
    assert.deepEqual(harness.calls.install, [['GL.msix', 'dev.cer']]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Hash-Fehler blockiert die Installation und gibt den Lock frei', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    job.id = 'test-hash-mismatch';
    job.probes = [job.probes[1]];
    job.probes[0].msix.expectedSha256 = sha('anderer-Inhalt');
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, false);
    assert.match(result.probes[0].error, /HASH-STIMMT-NICHT/);
    assert.equal(harness.calls.install.length, 0);
    assert.equal(harness.calls.launch.length, 0);
    assert.equal(harness.releases(), 1);
    assert.equal(fs.existsSync(path.join(tmp, 'scuwpp-probes-completed.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Framework-Fehler meldet volle Microsoft-Diagnose und laufende Apps', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    job.id = 'test-framework-diagnostic';
    job.probes = [job.probes[0]];
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      harness.calls.install.push(files.map(function (file) { return path.basename(file); }));
      return { ok: false, message: '0x80070005: Access denied while installing Microsoft.DesktopAppInstaller_1.0.32912.0_x64__8wekyb3d8bbwe' };
    };
    harness.ctx.xboxApi.runningApps = async function () {
      return { apps: [{ name: 'Desktop App Installer', id: 'Microsoft.DesktopAppInstaller_1.0.32912.0_x64__8wekyb3d8bbwe' }] };
    };
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, false);
    assert.match(result.error, /Microsoft\.DesktopAppInstaller_1\.0\.32912\.0/);
    assert.match(result.error, /Laufende Apps: Microsoft\.DesktopAppInstaller/);
    assert.equal(result.probes[0].runningApps.length, 1);
    assert.equal(harness.calls.launch.length, 0);
    assert.equal(harness.releases(), 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('trotz Fehlermeldung vorhandenes Framework wird akzeptiert', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    job.id = 'test-framework-postcheck';
    job.probes = [job.probes[0]];
    const install = harness.ctx.xboxApi.installAppx;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      if (path.basename(files[0]) === 'Microsoft.VCLibs.appx') {
        harness.calls.install.push(['Microsoft.VCLibs.appx']);
        harness.addApp('Microsoft.VCLibs.140.00', '14.0.33519.0');
        return { ok: false, message: 'Framework ist bereits vorhanden' };
      }
      return install(cfg, files);
    };
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.probes[0].framework.skipped, true);
    assert.equal(harness.calls.launch.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('D02-Framework wird ohne Kill übersprungen und das Hauptpaket installiert', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    job.id = 'test-framework-in-use';
    job.probes = [job.probes[0]];
    const install = harness.ctx.xboxApi.installAppx;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      if (path.basename(files[0]) === 'Microsoft.VCLibs.appx') {
        harness.calls.install.push(['Microsoft.VCLibs.appx']);
        return { ok: false, message: '0x80073D02: resources held by Microsoft.Xbox.DevHome_1.0.2610.4001_x64__8wekyb3d8bbwe' };
      }
      return install(cfg, files);
    };
    harness.ctx.xboxApi.runningApps = async function () { throw new Error('runningApps bei D02 nicht erwartet'); };
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.probes[0].framework.skipped, true);
    assert.equal(result.probes[0].framework.reason, 'ERROR_PACKAGES_IN_USE');
    assert.ok(harness.calls.kill.every(function (pfn) { return pfn.indexOf('DevHome') < 0; }));
    assert.equal(harness.calls.install.length, 2);
    assert.equal(harness.calls.launch.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('registriertes Hauptpaket entscheidet trotz Installationsmeldung', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    harness.addApp('Microsoft.VCLibs.140.00', '14.0.33519.0');
    const job = makeJob(tmp);
    job.id = 'test-main-package-verification';
    job.probes = [job.probes[0]];
    const install = harness.ctx.xboxApi.installAppx;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      if (path.basename(files[0]) === 'GL.msix') {
        harness.calls.install.push(['GL.msix', 'dev.cer']);
        harness.addApp('BrookLP-hub.SCUWPPGLProbe', '0.1.4.0');
        return { ok: false, message: 'Deployment-Status unklar' };
      }
      return install(cfg, files);
    };
    const result = await probes.run(harness.ctx, job, { steps: [] });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.probes[0].install.ok, false);
    assert.ok(result.probes[0].steps.includes('MSIX trotz Installationsmeldung registriert'));
    assert.equal(harness.calls.launch.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Screenshot-Fehler sind nicht fatal und der volle Zeitplan läuft weiter', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    probe.runSeconds = 3;
    probe.screenshotsAtSeconds = [1, 2];
    harness.ctx.xboxApi.readFile = async function () { return { content: 'SCUWPP-RENDER-START\n' }; };
    let attempts = 0;
    harness.ctx.xboxApi.screenshot = async function (cfg, out) {
      harness.calls.shots.push(out);
      attempts++;
      if (attempts === 1) throw new Error('Screenshot HTTP 500: 0x800706BE');
      fs.writeFileSync(out, 'png');
      return { ok: true };
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, true, JSON.stringify(record));
    assert.equal(record.error, undefined);
    assert.equal(harness.calls.shots.length, 2);
    assert.equal(record.screenshotErrors.length, 1);
    assert.equal(record.screenshotErrors[0].at, 1);
    assert.match(record.screenshotErrors[0].error, /Screenshot HTTP 500: 0x800706BE/);
    assert.equal(record.screenshots.length, 1);
    assert.ok(fs.existsSync(record.screenshots[0]));
    assert.deepEqual(harness.calls.sleeps, [1000, 1000, 1000, 5000]);
    assert.equal(harness.calls.kill.length, 1);
    assert.equal(harness.calls.pulls.length, 1);
    assert.deepEqual(harness.calls.results.map(function (entry) { return entry.name; }), [
      'scuwpp-gl-result.txt',
      'scuwpp-gl-extensions.txt'
    ]);
    assert.equal(record.markers.length, 1);
    assert.ok(record.steps.some(function (step) { return step.indexOf('Screenshot bei 1s fehlgeschlagen') >= 0; }));
    assert.ok(record.steps.includes('Logs und Resultdateien gesichert'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Installations- und Startfehler bleiben fatal', async function () {
  const scenarios = [
    {
      name: 'Installation',
      error: 'Installation fehlgeschlagen',
      arrange: function (harness) {
        const install = harness.ctx.xboxApi.installAppx;
        harness.ctx.xboxApi.installAppx = async function (cfg, files) {
          if (path.basename(files[0]) === 'GL.msix') throw new Error('Installation fehlgeschlagen');
          return install(cfg, files);
        };
      }
    },
    {
      name: 'Start',
      error: 'Start fehlgeschlagen',
      arrange: function (harness) {
        harness.ctx.xboxApi.launchApp = async function () { throw new Error('Start fehlgeschlagen'); };
      }
    }
  ];
  for (const scenario of scenarios) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
    try {
      const harness = makeHarness(tmp);
      const job = makeJob(tmp);
      scenario.arrange(harness);
      const record = await probes.runProbe(harness.ctx, job.repo, job.probes[0]);
      assert.equal(record.ok, false, scenario.name + ': ' + JSON.stringify(record));
      assert.ok(record.error.includes(scenario.error), scenario.name + ': ' + record.error);
      if (scenario.name === 'Installation') assert.equal(harness.calls.launch.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('Log-Pull-, Ergebnisdatei- und Finalmarkerfehler bleiben fatal', async function () {
  const scenarios = [
    {
      name: 'Log-Pull',
      error: 'Log-Pull fehlgeschlagen',
      arrange: function (harness) {
        harness.ctx.xboxApi.pullLogs = async function () { throw new Error('Log-Pull fehlgeschlagen'); };
      }
    },
    {
      name: 'Ergebnisdatei',
      error: 'Resultdateien fehlen: scuwpp-gl-extensions.txt',
      arrange: function (harness) {
        const readFileFull = harness.ctx.xboxApi.readFileFull;
        harness.ctx.xboxApi.readFileFull = async function (cfg, folder, pfn, sub, name, local) {
          if (name === 'scuwpp-gl-extensions.txt') throw new Error('Datei nicht lesbar');
          return readFileFull(cfg, folder, pfn, sub, name, local);
        };
      }
    },
    {
      name: 'Finalmarker',
      error: 'Finaler Probe-Marker fehlt',
      arrange: function (harness) {
        const pullLogs = harness.ctx.xboxApi.pullLogs;
        harness.ctx.xboxApi.pullLogs = async function (cfg, pfn, saveRoot) {
          const pulled = await pullLogs(cfg, pfn, saveRoot);
          const logFile = pulled.files.find(function (file) { return file.name === 'scuwpp.log'; });
          fs.writeFileSync(logFile.local, 'Log ohne Finalmarker\n');
          return pulled;
        };
      }
    }
  ];
  for (const scenario of scenarios) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
    try {
      const harness = makeHarness(tmp);
      const job = makeJob(tmp);
      scenario.arrange(harness);
      const record = await probes.runProbe(harness.ctx, job.repo, job.probes[0]);
      assert.equal(record.ok, false, scenario.name + ': ' + JSON.stringify(record));
      assert.ok(record.error.includes(scenario.error), scenario.name + ': ' + record.error);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('Terminalmarker unterscheiden echte Java-Fehler von nichtfatalen Diagnosen', function () {
  assert.equal(probes.findTerminalFailure('SCUWPP-RENDER-READBACK-FAIL pixel\nSCUWPP-RENDER-START\n'), '');
  assert.match(probes.findTerminalFailure('SCUWPP-SDL-HOST-FAIL JNI_CreateJavaVM rc=1\n'), /JNI_CreateJavaVM rc=1/);
  assert.match(probes.findTerminalFailure('SCUWPP-BOOT-FAIL java.lang.IllegalStateException\n'), /IllegalStateException/);
  assert.match(probes.findTerminalSuccess('SCUWPP-BOOT-PASS discs=4 frames=500 titleFrames=120\n'), /titleFrames=120/);
});

test('Boot-Zeitplan erweitert nur den Boot-Modus und behaelt Render-Zeitplaene', function () {
  const probe = { runSeconds: 90, screenshotsAtSeconds: [20, 60] };
  assert.deepEqual(probes.probeTiming(probe, 'render'), { mode: 'render', runSeconds: 90, shots: [20, 60] });
  assert.deepEqual(probes.probeTiming(probe, 'boot'), { mode: 'boot', runSeconds: 900, shots: [20, 60, 180, 600, 840] });
  assert.throws(function () { probes.probeTiming({ runSeconds: 301, screenshotsAtSeconds: [20] }, 'render'); }, /runSeconds ungueltig/);
  assert.throws(function () { probes.probeTiming({ runSeconds: 905, screenshotsAtSeconds: [20] }, 'boot'); }, /runSeconds ungueltig/);
});

test('terminaler Java-Fehler bricht den Lauf sofort ab und bleibt die Fehlerursache', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    probe.runSeconds = 90;
    probe.screenshotsAtSeconds = [20, 60];
    probe.failurePollSeconds = 2;
    harness.ctx.xboxApi.readFile = async function () {
      return { content: 'SCUWPP-RENDER-START\nSCUWPP-RENDER-FAIL java.lang.RuntimeException: java.nio.file.NoSuchFileException: gfx\\shaders\\simple.fsh\n' };
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, false, JSON.stringify(record));
    assert.match(record.error, /vorzeitig beendet/);
    assert.ok(record.error.includes('NoSuchFileException: gfx\\shaders\\simple.fsh'));
    assert.equal(record.terminalFailure.file, 'scuwpp-gl-result.txt');
    assert.match(record.markers[0], /SCUWPP-RENDER-FAIL/);
    assert.deepEqual(harness.calls.sleeps, [2000, 5000]);
    assert.equal(harness.calls.shots.length, 0);
    assert.equal(harness.calls.pulls.length, 1);
    assert.deepEqual(harness.calls.deletes.map(function (entry) { return entry.name; }), ['scuwpp-gl-result.txt', 'scuwpp-gl-extensions.txt']);
    assert.equal(record.logError, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Boot-Pass screenshotet sofort und akzeptiert den fehlenden nativen Endmarker', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    probe.runSeconds = 90;
    probe.screenshotsAtSeconds = [20, 60];
    probe.failurePollSeconds = 2;
    harness.ctx.xboxApi.readFile = async function (cfg, folder, pfn, sub, name) {
      if (name === 'scuwpp-probe-mode.txt') return { content: 'boot\n' };
      return { content: 'SCUWPP-BOOT-STAGE title-ready\nSCUWPP-BOOT-PASS discs=4 frames=500 titleFrames=120\n' };
    };
    const pullLogs = harness.ctx.xboxApi.pullLogs;
    harness.ctx.xboxApi.pullLogs = async function (cfg, pfn, saveRoot) {
      const pulled = await pullLogs(cfg, pfn, saveRoot);
      const logFile = pulled.files.find(function (file) { return file.name === 'scuwpp.log'; });
      fs.writeFileSync(logFile.local, 'Boot-Log ohne nativen Endmarker\n');
      return pulled;
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, true, JSON.stringify(record));
    assert.equal(record.probeMode, 'boot');
    assert.equal(record.terminalSuccess.success, true);
    assert.match(record.markers[0], /SCUWPP-BOOT-PASS/);
    assert.equal(record.screenshots.length, 1);
    assert.equal(record.screenshotErrors.length, 0);
    assert.equal(harness.calls.pulls.length, 1);
    assert.equal(harness.calls.kill.length, 1);
    assert.match(harness.calls.kill[0], /SCUWPPGLProbe/);
    assert.deepEqual(harness.calls.sleeps, [2000, 5000]);
    assert.equal(record.error, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('D02-Retry stoppt nur die Ziel-App und startet nach Erfolg das neue Paket', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    delete probe.framework;
    probe.requireInstallSuccess = true;
    probe.installMaxAttempts = 3;
    probe.installRetryDelayMs = 5000;
    harness.addApp('BrookLP-hub.SCUWPPGLProbe', '0.1.3.0');
    let attempts = 0;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      const names = files.map(function (file) { return path.basename(file); });
      harness.calls.install.push(names);
      attempts += 1;
      if (attempts < 3) return { ok: false, message: '0x80073D02: resources held by Microsoft.Xbox.DevHome' };
      harness.addApp('BrookLP-hub.SCUWPPGLProbe', '0.1.4.0');
      return { ok: true, message: 'GL.msix installiert' };
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, true, JSON.stringify(record));
    assert.equal(attempts, 3);
    assert.equal(harness.calls.launch.length, 1);
    assert.match(harness.calls.launch[0].pfn, /SCUWPPGLProbe_0\.1\.4\.0/);
    assert.ok(harness.calls.kill.length >= 3);
    assert.ok(harness.calls.kill.every(function (pfn) { return pfn.indexOf('SCUWPPGLProbe') >= 0 && pfn.indexOf('DevHome') < 0; }));
    assert.ok(harness.calls.sleeps.filter(function (ms) { return ms === 5000; }).length >= 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('D02 nach ausgeschöpftem Retry startet kein altes Hauptpaket', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    delete probe.framework;
    probe.requireInstallSuccess = true;
    probe.installMaxAttempts = 2;
    probe.installRetryDelayMs = 1000;
    harness.addApp('BrookLP-hub.SCUWPPGLProbe', '0.1.3.0');
    let attempts = 0;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      harness.calls.install.push(files.map(function (file) { return path.basename(file); }));
      attempts += 1;
      return { ok: false, message: '0x80073D02: resources held by Microsoft.Xbox.DevHome' };
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, false, JSON.stringify(record));
    assert.equal(attempts, 2);
    assert.match(record.error, /altes Paket wird nicht gestartet/);
    assert.equal(harness.calls.launch.length, 0);
    assert.ok(harness.calls.kill.every(function (pfn) { return pfn.indexOf('SCUWPPGLProbe') >= 0 && pfn.indexOf('DevHome') < 0; }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('D02-Framework-Retry verlangt ein ausreichend neues installiertes Framework', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    probe.requireInstallSuccess = true;
    probe.installMaxAttempts = 2;
    probe.installRetryDelayMs = 1000;
    harness.addApp('Microsoft.VCLibs.140.00', '14.0.9.0');
    let frameworkAttempts = 0;
    const install = harness.ctx.xboxApi.installAppx;
    harness.ctx.xboxApi.installAppx = async function (cfg, files) {
      if (path.basename(files[0]) === 'Microsoft.VCLibs.appx') {
        harness.calls.install.push(['Microsoft.VCLibs.appx']);
        frameworkAttempts += 1;
        return { ok: false, message: '0x80073D02: resources held by Microsoft.Xbox.DevHome' };
      }
      return install(cfg, files);
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, false, JSON.stringify(record));
    assert.equal(frameworkAttempts, 2);
    assert.match(record.error, /Framework-Installation nach begrenztem Retry fehlgeschlagen/);
    assert.equal(record.framework.ok, false);
    assert.equal(harness.calls.launch.length, 0);
    assert.equal(harness.calls.install.some(function (names) { return names[0] === 'GL.msix'; }), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Optionale Disc-JSON überdeckt einen frühen Terminfehler nicht', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    delete probe.framework;
    probe.resultFiles = ['scuwpp-gl-result.txt', 'dw1-disc-result.json'];
    probe.optionalResultFiles = ['dw1-disc-result.json'];
    probe.successResultFiles = ['scuwpp-gl-result.txt', 'dw1-disc-result.json'];
    probe.failureMarkers = ['DW1UWP-FATAL'];
    probe.successMarkers = ['DW1UWP-RUNTIME-OK'];
    harness.ctx.xboxApi.readFile = async function (cfg, folder, pfn, sub, name) {
      if (name === 'scuwpp-probe-mode.txt') throw new Error('HTTP 404');
      return { content: 'DW1UWP-FATAL: graphics initialization failed\n' };
    };
    const readFileFull = harness.ctx.xboxApi.readFileFull;
    harness.ctx.xboxApi.readFileFull = async function (cfg, folder, pfn, sub, name, local) {
      if (name === 'dw1-disc-result.json') throw new Error('HTTP 404');
      return readFileFull(cfg, folder, pfn, sub, name, local);
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, false, JSON.stringify(record));
    assert.match(record.error, /graphics initialization failed/);
    assert.doesNotMatch(record.error, /Resultdateien fehlen/);
    assert.match(record.resultFiles['dw1-disc-result.json'].error, /HTTP 404/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Fehlende Disc-JSON macht einen ansonsten erfolgreichen Lauf ungueltig', async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probes-test-'));
  try {
    const harness = makeHarness(tmp);
    const job = makeJob(tmp);
    const probe = job.probes[0];
    delete probe.framework;
    probe.resultFiles = ['scuwpp-gl-result.txt', 'dw1-disc-result.json'];
    probe.optionalResultFiles = ['dw1-disc-result.json'];
    probe.successResultFiles = ['scuwpp-gl-result.txt', 'dw1-disc-result.json'];
    harness.ctx.xboxApi.readFile = async function () { throw new Error('HTTP 404'); };
    const readFileFull = harness.ctx.xboxApi.readFileFull;
    harness.ctx.xboxApi.readFileFull = async function (cfg, folder, pfn, sub, name, local) {
      if (name === 'dw1-disc-result.json') throw new Error('HTTP 404');
      return readFileFull(cfg, folder, pfn, sub, name, local);
    };
    const record = await probes.runProbe(harness.ctx, job.repo, probe);
    assert.equal(record.ok, false, JSON.stringify(record));
    assert.match(record.error, /Resultdateien fehlen: dw1-disc-result.json/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
