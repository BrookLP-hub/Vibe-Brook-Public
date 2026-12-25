'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ArchiveProcessor } = require('./archives.js');
const { discoverImages } = require('./cue.js');
const {
  RAW_SECTOR_SIZE,
  SectorImage,
  USER_SECTOR_SIZE
} = require('./iso.js');
const {
  IO_BUFFER_SIZE,
  ResourceGuard,
  acquireExclusiveLock,
  ensureDirectory,
  lstatOrNull,
  markerPaths,
  releaseExclusiveLock,
  removeFileIfExists,
  safeJoin,
  writeAll
} = require('./io.js');

class Extractor {
  constructor({ outputDir, resume = false, only = null, reserveMb = 1024, maxRssMb = 256, maxFileMb = 2048, logger = () => {} }) {
    this.outputDir = path.resolve(outputDir);
    this.resume = resume;
    this.only = only;
    this.logger = logger;
    this.guard = new ResourceGuard({
      reserveBytes: reserveMb * 1024 ** 2,
      maxRssBytes: maxRssMb * 1024 ** 2,
      maxFileBytes: maxFileMb * 1024 ** 2
    });
    this.maxRssMb = maxRssMb;
    this.maxFileMb = maxFileMb;
  }

  async run(input) {
    const images = await discoverImages(input);
    const selected = this.only === null ? images : images.filter(image => image.name.toLowerCase().includes(this.only.toLowerCase()));
    if (selected.length === 0) {
      throw new Error('Keine passenden Images gefunden');
    }
    await ensureDirectory(this.outputDir);
    const lock = await acquireExclusiveLock(this.outputDir);
    try {
      const reports = [];
      for (const image of selected) {
        reports.push(await this.extractImage(image));
      }
      return reports;
    } finally {
      await releaseExclusiveLock(lock);
    }
  }

  async extractImage(image) {
    const outputDirectory = safeJoin(this.outputDir, image.name);
    const existing = await lstatOrNull(outputDirectory);
    if (existing && !this.resume) {
      const entries = existing.isDirectory() ? await fs.promises.readdir(outputDirectory) : [outputDirectory];
      if (entries.length > 0) {
        throw new Error(`Ausgabeverzeichnis ist nicht leer; --resume verwenden oder ein neues Ziel wählen: ${outputDirectory}`);
      }
    }
    await ensureDirectory(outputDirectory);
    const inputStat = await fs.promises.stat(image.binPath);
    const freeBefore = this.guard.checkStorage(outputDirectory, 0);
    const started = Date.now();
    this.logger(`Image ${image.name}: ${inputStat.size} Bytes, ${freeBefore} Bytes frei`);
    const processor = new ArchiveProcessor({ guard: this.guard, logger: this.logger });
    const state = { files: 0, directories: 0, bytes: 0, skipped: 0, filesSeen: 0 };
    const sectorImage = await SectorImage.open(image.binPath);
    try {
      await this.extractDirectory(sectorImage, sectorImage.root, outputDirectory, 0, new Set(), state, processor);
    } finally {
      await sectorImage.close();
    }
    const freeAfter = this.guard.checkStorage(outputDirectory, 0);
    const report = {
      image: image.name,
      source: image.binPath,
      cue: image.cuePath,
      output: outputDirectory,
      inputBytes: inputStat.size,
      filesWritten: state.files,
      directoriesWritten: state.directories,
      bytesWritten: state.bytes + processor.counters.bytes,
      existingFilesSkipped: state.skipped,
      archivesUnpacked: processor.counters.archives,
      bpeFilesDecompressed: processor.counters.bpe,
      archiveFilesWritten: processor.counters.files,
      freeBefore,
      freeAfter,
      maxObservedRss: this.guard.maxObservedRss,
      maxRssLimit: this.guard.maxRssBytes,
      reserveBytes: this.guard.reserveBytes,
      elapsedMs: Date.now() - started,
      complete: true
    };
    await fs.promises.writeFile(path.join(outputDirectory, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    this.logger(`Image ${image.name} fertig: ${report.filesWritten + report.archiveFilesWritten} Dateien, maxRSS ${report.maxObservedRss} Bytes, ${freeAfter} Bytes frei`);
    return report;
  }

  async extractDirectory(sectorImage, directory, outputDirectory, depth, active, state, processor) {
    if (depth > 64) {
      throw new Error(`ISO-Verzeichnistiefe ueberschritten: ${outputDirectory}`);
    }
    const key = `${directory.extent}:${directory.length}`;
    if (active.has(key)) {
      throw new Error(`ISO-Verzeichniszyklus erkannt: ${key}`);
    }
    active.add(key);
    try {
      let seen = 0;
      for await (const entry of sectorImage.directoryEntries(directory)) {
        if (entry.name === '.' || entry.name === '..') {
          continue;
        }
        const target = safeJoin(outputDirectory, entry.name);
        if ((entry.flags & 2) !== 0) {
          const existing = await lstatOrNull(target);
          if (existing && !existing.isDirectory()) {
            throw new Error(`Verzeichnisziel ist eine Datei: ${target}`);
          }
          await ensureDirectory(target);
          if (!existing) {
            state.directories++;
          }
          await this.extractDirectory(sectorImage, entry, target, depth + 1, active, state, processor);
        } else {
          await this.extractFile(sectorImage, entry, target, state, processor);
        }
        seen++;
        state.filesSeen = (state.filesSeen || 0) + 1;
        if (state.filesSeen > 1000000) {
          throw new Error('ISO-Dateilimit ueberschritten');
        }
        if (seen % 64 === 0) {
          this.guard.checkRss();
        }
      }
    } finally {
      active.delete(key);
    }
  }

  async extractFile(sectorImage, entry, target, state, processor) {
    sectorImage.validateExtent(entry);
    const expectedSize = sectorImage.expectedFileSize(entry);
    this.guard.checkFileSize(expectedSize);
    if (await processor.hasResumeState(target)) {
      await processor.process(target, 0);
      state.skipped++;
      return;
    }
    const markers = markerPaths(target);
    await removeFileIfExists(markers.part);
    this.guard.checkStorage(path.dirname(target), expectedSize);
    const written = await this.extractIsoFile(sectorImage, entry, markers.part);
    await fs.promises.rename(markers.part, target);
    state.files++;
    state.bytes += written;
    await processor.process(target, 0);
  }

  async extractIsoFile(sectorImage, entry, part) {
    const outputHandle = await fs.promises.open(part, 'w');
    try {
      const sectorsPerChunk = Math.floor(IO_BUFFER_SIZE / RAW_SECTOR_SIZE);
      const input = Buffer.allocUnsafe(sectorsPerChunk * RAW_SECTOR_SIZE);
      const output = Buffer.allocUnsafe(IO_BUFFER_SIZE);
      let outputLength = 0;
      const flush = async () => {
        if (outputLength > 0) {
          await writeAll(outputHandle, output, 0, outputLength);
          outputLength = 0;
        }
      };
      const append = async (source, offset, length) => {
        let consumed = 0;
        while (consumed < length) {
          if (outputLength === output.length) {
            await flush();
          }
          const count = Math.min(length - consumed, output.length - outputLength);
          source.copy(output, outputLength, offset + consumed, offset + consumed + count);
          outputLength += count;
          consumed += count;
        }
      };
      const sectorCount = Math.ceil(entry.length / USER_SECTOR_SIZE);
      const rawFile = sectorImage.isRawFile(entry.name);
      let dataRead = 0;
      let written = 0;
      for (let firstSector = 0; firstSector < sectorCount; firstSector += sectorsPerChunk) {
        const chunkSectors = Math.min(sectorsPerChunk, sectorCount - firstSector);
        await sectorImage.readRawSectors(entry.extent + firstSector, chunkSectors, input);
        for (let index = 0; index < chunkSectors; index++) {
          const raw = input.subarray(index * RAW_SECTOR_SIZE, (index + 1) * RAW_SECTOR_SIZE);
          if (rawFile) {
            await append(raw, 0, RAW_SECTOR_SIZE);
            dataRead += RAW_SECTOR_SIZE;
            written += RAW_SECTOR_SIZE;
          } else {
            const form2 = ((raw[18] >>> 5) & 1) !== 0;
            const sectorSize = form2 ? 2324 : USER_SECTOR_SIZE;
            const count = Math.min(sectorSize, entry.length - dataRead);
            if (count < 0) {
              throw new Error(`Ungueltige Dateigroesse fuer ${entry.name}`);
            }
            if (count > 0) {
              await append(raw, 24, count);
              written += count;
            }
            dataRead += sectorSize;
          }
        }
        this.guard.checkRss();
      }
      await flush();
      const expected = rawFile ? sectorCount * RAW_SECTOR_SIZE : entry.length;
      if (written !== expected) {
        throw new Error(`ISO-Dateigroesse stimmt nicht fuer ${entry.name}: ${written} statt ${expected}`);
      }
      return written;
    } finally {
      await outputHandle.close();
    }
  }
}

module.exports = {
  Extractor
};
