'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const provision = require('../jobs/dw1-disc-provision.js');

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-disc-provision-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}

function writeSource(root, cueText) {
  const binName = 'Digimon World (USA).bin';
  const bin = path.join(root, binName);
  const cue = path.join(root, 'Digimon World (USA).cue');
  fs.writeFileSync(bin, Buffer.from('123456789'));
  fs.writeFileSync(cue, cueText || ('FILE "' + binName + '" BINARY\n' +
    '  TRACK 01 MODE2/2352\n' +
    '    INDEX 01 00:00:00\n'));
  return { bin: bin, cue: cue };
}

test('SLUS-Profil und Streaming-Hashes sind fest verdrahtet', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSource(root);
  assert.deepEqual(provision.PROFILES, {
    'SLUS-01032': {
      size: 381771936,
      crc32: 'E6FDD00E',
      sha1: '5611645da66183e30d11fb6c11a2784ff47e1fdb',
      destination: 'discs'
    }
  });
  assert.deepEqual(await provision.hashFile(files.bin), {
    size: 9,
    crc32: 'CBF43926',
    sha1: 'f7c3bc1d808e04732adf679965ccc34ca7ae3441',
    sha256: '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225'
  });
  const runOne = fs.readFileSync(path.join(__dirname, '..', 'jobs', 'run-one.js'), 'utf8');
  assert.match(runOne, /job\.mode === 'dw1-disc-provision'[\s\S]*require\('\.\/dw1-disc-provision'\)\.run\(ctx, job, out\)/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /\/api\/dw1\/provision\/status/);
  assert.match(server, /\/api\/dw1\/provision\/run/);
});

test('Standardquelle ist das DW1-Root und die CUE wird validiert', async function (t) {
  const root = temporaryRoot(t);
  const files = writeSource(root);
  const source = await provision.resolveSource({ sourceRoot: root }, {});
  assert.equal(source.bin, fs.realpathSync(files.bin));
  assert.equal(source.cue, fs.realpathSync(files.cue));
  assert.equal(source.cueInfo.track, 'MODE2/2352');
  fs.writeFileSync(files.cue,
    'FILE "other.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
  await assert.rejects(provision.resolveSource({ sourceRoot: root }, {}), /CUE referenziert nicht die vorhandene BIN/);
});

test('Quellverzeichnis ausserhalb des Roots wird abgelehnt', async function (t) {
  const root = temporaryRoot(t);
  const outside = temporaryRoot(t);
  writeSource(outside);
  await assert.rejects(provision.resolveSource({ sourceRoot: root }, { sourceDir: outside }), /ausserhalb des erlaubten Roots/);
});

test('Lokale Groessen- und Hash-Gates akzeptieren nur exakte Treffer', async function (t) {
  const root = temporaryRoot(t);
  writeSource(root);
  const source = await provision.resolveSource({ sourceRoot: root }, {});
  const bin = await provision.hashFile(source.bin);
  const profile = { size: bin.size, crc32: bin.crc32, sha1: bin.sha1 };
  const verified = await provision.verifyLocal(source, profile);
  assert.equal(verified.bin.sha1, bin.sha1);
  assert.equal(verified.cue.size, fs.statSync(source.cue).size);
  await assert.rejects(provision.verifyLocal(source, Object.assign({}, profile, { size: bin.size + 1 })), /DISC-GROESSE-STIMMT-NICHT/);
  await assert.rejects(provision.verifyLocal(source, Object.assign({}, profile, { crc32: '00000000' })), /DISC-CRC32-STIMMT-NICHT/);
  await assert.rejects(provision.verifyLocal(source, Object.assign({}, profile, { sha1: '0000000000000000000000000000000000000000' })), /DISC-SHA1-STIMMT-NICHT/);
});

test('Xbox-Pruefung liest nur die Dateigroesse und laesst den Inhalts-Hash offen', async function () {
  const calls = { listFiles: 0, readFileFull: 0 };
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listFiles: async function () {
        calls.listFiles += 1;
        return { items: [{ Name: 'Digimon World (USA).bin', FileSize: 9 }] };
      },
      readFileFull: async function () {
        calls.readFileFull += 1;
        throw new Error('Vollstaendiges Ruecklesen ist nicht erlaubt');
      }
    }
  };
  const target = { fullName: 'BrookLP-hub.DW1UWP_0.1.5.0_x64__aysdzfxtv0dtw' };
  const file = { name: 'Digimon World (USA).bin', size: 9 };
  assert.deepEqual(await provision.verifyRemoteSize(ctx, target, 'discs', file), {
    name: file.name,
    size: 9,
    remoteSize: 9,
    contentHash: 'PENDING_DW1UWP_BOOT'
  });
  await assert.rejects(provision.verifyRemoteSize(ctx, target, 'discs', Object.assign({}, file, { size: 10 })), /Xbox-GROESSE-STIMMT-NICHT/);
  assert.equal(calls.listFiles, 2);
  assert.equal(calls.readFileFull, 0);
});
