'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const xbox = require('../xbox.js');
const provision = require('../jobs/scuwpp-game-runtime-provision.js');

const PREFIX = 'Severed-Chains-f69e89944bf299c98938e96949c3c6f362853d94/';
const CONTENTS = {
  'gfx/fonts/default.json': 'font',
  'lang/unpacker.en.lang': 'lang',
  'patches/scripts.csv': 'patch',
  'mods/.gitignore': 'mods'
};

function walk(root, current, output) {
  const dir = current ? path.join(root, current) : root;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = current ? current + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(root, relative, output);
    else output.push(relative);
  }
  return output;
}

async function makeArchive(root) {
  const source = path.join(root, 'source');
  const entries = [];
  for (const [relative, content] of Object.entries(CONTENTS)) {
    const full = path.join(source, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    entries.push({ full: full, name: PREFIX + relative });
  }
  const archive = path.join(root, 'runtime.zip');
  await xbox.buildZip(archive, entries);
  return archive;
}

function makeHarness(root, archive) {
  const remote = new Map();
  const calls = { listApps: 0, pushes: [], releases: 0 };
  const ctx = {
    persistDir: root,
    runtimeArchive: archive,
    discRoot: path.join(root, 'ISOs'),
    xboxCfg: {},
    sleep: async function () {},
    acquireXboxLock: async function () { return function () { calls.releases += 1; }; },
    xboxApi: {
      listApps: async function () {
        calls.listApps += 1;
        return { apps: [{ name: 'SCUWPP GL Probe', fullName: 'BrookLP-hub.SCUWPPGLProbe_0.1.24.0_x64__khq91b3d51dba', familyName: 'BrookLP-hub.SCUWPPGLProbe', rid: 'App' }] };
      },
      pushPath: async function (cfg, source, pfn, dest, makePath, folder) {
        calls.pushes.push({ source: source, dest: dest, makePath: makePath });
        const stat = fs.statSync(source);
        if (stat.isDirectory()) {
          for (const relative of walk(source, '', [])) remote.set(path.basename(source) + '/' + relative, fs.readFileSync(path.join(source, relative)));
        } else if (/\.bin$/i.test(source)) {
          remote.set('isos/' + path.basename(source), fs.readFileSync(source));
        } else {
          remote.set(path.basename(source), fs.readFileSync(source));
        }
        return { ok: true };
      },
      readFileFull: async function (cfg, folder, pfn, sub, name, local) {
        const key = (sub ? sub + '/' : '') + name;
        if (!remote.has(key)) throw new Error('Fehlt: ' + key);
        fs.writeFileSync(local, remote.get(key));
        return { ok: true };
      },
      listFiles: async function (cfg, folder, pfn, sub) {
        const items = [];
        for (const [key, value] of remote) {
          if (sub === 'isos' && key.startsWith('isos/')) items.push({ Name: key.slice(5), FileSize: value.length });
        }
        return { items: items };
      }
    }
  };
  return { ctx: ctx, calls: calls, remote: remote };
}

test('ZIP-Extraction und Root-Hash decken pfad und inhalt ab', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-game-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const archive = await makeArchive(root);
  const files = provision.extractRuntime(archive, path.join(root, 'extracted'));
  assert.equal(files.length, 4);
  assert.deepEqual(files.map(function (file) { return file.path; }).sort(), Object.keys(CONTENTS).sort());
  const rootHash = provision.runtimeRoot(files);
  const changed = files.slice();
  changed[0] = Object.assign({}, changed[0], { sha256: crypto.createHash('sha256').update('changed').digest('hex') });
  assert.notEqual(provision.runtimeRoot(changed), rootHash);
});

test('Game-Runtime-Job verifiziert Runtime, streamt Discs und setzt boot-Modus', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-game-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const archive = await makeArchive(root);
  const extracted = provision.extractRuntime(archive, path.join(root, 'expected'));
  const expectedBytes = extracted.reduce(function (sum, file) { return sum + file.size; }, 0);
  const harness = makeHarness(root, archive);
  harness.ctx.runtimeExpectedFiles = 4;
  harness.ctx.runtimeExpectedBytes = expectedBytes;
  harness.ctx.runtimeExpectedRoot = provision.runtimeRoot(extracted);
  fs.mkdirSync(harness.ctx.discRoot, { recursive: true });
  const discs = [];
  for (const name of ['disc1.bin', 'disc2.bin']) {
    const full = path.join(harness.ctx.discRoot, name);
    fs.writeFileSync(full, 'content-' + name);
    discs.push({ source: full, expectedSize: fs.statSync(full).size });
  }
  const outputPath = path.join(root, 'result.json');
  const job = { id: 'test-game-runtime', discImages: discs, outputPath: outputPath };
  const result = await provision.run(harness.ctx, job, { steps: [] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.runtimeVerified, 4);
  assert.equal(result.discs.length, 2);
  assert.equal(harness.remote.get('scuwpp-probe-mode.txt').toString(), 'boot\n');
  assert.equal(harness.calls.releases, 1);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).ok, true);
  for (const disc of result.discs) {
    assert.equal(disc.remoteSize, disc.size);
    assert.equal(disc.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(harness.ctx.discRoot, disc.name))).digest('hex'));
  }
  const repeated = await provision.run(harness.ctx, job, { steps: [] });
  assert.equal(repeated.skipped, true);
  assert.equal(harness.calls.listApps, 1);
  assert.equal(harness.calls.releases, 1);
});

test('Abweichender Runtime-Root blockiert jeden Push und gibt den Lock frei', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-game-runtime-test-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const archive = await makeArchive(root);
  const harness = makeHarness(root, archive);
  harness.ctx.runtimeExpectedFiles = 4;
  harness.ctx.runtimeExpectedRoot = '0'.repeat(64);
  await assert.rejects(provision.run(harness.ctx, { id: 'test-root-mismatch', discImages: [], outputPath: path.join(root, 'result.json') }, { steps: [] }), /Runtime-Root stimmt nicht/);
  assert.equal(harness.calls.pushes.length, 0);
  assert.equal(harness.calls.releases, 1);
});
