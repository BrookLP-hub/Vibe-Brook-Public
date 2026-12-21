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

const PORT = Number(process.env.SC_PORT || process.env.PORT || config.port || 8192);

// Der Autoloop sendet NUR per Telegram (sendMessage) - der pollende Bot
// lebt im Hoerbuch-Deployment, beides beißt sich nicht.
const BOT_CFG = {
  token: String(process.env.SC_TG_TOKEN || config.tgToken || '').trim(),
  chatId: String(process.env.SC_TG_CHAT_ID || config.tgChatId || '').trim()
};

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
      json({
        service: 'sc-console',
        xboxConfigured: Boolean(XBOX_CFG.host),
        romDir: XBOX_CFG.romDir,
        tgSendConfigured: Boolean(BOT_CFG.token && BOT_CFG.chatId),
        autoloop: autoloop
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
      const scExe = 'jdk25\\bin\\java.exe';
      const scCp = 'lod-game-ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb.jar;libs/mod-loader-4.3.5.jar;libs/script-recompiler-0.7.11.jar;libs/mogul-dabas-0.0.1.jar;libs/log4j-core-2.26.1.jar;libs/log4j-api-2.26.1.jar;libs/jansi-2.4.3.jar;libs/lwjgl-assimp-3.4.3.jar;libs/lwjgl-mimalloc-3.4.3.jar;libs/lwjgl-openal-3.4.3.jar;libs/lwjgl-opengl-3.4.3.jar;libs/lwjgl-opengles-3.4.3.jar;libs/lwjgl-opus-3.4.3.jar;libs/lwjgl-sdl-3.4.3.jar;libs/lwjgl-shaderc-3.4.3.jar;libs/lwjgl-spvc-3.4.3.jar;libs/lwjgl-stb-3.4.3.jar;libs/lwjgl-3.4.3.jar;libs/joml-1.10.8.jar;libs/discord-game-sdk4j-v1.0.0.jar;libs/gson-2.13.2.jar;libs/slugify-3.0.7.jar;libs/fastutil-8.5.15.jar;libs/json-20250107.jar;libs/opencsv-5.9.jar;libs/java-diff-utils-4.15.jar;libs/commons-io-2.18.0.jar;libs/jsr305-3.0.2.jar;libs/jna-5.16.0.jar;libs/javacv-1.5.13.jar;libs/ffmpeg-8.0.1-1.5.13-windows-x86_64.jar;libs/ffmpeg-8.0.1-1.5.13.jar;libs/javafx-fxml-21.0.1-win.jar;libs/javafx-controls-21.0.1-win.jar;libs/antlr4-4.13.2.jar;libs/jspecify-1.0.0.jar;libs/biz.aQute.bnd.annotation-7.1.0.jar;libs/error_prone_annotations-2.41.0.jar;libs/org.osgi.annotation.bundle-2.0.0.jar;libs/org.osgi.annotation.versioning-1.1.2.jar;libs/kotlin-stdlib-jdk8-1.8.20.jar;libs/commons-text-1.11.0.jar;libs/commons-lang3-3.13.0.jar;libs/commons-beanutils-1.9.4.jar;libs/commons-collections4-4.4.jar;libs/opencv-4.13.0-1.5.13.jar;libs/openblas-0.3.31-1.5.13.jar;libs/flycapture-2.13.3.31-1.5.9.jar;libs/libdc1394-2.2.6-1.5.9.jar;libs/libfreenect-0.5.7-1.5.9.jar;libs/libfreenect2-0.2.0-1.5.9.jar;libs/librealsense-1.12.4-1.5.9.jar;libs/librealsense2-2.53.1-1.5.9.jar;libs/videoinput-0.200-1.5.9.jar;libs/artoolkitplus-2.3.1-1.5.13.jar;libs/tesseract-5.5.2-1.5.13.jar;libs/leptonica-1.87.0-1.5.13.jar;libs/javacpp-1.5.13.jar;libs/javafx-graphics-21.0.1-win.jar;libs/antlr4-runtime-4.13.2.jar;libs/ST4-4.3.4.jar;libs/antlr-runtime-3.5.3.jar;libs/org.abego.treelayout.core-1.0.3.jar;libs/icu4j-72.1.jar;libs/org.osgi.resource-1.0.0.jar;libs/org.osgi.service.serviceloader-1.0.0.jar;libs/kotlin-stdlib-jdk7-1.8.20.jar;libs/kotlin-stdlib-1.8.20.jar;libs/commons-logging-1.2.jar;libs/commons-collections-3.2.2.jar;libs/javafx-base-21.0.1-win.jar;libs/kotlin-stdlib-common-1.8.20.jar;libs/annotations-13.0.jar;libs/lwjgl-assimp-3.4.3-natives-windows.jar;libs/lwjgl-mimalloc-3.4.3-natives-windows.jar;libs/lwjgl-openal-3.4.3-natives-windows.jar;libs/lwjgl-opengl-3.4.3-natives-windows.jar;libs/lwjgl-opengl-3.4.3-natives-linux.jar;libs/lwjgl-opengles-3.4.3-natives-windows.jar;libs/lwjgl-opus-3.4.3-natives-windows.jar;libs/lwjgl-sdl-3.4.3-natives-windows.jar;libs/lwjgl-shaderc-3.4.3-natives-windows.jar;libs/lwjgl-spvc-3.4.3-natives-windows.jar;libs/lwjgl-stb-3.4.3-natives-windows.jar;libs/lwjgl-stb-3.4.3-natives-linux.jar;libs/lwjgl-glfw-3.4.3.jar;libs/lwjgl-glfw-3.4.3-natives-linux.jar;libs/lwjgl-3.4.3-natives-windows.jar;libs/lwjgl-3.4.3-natives-linux.jar;libs/reflections-0.10.2.jar;libs/semver4j-3.1.0.jar;libs/slf4j-nop-2.0.7.jar;libs/commons-cli-1.6.0.jar;libs/disruptor-3.4.4.jar;libs/javassist-3.28.0-GA.jar;libs/slf4j-api-2.0.7.jar';
      const scArgs = (scMode === 'version') ? '-version' : ('-Djoml.fastmath -Djoml.sinLookup -Djoml.useMathFma --add-opens java.base/java.util=ALL-UNNAMED --add-exports java.base/jdk.internal.misc=ALL-UNNAMED --enable-native-access=ALL-UNNAMED -cp ' + scCp + ' legend.game.MainWindows -Xmx2G -ea');
      try {
        fs.mkdirSync(XBOX_CFG.romDir, { recursive: true });
        fs.writeFileSync(path.join(XBOX_CFG.romDir, 'tiramisu_exe.txt'), scExe);
        fs.writeFileSync(path.join(XBOX_CFG.romDir, 'tiramisu_args.txt'), scArgs);
        json({ ok: true, message: 'tiramisu_exe.txt + tiramisu_args.txt im ROM-Ordner' + (scMode === 'version' ? ' (Args: nur -version, Diagnosemodus)' : '') + '. Beide per Pusher in den SC-Spieleordner schieben (Ziel z.B. games/severedchains).' });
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
try {
  autoloopApi = require('./autoloop')({
    persistDir: path.dirname(CONFIG_PATH),
    xboxApi: xboxApi,
    xboxCfg: XBOX_CFG,
    botCfg: BOT_CFG
  });
} catch (err) {
  log('Autoloop konnte nicht gestartet werden: ' + ((err && err.message) || err));
}

server.listen(PORT, function () {
  log('sc-console laeuft auf Port ' + PORT + ' (Konfiguration: ' + CONFIG_PATH + ')');
});
