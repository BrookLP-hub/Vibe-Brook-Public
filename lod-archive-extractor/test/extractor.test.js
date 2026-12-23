'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ArchiveProcessor, MRG_MAGIC } = require('../lib/archives.js');
const { discoverImages, parseCue } = require('../lib/cue.js');
const { Extractor } = require('../lib/extractor.js');
const { ResourceGuard, markerPaths, safeJoin } = require('../lib/io.js');
const { RAW_SECTOR_SIZE } = require('../lib/iso.js');
const { createFixture, makeNestedMrg } = require('./fixtures.js');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-extractor-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function hashFile(target) {
  return crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
}

function findMarkers(directory) {
  const markers = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.name.includes('.lod-')) {
      markers.push(target);
    }
    if (entry.isDirectory()) {
      markers.push(...findMarkers(target));
    }
  }
  return markers;
}

test('CUE parsing accepts the Homedroid single-track layout', () => {
  const cue = parseCue('FILE "Disc 1.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n', '/tmp/Disc 1.cue');
  assert.equal(cue.binPath, '/tmp/Disc 1.bin');
  assert.equal(cue.name, 'Disc 1');
  assert.equal(cue.sectorSize, 2352);
});

test('CUE parsing rejects unsupported tracks, offsets, and escaping paths', () => {
  assert.throws(() => parseCue('FILE "x.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:02:00\n', '/tmp/x.cue'), /INDEX/);
  assert.throws(() => parseCue('FILE "x.bin" BINARY\nTRACK 01 AUDIO\nINDEX 01 00:00:00\n', '/tmp/x.cue'), /MODE2\/2352/);
  assert.throws(() => parseCue('FILE "../x.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00\n', '/tmp/x.cue'), /verlaesst/);
  assert.throws(() => parseCue('FILE "x.bin" BINARY\nFILE "y.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00\n', '/tmp/x.cue'), /Single-File/);
});

test('safe output paths reject traversal and absolute names', () => {
  assert.throws(() => safeJoin('/tmp/output', '../escape'), /Unsicherer Dateiname/);
  assert.throws(() => safeJoin('/tmp/output', '/absolute'), /Unsicherer Dateiname/);
  assert.equal(safeJoin('/tmp/output', 'DRGN22.BIN'), '/tmp/output/DRGN22.BIN');
});

test('disc, nested MRG, DEFF, BPE, raw XA, and resume work end to end', async t => {
  const directory = temporaryDirectory(t);
  const fixture = createFixture(directory);
  const inputHash = hashFile(fixture.binPath);
  const images = await discoverImages(directory);
  assert.equal(images.length, 1);
  assert.equal(images[0].binPath, fixture.binPath);
  const outputDir = path.join(directory, 'output');
  const extractor = new Extractor({ outputDir, reserveMb: 0, maxRssMb: 256, maxFileMb: 16 });
  const reports = await extractor.run(fixture.cuePath);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].complete, true);
  assert.equal(reports[0].archivesUnpacked, 4);
  assert.equal(reports[0].bpeFilesDecompressed, 2);
  const imageOutput = path.join(outputDir, 'Legend of Dragoon, The (USA) (Disc 1)');
  assert.deepEqual(fs.readFileSync(path.join(imageOutput, 'README.TXT')), fixture.readme);
  assert.deepEqual(fs.readFileSync(path.join(imageOutput, 'IDENT.BIN')), fixture.identityData);
  assert.equal(fs.readFileSync(path.join(imageOutput, 'BPE.BIN'), 'ascii'), 'BC');
  const drgn = path.join(imageOutput, 'SECT', 'DRGN22.BIN');
  assert.equal(fs.statSync(drgn).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(drgn, '0'), 'ascii'), 'TEST');
  assert.equal(fs.existsSync(path.join(drgn, '1')), false);
  assert.equal(fs.existsSync(path.join(drgn, '2')), false);
  assert.equal(fs.readFileSync(path.join(drgn, '3', '0'), 'ascii'), 'ABC');
  assert.equal(fs.readFileSync(path.join(drgn, 'mrg'), 'ascii'), `0=0;4\n1=0;4\n2=0;0\n3=3;${fixture.nested.length}\n`);
  assert.equal(fs.readFileSync(path.join(drgn, '3', 'mrg'), 'ascii'), '0=0;3\n');
  const deff = path.join(imageOutput, 'DEFF.BIN');
  assert.equal(fs.readFileSync(path.join(deff, '0'), 'ascii'), 'DEF0');
  assert.equal(fs.readFileSync(path.join(deff, '1', '0'), 'ascii'), 'XYZ');
  const rawXa = fs.readFileSync(path.join(imageOutput, 'TEST.XA'));
  assert.equal(rawXa.length, RAW_SECTOR_SIZE);
  assert.deepEqual(rawXa, fixture.image.subarray(fixture.xaExtent * RAW_SECTOR_SIZE, (fixture.xaExtent + 1) * RAW_SECTOR_SIZE));
  assert.deepEqual(findMarkers(imageOutput), []);
  assert.equal(hashFile(fixture.binPath), inputHash);
  const resumeExtractor = new Extractor({ outputDir, resume: true, reserveMb: 0, maxRssMb: 256, maxFileMb: 16 });
  const resumed = await resumeExtractor.run(fixture.cuePath);
  assert.equal(resumed[0].complete, true);
  assert.ok(resumed[0].existingFilesSkipped > 0);
  assert.deepEqual(fs.readFileSync(path.join(imageOutput, 'README.TXT')), fixture.readme);
  assert.equal(fs.readFileSync(path.join(drgn, '3', '0'), 'ascii'), 'ABC');
  assert.equal(hashFile(fixture.binPath), inputHash);
});

test('invalid MRG offsets preserve the packed source and allow resume', async t => {
  const directory = temporaryDirectory(t);
  const target = path.join(directory, 'BAD.BIN');
  const bad = Buffer.alloc(16);
  bad.writeUInt32LE(MRG_MAGIC, 0);
  bad.writeUInt32LE(1, 4);
  bad.writeUInt32LE(0x1000, 8);
  bad.writeUInt32LE(4, 12);
  fs.writeFileSync(target, bad);
  const guard = new ResourceGuard({ reserveBytes: 0, maxRssBytes: 256 * 1024 ** 2, maxFileBytes: 16 * 1024 ** 2 });
  const processor = new ArchiveProcessor({ guard });
  await assert.rejects(processor.process(target), /ausserhalb/);
  assert.equal(fs.existsSync(markerPaths(target).packed), true);
  assert.equal(fs.statSync(target).isDirectory(), true);
  assert.deepEqual(fs.readFileSync(markerPaths(target).packed), bad);
  fs.writeFileSync(markerPaths(target).packed, makeNestedMrg(Buffer.from('OK', 'ascii')));
  await processor.process(target);
  assert.equal(fs.readFileSync(path.join(target, '0'), 'ascii'), 'OK');
  assert.equal(fs.readFileSync(path.join(target, 'mrg'), 'ascii'), '0=0;2\n');
  assert.equal(fs.existsSync(markerPaths(target).packed), false);
});

test('storage reserve is enforced before writing', () => {
  const guard = new ResourceGuard({ reserveBytes: Number.MAX_SAFE_INTEGER, maxRssBytes: 256 * 1024 ** 2, maxFileBytes: 1024 });
  assert.throws(() => guard.checkStorage(os.tmpdir(), 1), /Speicherreserve/);
});

test('a live lock prevents parallel extractors on the same output root', async t => {
  const directory = temporaryDirectory(t);
  const fixture = createFixture(path.join(directory, 'input'));
  const outputDir = path.join(directory, 'output');
  fs.mkdirSync(outputDir);
  fs.writeFileSync(path.join(outputDir, '.lod-archive-extractor.lock'), String(process.pid));
  const extractor = new Extractor({ outputDir, reserveMb: 0, maxRssMb: 256, maxFileMb: 16 });
  await assert.rejects(extractor.run(fixture.cuePath), /laeuft bereits/);
});
