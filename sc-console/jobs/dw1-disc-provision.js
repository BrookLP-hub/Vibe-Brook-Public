'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const probes = require('./scuwpp-probes');

const DEFAULT_FAMILY_PREFIX = 'BrookLP-hub.DW1UWP';
const DEFAULT_SOURCE_ROOT = '/storage/emulated/0/DW1';
const PROFILES = {
  'SLUS-01032': {
    size: 381771936,
    crc32: 'E6FDD00E',
    sha1: '5611645da66183e30d11fb6c11a2784ff47e1fdb',
    destination: 'discs',
    synthetic: false
  },
  'SYNTHETIC-2A': {
    size: 4096,
    crc32: 'B75DC068',
    sha1: 'e7748db4f9ecb208ac9ad901bf94ad482c4e260d',
    destination: 'discs-synthetic',
    synthetic: true
  }
};

const CRC_TABLE = (function () {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function log(message) {
  console.log(new Date().toISOString(), '[dw1-disc]', message);
}

function crc32Update(crc, buffer) {
  let value = crc >>> 0;
  for (let index = 0; index < buffer.length; index++) {
    value = CRC_TABLE[(value ^ buffer[index]) & 0xff] ^ (value >>> 8);
  }
  return value >>> 0;
}

async function hashFile(file) {
  const sha1 = crypto.createHash('sha1');
  const sha256 = crypto.createHash('sha256');
  const nativeCrc = typeof zlib.crc32 === 'function';
  let crc = nativeCrc ? 0 : 0xffffffff;
  let size = 0;
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) {
    size += chunk.length;
    sha1.update(chunk);
    sha256.update(chunk);
    crc = nativeCrc ? zlib.crc32(chunk, crc) : crc32Update(crc, chunk);
  }
  const crcValue = (nativeCrc ? crc : (crc ^ 0xffffffff)) >>> 0;
  return {
    size: size,
    crc32: crcValue.toString(16).toUpperCase().padStart(8, '0'),
    sha1: sha1.digest('hex'),
    sha256: sha256.digest('hex')
  };
}

function profileFor(job) {
  const name = String((job && job.profile) || 'SLUS-01032');
  if (!Object.prototype.hasOwnProperty.call(PROFILES, name)) throw new Error('Unbekanntes Disc-Profil: ' + name);
  return { name: name, value: PROFILES[name] };
}

function pathInside(root, candidate) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function validateCue(cueFile, binName) {
  const text = fs.readFileSync(cueFile, 'utf8').replace(/^\uFEFF/, '');
  const references = [];
  const filePattern = /^\s*FILE\s+(?:"([^"]+)"|(\S+))\s+BINARY\s*$/gim;
  let match = null;
  while ((match = filePattern.exec(text)) !== null) references.push(match[1] || match[2]);
  if (!references.length) throw new Error('CUE enthaelt keinen BINARY-FILE-Eintrag');
  for (const reference of references) {
    const normalized = String(reference).replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.split('/').includes('..')) throw new Error('Unsicherer CUE-Dateipfad: ' + reference);
  }
  const expected = String(binName).toLowerCase();
  if (!references.some(function (reference) {
    return path.basename(String(reference).replace(/\\/g, '/')).toLowerCase() === expected;
  })) {
    throw new Error('CUE referenziert nicht die vorhandene BIN: ' + binName);
  }
  if (!/^\s*TRACK\s+01\s+MODE2\/2352\s*$/im.test(text)) throw new Error('CUE enthaelt nicht TRACK 01 MODE2/2352');
  if (!/^\s*INDEX\s+01\s+\d{2}:\d{2}:\d{2}\s*$/im.test(text)) throw new Error('CUE enthaelt keinen gueltigen INDEX 01');
  return { references: references, track: 'MODE2/2352' };
}

async function resolveSource(ctx, job) {
  const root = fs.realpathSync(path.resolve(ctx.sourceRoot || DEFAULT_SOURCE_ROOT));
  const requested = path.resolve((job && job.sourceDir) || path.join(root, 'disc'));
  const directory = fs.realpathSync(requested);
  if (!pathInside(root, directory)) throw new Error('Disc-Quellverzeichnis ausserhalb des erlaubten Roots: ' + directory);
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const bins = entries.filter(function (entry) { return entry.isFile() && /\.bin$/i.test(entry.name); });
  const cues = entries.filter(function (entry) { return entry.isFile() && /\.cue$/i.test(entry.name); });
  if (bins.length !== 1) throw new Error('Genau eine BIN-Datei wird erwartet; gefunden: ' + bins.length);
  if (cues.length !== 1) throw new Error('Genau eine CUE-Datei wird erwartet; gefunden: ' + cues.length);
  const bin = fs.realpathSync(path.join(directory, bins[0].name));
  const cue = fs.realpathSync(path.join(directory, cues[0].name));
  if (!pathInside(root, bin) || !pathInside(root, cue)) throw new Error('Disc-Datei verlässt den erlaubten Root');
  if (!fs.statSync(bin).isFile() || !fs.statSync(cue).isFile()) throw new Error('BIN und CUE muessen reguläre Dateien sein');
  const cueInfo = validateCue(cue, path.basename(bin));
  return { bin: bin, cue: cue, cueInfo: cueInfo };
}

async function verifyLocal(source, profile) {
  const bin = await hashFile(source.bin);
  if (bin.size !== profile.size) throw new Error('DISC-GROESSE-STIMMT-NICHT: ' + bin.size + ' != ' + profile.size);
  if (bin.crc32 !== profile.crc32) throw new Error('DISC-CRC32-STIMMT-NICHT: ' + bin.crc32 + ' != ' + profile.crc32);
  if (bin.sha1 !== profile.sha1.toLowerCase()) throw new Error('DISC-SHA1-STIMMT-NICHT: ' + bin.sha1 + ' != ' + profile.sha1);
  const cue = await hashFile(source.cue);
  return {
    bin: Object.assign({ name: path.basename(source.bin) }, bin),
    cue: Object.assign({ name: path.basename(source.cue) }, cue),
    cueInfo: source.cueInfo
  };
}

function appIdentity(app) {
  return {
    name: String((app && app.name) || ''),
    fullName: String((app && app.fullName) || ''),
    familyName: String((app && app.familyName) || ''),
    rid: String((app && app.rid) || '')
  };
}

async function selectTarget(ctx) {
  const response = await ctx.xboxApi.listApps(ctx.xboxCfg || {});
  const apps = (response && response.apps) || [];
  const target = probes.selectPackage(apps, DEFAULT_FAMILY_PREFIX);
  if (!target || !target.fullName) throw new Error('DW1UWP-Zielpaket nicht gefunden: ' + DEFAULT_FAMILY_PREFIX);
  return target;
}

async function remoteSize(ctx, target, destination, name) {
  const response = await ctx.xboxApi.listFiles(ctx.xboxCfg || {}, 'LocalAppData', target.fullName, destination);
  const items = (response && response.items) || [];
  const item = items.find(function (entry) {
    return String(entry.Name || entry.name || '').toLowerCase() === String(name).toLowerCase();
  });
  if (!item) throw new Error('Datei nach Push nicht gefunden: ' + destination + '/' + name);
  const value = Number(item.FileSize === undefined ? item.fileSize : item.FileSize);
  if (!Number.isFinite(value)) throw new Error('Ungueltige Xbox-Dateigroesse fuer ' + name);
  return value;
}

async function verifyRemoteFile(ctx, target, destination, file, tmp) {
  const size = await remoteSize(ctx, target, destination, file.name);
  if (size !== file.size) throw new Error('Xbox-GROESSE-STIMMT-NICHT: ' + file.name + ' ' + size + ' != ' + file.size);
  const local = path.join(tmp, 'verified', file.name);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  await ctx.xboxApi.readFileFull(ctx.xboxCfg || {}, 'LocalAppData', target.fullName, destination, file.name, local);
  const actual = await hashFile(local);
  if (actual.size !== file.size || actual.crc32 !== file.crc32 || actual.sha1 !== file.sha1 || actual.sha256 !== file.sha256) {
    throw new Error('Xbox-HASH-STIMMT-NICHT: ' + file.name);
  }
  return {
    name: file.name,
    size: actual.size,
    crc32: actual.crc32,
    sha1: actual.sha1,
    sha256: actual.sha256,
    remoteSize: size
  };
}

function syntheticPayload() {
  const pattern = Buffer.from('DW1UWP-SYNTHETIC-2A\0');
  const payload = Buffer.alloc(PROFILES['SYNTHETIC-2A'].size);
  for (let index = 0; index < payload.length; index++) payload[index] = pattern[index % pattern.length];
  return payload;
}

function createSyntheticSource(ctx, job) {
  const root = path.resolve(ctx.sourceRoot || DEFAULT_SOURCE_ROOT);
  fs.mkdirSync(root, { recursive: true });
  const realRoot = fs.realpathSync(root);
  const requested = path.resolve(job.sourceDir || path.join(realRoot, 'synthetic'));
  if (!pathInside(realRoot, requested)) throw new Error('Synthetic-Quellverzeichnis ausserhalb des erlaubten Roots');
  const relative = path.relative(realRoot, requested);
  let current = realRoot;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink im Synthetic-Quellpfad');
    if (!fs.existsSync(current)) fs.mkdirSync(current);
  }
  const bin = path.join(requested, 'synthetic.bin');
  const cue = path.join(requested, 'synthetic.cue');
  if (!fs.existsSync(bin)) fs.writeFileSync(bin, syntheticPayload(), { flag: 'wx' });
  if (!fs.existsSync(cue)) {
    fs.writeFileSync(cue, 'FILE "synthetic.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n', { flag: 'wx' });
  }
  return { bin: bin, cue: cue };
}

function writeResult(outputPath, result) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
}

async function run(ctx, job, out) {
  const persistDir = ctx.persistDir || '/storage/emulated/0/sc-console';
  const effectiveJob = Object.assign({}, job || {});
  const profile = profileFor(effectiveJob);
  if (!effectiveJob.sourceDir && profile.value.synthetic) {
    effectiveJob.sourceDir = path.join(ctx.sourceRoot || DEFAULT_SOURCE_ROOT, 'synthetic');
  }
  const outputPath = effectiveJob.outputPath || path.join(persistDir, 'dw1-disc-provision-result.json');
  const result = {
    ok: false,
    id: String(effectiveJob.id || ''),
    phase: '2A',
    profile: profile.name,
    synthetic: profile.value.synthetic,
    destination: profile.value.destination,
    boot: 'PENDING',
    outputPath: outputPath
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-disc-provision-'));
  let releaseXbox = null;
  try {
    if (effectiveJob.createSynthetic === true) {
      if (!profile.value.synthetic) throw new Error('createSynthetic ist nur fuer SYNTHETIC-2A erlaubt');
      createSyntheticSource(ctx, effectiveJob);
    }
    const source = await resolveSource(ctx, effectiveJob);
    result.source = await verifyLocal(source, profile.value);
    log('Lokale Disc-Pruefung bestanden: ' + profile.name + ' bytes=' + result.source.bin.size);

    const id = String(effectiveJob.id || '');
    if (id && fs.existsSync(outputPath)) {
      try {
        const previous = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
        if (previous.id === id && previous.ok === true && previous.source && previous.source.bin && previous.source.cue &&
            previous.source.bin.sha1 === result.source.bin.sha1 && previous.source.cue.sha256 === result.source.cue.sha256) {
          out.steps.push('Disc-Provisionierung ' + id + ' bereits abgeschlossen');
          return Object.assign({}, previous, { skipped: true, outputPath: outputPath });
        }
      } catch (e) {}
    }

    if (ctx.acquireXboxLock) releaseXbox = await ctx.acquireXboxLock('dw1-disc-provision');
    const target = await selectTarget(ctx);
    result.target = appIdentity(target);
    const destination = profile.value.destination;
    await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, source.bin, target.fullName, destination, false, 'LocalAppData');
    await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, source.cue, target.fullName, destination, false, 'LocalAppData');
    result.remote = {
      bin: await verifyRemoteFile(ctx, target, destination, result.source.bin, tmp),
      cue: await verifyRemoteFile(ctx, target, destination, result.source.cue, tmp)
    };

    result.ok = true;
    result.finished = new Date().toISOString();
    const remoteResultPath = path.join(tmp, 'dw1-provision-result.json');
    const remoteResult = Object.assign({}, result);
    delete remoteResult.outputPath;
    fs.writeFileSync(remoteResultPath, JSON.stringify(remoteResult, null, 2) + '\n');
    await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, remoteResultPath, target.fullName, destination, false, 'LocalAppData');
    result.remoteResult = 'dw1-provision-result.json';
    writeResult(outputPath, result);

    const logDir = effectiveJob.logDir || '/storage/emulated/0/XboxLogs/dw1';
    const logPath = path.join(logDir, 'provision-' + Date.now() + '.json');
    writeResult(logPath, result);
    result.logPath = logPath;
    writeResult(outputPath, result);
    out.steps.push('DW1-Disc provisioniert und per Ruecklesen verifiziert: ' + destination);
    log('Provisionierung abgeschlossen: ' + destination + ' Ziel ' + target.fullName);
    return result;
  } catch (error) {
    result.ok = false;
    result.error = String((error && error.message) || error);
    result.finished = new Date().toISOString();
    try { writeResult(outputPath, result); } catch (writeError) { log('Ergebnis schreiben fehlgeschlagen: ' + writeError.message); }
    throw error;
  } finally {
    if (releaseXbox) releaseXbox();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = {
  run: run,
  hashFile: hashFile,
  validateCue: validateCue,
  resolveSource: resolveSource,
  verifyLocal: verifyLocal,
  verifyRemoteFile: verifyRemoteFile,
  syntheticPayload: syntheticPayload,
  createSyntheticSource: createSyntheticSource,
  writeResult: writeResult,
  PROFILES: PROFILES,
  DEFAULT_FAMILY_PREFIX: DEFAULT_FAMILY_PREFIX,
  DEFAULT_SOURCE_ROOT: DEFAULT_SOURCE_ROOT
};
