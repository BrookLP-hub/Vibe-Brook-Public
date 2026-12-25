'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const autoloop = require('../autoloop.js');
const gameArtifact = require('../game-artifact.js');

function makeContext(t, configText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-existing-files-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const romDir = path.join(dir, 'Roms');
  fs.mkdirSync(romDir);
  const jar = path.join(romDir, gameArtifact.JAR_NAME);
  fs.writeFileSync(jar, 'test jar');
  const pushes = [];
  const xboxApi = {
    listApps: async function () {
      return { apps: [{ fullName: 'Xan.Tiramisu_0.2.54.62_x64__x81jywntpvgne', familyName: 'Xan.Tiramisu_x81jywntpvgne' }] };
    },
    killApp: async function () { return { ok: true }; },
    listFiles: async function () {
      return { items: [{ Name: '6', Type: 32, FileSize: 123 }] };
    },
    pushPath: async function (cfg, source, pfn, dest) {
      pushes.push({ source: source, pfn: pfn, dest: dest });
      return { ok: true };
    },
    readFileFull: async function () { return configText; }
  };
  const ctx = {
    persistDir: dir,
    xboxCfg: { host: '127.0.0.1:11443', romDir: romDir },
    xboxApi: xboxApi,
    appStopDelayMs: 0
  };
  return { ctx: ctx, dir: dir, jar: jar, pushes: pushes };
}

test('one-shot pushes the JAR and merged config before the round', async function (t) {
  const fixture = makeContext(t, 'window_width=1280\nuse_existing_files=false\nlow_memory_unpacker=true\n');
  const result = await autoloop.oneShotExistingFiles(fixture.ctx);

  assert.equal(result.skipped, false);
  assert.equal(fixture.pushes.length, 2);
  assert.equal(fixture.pushes[0].source, fixture.jar);
  assert.equal(fixture.pushes[0].dest, 'games/severedchains');
  assert.equal(fixture.pushes[1].dest, 'drive_c/_z_write');
  assert.equal(result.configSource, 'drive_c/_z_write');
  assert.equal(result.configDest, 'drive_c/_z_write');
  const pushedConfig = fs.readFileSync(fixture.pushes[1].source, 'utf8');
  assert.equal(pushedConfig, 'window_width=1280\nuse_existing_files=true\nlow_memory_unpacker=true\n');
  const state = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'autoloop.json'), 'utf8'));
  assert.equal(state.oneShotExistingFilesValidatedDone, true);

  const second = await autoloop.oneShotExistingFiles(fixture.ctx);
  assert.equal(second.skipped, true);
  assert.equal(fixture.pushes.length, 2);
});

test('one-shot does not push a replacement config when the existing config cannot be read', async function (t) {
  const fixture = makeContext(t, '');
  fixture.ctx.xboxApi.readFileFull = async function () { throw new Error('missing config'); };

  await assert.rejects(autoloop.oneShotExistingFiles(fixture.ctx), /missing config/);
  assert.equal(fixture.pushes.length, 1);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'autoloop.json')), false);
});

test('one-shot uses the installed version in the package fallback', async function (t) {
  const fixture = makeContext(t, 'use_existing_files=false\n');
  fixture.ctx.xboxApi.listApps = async function () { return { apps: [] }; };
  fs.writeFileSync(path.join(fixture.dir, 'autoloop.json'), JSON.stringify({ installedVersion: '0.2.54.62' }));

  const result = await autoloop.oneShotExistingFiles(fixture.ctx);

  assert.equal(result.pfn, 'Xan.Tiramisu_0.2.54.62_x64__x81jywntpvgne');
  assert.equal(fixture.pushes[0].pfn, result.pfn);
});

test('one-shot reads a base config when the overlay is absent and writes the overlay', async function (t) {
  const fixture = makeContext(t, 'window_width=1280\n');
  const reads = [];
  fixture.ctx.xboxApi.readFileFull = async function (cfg, folder, pfn, sub) {
    reads.push(sub);
    if (sub === 'drive_c/_z_write') throw new Error('overlay missing');
    return 'window_width=1280\n';
  };

  const result = await autoloop.oneShotExistingFiles(fixture.ctx);

  assert.deepEqual(reads, ['drive_c/_z_write', 'games/severedchains']);
  assert.equal(result.configSource, 'games/severedchains');
  assert.equal(result.configDest, 'drive_c/_z_write');
  assert.equal(fixture.pushes[1].dest, 'drive_c/_z_write');
  assert.equal(fs.readFileSync(fixture.pushes[1].source, 'utf8'), 'window_width=1280\nuse_existing_files=true\n');
});

test('one-shot aborts before pushes when the required script is missing', async function (t) {
  const fixture = makeContext(t, 'use_existing_files=false\n');
  const paths = [];
  fixture.ctx.xboxApi.listFiles = async function (cfg, folder, pfn, sub) {
    paths.push(sub);
    return { items: [] };
  };

  await assert.rejects(autoloop.oneShotExistingFiles(fixture.ctx), /Pflichtdatei.*fehlt/);
  assert.equal(fixture.pushes.length, 0);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'autoloop.json')), false);
  assert.ok(paths.includes('games/severedchains/files'));
  assert.ok(paths.includes('games/severedchains/files/SECT/DRGN22.BIN'));
  assert.ok(paths.includes('drive_c/_z_write/files/SECT'));
});

test('one-shot selects the latest package in every console list order', async function (t) {
  const oldApp = {
    fullName: 'Xan.Tiramisu_0.2.54.64_x64__x81jywntpvgne',
    familyName: 'Xan.Tiramisu_x81jywntpvgne'
  };
  const newApp = {
    fullName: 'Xan.Tiramisu_0.2.54.65_x64__x81jywntpvgne',
    familyName: 'Xan.Tiramisu_x81jywntpvgne'
  };
  const orders = [
    ['old package first', [oldApp, newApp]],
    ['new package first', [newApp, oldApp]]
  ];
  for (const [name, apps] of orders) {
    await t.test(name, async function (t) {
      const fixture = makeContext(t, 'use_existing_files=false\n');
      fixture.ctx.xboxApi.listApps = async function () { return { apps: apps }; };

      const result = await autoloop.oneShotExistingFiles(fixture.ctx);

      assert.equal(result.pfn, newApp.fullName);
      assert.deepEqual(fixture.pushes.map(function (push) { return push.pfn; }), [
        newApp.fullName,
        newApp.fullName
      ]);
    });
  }
});
