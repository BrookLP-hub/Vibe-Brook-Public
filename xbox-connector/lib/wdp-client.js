'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { once } = require('events');

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseJson(response) {
  const text = response.body.toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error('Xbox Device Portal lieferte kein gueltiges JSON');
  }
}

function safeFragment(value) {
  return String(value || '').replace(/["\r\n\\]/g, '_').slice(0, 255);
}

function createMultipart(parts) {
  const boundary = 'vibe-xbox-' + crypto.randomBytes(16).toString('hex');
  const descriptors = parts.map(function (part) {
    const filename = safeFragment(path.basename(part.path));
    const field = safeFragment(part.name || filename);
    const stat = fs.statSync(part.path);
    const pre = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + filename + '"\r\nContent-Type: application/octet-stream\r\n\r\n', 'utf8');
    const post = Buffer.from('\r\n', 'utf8');
    return { path: part.path, pre: pre, post: post, size: stat.size };
  });
  const final = Buffer.from('--' + boundary + '--\r\n', 'utf8');
  const length = descriptors.reduce(function (total, part) {
    return total + part.pre.length + part.size + part.post.length;
  }, final.length);
  return { boundary: boundary, descriptors: descriptors, final: final, length: length };
}

async function writeChunk(req, chunk) {
  if (!req.write(chunk)) await once(req, 'drain');
}

async function sendMultipart(req, multipart) {
  for (const part of multipart.descriptors) {
    await writeChunk(req, part.pre);
    for await (const chunk of fs.createReadStream(part.path)) {
      await writeChunk(req, chunk);
    }
    await writeChunk(req, part.post);
  }
  await writeChunk(req, multipart.final);
  req.end();
}

class WdpClient {
  constructor(options) {
    const host = String(options.host || '').trim();
    if (!host || /[\/?#]/.test(host)) throw new Error('WDP-Host ist ungueltig');
    this.host = host;
    this.port = Number(options.port || 11443);
    this.user = String(options.user || '');
    this.pass = String(options.pass || '');
    this.ca = options.ca;
    this.servername = options.servername;
    this.rejectUnauthorized = options.rejectUnauthorized !== false;
    this.transport = options.transport || https;
    this.timeoutMs = Number(options.timeoutMs || 60000);
    this.maxResponseBytes = Number(options.maxResponseBytes || 1048576);
    this.csrfToken = '';
  }

  captureCsrf(headers) {
    const cookies = headers['set-cookie'] || [];
    for (const cookie of Array.isArray(cookies) ? cookies : [cookies]) {
      const match = /^CSRF-Token=([^;]*)/.exec(String(cookie));
      if (!match) continue;
      try {
        this.csrfToken = decodeURIComponent(match[1]);
      } catch (err) {
        this.csrfToken = match[1];
      }
    }
  }

  async primeCsrf() {
    try {
      await this.requestRaw('GET', '/ext/xbox/info', { maxResponseBytes: 65536 });
    } catch (err) {
      if (err.statusCode !== 404) throw err;
      await this.requestRaw('GET', '/api/app/packagemanager/packages', { maxResponseBytes: 65536 });
    }
  }

  async request(method, urlPath, options) {
    const upper = String(method).toUpperCase();
    if (upper !== 'GET' && !this.csrfToken) await this.primeCsrf();
    return this.requestRaw(upper, urlPath, options || {});
  }

  requestRaw(method, urlPath, options) {
    const opts = options || {};
    return new Promise((resolve, reject) => {
      const headers = Object.assign({
        'User-Agent': 'vibe-xbox-connector/0.1',
        Accept: 'application/json, image/png, application/octet-stream'
      }, opts.headers || {});
      if (this.user) {
        headers.Authorization = 'Basic ' + Buffer.from(this.user + ':' + this.pass).toString('base64');
      }
      if (method === 'GET') {
        headers['CSRF-Token'] = this.csrfToken || 'Fetch';
      } else {
        headers['X-CSRF-Token'] = this.csrfToken;
      }
      if (this.csrfToken && !headers.Cookie) headers.Cookie = 'CSRF-Token=' + this.csrfToken;
      let multipart = null;
      if (opts.parts) {
        multipart = createMultipart(opts.parts);
        headers['Content-Type'] = 'multipart/form-data; boundary=' + multipart.boundary;
        headers['Content-Length'] = String(multipart.length);
      } else if (opts.body !== undefined) {
        headers['Content-Length'] = String(Buffer.byteLength(opts.body));
      }
      const requestOptions = {
        host: this.host,
        port: this.port,
        path: urlPath,
        method: method,
        headers: headers
      };
      if (this.transport === https) {
        requestOptions.ca = this.ca;
        requestOptions.servername = this.servername;
        requestOptions.rejectUnauthorized = this.rejectUnauthorized;
      }
      const req = this.transport.request(requestOptions, (res) => {
        const chunks = [];
        let size = 0;
        const maximum = Number(opts.maxResponseBytes || this.maxResponseBytes);
        res.on('data', function (chunk) {
          size += chunk.length;
          if (size > maximum) {
            req.destroy(httpError(413, 'Xbox Device Portal Antwort ist zu gross'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          this.captureCsrf(res.headers);
          const body = Buffer.concat(chunks);
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let detail = body.toString('utf8').slice(0, 300);
            if (this.pass) detail = detail.split(this.pass).join('[redacted]');
            reject(httpError(res.statusCode, 'Xbox Device Portal HTTP ' + res.statusCode + (detail ? ': ' + detail : '')));
            return;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: body });
        });
      });
      req.on('error', reject);
      req.setTimeout(this.timeoutMs, function () {
        req.destroy(new Error('Xbox Device Portal Timeout'));
      });
      if (multipart) {
        sendMultipart(req, multipart).catch(function (err) {
          req.destroy(err);
        });
      } else {
        req.end(opts.body);
      }
    });
  }

  async json(method, urlPath, options) {
    return parseJson(await this.request(method, urlPath, options));
  }

  async getDeviceInfo() {
    return this.json('GET', '/ext/xbox/info');
  }

  async listInstalledApps() {
    return this.json('GET', '/api/app/packagemanager/packages');
  }

  async listRunningApps() {
    return this.json('GET', '/api/taskmanager/list');
  }

  async getInstallState() {
    return this.json('GET', '/api/app/packagemanager/state');
  }

  async listAppFiles(packageFullName, localPath) {
    const query = new URLSearchParams({
      knownfolderid: 'LocalAppData',
      packagefullname: packageFullName,
      path: localPath
    });
    return this.json('GET', '/api/filesystem/apps/files?' + query.toString());
  }

  async readAppFile(packageFullName, localPath, fileName) {
    const query = new URLSearchParams({
      knownfolderid: 'LocalAppData',
      packagefullname: packageFullName,
      path: localPath,
      filename: fileName
    });
    return this.request('GET', '/api/filesystem/apps/file?' + query.toString());
  }

  async captureScreenshot() {
    return this.request('GET', '/ext/screenshot', { maxResponseBytes: 16777216 });
  }

  async launchApp(packageFullName, appId) {
    const query = new URLSearchParams({
      appid: Buffer.from(appId).toString('base64'),
      package: Buffer.from(packageFullName).toString('base64')
    });
    return this.request('POST', '/api/taskmanager/app?' + query.toString(), { body: Buffer.alloc(0) });
  }

  async stopApp(packageFullName) {
    const query = new URLSearchParams({
      package: Buffer.from(packageFullName).toString('base64'),
      forcestop: 'yes'
    });
    return this.request('DELETE', '/api/taskmanager/app?' + query.toString());
  }

  async installPackage(files) {
    const query = new URLSearchParams({ package: path.basename(files[0].path) });
    return this.request('POST', '/api/app/packagemanager/package?' + query.toString(), {
      parts: files,
      maxResponseBytes: 65536
    });
  }
}

module.exports = {
  WdpClient: WdpClient,
  createMultipart: createMultipart,
  parseJson: parseJson
};
