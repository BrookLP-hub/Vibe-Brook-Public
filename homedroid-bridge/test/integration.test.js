'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fetchArtifact } = require('../src/client');
const { createAudit } = require('../src/audit');
const { createHttpServer } = require('../src/http-server');
const { createFilesModule } = require('../src/modules/files');
const { createRegistry } = require('../src/registry');
const { TOKEN, rpc, post, callTool, serverFixture, listen, close } = require('./helpers');

test('MCP discovery, auth, resources and errors work over loopback HTTP', async (t) => {
  const f = await serverFixture(t);
  fs.writeFileSync(path.join(f.root, 'small.png'), Buffer.from([0, 1, 2, 3, 254, 255]));
  fs.writeFileSync(path.join(f.root, 'large.png'), Buffer.alloc(200000, 7));

  const denied = await post(f.port, rpc('tools/list'), 'wrong');
  assert.equal(denied.status, 401);
  assert.match(denied.headers['www-authenticate'], /Bearer/);
  const rebindingHost = await post(f.port, rpc('ping'), TOKEN, { Host: 'attacker.example' });
  assert.equal(rebindingHost.status, 403);
  const rebindingOrigin = await post(f.port, rpc('ping'), TOKEN, { Origin: 'https://attacker.example' });
  assert.equal(rebindingOrigin.status, 403);
  const badAccept = await post(f.port, rpc('ping'), TOKEN, { Accept: 'application/json' });
  assert.equal(badAccept.status, 406);

  const initialized = await post(f.port, rpc('initialize', { protocolVersion: '2025-03-26' }));
  assert.equal(initialized.data.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.data.result.serverInfo.name, 'homedroid-bridge');
  const tools = await post(f.port, rpc('tools/list'));
  assert.deepEqual(tools.data.result.tools.map((tool) => tool.name), ['files_list', 'files_stat', 'files_read_chunk', 'files_read_text']);
  assert.ok(tools.data.result.tools.every((tool) => tool.annotations.readOnlyHint === true));
  const resources = await post(f.port, rpc('resources/list'));
  assert.deepEqual(resources.data.result.resources.map((resource) => resource.uri), ['homedroid://artifacts']);

  const small = await post(f.port, rpc('resources/read', { uri: 'homedroid://artifacts/small.png' }));
  assert.deepEqual(Buffer.from(small.data.result.contents[0].blob, 'base64'), Buffer.from([0, 1, 2, 3, 254, 255]));
  const large = await post(f.port, rpc('resources/read', { uri: 'homedroid://artifacts/large.png' }));
  assert.equal(large.data.error.code, -32602);
  assert.match(large.data.error.message, /files_read_chunk/);

  const chunk = await callTool(f.port, 'files_read_chunk', { root: 'artifacts', path: 'large.png', offset: 0, length: 1024 });
  assert.equal(chunk.bytes, 1024);
  assert.equal(chunk.eof, false);
  const unknown = await post(f.port, rpc('tools/call', { name: 'not_a_tool', arguments: {} }));
  assert.equal(unknown.data.error.code, -32602);
  const malformed = await post(f.port, 'not-json');
  assert.equal(malformed.data.error.code, -32700);

  const audit = fs.readFileSync(f.auditPath, 'utf8');
  assert.match(audit, /tool_start/);
  assert.match(audit, /tool_end/);
  assert.equal(audit.includes(TOKEN), false);
});

test('verified client downloads binary and empty artifacts atomically', async (t) => {
  const f = await serverFixture(t);
  const binary = Buffer.alloc(200000);
  for (let i = 0; i < binary.length; i++) binary[i] = (i * 17) % 256;
  fs.writeFileSync(path.join(f.root, 'image.png'), binary);
  fs.writeFileSync(path.join(f.root, 'empty.png'), Buffer.alloc(0));

  const output = path.join(f.dir, 'downloaded.png');
  const result = await fetchArtifact({ baseUrl: f.baseUrl, token: TOKEN, root: 'artifacts', path: 'image.png', outputPath: output });
  assert.equal(result.size, binary.length);
  assert.equal(result.sha256, crypto.createHash('sha256').update(binary).digest('hex'));
  assert.deepEqual(fs.readFileSync(output), binary);
  assert.equal(fs.readdirSync(f.dir).some((name) => name.includes('.tmp-')), false);

  const emptyOutput = path.join(f.dir, 'empty-download.png');
  const empty = await fetchArtifact({ baseUrl: f.baseUrl, token: TOKEN, root: 'artifacts', path: 'empty.png', outputPath: emptyOutput });
  assert.equal(empty.size, 0);
  assert.equal(empty.sha256, crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  assert.equal(fs.readFileSync(emptyOutput).length, 0);
});

test('verified client rejects a hash mismatch without leaving an output file', async (t) => {
  const f = await serverFixture(t);
  fs.writeFileSync(path.join(f.root, 'image.png'), Buffer.alloc(4096, 9));
  const files = createFilesModule();
  const statTool = files.tools.find((tool) => tool.name === 'files_stat');
  const originalStat = statTool.handler;
  statTool.handler = async function (args, context) {
    const stat = await originalStat(args, context);
    return Object.assign({}, stat, { sha256: '0'.repeat(64) });
  };
  const registry = createRegistry([files]);
  const audit = createAudit(path.join(f.dir, 'mismatch-audit.jsonl'));
  const server = createHttpServer(f.config, registry, audit);
  const port = await listen(server);
  const output = path.join(f.dir, 'must-not-exist.png');
  try {
    await assert.rejects(fetchArtifact({
      baseUrl: 'http://127.0.0.1:' + port,
      token: TOKEN,
      root: 'artifacts',
      path: 'image.png',
      outputPath: output
    }), /SHA-256 or size mismatch/);
  } finally {
    await close(server);
  }
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.readdirSync(f.dir).some((name) => name.includes('.tmp-')), false);
});
