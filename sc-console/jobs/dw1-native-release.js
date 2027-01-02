'use strict';

const dw1 = require('../dw1-autoloop.js');
const probes = require('./scuwpp-probes.js');

const NATIVE_ENGINE_REPO = 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine';

async function run(ctx, job) {
  const settings = job || {};
  const repo = String(settings.repo || NATIVE_ENGINE_REPO);
  if (repo !== NATIVE_ENGINE_REPO) throw new Error('DW1-Native-Job ist nur fuer das private Engine-Repo zulaessig');
  const releaseXbox = ctx.acquireXboxLock ? await ctx.acquireXboxLock('dw1-native-boot') : null;
  try {
    const latestRelease = ctx.latestRelease || function (repoName, tagPrefix) {
      return dw1.latestRelease(repoName, tagPrefix, dw1.tokenForRepo(repoName, ctx.githubToken));
    };
    const release = await latestRelease(repo, 'dw1-');
    if (!release) throw new Error('Kein DW1-Release gefunden');
    const expectedTag = String(settings.tag || '');
    if (expectedTag && String(release.tag_name || '') !== expectedTag) {
      throw new Error('Release-Pin verletzt: erwartet ' + expectedTag + ', gefunden ' + String(release.tag_name || ''));
    }
    const probe = dw1.probeFromRelease(release, {
      runSeconds: Number(settings.runSeconds || 900),
      screenshotsAtSeconds: settings.screenshotsAtSeconds || [20, 60],
      saveRoot: settings.saveRoot || '/storage/emulated/0/XboxLogs/dw1'
    });
    probe.forcedMode = 'boot';
    probe.resultFiles.push('dw1-native-result.json');
    probe.optionalResultFiles.push('dw1-native-result.json');
    probe.successResultFiles.push('dw1-native-result.json');
    probe.successMarkers.push('DW1UWP-TITLE-FRAME');
    const runProbe = ctx.runProbe || probes.runProbe;
    const record = await runProbe(ctx, repo, probe);
    return {
      ok: Boolean(record.ok),
      tag: String(release.tag_name || ''),
      record: record,
      error: String(record.error || ''),
      steps: record.steps || [],
      logDir: String(record.logDir || '')
    };
  } finally {
    if (releaseXbox) releaseXbox();
  }
}

module.exports = { run: run, NATIVE_ENGINE_REPO: NATIVE_ENGINE_REPO };
