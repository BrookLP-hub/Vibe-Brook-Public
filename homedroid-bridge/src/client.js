'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { invalid } = require('./errors');
const { safeText } = require('./security');

const MAX_RESPONSE_BYTES = 1048576;

function loopbackHostname(hostname) {
  const value = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return value === '127.0.0.1' || value === '::1' || value === 'localhost';
}

function mcpUrl(baseUrl) {
  const url = new URL(String(baseUrl || ''));
  if (url.username || url.password || url.search || url.hash) throw invalid('Bridge URL must not contain credentials, query or hash');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHostname(url.hostname))) {
    throw invalid('Remote bridge URLs require HTTPS');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/mcp';
  return url;
}

function requestRpc(baseUrl, token, method, params) {
  const url = mcpUrl(baseUrl);
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || {} }), 'utf8');
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': String(body.length)
      },
      timeout: 15000
    }, (res) => {
      const chunks = [];
      let size = 0;
      let oversized = false;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) oversized = true;
        else chunks.push(chunk);
      });
      res.on('end', () => {
        if (oversized) return reject(new Error('Bridge response too large'));
        let reply;
        try {
          reply = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (err) {
          return reject(new Error('Bridge returned invalid JSON'));
        }
        if (res.statusCode !== 200) return reject(new Error('Bridge HTTP ' + res.statusCode + ': ' + safeText(reply.error, [token], 300)));
        if (reply.error) return reject(new Error('Bridge RPC ' + reply.error.code + ': ' + safeText(reply.error.message, [token], 300)));
        resolve(reply.result);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Bridge request timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function callTool(baseUrl, token, name, args) {
  const result = await requestRpc(baseUrl, token, 'tools/call', { name, arguments: args || {} });
  if (!result || result.isError || !Array.isArray(result.content) || !result.content[0]) {
    const message = result && result.content && result.content[0] ? result.content[0].text : 'Tool call failed';
    throw new Error(safeText(message, [token], 300));
  }
  try {
    return JSON.parse(result.content[0].text);
  } catch (err) {
    throw new Error('Tool returned invalid JSON');
  }
}

async function fetchArtifact(options) {
  const baseUrl = options.baseUrl;
  const token = String(options.token || '');
  const root = String(options.root || '');
  const filePath = String(options.path || '');
  const outputPath = path.resolve(String(options.outputPath || ''));
  if (!token || !root || !filePath || !options.outputPath) throw invalid('baseUrl, token, root, path and outputPath are required');
  const stat = await callTool(baseUrl, token, 'files_stat', { root, path: filePath });
  const directory = path.dirname(outputPath);
  await fs.promises.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, '.' + path.basename(outputPath) + '.tmp-' + process.pid + '-' + crypto.randomUUID());
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    let offset = 0;
    let total = 0;
    const maxRequests = Math.ceil(stat.size / 1024) + 2;
    for (let requestCount = 0; ; requestCount++) {
      if (requestCount > maxRequests) throw new Error('Chunk sequence exceeds the expected bound');
      const chunk = await callTool(baseUrl, token, 'files_read_chunk', { root, path: filePath, offset, length: 131072 });
      if (chunk.offset !== offset || chunk.size !== stat.size || !Number.isInteger(chunk.nextOffset) || chunk.nextOffset < offset || (chunk.nextOffset === offset && !(chunk.eof && stat.size === 0))) {
        throw new Error('Invalid chunk sequence');
      }
      const data = Buffer.from(String(chunk.data || ''), 'base64');
      if (data.length !== chunk.bytes || offset + data.length !== chunk.nextOffset || total + data.length > stat.size) {
        throw new Error('Invalid chunk payload');
      }
      if (data.length) {
        await handle.write(data);
        hash.update(data);
        total += data.length;
      }
      offset = chunk.nextOffset;
      if (chunk.eof) break;
    }
    const sha256 = hash.digest('hex');
    if (total !== stat.size || offset !== stat.size || sha256 !== stat.sha256) throw new Error('SHA-256 or size mismatch');
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, outputPath);
    return { outputPath, size: total, sha256, mimeType: stat.mimeType };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
    throw err;
  }
}

module.exports = { mcpUrl, requestRpc, callTool, fetchArtifact };
