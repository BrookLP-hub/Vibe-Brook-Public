'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const probes = require('./scuwpp-probes');

const RUNTIME_PIN = 'f69e89944bf299c98938e96949c3c6f362853d94';
const DEFAULT_FAMILY_PREFIX = 'BrookLP-hub.SCUWPPGLProbe';
const RUNTIME_FILES = [
  { path: 'gfx/fonts/default.json', sha256: 'a74dfc8c0932feab1a3ed1f61204bec6e71a8879455f223eaa9ff2934b1c95f7' },
  { path: 'gfx/fonts/default.png', sha256: 'c041a09d9c35b4f99229ebdd2d77b3c6bdba1270672f138d97cbcd9d9233e307' },
  { path: 'gfx/shaders/simple.vsh', sha256: 'c35c8aeb664bb295f70bd47aa978ed47c0c496e2b6f720dda6e471e49f3daaf3' },
  { path: 'gfx/shaders/simple.fsh', sha256: '5bbd2c2b4fbda70d5d81667924288a7dc2bc95c5d4a1ac0a251bd2b35865e632' },
  { path: 'gfx/shaders/copy.vsh', sha256: 'c74c7d616e5d01032d29dae9bc48ac684181349359be0c7c1544327a85ef0543' },
  { path: 'gfx/shaders/copy.fsh', sha256: 'cd6d0ebe2516ccc325fede23851aab656c04bfe3a728c218b800c01ab3679f4e' },
  { path: 'gfx/shaders/post.vsh', sha256: '755faea4244b8cd530e4a33ac36dd2a3395d52f0a5d28c9172a3e3bc7d673742' },
  { path: 'gfx/shaders/screen.fsh', sha256: '11dc52c024a41fbfb5c9faad00927f72eae62684f0ccbfc682d9cd8ca9a66c92' },
  { path: 'gfx/shaders/standard.vsh', sha256: '20fff6cc669b621e81531ada0ceeb89ff96cf43afbc739d6c96d8b92a2c372e6' },
  { path: 'gfx/shaders/standard.fsh', sha256: '01b7ac1db9c242d635bcef9c184c2589d5f2f5146c20027f156341af8f2b8675' },
  { path: 'gfx/shaders/tmd.vsh', sha256: 'd1158c4394835579f63135f761553ea092791a2289d6192d5512db9a4a69dda7' },
  { path: 'gfx/shaders/tmd.gsh', sha256: 'a2b9f3514b074daa05832303cecdb3cacaf41865c060693dd262962b9d0cac05' },
  { path: 'gfx/shaders/tmd.fsh', sha256: '71e1d69a94644e78eed06e9becca00d93d0efb67fc790e2053863ca34d150e5c' },
  { path: 'gfx/shaders/battle_tmd.vsh', sha256: '7845f654157486d077e31a32fe2582572de5e0fd31ba9308e7729b7cbb97be2e' },
  { path: 'gfx/shaders/battle_tmd.fsh', sha256: '23e8531f98fa898678d3059eee3ea2fe7dd719ea8bf9bbf9a54bf669981b4d03' }
];

function log(message) { console.log(new Date().toISOString(), '[scuwpp-runtime]', message); }
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function validateRuntimeFile(file) {
  const relative = String((file && file.path) || '');
  if (!/^gfx\/[A-Za-z0-9_.\/-]+$/.test(relative) || relative.split('/').includes('..')) {
    throw new Error('Ungueltiger Runtime-Pfad: ' + relative);
  }
  if (!/^[0-9a-f]{64}$/.test(String((file && file.sha256) || ''))) {
    throw new Error('Ungueltiger SHA-256 fuer ' + relative);
  }
}

function runtimeUrl(file) {
  validateRuntimeFile(file);
  return 'https://raw.githubusercontent.com/Legend-of-Dragoon-Modding/Severed-Chains/' + RUNTIME_PIN + '/' +
    file.path.split('/').map(encodeURIComponent).join('/');
}

function appIdentity(app) {
  return {
    name: String((app && app.name) || ''),
    fullName: String((app && app.fullName) || ''),
    familyName: String((app && app.familyName) || ''),
    rid: String((app && app.rid) || '')
  };
}

async function listing(ctx, pfn, sub) {
  try {
    const result = await ctx.xboxApi.listFiles(ctx.xboxCfg || {}, 'LocalAppData', pfn, sub);
    const items = Array.isArray(result) ? result : ((result && (result.items || result.files || result.Entries)) || []);
    return { ok: true, items: items };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function applyPollMinutes(persistDir, value, resetRetries) {
  if (value === undefined && !resetRetries) return null;
  const minutes = Number(value);
  if (value !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 60)) throw new Error('pollMinutes ungueltig: ' + value);
  const statePath = path.join(persistDir, 'scuwpp-probe-autoloop.json');
  let state = {};
  if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const previous = {
    pollMinutes: state.pollMinutes === undefined ? null : state.pollMinutes,
    retries: state.retries || 0,
    lastFailedTag: state.lastFailedTag || ''
  };
  if (value !== undefined) state.pollMinutes = minutes;
  if (resetRetries) {
    state.retries = 0;
    state.lastFailedTag = '';
  }
  fs.mkdirSync(persistDir, { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  return { previous: previous, pollMinutes: state.pollMinutes === undefined ? null : state.pollMinutes, retriesReset: Boolean(resetRetries) };
}

function writeResult(outputPath, result) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
}

async function verifyRemote(ctx, target, files, tmp, sleepFn) {
  let verified = 0;
  for (const file of files) {
    const parts = file.path.split('/');
    const name = parts.pop();
    const sub = parts.join('/');
    const local = path.join(tmp, 'verified', file.path);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await ctx.xboxApi.readFileFull(ctx.xboxCfg || {}, 'LocalAppData', target.fullName, sub, name, local);
        const actual = sha256File(local);
        if (actual !== file.sha256) throw new Error('Xbox-HASH-STIMMT-NICHT: ' + actual + ' != ' + file.sha256 + ' fuer ' + file.path);
        verified += 1;
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (attempt < 4) await sleepFn(2000);
      }
    }
    if (lastError) throw lastError;
  }
  return verified;
}

async function run(ctx, job, out) {
  const persistDir = ctx.persistDir || '/storage/emulated/0/sc-console';
  const outputPath = job.outputPath || path.join(persistDir, 'scuwpp-runtime-provision-result.json');
  const id = String(job.id || '');
  if (id && fs.existsSync(outputPath)) {
    try {
      const previous = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      if (previous.id === id && previous.ok === true) {
        out.steps.push('Runtime-Provisionierung ' + id + ' bereits abgeschlossen');
        return Object.assign({}, previous, { skipped: true, outputPath: outputPath });
      }
    } catch (e) {}
  }

  const result = { ok: false, id: id, packages: [], files: [], verified: 0, outputPath: outputPath };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scuwpp-runtime-'));
  const sleepFn = ctx.sleep || sleep;
  let releaseXbox = null;
  try {
    if (ctx.acquireXboxLock) releaseXbox = await ctx.acquireXboxLock('scuwpp-runtime-provision');
    const appsResult = await ctx.xboxApi.listApps(ctx.xboxCfg || {});
    const apps = (appsResult && appsResult.apps) || [];
    result.packages = apps.filter(function (app) {
      return /SCUWPP/i.test(String((app && (app.fullName || app.familyName || app.name)) || ''));
    }).map(appIdentity);
    const familyPrefix = String(job.familyPrefix || DEFAULT_FAMILY_PREFIX);
    const target = probes.selectPackage(apps, familyPrefix);
    if (!target || !target.fullName) {
      throw new Error('Zielpaket nicht gefunden: ' + familyPrefix + '; SCUWPP-Pakete: ' +
        result.packages.map(function (app) { return app.fullName || app.familyName; }).join(', '));
    }
    result.target = appIdentity(target);
    result.listings = {};
    for (const sub of job.listPaths || ['', 'isos', 'gfx', 'gfx/fonts', 'gfx/shaders']) {
      result.listings[sub] = await listing(ctx, target.fullName, sub);
    }

    const files = ctx.runtimeFiles || RUNTIME_FILES;
    files.forEach(validateRuntimeFile);
    const download = ctx.downloadFile || probes.downloadFile;
    let next = 0;
    const worker = async function () {
      for (;;) {
        const index = next++;
        if (index >= files.length) return;
        const file = files[index];
        const dest = path.join(tmp, file.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const url = runtimeUrl(file);
        await probes.downloadVerified(url, dest, file.sha256, download);
        result.files.push({ path: file.path, sha256: file.sha256, url: url });
        log('Runtime-Datei geprueft: ' + file.path);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, function () { return worker(); }));
    result.files.sort(function (a, b) { return a.path.localeCompare(b.path); });

    result.push = await ctx.xboxApi.pushPath(ctx.xboxCfg || {}, path.join(tmp, 'gfx'), target.fullName, '', true, 'LocalAppData');
    out.steps.push(files.length + ' Runtime-Dateien zu ' + target.fullName + ' übertragen');
    await sleepFn(3000);
    result.verified = await verifyRemote(ctx, target, files, tmp, sleepFn);
    result.listingsAfter = {};
    for (const sub of ['gfx/fonts', 'gfx/shaders', 'isos']) {
      result.listingsAfter[sub] = await listing(ctx, target.fullName, sub);
    }
    result.probeSettings = applyPollMinutes(persistDir, job.pollMinutes, job.resetProbeRetries === true);
    result.ok = true;
    result.finished = new Date().toISOString();
    writeResult(outputPath, result);
    out.steps.push(result.verified + ' Runtime-Dateien auf der Xbox per SHA-256 verifiziert');
    log('Provisionierung abgeschlossen: ' + result.verified + ' Dateien, Ziel ' + target.fullName);
    return result;
  } catch (e) {
    result.error = String((e && e.message) || e);
    result.finished = new Date().toISOString();
    try { writeResult(outputPath, result); } catch (writeError) { log('Ergebnis schreiben fehlgeschlagen: ' + writeError.message); }
    throw e;
  } finally {
    if (releaseXbox) releaseXbox();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = {
  run: run,
  runtimeUrl: runtimeUrl,
  validateRuntimeFile: validateRuntimeFile,
  applyPollMinutes: applyPollMinutes,
  appIdentity: appIdentity,
  writeResult: writeResult,
  RUNTIME_PIN: RUNTIME_PIN,
  RUNTIME_FILES: RUNTIME_FILES,
  DEFAULT_FAMILY_PREFIX: DEFAULT_FAMILY_PREFIX
};
