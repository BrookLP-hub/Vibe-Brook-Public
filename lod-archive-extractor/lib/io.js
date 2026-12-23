'use strict';

const fs = require('node:fs');
const path = require('node:path');

const IO_BUFFER_SIZE = 64 * 1024;

async function readExactAt(handle, position, buffer, offset = 0, length = buffer.length - offset) {
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, offset + total, length - total, position + total);
    if (bytesRead === 0) {
      throw new Error(`Unerwartetes Dateiende bei Byte ${position + total}`);
    }
    total += bytesRead;
  }
  return total;
}

async function writeAll(handle, buffer, offset = 0, length = buffer.length - offset, position = null) {
  let total = 0;
  while (total < length) {
    const { bytesWritten } = await handle.write(buffer, offset + total, length - total, position === null ? null : position + total);
    if (bytesWritten === 0) {
      throw new Error('Schreibvorgang ohne Fortschritt');
    }
    total += bytesWritten;
  }
  return total;
}

class BufferedReader {
  constructor(handle, size, position = 0, bufferSize = IO_BUFFER_SIZE) {
    this.handle = handle;
    this.size = size;
    this.position = position;
    this.buffer = Buffer.allocUnsafe(bufferSize);
    this.bufferStart = position;
    this.bufferOffset = 0;
    this.bufferLength = 0;
    this.scratch = Buffer.allocUnsafe(8);
  }

  async fill() {
    if (this.position >= this.size) {
      this.bufferStart = this.position;
      this.bufferOffset = 0;
      this.bufferLength = 0;
      return;
    }
    this.bufferStart = this.position;
    const { bytesRead } = await this.handle.read(this.buffer, 0, Math.min(this.buffer.length, this.size - this.position), this.position);
    this.bufferOffset = 0;
    this.bufferLength = bytesRead;
  }

  async readBytes(output, offset = 0, length = output.length - offset) {
    let total = 0;
    while (total < length) {
      if (this.bufferOffset >= this.bufferLength) {
        await this.fill();
        if (this.bufferLength === 0) {
          throw new Error(`Unerwartetes Dateiende bei Byte ${this.position}`);
        }
      }
      const available = this.bufferLength - this.bufferOffset;
      const count = Math.min(available, length - total);
      this.buffer.copy(output, offset + total, this.bufferOffset, this.bufferOffset + count);
      this.bufferOffset += count;
      this.position += count;
      total += count;
    }
    return total;
  }

  async readUInt8() {
    await this.readBytes(this.scratch, 0, 1);
    return this.scratch[0];
  }

  async readUInt16LE() {
    await this.readBytes(this.scratch, 0, 2);
    return this.scratch.readUInt16LE(0);
  }

  async readUInt32LE() {
    await this.readBytes(this.scratch, 0, 4);
    return this.scratch.readUInt32LE(0);
  }

  async skip(length) {
    let remaining = length;
    while (remaining > 0) {
      const count = Math.min(remaining, this.scratch.length);
      await this.readBytes(this.scratch, 0, count);
      remaining -= count;
    }
  }
}

class ResourceGuard {
  constructor({ reserveBytes = 1024 ** 3, maxRssBytes = 256 * 1024 ** 2, maxFileBytes = 2 * 1024 ** 3 } = {}) {
    this.reserveBytes = reserveBytes;
    this.maxRssBytes = maxRssBytes;
    this.maxFileBytes = maxFileBytes;
    this.lastFreeBytes = null;
    this.maxObservedRss = 0;
  }

  checkFileSize(size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.maxFileBytes) {
      throw new Error(`Dateigroesse ${size} liegt ausserhalb des Limits ${this.maxFileBytes}`);
    }
  }

  checkStorage(directory, additionalBytes = 0) {
    this.checkFileSize(additionalBytes);
    const stats = fs.statfsSync(directory);
    const free = Number(stats.bavail) * Number(stats.bsize);
    this.lastFreeBytes = free;
    if (free - additionalBytes < this.reserveBytes) {
      throw new Error(`Speicherreserve unterschritten: ${free} frei, ${additionalBytes} benoetigt, ${this.reserveBytes} Reserve`);
    }
    return free;
  }

  checkRss() {
    const rss = process.memoryUsage().rss;
    this.maxObservedRss = Math.max(this.maxObservedRss, rss);
    if (rss > this.maxRssBytes) {
      throw new Error(`RAM-Limit ueberschritten: ${rss} > ${this.maxRssBytes} Bytes`);
    }
    return rss;
  }
}

async function lstatOrNull(target) {
  try {
    return await fs.promises.lstat(target);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function removeFileIfExists(target) {
  await fs.promises.rm(target, { force: true, recursive: false });
}

function safeJoin(root, name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255 || name === '.' || name === '..' || /[\\/\0\x01-\x1f]/.test(name)) {
    throw new Error(`Unsicherer Dateiname: ${JSON.stringify(name)}`);
  }
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, name);
  const relative = path.relative(resolvedRoot, target);
  if (relative.length === 0 || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error(`Dateiname verlaesst das Zielverzeichnis: ${JSON.stringify(name)}`);
  }
  return target;
}

function markerPaths(target) {
  const directory = path.dirname(target);
  const base = path.basename(target);
  return {
    part: path.join(directory, `.${base}.lod-part`),
    packed: path.join(directory, `.${base}.lod-packed`),
    bpeSource: path.join(directory, `.${base}.lod-bpe-source`)
  };
}

async function ensureDirectory(directory) {
  await fs.promises.mkdir(directory, { recursive: true });
  const stat = await fs.promises.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Ziel ist kein echtes Verzeichnis: ${directory}`);
  }
}

async function acquireExclusiveLock(directory) {
  const lockPath = path.join(directory, '.lod-archive-extractor.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    let handle;
    try {
      handle = await fs.promises.open(lockPath, 'wx');
      await handle.writeFile(String(process.pid), 'utf8');
      await handle.close();
      return { path: lockPath, pid: process.pid };
    } catch (error) {
      if (handle) {
        await handle.close();
        await removeFileIfExists(lockPath);
      }
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
    const content = await fs.promises.readFile(lockPath, 'utf8');
    const pid = Number(content);
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error(`Ungueltige Lock-Datei: ${lockPath}`);
    }
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') {
        alive = false;
      } else {
        throw error;
      }
    }
    if (alive) {
      throw new Error(`Extractor laeuft bereits mit PID ${pid}: ${lockPath}`);
    }
    await removeFileIfExists(lockPath);
  }
  throw new Error(`Lock konnte nicht erworben werden: ${lockPath}`);
}

async function releaseExclusiveLock(lock) {
  const content = await fs.promises.readFile(lock.path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (content !== null && Number(content) === lock.pid) {
    await removeFileIfExists(lock.path);
  }
}

module.exports = {
  IO_BUFFER_SIZE,
  BufferedReader,
  ResourceGuard,
  acquireExclusiveLock,
  ensureDirectory,
  lstatOrNull,
  markerPaths,
  readExactAt,
  releaseExclusiveLock,
  removeFileIfExists,
  safeJoin,
  writeAll
};
