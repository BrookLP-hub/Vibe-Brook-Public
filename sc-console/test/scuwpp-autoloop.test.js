'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const mod = require(path.join(__dirname, '..', 'scuwpp-autoloop.js'));

test('shaFromTag extrahiert Short-SHA aus spike1-<sha> Tags', () => {
  assert.strictEqual(mod.shaFromTag('spike1-89ea590'), '89ea590');
  assert.strictEqual(mod.shaFromTag('spike1-3a0e804'), '3a0e804');
  assert.strictEqual(mod.shaFromTag('spike1-ABC1234'), 'abc1234');
});

test('shaFromTag lehnt ungueltige Tags ab', () => {
  assert.strictEqual(mod.shaFromTag('spike1'), '');
  assert.strictEqual(mod.shaFromTag('v0.2.71.0'), '');
  assert.strictEqual(mod.shaFromTag('spike1-'), '');
  assert.strictEqual(mod.shaFromTag(''), '');
  assert.strictEqual(mod.shaFromTag(null), '');
  assert.strictEqual(mod.shaFromTag('spike1-xyz'), '');
});

test('Latest Release wird unabhaengig von der API-Reihenfolge ausgewaehlt', () => {
  const msix = { name: 'SCUWPP-Spike1.msix' };
  const cer = { name: 'SCUWPP-dev.cer' };
  const rels = [
    { tag_name: 'spike1-ecae739', published_at: '2026-12-29T00:50:02Z', assets: [msix] },
    { tag_name: 'spike1-9d46e55', published_at: '2026-12-29T01:53:24Z', assets: [msix] },
    { tag_name: 'spike5-4648530', published_at: '2026-12-29T02:27:39Z', assets: [msix] },
    { tag_name: 'spike1-4648530', published_at: '2026-12-29T02:26:49Z', assets: [cer, { name: 'engine-build-info.txt' }, msix] },
    { tag_name: 'spike1-fffffff', published_at: '2026-12-29T03:00:00Z', draft: true, assets: [msix] },
    { tag_name: 'spike1-eeeeeee', published_at: '2026-12-29T03:00:00Z', assets: [cer] }
  ];
  const best = mod.selectLatestRelease(rels, 'spike1-');
  assert.strictEqual(best.tag, 'spike1-4648530');
  assert.strictEqual(best.sha, '4648530');
  assert.deepStrictEqual(best.assets.map(asset => asset.name), ['SCUWPP-dev.cer', 'SCUWPP-Spike1.msix']);
});

test('selectScuwppApp findet SCUWPP-Paket per Family-Prefix', () => {
  const apps = [
    { fullName: 'Xan.Tiramisu_0.2.71.0_x64__x81jywntpvgne', familyName: 'Xan.Tiramisu_x81jywntpvgne', rid: 'App' },
    { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.0.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba', rid: 'App' },
    { fullName: 'Microsoft.MinecraftUWP_1.0.0.0_x64__8wekyb3d8bbwe', familyName: 'Microsoft.MinecraftUWP_8wekyb3d8bbwe', rid: 'App' }
  ];
  const found = mod.selectScuwppApp(apps);
  assert.ok(found);
  assert.strictEqual(found.familyName, 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba');
});

test('selectScuwppApp liefert null ohne SCUWPP-Paket', () => {
  const apps = [
    { fullName: 'Xan.Tiramisu_0.2.71.0_x64__x81jywntpvgne', familyName: 'Xan.Tiramisu_x81jywntpvgne', rid: 'App' }
  ];
  assert.strictEqual(mod.selectScuwppApp(apps), null);
  assert.strictEqual(mod.selectScuwppApp([]), null);
  assert.strictEqual(mod.selectScuwppApp(null), null);
});

test('selectScuwppApp matcht auch auf fullName allein', () => {
  const apps = [
    { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.0.0_x64__khq91b3d51dba', familyName: '', rid: 'App' }
  ];
  const found = mod.selectScuwppApp(apps);
  assert.ok(found);
  assert.strictEqual(found.rid, 'App');
});

test('selectScuwppApp vergleicht Paketversionen numerisch', () => {
  const older = { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.9.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba' };
  const newer = { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.10.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba' };
  assert.strictEqual(mod.selectScuwppApp([newer, older]), newer);
  assert.strictEqual(mod.selectScuwppApp([older, newer]), newer);
});

test('scuwppAppId erzeugt eine vollstaendige App-User-Model-ID', () => {
  const family = 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba';
  assert.strictEqual(mod.scuwppAppId({ rid: 'App' }, family), family + '!App');
  assert.strictEqual(mod.scuwppAppId({ rid: family + '!App' }, family), family + '!App');
});

test('Modul exportiert Factory-Funktion', () => {
  assert.strictEqual(typeof mod, 'function');
  const api = mod({ persistDir: '/tmp/scuwpp-test', xboxApi: {}, xboxCfg: {}, botCfg: {}, initialPollDelayMs: 3600000 });
  assert.ok(api);
  assert.strictEqual(typeof api.runRound, 'function');
  assert.strictEqual(typeof api.runAndNotify, 'function');
  assert.strictEqual(typeof api.status, 'function');
  assert.strictEqual(typeof api.setEnabled, 'function');
  assert.strictEqual(typeof api.setSettings, 'function');
  api.stop();
});

test('Status liefert Defaults (enabled=true)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  const api = mod({ persistDir: tmpDir, xboxApi: {}, xboxCfg: {}, botCfg: {}, initialPollDelayMs: 3600000 });
  const st = api.status();
  assert.strictEqual(st.enabled, true);
  assert.strictEqual(st.repo, 'BrookLP-hub/SCUWPP');
  assert.strictEqual(st.tagPrefix, 'spike1-');
  assert.strictEqual(st.installedSha, '');
  assert.strictEqual(st.running, false);
  api.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Belegte Xbox verhindert einen parallelen SCUWPP-Lauf', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    isXboxBusy: () => true,
    xboxApi: { listApps: async () => { throw new Error('Xbox-Zugriff nicht erwartet'); } },
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const res = await api.runRound('auto');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.skipped, true);
    assert.strictEqual(res.busy, true);
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Manueller Lauf holt Logs ohne Same-SHA-Reinstall, Auto-Lauf skippt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  const logDir = path.join(tmpDir, 'logs');
  fs.mkdirSync(logDir);
  const logFile = path.join(logDir, 'scuwpp.log');
  fs.writeFileSync(logFile, '[wx] probe result: PASS\n[dll] VCRUNTIME140_1 absolute FAILED gle=126 line=120\n[jvm] All jvm.dll load attempts failed. Likely causes:\n=== SCUWPP Spike 1 end: wx=PASS java=FAIL ===\n');
  fs.writeFileSync(path.join(tmpDir, 'scuwpp-autoloop.json'), JSON.stringify({ enabled: true, installedSha: '3a0e804', completedSha: '3a0e804', runSeconds: 1 }));
  const family = 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba';
  const app = { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.1.0_x64__khq91b3d51dba', familyName: family, rid: 'App' };
  const calls = { install: 0, launch: [], pull: 0 };
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    sleep: async () => {},
    latestRelease: async () => ({ tag: 'spike1-3a0e804', sha: '3a0e804', assets: [] }),
    downloadAssets: async () => { throw new Error('Same-SHA-Download nicht erwartet'); },
    xboxCfg: {},
    botCfg: {},
    xboxApi: {
      listApps: async () => ({ apps: [app] }),
      killApp: async () => ({ ok: true }),
      installAppx: async () => { calls.install++; return { ok: true }; },
      launchApp: async (cfg, rid, launchFamily, pfn) => { calls.launch.push({ rid, family: launchFamily, pfn }); return { ok: true }; },
      pullLogs: async () => { calls.pull++; return { ok: true, dir: logDir, files: [{ name: 'scuwpp.log', local: logFile, ok: true }], message: 'ok' }; },
      readFileFull: async () => { throw new Error('nicht vorhanden'); }
    }
  });
  try {
    const auto = await api.runRound('auto');
    assert.strictEqual(auto.skipped, true);
    assert.strictEqual(calls.launch.length, 0);
    const manual = await api.runRound('manuell');
    assert.strictEqual(manual.ok, true);
    assert.strictEqual(calls.install, 0);
    assert.strictEqual(calls.pull, 1);
    assert.deepStrictEqual(calls.launch, [{ rid: family + '!App', family, pfn: app.fullName }]);
    assert.match(manual.summary, /W\^X: PASS/);
    assert.match(manual.summary, /JVM: VCRUNTIME140_1 absolute FAILED gle=126/);
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Startfehler wird ohne Neuinstallation wiederholt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  fs.writeFileSync(path.join(tmpDir, 'scuwpp-autoloop.json'), JSON.stringify({ enabled: true, installedSha: '2222222', completedSha: '' }));
  const family = 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba';
  const app = { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.29.0_x64__khq91b3d51dba', familyName: family, rid: family + '!App' };
  const calls = { install: 0, launch: 0 };
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    sleep: async () => {},
    latestRelease: async () => ({ tag: 'spike1-2222222', sha: '2222222', assets: [] }),
    downloadAssets: async () => { throw new Error('Reinstall nicht erwartet'); },
    xboxCfg: {},
    botCfg: {},
    xboxApi: {
      listApps: async () => ({ apps: [app] }),
      killApp: async () => ({ ok: true }),
      installAppx: async () => { calls.install++; return { ok: true }; },
      launchApp: async () => { calls.launch++; if (calls.launch === 1) throw new Error('Start fehlgeschlagen'); return { ok: true }; },
      pullLogs: async () => ({ ok: false, dir: tmpDir, files: [], message: 'keine Logs' }),
      readFileFull: async () => { throw new Error('nicht vorhanden'); }
    }
  });
  try {
    const failed = await api.runRound('auto');
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(api.status().completedSha, '');
    const retried = await api.runRound('auto');
    assert.strictEqual(retried.ok, true);
    assert.strictEqual(calls.install, 0);
    assert.strictEqual(calls.launch, 2);
    assert.strictEqual(api.status().completedSha, '2222222');
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Fehlgeschlagene Installation wird nicht als installierter SHA verbucht', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  fs.writeFileSync(path.join(tmpDir, 'scuwpp-autoloop.json'), JSON.stringify({ enabled: true, installedSha: '1111111' }));
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    sleep: async () => {},
    latestRelease: async () => ({ tag: 'spike1-2222222', sha: '2222222', assets: [] }),
    downloadAssets: async () => ['/tmp/SCUWPP-Spike1.msix', '/tmp/SCUWPP-dev.cer'],
    xboxCfg: {},
    botCfg: {},
    xboxApi: {
      listApps: async () => ({ apps: [] }),
      killApp: async () => ({ ok: true }),
      installAppx: async () => ({ ok: false, message: '0x80073D06' })
    }
  });
  try {
    const res = await api.runRound('auto');
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /0x80073D06/);
    assert.strictEqual(api.status().installedSha, '1111111');
    assert.strictEqual(api.status().retries, 1);
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Besetzte Xbox wird nach 15 Sekunden erneut geprueft', () => {
  assert.strictEqual(mod.nextPollDelay({ pollMinutes: 5 }, { skipped: true, busy: true }), 15000);
  assert.strictEqual(mod.nextPollDelay({ pollMinutes: 5 }, { skipped: true }), 300000);
  assert.strictEqual(mod.nextPollDelay({ pollMinutes: 1 }, null), 60000);
  assert.strictEqual(mod.nextPollDelay({}, null), 300000);
});

test('Spike-2/3-Lauf zieht Resultdateien und meldet Engine/native getrennt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  const logDir = path.join(tmpDir, 'logs');
  fs.mkdirSync(logDir);
  const logFile = path.join(logDir, 'scuwpp.log');
  fs.writeFileSync(logFile, '[wx] probe result: PASS\n=== SCUWPP Spike 1 end: wx=PASS java=PASS ===\n=== SCUWPP Spike 2 end: wx=PASS jit=PASS engine=PASS (headless; no rendering/audio/input claim) ===\n=== SCUWPP Spike 3 end: d3d=PASS input=CONNECTED gamepads=1 frames=60 (native probe; not engine rendering) ===\n');
  fs.writeFileSync(path.join(tmpDir, 'scuwpp-autoloop.json'), JSON.stringify({ enabled: true, installedSha: 'e09f136', completedSha: '', runSeconds: 1 }));
  const family = 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba';
  const app = { fullName: 'BrookLP-hub.SCUWPPSpike1_0.1.30.0_x64__khq91b3d51dba', familyName: family, rid: 'App' };
  const resultNames = [];
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    sleep: async () => {},
    latestRelease: async () => ({ tag: 'spike1-e09f136', sha: 'e09f136', assets: [] }),
    downloadAssets: async () => { throw new Error('Download nicht erwartet'); },
    xboxCfg: {},
    botCfg: {},
    xboxApi: {
      listApps: async () => ({ apps: [app] }),
      killApp: async () => ({ ok: true }),
      launchApp: async () => ({ ok: true }),
      pullLogs: async () => ({ ok: true, dir: logDir, files: [{ name: 'scuwpp.log', local: logFile, ok: true }], message: 'ok' }),
      readFileFull: async (cfg, area, pfn, sub, name, local) => {
        resultNames.push(name);
        const content = name === 'scuwpp-engine-result.txt' ? 'SCUWPP-ENGINE-START\nSCUWPP-ENGINE-PASS\n' : name === 'scuwpp-disc-result.txt' ? 'SCUWPP-DISC-PASS synthetic=6 userReaders=0\n' : 'JIT-PASS\n';
        fs.writeFileSync(local, content);
        return { ok: true };
      }
    }
  });
  try {
    const res = await api.runRound('auto');
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(resultNames, ['spike1-result.txt', 'scuwpp-engine-result.txt', 'scuwpp-disc-result.txt', 'scuwpp-native-result.txt']);
    assert.match(res.summary, /Spike 2: jit=PASS engine=PASS/);
    assert.match(res.summary, /Engine: PASS/);
    assert.match(res.summary, /Native: d3d=PASS input=CONNECTED gamepads=1 frames=60/);
    assert.strictEqual(api.status().lastRun.engine, 'Engine: PASS');
    assert.strictEqual(api.status().lastRun.disc, 'Disc: SCUWPP-DISC-PASS synthetic=6 userReaders=0');
    assert.strictEqual(api.status().lastRun.native, 'Native: d3d=PASS input=CONNECTED gamepads=1 frames=60');
    assert.match(res.summary, /Disc: SCUWPP-DISC-PASS synthetic=6 userReaders=0/);
    assert.ok(res.pulled.files.some(file => file.name === 'scuwpp-disc-result.txt' && file.ok));
    assert.ok(res.pulled.files.some(file => file.name === 'scuwpp-engine-result.txt' && file.ok));
    assert.ok(res.pulled.files.some(file => file.name === 'scuwpp-native-result.txt' && file.ok));
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SCUWPP gibt den Xbox-Lock bei einem frühen Fehler frei', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-test-'));
  fs.writeFileSync(path.join(tmpDir, 'scuwpp-autoloop.json'), JSON.stringify({ enabled: false }));
  let acquisitions = 0;
  let releases = 0;
  const api = mod({
    persistDir: tmpDir,
    initialPollDelayMs: 3600000,
    acquireXboxLock: async owner => {
      assert.strictEqual(owner, 'scuwpp');
      acquisitions++;
      return () => { releases++; };
    },
    xboxApi: { listApps: async () => { throw new Error('Xbox-Zugriff nicht erwartet'); } },
    xboxCfg: {},
    botCfg: {}
  });
  try {
    const res = await api.runRound('manuell');
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /deaktiviert/);
    assert.strictEqual(acquisitions, 1);
    assert.strictEqual(releases, 1);
    assert.strictEqual(api.status().running, false);
  } finally {
    api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
