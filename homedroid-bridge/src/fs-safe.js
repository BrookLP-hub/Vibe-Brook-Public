'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { denied, notFound, tooLarge } = require('./errors');

const SENSITIVE_NAMES = new Set(['config.json', 'credentials.json', 'secrets.json', '.env', '.npmrc', '.netrc', 'id_rsa']);
const SENSITIVE_EXTENSIONS = new Set(['.key', '.pem', '.p12', '.pfx', '.bin', '.cue', '.iso', '.sav', '.srm', '.state', '.ppf', '.xdelta', '.msix', '.appx', '.dll', '.exe', '.so', '.dylib']);

function normalizeRelative(value) {
  const input = value === undefined ? '' : String(value);
  if (input.includes('\0') || input.includes('\\') || input.startsWith('/') || input.length > 4096) throw denied('Invalid relative path');
  const normalized = path.posix.normalize(input);
  if (normalized === '..' || normalized.startsWith('../')) throw denied('Path traversal is not allowed');
  return normalized === '.' ? '' : normalized;
}

function within(root, candidate) {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

async function rootPath(config, root) {
  if (!Object.prototype.hasOwnProperty.call(config.roots, root)) throw notFound('Unknown root');
  try {
    return await fs.promises.realpath(config.roots[root]);
  } catch (err) {
    throw notFound('Root is not available');
  }
}

function assertAllowed(relative) {
  const base = path.posix.basename(relative).toLowerCase();
  if (SENSITIVE_NAMES.has(base) || base.startsWith('.env.')) throw denied('Sensitive files are not readable');
  if (SENSITIVE_EXTENSIONS.has(path.posix.extname(base))) throw denied('File type is not readable');
}

async function realInside(root, candidate) {
  let real;
  try {
    real = await fs.promises.realpath(candidate);
  } catch (err) {
    throw notFound('Path is not available');
  }
  if (!within(root, real)) throw denied('Path escapes its configured root');
  return real;
}

async function openFile(config, rootName, relativeValue) {
  const root = await rootPath(config, rootName);
  const relative = normalizeRelative(relativeValue);
  if (!relative) throw notFound('File path is required');
  assertAllowed(relative);
  const real = await realInside(root, path.resolve(root, relative));
  assertAllowed(real);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let handle;
  try {
    handle = await fs.promises.open(real, flags);
  } catch (err) {
    throw notFound('File is not available');
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw notFound('Not a regular file');
    if (stat.size > config.maxFileBytes) throw tooLarge('File exceeds the configured size limit');
    return { handle, stat, root, real, relative };
  } catch (err) {
    await handle.close();
    throw err;
  }
}

async function listDirectory(config, rootName, relativeValue, limit) {
  const root = await rootPath(config, rootName);
  const relative = normalizeRelative(relativeValue);
  const real = await realInside(root, path.resolve(root, relative || '.'));
  let stat;
  try {
    stat = await fs.promises.stat(real);
  } catch (err) {
    throw notFound('Directory is not available');
  }
  if (!stat.isDirectory()) throw notFound('Not a directory');
  const entries = await fs.promises.readdir(real, { withFileTypes: true });
  const result = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (result.length >= limit) break;
    const type = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'symlink' : 'other';
    let size = null;
    if (type === 'file') {
      try {
        size = (await fs.promises.stat(path.join(real, entry.name))).size;
      } catch (err) {}
    }
    result.push({
      name: entry.name,
      path: relative ? path.posix.join(relative, entry.name) : entry.name,
      type,
      size
    });
  }
  return { root: rootName, path: relative, entries: result, count: result.length };
}

async function hashOpenFile(handle) {
  const hash = crypto.createHash('sha256');
  const stream = handle.createReadStream({ start: 0, autoClose: false });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

function mimeFor(filePath) {
  const extension = path.posix.extname(String(filePath).toLowerCase());
  return {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.txt': 'text/plain; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.pdf': 'application/pdf'
  }[extension] || 'application/octet-stream';
}

module.exports = { normalizeRelative, openFile, listDirectory, hashOpenFile, mimeFor };
