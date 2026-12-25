'use strict';

const fs = require('node:fs');
const { readExactAt } = require('./io.js');

const RAW_SECTOR_SIZE = 2352;
const USER_SECTOR_SIZE = 2048;
const DATA_OFFSET = 24;
const PVD_SECTOR = 16;

function parseDirectoryRecord(buffer, offset) {
  const recordLength = buffer[offset];
  if (recordLength === 0) {
    return null;
  }
  if (recordLength < 34 || offset + recordLength > buffer.length) {
    throw new Error(`Ungueltiger ISO-Verzeichniseintrag bei Offset ${offset}`);
  }
  const nameLength = buffer[offset + 32];
  if (33 + nameLength > recordLength) {
    throw new Error(`Ungueltiger ISO-Dateiname bei Offset ${offset}`);
  }
  const nameBytes = buffer.subarray(offset + 33, offset + 33 + nameLength);
  let name;
  if (nameLength === 1 && nameBytes[0] === 0) {
    name = '.';
  } else if (nameLength === 1 && nameBytes[0] === 1) {
    name = '..';
  } else {
    name = nameBytes.toString('latin1');
    const version = name.lastIndexOf(';');
    if (version !== -1) {
      name = name.slice(0, version);
    }
  }
  return {
    name,
    recordLength,
    extendedAttributeLength: buffer[offset + 1],
    extent: buffer.readUInt32LE(offset + 2),
    length: buffer.readUInt32LE(offset + 10),
    flags: buffer[offset + 25],
    fileUnitSize: buffer[offset + 26],
    interleaveGap: buffer[offset + 27]
  };
}

class SectorImage {
  static async open(binPath) {
    const handle = await fs.promises.open(binPath, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < (PVD_SECTOR + 1) * RAW_SECTOR_SIZE || stat.size % RAW_SECTOR_SIZE !== 0) {
        throw new Error(`BIN ist keine vollständige MODE2/2352-Datei: ${binPath}`);
      }
      const image = new SectorImage(binPath, handle, stat.size);
      image.root = await image.readRootDirectory();
      return image;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  constructor(binPath, handle, size) {
    this.binPath = binPath;
    this.handle = handle;
    this.size = size;
    this.sectorCount = size / RAW_SECTOR_SIZE;
    this.root = null;
  }

  async close() {
    await this.handle.close();
  }

  async readRawSector(sector, target) {
    if (!Number.isInteger(sector) || sector < 0 || sector >= this.sectorCount) {
      throw new Error(`Sektor ausserhalb des Images: ${sector}`);
    }
    if (!Buffer.isBuffer(target) || target.length !== RAW_SECTOR_SIZE) {
      throw new Error('Falscher Sektorpuffer');
    }
    await readExactAt(this.handle, sector * RAW_SECTOR_SIZE, target);
    return target;
  }

  async readRawSectors(firstSector, count, target) {
    if (!Number.isInteger(firstSector) || !Number.isInteger(count) || count <= 0 || firstSector < 0 || firstSector + count > this.sectorCount) {
      throw new Error(`Sektorbereich ausserhalb des Images: ${firstSector}+${count}`);
    }
    const length = count * RAW_SECTOR_SIZE;
    if (!Buffer.isBuffer(target) || target.length < length) {
      throw new Error('Falscher Mehrsektorpuffer');
    }
    await readExactAt(this.handle, firstSector * RAW_SECTOR_SIZE, target, 0, length);
    return target;
  }

  async readRootDirectory() {
    const raw = Buffer.allocUnsafe(RAW_SECTOR_SIZE);
    await this.readRawSector(PVD_SECTOR, raw);
    const user = raw.subarray(DATA_OFFSET, DATA_OFFSET + USER_SECTOR_SIZE);
    if (user[0] !== 1 || user.subarray(1, 6).toString('ascii') !== 'CD001' || user[6] !== 1) {
      throw new Error(`Keine gueltige primaere ISO9660-VolumeDescriptor in ${this.binPath}`);
    }
    const root = parseDirectoryRecord(user, 156);
    if (!root || (root.flags & 2) === 0) {
      throw new Error(`ISO-Wurzelverzeichnis fehlt in ${this.binPath}`);
    }
    return root;
  }

  async *directoryEntries(directory) {
    if ((directory.flags & 2) === 0) {
      throw new Error(`Kein Verzeichnis: ${directory.name}`);
    }
    this.validateExtent(directory);
    const sectorCount = Math.ceil(directory.length / USER_SECTOR_SIZE);
    const raw = Buffer.allocUnsafe(RAW_SECTOR_SIZE);
    for (let sectorIndex = 0; sectorIndex < sectorCount; sectorIndex++) {
      await this.readRawSector(directory.extent + sectorIndex, raw);
      const user = raw.subarray(DATA_OFFSET, DATA_OFFSET + USER_SECTOR_SIZE);
      const validLength = Math.min(USER_SECTOR_SIZE, directory.length - sectorIndex * USER_SECTOR_SIZE);
      let offset = 0;
      while (offset < validLength) {
        const entry = parseDirectoryRecord(user, offset);
        if (!entry) {
          break;
        }
        yield entry;
        offset += entry.recordLength;
      }
    }
  }

  validateExtent(entry) {
    if (entry.extendedAttributeLength !== 0 || entry.fileUnitSize !== 0 || entry.interleaveGap !== 0) {
      throw new Error(`Extended Attributes/Interleaving werden nicht unterstützt: ${entry.name}`);
    }
    if ((entry.flags & 0x80) !== 0) {
      throw new Error(`Multi-Extent-Dateien werden nicht unterstützt: ${entry.name}`);
    }
    const sectorCount = Math.ceil(entry.length / USER_SECTOR_SIZE);
    if (entry.extent < 0 || entry.extent + sectorCount > this.sectorCount) {
      throw new Error(`DateiExtent ausserhalb des Images: ${entry.name}`);
    }
  }

  isRawFile(name) {
    const upper = name.toUpperCase();
    return upper.endsWith('.XA') || upper.endsWith('.IKI');
  }

  expectedFileSize(entry) {
    const sectorCount = Math.ceil(entry.length / USER_SECTOR_SIZE);
    return this.isRawFile(entry.name) ? sectorCount * RAW_SECTOR_SIZE : entry.length;
  }
}

module.exports = {
  DATA_OFFSET,
  PVD_SECTOR,
  RAW_SECTOR_SIZE,
  SectorImage,
  USER_SECTOR_SIZE,
  parseDirectoryRecord
};
