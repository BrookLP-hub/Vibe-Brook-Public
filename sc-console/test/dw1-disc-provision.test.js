'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const provision = require('../jobs/dw1-disc-provision.js');

function syntheticPayload() {
  const pattern = Buffer.from('DW1UWP-SYNTHETIC-2A\0');
  const payload = Buffer.alloc(4096);
  for (let index = 0; index < payload.length; index++) payload[index] = pattern[index % pattern.length];
  return payload;
}

function writeSynthetic(root, binName, cueName, cueText) {
  const directory = path.join(root, 'disc');
  fs.mkdirSync(directory, { recursive: true });
  const bin = path.join(directory, binName || 'synthetic.bin');
  const cue = path.join(directory, cueName || 'synthetic.cue');
  const payload = syntheticPayload();
  fs.writeFileSync(bin, payload);
  const text = cueText || ('FILE "' + path.basename(bin) + '" BINARY\n' +
    '  TRACK 01 MODE2/2352\n' +
    '    INDEX 01 00:00:00\n');
  fs.writeFileSync(cue, text);
  return { directory: directory, bin: bin, cue: cue, payload: payload };
}

function makeHarness(root) {
  const remote = new Map();
  const calls = { listApps: 0, pushes: [], reads: [], acquire: 0, release: 0, owner: '', corruptBin: false };
  const ctx = {
    sourceRoot: root,
    persistDir: root,
    xboxCfg: {},
    acquireXboxLock: async function (owner) {
      calls.acquire += 1;
      calls.owner = owner;
      return function () { calls.release += 1; };
    },
    xboxApi: {
      listApps: async function () {
        calls.listApps += 1;
        return { apps: [
          { name: 'SCUWPP GL Probe', fullName: 'BrookLP-hub.SCUWPPGLProbe_0.1.29.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPGLProbe', rid: 'App' },
          { name: 'DW1UWP', fullName: 'BrookLP-hub.DW1UWP_0.1.5.0_x64__aysdzfxtv0dtw', familyName: 'BrookLP-hub.DW1UWP', rid: 'App' }
        ] };
      },
      pushPath: async function (cfg, source, pfn, dest, makePath, folder) {
        calls.pushes.push({ source: source, pfn: pfn, dest: dest, makePath: makePath, folder: folder });
        const data = fs.readFileSync(source);
        if (calls.corruptBin && /\.bin$/i.test(source)) data[0] = data[0] ^ 0xff;
        remote.set(dest + '/' + path.basename(source), data);
        return { ok: true };
      },
      listFiles: async function (cfg, folder, pfn, sub) {
        const items = [];
        for (const [key, value] of remote) {
          if (key.startsWith(sub + '/')) items.push({ Name: key.slice(sub.length + 1), FileSize: value.length });
        }
        return { items: items };
      },
      readFileFull: async function (cfg, folder, pfn, sub, name, local) {
        const key = sub + '/' + name;
        calls.reads.push(key);
        if (!remote.has(key)) throw new Error('Remote-Datei fehlt: ' + key);
        fs.mkdirSync(path.dirname(local), { recursive: true });
        fs.writeFileSync(local, remote.get(key));
        return { size: remote.get(key).length, local: local };
      }
    }
  };
  return { ctx: ctx, calls: calls, remote: remote };
}

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-disc-provision-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}

test('SLUS-Profil und Synthetic-Hashes sind fest verdrahtet', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSynthetic(root);
  const actual = await provision.hashFile(files.bin);
  assert.equal(provision.DEFAULT_SOURCE_ROOT, '/storage/emulated/0/DW1');
  assert.equal(provision.DEFAULT_FAMILY_PREFIX, 'BrookLP-hub.DW1UWP');
  assert.deepEqual(provision.PROFILES['SLUS-01032'], {
    size: 381771936,
    crc32: 'E6FDD00E',
    sha1: '5611645da66183e30d11fb6c11a2784ff47e1fdb',
    destination: 'discs',
    synthetic: false
  });
  assert.equal(actual.size, provision.PROFILES['SYNTHETIC-2A'].size);
  assert.equal(actual.crc32, provision.PROFILES['SYNTHETIC-2A'].crc32);
  assert.equal(actual.sha1, provision.PROFILES['SYNTHETIC-2A'].sha1);
  assert.equal(actual.sha256, 'e7cfa4ae844a4d4ca7b634b21f153b70ff9faf1745e881be963a5bcf036efafc');
  assert.equal(provision.validateCue(files.cue, path.basename(files.bin)).track, 'MODE2/2352');
  const runOne = fs.readFileSync(path.join(__dirname, '..', 'jobs', 'run-one.js'), 'utf8');
  assert.match(runOne, /job\.mode === 'dw1-disc-provision'[\s\S]*require\('\.\/dw1-disc-provision'\)\.run\(ctx, job, out\)/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /\/api\/dw1\/provision\/status/);
  assert.match(server, /\/api\/dw1\/provision\/run/);
  assert.match(server, /dw1ProvisionRunning/);
  assert.match(server, /createSynthetic ist nur fuer SYNTHETIC-2A erlaubt/);
});

test('Synthetic-Provisionierung laeuft Ende-zu-Ende und ist idempotent', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSynthetic(root);
  const harness = makeHarness(root);
  const outputPath = path.join(root, 'result.json');
  const job = {
    id: 'synthetic-e2e',
    profile: 'SYNTHETIC-2A',
    sourceDir: files.directory,
    outputPath: outputPath,
    logDir: path.join(root, 'logs')
  };
  const out = { steps: [] };
  const result = await provision.run(harness.ctx, job, out);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.phase, '2A');
  assert.equal(result.synthetic, true);
  assert.equal(result.boot, 'PENDING');
  assert.equal(result.destination, 'discs-synthetic');
  assert.equal(result.target.fullName, 'BrookLP-hub.DW1UWP_0.1.5.0_x64__aysdzfxtv0dtw');
  assert.equal(result.remote.bin.sha256, crypto.createHash('sha256').update(files.payload).digest('hex'));
  assert.equal(result.remote.bin.remoteSize, files.payload.length);
  assert.equal(harness.calls.owner, 'dw1-disc-provision');
  assert.equal(harness.calls.release, 1);
  assert.equal(harness.remote.has('discs-synthetic/synthetic.bin'), true);
  assert.equal(harness.remote.has('discs-synthetic/synthetic.cue'), true);
  const remoteResult = JSON.parse(harness.remote.get('discs-synthetic/dw1-provision-result.json').toString());
  assert.equal(remoteResult.ok, true);
  assert.equal(remoteResult.phase, '2A');
  assert.equal(remoteResult.boot, 'PENDING');
  const saved = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  assert.equal(saved.ok, true);
  assert.equal(fs.existsSync(saved.logPath), true);
  assert.equal(out.steps.length, 1);
  const pushCount = harness.calls.pushes.length;
  const repeated = await provision.run(harness.ctx, job, { steps: [] });
  assert.equal(repeated.skipped, true);
  assert.equal(harness.calls.listApps, 1);
  assert.equal(harness.calls.pushes.length, pushCount);
  assert.equal(harness.calls.release, 1);
  fs.appendFileSync(files.cue, '; changed\n');
  const changed = await provision.run(harness.ctx, job, { steps: [] });
  assert.notEqual(changed.skipped, true);
  assert.equal(harness.calls.listApps, 2);
  assert.equal(harness.calls.release, 2);
});

test('Synthetic-Quelle wird lokal erzeugt und ist nur fuer das Testprofil erlaubt', async function (t) {
  const root = temporaryRoot(t);
  const harness = makeHarness(root);
  const result = await provision.run(harness.ctx, {
    id: 'synthetic-create',
    profile: 'SYNTHETIC-2A',
    createSynthetic: true,
    outputPath: path.join(root, 'result.json'),
    logDir: path.join(root, 'logs')
  }, { steps: [] });
  assert.equal(result.ok, true, JSON.stringify(result));
  const bin = path.join(root, 'synthetic', 'synthetic.bin');
  const cue = path.join(root, 'synthetic', 'synthetic.cue');
  assert.equal(fs.existsSync(bin), true);
  assert.equal(fs.existsSync(cue), true);
  assert.deepEqual(fs.readFileSync(bin), provision.syntheticPayload());
  assert.equal(harness.remote.has('discs-synthetic/synthetic.bin'), true);
  const callsBefore = harness.calls.listApps;
  await assert.rejects(provision.run(harness.ctx, {
    profile: 'SLUS-01032',
    createSynthetic: true,
    outputPath: path.join(root, 'real-result.json'),
    logDir: path.join(root, 'logs')
  }, { steps: [] }), /createSynthetic ist nur fuer SYNTHETIC-2A erlaubt/);
  assert.equal(harness.calls.listApps, callsBefore);
});

test('Lokaler Hash-Fehler blockiert jeden Xbox-Zugriff', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSynthetic(root);
  files.payload[0] = files.payload[0] ^ 0xff;
  fs.writeFileSync(files.bin, files.payload);
  const harness = makeHarness(root);
  const outputPath = path.join(root, 'result.json');
  await assert.rejects(provision.run(harness.ctx, {
    id: 'bad-local-hash',
    profile: 'SYNTHETIC-2A',
    sourceDir: files.directory,
    outputPath: outputPath,
    logDir: path.join(root, 'logs')
  }, { steps: [] }), /DISC-CRC32-STIMMT-NICHT/);
  assert.equal(harness.calls.acquire, 0);
  assert.equal(harness.calls.listApps, 0);
  assert.equal(harness.calls.pushes.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).ok, false);
});

test('CUE-Fehlreferenz blockiert vor Lock und Upload', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSynthetic(root, 'synthetic.bin', 'synthetic.cue',
    'FILE "other.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
  const harness = makeHarness(root);
  await assert.rejects(provision.run(harness.ctx, {
    profile: 'SYNTHETIC-2A',
    sourceDir: files.directory,
    outputPath: path.join(root, 'result.json'),
    logDir: path.join(root, 'logs')
  }, { steps: [] }), /CUE referenziert nicht die vorhandene BIN/);
  assert.equal(harness.calls.acquire, 0);
  assert.equal(harness.calls.listApps, 0);
  assert.equal(harness.calls.pushes.length, 0);
});

test('Remote-Korruption wird erkannt und gibt den Lock frei', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSynthetic(root);
  const harness = makeHarness(root);
  harness.calls.corruptBin = true;
  const outputPath = path.join(root, 'result.json');
  await assert.rejects(provision.run(harness.ctx, {
    id: 'remote-corruption',
    profile: 'SYNTHETIC-2A',
    sourceDir: files.directory,
    outputPath: outputPath,
    logDir: path.join(root, 'logs')
  }, { steps: [] }), /Xbox-HASH-STIMMT-NICHT/);
  assert.equal(harness.calls.release, 1);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).ok, false);
});

test('Quellverzeichnis ausserhalb des Roots wird abgelehnt', async function (t) {
  const root = temporaryRoot(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-disc-outside-'));
  t.after(function () { fs.rmSync(outside, { recursive: true, force: true }); });
  writeSynthetic(outside);
  const harness = makeHarness(root);
  await assert.rejects(provision.run(harness.ctx, {
    profile: 'SYNTHETIC-2A',
    sourceDir: path.join(outside, 'disc'),
    outputPath: path.join(root, 'result.json'),
    logDir: path.join(root, 'logs')
  }, { steps: [] }), /ausserhalb des erlaubten Roots/);
  assert.equal(harness.calls.acquire, 0);
  assert.equal(harness.calls.listApps, 0);
  assert.equal(harness.calls.pushes.length, 0);
});
