'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const runOutcome = require('../run-outcome.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-run-outcome-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}

function addFile(root, name, content) {
  const local = path.join(root, name);
  fs.writeFileSync(local, content);
  return { name: name, local: local, size: Buffer.byteLength(content), ok: true };
}

test('run outcome ignores OpenGL markers from older Tiramisu sessions', async function (t) {
  const root = fixture(t);
  const host = addFile(root, 'tiramisu.log', [
    '---- tiramisu session ----',
    'Initializing OpenGL 3.3...',
    'OpenGL 3.3 is not supported',
    'real-exit: kernel32!TerminateProcess rdx=0x1',
    '---- tiramisu session ----',
    'EventManager: Scanning for event consumers...',
    'FATAL VEH: unhandled exception 0xc0000374 in tid=4340',
    'jvm-diag: malloc-abort state=inflight seq=162468 tid=4340 size=16',
    'real-exit: ntdll!NtTerminateProcess rdx=0xc0000374',
    ''
  ].join('\n'));
  const result = await runOutcome.classifyRun({ files: [host] }, { freshLogs: true });
  assert.equal(result.status, 'heap_abort_before_opengl');
  assert.equal(result.openGlReached, false);
  assert.equal(result.openGl33, null);
  assert.equal(result.exitCode, '0xc0000374');
  assert.equal(result.heapAbort, true);
  assert.equal(result.confidence, 'session-scoped');
  assert.equal(result.filesAnalyzed[0].scope, 'latest-session');
  assert.equal(result.evidence.some(function (entry) { return /OpenGL 3\.3 is not supported/.test(entry.text); }), false);
});

test('run outcome separates OpenGL capability failure from automation success', async function (t) {
  const root = fixture(t);
  const host = addFile(root, 'tiramisu.log', [
    '---- tiramisu session ----',
    'Initializing OpenGL 3.3...',
    'opengl32: wglCreateContext -> created D3D11-backed GL context',
    'OpenGL 3.3 is not supported',
    'real-exit: kernel32!TerminateProcess rdx=0x1',
    ''
  ].join('\n'));
  const guest = addFile(root, 'guest-console.log', [
    'stdout: 	at org.lwjgl.opengl.GL11C.nglGetString(Native Method)',
    'stdout: 	at legend.core.renderer.opengl.GlApi.init(GlApi.java:133)',
    ''
  ].join('\n'));
  const gc = addFile(root, 'jvm-gc.log', '[0.189s][info][gc] Using Serial\n');
  const result = await runOutcome.classifyRun({ files: [host, guest, gc] }, { freshLogs: true });
  assert.equal(result.status, 'opengl33_unsupported');
  assert.equal(result.openGlReached, true);
  assert.equal(result.openGl33, false);
  assert.equal(result.exitCode, '0x1');
  assert.equal(result.gc, 'Serial');
  assert.equal(result.nonzeroPresents, false);
});

test('run outcome records capability and nonzero presents without claiming playability', async function (t) {
  const root = fixture(t);
  const host = addFile(root, 'tiramisu.log', [
    '---- tiramisu session ----',
    'caps.OpenGL33=true',
    'd3d11_successful_presents=42',
    'real-exit: ntdll!NtTerminateProcess rdx=0x0',
    ''
  ].join('\n'));
  const result = await runOutcome.classifyRun({ files: [host] }, { freshLogs: true });
  assert.equal(result.status, 'opengl33_capable');
  assert.equal(result.openGl33, true);
  assert.equal(result.nonzeroPresents, true);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'playabilityProven'), false);
});

test('run outcome uses the current tail when the full host log is large', async function (t) {
  const root = fixture(t);
  const host = addFile(root, 'tiramisu.log', '---- tiramisu session ----\ncaps.OpenGL33=true\n');
  host.size = 1000;
  host.tailLocal = path.join(root, 'tiramisu.tail.log');
  fs.writeFileSync(host.tailLocal, [
    '---- tiramisu session ----',
    'EventManager: Scanning for event consumers...',
    'real-exit: ntdll!NtTerminateProcess rdx=0xc0000374',
    ''
  ].join('\n'));
  const result = await runOutcome.classifyRun({ files: [host] }, { freshLogs: true, maxFullFileBytes: 10 });
  assert.equal(result.status, 'heap_abort_before_opengl');
  assert.equal(result.openGl33, null);
  assert.equal(result.filesAnalyzed[0].tail, true);
});

test('run outcome ignores stale guest logs unless fresh logs were confirmed', async function (t) {
  const root = fixture(t);
  const host = addFile(root, 'tiramisu.log', [
    '---- tiramisu session ----',
    'OpenGL 3.3 is not supported',
    'real-exit: kernel32!TerminateProcess rdx=0x1',
    ''
  ].join('\n'));
  const guest = addFile(root, 'guest-console.log', 'caps.OpenGL33=true\n');
  const gc = addFile(root, 'jvm-gc.log', '[0.189s][info][gc] Using G1\n');
  const result = await runOutcome.classifyRun({ files: [host, guest, gc] }, { freshLogs: false });
  assert.equal(result.status, 'opengl33_unsupported');
  assert.equal(result.openGl33, false);
  assert.equal(result.gc, null);
  assert.equal(result.confidence, 'host-session-only');
  assert.equal(result.filesAnalyzed.length, 1);
});

test('run outcome lists old hs_err files without treating them as a new crash', async function (t) {
  const root = fixture(t);
  const old = addFile(root, 'hs_err_pid4044.log', 'old crash\n');
  const result = await runOutcome.classifyRun({ files: [old] }, { freshLogs: true });
  assert.equal(result.status, 'no_opengl_evidence');
  assert.equal(result.heapAbort, false);
  assert.equal(result.confidence, 'limited');
  assert.deepEqual(result.hsErrFiles, ['hs_err_pid4044.log']);
});
