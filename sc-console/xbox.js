'use strict';

// Xbox-Pusher: spricht mit dem Xbox Device Portal (Dev Mode) ueber dessen
// REST-API. Legt ROM-Ordner als automatisch entpackendes ZIP in die
// LocalState-Struktur einer App und installiert Appx-Pakete.
// Keine Abhaengigkeiten, Node >= 18.

const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function log(msg) { console.log(new Date().toISOString(), '[xbox]', msg); }

const session = { csrfToken: '' };

function requestRaw(cfg, method, urlPath, options, withAuth) {
  return new Promise(function (resolve, reject) {
    const hp = String(cfg.host || '').split(':');
    const baseHeaders = { 'User-Agent': 'hoerbuch-debrid/1.0' };
    if (withAuth && cfg.user) {
      baseHeaders['Authorization'] = 'Basic ' + Buffer.from(String(cfg.user) + ':' + String(cfg.pass || '')).toString('base64');
    }
    if (String(method).toUpperCase() === 'GET') {
      baseHeaders['CSRF-Token'] = session.csrfToken || 'Fetch';
    } else if (session.csrfToken) {
      baseHeaders['X-CSRF-Token'] = session.csrfToken;
    }
    const opts = {
      host: hp[0],
      port: Number(hp[1] || 11443),
      path: urlPath,
      method: method,
      rejectUnauthorized: false,
      headers: Object.assign(baseHeaders, (options && options.headers) || {})
    };
    let out = null;
    const req = https.request(opts, function (res) {
      let data = '';
      if (options && options.outFile && res.statusCode < 400) {
        out = fs.createWriteStream(options.outFile);
        out.on('error', reject);
      }
      res.on('data', function (c) {
        if (!out) {
          data += c;
          return;
        }
        if (!out.write(c)) {
          res.pause();
          out.once('drain', function () { res.resume(); });
        }
      });
      res.on('error', function (err) {
        if (out) out.destroy();
        reject(err);
      });
      res.on('end', function () {
        const cookies = res.headers['set-cookie'] || [];
        const cookieList = Array.isArray(cookies) ? cookies : [cookies];
        for (const c of cookieList) {
          if (String(c).indexOf('CSRF-Token=') === 0) {
            session.csrfToken = String(c).split(';')[0].substring('CSRF-Token='.length);
            log('CSRF-Token aktualisiert');
          }
        }
        if (out) {
          out.end(function () {
            resolve({ status: res.statusCode, body: '', size: fs.statSync(options.outFile).size });
          });
          return;
        }
        if (res.statusCode >= 400) reject(new Error('Portal HTTP ' + res.statusCode + ': ' + data.slice(0, 200)));
        else resolve({ status: res.statusCode, body: data });
      });
    });
    req.on('error', function (err) {
      if (out) out.destroy();
      reject(err);
    });
    req.setTimeout(600000, function () { req.destroy(new Error('Timeout beim Xbox-Portal')); });
    const fileParts = (options && options.files && options.files.length) ? options.files : ((options && options.filePath) ? [{ path: options.filePath, pre: options.pre, post: options.post }] : null);
    if (fileParts) {
      let fi = 0;
      const sendNext = function () {
        if (fi >= fileParts.length) {
          if (options && options.final) req.write(options.final);
          req.end();
          return;
        }
        const part = fileParts[fi];
        fi += 1;
        if (part.pre) req.write(part.pre);
        const rs = fs.createReadStream(part.path);
        rs.on('data', function (chunk) {
          if (!req.write(chunk)) {
            rs.pause();
            req.once('drain', function () { rs.resume(); });
          }
        });
        rs.on('end', function () {
          if (part.post) req.write(part.post);
          sendNext();
        });
        rs.on('error', reject);
      };
      sendNext();
    } else {
      if (options && options.body) req.write(options.body);
      req.end();
    }
  });
}

function enc(v) { return encodeURIComponent(String(v)); }

function normalizeDest(dest, forBrowse, folder) {
  const isLocal = !folder || folder === 'LocalAppData';
  let d = String(dest || '').trim().replace(/\/+/g, '/');
  if (!isLocal) {
    if (d === '') return '';
    if (d.charAt(0) !== '/') d = '/' + d;
    return d;
  }
  if (forBrowse && d === '') return '/LocalState';
  if (d === '/') return '/';
  if (d && d.charAt(0) !== '/') d = '/' + d;
  if (d.indexOf('/LocalState') !== 0) d = '/LocalState' + d;
  return d;
}

function sanitizeName(n) {
  return String(n || 'push').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'push';
}

async function request(cfg, method, urlPath, options) {
  try {
    return await requestRaw(cfg, method, urlPath, options, true);
  } catch (err) {
    const m = /HTTP 40[13]/.exec(String((err && err.message) || ''));
    if (cfg.user && m) {
      log('Auth abgelehnt, wiederhole ohne Zugangsdaten');
      return await requestRaw(cfg, method, urlPath, options, false);
    }
    throw err;
  }
}

async function listApps(cfg) {
  const r = await request(cfg, 'GET', '/api/app/packagemanager/packages');
  let parsed = {};
  try { parsed = JSON.parse(r.body || '{}'); } catch (e) {}
  const raw = parsed.InstalledPackages || parsed.installedPackages || [];
  if (raw.length) log('Pkg-Muster: ' + JSON.stringify(raw[0]).slice(0, 400));
  const apps = raw.map(function (it) {
    const full = it.PackageFullName || it.packageFullName || it.FullName || '';
    const name = it.Name || it.PackageName || (full ? String(full).split('_')[0] : '(unbekannt)');
    const family = it.PackageFamilyName || it.packageFamilyName || '';
    const rid = it.PackageRelativeId || it.packageRelativeId || '';
    return { name: name, fullName: full, familyName: family, rid: rid };
  }).filter(function (a) { return a.fullName; });
  return { apps: apps };
}

async function listKnownFolders(cfg) {
  const r = await request(cfg, 'GET', '/api/filesystem/apps/knownfolders');
  let parsed = {};
  try { parsed = JSON.parse(r.body || '{}'); } catch (e) {}
  const folders = parsed.KnownFolders || parsed.knownFolders || [];
  log('Verfuegbare bekannte Ordner: ' + folders.join(', '));
  return { folders: folders };
}

async function listFiles(cfg, folder, pfn, sub) {
  const kf = folder || 'LocalAppData';
  let sub2 = normalizeDest(sub, true, kf);
  let p = '/api/filesystem/apps/files?knownfolderid=' + enc(kf);
  if (kf === 'LocalAppData') p += '&packagefullname=' + enc(pfn);
  if (sub2) p += '&path=' + enc(sub2);
  const r = await request(cfg, 'GET', p);
  let parsed = {};
  try { parsed = JSON.parse(r.body || '{}'); } catch (e) {}
  const items = parsed.Items || parsed.items || [];
  log('Browse [' + kf + '] ' + (sub2 || 'Root') + ': ' + items.length + ' Eintraege');
  if (items.length) log('Item-Muster: ' + JSON.stringify(items[0]).slice(0, 250));
  return { path: sub2 || '', items: items };
}

async function deleteFile(cfg, folder, pfn, sub, fileName) {
  const kf = folder || 'LocalAppData';
  let sub2 = normalizeDest(sub, false, kf);
  let p = '/api/filesystem/apps/file?knownfolderid=' + enc(kf) + '&filename=' + enc(fileName);
  if (kf === 'LocalAppData') p += '&packagefullname=' + enc(pfn);
  if (sub2) p += '&path=' + enc(sub2);
  return await request(cfg, 'DELETE', p);
}

async function deleteTree(cfg, folder, pfn, sub) {
  const kf = folder || 'LocalAppData';
  const files = [];
  let folders = 0;
  const queue = [normalizeDest(sub, false, kf)];
  while (queue.length) {
    const cur = queue.shift();
    const list = await listFiles(cfg, kf, pfn, cur);
    for (const it of (list.items || [])) {
      const isFile = (it.Type === 32) || ((it.FileSize !== undefined && it.FileSize !== null) && it.Type !== 16);
      if (isFile) {
        files.push({ path: cur, name: it.Name });
      } else if (it.SubPath) {
        const parts = String(it.SubPath).split('\\').join('/').split('/').filter(Boolean);
        const leaf = parts.length ? parts[parts.length - 1] : String(it.Name || '');
        folders += 1;
        queue.push((cur || '') + '/' + leaf);
      }
    }
  }
  let deleted = 0;
  let failed = 0;
  const work = async function () {
    for (;;) {
      const f = files.pop();
      if (!f) return;
      try { await deleteFile(cfg, kf, pfn, f.path, f.name); deleted += 1; }
      catch (e) { failed += 1; }
    }
  };
  const workers = [];
  for (let i = 0; i < 8; i++) workers.push(work());
  await Promise.all(workers);
  log('Loeschen: ' + deleted + ' Dateien (' + failed + ' Fehler), ' + folders + ' Ordner leer');
  return { ok: true, deleted: deleted, failed: failed, folders: folders, message: deleted + ' Dateien geloescht' + (failed ? (', ' + failed + ' Fehler') : '') + '. Ordner-Huellen bleiben als leere Verzeichnisse stehen (API kennt kein Ordner-Loeschen), stoeren den Texture-Loader nicht.' };
}

// ---------- minimales ZIP-Archiv (Methode STORE, ohne Kompression) ----------

const CRC_TABLE = (function () {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32Update(crc, buf) {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}

function crc32File(file) {
  return new Promise(function (resolve, reject) {
    const rs = fs.createReadStream(file);
    if (typeof zlib.crc32 === 'function') {
      let crc = 0;
      rs.on('data', function (chunk) { crc = zlib.crc32(chunk, crc); });
      rs.on('end', function () { resolve(crc >>> 0); });
    } else {
      let crc = 0xffffffff;
      rs.on('data', function (chunk) { crc = crc32Update(crc, chunk); });
      rs.on('end', function () { resolve((crc ^ 0xffffffff) >>> 0); });
    }
    rs.on('error', reject);
  });
}

async function collectFiles(dir, prefix) {
  const out = [];
  async function walk(d, r) {
    const entries = await fs.promises.readdir(d, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(d, e.name);
      const name = r ? r + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(full, name);
      else if (e.isFile()) out.push({ full: full, name: name });
    }
  }
  await walk(dir, prefix || '');
  return out;
}

async function buildZip(outFile, entries, onFile) {
  const fd = fs.openSync(outFile, 'w');
  const write = function (buf, position) {
    let written = 0;
    while (written < buf.length) {
      const count = fs.writeSync(fd, buf, written, buf.length - written, position === undefined || position === null ? null : position + written);
      if (count <= 0) throw new Error('ZIP-Schreibfehler');
      written += count;
    }
  };
  const central = [];
  const buffer = Buffer.alloc(1024 * 1024);
  const nativeCrc = typeof zlib.crc32 === 'function';
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
  try {
    for (let index = 0; index < entries.length; index++) {
      if (index > 0 && index % 64 === 0) await new Promise(function (resolve) { setImmediate(resolve); });
      const e = entries[index];
      const stat = fs.statSync(e.full);
      const nameBuf = Buffer.from(e.name, 'utf8');
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(0x800, 6);
      head.writeUInt16LE(0, 8);
      head.writeUInt16LE(dosTime, 10);
      head.writeUInt16LE(dosDate, 12);
      head.writeUInt32LE(stat.size, 18);
      head.writeUInt32LE(stat.size, 22);
      head.writeUInt16LE(nameBuf.length, 26);
      head.writeUInt16LE(0, 28);
      const localOffset = offset;
      write(head);
      write(nameBuf);
      offset += 30 + nameBuf.length;
      const input = fs.openSync(e.full, 'r');
      let crc = nativeCrc ? 0 : 0xffffffff;
      try {
        for (;;) {
          const count = fs.readSync(input, buffer, 0, buffer.length, null);
          if (!count) break;
          const chunk = buffer.subarray(0, count);
          crc = nativeCrc ? zlib.crc32(chunk, crc) : crc32Update(crc, chunk);
          write(chunk);
        }
      } finally {
        fs.closeSync(input);
      }
      crc = nativeCrc ? (crc >>> 0) : ((crc ^ 0xffffffff) >>> 0);
      const crcBuf = Buffer.alloc(4);
      crcBuf.writeUInt32LE(crc, 0);
      write(crcBuf, localOffset + 14);
      offset += stat.size;
      central.push({ nameBuf: nameBuf, crc: crc, size: stat.size, offset: localOffset });
      if (onFile) onFile(e.name);
    }
    const centralStart = offset;
    for (const c of central) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x800, 8);
      cd.writeUInt16LE(0, 10);
      cd.writeUInt16LE(dosTime, 12);
      cd.writeUInt16LE(dosDate, 14);
      cd.writeUInt32LE(c.crc, 16);
      cd.writeUInt32LE(c.size, 20);
      cd.writeUInt32LE(c.size, 24);
      cd.writeUInt16LE(c.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0, 38);
      cd.writeUInt32LE(c.offset, 42);
      write(cd);
      write(c.nameBuf);
      offset += 46 + c.nameBuf.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(offset - centralStart, 12);
    end.writeUInt32LE(centralStart, 16);
    end.writeUInt16LE(0, 20);
    write(end);
  } finally {
    fs.closeSync(fd);
  }
}

async function uploadFile(cfg, folder, pfn, dest, fileName, filePath, extract) {
  const kf = folder || 'LocalAppData';
  const boundary = 'xboxpush' + Date.now();
  const pre = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + fileName + '"; filename="' + fileName + '"\r\nContent-Type: application/octet-stream\r\n\r\n');
  const post = Buffer.from('\r\n--' + boundary + '--\r\n');
  const size = fs.statSync(filePath).size;
  let dest2 = normalizeDest(dest, false, kf);
  let p = '/api/filesystem/apps/file?knownfolderid=' + enc(kf) + '&extract=' + (extract ? 'true' : 'false');
  if (kf === 'LocalAppData') p += '&packagefullname=' + enc(pfn);
  if (dest2) p += '&path=' + enc(dest2);
  return await request(cfg, 'POST', p, {
    filePath: filePath,
    pre: pre,
    post: post,
    headers: {
      'Content-Type': 'multipart/form-data; boundary=' + boundary,
      'Content-Length': String(pre.length + size + post.length)
    }
  });
}

async function installAppx(cfg, filePaths) {
  const list = (Array.isArray(filePaths) ? filePaths : [filePaths]).filter(Boolean);
  if (!list.length) throw new Error('Keine Datei angegeben');
  const main = path.basename(list[0]);
  const boundary = 'xboxinstall' + Date.now();
  const files = [];
  let total = 0;
  for (const fp of list) {
    const fname = path.basename(fp);
    const part = {
      path: fp,
      pre: Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + fname + '"; filename="' + fname + '"\r\nContent-Type: application/octet-stream\r\n\r\n'),
      post: Buffer.from('\r\n')
    };
    files.push(part);
    total += part.pre.length + part.post.length + fs.statSync(fp).size;
  }
  const final = Buffer.from('--' + boundary + '--\r\n');
  total += final.length;
  const r = await request(cfg, 'POST', '/api/app/packagemanager/package?package=' + enc(main), {
    files: files,
    final: final,
    headers: {
      'Content-Type': 'multipart/form-data; boundary=' + boundary,
      'Content-Length': String(total)
    }
  });
  log('Appx-Upload abgeschlossen: ' + list.map(function (p) { return path.basename(p); }).join(', '));
  let state = null;
  // .243: Die WDP meldet den Installationsstatus die ersten Sekunden oft
  // noch als leeres {} - "undefined" darf NICHT sofort abbrechen, sondern
  // wird bis zu 10x toleriert (30 s), overall max. 40x pollen (2 min).
  let undefStreak = 0;
  for (let i = 0; i < 40; i++) {
    await new Promise(function (resolve) { setTimeout(resolve, 3000); });
    try { state = await installState(cfg); } catch (e) { break; }
    const sc = (state && (state.Code !== undefined ? state.Code : state.code));
    log('Install-State: ' + JSON.stringify(state).slice(0, 2000));
    if (sc === undefined) {
      undefStreak += 1;
      if (undefStreak >= 10) break;
      continue;
    }
    undefStreak = 0;
    if (sc === 0 || sc === 80 || (typeof sc === 'number' && sc < 0)) break;
  }
  const sc = (state && (state.Code !== undefined ? state.Code : state.code));
  if (sc === 0) return { ok: true, message: main + ' installiert (State Code 0)' };
  return { ok: false, message: main + ' hochgeladen. Installationsstatus: ' + JSON.stringify(state).slice(0, 2000) };
}

async function installState(cfg) {
  const r = await request(cfg, 'GET', '/api/app/packagemanager/state');
  let parsed = null;
  try { parsed = JSON.parse(r.body || '{}'); } catch (e) { parsed = null; }
  return parsed || { Code: undefined, raw: String(r.body).slice(0, 160) };
}

async function launchApp(cfg, rid, family, pfn) {
  const appId = String(rid || '') || (String(family || '') + '!App');
  const p = '/api/taskmanager/app?appid=' + enc(Buffer.from(appId).toString('base64')) + '&package=' + enc(Buffer.from(pfn).toString('base64'));
  try {
    const r = await request(cfg, 'POST', p, { headers: { 'Content-Length': '0' } });
    log('App gestartet: ' + appId);
    return { ok: true, message: 'Startbefehl an ' + appId + ' gesendet (HTTP ' + r.status + ')' };
  } catch (err) {
    log('Start fehlgeschlagen fuer ' + appId + ': ' + String((err && err.message) || err));
    throw new Error(String((err && err.message) || err) + ' — Tipps: App vorher manuell aus dem Dev Home starten; Xbox-Profil angemeldet? "Treat UWP apps as games" an? Gegebenenfalls deinstallieren und neu installieren.');
  }
}

async function readFile(cfg, folder, pfn, sub, fileName) {
  const kf = folder || 'LocalAppData';
  let sub2 = normalizeDest(sub, false, kf);
  let p = '/api/filesystem/apps/file?knownfolderid=' + enc(kf) + '&filename=' + enc(fileName);
  if (kf === 'LocalAppData') p += '&packagefullname=' + enc(pfn);
  if (sub2) p += '&path=' + enc(sub2);
  const r = await request(cfg, 'GET', p);
  const body = String(r.body || '');
  log('Datei gelesen: ' + fileName + ' (' + body.length + ' Zeichen)');
  return { name: fileName, size: body.length, content: body.length > 65536 ? body.substring(body.length - 65536) : body };
}

async function uninstallApp(cfg, pfn) {
  const r = await request(cfg, 'DELETE', '/api/app/packagemanager/package?package=' + enc(pfn));
  log('App deinstalliert: ' + pfn + ' (HTTP ' + r.status + ')');
  return { ok: true, message: 'Deinstallationsbefehl fuer ' + pfn + ' gesendet (HTTP ' + r.status + ')' };
}

async function killApp(cfg, pfn) {
  const p = '/api/taskmanager/app?package=' + enc(Buffer.from(pfn).toString('base64')) + '&forcestop=' + enc('yes');
  const r = await request(cfg, 'DELETE', p);
  log('App gestoppt: ' + pfn);
  return { ok: true, message: 'Stoppbefehl an ' + pfn + ' gesendet (HTTP ' + r.status + ')' };
}

async function runningApps(cfg) {
  const r = await request(cfg, 'GET', '/api/taskmanager/list');
  let parsed = {};
  try { parsed = JSON.parse(r.body || '{}'); } catch (e) {}
  const arr = parsed.Processes || parsed.processes || [];
  const apps = arr.map(function (x) {
    return { name: x.Name || x.ImageName || x.name || '', id: x.PackageFullName || x.packageFullName || '' };
  }).filter(function (a) { return a.id || a.name; });
  log('Laufende Apps: ' + apps.length);
  return { apps: apps };
}

function screenshot(cfg, outFile) {
  return new Promise(function (resolve, reject) {
    const hp = String(cfg.host || '').split(':');
    const headers = { 'CSRF-Token': session.csrfToken || 'Fetch' };
    if (cfg.user) {
      headers['Authorization'] = 'Basic ' + Buffer.from(String(cfg.user) + ':' + String(cfg.pass || '')).toString('base64');
    }
    const opts = {
      host: hp[0],
      port: Number(hp[1] || 11443),
      path: '/ext/screenshot',
      method: 'GET',
      rejectUnauthorized: false,
      headers: headers
    };
    const req = https.request(opts, function (res) {
      if (res.statusCode >= 400) {
        let d = '';
        res.on('data', function (c) { d += c; });
        res.on('end', function () { reject(new Error('Screenshot HTTP ' + res.statusCode + ': ' + d.slice(0, 120))); });
        return;
      }
      const ws = fs.createWriteStream(outFile);
      res.pipe(ws);
      ws.on('finish', function () { log('Screenshot gespeichert: ' + outFile); resolve(outFile); });
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

async function pushPath(cfg, source, pfn, dest, makePath, folder) {
  const kf = folder || 'LocalAppData';
  const st = fs.statSync(source);
  const t0 = Date.now();
  if (st.isFile()) {
    if (makePath) throw new Error('Ordnerstruktur anlegen funktioniert nur mit einem Ordner als Quelle');
    const isZip = /\.zip$/i.test(path.basename(source));
    await uploadFile(cfg, kf, pfn, dest, path.basename(source), source, isZip);
    if (isZip) log('ZIP mit Auto-Entpacken gepusht: ' + path.basename(source));
    return { ok: true, message: 'Datei ' + path.basename(source) + ' uebertragen (' + Math.round(st.size / 1048576) + ' MiB, ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)' };
  }
  const folderName = sanitizeName(path.basename(source));
  let entries;
  let uploadDest = dest;
  if (makePath) {
    const nd = normalizeDest(dest, false, kf);
    const rel = (kf === 'LocalAppData') ? nd.substring('/LocalState'.length).replace(/^\/+/, '') : nd.replace(/^\/+/, '');
    const prefix = (rel ? rel + '/' : '') + folderName;
    entries = await collectFiles(source, prefix);
    uploadDest = '';
    log('Ordnerstruktur im ZIP angelegt: ' + prefix);
  } else {
    entries = await collectFiles(source, folderName);
  }
  if (!entries.length) throw new Error('Ordner ist leer: ' + source);
  let total = 0;
  for (const e of entries) total += (await fs.promises.stat(e.full)).size;
  const temp = path.join(__dirname, '.push-' + Date.now() + '.zip');
  await buildZip(temp, entries);
  const zipName = folderName + '.zip';
  try {
    await uploadFile(cfg, kf, pfn, uploadDest, zipName, temp, true);
  } finally {
    try { fs.unlinkSync(temp); } catch (e) {}
  }
  log('Push: ' + entries.length + ' Dateien nach ' + (dest || 'LocalState') + ' von ' + pfn);
  return {
    ok: true,
    message: entries.length + ' Dateien (' + Math.round(total / 1048576) + ' MiB) als ' + zipName + ' uebertragen (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s). Die Xbox entpackt jetzt' + (makePath ? ' und legt die Ziel-Ordnerstruktur im LocalState neu an.' : ', Ordnername dort: ' + folderName + '.')
  };
}

async function readFileFull(cfg, folder, pfn, sub, fileName, outFile) {
  const kf = folder || 'LocalAppData';
  let sub2 = normalizeDest(sub, false, kf);
  let p = '/api/filesystem/apps/file?knownfolderid=' + enc(kf) + '&filename=' + enc(fileName);
  if (kf === 'LocalAppData') p += '&packagefullname=' + enc(pfn);
  if (sub2) p += '&path=' + enc(sub2);
  const r = await request(cfg, 'GET', p, outFile ? { outFile: outFile } : undefined);
  if (outFile) return { size: r.size, local: outFile };
  return String(r.body || '');
}

function writeLogSidecars(local, size) {
  if (size <= 262144) return { tailLocal: null, chunkLocals: [] };
  const fh = fs.openSync(local, 'r');
  const chunkLocals = [];
  let tailLocal = null;
  try {
    const tailLength = Math.min(size, 262144);
    const tail = Buffer.alloc(tailLength);
    fs.readSync(fh, tail, 0, tailLength, size - tailLength);
    const newline = tail.indexOf(0x0a);
    tailLocal = local + '.tail256k.txt';
    fs.writeFileSync(tailLocal, newline >= 0 ? tail.subarray(newline + 1) : tail);
    let offset = 0;
    let index = 0;
    while (offset < size) {
      let end = Math.min(offset + 262144, size);
      if (end < size) {
        const next = Buffer.alloc(1);
        while (end > offset) {
          fs.readSync(fh, next, 0, 1, end);
          if ((next[0] & 0xC0) !== 0x80) break;
          end--;
        }
      }
      const length = end - offset;
      const chunk = Buffer.alloc(length);
      fs.readSync(fh, chunk, 0, length, offset);
      const chunkLocal = local + '.chunk' + String(index).padStart(3, '0') + '.txt';
      fs.writeFileSync(chunkLocal, chunk);
      chunkLocals.push(chunkLocal);
      offset = end;
      index++;
    }
  } finally {
    fs.closeSync(fh);
  }
  return { tailLocal: tailLocal, chunkLocals: chunkLocals };
}

// Logs von der Xbox auf den Homedroid ziehen (Tiramisu/SC-Diagnose).
async function pullLogs(cfg, pfn, saveRoot) {
  // .256 FIX 53: Der CRT-VFS-Schatten hat ein UEBERGEORDNETES Verzeichnis:
  // Gast-Schreibzugriffe auf Z:\<datei> landen als drive_c/_z_write/<datei> auf
  // dem Host. Das -Xlog der Fix-52-Args schreibt nach Z:/jvm.log =>
  // drive_c/_z_write/jvm.log. Bis .255 scannte der Pull nur
  // _z_write/jdk25/bin - das Beweisfile lief der 18:07-Runde durch. Diese
  // erreichte die Classlib-Init (zip.dll-Bind im tiramisu.log) - laut
  // hotspot threads.cpp:490 laeuft LogConfiguration::initialize VOR
  // Arguments::parse, das File-Open MUSS also erfolgreich gewesen sein.
  // Dynamischer Verzeichnis-Scan: Die festen Tiramisu-Pfade bleiben als Seeds,
  // aber jedes andere Paket (z.B. SCUWPP-Probe mit SDL_GetPrefPath-Unterordnern)
  // wird per BFS bis Tiefe 3 vollstaendig durchsucht. So findet der Pull Logs
  // in beliebigen LocalState-Unterverzeichnissen des gewaehlten Pakets.
  const seedDirs = [
    '',
    'drive_c',
    'drive_c/_z_write',
    'drive_c/_z_write/jdk25/bin',
    'drive_c/_z_write/logs',
    'drive_c/_z_write/crash-reports',
    'drive_c/Temp',
    'games/severedchains',
    'games/severedchains/logs'
  ];
  const MAX_DEPTH = 3;
  const MAX_DIRS = 60;
  const scanDirs = [];
  const seen = {};
  const queue = seedDirs.map(function (sub) { return { sub: sub, depth: sub ? sub.split('/').length : 0 }; });
  for (const s of queue) seen[s.sub] = true;
  while (queue.length && scanDirs.length < MAX_DIRS) {
    const d = queue.shift();
    scanDirs.push(d);
    if (d.depth >= MAX_DEPTH) continue;
    try {
      const lst = await listFiles(cfg, 'LocalAppData', pfn, d.sub);
      const arr = Array.isArray(lst) ? lst : ((lst && (lst.items || lst.files || lst.Entries)) || []);
      for (const e of arr) {
        const nm = String((e && (e.name || e.Name || e.FileName)) || '');
        const t = (e && (e.type !== undefined ? e.type : e.Type));
        const isDir = t !== undefined && Number(t) === 16;  // FILE_ATTRIBUTE_DIRECTORY
        if (!nm || !isDir) continue;
        const child = (d.sub ? d.sub + '/' : '') + nm;
        if (seen[child]) continue;
        seen[child] = true;
        queue.push({ sub: child, depth: d.depth + 1 });
      }
    } catch (e) { /* unlesbare Zweige ueberspringen */ }
  }
  log('Pull: scanne ' + scanDirs.length + ' Verzeichnisse (dynamisch, Tiefe <= ' + MAX_DEPTH + ')');
  const wanted = [
    { sub: '', name: 'tiramisu.log' },
    { sub: 'drive_c/_z_write/jdk25/bin', name: 'tiramisu_startup_crash.log' }
  ];
  for (const d of scanDirs) {
    try {
      const lst = await listFiles(cfg, 'LocalAppData', pfn, d.sub);
      const arr = Array.isArray(lst) ? lst : ((lst && (lst.items || lst.files || lst.Entries)) || []);
      for (const e of arr) {
        const nm = String((e && (e.name || e.Name || e.FileName)) || '');
        const t = (e && (e.type !== undefined ? e.type : e.Type));
        const isFile = !e || t === undefined || Number(t) === 32;
        if (!nm || !isFile) continue;
        if (/\.log$/i.test(nm) || /^hs_err_pid/i.test(nm) || /^jvm-diag/i.test(nm) || nm === '_z_whiteouts.idx') {
          if (!wanted.some(function (w) { return w.sub === d.sub && w.name === nm; })) {
            wanted.push({ sub: d.sub, name: nm });
          }
        }
      }
    } catch (e) { log('Pull: Browse fehlgeschlagen (' + (d.sub || '/LocalState') + '): ' + String((e && e.message) || e).slice(0, 180)); }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let outDir = path.join(saveRoot || '/storage/emulated/0/XboxLogs', stamp);
  try { fs.mkdirSync(outDir, { recursive: true }); }
  catch (e) {
    outDir = path.join(__dirname, 'xbox-logs', stamp);
    fs.mkdirSync(outDir, { recursive: true });
  }
  const files = [];
  for (const w of wanted) {
    try {
      const safe = sanitizeName((w.sub ? w.sub.replace(/\//g, '__') + '__' : '') + w.name);
      const local = path.join(outDir, safe);
      const downloaded = await readFileFull(cfg, 'LocalAppData', pfn, w.sub, w.name, local);
      const sidecars = writeLogSidecars(local, downloaded.size);
      if (sidecars.tailLocal) log('Log-Tail gesichert: ' + sidecars.tailLocal);
      if (sidecars.chunkLocals.length) {
        log('Log-Chunks gesichert: ' + sidecars.chunkLocals.length + ' -> ' + local + '.chunk*.txt');
      }
      files.push({ name: w.name, sub: w.sub || 'LocalState', size: downloaded.size, local: local, tailLocal: sidecars.tailLocal, chunkLocals: sidecars.chunkLocals, ok: true });
      log('Log gesichert: ' + w.name + ' -> ' + local);
    } catch (e) {
      files.push({ name: w.name, sub: w.sub || 'LocalState', error: String((e && e.message) || e), ok: false });
      log('Pull: ' + w.name + ' FEHLGESCHLAGEN: ' + String((e && e.message) || e).slice(0, 180));
    }
  }
  const okCount = files.filter(function (f) { return f.ok; }).length;
  return { ok: okCount > 0, dir: outDir, files: files, message: (okCount ? okCount + ' Log-Datei(en) gesichert in ' : 'KEINE Log-Dateien gesichert (alle Leseversuche fehlgeschlagen), Ordner ') + outDir };
}

async function pushEntries(cfg, entries, pfn, dest, options) {
  const opts = options || {};
  const maxCount = Number(opts.maxCount || 40000);
  const maxBytes = Number(opts.maxBytes || 1073741824);
  const markerPolls = Number(opts.markerPolls || 24);
  const token = sanitizeName(opts.token || String(Date.now()));
  const markerDir = String(opts.markerDir || '').replace(/^\/+|\/+$/g, '');
  const markerSub = String(dest || '') + (markerDir ? '/' + markerDir : '');
  const markerFile = path.join(__dirname, '.push-marker-' + process.pid + '-' + token + '.txt');
  const assumedChunks = new Set((opts.assumeConfirmedChunks || []).map(Number));
  const splitChunks = new Set((opts.splitChunks || []).map(Number));
  const subchunkMaxCount = Number(opts.subchunkMaxCount || 2000);
  const subchunkMaxBytes = Number(opts.subchunkMaxBytes || 33554432);
  fs.writeFileSync(markerFile, 'ok\n');
  const markers = [];
  const failedChunks = [];
  const failedParts = [];
  const assumed = [];
  let confirmedChunks = 0;
  let uploadSerial = 0;
  let chunk = [];
  let chunkBytes = 0;
  let chunkIndex = 0;
  let totalBytes = 0;
  const hasMarker = async function (markerLeaf) {
    try {
      const listing = await listFiles(cfg, 'LocalAppData', pfn, markerSub);
      const items = Array.isArray(listing) ? listing : ((listing && (listing.items || listing.files || listing.Entries)) || []);
      return items.some(function (e) { return String((e && (e.name || e.Name || e.Id)) || '') === markerLeaf; });
    } catch (e) { return false; }
  };
  const split = async function (entriesToSplit) {
    const parts = [];
    let part = [];
    let partBytes = 0;
    for (const entry of entriesToSplit) {
      const size = (await fs.promises.stat(entry.full)).size;
      if (part.length && (part.length >= subchunkMaxCount || partBytes + size > subchunkMaxBytes)) {
        parts.push(part);
        part = [];
        partBytes = 0;
      }
      part.push(entry);
      partBytes += size;
    }
    if (part.length) parts.push(part);
    return parts;
  };
  const upload = async function (part, markerLeaf, label) {
    const markerName = (markerDir ? markerDir + '/' : '') + markerLeaf;
    const zipEntries = part.concat([{ full: markerFile, name: markerName }]);
    const temp = path.join(__dirname, '.push-' + Date.now() + '-' + (++uploadSerial) + '.zip');
    const zipName = markerLeaf.replace(/\.txt$/, '.zip');
    try {
      let zipped = 0;
      await buildZip(temp, zipEntries, function () {
        zipped += 1;
        if (zipped % 5000 === 0) log('ZIP-Chunk ' + label + ': ' + zipped + '/' + zipEntries.length + ' Dateien');
      });
      await uploadFile(cfg, 'LocalAppData', pfn, dest, zipName, temp, true);
      let found = false;
      for (let poll = 0; poll < markerPolls && !found; poll++) {
        if (poll > 0) await new Promise(function (resolve) { setTimeout(resolve, 5000); });
        found = await hasMarker(markerLeaf);
      }
      if (!found) {
        log('Push-Chunk ' + label + ' nicht bestaetigt und uebersprungen: ' + part.length + ' Dateien');
        return false;
      }
      markers.push({ sub: markerSub, name: markerLeaf });
      log('Push-Chunk ' + label + ' bestaetigt: ' + part.length + ' Dateien');
      return true;
    } finally {
      try { fs.unlinkSync(temp); } catch (e) {}
    }
  };
  const confirm = async function (part, markerLeaf, label) {
    if (opts.resume && await hasMarker(markerLeaf)) {
      markers.push({ sub: markerSub, name: markerLeaf });
      log('Push-Chunk ' + label + ' bereits bestaetigt: ' + part.length + ' Dateien');
      return true;
    }
    return await upload(part, markerLeaf, label);
  };
  const flush = async function () {
    if (!chunk.length) return;
    chunkIndex += 1;
    const current = chunk;
    chunk = [];
    chunkBytes = 0;
    if (opts.resume && assumedChunks.has(chunkIndex)) {
      assumed.push(chunkIndex);
      confirmedChunks += 1;
      log('Push-Chunk ' + chunkIndex + ' aus frueherem Ergebnis uebernommen: ' + current.length + ' Dateien');
      return;
    }
    const parts = splitChunks.has(chunkIndex) ? await split(current) : [current];
    let allConfirmed = true;
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const suffix = splitChunks.has(chunkIndex) ? '-' + (partIndex + 1) : '';
      const markerLeaf = 'raw-boot-' + token + '-' + chunkIndex + suffix + '.txt';
      const label = String(chunkIndex) + suffix;
      const ok = await confirm(parts[partIndex], markerLeaf, label);
      if (!ok) {
        allConfirmed = false;
        if (splitChunks.has(chunkIndex)) failedParts.push({ chunk: chunkIndex, part: partIndex + 1 });
      }
    }
    if (allConfirmed) confirmedChunks += 1;
    else failedChunks.push(chunkIndex);
  };
  try {
    for (const entry of entries) {
      const size = (await fs.promises.stat(entry.full)).size;
      if (chunk.length && (chunk.length >= maxCount || chunkBytes + size > maxBytes)) await flush();
      chunk.push(entry);
      chunkBytes += size;
      totalBytes += size;
    }
    await flush();
    if (failedChunks.length === 0) {
      for (const marker of markers) {
        try { await deleteFile(cfg, 'LocalAppData', pfn, marker.sub, marker.name); }
        catch (e) { log('Marker-Loeschung fehlgeschlagen: ' + marker.name); }
      }
    } else {
      log('Marker fuer Resume behalten: ' + markers.length);
    }
    return { ok: failedChunks.length === 0, chunks: chunkIndex, confirmedChunks: confirmedChunks, assumedChunks: assumed, failedChunks: failedChunks, failedParts: failedParts, files: entries.length, bytes: totalBytes };
  } finally {
    try { fs.unlinkSync(markerFile); } catch (e) {}
  }
}

module.exports = { listApps: listApps, listKnownFolders: listKnownFolders, listFiles: listFiles, pushPath: pushPath, pushEntries: pushEntries, collectFiles: collectFiles, buildZip: buildZip, crc32File: crc32File, installAppx: installAppx, deleteFile: deleteFile, deleteTree: deleteTree, launchApp: launchApp, killApp: killApp, runningApps: runningApps, screenshot: screenshot, uninstallApp: uninstallApp, readFile: readFile, readFileFull: readFileFull, pullLogs: pullLogs };
