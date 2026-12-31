const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const mod = require('../startup-mode');

function stateDirectory(state) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-console-startup-mode-'));
  if (state !== undefined) {
    fs.writeFileSync(path.join(dir, 'scuwpp-probe-autoloop.json'), JSON.stringify(state));
  }
  return dir;
}

test('Ohne Probe-Status bleibt der normale Autoloop-Start erhalten', function () {
  const dir = stateDirectory(undefined);
  try {
    assert.equal(mod.isScuwppProbeExclusive(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Alter globaler Probe-Autostop aktiviert den exklusiven SCUWPP-Modus', function () {
  const dir = stateDirectory({ enabled: false, retries: 3, maxRetries: 3, lastRun: { tag: 'spike4-3454015' } });
  try {
    assert.equal(mod.isLegacyProbeAutostop(JSON.parse(fs.readFileSync(path.join(dir, 'scuwpp-probe-autoloop.json'), 'utf8'))), true);
    assert.equal(mod.isScuwppProbeExclusive(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Expliziter exklusiver Modus wird respektiert', function () {
  const dir = stateDirectory({ enabled: true, exclusive: true, lastFailedTag: 'spike4-3183a04' });
  try {
    assert.equal(mod.isScuwppProbeExclusive(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Manuell deaktivierter Probe-Loop ist nicht automatisch exklusiv', function () {
  const dir = stateDirectory({ enabled: false, retries: 3, maxRetries: 3, lastFailedTag: 'spike4-3454015' });
  try {
    assert.equal(mod.isScuwppProbeExclusive(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Explizit deaktivierter exklusiver Modus erlaubt parallele Loops', function () {
  const dir = stateDirectory({ enabled: true, exclusive: false, lastFailedTag: 'spike4-3183a04' });
  try {
    assert.equal(mod.isScuwppProbeExclusive(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DW1 startet im exklusiven Modus waehrend andere SC-Autoloops pausieren', function () {
  const serverPath = path.join(__dirname, '..', 'server.js');
  const source = fs.readFileSync(serverPath, 'utf8');
  const start = source.indexOf('if (scuwppProbeExclusive) log(');
  const end = source.indexOf('// ---------------- Einmal-Job', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const context = {
    scuwppProbeExclusive: true,
    log: function () {},
    fs: { existsSync: function () { return false; } },
    path: { join: path.join },
    __dirname: path.dirname(serverPath),
    startAutoloop: function () { calls.push('sc'); },
    startScuwppProbeAutoloop: function () { calls.push('scuwpp-probe'); },
    startScuwppAutoloop: function () { calls.push('scuwpp'); },
    startDw1Autoloop: function () { calls.push('dw1'); }
  };
  vm.runInNewContext(source.slice(start, end), context);
  assert.deepEqual(calls, ['scuwpp-probe', 'dw1']);
  assert.match(source, /if \(!dw1AutoloopApi\) startDw1Autoloop\(\);/);
});
