#!/usr/bin/env node
'use strict';

// sc-console - Xbox-Konsole fur Severed Chains auf Tiramisu (Homedroid).
// Bewusst GETRENNT vom Hoerbuch-Deployment (21.12.): die SC-Seite ist ein
// schnell iterierendes Experimentalfeld mit unbeaufsichtigtem Autoloop
// (WDP-Installationen!), die Hoerbuch-Seite ist stabil und familietauglich.
// Hier laeuft: Xbox-Pusher (WDP: install/launch/logs/browse/screenshot),
// SC-Startdateien, Autoloop (CI-Release beobachten, Runde fahren,
// Telegram-Kurzfassung) und Datei-Download/Vorschau fuer Logs und ROMs.
// Keine Abhaengigkeiten, Node >= 18. Port: SC_PORT || config.port || 8192.

const http = require('http');
const fs = require('fs');
const path = require('path');

// Konfiguration liegt im persistenten Shared-Storage (ueberlebt Redeploys).
const PERSIST_CONFIG_DIR = '/storage/emulated/0/sc-console';
let CONFIG_PATH = process.env.SC_CONFIG || '';
if (!CONFIG_PATH) {
  try {
    fs.mkdirSync(PERSIST_CONFIG_DIR, { recursive: true });
    fs.accessSync(PERSIST_CONFIG_DIR, fs.constants.W_OK);
    CONFIG_PATH = path.join(PERSIST_CONFIG_DIR, 'config.json');
  } catch (err) {
    CONFIG_PATH = path.join(__dirname, 'config.json');
  }
}
let config = {};
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
  if (process.env.SC_STRICT === '1') throw err;
}

const PORT = Number(process.env.SC_PORT || config.port || 8192);

// Der Autoloop sendet NUR per Telegram (sendMessage) - der pollende Bot
// lebt im Hoerbuch-Deployment, beides beißt sich nicht.
const BOT_CFG = {
  token: String(process.env.SC_TG_TOKEN || config.tgToken || '').trim(),
  chatId: String(process.env.SC_TG_CHAT_ID || config.tgChatId || '').trim()
};

const DW1_GITHUB_TOKEN = String(process.env.DW1_GITHUB_TOKEN || config.dw1GithubToken || '').trim();

const XBOX_CFG = {
  host: String(process.env.XBOX_HOST || config.xboxHost || '').trim(),
  user: String(process.env.XBOX_USER || config.xboxUser || '').trim(),
  pass: String(process.env.XBOX_PASS || config.xboxPass || ''),
  romDir: String(process.env.XBOX_ROM_DIR || config.romDir || '/storage/emulated/0/Roms').trim()
};

function log(msg) { console.log(new Date().toISOString(), msg); }
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

function readBody(req) {
  return new Promise(function (resolve) {
    let b = '';
    req.on('data', function (c) { b += c; });
    req.on('end', function () { resolve(b); });
    req.on('error', function () { resolve(''); });
  });
}

const INDEX = path.join(__dirname, 'public', 'index.html');
const xboxApi = require('./xbox');
const scgame = require('./scgame');
const gameArtifact = require('./game-artifact');

try {
  const stagedJar = gameArtifact.stageExistingFilesJar(XBOX_CFG.romDir);
  if (stagedJar) log('SC-Test-JAR bereitgestellt: ' + stagedJar);
} catch (err) {
  log('SC-Test-JAR konnte nicht bereitgestellt werden: ' + String((err && err.message) || err));
}

const server = http.createServer(async function (req, res) {
  const url = new URL(req.url, 'http://localhost');
  function json(obj, code) {
    res.writeHead(code || 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(INDEX).pipe(res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      let autoloop = null;
      try { autoloop = autoloopApi ? autoloopApi.status() : null; } catch (e) {}
      let scuwppAutoloop = null;
      try { scuwppAutoloop = scuwppAutoloopApi ? scuwppAutoloopApi.status() : null; } catch (e) {}
      let dw1Autoloop = null;
      try { dw1Autoloop = dw1AutoloopApi ? dw1AutoloopApi.status() : null; } catch (e) {}
      json({
        service: 'sc-console',
        xboxConfigured: Boolean(XBOX_CFG.host),
        romDir: XBOX_CFG.romDir,
        tgSendConfigured: Boolean(BOT_CFG.token && BOT_CFG.chatId),
        autoloop: autoloop,
        scuwppAutoloop: scuwppAutoloop,
        dw1Autoloop: dw1Autoloop
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/fs') {
      const p = url.searchParams.get('path') || '/';
      let entries = [];
      let writable = false;
      let err = null;
      try {
        entries = fs.readdirSync(p, { withFileTypes: true }).map(function (e) {
          return { name: e.name, dir: e.isDirectory() };
        }).sort(function (a, b) {
          return (Number(b.dir) - Number(a.dir)) || a.name.localeCompare(b.name);
        });
        fs.accessSync(p, fs.constants.W_OK);
        writable = true;
      } catch (e) { err = String((e && e.message) || e); }
      json({ path: path.resolve(p), entries: entries, writable: writable, error: err });
      return;
    }
    const DL_ROOTS = function () {
      var roots = ['/storage/emulated/0/XboxLogs', PERSIST_CONFIG_DIR];
      if (XBOX_CFG && XBOX_CFG.romDir) roots.push(XBOX_CFG.romDir);
      return roots;
    };
    function dlResolve(p) {
      var abs = path.resolve(String(p || ''));
      var roots = DL_ROOTS();
      for (var i = 0; i < roots.length; i++) {
        var r0 = path.resolve(roots[i]);
        if (abs === r0 || abs.indexOf(r0 + path.sep) === 0) return abs;
      }
      return null;
    }
    if (req.method === 'GET' && url.pathname === '/api/download') {
      var absD = dlResolve(url.searchParams.get('path'));
      var asTxtD = url.searchParams.get('txt') === '1';
      if (!absD) return json({ error: 'Pfad nicht erlaubt (nur Roms, XboxLogs, sc-console)' }, 403);
      var stD;
      try { stD = fs.statSync(absD); } catch (e) { return json({ error: 'Datei nicht gefunden' }, 404); }
      if (!stD.isFile()) return json({ error: 'Keine Datei' }, 400);
      var fnD = path.basename(absD).replace(/[^\w .()-]+/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + fnD + (asTxtD ? '.txt' : '') + '"',
        'Content-Length': String(stD.size)
      });
      fs.createReadStream(absD).pipe(res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/file') {
      var absF = dlResolve(url.searchParams.get('path'));
      if (!absF) return json({ error: 'Pfad nicht erlaubt' }, 403);
      var stF;
      try { stF = fs.statSync(absF); } catch (e) { return json({ error: 'Datei nicht gefunden' }, 404); }
      if (!stF.isFile()) return json({ error: 'Keine Datei' }, 400);
      var maxF = 65536;
      var tailF = stF.size > maxF;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-File-Size': String(stF.size), 'X-File-Tailed': tailF ? '1' : '0' });
      if (!tailF) { fs.createReadStream(absF).pipe(res); return; }
      fs.open(absF, 'r', function (e2, fd) {
        if (e2) { res.end('Fehler beim Lesen: ' + String(e2 && e2.message)); return; }
        var bF = Buffer.alloc(maxF);
        fs.read(fd, bF, 0, maxF, stF.size - maxF, function (e3, nF) {
          fs.close(fd, function () {});
          if (e3) { res.end('Fehler beim Lesen: ' + String(e3 && e3.message)); return; }
          res.end(bF.toString('utf8').slice(0, nF));
        });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const name = path.basename(String(url.searchParams.get('name') || 'upload.bin')).replace(/[^A-Za-z0-9._ -]+/g, '_');
      const sub = require('./systems').romFolderFor(name);
      const dir = path.join(XBOX_CFG.romDir, sub || '');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, name);
      await new Promise(function (resolve, reject) {
        const ws = fs.createWriteStream(target);
        req.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        req.pipe(ws);
      });
      const size = fs.statSync(target).size;
      log('Upload empfangen: ' + target + ' (' + size + ' Bytes)');
      json({ ok: true, message: 'Gespeichert als ' + name + ' (' + Math.round(size / 1048576) + ' MiB) in ' + (sub ? XBOX_CFG.romDir + '/' + sub : XBOX_CFG.romDir) });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/delete') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const sub = String((data && data.path) || '').trim();
      const pfn = String((data && data.package) || '').trim();
      const folder = String((data && data.folder) || 'LocalAppData').trim() || 'LocalAppData';
      if (!sub || !pfn) return json({ error: 'Zu loeschender Pfad und Paket fehlen' }, 400);
      try { json(await xboxApi.deleteTree(XBOX_CFG, folder, pfn, sub)); } catch (err) { json({ error: String((err && err.message) || err) }, 500); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/scfiles') {
      const scBody = await readBody(req);
      let scData;
      try { scData = JSON.parse(scBody || '{}'); } catch (err) { scData = {}; }
      const scMode = String((scData && scData.mode) || 'full');
      const scExe = scgame.exe;
      const scArgs = scgame.buildArgs(scMode === 'version' ? 'version' : 'full');
      try {
        fs.mkdirSync(XBOX_CFG.romDir, { recursive: true });
        const scLaunchDir = path.join(XBOX_CFG.romDir, scgame.launchDir);
        fs.mkdirSync(scLaunchDir, { recursive: true });
        fs.writeFileSync(path.join(XBOX_CFG.romDir, 'tiramisu_exe.txt'), scExe);
        fs.writeFileSync(path.join(XBOX_CFG.romDir, 'tiramisu_args.txt'), scArgs);
        fs.writeFileSync(path.join(scLaunchDir, scgame.launchName), scgame.launchContent);
        json({ ok: true, message: 'tiramisu_exe.txt + tiramisu_args.txt + .tiramisu/steam-launch-exe.txt im ROM-Ordner' + (scMode === 'version' ? ' (Args: nur -version, Diagnosemodus)' : '') + '. Dateien und .tiramisu-Ordner per Pusher nach games/severedchains schieben.' });
      } catch (err) { json({ error: String((err && err.message) || err) }, 500); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/launch') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const pfn = String((data && data.package) || '').trim();
      const family = String((data && data.family) || '').trim();
      const rid = String((data && data.rid) || '').trim();
      if (!pfn) return json({ error: 'Paket fehlt' }, 400);
      try { json(await xboxApi.launchApp(XBOX_CFG, rid, family, pfn)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/kill') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const pfn = String((data && data.package) || '').trim();
      if (!pfn) return json({ error: 'Paket fehlt' }, 400);
      try { json(await xboxApi.killApp(XBOX_CFG, pfn)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/ps') {
      try { json(await xboxApi.runningApps(XBOX_CFG)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/screenshot') {
      try {
        const shotFile = await xboxApi.screenshot(XBOX_CFG, path.join(__dirname, '.shot-' + Date.now() + '.png'));
        const data = fs.readFileSync(shotFile);
        try { fs.unlinkSync(shotFile); } catch (e) {}
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
        res.end(data);
      } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/uninstall') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const pfn = String((data && data.package) || '').trim();
      if (!pfn) return json({ error: 'Paket fehlt' }, 400);
      try { json(await xboxApi.uninstallApp(XBOX_CFG, pfn)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/read') {
      const pfn = url.searchParams.get('package') || '';
      const folder = url.searchParams.get('folder') || 'LocalAppData';
      const sub = url.searchParams.get('path') || '';
      const name = url.searchParams.get('name') || '';
      if (!pfn || !name) return json({ error: 'Paket und Dateiname fehlen' }, 400);
      try { json(await xboxApi.readFile(XBOX_CFG, folder, pfn, sub, name)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/logs') {
      const pfn = url.searchParams.get('package') || '';
      if (!pfn) return json({ error: 'Paket fehlt' }, 400);
      if (!XBOX_CFG.host) return json({ error: 'Xbox nicht konfiguriert (Setup-Tab)' }, 400);
      try { json(await xboxApi.pullLogs(XBOX_CFG, pfn)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/knownfolders') {
      if (!XBOX_CFG.host) return json({ error: 'Xbox nicht konfiguriert (Setup-Tab)' }, 400);
      try { json(await xboxApi.listKnownFolders(XBOX_CFG)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/apps') {
      if (!XBOX_CFG.host) return json({ error: 'Xbox nicht konfiguriert (Setup-Tab)' }, 400);
      try { json(await xboxApi.listApps(XBOX_CFG)); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/xbox/files') {
      try { json(await xboxApi.listFiles(XBOX_CFG, url.searchParams.get('folder') || 'LocalAppData', url.searchParams.get('package') || '', url.searchParams.get('path') || '')); } catch (err) { json({ error: String((err && err.message) || err) }, 502); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/push') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const source = String((data && data.source) || '').trim();
      const pfn = String((data && data.package) || '').trim();
      const dest = String((data && data.path) || '').trim();
      const makePath = Boolean(data && data.makePath);
      const folder = String((data && data.folder) || 'LocalAppData').trim() || 'LocalAppData';
      if (!source || !pfn) return json({ error: 'Quelle und Ziel-Paket fehlen' }, 400);
      try { json(await xboxApi.pushPath(XBOX_CFG, source, pfn, dest, makePath, folder)); } catch (err) { json({ error: String((err && err.message) || err) }, 500); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/xbox/install') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const source = String((data && data.source) || '').trim();
      if (!source) return json({ error: 'Quelldatei fehlt' }, 400);
      const files = [source];
      try {
        const sib = fs.readdirSync(path.dirname(source)) || [];
        for (const s of sib) {
          const full = path.join(path.dirname(source), s);
          if (full === source) continue;
          if (/^Microsoft\..+\.(appx|appxbundle)$/i.test(s) || /\.cer$/i.test(s)) files.push(full);
        }
      } catch (err) {}
      try { json(await xboxApi.installAppx(XBOX_CFG, files)); } catch (err) { json({ error: String((err && err.message) || err) }, 500); }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/autoloop/status') {
      json(autoloopApi ? autoloopApi.status() : { error: 'Autoloop nicht initialisiert' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/autoloop/run') {
      if (!autoloopApi) return json({ error: 'Autoloop nicht initialisiert' }, 500);
      const st = autoloopApi.status();
      if (st.running) return json({ error: 'Es laeuft bereits eine Runde' }, 409);
      autoloopApi.runAndNotify('manuell').catch(function (e) { log('Autoloop-Runde fehlgeschlagen: ' + ((e && e.message) || e)); });
      json({ ok: true, message: 'Runde gestartet (Ergebnis per Telegram und unter /api/autoloop/status)', status: st });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/autoloop/settings') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      if (!autoloopApi) return json({ error: 'Autoloop nicht initialisiert' }, 500);
      if (data && data.enabled !== undefined) { autoloopApi.setEnabled(Boolean(data.enabled)); delete data.enabled; }
      if (data && Object.keys(data).length) autoloopApi.setSettings(data);
      json(autoloopApi.status());
      return;
    }
    // ---- SCUWPP-Autoloop (nativer UWP-Host, unabhaengig vom Tiramisu-Loop) ----
    if (req.method === 'GET' && url.pathname === '/api/scuwpp/status') {
      json(scuwppAutoloopApi ? scuwppAutoloopApi.status() : { error: 'SCUWPP-Autoloop nicht initialisiert' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/scuwpp/run') {
      if (!scuwppAutoloopApi) return json({ error: 'SCUWPP-Autoloop nicht initialisiert' }, 500);
      const st = scuwppAutoloopApi.status();
      if (st.running) return json({ error: 'Es laeuft bereits eine SCUWPP-Runde' }, 409);
      scuwppAutoloopApi.runAndNotify('manuell').catch(function (e) { log('SCUWPP-Runde fehlgeschlagen: ' + ((e && e.message) || e)); });
      json({ ok: true, message: 'SCUWPP-Runde gestartet (Ergebnis per Telegram und unter /api/scuwpp/status)', status: st });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/scuwpp/settings') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      if (!scuwppAutoloopApi) return json({ error: 'SCUWPP-Autoloop nicht initialisiert' }, 500);
      if (data && data.enabled !== undefined) { scuwppAutoloopApi.setEnabled(Boolean(data.enabled)); delete data.enabled; }
      if (data && Object.keys(data).length) scuwppAutoloopApi.setSettings(data);
      json(scuwppAutoloopApi.status());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/scuwpp/probes/status') {
      json(scuwppProbeAutoloopApi ? scuwppProbeAutoloopApi.status() : { error: 'SCUWPP-Probe-Autoloop nicht initialisiert' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/scuwpp/probes/run') {
      if (!scuwppProbeAutoloopApi) return json({ error: 'SCUWPP-Probe-Autoloop nicht initialisiert' }, 500);
      const st = scuwppProbeAutoloopApi.status();
      if (st.running) return json({ error: 'Es laeuft bereits eine SCUWPP-Probe-Runde' }, 409);
      scuwppProbeAutoloopApi.runAndNotify('manuell').catch(function (e) { log('SCUWPP-Probe-Runde fehlgeschlagen: ' + ((e && e.message) || e)); });
      json({ ok: true, message: 'SCUWPP-Probe-Runde gestartet', status: st });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/scuwpp/probes/settings') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      if (!scuwppProbeAutoloopApi) return json({ error: 'SCUWPP-Probe-Autoloop nicht initialisiert' }, 500);
      if (data && data.enabled !== undefined) { scuwppProbeAutoloopApi.setEnabled(Boolean(data.enabled)); delete data.enabled; }
      if (data && Object.keys(data).length) scuwppProbeAutoloopApi.setSettings(data);
      json(scuwppProbeAutoloopApi.status());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/dw1/status') {
      json(dw1AutoloopApi ? dw1AutoloopApi.status() : { error: 'DW1-Autoloop nicht initialisiert' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/dw1/run') {
      if (!dw1AutoloopApi) return json({ error: 'DW1-Autoloop nicht initialisiert' }, 500);
      const st = dw1AutoloopApi.status();
      if (st.running) return json({ error: 'Es laeuft bereits eine DW1-Runde' }, 409);
      dw1AutoloopApi.runAndNotify('manuell').catch(function (e) { log('DW1-Runde fehlgeschlagen: ' + ((e && e.message) || e)); });
      json({ ok: true, message: 'DW1-Runde gestartet', status: st });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/dw1/settings') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      if (!dw1AutoloopApi) return json({ error: 'DW1-Autoloop nicht initialisiert' }, 500);
      if (data && data.enabled !== undefined) { dw1AutoloopApi.setEnabled(Boolean(data.enabled)); delete data.enabled; }
      if (data && Object.keys(data).length) dw1AutoloopApi.setSettings(data);
      json(dw1AutoloopApi.status());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/dw1/provision/status') {
      json(dw1ProvisionStatus());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/dw1/provision/run') {
      if (dw1ProvisionRunning) return json({ error: 'Es laeuft bereits eine DW1-Disc-Provisionierung' }, 409);
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { return json({ error: 'Ungueltiges JSON' }, 400); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return json({ error: 'JSON-Objekt erwartet' }, 400);
      const provision = require('./jobs/dw1-disc-provision');
      const profile = String(data.profile || 'SLUS-01032');
      if (!Object.prototype.hasOwnProperty.call(provision.PROFILES, profile)) return json({ error: 'Unbekanntes Disc-Profil' }, 400);
      const id = String(data.id || ('dw1-' + Date.now()));
      if (id.length > 128) return json({ error: 'Job-id ist zu lang' }, 400);
      if (data.sourceDir !== undefined && (typeof data.sourceDir !== 'string' || data.sourceDir.length > 1024)) {
        return json({ error: 'Ungueltiges sourceDir' }, 400);
      }
      if (data.createSynthetic !== undefined && typeof data.createSynthetic !== 'boolean') {
        return json({ error: 'Ungueltiger createSynthetic-Wert' }, 400);
      }
      if (data.createSynthetic === true && profile !== 'SYNTHETIC-2A') {
        return json({ error: 'createSynthetic ist nur fuer SYNTHETIC-2A erlaubt' }, 400);
      }
      const job = { id: id, profile: profile };
      if (data.sourceDir) job.sourceDir = data.sourceDir;
      if (data.createSynthetic === true) job.createSynthetic = true;
      dw1ProvisionRunning = true;
      json({ ok: true, message: 'DW1-Disc-Provisionierung gestartet', status: dw1ProvisionStatus() }, 202);
      runDw1ProvisionJob(job).catch(function (err) {
        log('DW1-Disc-Provisionierung fehlgeschlagen: ' + ((err && err.message) || err));
      }).finally(function () {
        dw1ProvisionRunning = false;
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/settings') {
      json({
        tgTokenSet: Boolean(BOT_CFG.token),
        tgChatId: BOT_CFG.chatId,
        xboxHost: XBOX_CFG.host,
        romDir: XBOX_CFG.romDir,
        xboxUserSet: Boolean(XBOX_CFG.user),
        xboxPassSet: Boolean(XBOX_CFG.pass)
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body || '{}'); } catch (err) { data = {}; }
      const map = { tgToken: 'tgToken', tgChatId: 'tgChatId', xboxHost: 'xboxHost', xboxUser: 'xboxUser', xboxPass: 'xboxPass', romDir: 'romDir' };
      let cfg = {};
      try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (err) {}
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
      let changed = 0;
      for (const k of Object.keys(map)) {
        if (data && Object.prototype.hasOwnProperty.call(data, k)) {
          const v = String(data[k] || '').trim();
          if (v) cfg[map[k]] = v;
          else delete cfg[map[k]];
          changed += 1;
        }
      }
      if (!changed) return json({ error: 'Nichts zu speichern' }, 400);
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
      log('Einstellungen gespeichert, Dienst startet neu');
      json({ ok: true, restart: true, note: 'Gespeichert. Der Dienst startet in Kuerze neu, die Seite laedt gleich wieder.' });
      setTimeout(function () { process.exit(0); }, 900);
      return;
    }
    json({ error: 'Nicht gefunden' }, 404);
  } catch (err) {
    json({ error: String((err && err.message) || err) }, 500);
  }
});

// ---------------- Autoloop (SC-Runde vollautomatisch) ----------------
let autoloopApi = null;
let scuwppAutoloopApi = null;
let scuwppProbeAutoloopApi = null;
let dw1AutoloopApi = null;
let dw1ProvisionRunning = false;
const xboxLock = require('./xbox-lock')(log);
const startupMode = require('./startup-mode');
const scuwppProbeExclusive = startupMode.isScuwppProbeExclusive(path.dirname(CONFIG_PATH));
function startAutoloop() {
  try {
    autoloopApi = require('./autoloop')({
      persistDir: path.dirname(CONFIG_PATH),
      xboxApi: xboxApi,
      xboxCfg: XBOX_CFG,
      botCfg: BOT_CFG,
      acquireXboxLock: xboxLock.acquire
    });
  } catch (err) {
    log('Autoloop konnte nicht gestartet werden: ' + ((err && err.message) || err));
  }
}
function startScuwppAutoloop() {
  try {
    scuwppAutoloopApi = require('./scuwpp-autoloop')({
      persistDir: path.dirname(CONFIG_PATH),
      xboxApi: xboxApi,
      xboxCfg: XBOX_CFG,
      botCfg: BOT_CFG,
      acquireXboxLock: xboxLock.acquire
    });
    log('SCUWPP-Autoloop initialisiert.');
  } catch (err) {
    log('SCUWPP-Autoloop konnte nicht gestartet werden: ' + ((err && err.message) || err));
  }
}
function startScuwppProbeAutoloop() {
  try {
    scuwppProbeAutoloopApi = require('./scuwpp-probe-autoloop')({
      persistDir: path.dirname(CONFIG_PATH),
      xboxApi: xboxApi,
      xboxCfg: XBOX_CFG,
      botCfg: BOT_CFG,
      acquireXboxLock: xboxLock.acquire
    });
    log('SCUWPP-Spike-4-Autoloop initialisiert.');
  } catch (err) {
    log('SCUWPP-Spike-4-Autoloop konnte nicht gestartet werden: ' + ((err && err.message) || err));
  }
}
function startDw1Autoloop() {
  try {
    dw1AutoloopApi = require('./dw1-autoloop')({
      persistDir: path.dirname(CONFIG_PATH),
      xboxApi: xboxApi,
      xboxCfg: XBOX_CFG,
      botCfg: BOT_CFG,
      githubToken: DW1_GITHUB_TOKEN,
      acquireXboxLock: xboxLock.acquire
    });
    log('DW1-Autoloop initialisiert.');
  } catch (err) {
    log('DW1-Autoloop konnte nicht gestartet werden: ' + ((err && err.message) || err));
  }
}
async function runDw1ProvisionJob(job) {
  const out = { job: job, steps: [], started: new Date().toISOString() };
  const result = await require('./jobs/dw1-disc-provision').run({
    persistDir: path.dirname(CONFIG_PATH),
    xboxApi: xboxApi,
    xboxCfg: XBOX_CFG,
    acquireXboxLock: xboxLock.acquire
  }, job, out);
  log('DW1-Disc-Provisionierung abgeschlossen: ' + result.destination);
  return result;
}
function dw1ProvisionStatus() {
  const provision = require('./jobs/dw1-disc-provision');
  let lastRun = null;
  try {
    lastRun = JSON.parse(fs.readFileSync(path.join(path.dirname(CONFIG_PATH), 'dw1-disc-provision-result.json'), 'utf8'));
  } catch (err) {}
  return {
    running: dw1ProvisionRunning,
    lastRun: lastRun,
    sourceRoot: provision.DEFAULT_SOURCE_ROOT,
    profiles: Object.keys(provision.PROFILES)
  };
}
if (scuwppProbeExclusive) log('SCUWPP-Probe exklusiv: SC-Autoloops übersprungen; DW1 nutzt den FIFO-Xbox-Lock.');
if (fs.existsSync(path.join(__dirname, 'jobs', 'pending.json'))) {
  log('Einmal-Job vorhanden: Autoloop erst nach Job-Ende (pending.json -> done)');
} else {
  if (!scuwppProbeExclusive) startAutoloop();
  startScuwppProbeAutoloop();
}
if (!scuwppProbeExclusive) startScuwppAutoloop();
startDw1Autoloop();

// ---------------- Einmal-Job (Redeploy-getriggert, siehe jobs/run-one.js) ----
try {
  const jobRunner = require('./jobs/run-one')({ xboxApi: xboxApi, xboxCfg: XBOX_CFG, persistDir: path.dirname(CONFIG_PATH), acquireXboxLock: xboxLock.acquire });
  jobRunner.run().then(function (r) {
    if (r && r.ran === false) { if (r.error) log('Einmal-Job abgebrochen: ' + r.error); return; }
    log('Einmal-Job fertig: ' + (r.ok ? 'ok' : 'FEHLER: ' + r.error));
    if (!autoloopApi && !startupMode.isScuwppProbeExclusive(path.dirname(CONFIG_PATH))) {
      log('Einmal-Job beendet (pending.json -> done): Autoloop ohne Neustart aktiviert');
      startAutoloop();
    }
    if (!scuwppProbeAutoloopApi) startScuwppProbeAutoloop();
    if (!dw1AutoloopApi) startDw1Autoloop();
  }).catch(function (e) { log('Einmal-Job fehlgeschlagen: ' + ((e && e.message) || e)); });
} catch (err) {
  log('Einmal-Job-Runner nicht verfuegbar: ' + ((err && err.message) || err));
}

server.listen(PORT, function () {
  log('sc-console laeuft auf Port ' + PORT + ' (Konfiguration: ' + CONFIG_PATH + ')');
});
