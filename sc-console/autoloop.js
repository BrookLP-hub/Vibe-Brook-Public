#!/usr/bin/env node
'use strict';

// hoerbuch-debrid/autoloop.js
// Vollautomatischer Severed-Chains-auf-Tiramisu-Rundencyklus (21.12., Falk):
//   CI-Release des Tiramisu-Forks beobachten (GitHub-API, oeffentlich, kein
//   Token noetig) -> Tiramisu.msix + dev.cer laden -> per Xbox-WDP
//   installieren -> App starten -> Spiel ueber Tiramus eigenen HTTP-Server
//   (Port 9127, POST /launch/<game>) starten -> warten -> Logs ziehen ->
//   Kurzfassung per Telegram. Ziel: der Zyklus laeuft ohne Falks Haende.
// Keine Abhaengigkeiten, Node >= 18.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const scgame = require('./scgame');
const gameArtifact = require('./game-artifact');

const FIX88_MARKER_SETS = [
  ['fix88-direct', /fix88: (?:SetEvent|CoCreateInstance|DirectInput8)/, 48],
  ['sdl-input-sync', /sync: SetEvent|ole: CoCreateInstance|dinput8: CoCreateInstance/, 12]
];

const FIX89_MARKER_SETS = [
  ['fix89-setupdi', /fix89: SetupDi(?:GetClassDevsW|EnumDeviceInfo|DestroyDeviceInfoList)\.(?:entry|return)/, 64]
];

function log(msg) { console.log(new Date().toISOString(), '[autoloop]', msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function httpJson(url, headers, depth) {
  depth = depth || 0;
  return new Promise(function (resolve, reject) {
    if (depth > 4) return reject(new Error('zu viele Redirects'));
    const mod = url.indexOf('https:') === 0 ? https : http;
    const req = mod.get(url, { headers: Object.assign({ 'User-Agent': 'hoerbuch-autoloop' }, headers || {}) }, function (res) {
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
    const req = mod.get(url, { headers: { 'User-Agent': 'hoerbuch-autoloop' } }, function (res) {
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

// POST ohne Body an Tiramisus eigenen HTTP-Server (Port 9127, kein TLS).
function tiramisuPost(hostIp, port, urlPath) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: hostIp, port: port || 9127, path: urlPath, method: 'POST', timeout: 15000 }, function (res) {
      let data = '';
      res.on('data', function (c) { data += c; });
      res.on('end', function () { res.statusCode >= 400 ? reject(new Error('HTTP ' + res.statusCode + ' ' + data.slice(0, 120))) : resolve(data); });
    });
    req.on('error', reject);
    req.end();
  });
}

// .264 POLL-START: 1s-GET-Poll auf das App-Portal. JEDE HTTP-Antwort
// (auch 404) beweist, dass der webxfer lauscht und die App wach ist -
// das ist der Moment fuer den Spielstart-POST, bevor der Xbox-
// Hintergrund die App ohne laufendes Spiel suspendiert.
function tiramisuPoll(hostIp, port, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: hostIp, port: port || 9127, path: '/', method: 'GET', timeout: timeoutMs || 1200 }, function (res) {
      res.resume();
      res.on('end', function () { resolve(true); });
      res.on('error', function (e) { reject(e); });
    });
    req.on('error', reject);
    req.end();
  });
}

function cmpVersion(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map(Number);
  const pb = String(b || '').replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function syncInstalledVersion(state, consoleVer) {
  if (!consoleVer || state.installedVersion === consoleVer) return false;
  state.installedVersion = consoleVer;
  return true;
}

function tiramisuPackageVersion(app) {
  return (String((app && app.fullName) || '').match(/_(\d+\.\d+\.\d+\.\d+)_x64__/) || [])[1] || '';
}

function selectTiramisuApp(apps) {
  let best = null;
  for (const app of (apps || [])) {
    if (!app || !(/^Xan\.Tiramisu/i.test(app.fullName || '') || /^Xan\.Tiramisu/i.test(app.familyName || ''))) continue;
    if (!best || cmpVersion(tiramisuPackageVersion(app), tiramisuPackageVersion(best)) > 0) best = app;
  }
  return best;
}

function tailText(file, bytes) {
  try {
    const size = fs.statSync(file).size;
    const fh = fs.openSync(file, 'r');
    const len = Math.min(size, bytes || 32768);
    const buf = Buffer.alloc(len);
    fs.readSync(fh, buf, 0, len, size - len);
    fs.closeSync(fh);
    return buf.toString('utf8');
  } catch (e) { return ''; }
}

// Fix 91 (SC logs): Einmal-Log-Pull OHNE Runde. Der Beweis-Pull der
// vorhandenen Session (kein Reinstall, kein App-Start, keine Spielrunde,
// Aequivalent zu GET /api/xbox/logs?package=...) laeuft beim Dienst-Start
// genau einmal: Paket-Vollname von der Konsole lesen, pullLogs ausfuehren,
// oneShotLogPullDone persistieren - damit disarmiert sich der Trigger
// selbst (wie oneShot52bDone) und stoesst bei kuenftigen Restarts nicht
// erneut an.
async function oneShotLogPull(ctx) {
  const xbox = ctx.xboxApi;
  const xboxCfg = ctx.xboxCfg || {};
  const statePath = path.join(ctx.persistDir || __dirname, 'autoloop.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  catch (e) { s = {}; }
  if (s.oneShotLogPullDone) return { skipped: true };
  if (!xboxCfg.host) throw new Error('Xbox nicht konfiguriert');
  let pfn = '';
  try {
    const res = await xbox.listApps(xboxCfg);
    const apps = (res && res.apps) || [];
    const app = selectTiramisuApp(apps);
    pfn = (app && app.fullName) || '';
  } catch (e) { log('Einmal-Log-Pull: findTiramisuApp fehlgeschlagen (' + String((e && e.message) || e).slice(0, 130) + ') - nutze Fallback.'); }
  pfn = pfn || s.familyFallback || 'Xan.Tiramisu_x81jywntpvgne';
  const pulled = await xbox.pullLogs(xboxCfg, pfn, s.saveRoot);
  s.oneShotLogPullDone = true;
  try { fs.writeFileSync(statePath, JSON.stringify(s, null, 2)); }
  catch (e) { log('Einmal-Log-Pull: Status schreiben fehlgeschlagen: ' + ((e && e.message) || e)); }
  return { skipped: false, pfn: pfn, pulled: pulled };
}

async function existingFilesMetadata(xbox, xboxCfg, pfn, dest, overlayDest) {
  const parent = 'files/SECT/DRGN22.BIN/1104';
  const result = {};
  async function listMetadata(sub) {
    try {
      const listing = await xbox.listFiles(xboxCfg, 'LocalAppData', pfn, sub);
      const items = (listing && (listing.items || listing.files || listing.Entries)) || (Array.isArray(listing) ? listing : []);
      return items.map(function (item) {
        return {
          name: String((item && (item.Name || item.name || item.FileName)) || ''),
          type: item && (item.Type !== undefined ? item.Type : item.type),
          size: item && (item.FileSize !== undefined ? item.FileSize : item.Size)
        };
      });
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
  }
  for (const entry of [{ label: 'base', root: dest }, { label: 'overlay', root: overlayDest }]) {
    result[entry.label] = await listMetadata(entry.root + '/' + parent);
    result[entry.label + 'Parents'] = {};
    for (const ancestor of ['files', 'files/SECT', 'files/SECT/DRGN22.BIN']) {
      result[entry.label + 'Parents'][ancestor] = await listMetadata(entry.root + '/' + ancestor);
    }
  }
  return result;
}

function existingFilesMetadataHasScript(metadata) {
  return ['base', 'overlay'].some(function (key) {
    const entries = metadata[key];
    return Array.isArray(entries) && entries.some(function (entry) {
      return entry.name === '6' && (Number(entry.type) === 32 || (entry.size !== undefined && entry.size !== null && Number(entry.type) !== 16));
    });
  });
}

async function oneShotExistingFiles(ctx) {
  const xbox = ctx.xboxApi;
  const xboxCfg = ctx.xboxCfg || {};
  const persistDir = ctx.persistDir || __dirname;
  const statePath = path.join(persistDir, 'autoloop.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  catch (e) { s = {}; }
  if (s.oneShotExistingFilesValidatedDone) return { skipped: true };
  if (!xboxCfg.host) throw new Error('Xbox nicht konfiguriert');
  const jar = gameArtifact.getExistingFilesJar(xboxCfg.romDir || '/storage/emulated/0/Roms');
  if (!jar) throw new Error('Existing-Files-JAR fehlt im ROM-Ordner');
  let pfn = '';
  try {
    const res = await xbox.listApps(xboxCfg);
    const apps = (res && res.apps) || [];
    const app = selectTiramisuApp(apps);
    pfn = (app && app.fullName) || '';
  } catch (e) { log('Existing-Files: App-Suche fehlgeschlagen - nutze Fallback.'); }
  const versionedFallback = s.installedVersion ? 'Xan.Tiramisu_' + s.installedVersion + '_x64__x81jywntpvgne' : '';
  pfn = pfn || s.packageFallback || versionedFallback || s.familyFallback || 'Xan.Tiramisu_x81jywntpvgne';
  const dest = 'games/' + (s.game || 'severedchains');
  const overlayDest = 'drive_c/_z_write';
  log('Existing-Files: verwende Paket ' + pfn);
  try { await xbox.killApp(xboxCfg, pfn); }
  catch (e) { log('Existing-Files: App war nicht aktiv oder liess sich nicht stoppen.'); }
  await sleep(ctx.appStopDelayMs === undefined ? 3000 : ctx.appStopDelayMs);
  const metadata = await existingFilesMetadata(xbox, xboxCfg, pfn, dest, overlayDest);
  log('Existing-Files: DRGN22-Metadaten ' + JSON.stringify(metadata).slice(0, 12000));
  if (!existingFilesMetadataHasScript(metadata)) {
    throw new Error('Pflichtdatei files/SECT/DRGN22.BIN/1104/6 fehlt oder ist kein File: ' + JSON.stringify(metadata).slice(0, 12000));
  }
  log('Existing-Files: push JAR nach ' + dest);
  await xbox.pushPath(xboxCfg, jar, pfn, dest, false, 'LocalAppData');
  log('Existing-Files: JAR gepusht, lese config.conf');
  let currentConfig = null;
  let configSource = overlayDest;
  try {
    currentConfig = await xbox.readFileFull(xboxCfg, 'LocalAppData', pfn, overlayDest, 'config.conf');
  } catch (overlayError) {
    configSource = dest;
    try {
      currentConfig = await xbox.readFileFull(xboxCfg, 'LocalAppData', pfn, dest, 'config.conf');
    } catch (baseError) {
      throw new Error('config.conf weder im Overlay noch im Spielroot lesbar: ' + String((baseError && baseError.message) || baseError));
    }
  }
  if (typeof currentConfig !== 'string') throw new Error('config.conf konnte nicht gelesen werden');
  log('Existing-Files: Config-Quelle ' + configSource + ', Ziel ' + overlayDest);
  const downloadDir = path.join(persistDir, 'autoloop-downloads');
  fs.mkdirSync(downloadDir, { recursive: true });
  const localConfig = path.join(downloadDir, 'config.conf');
  fs.writeFileSync(localConfig, gameArtifact.withExistingFilesEnabled(currentConfig));
  await xbox.pushPath(xboxCfg, localConfig, pfn, overlayDest, false, 'LocalAppData');
  log('Existing-Files: aktualisierte Config gepusht');
  s.oneShotExistingFilesValidatedDone = true;
  fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
  return { skipped: false, pfn: pfn, jar: jar, config: localConfig, configSource: configSource, configDest: overlayDest };
}

// Fix 92d (SC logs): dlDir liegt auf dem Phone-Speicher und ueberlebt
// Redeploys - die 92c-ZIP enthielt noch das 92b-.keep NEBEN placeholder.txt,
// und die WDP-Extraktion scheiterte still an den Eintraegen (Browse blieb
// bei 23, weder mods-Ordner noch mods.zip). Deshalb: Verzeichnis VOR jedem
// Push komplett neu anlegen, nur die sichtbare placeholder.txt drin.
function ensureModsPlaceholder(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const keep = path.join(dir, 'placeholder.txt');
  fs.writeFileSync(keep, '');
  return keep;
}

// Fix 92e (SC logs): Diagnose-Einmal-Job. Drei Runden mods-Push per
// WDP-ZIP meldeten Erfolg, aber Browse blieb bei 23 Eintraegen - weder
// mods-Ordner noch mods.zip tauchten in games/severedchains auf. Statt
// weiterer blinder Versuche: Game-Root KOMPLETT listen (nur das erste
// Item landet im Pull-Browse-Log), dann einen Plain-File-Upload direkt
// nach games/severedchains/mods probieren (WDP legt die Pfad-Komponente
// moeglicherweise selbst an) und erneut listen. Alles im Dienst-Log.
async function oneShotModsDiag(ctx) {
  const xbox = ctx.xboxApi;
  const xboxCfg = ctx.xboxCfg || {};
  const statePath = path.join(ctx.persistDir || __dirname, 'autoloop.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  catch (e) { s = {}; }
  if (s.oneShotModsDiag2Done) return { skipped: true };
  if (!xboxCfg.host) throw new Error('Xbox nicht konfiguriert');
  const game = s.game || 'severedchains';
  const destRoot = 'games/' + game;
  let pfn = '';
  try {
    const res = await xbox.listApps(xboxCfg);
    const apps = (res && res.apps) || [];
    const app = selectTiramisuApp(apps);
    pfn = (app && app.fullName) || '';
  } catch (e) {}
  pfn = pfn || s.familyFallback || 'Xan.Tiramisu_x81jywntpvgne';
  const listing = async function (tag) {
    try {
      const res = await xbox.listFiles(xboxCfg, 'LocalAppData', pfn, destRoot);
      const arr = Array.isArray(res) ? res : ((res && (res.items || res.files || res.Entries)) || []);
      log('ModsDiag [' + tag + '] ' + destRoot + ': ' + arr.map(function (e2) { return String((e2 && (e2.name || e2.Name || e2.Id)) || '?') + (Number(e2 && e2.type !== undefined ? e2.type : (e2 && e2.Type)) === 32 ? '' : '/'); }).join(', '));
    } catch (e) { log('ModsDiag [' + tag + '] listFiles fehlgeschlagen: ' + String((e && e.message) || e).slice(0, 200)); }
  };
  await listing('vorher');
  const placeholder = path.join(ctx.persistDir || __dirname, 'mods-diag-placeholder.txt');
  fs.writeFileSync(placeholder, 'Severed Chains mods placeholder (Fix 92e Diagnose). Die Datei kann geloescht werden.\n');
  try {
    const r = await xbox.pushPath(xboxCfg, placeholder, pfn, destRoot + '/mods', false, 'LocalAppData');
    log('ModsDiag Plain-File-Push nach ' + destRoot + '/mods: ' + String((r && r.message) || 'ok'));
  } catch (e) {
    log('ModsDiag Plain-File-Push fehlgeschlagen: ' + String((e && e.message) || e).slice(0, 300));
  }
  await listing('nachher');
  try { await xbox.listFiles(xboxCfg, 'LocalAppData', pfn, destRoot + '/mods'); log('ModsDiag: ' + destRoot + '/mods ist browse-bar.'); }
  catch (e) { log('ModsDiag: Browse ' + destRoot + '/mods fehlgeschlagen: ' + String((e && e.message) || e).slice(0, 200)); }
  // Fix 92f (SC logs): Tiramisu's eigenes Mod-System bewaffnet ein Overlay
  // "z:" aus <LocalState>/mods/<game> (Log: "mods: armed 1 overlay(s) ...
  // files=1") - wenn dort ein Eintrag liegt, schattiert er den z:-Baum und
  // .\mods bleibt unsichtbar, obwohl der Host-Ordner existiert. Deshalb:
  // die Overlay-Quelle mit listen.
  for (const sub of ['', 'mods', 'mods/' + game, destRoot + '/.tiramisu', 'drive_c/_z_write']) {
    try {
      const res = await xbox.listFiles(xboxCfg, 'LocalAppData', pfn, sub);
      const arr = Array.isArray(res) ? res : ((res && (res.items || res.files || res.Entries)) || []);
      log('ModsDiag2 [' + (sub || '/LocalState') + ']: ' + arr.map(function (e2) { return String((e2 && (e2.name || e2.Name || e2.Id)) || '?') + (Number(e2 && e2.type !== undefined ? e2.type : (e2 && e2.Type)) === 32 ? '' : '/'); }).join(', '));
    } catch (e) { log('ModsDiag2 [' + (sub || '/LocalState') + ']: Browse fehlgeschlagen: ' + String((e && e.message) || e).slice(0, 160)); }
  }
  s.oneShotModsDiag2Done = true;
  try { fs.writeFileSync(statePath, JSON.stringify(s, null, 2)); }
  catch (e) { log('ModsDiag: Status schreiben fehlgeschlagen: ' + ((e && e.message) || e)); }
  return { skipped: false, pfn: pfn };
}

module.exports = function start(ctx) {
  const persistDir = ctx.persistDir || __dirname;
  const xbox = ctx.xboxApi;
  const statePath = path.join(persistDir, 'autoloop.json');
  const dlDir = path.join(persistDir, 'autoloop-downloads');

  const defaults = {
    enabled: true,
    repo: 'BrookLP-hub/Tiramisu',
    game: 'severedchains',
    familyFallback: 'Xan.Tiramisu_x81jywntpvgne',
    runSeconds: 150,
    bootSeconds: 12,
    pollMinutes: 5,
    saveRoot: '/storage/emulated/0/XboxLogs',
    installedVersion: '',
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
  function xboxIp() { return String((xboxCfg().host || '').split(':')[0] || ''); }

  async function findTiramisuApp() {
    const res = await xbox.listApps(xboxCfg());
    const apps = (res && res.apps) || [];
    return selectTiramisuApp(apps);
  }

  // Neuestes Release mit Tiramisu.msix-Asset suchen (Tag-Format v0.2.54.N).
  async function latestRelease(repo) {
    const rels = await httpJson('https://api.github.com/repos/' + repo + '/releases?per_page=20');
    let best = null;
    for (const r of (rels || [])) {
      const tag = String(r.tag_name || '');
      if (tag[0] !== 'v') continue;
      const assets = (r.assets || []).filter(function (a) { return /\.msix$/i.test(a.name || '') || /\.cer$/i.test(a.name || ''); });
      if (!assets.some(function (a) { return /\.msix$/i.test(a.name || ''); })) continue;
      if (!best || cmpVersion(tag, best.tag) > 0) best = { tag: tag, assets: assets };
    }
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

  function analyzeLogs(pulled) {
    const files = (pulled && pulled.files) || [];
    // .248: prefer the HOST VEH's root crash file (tiramisu_startup_crash.log)
    // over the guest-side drive_c copy - the guest reporter may not run in a
    // session, leaving a STALE file whose numbers mislead the Telegram summary
    // (.12 round reported the .10 fault address).
    const crashFile = files.find(function (f) { return f.ok && f.name === 'tiramisu_startup_crash.log'; })
      || files.find(function (f) { return f.ok && /tiramisu_startup_crash/i.test(f.name); });
    const summary = { crashEntries: 0, firstFault: '', tlsLine: '', sessions: 0, lastBoot: '', lastReg: '', guestFaults: 0, hsErr: files.some(function (f) { return /hs_err_pid/i.test(f.name); }), logDir: (pulled && pulled.dir) || '' };
    if (crashFile) {
      const t = fs.readFileSync(crashFile.local, 'utf8');
      summary.crashEntries = (t.match(/FIRST CHANCE EXCEPTION/g) || []).length;
      const fault = /FIRST CHANCE EXCEPTION: code=(0x[0-9a-f]+) addr=\S+/.exec(t);
      if (fault) summary.firstFault = fault[1];
      const tls = /TLS: [^\r\n]*/.exec(t);
      if (tls) summary.tlsLine = tls[0].trim();
    }
    const tlog = files.find(function (f) { return f.ok && /(^|__)tiramisu\.log$/i.test(f.name); });
    if (tlog) {
      const tail = tailText(tlog.local, 65536);
      summary.sessions = (tail.match(/---- tiramisu session ----/g) || []).length;
      const boots = tail.match(/^tiramisu boot: pkg=[^\r\n]*/gm) || [];
      summary.lastBoot = boots.length ? boots[boots.length - 1].replace(/^tiramisu boot: pkg=/, '').split('_')[1] || '' : '';
      const regs = tail.match(/trt: tls block size=\d+ index=\d+/g) || [];
      summary.lastReg = regs.length ? regs[regs.length - 1] : '';
      summary.guestFaults = (tail.match(/guest fault/g) || []).length;
    }
    return summary;
  }

  let running = false;
  async function runRound(reason) {
    if (running) return { ok: false, error: 'Es laeuft bereits eine Runde' };
    if (!ctx.acquireXboxLock && ctx.isXboxBusy && ctx.isXboxBusy()) return { ok: true, skipped: true, busy: true, summary: 'SC-Runde uebersprungen: Xbox wird von einem anderen Autoloop verwendet.' };
    running = true;
    let releaseXbox = null;
    const t0 = Date.now();
    let state = readState();
    const lines = ['SC-Runde ' + reason + ':'];
    try {
      if (ctx.acquireXboxLock) {
        lines.push('Warte auf Xbox-Zugriff...');
        releaseXbox = await ctx.acquireXboxLock('autoloop');
        lines.push('Xbox-Zugriff erhalten.');
      }
      const rel = await latestRelease(state.repo);
      if (!rel) throw new Error('kein Release mit MSIX im Repo ' + state.repo + ' gefunden');
      const version = rel.tag.replace(/^v/, '');
      lines.push('Release: ' + rel.tag);
      const app = await findTiramisuApp();
      let pfn = (app && app.fullName) || state.familyFallback;
      const family = (app && app.familyName) || state.familyFallback;
      const rid = (app && app.rid) || (family + '!App');
      // Reale Version auf der Konsole aus dem Paketnamen lesen (z.B.
      // Xan.Tiramisu_0.2.54.5_x64__...): der Zustand kann veraltet sein,
      // die Konsole ist die Wahrheit.
      const consoleVer = (String(pfn).match(/_(\d+\.\d+\.\d+\.\d+)_x64_/) || [])[1] || '';
      if (syncInstalledVersion(state, consoleVer)) writeState(state);

      let installed = false;
      // .244: Die Konsolen-Version ist die Autoritaet - steht sie fest
      // (Paketname lesbar), entscheidet sie ALLEIN, ob installiert wird.
      // Der Zustand ist nur Fallback, wenn die App nicht auffindbar ist.
      // Sonst erzwingt ein leerer Zustand Same-Version-Reinstalls
      // ("already installed", -2147009285) und verbrennt Retries.
      const needInstall = consoleVer
        ? cmpVersion(version, consoleVer) > 0
        : (!state.installedVersion || cmpVersion(version, state.installedVersion) > 0);
      if (needInstall) {
        const files = await downloadAssets(rel);
        const msix = files.find(function (f) { return /\.msix$/i.test(f); });
        const cer = files.filter(function (f) { return /\.cer$/i.test(f); });
        try { await xbox.killApp(xboxCfg(), pfn); } catch (e) { /* lief evtl. nicht */ }
        await sleep(3000);
        const res = await xbox.installAppx(xboxCfg(), [msix].concat(cer));
        installed = Boolean(res && res.ok);
        if (!installed && /already installed|reinstallation/i.test(String((res && res.message) || ''))) {
          // Rettungsanker: die Konsole HAT diese Version bereits (z.B.
          // manuell installiert) - WDP 0x80073D06. Kein Rundenabbruch,
          // kein Retry-Verbrauch: weiter zum Start. Faellt auch dann
          // zurueck, wenn listApps die Konsolen-Version nicht liefern
          // konnte (consoleVer leer) und der Installversuch uebrig blieb.
          lines.push('Install: bereits auf der Konsole vorhanden (WDP-Block 0x80073D06) - uebersprungen.');
          installed = true;
        }
        lines.push('Install: ' + (installed ? 'ok' : 'FEHLGESCHLAGEN - ' + String((res && res.message) || '').slice(0, 160)));
        if (!installed) throw new Error('Installation fehlgeschlagen: ' + String((res && res.message) || 'unbekannt'));
        state.installedVersion = version;
        state.retries = 0;
        writeState(state);
      } else {
        lines.push('Version ' + version + ' bereits installiert (Konsole: ' + (consoleVer || 'unbekannt') + ') - kein Reinstall (Same-Version-Redeploy verboten).');
      }

      // .245: Ein Upgrade aendert den Paket-Vollnamen (Version ist Teil
      // des Namens). Kill und Log-Pull brauchen den AKTUELLEN Namen - mit
      // dem toten Alt-Namen liefen bei der 05:47-Runde App-Stopp und Pull
      // still ins Leere (0 Dateien, '0 Crash-Eintraege' war ungueltig).
      const appNow = await findTiramisuApp();
      if (appNow && appNow.fullName) {
        if (appNow.fullName !== pfn) {
          pfn = appNow.fullName;
          lines.push('Ziel-Paket nach Install aktualisiert: ' + pfn);
          log('Paket-Vollname aktualisiert: ' + pfn);
        } else {
          log('Paket-Vollname bestaetigt: ' + pfn);
        }
      } else {
        lines.push('WARNUNG: Tiramisu-Paket nicht in der App-Liste gefunden, nutze ' + pfn);
        log('findTiramisuApp ohne Treffer, pfn bleibt ' + pfn);
      }

      // .249 STARTFILES: exe+args frisch auf die Konsole pushen (die Args
      // tragen -Xlog:...:file=Z:/jvm.log, damit die JVM ihren eigenen
      // Fehlergrund ins jvm.log schreibt, das der Pull einsammelt).
      try {
        fs.mkdirSync(dlDir, { recursive: true });
        const exeLocal = path.join(dlDir, 'tiramisu_exe.txt');
        const argsLocal = path.join(dlDir, 'tiramisu_args.txt');
        const launchLocalDir = path.join(dlDir, scgame.launchDir);
        fs.mkdirSync(launchLocalDir, { recursive: true });
        const launchLocal = path.join(launchLocalDir, scgame.launchName);
        fs.writeFileSync(exeLocal, scgame.exe);
        fs.writeFileSync(argsLocal, scgame.buildArgs('full'));
        fs.writeFileSync(launchLocal, scgame.launchContent);
        const destDir = 'games/' + state.game;
        // Fix 92b (SC logs): destDir VOR dem mods-Push deklarieren - die
        // 92-Version nutzte die const vor ihrer Deklaration (TDZ), der
        // ReferenceError flog in den catch und nahm die GESAMTE
        // Startdateien-Sektion mit (.55-Runde 04:54: ohne exe/args/mods).
        const modsLocal = ensureModsPlaceholder(path.join(dlDir, 'sc-mods', 'mods'));
        await xbox.pushPath(xboxCfg(), path.dirname(modsLocal), pfn, destDir, false, 'LocalAppData');
        lines.push('Mods-Verzeichnis gepusht (' + destDir + '/mods).');
        await xbox.pushPath(xboxCfg(), exeLocal, pfn, destDir, false, 'LocalAppData');
        await xbox.pushPath(xboxCfg(), argsLocal, pfn, destDir, false, 'LocalAppData');
        await xbox.pushPath(xboxCfg(), launchLocalDir, pfn, destDir, false, 'LocalAppData');
        lines.push('Startdateien + Spielroot-Working-Directory gepusht (' + destDir + ').');
      } catch (e) {
        lines.push('WARNUNG: Startdateien-Push fehlgeschlagen: ' + String((e && e.message) || e).slice(0, 160));
        log('Startdateien-Push fehlgeschlagen: ' + String((e && e.message) || e));
      }

      // App starten, dann Spiel ueber Tiramus HTTP-API (Port 9127).
      await xbox.launchApp(xboxCfg(), rid, family, pfn);
      lines.push('App gestartet (' + (installed ? 'neu installiert' : 'bereits vorhanden') + ').');
      let gameStart = '';
      // .264 POLL-START: die .23-Runden (21:49 + 22:00 UTC) bewiesen die
      // Mechanik: die App bootet in ~3-5s komplett (webxfer lauscht auf
      // 9127, volle Shelf-/D3D-/Audio-Initialisierung im Log), aber OHNE
      // laufendes Spiel suspendiert der Xbox-Hintergrund die App nach
      // ~10s. Der alte 12s-Sleep + 15s-Retry-Abstand POSTETE immer in die
      // bereits SUSPENDIERTE App (6x connect ETIMEDOUT, Runde ohne Gast).
      // Neu: das Portal per 1s-GET-Poll erwarten (max 25s) und SOFORT
      // posten, sobald es antwortet - im Wachfenster. Schlaegt der POST
      // an der Verbindung fehl, wird die App per WDP re-gestartet (Resume
      // der suspendierten Instanz = neues Wachfenster) und erneut gepollt
      // (bis 4 Versuche). HTTP-Status-Fehler bleiben echte Ergebnisse
      // ohne Retry (kein Doppel-Launch) - das Portal antwortet dann ja.
      for (let attempt = 1; attempt <= 4 && gameStart !== 'ok'; attempt++) {
        try {
          if (attempt > 1) {
            await xbox.launchApp(xboxCfg(), rid, family, pfn);
            lines.push('Spielstart Versuch ' + attempt + '/4: App re-gestartet (suspendierte Instanz aufgeweckt).');
          }
          let portalUp = false;
          for (let poll = 0; poll < 25 && !portalUp; poll++) {
            if (poll > 0) await sleep(1000);
            try {
              await tiramisuPoll(xboxIp(), 9127);
              portalUp = true;
            } catch (e2) { /* App noch nicht wach - weiterpollen */ }
          }
          if (!portalUp) throw new Error('Portal 9127 antwortet nicht (App suspendiert oder tot)');
          await tiramisuPost(xboxIp(), 9127, '/launch/' + encodeURIComponent(state.game));
          gameStart = 'ok';
          lines.push('Spielstart (' + state.game + ') an Tiramisu-Server gesendet.');
        } catch (e) {
          const msg = String((e && e.message) || e);
          if (/^HTTP /.test(msg)) {
            gameStart = 'fehlgeschlagen: ' + msg;
            lines.push('Spielstart FEHLGESCHLAGEN: ' + gameStart);
            break;
          }
          gameStart = 'fehlgeschlagen: ' + msg;
          lines.push('Spielstart Versuch ' + attempt + '/4 fehlgeschlagen (' + msg.slice(0, 130) + ')');
        }
      }
      if (gameStart !== 'ok' && lines[lines.length - 1].indexOf('Spielstart FEHLGESCHLAGEN') < 0) {
        lines.push('Spielstart FEHLGESCHLAGEN: ' + gameStart);
      }

      await sleep((state.runSeconds || 150) * 1000);

      // App VOR dem Pull beenden: die laufende App haelt tiramisu.log offen,
      // die WDP-Leseprozesse liefern sonst leere Ergebnisse (21.12.(10),
      // die 05:10-Runde zog 0 Dateien obwohl der JVM 150s lebte).
      try {
        await xbox.killApp(xboxCfg(), pfn);
        lines.push('App vor dem Pull beendet.');
      } catch (e) {
        const killMsg = String((e && e.message) || e).slice(0, 160);
        lines.push('WARNUNG: App-Stopp fehlgeschlagen: ' + killMsg);
        log('killApp fehlgeschlagen: ' + killMsg);
      }
      await sleep(5000);

      let pulled = null;
      try {
        pulled = await xbox.pullLogs(xboxCfg(), pfn, state.saveRoot);
        lines.push('Logs: ' + (pulled && pulled.message));
      } catch (e) {
        lines.push('Log-Pull fehlgeschlagen: ' + ((e && e.message) || e));
      }
      const pulledCount = function (p) { return (p && p.files) ? p.files.filter(function (f) { return f.ok; }).length : 0; };
      if (!pulledCount(pulled)) {
        // .245: 0 Dateien = Crash-Statistik UNGUELTIG (05:13- und 05:47-
        // Runde meldeten faelschlich '0 Crash-Eintraege'). Zweiter Versuch
        // nach 10 s mit frisch aufgeloestem Paket-Vollnamen.
        lines.push('WARNUNG: 0 Log-Dateien gezogen - Crash-Statistik UNGUELTIG, 2. Versuch...');
        log('Log-Pull leer, Wiederholung in 10 s');
        await sleep(10000);
        const appRetry = await findTiramisuApp();
        if (appRetry && appRetry.fullName) pfn = appRetry.fullName;
        try {
          pulled = await xbox.pullLogs(xboxCfg(), pfn, state.saveRoot);
          lines.push('Logs (2. Versuch): ' + (pulled && pulled.message));
        } catch (e) {
          lines.push('Log-Pull (2. Versuch) fehlgeschlagen: ' + ((e && e.message) || e));
        }
      }
      if (!pulledCount(pulled)) lines.push('IMMER NOCH 0 Log-Dateien: Crash-Analyse dieser Runde NICHT BELASTBAR.');

      // .246: tiramisu.log ist Multi-Session-append (>4 MB) - der Agent
      // kann vom Homedroid-Connector nur die ERSTEN 256k lesen; das
      // Dateiende mit den tlsfix-/tlsdbg-/Registrierungszeilen der
      // aktuellen Session (Fix-42-TLS-Forensik) waere sonst unerreichbar.
      // Deshalb: letzte 256k zeilen-aligniert als eigene Datei sichern.
      const tlogLocal = pulled && pulled.files && pulled.files.find(function (f) { return f.ok && f.name === 'tiramisu.log'; });
      if (tlogLocal && pulled.dir) {
        try {
          const t = tailText(tlogLocal.local, 262144);
          const nl = t.indexOf('\n');
          fs.writeFileSync(path.join(pulled.dir, 'tiramisu.log.tail.txt'), nl >= 0 ? t.slice(nl + 1) : t);
          lines.push('tiramisu.log-Ende (letzte 256k, Agent-lesbar) gesichert: tiramisu.log.tail.txt');
          log('tiramisu.log-Tail gesichert: ' + path.join(pulled.dir, 'tiramisu.log.tail.txt'));
        } catch (e) {
          lines.push('WARNUNG: tiramisu.log-Tail nicht sicherbar: ' + String((e && e.message) || e));
        }
      }

      // .265 FIX 53f: MARKER-DIGEST aus dem VOLLSTÄNDIGEN tiramisu.log.
      // Der 256k-Tail verliert bei Sessions >1MB die wichtigsten Zeilen
      // an den Fensterstart-Scroll (die .25-Runde: die 660-Zeichen-
      // GetCommandLineW-Vorschau mit dem -Xlog-Beweis lag AUSSERHALB).
      // Der Pull lädt das Log aber KOMPLETT - hier werden die diagno-
      // stisch entscheidenden Zeilen per Regex herausgezogen und als
      // kleine, immer lesbare Datei gesichert. Pro Muster begrenzt.
      if (tlogLocal && pulled.dir) {
        try {
          const fullLog = fs.readFileSync(tlogLocal.local, 'utf8');
          const allLines = fullLog.split(/\r?\n/);
          const markerSets = [
            ...FIX88_MARKER_SETS,
            ...FIX89_MARKER_SETS,
            ['commandline', /strtrace: GetCommandLineW/, 6],
            ['xlog-args', /-Xlog/, 6],
            ['guest-stdio', /guest stdio:/, 6],
            ['pre-burn', /pre-burn/, 8],
            ['foreign-flip', /tlsflip: FOREIGN|tlsfix: FOREIGN/, 12],
            ['bridge-enter-flip', /FOREIGN array at bridge enter/, 8],
            ['repair', /repair#|re-pointed/, 8],
            ['dbghelp', /dbghelp:/, 4],
            ['real-exit', /real-exit: (kernel32|ntdll|ucrtbase)/, 6],
            ['exit-code', /exit code|ExitProcess\(/, 6],
            ['launch', /trt: (opening|launching) executable/, 4],
            ['autopilot', /autopilot status/, 4],
            ['profile-keys', /profile: \d+ keys applied/, 2],
            ['java-stderr', /Exception in thread|Error occurred during initialization|UnsatisfiedLink|ClassNot/, 10],
            ['jvm-diag', /jvm-diag:/, 96],
            ['quarantine', /QUARANTINE|DOUBLE FREE/, 96],
            ['sync-wait', /sync: (PARKED|WAIT-PARK|WAIT-WOKE|GAP-SEM-RELEASE|WAIT-FAST)/, 96],
            ['thread-create', /thread: CreateThread/, 64],
            ['qpc-spin', /qpcspin=/, 12],
            ['jvmlog-writes', /jvm\.log/, 6],
            // .269 FIX 53h: Beweis-Pattern fuer die printf-Bridge (Fix 62/62b)
            // und die UL-Dateien selbst.
            ['crt-printf-route', /crt: vfprintf|crt: fprintf on bridge/, 6],
            ['stdio-common-binds', /__stdio_common_vfprintf/, 8],
            ['jvm-ul-files', /jvm-exceptions|jvm-real/, 8],
            // .270 FIX 53i: Beweis-Pattern fuer die .27-Anomalien - die
            // .27-Session loggte NULL GetCommandLineW-Strtraces (zaehl 20
            // unverlaendert) und NULL UL-Telemetrie; fopen-Strtrace (62c),
            // Lockfile-Bridge und hs_err jetzt sichtbar machen.
            ['getcommandline', /GetCommandLine/, 10],
            ['crt-telemetry', /crt: /, 12],
            ['lockfile', /_lock_file|flockfile/, 8],
            ['hs-err', /hs_err/, 6],
            // .272 FIX 53k: Welches Modul bindet WELCHE CRT-Dateifunktion und
            // auf WEN (Bridge-Adresse statt 7FFF-ucrtbase = Override aktiv)?
            // Klart, ob libjvm fopen/fwrite/fflush/printf ueber die Bridge
            // zieht oder nicht.
            ['stdio-family-binds', /bind .*!(fopen|_wfopen|fwrite|fflush|vfprintf|__stdio_common_vfprintf)/, 14],
            ['stdio-import-summary', /trt: import api-ms-win-crt-stdio-l1-1-0\.dll bound=\d+/, 6],
            // .266 FIX 53l: Gast-Konsolen-Capture (Tiramisu Fix 64) sichtbar
            // machen - hier landen UL-Warnungen, UL-Konfigfehler und die
            // ungefangene Java-Exception als TEXT.
            ['guest-console', /guest-console|guest console sink|crt: printf REAL/, 12]
          ];
          let digest = '# tiramisu.log marker digest (' + new Date().toISOString() + ')\n';
          // .269 FIX 53h: LAST-N statt FIRST-N - tiramisu.log ist Multi-Session-
          // append, die ERSTEN Treffer stammen aus ALTEN Sessions (23:48-Runde:
          // launch-Section zeigte .21er-Pfade). Die LETZTEN N Treffer pro Muster
          // sind die aktuelle Session; Gesamttrefferzahl mitprotokolliert.
          for (const ms of markerSets) {
            const found = [];
            for (const l of allLines) {
              if (ms[1].test(l)) found.push(l.length > 900 ? l.slice(0, 900) : l);
            }
            const shown = found.slice(-ms[2]);
            digest += '\n## ' + ms[0] + ' (' + shown.length + ' von ' + found.length + ')\n' + (shown.length ? shown.join('\n') : '(keine Treffer)') + '\n';
          }
          // .266 FIX 53l: jvm.dlls EIGENER stdio-Bind-Block. Die .30-Runde
          // bewies: UL-Schreibmaschinerie lebt (stdout-Warnungen liefen),
          // aber die UL-Datei-Outputs bekamen NIE eine Nachricht. Letzte
          // offene Frage: bindet libjvm fopen/fwrite/printf/_lock_file auf
          // die Bridge oder die echte ucrtbase? Der Bind-Block liegt VOR
          // der modtrace-LoadLibraryW-Ankuedigung (Rueckgabe-Log), deshalb
          // Fenster VOR der letzten jvm.dll-Ladung, gefiltert auf stdio.
          try {
            let jvmLoadIdx = -1;
            for (let li = allLines.length - 1; li >= 0; li--) {
              // .267 FIX 53m: jvm.dll laedt als Z:\jdk25\bin\server\\jvm.dll (!),
              // das 53l-Pattern ohne server\\ fand NIE etwas. Beide Pfade.
              if (/LoadLibraryW -> "Z:\\jdk25\\bin\\(server\\)?jvm\.dll"/.test(allLines[li])) { jvmLoadIdx = li; break; }
            }
            if (jvmLoadIdx >= 0) {
              const blk = [];
              for (let li = Math.max(0, jvmLoadIdx - 6000); li <= jvmLoadIdx && blk.length < 120; li++) {
                const l = allLines[li];
                if (/api-ms-win-crt-stdio|_lock_file|entry returned/.test(l)) blk.push(l.length > 220 ? l.slice(0, 220) : l);
              }
              digest += '\n## jvm-dll-stdio-blocks (Fenster vor letzter jvm.dll-Ladung)\n' + (blk.length ? blk.join('\n') : '(keine Treffer)') + '\n';
            } else {
              digest += '\n## jvm-dll-stdio-blocks\n(jvm.dll-Ladung nicht im Log)\n';
            }
          } catch (e) {
            digest += '\n## jvm-dll-stdio-blocks (Fehler: ' + String((e && e.message) || e) + ')\n';
          }
          fs.writeFileSync(path.join(pulled.dir, 'tiramisu.log.markers.txt'), digest);
          lines.push('Marker-Digest gesichert: tiramisu.log.markers.txt (' + digest.length + ' Bytes)');
          log('Marker-Digest gesichert: ' + path.join(pulled.dir, 'tiramisu.log.markers.txt'));
        } catch (e) {
          lines.push('WARNUNG: Marker-Digest nicht sicherbar: ' + String((e && e.message) || e));
        }
      }

      // .324 DIAG-Unterstützung: Der .84-Fund (QPC-Spin komplett in
      // SDL3.dll) braucht die echte Binärdatei. Lade SDL3.dll aus dem
      // Spielverzeichnis und lege base64-Slices um die bekannten Spin-
      // RVAs in den Pull-Bucket (RVA->File-Offset über die PE-Section-
      // Tabelle). Die DLL selbst bleibt nicht im Bucket.
      if (pulled && pulled.dir) {
        try {
          const spinRvas = [0x1769ff, 0x2b80b0, 0xd0998, 0x16c140, 0x16bf90];
          const findSdl = /SDL3\.dll$/i;
          const asArr = function (lst) {
            return Array.isArray(lst) ? lst : ((lst && (lst.items || lst.files || lst.Entries)) || []);
          };
          // Die .86-Runde zeigte: der alte Temp-Extrakt ist nicht die
          // geladene Version. Seit .87 loggt qpcspin= den Host-Pfad des
          // geladenen Moduls; RVAs und Pfad kommen jetzt aus dem Log.
          let sdlEntry = null;
          let sdlSub = '';
          let sdlName = 'SDL3.dll';
          let spinRvasLive = [];
          if (tlogLocal) {
            try {
              const fullLogText = fs.readFileSync(tlogLocal.local, 'utf8');
              const qm = fullLogText.match(/qpcspin=[^\r\n]*/g) || [];
              const lastQ = qm.length ? qm[qm.length - 1] : '';
              const pm = lastQ.match(/(\S+)\+0x[0-9a-f]+ path=(\S+)/);
              if (pm) {
                sdlName = pm[1];
                const hp = pm[2].replace(/\\/g, '/');
                const lm = hp.match(/LocalState\/(.+)$/);
                if (lm) sdlSub = lm[1];
              }
              const cm = lastQ.match(/\S+\+0x([0-9a-f]+)/g) || [];
              for (const c of cm) {
                const rm = c.match(/\+0x([0-9a-f]+)$/);
                if (rm) spinRvasLive.push(parseInt(rm[1], 16));
              }
            } catch (e3) { /* Log nicht lesbar: Fallback unten */ }
          }
          if (!sdlSub) {
            const queue = [
              { sub: 'games/severedchains', depth: 0 },
              { sub: 'drive_c/Temp', depth: 0 }
            ];
            const seenSub = {};
            while (queue.length && !sdlEntry) {
              const d = queue.shift();
              if (!d || seenSub[d.sub]) continue;
              seenSub[d.sub] = true;
              let arr = [];
              try {
                arr = asArr(await xbox.listFiles(xboxCfg(), 'LocalAppData', pfn, d.sub));
              } catch (e2) { continue; }
              sdlEntry = arr.find(function (e) { return findSdl.test(String((e && (e.name || e.Name)) || '')); });
              if (sdlEntry) { sdlSub = d.sub; sdlName = String((sdlEntry && (sdlEntry.name || sdlEntry.Name)) || 'SDL3.dll'); break; }
              for (const e of arr) {
                const nm = String((e && (e.name || e.Name)) || '');
                const t = Number((e && (e.type !== undefined ? e.type : e.Type)));
                if (t !== 16) continue;
                if (d.depth === 0 && d.sub === 'drive_c/Temp' && !/^lwjgl/i.test(nm)) continue;
                queue.push({ sub: d.sub + '/' + nm, depth: d.depth + 1 });
                if (d.depth >= 2) continue;
              }
            }
          }
          const spinRvasEff = spinRvasLive.length ? spinRvasLive : spinRvas;
          if (sdlSub) {
            const sdlLocal = path.join(pulled.dir, 'SDL3.dll.tmp');
            const dl = await xbox.readFileFull(xboxCfg(), 'LocalAppData', pfn, sdlSub, sdlName, sdlLocal);
            const st = fs.statSync(sdlLocal);
            const fh = fs.openSync(sdlLocal, 'r');
            const hdr = Buffer.alloc(0x400);
            fs.readSync(fh, hdr, 0, 0x400, 0);
            const peOff = hdr.readUInt32LE(0x3c);
            const numSections = hdr.readUInt16LE(peOff + 6);
            const sizeOpt = hdr.readUInt16LE(peOff + 20);
            const sectOff = peOff + 24 + sizeOpt;
            const sections = [];
            for (let i = 0; i < numSections && i < 32; ++i) {
              const sh = Buffer.alloc(40);
              fs.readSync(fh, sh, 0, 40, sectOff + i * 40);
              sections.push({
                name: sh.toString('ascii', 0, 8).replace(/\0+$/, ''),
                virtualSize: sh.readUInt32LE(8),
                virtualAddress: sh.readUInt32LE(12),
                rawSize: sh.readUInt32LE(16),
                rawPtr: sh.readUInt32LE(20)
              });
            }
            const outLines = ['SDL3.dll size=' + st.size + ' from=' + sdlSub + '/' + sdlName + ' rvas=' + JSON.stringify(spinRvasEff)];
            outLines.push('sections=' + JSON.stringify(sections));
            for (const rva of spinRvasEff) {
              const sec = sections.find(function (s2) {
                return rva >= s2.virtualAddress && rva < s2.virtualAddress + Math.max(s2.virtualSize, s2.rawSize);
              });
              if (!sec) { outLines.push('RVA 0x' + rva.toString(16) + ' no-section'); continue; }
              const fileOff = rva - sec.virtualAddress + sec.rawPtr;
              const start = Math.max(sec.rawPtr, fileOff - 2048);
              const buf = Buffer.alloc(4096);
              fs.readSync(fh, buf, 0, 4096, start);
              outLines.push('RVA 0x' + rva.toString(16) + ' section=' + sec.name + ' fileoff=0x' + fileOff.toString(16) + ' sliceoff=0x' + start.toString(16));
              outLines.push(buf.toString('base64'));
            }
            fs.closeSync(fh);
            fs.writeFileSync(path.join(pulled.dir, 'sdl3.rva-slices.b64.txt'), outLines.join('\n'));
            fs.unlinkSync(sdlLocal);
            lines.push('SDL3-RVA-Slices gesichert (5 RVAs, je 4 KiB)');
            log('SDL3-RVA-Slices gesichert: sdl3.rva-slices.b64.txt');
          }
        } catch (e) {
          lines.push('WARNUNG: SDL3-Slice-Pull fehlgeschlagen: ' + String((e && e.message) || e));
        }
      }

      const a = analyzeLogs(pulled);
      lines.push('Crash-Log: ' + a.crashEntries + ' Eintraege' + (a.hsErr ? ' + hs_err_pid!' : ''));
      if (a.firstFault) lines.push('  Fault: ' + a.firstFault);
      if (a.tlsLine) lines.push('  ' + a.tlsLine);
      if (a.lastBoot) lines.push('Install auf Konsole: ' + a.lastBoot);
      if (a.lastReg) lines.push('  ' + a.lastReg);
      lines.push('tiramisu.log (Ende): ' + a.sessions + ' Session(s), ' + a.guestFaults + ' guest fault(s)');
      if (a.logDir) lines.push('Logs lokal: ' + a.logDir);

      state.lastRun = { ok: true, at: new Date().toISOString(), version: version, gameStart: gameStart, crashEntries: a.crashEntries, pulledFiles: pulledCount(pulled), seconds: Math.round((Date.now() - t0) / 1000) };
      writeState(state);
      log('Runde fertig: ' + a.crashEntries + ' Crash-Eintraege (' + pulledCount(pulled) + ' Log-Dateien gezogen)');
      return { ok: true, summary: lines.join('\n') };
    } catch (err) {
      state = readState();
      state.retries = (state.retries || 0) + 1;
      const giveUp = state.retries >= (state.maxRetries || 3);
      if (giveUp) state.enabled = false;
      state.lastRun = { ok: false, at: new Date().toISOString(), error: String((err && err.message) || err), retries: state.retries };
      writeState(state);
      lines.push('ABGEBROCHEN: ' + String((err && err.message) || err));
      if (giveUp) lines.push('Autoloop nach ' + state.retries + ' Fehlversuchen deaktiviert (in der Web-UI wieder einschalten).');
      return { ok: false, error: lines.join('\n'), summary: lines.join('\n') };
    } finally {
      if (releaseXbox) releaseXbox();
      running = false;
    }
  }

  async function notifyRound(reason, res) {
    await notify('SC-Runde (' + reason + ')\n' + (res.summary || res.error || ''));
  }

  async function poll() {
    for (;;) {
      const state = readState();
      await sleep(Math.max(1, state.pollMinutes || 5) * 60000);
      if (running) continue;
      if (!state.enabled) continue;
      if (!xboxCfg().host) continue;
      try {
        const rel = await latestRelease(state.repo);
        if (!rel) continue;
        const version = rel.tag.replace(/^v/, '');
        if (!state.installedVersion || cmpVersion(version, state.installedVersion) > 0) {
          log('Neues Release entdeckt: ' + rel.tag + ' (installiert: v' + state.installedVersion + ')');
          const res = await runRound('Automatik, ' + rel.tag);
          if (!res.skipped) await notifyRound('Automatik', res);
        }
      } catch (err) {
        log('Poll/Runde fehlgeschlagen: ' + ((err && err.message) || err));
      }
    }
  }

  log('startet (Status: ' + statePath + ')');
  setTimeout(function () { poll(); }, 30000);

  // .255 FIX 52b: Einmal-Runde nach dem Fix-52-Redeploy (die .249er-Args
  // verschluckten -Xlog als Classpath-WERT - die erste Runde mit korrekten
  // Args soll sofort laufen, nicht erst beim naechsten Release). Laeuft
  // GENAU EINMAL: oneShot52bDone persistiert im State-File, Selbst-
  // disarmierung. Der Poll-Loop bleibt unangetastet (5-min-Cycle).
  setTimeout(function () {
    try {
      const s = readState();
      if (s && !s.oneShot52bDone) {
        s.oneShot52bDone = true;
        writeState(s);
        api.runAndNotify('Fix-52-Args korrigiert, Einmal-Runde').catch(function (e) {
          log('Einmal-Runde fehlgeschlagen: ' + ((e && e.message) || e));
        });
      }
    } catch (e2) {
      log('Einmal-Runde-Trigger fehlgeschlagen: ' + ((e2 && e2.message) || e2));
    }
  }, 45000);

  // Fix 91 (SC logs): Beweis-Log-Pull der installierten Session ohne Runde
  // (der Dienst-Start ist hier der Trigger - HTTP-Aufruf von aussen nicht
  // immer verfuegbar). Delay via ctx.oneShotLogPullDelayMs ueberschreibbar.
  setTimeout(function () {
    oneShotLogPull({ persistDir: persistDir, xboxApi: xbox, xboxCfg: xboxCfg() })
      .then(function (r) {
        if (r && r.skipped) return;
        log('Einmal-Log-Pull (' + ((r && r.pfn) || '?') + '): ' + ((r && r.pulled && r.pulled.message) || 'ok'));
      })
      .catch(function (e) { log('Einmal-Log-Pull fehlgeschlagen: ' + ((e && e.message) || e)); });
  }, ctx.oneShotLogPullDelayMs || 60000);

  // Fix 92e (SC logs): Diagnose VOR der Einmal-Runde laufen lassen (20 s
  // nach Start; die Runde kommt erst bei 90 s).
  setTimeout(function () {
    oneShotModsDiag({ persistDir: persistDir, xboxApi: xbox, xboxCfg: xboxCfg() })
      .then(function (r) { if (!r || !r.skipped) log('ModsDiag abgeschlossen (' + ((r && r.pfn) || '?') + ').'); })
      .catch(function (e) { log('ModsDiag fehlgeschlagen: ' + ((e && e.message) || e)); });
  }, ctx.oneShotModsDiagDelayMs || 20000);

  // Fix 92b (SC logs): Einmal-Runde nach diesem Deploy (neuer Flag-Name:
  // der 92-Vorlauf verbrannte sich mit einer Runde, deren mods-Push am
  // TDZ-Fehler scheiterte).
  setTimeout(function () {
    try {
      const s = readState();
      if (s && !s.oneShotModsDiagRoundDone) {
        s.oneShotModsDiagRoundDone = true;
        writeState(s);
        api.runAndNotify('Fix 92 mods-Verzeichnis, Einmal-Runde').catch(function (e) {
          log('Fix-92-Einmal-Runde fehlgeschlagen: ' + ((e && e.message) || e));
        });
      }
    } catch (e2) {
      log('Fix-92-Einmal-Runden-Trigger fehlgeschlagen: ' + ((e2 && e2.message) || e2));
    }
  }, ctx.oneShotModsRoundDelayMs || 90000);

  setTimeout(function () {
    oneShotExistingFiles({ persistDir: persistDir, xboxApi: xbox, xboxCfg: xboxCfg(), appStopDelayMs: ctx.appStopDelayMs })
      .then(function (r) {
        if (!r || r.skipped) return;
        log('Existing-Files: JAR und Config gepusht (' + r.pfn + '), starte Testrunde.');
        api.runAndNotify('Existing-Files Direct-Mode').catch(function (e) {
          log('Existing-Files-Testrunde fehlgeschlagen: ' + ((e && e.message) || e));
        });
      })
      .catch(function (e) { log('Existing-Files-Vorbereitung fehlgeschlagen: ' + ((e && e.message) || e)); });
  }, ctx.oneShotExistingFilesDelayMs || 15000);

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
        enabled: s.enabled, repo: s.repo, game: s.game, runSeconds: s.runSeconds,
        pollMinutes: s.pollMinutes, installedVersion: s.installedVersion,
        running: running, lastRun: s.lastRun || null, retries: s.retries || 0
      };
    },
    setEnabled: function (on) { const s = readState(); s.enabled = Boolean(on); if (s.enabled) s.retries = 0; writeState(s); return this.status(); },
    setSettings: function (patch) {
      const s = readState();
      for (const k of ['game', 'repo', 'runSeconds', 'pollMinutes', 'saveRoot', 'bootSeconds', 'familyFallback']) {
        if (patch && patch[k] !== undefined) s[k] = patch[k];
      }
      writeState(s);
      return this.status();
    }
  };
  return api;
};

module.exports.fix88MarkerSets = FIX88_MARKER_SETS;
module.exports.fix89MarkerSets = FIX89_MARKER_SETS;
module.exports.syncInstalledVersion = syncInstalledVersion;
module.exports.selectTiramisuApp = selectTiramisuApp;
module.exports.oneShotLogPull = oneShotLogPull;
module.exports.oneShotExistingFiles = oneShotExistingFiles;
module.exports.ensureModsPlaceholder = ensureModsPlaceholder;
module.exports.oneShotModsDiag = oneShotModsDiag;
