'use strict';

const fs = require('fs');
const path = require('path');
const probes = require('./jobs/scuwpp-probes');

const DEFAULT_REPO = 'BrookLP-hub/DW1UWPP';
const NATIVE_ENGINE_REPO = 'BrookLP-hub/BrookLP-hub-DW1UWPP-Engine';
const STATE_VERSION = 3;

const PROFILE = {
  familyPrefix: 'BrookLP-hub.DW1UWP',
  msixAsset: 'DW1UWP.msix',
  certAsset: 'DW1UWP-dev.cer',
  markerPrefix: '=== DW1UWP runtime probe end:',
  resultFiles: ['dw1-result.txt', 'dw1-disc-result.json'],
  optionalResultFiles: ['dw1-disc-result.json'],
  successResultFiles: ['dw1-result.txt', 'dw1-disc-result.json'],
  installMaxAttempts: 3,
  installRetryDelayMs: 5000,
  requireInstallSuccess: true,
  logFile: 'dw1.log',
  modeFile: 'dw1-probe-mode.txt',
  defaultMode: 'runtime',
  screenshotPrefix: 'dw1',
  failureMarkers: ['DW1UWP-FATAL'],
  successMarkers: ['DW1UWP-RUNTIME-OK', 'DW1UWP-BOOT-PASS']
};

function log(msg) { console.log(new Date().toISOString(), '[dw1-autoloop]', msg); }

function shaFromTag(tag) {
  const match = /^dw1-([0-9a-f]{7,})$/i.exec(String(tag || ''));
  return match ? match[1].toLowerCase() : '';
}

function selectLatestRelease(releases, tagPrefix) {
  let best = null;
  for (const release of releases || []) {
    if (!release || release.draft) continue;
    const tag = String(release.tag_name || '');
    if (tag.indexOf(String(tagPrefix || '')) !== 0 || !shaFromTag(tag)) continue;
    const publishedAt = release.published_at || release.created_at || '';
    const parsed = Date.parse(publishedAt);
    const publishedMs = Number.isFinite(parsed) ? parsed : 0;
    if (!best || publishedMs > best.publishedMs || (publishedMs === best.publishedMs && tag > best.release.tag_name)) {
      best = { release: release, publishedMs: publishedMs };
    }
  }
  return best ? best.release : null;
}

function findAsset(release, name) {
  const asset = ((release && release.assets) || []).find(function (item) {
    return item && item.name === name;
  });
  if (!asset) throw new Error('Release-Asset fehlt: ' + name);
  return asset;
}

function assetDigest(asset) {
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String((asset && asset.digest) || ''));
  if (!match) throw new Error('SHA-256-Digest fehlt oder ist ungueltig: ' + String((asset && asset.name) || 'unbekannt'));
  return match[1].toLowerCase();
}

function verifiedAsset(release, name) {
  const asset = findAsset(release, name);
  return { asset: name, url: String(asset.url || ''), expectedSha256: assetDigest(asset) };
}

function frameworkFromRelease(release) {
  const candidates = ((release && release.assets) || []).map(function (asset) {
    const match = /^Microsoft\.VCLibs\.140\.00_(\d+\.\d+\.\d+\.\d+)_x64__8wekyb3d8bbwe\.appx$/.exec(String((asset && asset.name) || ''));
    return match ? { asset: asset, version: match[1] } : null;
  }).filter(Boolean).sort(function (a, b) {
    return probes.compareVersions(b.version, a.version);
  });
  if (!candidates.length) throw new Error('Microsoft-VCLibs-Release-Asset fehlt');
  const selected = candidates[0];
  return {
    asset: selected.asset.name,
    url: String(selected.asset.url || ''),
    familyPrefix: 'Microsoft.VCLibs.140.00',
    minVersion: selected.version,
    expectedSha256: assetDigest(selected.asset)
  };
}

function probeFromRelease(release, state) {
  const settings = state || {};
  return {
    tag: String((release && release.tag_name) || ''),
    familyPrefix: PROFILE.familyPrefix,
    runSeconds: Number(settings.runSeconds || 90),
    screenshotsAtSeconds: settings.screenshotsAtSeconds || [20, 60],
    failurePollSeconds: 2,
    markerPrefix: PROFILE.markerPrefix,
    resultFiles: PROFILE.resultFiles.slice(),
    optionalResultFiles: PROFILE.optionalResultFiles.slice(),
    successResultFiles: PROFILE.successResultFiles.slice(),
    installMaxAttempts: PROFILE.installMaxAttempts,
    installRetryDelayMs: PROFILE.installRetryDelayMs,
    requireInstallSuccess: PROFILE.requireInstallSuccess,
    logFile: PROFILE.logFile,
    modeFile: PROFILE.modeFile,
    defaultMode: PROFILE.defaultMode,
    screenshotPrefix: PROFILE.screenshotPrefix,
    failureMarkers: PROFILE.failureMarkers.slice(),
    successMarkers: PROFILE.successMarkers.slice(),
    saveRoot: settings.saveRoot || '/storage/emulated/0/XboxLogs/dw1',
    installFramework: false,
    framework: frameworkFromRelease(release),
    msix: verifiedAsset(release, PROFILE.msixAsset),
    cert: verifiedAsset(release, PROFILE.certAsset)
  };
}

function nextPollDelay(state, result) {
  if (result && result.skipped && result.busy) return 15000;
  const pollMinutes = Math.max(1, Number(state && state.pollMinutes) || 1);
  if (result && result.releaseQueryFailure) {
    const retries = Math.max(1, Number(state && state.retries) || 1);
    return Math.min(15, pollMinutes * Math.pow(2, retries - 1)) * 60000;
  }
  return pollMinutes * 60000;
}

function tokenForRepo(repo, token) {
  return repo === NATIVE_ENGINE_REPO ? String(token || '') : '';
}

function redactedDiagnostic(value) {
  return String(value || '')
    .replace(/github_pat_[A-Za-z0-9_]+/g, '<redacted>')
    .replace(/gh[pousr]_[A-Za-z0-9_]+/g, '<redacted>')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer <redacted>')
    .replace(/([?&](?:access_token|token|password)=)[^&\s]+/gi, '$1<redacted>')
    .replace(/("(?:access_token|token|password)"\s*:\s*")[^"]+"/gi, '$1<redacted>"')
    .slice(0, 500);
}

async function releaseError(response, token) {
  const header = function (name) {
    if (!response.headers || typeof response.headers.get !== 'function') return null;
    return response.headers.get(name);
  };
  let body = '';
  try {
    if (typeof response.text === 'function') body = await response.text();
  } catch (e) {
    body = '<unreadable>';
  }
  const remaining = header('x-ratelimit-remaining');
  const reset = header('x-ratelimit-reset');
  const requestId = header('x-github-request-id');
  return new Error('GitHub-Releases HTTP ' + response.status +
    ' auth=' + (token ? 'token' : 'anonymous') +
    ' rateLimitRemaining=' + (remaining === null ? 'unknown' : remaining) +
    ' rateLimitReset=' + (reset === null ? 'unknown' : reset) +
    ' requestId=' + redactedDiagnostic(requestId || 'unknown') +
    ' body=' + redactedDiagnostic(body));
}

async function latestRelease(repo, tagPrefix, token) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || ''))) throw new Error('Ungueltiges Repo: ' + repo);
  const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'sc-console-dw1-autoloop' };
  if (token) headers.Authorization = 'Bearer ' + String(token);
  const response = await fetch('https://api.github.com/repos/' + String(repo).split('/').map(encodeURIComponent).join('/') + '/releases?per_page=30', {
    headers: headers
  });
  if (!response.ok) throw await releaseError(response, token);
  const selected = selectLatestRelease(await response.json(), tagPrefix);
  if (selected) log('Release ausgewaehlt: ' + selected.tag_name);
  return selected;
}

module.exports = function createDw1Autoloop(ctx) {
  const persistDir = ctx.persistDir || __dirname;
  const statePath = path.join(persistDir, 'dw1-autoloop.json');
  const latestReleaseFn = ctx.latestRelease || function (repo, tagPrefix) {
    return latestRelease(repo, tagPrefix, tokenForRepo(repo, ctx.githubToken));
  };
  const runProbeFn = ctx.runProbe || probes.runProbe;
  const defaults = {
    enabled: true,
    repo: DEFAULT_REPO,
    tagPrefix: 'dw1-',
    stateVersion: STATE_VERSION,
    runSeconds: 90,
    screenshotsAtSeconds: [20, 60],
    pollMinutes: 1,
    saveRoot: '/storage/emulated/0/XboxLogs/dw1',
    completedTag: '',
    lastFailedTag: '',
    exclusive: false,
    maxRetries: 3,
    retries: 0
  };

  function readState() {
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch (e) {}
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    const state = Object.assign({}, defaults, saved);
    if (Number(saved.stateVersion || 1) < STATE_VERSION && state.repo === NATIVE_ENGINE_REPO) {
      state.repo = DEFAULT_REPO;
      state.completedTag = '';
      state.lastFailedTag = '';
      state.retries = 0;
      state.runSeconds = 90;
    }
    state.stateVersion = STATE_VERSION;
    return state;
  }

  function writeState(state) {
    try {
      state.stateVersion = STATE_VERSION;
      fs.mkdirSync(persistDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
    } catch (e) {
      log('Status schreiben fehlgeschlagen: ' + String((e && e.message) || e));
    }
  }

  function recordFailure(state, tag) {
    const failureTag = String(tag || '(release-query)');
    if (state.lastFailedTag !== failureTag) {
      state.lastFailedTag = failureTag;
      state.retries = 0;
    }
    state.retries = (state.retries || 0) + 1;
    return state.retries;
  }

  function notify(text) {
    const cfg = ctx.botCfg || {};
    if (!cfg.token || !cfg.chatId) {
      log('(kein Telegram) ' + text.replace(/\n/g, ' | '));
      return Promise.resolve();
    }
    return fetch('https://api.telegram.org/bot' + cfg.token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.chatId, text: text })
    }).then(function () {
      log('Telegram-Kurzfassung gesendet.');
    }).catch(function (error) {
      log('Telegram fehlgeschlagen: ' + String((error && error.message) || error));
    });
  }

  let running = false;
  let pollTimer = null;

  async function runRound(reason) {
    if (running) return { ok: false, error: 'Es laeuft bereits eine DW1-Runde' };
    if (!ctx.acquireXboxLock && ctx.isXboxBusy && ctx.isXboxBusy()) {
      return { ok: true, skipped: true, busy: true, lines: ['Xbox wird von einem anderen Autoloop verwendet.'] };
    }
    running = true;
    let releaseXbox = null;
    let activeTag = '';
    let activeStage = 'startup';
    const state = readState();
    const lines = ['DW1-Runde ' + String(reason || 'auto') + ':'];
    try {
      if (ctx.acquireXboxLock) releaseXbox = await ctx.acquireXboxLock('dw1-auto');
      if (!state.enabled) throw new Error('DW1-Autoloop ist deaktiviert');
      activeStage = 'release-query';
      const release = await latestReleaseFn(state.repo, state.tagPrefix);
      if (!release) throw new Error('Kein ' + state.tagPrefix + 'Release gefunden');
      const tag = String(release.tag_name || '');
      activeTag = tag;
      activeStage = 'probe';
      lines.push('Release: ' + tag);
      if (state.lastFailedTag !== tag) {
        state.lastFailedTag = tag;
        state.retries = 0;
      }
      if (state.retries >= Number(state.maxRetries || 3) && reason !== 'manuell') {
        const message = tag + ' pausiert nach ' + state.retries + ' Fehlversuchen; ein neuer Tag reaktiviert automatisch.';
        log(message);
        lines.push(message);
        writeState(state);
        return { ok: true, skipped: true, tag: tag, lines: lines };
      }
      if (state.completedTag === tag && reason !== 'manuell') {
        const message = tag + ' bereits abgeschlossen - kein Redeploy.';
        log(message);
        lines.push(message);
        return { ok: true, skipped: true, tag: tag, lines: lines };
      }
      const probe = probeFromRelease(release, state);
      const record = await runProbeFn(ctx, state.repo, probe);
      state.lastRun = {
        at: new Date().toISOString(),
        tag: tag,
        ok: Boolean(record.ok),
        error: record.error || '',
        logDir: record.logDir || '',
        markers: record.markers || [],
        terminalFailure: record.terminalFailure || null,
        terminalSuccess: record.terminalSuccess || null,
        probeMode: record.probeMode || 'runtime',
        screenshots: record.screenshots || [],
        steps: record.steps || [],
        resultFiles: record.resultFiles || {},
        msixSha256: record.msixSha256 || '',
        certSha256: record.certSha256 || ''
      };
      if (record.ok) {
        state.completedTag = tag;
        state.retries = 0;
      } else {
        recordFailure(state, tag);
      }
      lines.push.apply(lines, record.steps || []);
      lines.push.apply(lines, record.markers || []);
      if (record.logDir) lines.push('Logs: ' + record.logDir);
      if (!record.ok) {
        lines.push('FEHLER: ' + String(record.error || 'unbekannt'));
        if (state.retries >= Number(state.maxRetries || 3)) {
          lines.push('Tag pausiert nach ' + state.retries + ' Fehlversuchen; ein neuer Tag reaktiviert automatisch.');
        }
      }
      writeState(state);
      return { ok: Boolean(record.ok), tag: tag, record: record, lines: lines, summary: lines.join('\n') };
    } catch (error) {
      const message = String((error && error.message) || error);
      recordFailure(state, activeTag);
      state.lastRun = { at: new Date().toISOString(), tag: activeTag, ok: false, error: message };
      lines.push('FEHLER: ' + message);
      if (state.retries >= Number(state.maxRetries || 3)) {
        lines.push('Tag pausiert nach ' + state.retries + ' Fehlversuchen; ein neuer Tag reaktiviert automatisch.');
      }
      writeState(state);
      return { ok: false, error: message, releaseQueryFailure: activeStage === 'release-query', lines: lines, summary: lines.join('\n') };
    } finally {
      if (releaseXbox) releaseXbox();
      running = false;
    }
  }

  async function notifyRound(reason, result) {
    if (reason === 'auto' && result && result.releaseQueryFailure && Number(readState().retries || 0) > 1) return;
    const text = (result && result.summary) || (result && result.lines ? result.lines.join('\n') : '') || String((result && result.error) || 'unbekannt');
    await notify(text);
  }

  function schedulePoll(delayMs) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async function () {
      const state = readState();
      let result = null;
      if (state.enabled && !running) {
        result = await runRound('auto');
        if (!result.skipped) await notifyRound('auto', result);
      }
      schedulePoll(nextPollDelay(readState(), result));
    }, Math.max(0, Number(delayMs) || 0));
    if (pollTimer.unref) pollTimer.unref();
  }

  const api = {
    runRound: runRound,
    runAndNotify: async function (reason) {
      const result = await runRound(reason || 'manuell');
      await notifyRound(reason || 'manuell', result);
      return result;
    },
    status: function () {
      const state = readState();
      return {
        enabled: state.enabled,
        repo: state.repo,
        tagPrefix: state.tagPrefix,
        runSeconds: state.runSeconds,
        screenshotsAtSeconds: state.screenshotsAtSeconds,
        pollMinutes: state.pollMinutes,
        saveRoot: state.saveRoot,
        completedTag: state.completedTag,
        lastFailedTag: state.lastFailedTag,
        exclusive: state.exclusive,
        running: running,
        retries: state.retries || 0,
        lastRun: state.lastRun || null
      };
    },
    setEnabled: function (enabled) {
      const state = readState();
      state.enabled = Boolean(enabled);
      if (state.enabled) state.retries = 0;
      writeState(state);
      schedulePoll(state.enabled ? 1000 : 30000);
      return this.status();
    },
    setSettings: function (patch) {
      const state = readState();
      for (const key of ['repo', 'tagPrefix', 'runSeconds', 'pollMinutes', 'saveRoot', 'screenshotsAtSeconds', 'exclusive']) {
        if (patch && patch[key] !== undefined) state[key] = patch[key];
      }
      writeState(state);
      schedulePoll(1000);
      return this.status();
    },
    stop: function () {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
  schedulePoll(ctx.initialPollDelayMs === undefined ? 30000 : ctx.initialPollDelayMs);
  return api;
};

module.exports.PROFILE = PROFILE;
module.exports.shaFromTag = shaFromTag;
module.exports.selectLatestRelease = selectLatestRelease;
module.exports.assetDigest = assetDigest;
module.exports.probeFromRelease = probeFromRelease;
module.exports.latestRelease = latestRelease;
module.exports.tokenForRepo = tokenForRepo;
module.exports.nextPollDelay = nextPollDelay;
