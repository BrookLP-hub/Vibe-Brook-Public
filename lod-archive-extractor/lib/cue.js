'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_CUE_BYTES = 64 * 1024;

function parseTimestamp(value) {
  const match = /^(\d+):(\d{2}):(\d{2})$/.exec(value);
  if (!match) {
    throw new Error(`Ungueltiger CUE-Index: ${value}`);
  }
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const frames = Number(match[3]);
  if (seconds >= 60 || frames >= 75) {
    throw new Error(`Ungueltiger CUE-Index: ${value}`);
  }
  return (minutes * 60 + seconds) * 75 + frames;
}

function parseCue(text, cuePath) {
  if (Buffer.byteLength(text, 'utf8') > MAX_CUE_BYTES) {
    throw new Error(`CUE ist groesser als ${MAX_CUE_BYTES} Bytes: ${cuePath}`);
  }
  const files = [];
  const tracks = [];
  const indexes = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const file = /^FILE\s+"([^"]+)"\s+BINARY$/i.exec(line);
    if (file) {
      files.push(file[1]);
      continue;
    }
    const track = /^TRACK\s+(\d+)\s+(\S+)$/i.exec(line);
    if (track) {
      tracks.push({ number: Number(track[1]), mode: track[2].toUpperCase() });
      continue;
    }
    const index = /^INDEX\s+(\d+)\s+(\S+)$/i.exec(line);
    if (index) {
      indexes.push({ number: Number(index[1]), timestamp: index[2] });
    }
  }
  if (files.length !== 1 || tracks.length !== 1 || indexes.length !== 1) {
    throw new Error(`Nur Single-File/Single-Track/Single-INDEX-CUEs werden unterstützt: ${cuePath}`);
  }
  if (tracks[0].number !== 1 || tracks[0].mode !== 'MODE2/2352') {
    throw new Error(`Nur TRACK 01 MODE2/2352 wird unterstützt: ${cuePath}`);
  }
  if (indexes[0].number !== 1 || parseTimestamp(indexes[0].timestamp) !== 0) {
    throw new Error(`Nur INDEX 01 00:00:00 wird unterstützt: ${cuePath}`);
  }
  if (path.isAbsolute(files[0])) {
    throw new Error(`Absoluter BIN-Pfad in CUE nicht erlaubt: ${files[0]}`);
  }
  const cueDirectory = path.dirname(path.resolve(cuePath));
  const binPath = path.resolve(cueDirectory, files[0]);
  const relative = path.relative(cueDirectory, binPath);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error(`BIN-Pfad verlaesst das CUE-Verzeichnis: ${files[0]}`);
  }
  return {
    cuePath: path.resolve(cuePath),
    binPath,
    name: path.basename(cuePath, path.extname(cuePath)),
    sectorSize: 2352,
    dataOffset: 24
  };
}

async function readCue(cuePath) {
  const stat = await fs.promises.stat(cuePath);
  if (!stat.isFile() || stat.size > MAX_CUE_BYTES) {
    throw new Error(`CUE fehlt oder ist zu gross: ${cuePath}`);
  }
  const text = await fs.promises.readFile(cuePath, 'utf8');
  return parseCue(text, cuePath);
}

function rawImage(binPath) {
  return {
    cuePath: null,
    binPath: path.resolve(binPath),
    name: path.basename(binPath, path.extname(binPath)),
    sectorSize: 2352,
    dataOffset: 24
  };
}

async function discoverImages(input) {
  const resolved = path.resolve(input);
  const stat = await fs.promises.stat(resolved);
  if (stat.isFile()) {
    if (resolved.toLowerCase().endsWith('.cue')) {
      return [await readCue(resolved)];
    }
    if (resolved.toLowerCase().endsWith('.bin')) {
      return [rawImage(resolved)];
    }
    throw new Error(`Nur .cue und .bin werden unterstützt: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Eingabe ist weder Datei noch Verzeichnis: ${resolved}`);
  }
  const entries = await fs.promises.readdir(resolved, { withFileTypes: true });
  const images = [];
  const referenced = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.cue')) {
      continue;
    }
    const image = await readCue(path.join(resolved, entry.name));
    images.push(image);
    referenced.add(image.binPath);
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.bin')) {
      continue;
    }
    const binPath = path.join(resolved, entry.name);
    if (!referenced.has(binPath)) {
      images.push(rawImage(binPath));
    }
  }
  images.sort((left, right) => left.name.localeCompare(right.name, 'en', { numeric: true }));
  return images;
}

module.exports = {
  MAX_CUE_BYTES,
  discoverImages,
  parseCue,
  parseTimestamp,
  readCue,
  rawImage
};
