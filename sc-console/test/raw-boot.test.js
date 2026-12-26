'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const rawBoot = require('../jobs/raw-boot.js');
const xbox = require('../xbox.js');

function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content || relative);
}

function makeCompleteTree(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-plan-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  for (const disc of [1, 2, 3, 4]) fs.mkdirSync(rawBoot.discPath(root, disc), { recursive: true });
  write(rawBoot.discPath(root, 1), 'SCUS_944.91', 'disc1');
  write(rawBoot.discPath(root, 2), 'SCUS_945.84', 'disc2');
  write(rawBoot.discPath(root, 3), 'SCUS_945.85', 'disc3');
  write(rawBoot.discPath(root, 4), 'SCUS_945.86', 'disc4');
  write(rawBoot.discPath(root, 4), 'SECT/DRGN0.BIN/1/1', 'common0');
  write(rawBoot.discPath(root, 4), 'SECT/DRGN1.BIN/1/1', 'common1');
  write(rawBoot.discPath(root, 1), 'SECT/DRGN21.BIN/402/3', 'd21');
  write(rawBoot.discPath(root, 3), 'SECT/DRGN23.BIN/1/1', 'd23');
  write(rawBoot.discPath(root, 4), 'SECT/DRGN24.BIN/1/1', 'd24');
  for (let i = 1; i <= 6; i++) write(rawBoot.discPath(root, 2), 'SECT/DRGN22.BIN/1104/' + i, 'script' + i);
  for (const disc of [1, 2, 3, 4]) {
    write(rawBoot.discPath(root, disc), 'SECT/shared.txt', 'disc' + disc);
    write(rawBoot.discPath(root, disc), 'report.json', '{}');
    write(rawBoot.discPath(root, disc), '.lod-part', 'partial');
  }
  write(rawBoot.discPath(root, 1), 'SECT/priority-1-2.txt', 'disc1');
  write(rawBoot.discPath(root, 2), 'SECT/priority-1-2.txt', 'disc2');
  write(rawBoot.discPath(root, 4), 'disc4-resume.log', 'resume');
  return root;
}

test('raw plan uses SC disc priority and filters extractor metadata', async function (t) {
  const root = makeCompleteTree(t);
  const plan = await rawBoot.planRawFiles(root, xbox.collectFiles);
  assert.doesNotThrow(function () { rawBoot.validateRawPlan(plan); });
  const shared = plan.find(function (entry) { return entry.relative === 'SECT/shared.txt'; });
  const priority = plan.find(function (entry) { return entry.relative === 'SECT/priority-1-2.txt'; });
  assert.equal(fs.readFileSync(shared.full, 'utf8'), 'disc4');
  assert.equal(fs.readFileSync(priority.full, 'utf8'), 'disc1');
  assert.equal(plan.some(function (entry) { return /(^|\/)(report\.json|\.lod-part|disc4-resume\.log)$/.test(entry.relative); }), false);
  assert.equal(plan.find(function (entry) { return entry.relative === 'SECT/DRGN22.BIN/1104/6'; }).name, 'files/SECT/DRGN22.BIN/1104/6');
});

test('raw preflight rejects an incomplete tree before console access', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-empty-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  for (const disc of [1, 2, 3, 4]) fs.mkdirSync(rawBoot.discPath(root, disc), { recursive: true });
  let consoleAccess = false;
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      collectFiles: xbox.collectFiles,
      listApps: async function () { consoleAccess = true; throw new Error('unexpected'); }
    }
  };
  await assert.rejects(rawBoot.run(ctx, { sourceRoot: root }, { steps: [] }), /Raw-Preflight unvollständig/);
  assert.equal(consoleAccess, false);
});

test('existing-files config is enabled without dropping other settings', function () {
  assert.equal(rawBoot.updateConfig('window_width=1280\nuse_existing_files=false\nlow_memory_unpacker=true\n'), 'window_width=1280\nuse_existing_files=true\nlow_memory_unpacker=true\n');
  assert.equal(rawBoot.updateConfig('window_width=1280\n'), 'window_width=1280\nuse_existing_files=true\n');
});

test('raw boot selects the requested release and enforces its version', function () {
  const familyName = 'Xan.Tiramisu_x81jywntpvgne';
  const oldApp = { fullName: 'Xan.Tiramisu_0.2.54.69_x64__x81jywntpvgne', familyName: familyName };
  const newApp = { fullName: 'Xan.Tiramisu_0.2.54.70_x64__x81jywntpvgne', familyName: familyName };
  const job = { mode: 'sc-release-raw-boot', releaseTag: 'v0.2.54.70', tiramisuFamily: familyName };
  const oldJob = Object.assign({}, job, { releaseTag: 'v0.2.54.69' });
  assert.equal(rawBoot.selectAppForJob([oldApp, newApp], job), newApp);
  assert.equal(rawBoot.selectAppForJob([newApp, oldApp], job), newApp);
  assert.equal(rawBoot.selectAppForJob([newApp, oldApp], oldJob), oldApp);
  assert.equal(rawBoot.selectAppForJob([oldApp, newApp], oldJob), oldApp);
  assert.throws(function () { rawBoot.selectAppForJob([oldApp], job); }, /erwartet 0\.2\.54\.70.*0\.2\.54\.69/);
  assert.throws(function () { rawBoot.selectAppForJob([newApp], { mode: job.mode }); }, /releaseTag/);
});

test('portal requests abort when the peer never responds', async function (t) {
  const sockets = new Set();
  const server = http.createServer(function () {});
  server.on('connection', function (socket) {
    sockets.add(socket);
    socket.on('close', function () { sockets.delete(socket); });
  });
  await new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async function () {
    for (const socket of sockets) socket.destroy();
    await new Promise(function (resolve) { server.close(resolve); });
  });
  const port = server.address().port;
  async function within(promise) {
    let timer;
    const expired = new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error('Request wurde nicht abgebrochen')); }, 1000); });
    try { await Promise.race([promise, expired]); } finally { clearTimeout(timer); }
  }
  await within(assert.rejects(rawBoot.tiramisuPoll('127.0.0.1', port, 50), /Portal-Timeout/));
  await within(assert.rejects(rawBoot.tiramisuPost('127.0.0.1', '/launch/severedchains', port, 50), /Portal-Timeout/));
});

test('raw preflight cache avoids a second full tree walk', async function (t) {
  const root = makeCompleteTree(t);
  const planCachePath = path.join(root, 'cache', 'plan.json');
  const job = { sourceRoot: root, planCachePath: planCachePath };
  const first = await rawBoot.loadOrPlan(job, xbox.collectFiles);
  assert.equal(first.cached, false);
  const second = await rawBoot.loadOrPlan(job, async function () { throw new Error('unexpected tree walk'); });
  assert.equal(second.cached, true);
  assert.equal(second.plan.length, first.plan.length);
});

test('stopApp accepts an already stopped console app', async function () {
  const out = { steps: [] };
  const xbox = { killApp: async function () { throw new Error('Portal HTTP 400: {"ErrorMessage":"Failed to terminate the application."}'); } };
  assert.equal(await rawBoot.stopApp(xbox, {}, 'pfn', out), false);
  assert.deepEqual(out.steps, ['app war bereits gestoppt']);
});

test('diagnostic log4j flushes every line and truncates old debug output', function () {
  const xml = fs.readFileSync(path.join(__dirname, '..', 'log4j2.xml'), 'utf8');
  assert.match(xml, /fileName="debug\.log" immediateFlush="true" append="false"/);
});

test('clearDiagnosticLogs removes old output and retains individual failures', async function () {
  const deleted = [];
  const xbox = { deleteFile: async function (cfg, folder, pfn, sub, name) {
    deleted.push(name);
    if (name === 'guest-console.log') throw new Error('locked');
  } };
  const result = await rawBoot.clearDiagnosticLogs(xbox, {}, 'pfn', 'drive_c/_z_write');
  assert.equal(deleted.includes('debug.log'), true);
  assert.equal(deleted.includes('jvm-exceptions.log'), true);
  assert.equal(result.find(function (entry) { return entry.name === 'debug.log'; }).deleted, true);
  assert.equal(result.find(function (entry) { return entry.name === 'guest-console.log'; }).error, 'locked');
});
