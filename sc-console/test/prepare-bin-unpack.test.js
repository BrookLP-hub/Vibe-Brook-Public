'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const binUnpack = require('../prepare-bin-unpack.js');

function makeFixture(t, configText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-bin-unpack-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  const inputDir = path.join(dir, 'input');
  fs.mkdirSync(inputDir);
  const expectedDiscs = [1, 2, 3, 4].map(function (disc) {
    return { name: 'Disc ' + disc + '.bin', bytes: 2352 * (disc + 1) };
  });
  for (const disc of expectedDiscs) {
    fs.writeFileSync(path.join(inputDir, disc.name), Buffer.alloc(disc.bytes, disc.name.length));
  }

  const directories = new Set(['games/severedchains', 'drive_c/_z_write']);
  const files = new Map();
  const pushes = [];
  let kills = 0;
  let failOn = '';
  const pfn = 'Xan.Tiramisu_0.2.54.62_x64__x81jywntpvgne';
  const xboxApi = {
    listApps: async function () {
      return { apps: [{ fullName: pfn, familyName: 'Xan.Tiramisu_x81jywntpvgne' }] };
    },
    killApp: async function () {
      kills += 1;
      return { ok: true };
    },
    listFiles: async function (cfg, folder, packageName, sub) {
      const items = [];
      for (const directory of directories) {
        if (path.posix.dirname(directory) === sub) items.push({ Name: path.posix.basename(directory), Type: 16 });
      }
      for (const [filePath, item] of files) {
        if (path.posix.dirname(filePath) === sub) items.push(item);
      }
      return { items: items };
    },
    pushPath: async function (cfg, source, packageName, dest, makePath) {
      const stat = fs.statSync(source);
      const name = path.basename(source);
      if (failOn && name === failOn) throw new Error('upload failed');
      pushes.push({
        source: source,
        name: name,
        dest: dest,
        makePath: makePath,
        content: stat.isFile() ? fs.readFileSync(source) : null
      });
      if (stat.isDirectory()) {
        const remoteDir = dest + '/' + name;
        directories.add(remoteDir);
        for (const child of fs.readdirSync(source)) {
          const childStat = fs.statSync(path.join(source, child));
          files.set(remoteDir + '/' + child, { Name: child, Type: 32, FileSize: childStat.size });
        }
      } else {
        directories.add(dest);
        files.set(dest + '/' + name, { Name: name, Type: 32, FileSize: stat.size, content: fs.readFileSync(source) });
      }
      return { ok: true };
    },
    readFileFull: async function (cfg, folder, packageName, sub, name) {
      const remote = files.get(sub + '/' + name);
      if (remote && remote.content) return remote.content.toString();
      if (name === 'config.conf' && sub === 'drive_c/_z_write') return configText;
      throw new Error('missing config');
    }
  };

  return {
    dir: dir,
    inputDir: inputDir,
    expectedDiscs: expectedDiscs,
    directories: directories,
    files: files,
    pushes: pushes,
    pfn: pfn,
    xboxApi: xboxApi,
    getKills: function () { return kills; },
    setFailOn: function (name) { failOn = name; }
  };
}

function optionsFor(fixture, apply) {
  return {
    xboxApi: fixture.xboxApi,
    xboxCfg: { host: '127.0.0.1:11443' },
    inputDir: fixture.inputDir,
    expectedDiscs: fixture.expectedDiscs,
    apply: apply,
    appStopDelayMs: 0,
    sleep: async function () {}
  };
}

test('apply resumes correct BINs, verifies uploads, then disables direct mode last', async function (t) {
  const fixture = makeFixture(t, 'window_width=1280\nuse_existing_files=true\nlow_memory_unpacker=true\n');
  fixture.directories.add('games/severedchains/isos');
  fixture.files.set('games/severedchains/isos/' + fixture.expectedDiscs[0].name, {
    Name: fixture.expectedDiscs[0].name,
    Type: 32,
    FileSize: fixture.expectedDiscs[0].bytes
  });

  const result = await binUnpack.prepareBinUnpack(optionsFor(fixture, true));

  assert.equal(result.applied, true);
  assert.equal(result.pfn, fixture.pfn);
  assert.deepEqual(result.discs.map(function (disc) { return disc.status; }), ['skipped', 'pushed', 'pushed', 'pushed']);
  assert.equal(fixture.getKills(), 1);
  assert.equal(fixture.pushes.filter(function (push) { return /\.bin$/.test(push.name); }).length, 3);
  assert.deepEqual(fixture.pushes.slice(-2).map(function (push) { return push.name; }), ['version', 'config.conf']);
  assert.equal(fixture.pushes[fixture.pushes.length - 2].content.toString(), '0\n');
  assert.equal(
    fixture.pushes[fixture.pushes.length - 1].content.toString(),
    'window_width=1280\nuse_existing_files=false\nlow_memory_unpacker=true\n'
  );
  assert.equal(result.version, '0');
  assert.equal(result.useExistingFiles, false);
  assert.match(result.message, /keine Runde gestartet/);
});

test('dry-run validates inputs and config without changing Xbox state', async function (t) {
  const fixture = makeFixture(t, 'use_existing_files=true\n');

  const result = await binUnpack.prepareBinUnpack(optionsFor(fixture, false));

  assert.equal(result.applied, false);
  assert.equal(result.totalBytes, fixture.expectedDiscs.reduce(function (sum, disc) { return sum + disc.bytes; }, 0));
  assert.equal(fixture.pushes.length, 0);
  assert.equal(fixture.getKills(), 0);
  assert.equal(fixture.directories.has('games/severedchains/isos'), false);
});

test('upload failure happens before version or config changes', async function (t) {
  const fixture = makeFixture(t, 'use_existing_files=true\n');
  fixture.setFailOn(fixture.expectedDiscs[1].name);

  await assert.rejects(binUnpack.prepareBinUnpack(optionsFor(fixture, true)), /upload failed/);

  assert.equal(fixture.pushes.some(function (push) { return push.name === 'version' || push.name === 'config.conf'; }), false);
  assert.equal(fixture.files.has('drive_c/_z_write/files/version'), false);
  assert.equal(fixture.files.has('drive_c/_z_write/config.conf'), false);
});

test('missing config aborts before any upload', async function (t) {
  const fixture = makeFixture(t, 'use_existing_files=true\n');
  fixture.xboxApi.readFileFull = async function () { throw new Error('missing config'); };

  await assert.rejects(binUnpack.prepareBinUnpack(optionsFor(fixture, true)), /missing config/);

  assert.equal(fixture.pushes.length, 0);
  assert.equal(fixture.getKills(), 1);
});

test('config read-back failure prevents a prepared result', async function (t) {
  const fixture = makeFixture(t, 'use_existing_files=true\n');
  let reads = 0;
  fixture.xboxApi.readFileFull = async function () {
    reads += 1;
    return 'use_existing_files=true\n';
  };

  await assert.rejects(binUnpack.prepareBinUnpack(optionsFor(fixture, true)), /nicht verifiziert/);

  assert.equal(reads, 2);
  assert.equal(fixture.pushes[fixture.pushes.length - 1].name, 'config.conf');
});

test('local BIN size mismatch is rejected before any Xbox call', async function (t) {
  const fixture = makeFixture(t, 'use_existing_files=true\n');
  const invalid = fixture.expectedDiscs.map(function (disc, index) {
    return index === 0 ? { name: disc.name, bytes: disc.bytes + 2352 } : disc;
  });
  const options = optionsFor(fixture, true);
  options.expectedDiscs = invalid;

  await assert.rejects(binUnpack.prepareBinUnpack(options), /BIN-Groesse stimmt nicht/);
  assert.equal(fixture.pushes.length, 0);
  assert.equal(fixture.getKills(), 0);
});
