'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const nativeJob = require('../jobs/dw1-native-release.js');
const probes = require('../jobs/scuwpp-probes.js');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function asset(name, content) {
  return { name: name, digest: 'sha256:' + sha(content), url: 'https://api.github.com/repos/BrookLP-hub/BrookLP-hub-DW1UWPP-Engine/releases/assets/' + name };
}

function makeRelease(tag) {
  return {
    tag_name: tag,
    draft: false,
    assets: [
      asset('Microsoft.VCLibs.140.00_14.0.33519.0_x64__8wekyb3d8bbwe.appx', 'framework-' + tag),
      asset('DW1UWP.msix', 'msix-' + tag),
      asset('DW1UWP-dev.cer', 'cert-' + tag)
    ]
  };
}

test('DW1-Native-Job pinnt Release, konfiguriert Boot und gibt den Lock frei', async function () {
  const release = makeRelease('dw1-8773520');
  const releaseQueries = [];
  const probeCalls = [];
  const locks = [];
  let lockReleases = 0;
  const ctx = {
    latestRelease: async function (repo, tagPrefix) {
      releaseQueries.push({ repo: repo, tagPrefix: tagPrefix });
      return release;
    },
    runProbe: async function (ctx, repo, probe) {
      probeCalls.push({ repo: repo, probe: probe });
      return {
        ok: false,
        error: 'DW1UWP-FATAL: native SsInit',
        steps: ['MSIX installiert', 'App gestartet'],
        logDir: '/storage/emulated/0/XboxLogs/dw1/test',
        msixSha256: probe.msix.expectedSha256
      };
    },
    acquireXboxLock: async function (owner) {
      locks.push(owner);
      return function () { lockReleases++; };
    }
  };
  const result = await nativeJob.run(ctx, {
    repo: nativeJob.NATIVE_ENGINE_REPO,
    tag: 'dw1-8773520',
    runSeconds: 900,
    screenshotsAtSeconds: [20, 60]
  });
  assert.equal(result.ok, false);
  assert.equal(result.tag, 'dw1-8773520');
  assert.match(result.error, /SsInit/);
  assert.equal(releaseQueries.length, 1);
  assert.deepEqual(releaseQueries[0], { repo: nativeJob.NATIVE_ENGINE_REPO, tagPrefix: 'dw1-' });
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].repo, nativeJob.NATIVE_ENGINE_REPO);
  const probe = probeCalls[0].probe;
  assert.equal(probe.forcedMode, 'boot');
  assert.equal(probe.runSeconds, 900);
  assert.equal(probe.msix.expectedSha256, sha('msix-dw1-8773520'));
  assert.equal(probe.cert.expectedSha256, sha('cert-dw1-8773520'));
  assert.deepEqual(probe.resultFiles, ['dw1-result.txt', 'dw1-disc-result.json', 'dw1-native-result.json']);
  assert.deepEqual(probe.optionalResultFiles, ['dw1-disc-result.json', 'dw1-native-result.json']);
  assert.deepEqual(probe.successResultFiles, ['dw1-result.txt', 'dw1-disc-result.json', 'dw1-native-result.json']);
  assert.ok(probe.successMarkers.includes('DW1UWP-TITLE-FRAME'));
  assert.deepEqual(locks, ['dw1-native-boot']);
  assert.equal(lockReleases, 1);

  await assert.rejects(nativeJob.run(ctx, {
    repo: nativeJob.NATIVE_ENGINE_REPO,
    tag: 'dw1-fffffff'
  }), /Release-Pin verletzt/);
  assert.equal(probeCalls.length, 1);
  assert.equal(lockReleases, 2);

  await assert.rejects(nativeJob.run(ctx, {
    repo: 'BrookLP-hub/DW1UWPP',
    tag: 'dw1-8773520'
  }), /nur fuer das private Engine-Repo/);
  assert.equal(lockReleases, 2);
});

test('DW1-Native-Boot erzwingt den Modus ohne LocalState-Dateizugriff', async function () {
  let reads = 0;
  const ctx = {
    xboxApi: {
      readFile: async function () {
        reads++;
        return { content: 'runtime\n' };
      }
    }
  };
  const mode = await probes.readProbeMode(ctx, {
    forcedMode: 'boot',
    defaultMode: 'runtime',
    modeFile: 'dw1-probe-mode.txt'
  }, { pfn: 'package' });
  assert.equal(mode, 'boot');
  assert.equal(reads, 0);
  assert.deepEqual(probes.probeTiming({ runSeconds: 900, screenshotsAtSeconds: [20, 60] }, mode), {
    mode: 'boot',
    runSeconds: 900,
    shots: [20, 60, 180, 600, 840]
  });
});
