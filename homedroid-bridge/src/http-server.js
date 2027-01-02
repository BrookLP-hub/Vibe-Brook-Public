'use strict';

const http = require('http');
const { BridgeError, tooLarge } = require('./errors');
const { handlePayload } = require('./mcp');
const { isAllowedHost, isAllowedOrigin, isAuthorized, safeText } = require('./security');

const MAX_BODY_BYTES = 65536;

function sendJson(res, status, value, headers) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  }, headers || {}));
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversized = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) oversized = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) return reject(tooLarge('Request body too large'));
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new BridgeError(400, 'parse_error', 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createHttpServer(config, registry, audit) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!isAllowedHost(req, config) || !isAllowedOrigin(req, config)) {
      req.resume();
      return sendJson(res, 403, { error: 'Forbidden host or origin' });
    }
    if (!isAuthorized(req, config)) {
      req.resume();
      return sendJson(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer realm="homedroid-bridge"' });
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      req.resume();
      return sendJson(res, 200, { ok: true, roots: Object.keys(config.roots), tools: registry.list().map((tool) => tool.name) });
    }
    if (url.pathname !== '/mcp') {
      req.resume();
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'POST') {
      req.resume();
      return sendJson(res, 405, { error: 'Use POST /mcp' }, { Allow: 'POST' });
    }
    const accept = String(req.headers.accept || '');
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      req.resume();
      return sendJson(res, 406, { error: 'Accept must include application/json and text/event-stream' });
    }
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      req.resume();
      return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    }
    try {
      const payload = await readJson(req);
      const reply = await handlePayload(payload, {
        config,
        registry,
        audit,
        client: String(req.socket.remoteAddress || '')
      });
      if (!reply) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, reply);
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'parse_error') {
        return sendJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      sendJson(res, err.statusCode || 500, { error: safeText(err.message || err, [config.token], 300) });
    }
  });
}

module.exports = { createHttpServer, sendJson, MAX_BODY_BYTES };
