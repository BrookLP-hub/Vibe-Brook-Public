'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const probes = require('./scuwpp-probes');
const runtime = require('./scuwpp-runtime-provision');

const ARCHIVE_URL = 'https://github.com/Legend-of-Dragoon-Modding/Severed-Chains/archive/f69e89944bf299c98938e96949c3c6f362853d94.zip';
const ARCHIVE_PREFIX = 'Severed-Chains-f69e89944bf299c98938e96949c3c6f362853d94/';
const RUNTIME_DIRECTORIES = ['gfx', 'lang', 'patches', 'mods'];
const EXPECTED_FILES = 433;
const EXPECTED_BYTES = 7603492;
const EXPECTED_ROOT_SHA256 = 'b7b7152a051c694b29fc4440ddcd7c77ce575f8b51e1c666505eb7fb2e194e17';
const DISC_ROOT = '/storage/emulated/0/Documents/Severed Chains/ISOs';

function log(message) { console.log(new Date().toISOString(), '[scuwpp-game-runtime]', message); }
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function hashLargeFile(file) {
  return new Promise(function (resolve, reject) {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file);
    input.on('data', function (chunk) { hash.update(chunk); });
    input.on('end', function () { resolve(hash.digest('hex')); });
    input.on('error', reject);
  });
}

function runtimeRoot(files) {
  const payload = files.slice().sort(function (a, b) { return a.path.localeCompare(b.path); }).map(function (file) {
    return file.sha256 + '  ' + file.path + '\n';
  }).join('');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function extractRuntime(archive, outDir) {
  const zip = fs.readFileSync(archive);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP-Endrecord fehlt');
  const count = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const files = [];
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('Ungueltiger ZIP-Central-Header');
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    if (!name.startsWith(ARCHIVE_PREFIX) || name.endsWith('/')) continue;
    const relative = name.slice(ARCHIVE_PREFIX.length);
    if (!RUNTIME_DIRECTORIES.includes(relative.split('/')[0])) continue;
    if (relative.includes('\\') || relative.split('/').includes('..') || relative.startsWith('/')) throw new Error('Unsicherer ZIP-Pfad: ' + relative);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('ZIP64 wird nicht unterstuetzt: ' + relative);
    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Ungueltiger ZIP-Local-Header: ' + relative);
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
    const data = method === 0 ? compressed : (method === 8 ? zlib.inflateRawSync(compressed) : null);
    if (!data) throw new Error('ZIP-Methode wird nicht unterstuetzt: ' + method + ' fuer ' + relative);
    if (data.length !== uncompressedSize) throw new Error('ZIP-Groessenfehler: ' + relative);
    const full = path.join(outDir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
    files.push({ path: relative, full: full, sha256: sha256File(full), size: data.length });
  }
  return files;
}

async function verifyRemote(ctx, target, files, tmp) {
  let verified = 0;
  for (const file of files) {
    const parts = file.path.split('/');
    const name = parts.pop();
    const sub = parts.join('/');
    const local = path.join(tmp, 'verify', file.path);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    await ctx.xboxApi.readFileFull(ctx.xboxCfg || {}, 'LocalAppData', target.fullName, sub, name, local);
    const actual = sha256File(local);
    if (actual !== file.sha256) throw new Error('Xbox-HASH-STIMMT-NICHT: ' + file.path);
    verified += 1;
  }
  return verified;
}

async function remoteFileSize(ctx, pfn, name) {
  const result = await ctx.xboxApi.listFiles(ctx.xboxCfg || {}, 'LocalAppData', pfn, 'isos');
  const items = (result && result.items) || [];
  const item = items.find(function (entry) { return String(entry.Name || entry.name || '') === name; });
  if (!item) throw new Error('Disc nach Push nicht gefunden: ' + name);
  return Number(item.FileSize === undefined ? item.fileSize : item.FileSize);
}

async function transferDiscs(ctx, target, job, result) {
  const discs = [];
  const discRoot = ctx.discRoot || DISC_ROOT;
  for (const disc of job.discImages || []) {
    const source = path.resolve(String(disc.source || ''));
    if (!source.startsWith(discRoot + path.sep) || !/\.bin$/i.test(source)) throw new Error('Unzulaessige Disc-Quelle: ' + source);
    const stat = fs.statSync(source);
    if (!stat.isFile() || stat.size !== Number(disc.expectedSize)) throw new Error('Disc-Groesse stimmt nicht: ' + path.basename(source));
    const name = path.basename(source);
    const sha256 = await hashLargeFile(source);
    log('Disc-Quelle gehasht: ' + name + ' bytes=' + stat.size);
    await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, source, target.fullName, 'isos', false, 'LocalAppData');
    const remoteSize = await remoteFileSize(ctx, target.fullName, name);
    if (remoteSize !== stat.size) throw new Error('Disc-Zielgroesse stimmt nicht: ' + name + ' ' + remoteSize + ' != ' + stat.size);
    discs.push({ name: name, size: stat.size, sha256: sha256, remoteSize: remoteSize });
    result.discs = discs;
    log('Disc uebertragen und Zielgroesse geprueft: ' + name);
  }
  return discs;
}

async function run(ctx, job, out) {
  const persistDir = ctx.persistDir || '/storage/emulated/0/sc-console';
  const outputPath = job.outputPath || path.join(persistDir, 'scuwpp-game-runtime-provision-result.json');
  const id = String(job.id || '');
  if (id && fs.existsSync(outputPath)) {
    try {
      const previous = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      if (previous.id === id && previous.ok === true) return Object.assign({}, previous, { skipped: true });
    } catch (e) {}
  }
  const result = { ok: false, id: id, runtimeVerified: 0, discs: [] };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-game-runtime-'));
  const sleepFn = ctx.sleep || sleep;
  let releaseXbox = null;
  try {
    if (ctx.acquireXboxLock) releaseXbox = await ctx.acquireXboxLock('scuwpp-game-runtime-provision');
    const appsResult = await ctx.xboxApi.listApps(ctx.xboxCfg || {});
    const apps = (appsResult && appsResult.apps) || [];
    const target = probes.selectPackage(apps, runtime.DEFAULT_FAMILY_PREFIX);
    if (!target) throw new Error('SCUWPP GL Probe nicht gefunden');
    result.target = runtime.appIdentity(target);
    const archive = ctx.runtimeArchive || path.join(tmp, 'upstream.zip');
    if (!ctx.runtimeArchive) await probes.downloadFile(ARCHIVE_URL, archive);
    result.archiveSha256 = sha256File(archive);
    const files = extractRuntime(archive, path.join(tmp, 'runtime'));
    const root = runtimeRoot(files);
    const bytes = files.reduce(function (sum, file) { return sum + file.size; }, 0);
    result.runtime = { files: files.length, bytes: bytes, rootSha256: root };
    if (files.length !== (ctx.runtimeExpectedFiles || EXPECTED_FILES) || bytes !== (ctx.runtimeExpectedBytes || EXPECTED_BYTES) || root !== (ctx.runtimeExpectedRoot || EXPECTED_ROOT_SHA256)) {
      throw new Error('Runtime-Root stimmt nicht: files=' + files.length + ' bytes=' + bytes + ' root=' + root);
    }
    for (const directory of RUNTIME_DIRECTORIES) {
      await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, path.join(tmp, 'runtime', directory), target.fullName, '', true, 'LocalAppData');
    }
    await sleepFn(3000);
    result.runtimeVerified = await verifyRemote(ctx, target, files, tmp);
    result.discs = await transferDiscs(ctx, target, job, result);
    const mode = path.join(tmp, 'scuwpp-probe-mode.txt');
    fs.writeFileSync(mode, 'boot\n');
    await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, mode, target.fullName, '', false, 'LocalAppData');
    result.ok = true;
    result.finished = new Date().toISOString();
    runtime.writeResult(outputPath, result);
    out.steps.push(result.runtimeVerified + ' Runtime-Dateien und ' + result.discs.length + ' Discs bereitgestellt');
    return result;
  } catch (e) {
    result.error = String((e && e.message) || e);
    try { runtime.writeResult(outputPath, result); } catch (writeError) {}
    throw e;
  } finally {
    if (releaseXbox) releaseXbox();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = {
  run: run,
  extractRuntime: extractRuntime,
  runtimeRoot: runtimeRoot,
  hashLargeFile: hashLargeFile,
  ARCHIVE_URL: ARCHIVE_URL,
  EXPECTED_FILES: EXPECTED_FILES,
  EXPECTED_BYTES: EXPECTED_BYTES,
  EXPECTED_ROOT_SHA256: EXPECTED_ROOT_SHA256
};
