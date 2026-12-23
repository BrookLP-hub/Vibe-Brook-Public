'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BPE_MAGIC, DEFF_MAGIC, MRG_MAGIC } = require('../lib/archives.js');
const { RAW_SECTOR_SIZE, USER_SECTOR_SIZE } = require('../lib/iso.js');

function uint32(value) {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function makeBpeIdentity(data) {
  const parts = [Buffer.alloc(8)];
  parts[0].writeUInt32LE(data.length, 0);
  parts[0].writeUInt32LE(BPE_MAGIC, 4);
  let position = 8;
  const dictionary = Buffer.from([0xff, 0x80, 0xff]);
  for (let offset = 0; offset < data.length; offset += 0x800) {
    const chunk = data.subarray(offset, Math.min(offset + 0x800, data.length));
    const blockSize = uint32(chunk.length);
    parts.push(blockSize, dictionary, chunk);
    position += blockSize.length + dictionary.length + chunk.length;
    const padding = (4 - position % 4) % 4;
    if (padding) {
      parts.push(Buffer.alloc(padding));
      position += padding;
    }
  }
  parts.push(Buffer.alloc(4));
  return Buffer.concat(parts);
}

function makeBpePair() {
  const dictionaryParts = [Buffer.from([0x40])];
  const initial = Buffer.alloc(65);
  for (let index = 0; index <= 64; index++) {
    initial[index] = index;
  }
  dictionaryParts.push(initial, Buffer.from([0x00, 0x42, 0x43, 0xff, 0xc2, 0xff]));
  const dictionary = Buffer.concat(dictionaryParts);
  const compressed = Buffer.from([0x41]);
  const parts = [Buffer.alloc(8), uint32(2), dictionary, compressed];
  parts[0].writeUInt32LE(2, 0);
  parts[0].writeUInt32LE(BPE_MAGIC, 4);
  let position = 8 + 4 + dictionary.length + compressed.length;
  const padding = (4 - position % 4) % 4;
  if (padding) {
    parts.push(Buffer.alloc(padding));
    position += padding;
  }
  parts.push(Buffer.alloc(4));
  return Buffer.concat(parts);
}

function makeNestedMrg(data) {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(MRG_MAGIC, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(16, 8);
  header.writeUInt32LE(data.length, 12);
  return Buffer.concat([header, data]);
}

function makeTopMrg(nested) {
  const sectorSize = 2048;
  const archive = Buffer.alloc(sectorSize * 2 + nested.length);
  archive.writeUInt32LE(MRG_MAGIC, 0);
  archive.writeUInt32LE(4, 4);
  const entries = [
    [1, 4],
    [1, 4],
    [1, 0],
    [2, nested.length]
  ];
  entries.forEach(([offset, size], index) => {
    archive.writeUInt32LE(offset, 8 + index * 8);
    archive.writeUInt32LE(size, 12 + index * 8);
  });
  archive.write('TEST', sectorSize, 'ascii');
  nested.copy(archive, sectorSize * 2);
  return archive;
}

function makeDeff(files) {
  const tableSize = 8 + files.length * 8;
  const header = Buffer.alloc(tableSize);
  header.writeUInt32LE(DEFF_MAGIC, 0);
  header.writeUInt16LE(files.length, 6);
  let offset = tableSize;
  files.forEach((file, index) => {
    header.writeUInt32LE(0, 8 + index * 8);
    header.writeUInt32LE(offset, 12 + index * 8);
    offset += file.length;
  });
  return Buffer.concat([header, ...files]);
}

function directoryRecord(name, extent, length, directory) {
  const nameBytes = name === '.' ? Buffer.from([0]) : name === '..' ? Buffer.from([1]) : Buffer.from(name, 'ascii');
  const recordLength = 33 + nameBytes.length + (nameBytes.length % 2 === 0 ? 1 : 0);
  const record = Buffer.alloc(recordLength);
  record[0] = recordLength;
  record.writeUInt32LE(extent, 2);
  record.writeUInt32BE(extent, 6);
  record.writeUInt32LE(length, 10);
  record.writeUInt32BE(length, 14);
  record[25] = directory ? 2 : 0;
  record.writeUInt16LE(1, 28);
  record.writeUInt16BE(1, 30);
  record[32] = nameBytes.length;
  nameBytes.copy(record, 33);
  return record;
}

function createFixture(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const readme = Buffer.alloc(5000);
  for (let index = 0; index < readme.length; index++) {
    readme[index] = index % 251;
  }
  const identityData = Buffer.alloc(5000);
  for (let index = 0; index < identityData.length; index++) {
    identityData[index] = (index * 17) % 256;
  }
  const nested = makeNestedMrg(Buffer.from('ABC', 'ascii'));
  const topMrg = makeTopMrg(nested);
  const deff = makeDeff([Buffer.from('DEF0', 'ascii'), makeNestedMrg(Buffer.from('XYZ', 'ascii'))]);
  const pairBpe = makeBpePair();
  const identityBpe = makeBpeIdentity(identityData);
  const xa = Buffer.alloc(2048);
  for (let index = 0; index < xa.length; index++) {
    xa[index] = (index * 13) % 256;
  }
  const files = [
    { name: 'README.TXT;1', data: readme },
    { name: 'DEFF.BIN;1', data: deff },
    { name: 'BPE.BIN;1', data: pairBpe },
    { name: 'IDENT.BIN;1', data: identityBpe },
    { name: 'TEST.XA;1', data: xa }
  ];
  const sectFiles = [{ name: 'DRGN22.BIN;1', data: topMrg }];
  let nextExtent = 22;
  for (const file of [...files, ...sectFiles]) {
    file.extent = nextExtent;
    file.sectors = Math.ceil(file.data.length / USER_SECTOR_SIZE);
    nextExtent += file.sectors;
  }
  const rootExtent = 20;
  const sectExtent = 21;
  const totalSectors = nextExtent;
  const image = Buffer.alloc(totalSectors * RAW_SECTOR_SIZE);
  const writeSector = (sector, userData) => {
    const offset = sector * RAW_SECTOR_SIZE;
    image[offset] = 0;
    image.fill(0xff, offset + 1, offset + 11);
    image[offset + 11] = 0;
    image[offset + 15] = 2;
    userData.copy(image, offset + 24, 0, Math.min(userData.length, USER_SECTOR_SIZE));
  };
  const writeFile = file => {
    for (let sector = 0; sector < file.sectors; sector++) {
      const chunk = file.data.subarray(sector * USER_SECTOR_SIZE, Math.min((sector + 1) * USER_SECTOR_SIZE, file.data.length));
      const user = Buffer.alloc(USER_SECTOR_SIZE);
      chunk.copy(user);
      writeSector(file.extent + sector, user);
    }
  };
  files.forEach(writeFile);
  sectFiles.forEach(writeFile);
  const rootEntries = [
    directoryRecord('.', rootExtent, USER_SECTOR_SIZE, true),
    directoryRecord('..', rootExtent, USER_SECTOR_SIZE, true),
    directoryRecord('README.TXT;1', files[0].extent, files[0].data.length, false),
    directoryRecord('SECT', sectExtent, USER_SECTOR_SIZE, true),
    directoryRecord('DEFF.BIN;1', files[1].extent, files[1].data.length, false),
    directoryRecord('BPE.BIN;1', files[2].extent, files[2].data.length, false),
    directoryRecord('IDENT.BIN;1', files[3].extent, files[3].data.length, false),
    directoryRecord('TEST.XA;1', files[4].extent, files[4].data.length, false)
  ];
  const sectEntries = [
    directoryRecord('.', sectExtent, USER_SECTOR_SIZE, true),
    directoryRecord('..', rootExtent, USER_SECTOR_SIZE, true),
    directoryRecord('DRGN22.BIN;1', sectFiles[0].extent, sectFiles[0].data.length, false)
  ];
  const rootData = Buffer.alloc(USER_SECTOR_SIZE);
  let rootOffset = 0;
  for (const record of rootEntries) {
    record.copy(rootData, rootOffset);
    rootOffset += record.length;
  }
  writeSector(rootExtent, rootData);
  const sectData = Buffer.alloc(USER_SECTOR_SIZE);
  let sectOffset = 0;
  for (const record of sectEntries) {
    record.copy(sectData, sectOffset);
    sectOffset += record.length;
  }
  writeSector(sectExtent, sectData);
  const pvd = Buffer.alloc(USER_SECTOR_SIZE);
  pvd[0] = 1;
  pvd.write('CD001', 1, 'ascii');
  pvd[6] = 1;
  pvd.write('PLAYSTATION', 8, 'ascii');
  pvd.writeUInt32LE(totalSectors, 80);
  pvd.writeUInt32BE(totalSectors, 84);
  directoryRecord('.', rootExtent, USER_SECTOR_SIZE, true).copy(pvd, 156);
  writeSector(16, pvd);
  const binPath = path.join(directory, 'Legend of Dragoon, The (USA) (Disc 1).bin');
  const cuePath = path.join(directory, 'Legend of Dragoon, The (USA) (Disc 1).cue');
  fs.writeFileSync(binPath, image);
  fs.writeFileSync(cuePath, `FILE "${path.basename(binPath)}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`);
  return {
    binPath,
    cuePath,
    readme,
    identityData,
    xa,
    xaExtent: files[4].extent,
    nested,
    topMrg,
    deff,
    pairBpe,
    identityBpe,
    image
  };
}

module.exports = {
  createFixture,
  directoryRecord,
  makeBpeIdentity,
  makeBpePair,
  makeDeff,
  makeNestedMrg,
  makeTopMrg,
  uint32
};
