'use strict';

const { BridgeError, invalid, objectValue, stringValue, tooLarge } = require('./errors');
const { safeText } = require('./security');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function textResult(value, isError) {
  return { content: [{ type: 'text', text: String(value) }], isError: Boolean(isError) };
}

function errorCode(err) {
  return err instanceof BridgeError && err.statusCode >= 400 && err.statusCode < 500 ? -32602 : -32603;
}

function auditArguments(args) {
  const result = {};
  for (const key of ['root', 'path', 'offset', 'limit', 'length']) {
    if (args && args[key] !== undefined) result[key] = args[key];
  }
  return result;
}

async function readResource(uri, context) {
  const parsed = new URL(String(uri || ''));
  if (parsed.protocol !== 'homedroid:' || parsed.search || parsed.hash) throw invalid('Invalid homedroid resource URI');
  const root = parsed.hostname;
  let relative;
  try {
    relative = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  } catch (err) {
    throw invalid('Invalid resource path encoding');
  }
  if (!relative) {
    const listing = await context.registry.call('files_list', { root, path: '', limit: 500 }, context);
    return { contents: [{ uri, mimeType: 'application/json; charset=utf-8', text: JSON.stringify(listing) }] };
  }
  const stat = await context.registry.call('files_stat', { root, path: relative }, context);
  if (stat.size > context.config.chunkBytes) throw tooLarge('Resource exceeds the single-read limit; use files_read_chunk');
  const chunk = await context.registry.call('files_read_chunk', { root, path: relative, offset: 0, length: context.config.chunkBytes }, context);
  return { contents: [{ uri, mimeType: stat.mimeType, blob: chunk.data }] };
}

async function handleMessage(message, context) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid Request');
  if (message.id === undefined || message.id === null) return null;
  const id = message.id;
  if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'Invalid Request id');
  const params = message.params === undefined ? {} : message.params;
  try {
    objectValue(params, 'params');
    if (message.method === 'initialize') {
      const requested = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: 'homedroid-bridge', version: '0.1.0' },
        instructions: 'Read-only capability modules with explicit roots. Use files_stat and files_read_chunk for verified binary downloads.'
      });
    }
    if (message.method === 'ping') return rpcResult(id, {});
    if (message.method === 'tools/list') return rpcResult(id, { tools: context.registry.list() });
    if (message.method === 'resources/list') {
      return rpcResult(id, {
        resources: Object.keys(context.config.roots).map((root) => ({
          uri: 'homedroid://' + root,
          name: root,
          description: 'Configured Homedroid root: ' + root,
          mimeType: 'application/json; charset=utf-8'
        }))
      });
    }
    if (message.method === 'resources/templates/list') {
      return rpcResult(id, {
        resourceTemplates: [{
          uriTemplate: 'homedroid://{root}/{path}',
          name: 'Homedroid file',
          description: 'Small files can be read directly; larger files require files_read_chunk.',
          mimeType: 'application/octet-stream'
        }]
      });
    }
    if (message.method === 'resources/read') {
      const uri = stringValue(params.uri, 'uri', 8192);
      return rpcResult(id, await readResource(uri, context));
    }
    if (message.method !== 'tools/call') return rpcError(id, -32601, 'Method not found: ' + String(message.method).slice(0, 64));
    const name = stringValue(params.name, 'name', 128);
    const args = params.arguments === undefined ? {} : objectValue(params.arguments, 'arguments');
    try {
      context.registry.get(name);
    } catch (err) {
      return rpcError(id, -32602, safeText(err.message, [context.config.token], 200));
    }
    context.audit.write({ event: 'tool_start', client: context.client, tool: name, args: auditArguments(args) });
    try {
      const output = await context.registry.call(name, args, context);
      context.audit.write({ event: 'tool_end', client: context.client, tool: name, ok: true });
      return rpcResult(id, textResult(JSON.stringify(output === undefined ? null : output), false));
    } catch (err) {
      const messageText = safeText(err.message || err, [context.config.token], 300);
      context.audit.write({ event: 'tool_end', client: context.client, tool: name, ok: false, error: messageText });
      return rpcResult(id, textResult(messageText, true));
    }
  } catch (err) {
    return rpcError(id, errorCode(err), safeText(err.message || err, [context.config.token], 300));
  }
}

async function handlePayload(payload, context) {
  if (Array.isArray(payload)) {
    if (!payload.length) return rpcError(null, -32600, 'Empty batch');
    const replies = [];
    for (const message of payload) {
      const reply = await handleMessage(message, context);
      if (reply) replies.push(reply);
    }
    return replies.length ? replies : null;
  }
  return handleMessage(payload, context);
}

module.exports = { handleMessage, handlePayload, readResource, PROTOCOL_VERSIONS };
