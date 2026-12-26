'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const runOutcome = require('../run-outcome.js');

function log(msg) { console.log(new Date().toISOString(), '[raw-boot]', msg); }
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

function discPath(sourceRoot, disc) {
  return path.join(sourceRoot, 'Legend of Dragoon, The (USA) (Disc ' + disc + ')');
}

function isExtractorMetadata(name) {
  return name === 'report.json' || /-resume\.log$/i.test(name) || /^\.lod-/.test(name);
}

async function planRawFiles(sourceRoot, collectFiles) {
  const selected = new Map();
  for (const disc of [4, 1, 2, 3]) {
    const entries = await collectFiles(discPath(sourceRoot, disc), '');
    for (const entry of entries) {
      const relative = String(entry.name).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!relative || relative.split('/').some(isExtractorMetadata)) continue;
      if (!selected.has(relative)) {
        selected.set(relative, { full: entry.full, name: 'files/' + relative, relative: relative });
      }
    }
  }
  return Array.from(selected.values());
}

function validateRawPlan(entries) {
  const names = new Set(entries.map(function (entry) { return entry.relative; }));
  const missing = [];
  for (const name of ['SCUS_944.91', 'SCUS_945.84', 'SCUS_945.85', 'SCUS_945.86']) {
    if (!names.has(name)) missing.push(name);
  }
  for (const dir of ['SECT/DRGN0.BIN/', 'SECT/DRGN1.BIN/', 'SECT/DRGN21.BIN/', 'SECT/DRGN22.BIN/', 'SECT/DRGN23.BIN/', 'SECT/DRGN24.BIN/']) {
    if (!entries.some(function (entry) { return entry.relative.startsWith(dir); })) missing.push(dir);
  }
  for (let i = 1; i <= 6; i++) {
    const name = 'SECT/DRGN22.BIN/1104/' + i;
    if (!names.has(name)) missing.push(name);
  }
  if (missing.length) throw new Error('Raw-Preflight unvollständig: ' + missing.join(', '));
}

async function loadOrPlan(job, collectFiles) {
  const cachePath = job.planCachePath || '';
  if (cachePath && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      validateRawPlan(cached);
      return { plan: cached, cached: true };
    } catch (e) {}
  }
  const plan = await planRawFiles(job.sourceRoot || '/storage/emulated/0/Roms/TloD unpacked', collectFiles);
  validateRawPlan(plan);
  if (cachePath) {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(plan));
  }
  return { plan: plan, cached: false };
}

async function stopApp(xbox, cfg, pfn, out) {
  try {
    await xbox.killApp(cfg, pfn);
    out.steps.push('app gestoppt');
    return true;
  } catch (e) {
    const message = String((e && e.message) || e);
    if (!/Failed to terminate the application/i.test(message)) throw e;
    out.steps.push('app war bereits gestoppt');
    return false;
  }
}

async function clearDiagnosticLogs(xbox, cfg, pfn, sub) {
  const names = ['debug.log', 'guest-console.log', 'guest-stdout.log', 'guest-stderr.log', 'jvm-exceptions.log', 'jvm-gc.log', 'jvm-info.log', 'jvm-logging.log', 'jvm-warn.log', 'jvm-real.log', 'jvm.log'];
  const results = [];
  for (const name of names) {
    try {
      await xbox.deleteFile(cfg, 'LocalAppData', pfn, sub, name);
      results.push({ name: name, deleted: true });
    } catch (e) {
      results.push({ name: name, deleted: false, error: String((e && e.message) || e) });
    }
  }
  return results;
}

function selectAppForJob(apps, job) {
  const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
  const expected = job.mode === 'sc-release-raw-boot' ? String(job.releaseTag || '').replace(/^v/, '') : '';
  if (job.mode === 'sc-release-raw-boot' && !expected) throw new Error('releaseTag fuer die Paketversionspruefung fehlt');
  const selectLatest = require('../autoloop.js').selectTiramisuApp;
  const matching = (apps || []).filter(function (app) { return app && app.familyName === family; });
  const candidates = matching.length ? matching : (apps || []);
  const exact = expected ? candidates.find(function (app) { return String(app.fullName || '').includes('_' + expected + '_'); }) : null;
  const app = exact || selectLatest(candidates);
  if (!app) throw new Error('Tiramisu-Paket nicht gefunden');
  if (expected && !String(app.fullName || '').includes('_' + expected + '_')) {
    throw new Error('Tiramisu-Paketversion nach Installation: erwartet ' + expected + ', ausgewaehlt ' + app.fullName);
  }
  return app;
}

function updateConfig(text) {
  const lines = String(text || '').split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  let found = false;
  const updated = lines.map(function (line) {
    if (/^(\s*)use_existing_files(?:\s*[=:]\s*|\s+)/.test(line)) {
      found = true;
      return line.replace(/^(.*?)use_existing_files(?:\s*[=:]\s*|\s+).*$/, '$1use_existing_files=true');
    }
    return line;
  });
  if (!found) updated.push('use_existing_files=true');
  return updated.join('\n') + '\n';
}

function tiramisuPoll(hostIp, port, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: hostIp, port: port || 9127, path: '/', method: 'GET', timeout: timeoutMs || 1200 }, function (res) {
      res.resume();
      res.on('end', function () { resolve(true); });
      res.on('error', reject);
    });
    req.on('timeout', function () { req.destroy(new Error('Portal-Timeout')); });
    req.on('error', reject);
    req.end();
  });
}

function tiramisuPost(hostIp, urlPath, port, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: hostIp, port: port || 9127, path: urlPath, method: 'POST', timeout: timeoutMs || 15000 }, function (res) {
      let data = '';
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        if (res.statusCode >= 400) reject(new Error('HTTP ' + res.statusCode + ' ' + data.slice(0, 120)));
        else resolve(data);
      });
    });
    req.on('timeout', function () { req.destroy(new Error('Portal-Timeout')); });
    req.on('error', reject);
    req.end();
  });
}

async function run(ctx, job, out) {
  const xbox = ctx.xboxApi;
  const cfg = ctx.xboxCfg || {};
  const planned = await loadOrPlan(job, xbox.collectFiles);
  const plan = planned.plan;
  out.rawFiles = plan.length;
  out.steps.push((planned.cached ? 'raw preflight cache ok: ' : 'raw preflight ok: ') + plan.length + ' Dateien');
  log((planned.cached ? 'Preflight-Cache ok: ' : 'Preflight ok: ') + plan.length + ' Dateien');

  const jarPath = path.resolve(__dirname, '..', job.jarRelPath);
  const jarBuf = fs.readFileSync(jarPath);
  const jarSha = crypto.createHash('sha256').update(jarBuf).digest('hex');
  out.jarSha256 = jarSha;
  if (jarSha !== String(job.expectedJarSha256 || '').toLowerCase()) {
    throw new Error('HASH-STIMMT-NICHT: ' + jarSha + ' != ' + job.expectedJarSha256);
  }

  const appsResult = await xbox.listApps(cfg);
  const apps = (appsResult && appsResult.apps) || [];
  const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
  const app = selectAppForJob(apps, job);
  const pfn = app.fullName;
  const appFamily = app.familyName || family;
  const rid = app.rid || (appFamily + '!App');
  out.pfn = pfn;

  const game = job.game || 'severedchains';
  const dest = 'games/' + game;
  const overlayDest = 'drive_c/_z_write';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-boot-'));
  try {
    const versionPath = path.join(tmp, 'version');
    fs.writeFileSync(versionPath, '5\n');
    plan.push({ full: versionPath, name: 'files/version', relative: 'version' });

    let configText = '';
    try { configText = await xbox.readFileFull(cfg, 'LocalAppData', pfn, overlayDest, 'config.conf'); }
    catch (e) {
      try { configText = await xbox.readFileFull(cfg, 'LocalAppData', pfn, dest, 'config.conf'); }
      catch (e2) { configText = ''; }
    }
    const configPath = path.join(tmp, 'config.conf');
    fs.writeFileSync(configPath, updateConfig(configText));

    await stopApp(xbox, cfg, pfn, out);
    await sleep(3000);
    if (job.freshLogs) {
      out.freshLogs = await clearDiagnosticLogs(xbox, cfg, pfn, overlayDest);
      out.steps.push('alte Diagnose-Logs entfernt: ' + out.freshLogs.filter(function (entry) { return entry.deleted; }).length + '/' + out.freshLogs.length);
    }

    if (job.token) {
      out.oldOverlayDelete = { skipped: true, reason: 'resume' };
      out.steps.push('altbaum delete bei resume uebersprungen');
    } else {
      const deletion = await xbox.deleteTree(cfg, 'LocalAppData', pfn, overlayDest + '/files');
      out.oldOverlayDelete = deletion;
      if (deletion && Number(deletion.failed) > 0) throw new Error('Alter Overlay-Baum nicht vollständig gelöscht: ' + deletion.failed + ' Fehler');
      out.steps.push('alten Overlay-Baum entfernt');
    }

    const token = job.token || ('raw' + Date.now());
    let pushed;
    if (job.skipRawPush) {
      pushed = { ok: true, skipped: true, chunks: 0, confirmedChunks: 0, assumedChunks: job.assumeConfirmedChunks || [], failedChunks: [], files: plan.length, bytes: 0 };
      out.steps.push('raw upload uebersprungen: vorherige Chunks und Direkt-Repair verwenden');
      log('Raw-Push uebersprungen: ' + JSON.stringify(pushed));
    } else {
      pushed = await xbox.pushEntries(cfg, plan, pfn, overlayDest, {
        token: token,
        markerDir: 'files',
        maxCount: Number(job.maxChunkFiles || 20000),
        maxBytes: Number(job.maxChunkBytes || 268435456),
        markerPolls: Number(job.markerPolls || 24),
        resume: Boolean(job.token),
        assumeConfirmedChunks: job.assumeConfirmedChunks || [],
        splitChunks: job.splitChunks || [],
        subchunkMaxCount: Number(job.subchunkMaxCount || 2000),
        subchunkMaxBytes: Number(job.subchunkMaxBytes || 33554432)
      });
      out.steps.push('raw files gepusht: ' + pushed.confirmedChunks + '/' + pushed.chunks + ' Chunks bestaetigt, fehlend: ' + pushed.failedChunks.join(', '));
      log('Raw-Push abgeschlossen: ' + JSON.stringify(pushed));
    }
    out.rawPush = pushed;

    const requiredListing = await xbox.listFiles(cfg, 'LocalAppData', pfn, overlayDest + '/files/SECT/DRGN22.BIN/1104');
    const requiredItems = Array.isArray(requiredListing) ? requiredListing : ((requiredListing && (requiredListing.items || requiredListing.files || requiredListing.Entries)) || []);
    const requiredNames = new Set(requiredItems.map(function (e) { return String((e && (e.name || e.Name || e.Id)) || ''); }));
    const missing = [];
    for (let i = 1; i <= 6; i++) if (!requiredNames.has(String(i))) missing.push(String(i));
    if (missing.length) throw new Error('Pflichtdateien nach Push fehlen: 1104/' + missing.join(', '));
    out.steps.push('1104/1..6 auf Konsole verifiziert');

    const jarLocal = path.join(tmp, path.basename(jarPath));
    fs.copyFileSync(jarPath, jarLocal);
    await xbox.pushPath(cfg, jarLocal, pfn, dest, false, 'LocalAppData');
    const scgame = require(path.join(__dirname, '..', 'scgame.js'));
    const exePath = path.join(tmp, 'tiramisu_exe.txt');
    const argsPath = path.join(tmp, 'tiramisu_args.txt');
    const launchDir = path.join(tmp, scgame.launchDir);
    fs.mkdirSync(launchDir, { recursive: true });
    fs.writeFileSync(exePath, scgame.exe);
    fs.writeFileSync(argsPath, scgame.buildArgs('full', job.extraJvmArgs));
    fs.writeFileSync(path.join(launchDir, scgame.launchName), scgame.launchContent);
    await xbox.pushPath(cfg, exePath, pfn, dest, false, 'LocalAppData');
    await xbox.pushPath(cfg, argsPath, pfn, dest, false, 'LocalAppData');
    await xbox.pushPath(cfg, launchDir, pfn, dest, false, 'LocalAppData');
    await xbox.pushPath(cfg, configPath, pfn, overlayDest, false, 'LocalAppData');
    await xbox.pushPath(cfg, path.join(__dirname, '..', 'log4j2.xml'), pfn, overlayDest, false, 'LocalAppData');
    out.steps.push('jar, startdateien, log4j2 und use_existing_files=true gepusht');

    await xbox.launchApp(cfg, rid, appFamily, pfn);
    out.steps.push('app gestartet');
    const hostIp = String(cfg.host || '').split(':')[0];
    if (!hostIp) throw new Error('Xbox nicht konfiguriert');
    let gameStart = '';
    for (let attempt = 1; attempt <= 4 && gameStart !== 'ok'; attempt++) {
      try {
        if (attempt > 1) await xbox.launchApp(cfg, rid, appFamily, pfn);
        let portalUp = false;
        for (let poll = 0; poll < 25 && !portalUp; poll++) {
          if (poll > 0) await sleep(1000);
          try { await tiramisuPoll(hostIp); portalUp = true; } catch (e) {}
        }
        if (!portalUp) throw new Error('Portal 9127 antwortet nicht');
        await tiramisuPost(hostIp, '/launch/' + encodeURIComponent(game));
        gameStart = 'ok';
      } catch (e) {
        gameStart = 'fehlgeschlagen: ' + String((e && e.message) || e);
        if (/^HTTP /.test(String((e && e.message) || e))) break;
      }
    }
    out.gameStart = gameStart;
    out.steps.push('spielstart: ' + gameStart);
    log('Spielstart: ' + gameStart);

    await sleep(gameStart === 'ok' ? Number(job.waitMs || 90000) : 15000);
    try {
      const shotDir = job.saveRoot || '/storage/emulated/0/XboxLogs';
      fs.mkdirSync(shotDir, { recursive: true });
      const persistentShot = path.join(shotDir, 'raw-boot-' + Date.now() + '.png');
      await xbox.screenshot(cfg, persistentShot);
      out.screenshot = persistentShot;
    } catch (e) { out.steps.push('screenshot fehlgeschlagen: ' + String((e && e.message) || e)); }

    try { await xbox.killApp(cfg, pfn); } catch (e) {}
    await sleep(5000);
    const pulled = await xbox.pullLogs(cfg, pfn, job.saveRoot || '/storage/emulated/0/XboxLogs');
    out.pullDir = pulled && pulled.dir;
    out.pulledFiles = pulled && pulled.files ? pulled.files.length : 0;
    out.steps.push('logs: ' + (pulled && pulled.message));
    try {
      out.runOutcome = await runOutcome.classifyRun(pulled, { freshLogs: job.freshLogs === true });
      out.steps.push('laufauswertung: ' + out.runOutcome.status);
      if (out.pullDir) {
        fs.writeFileSync(path.join(out.pullDir, 'run-outcome.json'), JSON.stringify(out.runOutcome, null, 2));
      }
    } catch (e) {
      out.runOutcome = { status: 'analysis_failed', error: String((e && e.message) || e) };
      out.steps.push('laufauswertung fehlgeschlagen: ' + out.runOutcome.error);
    }
    out.ok = gameStart === 'ok' && pushed.failedChunks.length === 0;
    if (!out.ok) out.error = pushed.failedChunks.length ? 'Partieller Raw-Baum; Chunks fehlend: ' + pushed.failedChunks.join(', ') + '; Spielstart: ' + gameStart : gameStart;
    if (out.pullDir) fs.writeFileSync(path.join(out.pullDir, 'raw-boot-result.json'), JSON.stringify(out, null, 1));
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { run: run, planRawFiles: planRawFiles, loadOrPlan: loadOrPlan, stopApp: stopApp, clearDiagnosticLogs: clearDiagnosticLogs, validateRawPlan: validateRawPlan, updateConfig: updateConfig, discPath: discPath, selectAppForJob: selectAppForJob, tiramisuPoll: tiramisuPoll, tiramisuPost: tiramisuPost };
