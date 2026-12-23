'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  BufferedReader,
  IO_BUFFER_SIZE,
  ensureDirectory,
  lstatOrNull,
  markerPaths,
  readExactAt,
  removeFileIfExists,
  safeJoin,
  writeAll
} = require('./io.js');

const MRG_MAGIC = 0x1a47524d;
const DEFF_MAGIC = 0x46464544;
const BPE_MAGIC = 0x1a455042;
const MAX_BPE_BLOCK = 0x800;
const MAX_BPE_STACK = 65536;
const DRGN_BIN = /^DRGN(?:0|1|2[1234])?\.BIN$/i;

function detectType(header) {
  if (header.length < 8) {
    return null;
  }
  if (header.readUInt32LE(4) === BPE_MAGIC) {
    return 'bpe';
  }
  if (header.readUInt32LE(0) === MRG_MAGIC) {
    return 'mrg';
  }
  if (header.readUInt32LE(0) === DEFF_MAGIC) {
    return 'deff';
  }
  return null;
}

class ArchiveProcessor {
  constructor({ guard, logger = () => {}, maxDepth = 32, maxArchiveEntries = 65536 }) {
    this.guard = guard;
    this.logger = logger;
    this.maxDepth = maxDepth;
    this.maxArchiveEntries = maxArchiveEntries;
    this.counters = { archives: 0, bpe: 0, bytes: 0, files: 0 };
  }

  async detectFile(target) {
    const stat = await fs.promises.stat(target);
    if (!stat.isFile() || stat.size < 8) {
      return null;
    }
    const handle = await fs.promises.open(target, 'r');
    try {
      const header = Buffer.allocUnsafe(8);
      await readExactAt(handle, 0, header);
      return detectType(header);
    } finally {
      await handle.close();
    }
  }

  async hasResumeState(target) {
    const markers = markerPaths(target);
    return Boolean(await lstatOrNull(target) || await lstatOrNull(markers.packed) || await lstatOrNull(markers.bpeSource));
  }

  async process(target, depth = 0) {
    if (depth > this.maxDepth) {
      throw new Error(`Maximale Archivtiefe ${this.maxDepth} ueberschritten: ${target}`);
    }
    this.guard.checkRss();
    const targetStat = await lstatOrNull(target);
    const markers = markerPaths(target);
    const packedStat = await lstatOrNull(markers.packed);
    const bpeSourceStat = await lstatOrNull(markers.bpeSource);
    if (packedStat && bpeSourceStat) {
      throw new Error(`Mehrere Source-Marker fuer ${target}`);
    }
    if (packedStat) {
      if (!targetStat || !targetStat.isDirectory()) {
        throw new Error(`Packed-Marker ohne Zielverzeichnis: ${target}`);
      }
      await this.unpackArchive(target, depth);
      return;
    }
    if (bpeSourceStat) {
      await this.decompressBpe(target, depth);
      await this.process(target, depth + 1);
      return;
    }
    if (!targetStat || targetStat.isDirectory()) {
      return;
    }
    if (!targetStat.isFile()) {
      throw new Error(`Ungueltiger Dateityp: ${target}`);
    }
    const type = await this.detectFile(target);
    if (type === 'bpe') {
      await this.decompressBpe(target, depth);
      await this.process(target, depth + 1);
    } else if (type === 'mrg' || type === 'deff') {
      await this.unpackArchive(target, depth);
    }
  }

  async readBpeExpectedSize(source) {
    const handle = await fs.promises.open(source, 'r');
    try {
      const header = Buffer.allocUnsafe(8);
      await readExactAt(handle, 0, header);
      if (detectType(header) !== 'bpe') {
        throw new Error(`Keine BPE-Quelle: ${source}`);
      }
      return header.readUInt32LE(0);
    } finally {
      await handle.close();
    }
  }

  async decompressBpe(target, depth) {
    const markers = markerPaths(target);
    const source = markers.bpeSource;
    const part = markers.part;
    if (!await lstatOrNull(source)) {
      const targetStat = await lstatOrNull(target);
      if (!targetStat || !targetStat.isFile()) {
        throw new Error(`BPE-Quelldatei fehlt: ${target}`);
      }
      await fs.promises.rename(target, source);
    }
    const expectedSize = await this.readBpeExpectedSize(source);
    this.guard.checkFileSize(expectedSize);
    const existing = await lstatOrNull(target);
    if (existing) {
      if (!existing.isFile()) {
        throw new Error(`BPE-Ziel ist keine Datei: ${target}`);
      }
      if (existing.size === expectedSize) {
        await removeFileIfExists(source);
        await removeFileIfExists(part);
        return;
      }
      await removeFileIfExists(target);
    }
    await removeFileIfExists(part);
    this.guard.checkStorage(path.dirname(target), expectedSize);
    let sourceHandle = await fs.promises.open(source, 'r');
    let outputHandle = null;
    try {
      const sourceStat = await sourceHandle.stat();
      const reader = new BufferedReader(sourceHandle, sourceStat.size, 8, IO_BUFFER_SIZE);
      const header = Buffer.allocUnsafe(8);
      await readExactAt(sourceHandle, 0, header);
      const left = new Uint8Array(256);
      const right = new Uint8Array(256);
      const stack = new Uint16Array(MAX_BPE_STACK);
      const outputBuffer = Buffer.allocUnsafe(IO_BUFFER_SIZE);
      let outputBuffered = 0;
      let totalOutput = 0;
      outputHandle = await fs.promises.open(part, 'w');
      let blockSize = await reader.readUInt32LE();
      while (blockSize !== 0) {
        if (blockSize > MAX_BPE_BLOCK || totalOutput + blockSize > expectedSize) {
          throw new Error(`Ungueltige BPE-Blockgroesse ${blockSize} bei Byte ${reader.position - 4}`);
        }
        right.fill(0);
        for (let index = 0; index < 256; index++) {
          left[index] = index;
        }
        let key = 0;
        while (key < 256) {
          let pairs = await reader.readUInt8();
          if (pairs >= 0x80) {
            key = key - 0x7f + pairs;
            pairs = 0;
          }
          if (key < 0) {
            throw new Error(`Ungueltiger BPE-Dictionary-Index ${key}`);
          }
          if (key < 256) {
            for (let index = 0; index <= pairs; index++) {
              if (key >= 256) {
                throw new Error('BPE-Dictionary laeuft ueber');
              }
              const value = await reader.readUInt8();
              left[key] = value;
              if (value !== key) {
                right[key] = await reader.readUInt8();
              }
              key++;
            }
          }
        }
        let remaining = blockSize;
        while (remaining > 0) {
          stack[0] = await reader.readUInt8();
          let top = 1;
          let steps = 0;
          while (top > 0) {
            if (++steps > MAX_BPE_STACK) {
              throw new Error('BPE-Expansion ist zu tief oder zyklisch');
            }
            const value = stack[--top];
            if (value === left[value]) {
              if (remaining === 0) {
                throw new Error('BPE-Block erzeugt zu viele Bytes');
              }
              outputBuffer[outputBuffered++] = value;
              if (outputBuffered === outputBuffer.length) {
                await writeAll(outputHandle, outputBuffer);
                this.counters.bytes += outputBuffered;
                outputBuffered = 0;
                this.guard.checkRss();
              }
              remaining--;
              totalOutput++;
            } else {
              if (top + 2 > stack.length) {
                throw new Error('BPE-Stack ueberlaufen');
              }
              stack[top++] = right[value];
              stack[top++] = left[value];
            }
          }
        }
        const alignment = (4 - reader.position % 4) % 4;
        await reader.skip(alignment);
        blockSize = await reader.readUInt32LE();
        this.guard.checkRss();
      }
      if (totalOutput !== expectedSize) {
        throw new Error(`BPE-Groesse stimmt nicht: ${totalOutput} statt ${expectedSize}`);
      }
      if (outputBuffered > 0) {
        await writeAll(outputHandle, outputBuffer, 0, outputBuffered);
        this.counters.bytes += outputBuffered;
      }
      await outputHandle.close();
      outputHandle = null;
      await sourceHandle.close();
      sourceHandle = null;
      await fs.promises.rename(part, target);
      await removeFileIfExists(source);
      this.counters.bpe++;
      this.logger(`BPE ${path.basename(target)}: ${expectedSize} Bytes`);
    } finally {
      if (outputHandle) {
        await outputHandle.close();
      }
      if (sourceHandle) {
        await sourceHandle.close();
      }
    }
  }

  async unpackArchive(target, depth) {
    const markers = markerPaths(target);
    const source = markers.packed;
    if (!await lstatOrNull(source)) {
      const targetStat = await lstatOrNull(target);
      if (!targetStat || !targetStat.isFile()) {
        throw new Error(`Archivquelle fehlt: ${target}`);
      }
      await fs.promises.rename(target, source);
      await ensureDirectory(target);
    } else {
      await ensureDirectory(target);
    }
    const type = await this.detectFile(source);
    if (type === 'mrg') {
      await this.unpackMrg(source, target, depth);
    } else if (type === 'deff') {
      await this.unpackDeff(source, target, depth);
    } else {
      throw new Error(`Unbekanntes Archivformat: ${source}`);
    }
    await removeFileIfExists(source);
    this.counters.archives++;
    this.logger(`Archiv ${path.basename(target)} entpackt`);
  }

  async unpackMrg(source, targetDirectory, depth) {
    const sourceHandle = await fs.promises.open(source, 'r');
    try {
      const sourceStat = await sourceHandle.stat();
      const header = Buffer.allocUnsafe(8);
      await readExactAt(sourceHandle, 0, header);
      if (header.readUInt32LE(0) !== MRG_MAGIC) {
        throw new Error(`Keine MRG-Quelle: ${source}`);
      }
      const count = header.readUInt32LE(4);
      if (count > this.maxArchiveEntries || 8 + count * 8 > sourceStat.size) {
        throw new Error(`MRG-Eintragstabelle ist zu gross oder ungueltig: ${count}`);
      }
      const sectorAligned = DRGN_BIN.test(path.basename(targetDirectory));
      const rawOffsets = new Uint32Array(count);
      const sizes = new Uint32Array(count);
      const resolvedOffsets = new Float64Array(count);
      const parents = new Int32Array(count);
      parents.fill(-1);
      const firstRealByOffset = new Map();
      const reader = new BufferedReader(sourceHandle, sourceStat.size, 8, IO_BUFFER_SIZE);
      for (let index = 0; index < count; index++) {
        const rawOffset = await reader.readUInt32LE();
        const size = await reader.readUInt32LE();
        rawOffsets[index] = rawOffset;
        sizes[index] = size;
        if (size !== 0) {
          if (firstRealByOffset.has(rawOffset)) {
            parents[index] = firstRealByOffset.get(rawOffset);
          } else {
            resolvedOffsets[index] = sectorAligned ? rawOffset * USER_SECTOR_SIZE_FOR_MRG : rawOffset;
            firstRealByOffset.set(rawOffset, index);
          }
        } else {
          parents[index] = -2;
        }
      }
      for (let index = 0; index < count; index++) {
        if (sizes[index] !== 0) {
          continue;
        }
        const parent = firstRealByOffset.get(rawOffsets[index]);
        if (parent === undefined) {
          parents[index] = -1;
          resolvedOffsets[index] = rawOffsets[index];
        } else {
          parents[index] = parent;
          resolvedOffsets[index] = resolvedOffsets[parent];
        }
      }
      for (let index = 0; index < count; index++) {
        if (parents[index] !== -1) {
          continue;
        }
        const offset = resolvedOffsets[index];
        const size = sizes[index];
        if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > sourceStat.size) {
          throw new Error(`MRG-Eintrag ${index} liegt ausserhalb der Quelle`);
        }
        this.guard.checkFileSize(size);
      }
      await this.writeMrgMap(targetDirectory, sizes, parents);
      for (let index = 0; index < count; index++) {
        if (parents[index] !== -1) {
          continue;
        }
        const child = safeJoin(targetDirectory, String(index));
        await this.ensureRangeChild(sourceHandle, resolvedOffsets[index], sizes[index], child, depth);
      }
    } finally {
      await sourceHandle.close();
    }
  }

  async writeMrgMap(targetDirectory, sizes, parents) {
    const target = safeJoin(targetDirectory, 'mrg');
    const part = markerPaths(target).part;
    await removeFileIfExists(part);
    const handle = await fs.promises.open(part, 'w');
    try {
      let chunk = '';
      for (let index = 0; index < sizes.length; index++) {
        const parent = parents[index] === -1 ? index : parents[index];
        chunk += `${index}=${parent};${sizes[index]}\n`;
        if (chunk.length >= 32768) {
          await writeAll(handle, Buffer.from(chunk, 'ascii'));
          chunk = '';
        }
      }
      if (chunk) {
        await writeAll(handle, Buffer.from(chunk, 'ascii'));
      }
    } finally {
      await handle.close();
    }
    await fs.promises.rename(part, target);
  }

  async unpackDeff(source, targetDirectory, depth) {
    const sourceHandle = await fs.promises.open(source, 'r');
    try {
      const sourceStat = await sourceHandle.stat();
      const header = Buffer.allocUnsafe(8);
      await readExactAt(sourceHandle, 0, header);
      if (header.readUInt32LE(0) !== DEFF_MAGIC) {
        throw new Error(`Keine DEFF-Quelle: ${source}`);
      }
      const count = header.readUInt16LE(6);
      if (8 + count * 8 > sourceStat.size) {
        throw new Error(`DEFF-Eintragstabelle ist ungueltig: ${count}`);
      }
      const pointers = new Uint32Array(count + 1);
      const reader = new BufferedReader(sourceHandle, sourceStat.size, 8, IO_BUFFER_SIZE);
      for (let index = 0; index < count; index++) {
        await reader.skip(4);
        pointers[index] = await reader.readUInt32LE();
      }
      pointers[count] = sourceStat.size;
      for (let index = 0; index < count; index++) {
        const offset = pointers[index];
        const size = pointers[index + 1] - offset;
        if (offset > sourceStat.size || size < 0 || offset + size > sourceStat.size) {
          throw new Error(`DEFF-Eintrag ${index} liegt ausserhalb der Quelle`);
        }
        this.guard.checkFileSize(size);
        const child = safeJoin(targetDirectory, String(index));
        await this.ensureRangeChild(sourceHandle, offset, size, child, depth);
      }
    } finally {
      await sourceHandle.close();
    }
  }

  async ensureRangeChild(sourceHandle, offset, size, child, depth) {
    if (await this.hasResumeState(child)) {
      await this.process(child, depth + 1);
      return;
    }
    await this.extractRange(sourceHandle, offset, size, child);
    await this.process(child, depth + 1);
  }

  async extractRange(sourceHandle, offset, size, target) {
    this.guard.checkFileSize(size);
    this.guard.checkStorage(path.dirname(target), size);
    const part = markerPaths(target).part;
    await removeFileIfExists(part);
    const outputHandle = await fs.promises.open(part, 'w');
    try {
      const buffer = Buffer.allocUnsafe(IO_BUFFER_SIZE);
      let position = offset;
      let remaining = size;
      while (remaining > 0) {
        const count = Math.min(buffer.length, remaining);
        await readExactAt(sourceHandle, position, buffer, 0, count);
        await writeAll(outputHandle, buffer, 0, count);
        position += count;
        remaining -= count;
        this.counters.bytes += count;
        this.guard.checkRss();
      }
    } finally {
      await outputHandle.close();
    }
    await fs.promises.rename(part, target);
    this.counters.files++;
  }
}

const USER_SECTOR_SIZE_FOR_MRG = 0x800;

module.exports = {
  ArchiveProcessor,
  BPE_MAGIC,
  DEFF_MAGIC,
  MRG_MAGIC,
  detectType
};
