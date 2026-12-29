#!/usr/bin/env node
'use strict';

// scuwpp-autoloop.js — Vollautomatischer SCUWPP-Deploy-Rundencyklus.
//
// Watcht BrookLP-hub/SCUWPP Releases (Tags: spike1-<shortsha>) ->
// SCUWPP-Spike1.msix + SCUWPP-dev.cer laden -> per Xbox-WDP installieren ->
// App starten (Workload laeuft automatisch an, kein Spielstart noetig) ->
// warten -> scuwpp.log / jit.log / spike1-result.txt aus LocalState ziehen ->
// Kurzfassung per Telegram.
//
// Bewusst einfach gegenueber dem Tiramisu-Autoloop: kein HTTP-Game-Server,
// keine Startdateien, kein Mods-Push. SCUWPP ist ein nativer UWP-Host mit
// eingebettetem JVM; der Spike-Workload laeuft bei App-Start automatisch.
//
// Keine Abhaengigkeiten, Node >= 18.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

function log(msg) { console.log(new Date().toISOString(), '[scuwpp-autoloop]', msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function httpJson(url, headers, depth) {
  depth = depth || 0;
  return new Promise(function (resolve, reject) {
    if (depth > 4) return reject(new Error('zu viele Redirects'));
    const mod = url.indexOf('https:') === 0 ? https : http;
    const req = mod.get(url, { headers: Object.assign({ 'User-Agent': 'scuwpp-autoloop' }, headers || {}) }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(httpJson(res.headers.location, headers, depth + 1));
      }
      let data = '';
      res.on('data', function (c) { data += c; });
      res.on('end', function () {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode + ' von ' + url));
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, function () { req.destroy(new Error('Timeout')); });
  });
}

function httpDownload(url, outFile, depth) {
  depth = depth || 0;
  return new Promise(function (resolve, reject) {
    if (depth > 4) return reject(new Error('zu viele Redirects'));
    const mod = url.indexOf('https:') === 0 ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': 'scuwpp-autoloop' } }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(httpDownload(res.headers.location, outFile, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const ws = fs.createWriteStream(outFile);
      res.pipe(ws);
      ws.on('finish', function () { resolve({ file: outFile, size: fs.statSync(outFile).size }); });
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(300000, function () { req.destroy(new Error('Timeout im Download')); });
  });
}

function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function scuwppPackageVersion(app) {
  return (String((app && app.fullName) || '').match(/_(\d+\.\d+\.\d+\.\d+)_x64__/) || [])[1] || '';
}

function selectScuwppApp(apps) {
  let best = null;
  for (const app of (apps || [])) {
    if (!app) continue;
    const fn = String(app.fullName || '');
    const fam = String(app.familyName || '');
    if (!/^BrookLP-hub\.SCUWPP/i.test(fn) && !/^BrookLP-hub\.SCUWPP/i.test(fam)) continue;
    if (!best || cmpVersion(scuwppPackageVersion(app), scuwppPackageVersion(best)) > 0) best = app;
  }
  return best;
}

function scuwppAppId(app, family) {
  const rid = String((app && app.rid) || 'App');
  return rid.indexOf('!') >= 0 ? rid : String(family || '') + '!' + rid;
}

// Extrahiert den Short-SHA aus einem spike1-<sha> Tag.
function shaFromTag(tag) {
  const m = /^spike1-([0-9a-f]{7,})$/i.exec(String(tag || ''));
  return m ? m[1].toLowerCase() : '';
}

function selectLatestRelease(rels, tagPrefix) {
  let best = null;
  for (const r of (rels || [])) {
    if (r.draft) continue;
    const tag = String(r.tag_name || '');
    if (tag.indexOf(tagPrefix) !== 0) continue;
    const sha = shaFromTag(tag);
    if (!sha) continue;
    const assets = (r.assets || []).filter(function (a) { return /\.msix$/i.test(a.name || '') || /\.cer$/i.test(a.name || ''); });
    if (!assets.some(function (a) { return /\.msix$/i.test(a.name || ''); })) continue;
    const publishedAt = r.published_at || r.created_at || '';
    const parsedTime = Date.parse(publishedAt);
    const publishedMs = Number.isFinite(parsedTime) ? parsedTime : 0;
    if (!best || publishedMs > best.publishedMs || (publishedMs === best.publishedMs && tag > best.tag)) {
      best = { tag: tag, sha: sha, assets: assets, publishedAt: publishedAt, publishedMs: publishedMs };
    }
  }
  if (best) delete best.publishedMs;
  return best;
}

function nextPollDelay(state, result) {
  if (result && result.skipped && result.busy) return 15000;
  return Math.max(1, Number(state && state.pollMinutes) || 5) * 60000;
}

module.exports = function createScuwppAutoloop(ctx) {
  const persistDir = ctx.persistDir || __dirname;
  const xbox = ctx.xboxApi;
  const statePath = path.join(persistDir, 'scuwpp-autoloop.json');
  const dlDir = path.join(persistDir, 'scuwpp-autoloop-downloads');
  const sleepFn = ctx.sleep || sleep;
  const latestReleaseFn = ctx.latestRelease || latestRelease;
  const downloadAssetsFn = ctx.downloadAssets || downloadAssets;

  const defaults = {
    enabled: true,
    repo: 'BrookLP-hub/SCUWPP',
    tagPrefix: 'spike1-',
    familyFallback: 'BrookLP-hub.SCUWPPSpike1_khq91b3d51dba',
    runSeconds: 90,                          // JVM-Boot + JIT-Workload
    bootSeconds: 5,
    pollMinutes: 5,
    saveRoot: '/storage/emulated/0/XboxLogs',
    installedSha: '',
    completedSha: '',
    maxRetries: 3
  };

  function readState() {
    try { return Object.assign({}, defaults, JSON.parse(fs.readFileSync(statePath, 'utf8'))); }
    catch (e) { return Object.assign({}, defaults); }
  }
  function writeState(s) {
    try { fs.writeFileSync(statePath, JSON.stringify(s, null, 2)); }
    catch (e) { log('Status schreiben fehlgeschlagen: ' + ((e && e.message) || e)); }
  }

  function notify(text) {
    const cfg = ctx.botCfg || {};
    if (!cfg.token || !cfg.chatId) { log('(kein Telegram) ' + text.replace(/\n/g, ' | ')); return Promise.resolve(); }
    return fetch('https://api.telegram.org/bot' + cfg.token + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.chatId, text: text })
    }).then(function () { log('Telegram-Kurzfassung gesendet.'); }).catch(function (err) { log('Telegram fehlgeschlagen: ' + ((err && err.message) || err)); });
  }

  function xboxCfg() { return ctx.xboxCfg || {}; }

  async function findScuwppApp() {
    const res = await xbox.listApps(xboxCfg());
    const apps = (res && res.apps) || [];
    return selectScuwppApp(apps);
  }

  // Neuestes spike1-<sha> Release mit MSIX-Asset finden.
  async function latestRelease(repo, tagPrefix) {
    const rels = await httpJson('https://api.github.com/repos/' + repo + '/releases?per_page=30');
    const best = selectLatestRelease(rels, tagPrefix);
    if (best) log('SCUWPP Release ausgewählt: ' + best.tag + ' (' + best.publishedAt + ')');
    return best;
  }

  async function downloadAssets(rel) {
    fs.mkdirSync(dlDir, { recursive: true });
    const out = [];
    for (const a of rel.assets) {
      const local = path.join(dlDir, rel.tag + '__' + a.name);
      if (!fs.existsSync(local) || fs.statSync(local).size !== a.size) {
        log('Lade ' + a.name + ' (' + Math.round((a.size || 0) / 1048576) + ' MiB)...');
        await httpDownload(a.browser_download_url, local);
      }
      out.push(local);
    }
    return out;
  }

  let running = false;
  let pollTimer = null;
  async function runRound(reason) {
    if (running) return { ok: false, error: 'Es laeuft bereits eine Runde' };
    if (!ctx.acquireXboxLock && ctx.isXboxBusy && ctx.isXboxBusy()) return { ok: true, skipped: true, busy: true, lines: ['SCUWPP-Runde ' + reason + ': Xbox wird von einem anderen Autoloop verwendet.'] };
    running = true;
    let releaseXbox = null;
    const t0 = Date.now();
    let state = readState();
    const lines = ['SCUWPP-Runde ' + reason + ':'];
    try {
      if (ctx.acquireXboxLock) {
        lines.push('Warte auf Xbox-Zugriff...');
        releaseXbox = await ctx.acquireXboxLock('scuwpp');
        lines.push('Xbox-Zugriff erhalten.');
      }
      if (!state.enabled) throw new Error('SCUWPP-Autoloop ist deaktiviert (enabled=false)');

      const rel = await latestReleaseFn(state.repo, state.tagPrefix);
      if (!rel) throw new Error('kein spike1-* Release mit MSIX im Repo ' + state.repo + ' gefunden');
      lines.push('Release: ' + rel.tag + ' (SHA ' + rel.sha + ')');
      log('Release: ' + rel.tag + ' (SHA ' + rel.sha + ')');

      const appBefore = await findScuwppApp();
      let pfn = (appBefore && appBefore.fullName) || state.familyFallback;
      let family = (appBefore && appBefore.familyName) || state.familyFallback;
      let rid = scuwppAppId(appBefore, family);
      const installCompleted = state.installedSha === rel.sha;
      const runCompleted = state.completedSha === rel.sha;
      if (runCompleted && reason !== 'manuell') {
        const message = 'SHA ' + rel.sha + ' bereits abgeschlossen - kein Redeploy.';
        log(message);
        lines.push(message);
        return { ok: true, skipped: true, lines: lines };
      }

      if (!installCompleted) {
        const files = await downloadAssetsFn(rel);
        const msix = files.find(function (f) { return /\.msix$/i.test(f); });
        const cer = files.filter(function (f) { return /\.cer$/i.test(f); });
        try { await xbox.killApp(xboxCfg(), pfn); } catch (e) {}
        await sleepFn(3000);
        lines.push('Installiere ' + path.basename(msix) + '...');
        const res = await xbox.installAppx(xboxCfg(), [msix].concat(cer));
        const installed = Boolean(res && res.ok);
        lines.push('Install: ' + (installed ? 'ok' : 'FEHLGESCHLAGEN - ' + String((res && res.message) || '').slice(0, 160)));
        if (!installed) throw new Error('Installation fehlgeschlagen: ' + String((res && res.message) || 'unbekannt'));
        state.installedSha = rel.sha;
        state.retries = 0;
        writeState(state);
      } else {
        lines.push('SHA ' + rel.sha + ' bereits installiert - Start ohne Reinstall.');
      }

      const appNow = await findScuwppApp();
      if (appNow) {
        pfn = appNow.fullName || pfn;
        family = appNow.familyName || family;
        rid = scuwppAppId(appNow, family);
      }
      lines.push('Paket: ' + pfn);

      // App starten — der Spike-Workload laeuft automatisch an.
      await xbox.launchApp(xboxCfg(), rid, family, pfn);
      lines.push('App gestartet. Warte ' + state.runSeconds + 's auf Workload...');

      await sleepFn((state.runSeconds || 90) * 1000);

      // App vor dem Pull beenden (offene Log-Handles blockieren WDP-Lesen)
      try { await xbox.killApp(xboxCfg(), pfn); } catch (e) { /* egal */ }
      await sleepFn(5000);

      // Logs ziehen: pullLogs scannt LocalState per BFS nach .log-Dateien.
      // zusaetzlich spike1-result.txt explizit lesen (kein .log-Suffix).
      let pulled = null;
      try {
        pulled = await xbox.pullLogs(xboxCfg(), pfn, state.saveRoot);
        lines.push('Logs: ' + (pulled && pulled.message));
      } catch (e) {
        lines.push('Log-Pull fehlgeschlagen: ' + ((e && e.message) || e));
      }

      let discResult = '';
      if (pulled && pulled.dir) {
        for (const resultName of ['spike1-result.txt', 'scuwpp-engine-result.txt', 'scuwpp-disc-result.txt', 'scuwpp-native-result.txt']) {
          try {
            const resultLocal = path.join(pulled.dir, resultName);
            await xbox.readFileFull(xboxCfg(), 'LocalAppData', pfn, '', resultName, resultLocal);
            lines.push(resultName + ' gesichert.');
            if (resultName === 'scuwpp-disc-result.txt') {
              const discText = fs.readFileSync(resultLocal, 'utf8');
              const discMatch = /SCUWPP-DISC-(?:PASS|FAIL)[^\r\n]*/.exec(discText);
              if (discMatch) {
                discResult = 'Disc: ' + discMatch[0];
                lines.push(discResult);
              }
            }
            if (pulled.files) pulled.files.push({ name: resultName, sub: 'LocalState', local: resultLocal, ok: true });
          } catch (e) {
            lines.push(resultName + ' nicht gefunden (JVM evtl. nicht gestartet): ' + String((e && e.message) || e).slice(0, 120));
          }
        }
      }

      // Kurze Analyse der scuwpp.log fuer die Telegram-Zusammenfassung
      let wxResult = '';
      let jvmResult = '';
      let engineResult = '';
      let nativeResult = '';
      const scuwppLog = pulled && pulled.files && pulled.files.find(function (f) { return f.ok && /scuwpp\.log/i.test(f.name); });
      if (scuwppLog && scuwppLog.local) {
        try {
          const t = fs.readFileSync(scuwppLog.local, 'utf8');
          const wx = /\[wx\] probe result: (PASS|FAIL)/.exec(t);
          if (wx) wxResult = 'W^X: ' + wx[1];
          const jvm = /\[jvm\] (JitTest\.main returned cleanly|LoadPackagedLibrary FAILED[^\r\n]*|JNI_CreateJavaVM FAILED[^\r\n]*|All jvm\.dll load attempts failed[^\r\n]*)|\[dll\] ((?:jvm\.dll|VCRUNTIME140(?:_1)?|MSVCP140) (?:relative|absolute) FAILED[^\r\n]*)/.exec(t);
          if (jvm) jvmResult = (jvm[1] || jvm[2]).slice(0, 120);
          const end = /=== SCUWPP Spike 1 end: (.+) ===/.exec(t);
          if (end) lines.push('Ergebnis: ' + end[1]);
          const spike2 = /=== SCUWPP Spike 2 end: wx=(PASS|FAIL) jit=(PASS|FAIL) engine=(PASS|FAIL)/.exec(t);
          if (spike2) {
            wxResult = 'W^X: ' + spike2[1];
            jvmResult = spike2[2];
            engineResult = 'Engine: ' + spike2[3];
            lines.push('Spike 2: jit=' + spike2[2] + ' engine=' + spike2[3]);
          }
          const spike3 = /=== SCUWPP Spike 3 end: d3d=(PASS|FAIL|NOT_TESTED) input=(PASS|FAIL|CONNECTED|NOT_TESTED) gamepads=(\d+) frames=(\d+)/.exec(t);
          if (spike3) {
            nativeResult = 'Native: d3d=' + spike3[1] + ' input=' + spike3[2] + ' gamepads=' + spike3[3] + ' frames=' + spike3[4];
            lines.push(nativeResult);
          }
        } catch (e) { /* Analyse optional */ }
      }

      state.completedSha = rel.sha;
      state.lastRun = { at: new Date().toISOString(), tag: rel.tag, sha: rel.sha, ok: true, engine: engineResult || 'UNKNOWN', disc: discResult || 'UNKNOWN', native: nativeResult || 'UNKNOWN' };
      writeState(state);

      const elapsed = Math.round((Date.now() - t0) / 1000);
      lines.push('Runde fertig in ' + elapsed + 's.');
      const summary = lines.join('\n') + (wxResult ? '\n' + wxResult : '') + (jvmResult ? '\nJVM: ' + jvmResult : '') + (engineResult ? '\n' + engineResult : '');
      return { ok: true, lines: lines, summary: summary, pulled: pulled };
    } catch (err) {
      const msg = String((err && err.message) || err);
      lines.push('FEHLER: ' + msg);
      state.retries = (state.retries || 0) + 1;
      state.lastRun = { at: new Date().toISOString(), ok: false, error: msg };
      writeState(state);
      if (state.retries >= (state.maxRetries || 3)) {
        state.enabled = false;
        writeState(state);
        lines.push('Autostop nach ' + state.retries + ' Fehlversuchen.');
      }
      return { ok: false, error: msg, lines: lines };
    } finally {
      if (releaseXbox) releaseXbox();
      running = false;
    }
  }

  async function notifyRound(reason, res) {
    const text = (res && res.summary) || (res && res.lines ? res.lines.join('\n') : '') || ('SCUWPP-Runde ' + reason + ': ' + ((res && res.error) || 'unbekannt'));
    await notify(text);
  }

  function schedulePoll(delayMs) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async function () {
      const state = readState();
      let res = null;
      if (state.enabled && !running) {
        res = await runRound('auto');
        if (!res.skipped) await notifyRound('auto', res);
      }
      schedulePoll(nextPollDelay(readState(), res));
    }, Math.max(0, Number(delayMs) || 0));
    if (pollTimer.unref) pollTimer.unref();
  }

  const api = {
    runRound: runRound,
    runAndNotify: async function (reason) {
      const res = await runRound(reason || 'manuell');
      await notifyRound(reason || 'manuell', res);
      return res;
    },
    status: function () {
      const s = readState();
      return {
        enabled: s.enabled, repo: s.repo, tagPrefix: s.tagPrefix,
        runSeconds: s.runSeconds, pollMinutes: s.pollMinutes,
        installedSha: s.installedSha, completedSha: s.completedSha, running: running,
        lastRun: s.lastRun || null, retries: s.retries || 0
      };
    },
    setEnabled: function (on) {
      const s = readState();
      s.enabled = Boolean(on);
      if (s.enabled) s.retries = 0;
      writeState(s);
      schedulePoll(s.enabled ? 1000 : 30000);
      return this.status();
    },
    setSettings: function (patch) {
      const s = readState();
      for (const k of ['repo', 'tagPrefix', 'runSeconds', 'pollMinutes', 'saveRoot', 'bootSeconds', 'familyFallback']) {
        if (patch && patch[k] !== undefined) s[k] = patch[k];
      }
      writeState(s);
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

module.exports.selectScuwppApp = selectScuwppApp;
module.exports.scuwppAppId = scuwppAppId;
module.exports.shaFromTag = shaFromTag;
module.exports.selectLatestRelease = selectLatestRelease;
module.exports.nextPollDelay = nextPollDelay;
