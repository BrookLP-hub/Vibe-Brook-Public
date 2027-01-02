'use strict';

const crypto = require('crypto');
const http = require('http');
const { createAudit, safeText } = require('./audit');
const { createToolRegistry } = require('./tools');
const { WdpClient } = require('./wdp-client');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY_BYTES = 65536;

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id, result: result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id, error: { code: code, message: message } };
}

function textResult(text, isError) {
  return {
    content: [{ type: 'text', text: String(text) }],
    isError: Boolean(isError)
  };
}

function successResult(value) {
  if (value && value.kind === 'image') {
    const metadata = { size: value.size, mimeType: value.mimeType };
    return {
      content: [
        { type: 'image', data: value.data, mimeType: value.mimeType },
        { type: 'text', text: JSON.stringify(metadata) }
      ],
      structuredContent: metadata,
      isError: false
    };
  }
  const result = {
    content: [{ type: 'text', text: JSON.stringify(value === undefined ? { ok: true } : value) }],
    isError: false
  };
  if (value && typeof value === 'object' && !Array.isArray(value)) result.structuredContent = value;
  return result;
}

function sendJson(res, status, value, headers) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {}));
  res.end(body);
}

function readJson(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', function () {
      if (tooLarge) {
        const error = new Error('Request body too large');
        error.statusCode = 413;
        reject(error);
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        const error = new Error('Invalid JSON');
        error.statusCode = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function requestToken(req) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1] : '';
}

function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const left = crypto.createHash('sha256').update(String(given), 'utf8').digest();
  const right = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(left, right);
}

function negotiate(requested) {
  return PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
}

async function handleMessage(message, context) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') {
    return rpcError(null, -32600, 'Invalid Request');
  }
  if (message.id === undefined || message.id === null) return null;
  const id = message.id;
  if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'Invalid Request id');
  const params = message.params === undefined ? {} : message.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) return rpcError(id, -32602, 'params must be an object');
  if (message.method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: negotiate(params.protocolVersion),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'vibe-xbox-connector', version: '0.1.0' },
      instructions: 'Generic Xbox Device Portal tools. Read tools are separated from fail-closed write tools. Package upload acceptance is not installation success.'
    });
  }
  if (message.method === 'ping') return rpcResult(id, {});
  if (message.method === 'tools/list') {
    return rpcResult(id, { tools: context.tools.map(function (tool) { return tool.definition; }) });
  }
  if (message.method !== 'tools/call') return rpcError(id, -32601, 'Method not found: ' + String(message.method).slice(0, 64));
  const name = String(params.name || '');
  const tool = context.tools.find(function (candidate) { return candidate.definition.name === name; });
  if (!tool) return rpcError(id, -32602, 'Unknown tool: ' + name.slice(0, 64));
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');
  context.audit.write({ event: 'tool_start', tool: name, args: args });
  try {
    const value = await tool.handler(args, context);
    context.audit.write({ event: 'tool_end', tool: name, ok: true });
    return rpcResult(id, successResult(value));
  } catch (err) {
    const secrets = [context.config.token, context.config.wdp.pass];
    const messageText = safeText((err && err.message) || err || 'Unknown error', secrets, 500);
    context.audit.write({ event: 'tool_end', tool: name, ok: false, error: messageText });
    return rpcResult(id, textResult(messageText, true));
  }
}

function createMcpServer(config, dependencies) {
  const deps = dependencies || {};
  const wdp = deps.wdp === undefined ? (config.wdp.host ? new WdpClient(config.wdp) : null) : deps.wdp;
  const context = {
    config: config,
    wdp: wdp,
    tools: deps.tools || createToolRegistry(config),
    audit: deps.audit || createAudit(config.auditPath, [config.token, config.wdp.pass])
  };
  return http.createServer(async function (req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/mcp') {
      req.resume();
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    if (!tokenMatches(requestToken(req), config.token)) {
      req.resume();
      sendJson(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer realm="vibe-xbox-connector"' });
      return;
    }
    if (req.method !== 'POST') {
      req.resume();
      sendJson(res, 405, { error: 'Use POST /mcp' }, { Allow: 'POST' });
      return;
    }
    if (!/^application\/json(?:\s*;|\s*$)/i.test(String(req.headers['content-type'] || ''))) {
      req.resume();
      sendJson(res, 415, { error: 'Content-Type must be application/json' });
      return;
    }
    const origin = String(req.headers.origin || '');
    if (origin && origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) {
      req.resume();
      sendJson(res, 403, { error: 'Origin rejected' });
      return;
    }
    try {
      const payload = await readJson(req);
      const reply = await handleMessage(payload, context);
      if (!reply) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, reply);
    } catch (err) {
      if (err.statusCode === 400) {
        sendJson(res, 200, rpcError(null, -32700, 'Parse error'));
        return;
      }
      sendJson(res, err.statusCode || 500, { error: safeText((err && err.message) || err, [config.token, config.wdp.pass], 500) });
    }
  });
}

module.exports = {
  createMcpServer: createMcpServer,
  handleMessage: handleMessage,
  tokenMatches: tokenMatches,
  successResult: successResult
};
