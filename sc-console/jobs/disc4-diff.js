'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const OLD_ROOT = '/storage/emulated/0/Roms/TloD unpacked/Legend of Dragoon, The (USA) (Disc 4)';
const NEW_ROOT = '/storage/emulated/0/Roms/TloD-disc4-neu/Legend of Dragoon, The (USA) (Disc 4)';
const OUTPUT_PATH = '/storage/emulated/0/sc-console/disc4-diff-result.json';

function log(message) {
  console.log(new Date().toISOString(), '[disc4-diff]', message);
}

async function walk(root, relative, entries) {
  const directory = path.join(root, relative);
  const dirents = await fs.promises.readdir(directory, { withFileTypes: true });
  dirents.sort(function (a, b) { return a.name.localeCompare(b.name); });
  for (const dirent of dirents) {
    const child = relative ? relative + '/' + dirent.name : dirent.name;
    if (child === 'report.json') continue;
    const full = path.join(root, child);
    if (dirent.isDirectory()) {
      entries.push({ path: child, type: 'directory' });
      await walk(root, child, entries);
    } else if (dirent.isFile()) {
      const stat = await fs.promises.stat(full);
      entries.push({ path: child, type: 'file', size: stat.size });
    } else {
      entries.push({ path: child, type: 'other' });
    }
  }
  return entries;
}

async function manifest(root) {
  const entries = await walk(root, '', []);
  const stats = { files: 0, directories: 0, other: 0, bytes: 0 };
  for (const entry of entries) {
    if (entry.type === 'file') {
      stats.files += 1;
      stats.bytes += entry.size;
    } else if (entry.type === 'directory') {
      stats.directories += 1;
    } else {
      stats.other += 1;
    }
  }
  return { entries: entries, stats: stats };
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function compareDirectories(oldRoot, newRoot, options) {
  const opts = options || {};
  const logProgress = opts.log || function () {};
  const started = new Date().toISOString();
  const startedMs = Date.now();
  logProgress('Lese alten Baum: ' + oldRoot);
  const oldManifest = await manifest(oldRoot);
  logProgress('Lese neuen Baum: ' + newRoot);
  const newManifest = await manifest(newRoot);
  const oldEntries = new Map(oldManifest.entries.map(function (entry) { return [entry.path, entry]; }));
  const newEntries = new Map(newManifest.entries.map(function (entry) { return [entry.path, entry]; }));
  const counts = { missingInNew: 0, missingInOld: 0, typeChanged: 0, sizeChanged: 0, contentChanged: 0 };
  const examples = { missingInNew: [], missingInOld: [], typeChanged: [], sizeChanged: [], contentChanged: [] };
  const commonFiles = [];
  function add(kind, entry, details) {
    counts[kind] += 1;
    if (examples[kind].length < 50) examples[kind].push(Object.assign({ path: entry.path }, details || {}));
  }
  for (const entry of oldManifest.entries) {
    const other = newEntries.get(entry.path);
    if (!other) {
      add('missingInNew', entry, { oldType: entry.type, oldSize: entry.size });
    } else if (entry.type !== other.type) {
      add('typeChanged', entry, { oldType: entry.type, newType: other.type });
    } else if (entry.type === 'file' && entry.size !== other.size) {
      add('sizeChanged', entry, { oldSize: entry.size, newSize: other.size });
    } else if (entry.type === 'file') {
      commonFiles.push({ path: entry.path, size: entry.size });
    }
  }
  for (const entry of newManifest.entries) {
    if (!oldEntries.has(entry.path)) add('missingInOld', entry, { newType: entry.type, newSize: entry.size });
  }
  logProgress('Metadaten verglichen; hashe ' + commonFiles.length + ' gemeinsame Dateien');
  let cursor = 0;
  let hashed = 0;
  const workers = [];
  const workerCount = Math.max(1, Math.min(2, Number(opts.workers || 2)));
  for (let worker = 0; worker < workerCount; worker++) {
    workers.push((async function () {
      for (;;) {
        const index = cursor++;
        if (index >= commonFiles.length) return;
        const entry = commonFiles[index];
        const oldHash = await hashFile(path.join(oldRoot, entry.path));
        const newHash = await hashFile(path.join(newRoot, entry.path));
        if (oldHash !== newHash) add('contentChanged', entry, { oldSha256: oldHash, newSha256: newHash });
        hashed += 1;
        if (hashed % 2000 === 0) logProgress('Gehasht: ' + hashed + '/' + commonFiles.length);
      }
    })());
  }
  await Promise.all(workers);
  const total = Object.values(counts).reduce(function (sum, count) { return sum + count; }, 0);
  const result = {
    ok: true,
    identical: total === 0,
    oldRoot: oldRoot,
    newRoot: newRoot,
    excluded: ['report.json'],
    started: started,
    finished: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    old: oldManifest.stats,
    new: newManifest.stats,
    commonFiles: commonFiles.length,
    hashedFiles: hashed,
    differenceCount: total,
    differences: counts,
    examples: examples
  };
  logProgress('Fertig: ' + (result.identical ? 'identisch' : total + ' Unterschiede') + ', ' + hashed + ' Dateien gehasht');
  return result;
}

async function run(job, out) {
  const result = await compareDirectories(OLD_ROOT, NEW_ROOT, { log: log });
  result.job = job;
  result.outputPath = OUTPUT_PATH;
  result.steps = out.steps;
  out.steps.push('Disc-4-Baume rekursiv verglichen');
  out.steps.push('Ergebnis: ' + OUTPUT_PATH);
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(result, null, 2) + '\n');
  return result;
}

module.exports = { compareDirectories: compareDirectories, hashFile: hashFile, manifest: manifest, run: run, OLD_ROOT: OLD_ROOT, NEW_ROOT: NEW_ROOT, OUTPUT_PATH: OUTPUT_PATH };
