const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const releaseRawBoot = require('../jobs/release-raw-boot.js');

function makeJob(sha) {
  return {
    releaseTag: 'v0.2.54.69',
    msixUrl: 'https://example.invalid/Tiramisu.msix',
    certUrl: 'https://example.invalid/dev.cer',
    expectedSha256: sha,
    rawBoot: {
      skipRawPush: true,
      expectedJarSha256: 'f6bd71b91efd5a7f2679ca10640b2f63bc11671a474c53a80ee99626a4c89e4a',
      waitMs: 1
    }
  };
}

function makeDeps(order, bootResult) {
  return {
    downloadFile: async function (url, dest) {
      order.push('download:' + url);
      fs.writeFileSync(dest, url.endsWith('.msix') ? 'release-msix' : 'release-cert');
    },
    rawBootRun: async function (ctx, job, out) {
      order.push('boot');
      assert.equal(job.skipRawPush, true);
      assert.equal(job.waitMs, 1);
      out.ok = bootResult;
      return out;
    }
  };
}

test('release-raw-boot: hash, install and controlled boot run in order', async function () {
  const sha = crypto.createHash('sha256').update('release-msix').digest('hex');
  const order = [];
  const installed = [];
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      installAppx: async function (cfg, files) {
        order.push('install');
        installed.push(files.slice());
        assert.equal(fs.readFileSync(files[0], 'utf8'), 'release-msix');
        assert.equal(fs.readFileSync(files[1], 'utf8'), 'release-cert');
        return { ok: true };
      }
    }
  };
  const out = { steps: [] };
  const result = await releaseRawBoot.run(ctx, makeJob(sha), out, makeDeps(order, true));
  assert.equal(result.ok, true);
  assert.equal(result.msixSha256, sha);
  assert.deepEqual(order, [
    'download:https://example.invalid/Tiramisu.msix',
    'download:https://example.invalid/dev.cer',
    'install',
    'boot'
  ]);
  assert.equal(fs.existsSync(installed[0][0]), false);
  assert.equal(fs.existsSync(installed[0][1]), false);
});

test('release-raw-boot: hash mismatch stops before certificate, install and boot', async function () {
  const order = [];
  let installs = 0;
  const ctx = { xboxApi: { installAppx: async function () { installs += 1; return { ok: true }; } } };
  const deps = makeDeps(order, true);
  await assert.rejects(
    releaseRawBoot.run(ctx, makeJob('0'.repeat(64)), { steps: [] }, deps),
    /HASH-STIMMT-NICHT/
  );
  assert.deepEqual(order, ['download:https://example.invalid/Tiramisu.msix']);
  assert.equal(installs, 0);
});

test('release-raw-boot: failed install never starts the game boot', async function () {
  const sha = crypto.createHash('sha256').update('release-msix').digest('hex');
  const order = [];
  const ctx = { xboxApi: { installAppx: async function () { order.push('install'); return { ok: false, message: 'WDP failed' }; } } };
  await assert.rejects(
    releaseRawBoot.run(ctx, makeJob(sha), { steps: [] }, makeDeps(order, true)),
    /Installation fehlgeschlagen: WDP failed/
  );
  assert.equal(order.includes('boot'), false);
});

test('release-raw-boot: raw rebuilding is refused before download', async function () {
  const order = [];
  const job = makeJob('0'.repeat(64));
  job.rawBoot.skipRawPush = false;
  await assert.rejects(
    releaseRawBoot.run({ xboxApi: {} }, job, { steps: [] }, makeDeps(order, true)),
    /skipRawPush=true/
  );
  assert.deepEqual(order, []);
});

test('release-raw-boot: exact installed release skips download and install', async function () {
  const order = [];
  const job = makeJob('0'.repeat(64));
  job.skipInstallIfPresent = true;
  job.rawBoot.tiramisuFamily = 'Xan.Tiramisu_x81jywntpvgne';
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () {
        order.push('list');
        return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'Xan.Tiramisu_0.2.54.69_x64__x81jywntpvgne' }] };
      },
      installAppx: async function () { throw new Error('install darf nicht laufen'); }
    }
  };
  const out = { steps: [] };
  const result = await releaseRawBoot.run(ctx, job, out, makeDeps(order, true));
  assert.equal(result.ok, true);
  assert.deepEqual(order, ['list', 'boot']);
  assert.deepEqual(result.install, {
    ok: true,
    skipped: true,
    pfn: 'Xan.Tiramisu_0.2.54.69_x64__x81jywntpvgne'
  });
  assert.equal(result.msixSha256, undefined);
});

test('release-raw-boot: exact release uses the raw-boot family fallback', async function () {
  const order = [];
  const job = makeJob('0'.repeat(64));
  job.skipInstallIfPresent = true;
  job.rawBoot.tiramisuFamily = 'Xan.Tiramisu_x81jywntpvgne';
  const ctx = {
    xboxApi: {
      listApps: async function () {
        order.push('list');
        return { apps: [{ familyName: 'Other.Family', fullName: 'Xan.Tiramisu_0.2.54.69_x64__x81jywntpvgne' }] };
      },
      installAppx: async function () { throw new Error('install darf nicht laufen'); }
    }
  };
  const result = await releaseRawBoot.run(ctx, job, { steps: [] }, makeDeps(order, true));
  assert.equal(result.ok, true);
  assert.equal(result.install.skipped, true);
  assert.deepEqual(order, ['list', 'boot']);
});

test('release-raw-boot: missing exact release fails closed with visible candidates', async function () {
  const order = [];
  const job = makeJob('0'.repeat(64));
  job.skipInstallIfPresent = true;
  job.rawBoot.tiramisuFamily = 'Xan.Tiramisu_x81jywntpvgne';
  const ctx = {
    xboxApi: {
      listApps: async function () {
        order.push('list');
        return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'Xan.Tiramisu_0.2.54.70_x64__x81jywntpvgne' }] };
      }
    }
  };
  await assert.rejects(
    releaseRawBoot.run(ctx, job, { steps: [] }, makeDeps(order, true)),
    /Release ist nicht eindeutig installiert: v0.2.54.69; sichtbar: Xan.Tiramisu_0.2.54.70_x64__x81jywntpvgne/
  );
  assert.deepEqual(order, ['list']);
});

test('release-raw-boot: package query failure stops before download and boot', async function () {
  const order = [];
  const job = makeJob('0'.repeat(64));
  job.skipInstallIfPresent = true;
  const ctx = {
    xboxApi: {
      listApps: async function () { throw new Error('WDP failed'); }
    }
  };
  await assert.rejects(
    releaseRawBoot.run(ctx, job, { steps: [] }, makeDeps(order, true)),
    /Release-Prüfung fehlgeschlagen: WDP failed/
  );
  assert.deepEqual(order, []);
});
