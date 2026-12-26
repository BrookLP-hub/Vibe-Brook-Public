'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function log(message) {
  console.log(new Date().toISOString(), '[raw-plan-slice]', message);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function destinationFor(entryName, overlayDest) {
  const normalized = String(entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.split('/').some(function (part) { return part === '..'; })) {
    throw new Error('Ungueltiger Plan-Pfad: ' + entryName);
  }
  const parent = path.posix.dirname(normalized);
  return parent === '.' ? overlayDest : overlayDest + '/' + parent;
}

async function selectEntries(job) {
  const plan = JSON.parse(await fs.promises.readFile(job.planCachePath, 'utf8'));
  if (!Array.isArray(plan)) throw new Error('Raw-Plan ist kein Array');
  const startIndex = Number(job.startIndex || 0);
  const count = Number(job.count || 20);
  if (!Number.isInteger(startIndex) || startIndex < 0 || !Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error('Ungueltiger Slice: startIndex/count');
  }
  const selected = [];
  for (let index = startIndex; index < Math.min(startIndex + count, plan.length); index++) {
    const entry = plan[index];
    const stat = await fs.promises.stat(entry.full);
    selected.push({ index: index, full: entry.full, name: entry.name, relative: entry.relative, size: stat.size });
  }
  if (!selected.length) throw new Error('Slice liegt ausserhalb des Raw-Plans');
  return selected;
}

async function verifyEntry(xbox, cfg, pfn, dest, entry) {
  const listing = await xbox.listFiles(cfg, 'LocalAppData', pfn, dest);
  const items = Array.isArray(listing) ? listing : ((listing && (listing.items || listing.files || listing.Entries)) || []);
  const leaf = path.posix.basename(entry.name);
  const item = items.find(function (candidate) { return String((candidate && (candidate.name || candidate.Name || candidate.Id)) || '') === leaf; });
  const rawSize = item && (item.FileSize !== undefined ? item.FileSize : (item.Size !== undefined ? item.Size : item.size));
  return {
    name: entry.name,
    dest: dest,
    expectedSize: entry.size,
    actualSize: rawSize,
    verified: Boolean(item) && rawSize !== undefined && Number(rawSize) === entry.size
  };
}

async function pushZipEntry(xbox, cfg, pfn, overlayDest, entry, job) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-slice-zip-'));
  try {
    const normalized = String(entry.name).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized.startsWith('files/')) throw new Error('ZIP-Fallback erwartet files/...: ' + entry.name);
    const filesRoot = path.join(stage, 'files');
    const target = path.join(filesRoot, normalized.substring('files/'.length));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(entry.full, target);
    await xbox.pushPath(cfg, filesRoot, pfn, overlayDest, false, 'LocalAppData');
    const dest = destinationFor(entry.name, overlayDest);
    const polls = Number(job.verifyPolls || 48);
    let verification = await verifyEntry(xbox, cfg, pfn, dest, entry);
    for (let poll = 1; poll < polls && !verification.verified; poll++) {
      await sleep(5000);
      verification = await verifyEntry(xbox, cfg, pfn, dest, entry);
    }
    verification.method = 'zip';
    return verification;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function run(ctx, job, out) {
  const entries = await selectEntries(job);
  const outputPath = job.outputPath || '/storage/emulated/0/sc-console/raw-plan-slice-result.json';
  const result = {
    ok: true,
    pushed: Boolean(job.push),
    planCachePath: job.planCachePath,
    startIndex: Number(job.startIndex || 0),
    entries: entries,
    outputPath: outputPath,
    steps: out.steps
  };
  out.steps.push('Plan-Slice gelesen: ' + entries.length + ' Dateien');
  log('Plan-Slice: ' + entries.map(function (entry) { return entry.index + ':' + entry.name + ':' + entry.size; }).join(' | '));

  if (job.push) {
    const xbox = ctx.xboxApi;
    const cfg = ctx.xboxCfg || {};
    const appsResult = await xbox.listApps(cfg);
    const apps = (appsResult && appsResult.apps) || [];
    const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
    const app = apps.find(function (a) { return a && a.familyName === family; }) || apps.find(function (a) { return a && /Tiramisu/i.test(String(a.fullName || a.familyName || '')); });
    if (!app) throw new Error('Tiramisu-Paket nicht gefunden');
    const pfn = app.fullName;
    result.pfn = pfn;
    try {
      await xbox.killApp(cfg, pfn);
    } catch (e) {
      if (!/Failed to terminate the application/i.test(String((e && e.message) || e))) throw e;
    }
    const overlayDest = job.overlayDest || 'drive_c/_z_write';
    result.verification = [];
    for (const entry of entries) {
      const dest = destinationFor(entry.name, overlayDest);
      let verification;
      try {
        await xbox.pushPath(cfg, entry.full, pfn, dest, false, 'LocalAppData');
        verification = await verifyEntry(xbox, cfg, pfn, dest, entry);
        verification.method = 'direct';
      } catch (e) {
        verification = { name: entry.name, dest: dest, expectedSize: entry.size, actualSize: null, verified: false, method: 'direct', error: String((e && e.message) || e) };
      }
      if (!verification.verified && job.zipFallback) {
        const directError = verification.error;
        try {
          verification = await pushZipEntry(xbox, cfg, pfn, overlayDest, entry, job);
          if (directError) verification.directError = directError;
        } catch (e) {
          verification = { name: entry.name, dest: dest, expectedSize: entry.size, actualSize: null, verified: false, method: 'zip', error: String((e && e.message) || e), directError: directError };
        }
      }
      result.verification.push(verification);
      log((verification.verified ? 'Verifiziert: ' : 'NICHT verifiziert: ') + entry.name + ' (' + verification.method + ')');
    }
    result.ok = result.verification.every(function (entry) { return entry.verified; });
    if (!result.ok) result.error = 'Mindestens eine gepushte Datei ist nicht verifiziert';
    out.steps.push('Datei-Push verifiziert: ' + result.verification.filter(function (entry) { return entry.verified; }).length + '/' + result.verification.length);
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
  return result;
}

module.exports = { run: run, selectEntries: selectEntries, destinationFor: destinationFor, verifyEntry: verifyEntry, pushZipEntry: pushZipEntry };
