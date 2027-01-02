'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DENIED_EXTENSIONS = new Set([
  '.bin', '.cue', '.iso', '.img', '.sav', '.srm', '.state', '.ppf', '.xdelta',
  '.env', '.pem', '.key', '.p12', '.pfx', '.toml'
]);

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.zip': 'application/zip'
};

function json(res, status, message, headers) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {}));
  res.end(JSON.stringify({ error: message }));
}

function authorized(req, token) {
  const match = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
  if (!match) return false;
  const expected = Buffer.from(token);
  const provided = Buffer.from(match[1]);
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

function denied(filePath) {
  const name = path.basename(filePath).toLowerCase();
  return name === 'config.json' || name.startsWith('.env') || DENIED_EXTENSIONS.has(path.extname(name));
}

function createArtifactDownload(options) {
  const root = String(options.root || '').trim();
  const token = String(options.token || '');
  const configuredMaximum = Number(options.maxBytes);
  const maxBytes = Number.isFinite(configuredMaximum) && configuredMaximum > 0 ? configuredMaximum : 16 * 1024 * 1024;

  return function handleArtifactDownload(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    if (!token || !root || !path.isAbsolute(root)) {
      json(res, 503, 'Artifact-Download ist nicht konfiguriert');
      return;
    }
    if (!authorized(req, token)) {
      json(res, 401, 'Authentifizierung fehlgeschlagen', { 'WWW-Authenticate': 'Bearer' });
      return;
    }

    const requested = String(url.searchParams.get('path') || '');
    if (!requested || requested.includes('\0') || path.isAbsolute(requested)) {
      json(res, 403, 'Nur relative Artifact-Pfade sind erlaubt');
      return;
    }

    let rootReal;
    try {
      rootReal = fs.realpathSync(path.resolve(root));
    } catch (error) {
      json(res, 404, 'Artifact-Root nicht gefunden');
      return;
    }
    const candidate = path.resolve(rootReal, requested);
    if (candidate === rootReal || !candidate.startsWith(rootReal + path.sep)) {
      json(res, 403, 'Pfad nicht erlaubt');
      return;
    }

    let filePath;
    let stat;
    try {
      filePath = fs.realpathSync(candidate);
      stat = fs.statSync(filePath);
    } catch (error) {
      json(res, 404, 'Datei nicht gefunden');
      return;
    }
    if (filePath === rootReal || !filePath.startsWith(rootReal + path.sep) || !stat.isFile() || denied(filePath)) {
      json(res, 403, 'Datei nicht erlaubt');
      return;
    }
    if (stat.size > maxBytes) {
      json(res, 413, 'Datei überschreitet das Download-Limit');
      return;
    }

    let fd;
    try {
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      stat = fs.fstatSync(fd);
    } catch (error) {
      if (fd !== undefined) fs.closeSync(fd);
      json(res, 404, 'Datei nicht gefunden');
      return;
    }
    if (!stat.isFile() || stat.size > maxBytes) {
      fs.closeSync(fd);
      json(res, 403, 'Datei nicht erlaubt');
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const filename = path.basename(filePath).replace(/[^\w .()-]+/g, '_');
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
      'Content-Length': String(stat.size),
      'Content-Disposition': 'attachment; filename="' + filename + '"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      fs.closeSync(fd);
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { fd: fd, autoClose: true });
    stream.on('error', function () { res.destroy(); });
    stream.pipe(res);
  };
}

module.exports = createArtifactDownload;
module.exports.authorized = authorized;
module.exports.denied = denied;
