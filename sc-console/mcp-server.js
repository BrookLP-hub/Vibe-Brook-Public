#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY_BYTES = 65536;
const MAX_AUDIT_BYTES = 1048576;

const RUN_TOOL = {
  name: 'run_autoloop',
  title: 'Run Severed Chains autoloop',
  description: 'Starts one Severed Chains autoloop round through the loopback sc-console API. This can install a new Tiramisu release, start and stop the Xbox app and game, and pull logs.',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false
  },
  annotations: {
    title: 'Run Severed Chains autoloop',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true
  }
};

const DW1_JOB = {
  id: 'slus-01032-5611645d',
  profile: 'SLUS-01032',
  sourceDir: '/storage/emulated/0/DW1'
};

const DW1_PROVISION_TOOL = {
  name: 'run_dw1_provision',
  title: 'Run DW1 disc provisioning',
  description: 'Starts the fixed SLUS-01032 job through loopback sc-console. The job verifies the local BIN hashes and then transfers the BIN/CUE to DW1UWP LocalState discs on the Xbox. Calling this tool is the explicit transfer confirmation.',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false
  },
  annotations: {
    title: 'Run DW1 disc provisioning',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true
  }
};

const TOOLS = [RUN_TOOL, DW1_PROVISION_TOOL];

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizePort(value, fallback, name) {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(name + ' muss eine gueltige TCP-Portnummer sein');
  }
  return port;
}

function configFromEnv(env) {
  const token = String(env.SC_MCP_TOKEN || '').trim();
  if (token.length < 32) throw new Error('SC_MCP_TOKEN muss mindestens 32 Zeichen lang sein');
  const host = String(env.SC_MCP_HOST || '127.0.0.1').trim();
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('SC_MCP_HOST darf nur 127.0.0.1 oder ::1 sein');
  }
  const consolePort = normalizePort(env.SC_CONSOLE_PORT, 8192, 'SC_CONSOLE_PORT');
  const auditPath = String(env.SC_MCP_AUDIT || path.join(env.SC_MCP_DATA_DIR || '/storage/emulated/0/sc-console', 'mcp-audit.jsonl')).trim();
  if (!auditPath) throw new Error('SC_MCP_AUDIT darf nicht leer sein');
  return {
    token: token,
    host: host,
    port: normalizePort(env.SC_MCP_PORT, 8193, 'SC_MCP_PORT'),
    consolePort: consolePort,
    consoleToken: String(env.SC_CONSOLE_TOKEN || '').trim(),
    auditPath: auditPath,
    timeoutMs: 10000
  };
}

function tokenDigest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  return crypto.timingSafeEqual(tokenDigest(given), tokenDigest(expected));
}

function requestToken(req) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1] : '';
}

function createAudit(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  let size = fs.statSync(file).size;
  return {
    write: function (entry) {
      const line = JSON.stringify(Object.assign({ time: new Date().toISOString() }, entry)) + '\n';
      const bytes = Buffer.byteLength(line, 'utf8');
      if (size > 0 && size + bytes > MAX_AUDIT_BYTES) {
        try {
          fs.renameSync(file, file + '.1');
          size = 0;
        } catch (err) {}
      }
      fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
      size += bytes;
    }
  };
}

function sendJson(res, status, value, headers) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(body);
}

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
      if (tooLarge) return reject(httpError(413, 'Request body too large'));
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(httpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function safeText(value, secrets, maxLength) {
  let text = String(value === undefined || value === null ? '' : value).replace(/[\r\n]+/g, ' ');
  for (const secret of secrets || []) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text.slice(0, maxLength || 500);
}

function errorText(err, secrets) {
  return safeText((err && err.message) || err || 'Unknown error', secrets, 500);
}

function requestConsolePost(config, requestPath, payload) {
  return new Promise(function (resolve, reject) {
    const body = payload === undefined ? null : Buffer.from(JSON.stringify(payload), 'utf8');
    const headers = { 'Content-Length': body ? String(body.length) : '0' };
    if (body) headers['Content-Type'] = 'application/json';
    if (config.consoleToken) headers.Authorization = 'Bearer ' + config.consoleToken;
    const req = http.request({
      host: '127.0.0.1',
      port: config.consolePort,
      path: requestPath,
      method: 'POST',
      headers: headers,
      timeout: config.timeoutMs
    }, function (res) {
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      res.on('data', function (chunk) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) tooLarge = true;
        else chunks.push(chunk);
      });
      res.on('end', function () {
        if (tooLarge) return reject(new Error('sc-console Antwort ist zu gross'));
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (err) { return reject(new Error('sc-console lieferte kein gueltiges JSON')); }
        if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(new Error('sc-console lieferte kein JSON-Objekt'));
        if (res.statusCode < 200 || res.statusCode >= 300 || data.ok === false) {
          const detail = safeText(data.error || data.message || 'Unbekannter Fehler', [config.token, config.consoleToken], 300);
          return reject(new Error('sc-console HTTP ' + res.statusCode + ': ' + detail));
        }
        resolve(data);
      });
    });
    req.on('timeout', function () { req.destroy(new Error('sc-console Timeout')); });
    req.on('error', reject);
    req.end(body || undefined);
  });
}

function requestAutoloopRun(config) {
  return requestConsolePost(config, '/api/autoloop/run').then(function (data) {
    return {
      ok: true,
      message: safeText(data.message || 'Runde gestartet', [config.token, config.consoleToken], 500)
    };
  });
}

function requestDw1Provision(config) {
  return requestConsolePost(config, '/api/dw1/provision/run', DW1_JOB).then(function (data) {
    return {
      ok: true,
      message: safeText(data.message || 'DW1-Provisionierung angenommen', [config.token, config.consoleToken], 500),
      job: Object.assign({}, DW1_JOB),
      state: 'ACCEPTED_LOCAL_HASH_PENDING'
    };
  });
}

function negotiate(requested) {
  return PROTOCOL_VERSIONS.indexOf(requested) >= 0 ? requested : PROTOCOL_VERSIONS[0];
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
      serverInfo: { name: 'sc-console-mcp', version: '1.1.0' },
      instructions: 'Run authenticated sc-console jobs. run_dw1_provision starts the fixed DW1 hash check and Xbox transfer when called.'
    });
  }
  if (message.method === 'ping') return rpcResult(id, {});
  if (message.method === 'tools/list') return rpcResult(id, { tools: TOOLS });
  if (message.method !== 'tools/call') return rpcError(id, -32601, 'Method not found: ' + String(message.method));
  const name = String(params.name || '');
  const tool = TOOLS.find(function (candidate) { return candidate.name === name; });
  if (!tool) return rpcError(id, -32602, 'Unknown tool: ' + name.slice(0, 64));
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 0) {
    return rpcResult(id, textResult(name + ' accepts no arguments', true));
  }
  const auditArgs = name === DW1_PROVISION_TOOL.name ? { jobId: DW1_JOB.id } : {};
  context.audit.write({ event: 'tool_start', client: context.client, tool: name, args: auditArgs });
  let output;
  try {
    output = name === RUN_TOOL.name ? await requestAutoloopRun(context.config) : await requestDw1Provision(context.config);
  } catch (err) {
    const messageText = errorText(err, [context.config.token, context.config.consoleToken]);
    context.audit.write({ event: 'tool_end', client: context.client, tool: name, ok: false, error: messageText });
    return rpcResult(id, textResult(messageText, true));
  }
  context.audit.write({ event: 'tool_end', client: context.client, tool: name, ok: true });
  return rpcResult(id, textResult(JSON.stringify(output), false));
}

async function handlePayload(payload, context) {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return rpcError(null, -32600, 'Empty batch');
    const replies = [];
    for (const message of payload) {
      const reply = await handleMessage(message, context);
      if (reply) replies.push(reply);
    }
    return replies.length ? replies : null;
  }
  return handleMessage(payload, context);
}

function createMcpServer(config) {
  const audit = createAudit(config.auditPath);
  return http.createServer(async function (req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/mcp') {
      req.resume();
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (!tokenMatches(requestToken(req), config.token)) {
      req.resume();
      return sendJson(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer realm="sc-console-mcp"' });
    }
    if (req.method !== 'POST') {
      req.resume();
      return sendJson(res, 405, { error: 'Use POST /mcp' }, { Allow: 'POST' });
    }
    try {
      const payload = await readJson(req);
      const reply = await handlePayload(payload, {
        config: config,
        audit: audit,
        client: String(req.socket.remoteAddress || '')
      });
      if (!reply) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, reply);
    } catch (err) {
      if (err.statusCode === 400) return sendJson(res, 200, rpcError(null, -32700, 'Parse error'));
      sendJson(res, err.statusCode || 500, { error: errorText(err, [config.token, config.consoleToken]) });
    }
  });
}

if (require.main === module) {
  try {
    const config = configFromEnv(process.env);
    const server = createMcpServer(config);
    server.listen(config.port, config.host, function () {
      console.log(new Date().toISOString() + ' sc-console MCP auf ' + config.host + ':' + config.port + ', Upstream 127.0.0.1:' + config.consolePort);
    });
  } catch (err) {
    console.error(new Date().toISOString() + ' MCP-Start fehlgeschlagen: ' + errorText(err));
    process.exitCode = 1;
  }
}

module.exports = {
  configFromEnv: configFromEnv,
  createMcpServer: createMcpServer,
  requestAutoloopRun: requestAutoloopRun,
  requestDw1Provision: requestDw1Provision,
  tokenMatches: tokenMatches
};
