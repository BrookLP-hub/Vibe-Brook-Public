'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

function log(msg) { console.log(new Date().toISOString(), '[scuwpp-probes]', msg); }
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function packageVersion(app) {
  return (String((app && app.fullName) || '').match(/_(\d+\.\d+\.\d+\.\d+)_x64__/) || [])[1] || '';
}

function selectPackage(apps, prefix) {
  let best = null;
  const expected = String(prefix || '');
  if (!expected) return null;
  for (const app of (apps || [])) {
    if (!app) continue;
    const fullName = String(app.fullName || '');
    const familyName = String(app.familyName || '');
    if (fullName.indexOf(expected + '_') !== 0 && familyName.indexOf(expected + '_') !== 0) continue;
    if (!best || compareVersions(packageVersion(app), packageVersion(best)) > 0) best = app;
  }
  return best;
}

function appId(app, family) {
  const rid = String((app && app.rid) || 'App');
  return rid.indexOf('!') >= 0 ? rid : String(family || '') + '!' + rid;
}

function releaseUrl(repo, tag, asset) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || ''))) throw new Error('Ungueltiges Repo: ' + repo);
  if (!/^(?:spike[0-9]+|dw1)-[0-9a-f]{7,}$/i.test(String(tag || ''))) throw new Error('Ungueltiger Release-Tag: ' + tag);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(asset || ''))) throw new Error('Ungueltiger Asset-Name: ' + asset);
  return 'https://github.com/' + String(repo).split('/').map(encodeURIComponent).join('/') +
    '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(asset);
}

function assetUrl(repo, tag, asset) {
  const candidate = String((asset && asset.url) || '');
  if (candidate) {
    let parsed;
    try { parsed = new URL(candidate); } catch (e) { throw new Error('Ungueltige Asset-URL'); }
    if (parsed.protocol === 'https:' && parsed.hostname === 'api.github.com' &&
        /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/assets\/\d+$/.test(parsed.pathname)) {
      return candidate;
    }
    throw new Error('Ungueltige Asset-URL: ' + candidate);
  }
  return releaseUrl(repo, tag, String((asset && asset.asset) || ''));
}

function downloadFile(url, dest, redirects, token) {
  const count = redirects || 0;
  return new Promise(function (resolve, reject) {
    let parsed;
    try { parsed = new URL(url); } catch (e) { reject(e); return; }
    if (parsed.protocol !== 'https:') {
      reject(new Error('Nur HTTPS-Downloads sind erlaubt: ' + url));
      return;
    }
    const headers = { 'User-Agent': 'sc-console-scuwpp-probes' };
    if (token && (parsed.hostname === 'github.com' || parsed.hostname === 'api.github.com')) {
      headers.Authorization = 'Bearer ' + String(token);
    }
    if (parsed.hostname === 'api.github.com') headers.Accept = 'application/octet-stream';
    const req = https.get(parsed, { headers: headers }, function (res) {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (count >= 5) {
          reject(new Error('Zu viele Download-Redirects: ' + url));
          return;
        }
        let next;
        try { next = new URL(res.headers.location, parsed).toString(); } catch (e) { reject(e); return; }
        downloadFile(next, dest, count + 1, token).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        let data = '';
        res.on('data', function (chunk) { data += chunk; });
        res.on('end', function () { reject(new Error('Download HTTP ' + status + ': ' + data.slice(0, 160))); });
        return;
      }
      const ws = fs.createWriteStream(dest, { flags: 'wx' });
      res.on('error', function (e) { ws.destroy(); reject(e); });
      ws.on('error', reject);
      ws.on('finish', function () { resolve(dest); });
      res.pipe(ws);
    });
    req.on('error', reject);
    req.setTimeout(300000, function () { req.destroy(new Error('Download-Timeout: ' + url)); });
  });
}

async function downloadVerified(url, dest, expectedSha256, download) {
  const expected = String(expectedSha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('expectedSha256 fehlt oder ist ungueltig: ' + url);
  await download(url, dest);
  const actual = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
  if (actual !== expected) {
    fs.rmSync(dest, { force: true });
    throw new Error('HASH-STIMMT-NICHT: ' + actual + ' != ' + expected + ' fuer ' + path.basename(dest));
  }
  return actual;
}

async function listApps(ctx) {
  const res = await ctx.xboxApi.listApps(ctx.xboxCfg || {});
  return (res && res.apps) || [];
}

function isPackagesInUse(result) {
  return /0x80073D02|-2147009278/i.test(String((result && result.message) || ''));
}

async function installWithRetry(ctx, probe, record, filePaths, label) {
  const maxAttempts = probe.installMaxAttempts === undefined ? 1 : Number(probe.installMaxAttempts);
  const retryDelayMs = probe.installRetryDelayMs === undefined ? 5000 : Number(probe.installRetryDelayMs);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) throw new Error('installMaxAttempts ungueltig');
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 30000) throw new Error('installRetryDelayMs ungueltig');
  const sleepFn = ctx.sleep || sleep;
  let result = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    result = await ctx.xboxApi.installAppx(ctx.xboxCfg || {}, filePaths);
    if (!isPackagesInUse(result) || attempt === maxAttempts) return result;
    record.steps.push(label + ': 0x80073D02 bei Versuch ' + attempt + '/' + maxAttempts + '; Retry nach ' + retryDelayMs + ' ms');
    try {
      const apps = await listApps(ctx);
      const target = selectPackage(apps, probe.familyPrefix);
      if (target && target.fullName) await ctx.xboxApi.killApp(ctx.xboxCfg || {}, target.fullName);
    } catch (e) {
      record.steps.push(label + ': Ziel-App-Stopp vor Retry fehlgeschlagen: ' + String((e && e.message) || e));
    }
    await sleepFn(retryDelayMs);
  }
  return result;
}

const TERMINAL_FAILURE_MARKERS = [
  'SCUWPP-RENDER-FAIL',
  'SCUWPP-ENGINE-SDL-FAIL',
  'SCUWPP-ENGINE-FAIL',
  'SCUWPP-BOOT-FAIL',
  'SCUWPP-SDL-HOST-FAIL',
  'SCUWPP-SDL-JAVA-FAIL',
  'SCUWPP-AUDIO-FAIL'
];

const TERMINAL_SUCCESS_MARKERS = [
  'SCUWPP-BOOT-PASS'
];

function findTerminalFailure(text, markers) {
  const expected = Array.isArray(markers) && markers.length ? markers : TERMINAL_FAILURE_MARKERS;
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (expected.some(function (marker) { return line.indexOf(String(marker)) >= 0; })) {
      return line.trim().slice(0, 1200);
    }
  }
  return '';
}

function findTerminalSuccess(text, markers) {
  const expected = Array.isArray(markers) && markers.length ? markers : TERMINAL_SUCCESS_MARKERS;
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (expected.some(function (marker) { return line.indexOf(String(marker)) >= 0; })) {
      return line.trim().slice(0, 1200);
    }
  }
  return '';
}

async function pollTerminalFailure(ctx, probe, record) {
  if (typeof ctx.xboxApi.readFile !== 'function') return null;
  const files = Array.isArray(probe.failureFiles) && probe.failureFiles.length ? probe.failureFiles : (probe.resultFiles || []).slice(0, 1);
  for (const name of files) {
    try {
      const result = await ctx.xboxApi.readFile(ctx.xboxCfg || {}, 'LocalAppData', record.pfn, '', name);
      const content = String((result && result.content) || '');
      const failure = findTerminalFailure(content, probe.failureMarkers);
      if (failure) return { file: name, line: failure, success: false };
      const success = findTerminalSuccess(content, probe.successMarkers);
      if (success) return { file: name, line: success, success: true };
    } catch (e) {}
  }
  return null;
}

async function readProbeMode(ctx, probe, record) {
  if (record === undefined) {
    record = probe;
    probe = {};
  }
  const defaultMode = String((probe && probe.defaultMode) || 'render');
  const modeFile = String((probe && probe.modeFile) || 'scuwpp-probe-mode.txt');
  if (probe && probe.forcedMode) return String(probe.forcedMode).trim().toLowerCase();
  if (typeof ctx.xboxApi.readFile !== 'function') return defaultMode;
  try {
    const result = await ctx.xboxApi.readFile(ctx.xboxCfg || {}, 'LocalAppData', record.pfn, '', modeFile);
    return String((result && result.content) || defaultMode).trim().toLowerCase() || defaultMode;
  } catch (e) {
    const message = String((e && e.message) || e);
    if (/HTTP 404|not found|nicht gefunden/i.test(message)) return defaultMode;
    throw new Error('Probe-Modus nicht lesbar: ' + message);
  }
}

function probeTiming(probe, mode) {
  const boot = String(mode || 'render') === 'boot';
  const runSeconds = boot ? Math.max(900, Number(probe.runSeconds || 30)) : Number(probe.runSeconds || 30);
  const maximum = boot ? 900 : 300;
  if (!Number.isFinite(runSeconds) || runSeconds <= 0 || runSeconds > maximum) throw new Error('runSeconds ungueltig');
  const configured = (probe.screenshotsAtSeconds || []).map(Number);
  const shots = Array.from(new Set(boot ? configured.concat([20, 60, 180, 600, 840]) : configured)).sort(function (a, b) { return a - b; });
  let previousShot = 0;
  for (const at of shots) {
    if (!Number.isFinite(at) || at <= previousShot || at > runSeconds) throw new Error('Screenshot-Zeitpunkt ungueltig: ' + at);
    previousShot = at;
  }
  return { mode: boot ? 'boot' : String(mode || 'render'), runSeconds: runSeconds, shots: shots };
}

async function captureScreenshot(ctx, probe, record, at) {
  const prefix = String(probe.screenshotPrefix || 'scuwpp').replace(/[^A-Za-z0-9._-]/g, '');
  const shot = path.join(record.saveRoot, prefix + '-' + probe.tag + '-' + Date.now() + '.png');
  try {
    await ctx.xboxApi.screenshot(ctx.xboxCfg || {}, shot);
    record.screenshots.push(shot);
  } catch (e) {
    const error = String((e && e.message) || e);
    record.screenshotErrors.push({ at: at, path: shot, error: error });
    record.steps.push('Screenshot bei ' + at + 's fehlgeschlagen: ' + error);
    log(probe.tag + ': Screenshot bei ' + at + 's fehlgeschlagen: ' + error);
  }
}

async function clearPreviousResults(ctx, probe, record) {
  if (typeof ctx.xboxApi.deleteFile !== 'function') return;
  let deleted = 0;
  for (const name of probe.resultFiles || []) {
    try {
      await ctx.xboxApi.deleteFile(ctx.xboxCfg || {}, 'LocalAppData', record.pfn, '', name);
      deleted += 1;
    } catch (e) {
      const message = String((e && e.message) || e);
      if (!/HTTP 404|not found|nicht gefunden/i.test(message)) {
        throw new Error('Alte Ergebnisdatei nicht entfernbar: ' + name + ': ' + message);
      }
    }
  }
  if (deleted) record.steps.push('Alte Probe-Ergebnisdateien entfernt: ' + deleted);
}

function missingResultFiles(probe, record, success) {
  const optional = new Set(probe.optionalResultFiles || []);
  const successFiles = new Set(probe.successResultFiles || probe.resultFiles || []);
  return Object.keys(record.resultFiles || {}).filter(function (name) {
    if (!record.resultFiles[name] || !record.resultFiles[name].error) return false;
    return success ? successFiles.has(name) : !optional.has(name);
  });
}

async function stopAndPull(ctx, probe, record) {
  const sleepFn = ctx.sleep || sleep;
  try { await ctx.xboxApi.killApp(ctx.xboxCfg || {}, record.pfn); } catch (e) {}
  await sleepFn(5000);
  const pulled = await ctx.xboxApi.pullLogs(ctx.xboxCfg || {}, record.pfn, record.saveRoot);
  if (!pulled || !pulled.dir) throw new Error('Log-Pull ohne Zielverzeichnis');
  record.logDir = pulled.dir;
  record.logMessage = pulled.message || '';
  record.resultFiles = {};
  for (const name of (probe.resultFiles || [])) {
    const local = path.join(pulled.dir, name);
    try {
      await ctx.xboxApi.readFileFull(ctx.xboxCfg || {}, 'LocalAppData', record.pfn, '', name, local);
      const content = fs.readFileSync(local, 'utf8');
      record.resultFiles[name] = { path: local, content: content.slice(-8000), truncated: content.length > 8000 };
    } catch (e) {
      record.resultFiles[name] = { error: String((e && e.message) || e) };
    }
  }
  const logName = String(probe.logFile || 'scuwpp.log');
  const logFile = (pulled.files || []).find(function (f) { return f && f.ok && String(f.name || '').toLowerCase().indexOf(logName.toLowerCase()) >= 0; });
  const logPath = logFile && logFile.local ? logFile.local : path.join(pulled.dir, logName);
  const text = fs.readFileSync(logPath, 'utf8');
  const finalMarkers = text.split(/\r?\n/).filter(function (line) {
    return line.indexOf(String(probe.markerPrefix || '=== SCUWPP Spike')) >= 0;
  }).slice(-20);
  record.markers = Array.from(new Set((record.markers || []).concat(finalMarkers))).slice(-20);
  const missing = missingResultFiles(probe, record, Boolean(record.terminalSuccess));
  if (missing.length) throw new Error('Resultdateien fehlen: ' + missing.join(', '));
  if (!finalMarkers.length && !record.terminalFailure && !record.terminalSuccess) throw new Error('Finaler Probe-Marker fehlt: ' + probe.markerPrefix);
}

async function runProbe(ctx, repo, probe) {
  const record = { tag: probe.tag, ok: false, screenshots: [], screenshotErrors: [], steps: [] };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-probe-'));
  const download = ctx.downloadFile || function (url, dest) {
    return downloadFile(url, dest, 0, ctx.githubToken || '');
  };
  const sleepFn = ctx.sleep || sleep;
  record.saveRoot = probe.saveRoot || '/storage/emulated/0/XboxLogs';
  try {
    if (!probe.familyPrefix || !probe.msix || !probe.cert) throw new Error('familyPrefix, msix und cert sind erforderlich');
    const configuredRunSeconds = Number(probe.runSeconds || 30);
    if (!Number.isFinite(configuredRunSeconds) || configuredRunSeconds <= 0) throw new Error('runSeconds ungueltig');
    let apps = await listApps(ctx);
    const existing = selectPackage(apps, probe.familyPrefix);
    if (existing && existing.fullName) {
      try { await ctx.xboxApi.killApp(ctx.xboxCfg || {}, existing.fullName); } catch (e) {}
      await sleepFn(3000);
    }

    if (probe.framework && probe.installFramework === false) {
      const installed = selectPackage(apps, probe.framework.familyPrefix);
      record.framework = {
        skipped: true,
        reason: 'ALREADY_PROVISIONED',
        pfn: installed && installed.fullName,
        version: installed && packageVersion(installed)
      };
      record.steps.push('Framework-Installation übersprungen: Xbox-Runtime bereits provisioniert');
    } else if (probe.framework) {
      const framework = probe.framework;
      const installed = selectPackage(apps, framework.familyPrefix);
      if (installed && compareVersions(packageVersion(installed), framework.minVersion) >= 0) {
        record.framework = { skipped: true, pfn: installed.fullName, version: packageVersion(installed) };
      } else {
        const frameworkPath = path.join(tmp, framework.asset);
        const sha = await downloadVerified(assetUrl(repo, probe.tag, framework), frameworkPath, framework.expectedSha256, download);
        const inst = await installWithRetry(ctx, probe, record, [frameworkPath], 'Framework');
        const message = String((inst && inst.message) || 'unbekannt');
        if (inst && inst.ok === true) {
          record.framework = { ok: true, sha256: sha, install: inst };
          record.steps.push('Framework installiert');
        } else if (isPackagesInUse(inst)) {
          let currentApps = [];
          let current = null;
          if (probe.requireInstallSuccess) {
            try { currentApps = await listApps(ctx); } catch (e) {}
            current = selectPackage(currentApps, framework.familyPrefix);
          }
          if (!probe.requireInstallSuccess || (current && compareVersions(packageVersion(current), framework.minVersion) >= 0)) {
            record.framework = {
              skipped: true,
              reason: 'ERROR_PACKAGES_IN_USE',
              sha256: sha,
              install: inst,
              pfn: current && current.fullName,
              version: current && packageVersion(current)
            };
            record.steps.push(probe.requireInstallSuccess ?
              'Framework in Benutzung; ausreichend neues Framework als vorhanden bestätigt' :
              'Framework in Benutzung; Redeploy als vorhanden übersprungen');
          } else {
            record.framework = { ok: false, sha256: sha, install: inst };
            throw new Error('Framework-Installation nach begrenztem Retry fehlgeschlagen: ' + message);
          }
        } else {
          let currentApps = [];
          try { currentApps = await listApps(ctx); } catch (e) {}
          const current = selectPackage(currentApps, framework.familyPrefix);
          if (current && compareVersions(packageVersion(current), framework.minVersion) >= 0) {
            record.framework = { skipped: true, pfn: current.fullName, version: packageVersion(current), install: inst };
            record.steps.push('Framework trotz Installationsmeldung vorhanden');
          } else {
            let running = [];
            try {
              const res = await ctx.xboxApi.runningApps(ctx.xboxCfg || {});
              running = (res && res.apps) || [];
            } catch (e) {
              record.runningAppsError = String((e && e.message) || e);
            }
            record.framework = { ok: false, sha256: sha, install: inst };
            record.runningApps = running;
            const names = running.map(function (app) { return String((app && (app.id || app.name)) || ''); }).filter(Boolean).slice(0, 20).join(', ');
            throw new Error('Framework-Installation fehlgeschlagen: ' + message + (names ? ' Laufende Apps: ' + names : ''));
          }
        }
      }
    }

    const msixPath = path.join(tmp, probe.msix.asset);
    const certPath = path.join(tmp, probe.cert.asset);
    record.msixSha256 = await downloadVerified(assetUrl(repo, probe.tag, probe.msix), msixPath, probe.msix.expectedSha256, download);
    record.certSha256 = await downloadVerified(assetUrl(repo, probe.tag, probe.cert), certPath, probe.cert.expectedSha256, download);
    const inst = await installWithRetry(ctx, probe, record, [msixPath, certPath], 'MSIX');
    record.install = inst;
    if (probe.requireInstallSuccess && (!inst || inst.ok !== true)) {
      throw new Error('MSIX-Installation nach begrenztem Retry fehlgeschlagen; ein eventuell altes Paket wird nicht gestartet: ' + String((inst && inst.message) || 'unbekannt'));
    }
    apps = await listApps(ctx);
    const app = selectPackage(apps, probe.familyPrefix);
    if (!app || !app.fullName) {
      throw new Error('Paket nach Installation nicht gefunden: ' + probe.familyPrefix + '; ' + String((inst && inst.message) || 'unbekannt'));
    }
    record.steps.push(inst && inst.ok === true ? 'MSIX installiert' : 'MSIX trotz Installationsmeldung registriert');
    record.pfn = app.fullName;
    record.family = app.familyName || probe.familyPrefix;
    record.version = packageVersion(app);
    const timing = probeTiming(probe, await readProbeMode(ctx, probe, record));
    record.probeMode = timing.mode;
    const runSeconds = timing.runSeconds;
    const shots = timing.shots;
    record.steps.push('Probe-Modus: ' + timing.mode);
    await clearPreviousResults(ctx, probe, record);
    await ctx.xboxApi.launchApp(ctx.xboxCfg || {}, appId(app, record.family), record.family, record.pfn);
    record.launched = true;
    record.steps.push('App gestartet');

    const failurePollSeconds = Number(probe.failurePollSeconds === undefined ? 2 : probe.failurePollSeconds);
    if (!Number.isFinite(failurePollSeconds) || failurePollSeconds <= 0 || failurePollSeconds > 30) throw new Error('failurePollSeconds ungueltig');
    let elapsed = 0;
    let terminal = null;
    const waitAndPoll = async function (seconds) {
      const target = elapsed + seconds;
      while (elapsed < target && !terminal) {
        const step = Math.min(failurePollSeconds, target - elapsed);
        await sleepFn(step * 1000);
        elapsed += step;
        terminal = await pollTerminalFailure(ctx, probe, record);
      }
    };
    fs.mkdirSync(record.saveRoot, { recursive: true });
    for (const at of shots) {
      await waitAndPoll(at - elapsed);
      if (terminal) break;
      await captureScreenshot(ctx, probe, record, at);
    }
    if (!terminal && elapsed < runSeconds) await waitAndPoll(runSeconds - elapsed);
    if (terminal) {
      record.markers = [terminal.line];
      if (terminal.success) {
        record.terminalSuccess = terminal;
        record.steps.push('Boot-Pass-Marker in ' + terminal.file + ': ' + terminal.line);
        await captureScreenshot(ctx, probe, record, 'boot-pass');
        try {
          await stopAndPull(ctx, probe, record);
          record.ok = true;
          record.steps.push('Logs und Resultdateien gesichert');
        } catch (e) {
          record.error = 'Log-Pull nach Boot-Pass fehlgeschlagen: ' + String((e && e.message) || e);
        }
        return record;
      }
      record.terminalFailure = terminal;
      record.error = 'Probe vorzeitig beendet in ' + terminal.file + ': ' + terminal.line;
      record.steps.push(record.error);
      try {
        await stopAndPull(ctx, probe, record);
      } catch (e) {
        record.logError = String((e && e.message) || e);
        record.error += '; Log-Pull: ' + record.logError;
      }
      return record;
    }
    await stopAndPull(ctx, probe, record);
    const missingSuccess = missingResultFiles(probe, record, true);
    if (missingSuccess.length) throw new Error('Resultdateien fehlen: ' + missingSuccess.join(', '));
    record.ok = true;
    record.steps.push('Logs und Resultdateien gesichert');
  } catch (e) {
    record.error = String((e && e.message) || e);
    log(probe.tag + ': ' + record.error);
  } finally {
    if (record.launched && record.pfn && !record.logDir) {
      try { await stopAndPull(ctx, probe, record); } catch (e) { record.logError = String((e && e.message) || e); }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return record;
}

async function run(ctx, job, out) {
  const result = { ok: false, probes: [] };
  const persistDir = ctx.persistDir || __dirname;
  const id = String(job.id || '');
  const completedPath = path.join(persistDir, 'scuwpp-probes-completed.json');
  if (id && fs.existsSync(completedPath)) {
    try {
      const completed = JSON.parse(fs.readFileSync(completedPath, 'utf8'));
      if (completed.id === id) {
        result.ok = true;
        result.skipped = true;
        result.probes = completed.probes || [];
        out.steps.push('Probe-Auftrag ' + id + ' bereits abgeschlossen');
        return result;
      }
    } catch (e) {
      log('Completed-Marker unlesbar: ' + String((e && e.message) || e));
    }
  }
  if (!Array.isArray(job.probes) || !job.probes.length) throw new Error('probes fehlt oder ist leer');
  const releaseXbox = ctx.acquireXboxLock ? await ctx.acquireXboxLock('scuwpp-probes') : null;
  try {
    for (const probe of job.probes) {
      const record = await runProbe(ctx, job.repo, probe);
      result.probes.push(record);
      out.steps.push(probe.tag + ': ' + (record.ok ? 'Automatischer Lauf abgeschlossen' : 'FEHLER: ' + record.error));
    }
    result.ok = result.probes.every(function (probe) { return probe.ok; });
    if (!result.ok) {
      result.error = result.probes.filter(function (probe) { return !probe.ok; }).map(function (probe) {
        return probe.tag + ': ' + (probe.error || 'unbekannt');
      }).join(' | ');
    }
    result.finished = new Date().toISOString();
    if (result.ok && id) {
      fs.mkdirSync(persistDir, { recursive: true });
      fs.writeFileSync(completedPath, JSON.stringify({ id: id, finished: result.finished, probes: result.probes }, null, 2));
    }
    return result;
  } finally {
    if (releaseXbox) releaseXbox();
  }
}

module.exports = {
  run: run,
  runProbe: runProbe,
  selectPackage: selectPackage,
  isPackagesInUse: isPackagesInUse,
  installWithRetry: installWithRetry,
  missingResultFiles: missingResultFiles,
  compareVersions: compareVersions,
  packageVersion: packageVersion,
  releaseUrl: releaseUrl,
  assetUrl: assetUrl,
  downloadFile: downloadFile,
  downloadVerified: downloadVerified,
  findTerminalFailure: findTerminalFailure,
  findTerminalSuccess: findTerminalSuccess,
  pollTerminalFailure: pollTerminalFailure,
  readProbeMode: readProbeMode,
  probeTiming: probeTiming,
  clearPreviousResults: clearPreviousResults,
  TERMINAL_FAILURE_MARKERS: TERMINAL_FAILURE_MARKERS,
  TERMINAL_SUCCESS_MARKERS: TERMINAL_SUCCESS_MARKERS
};
