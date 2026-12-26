'use strict';

const fs = require('fs');
const path = require('path');

async function run(ctx, job, out) {
  const xbox = ctx.xboxApi;
  const cfg = ctx.xboxCfg || {};
  const appsResult = await xbox.listApps(cfg);
  const apps = (appsResult && appsResult.apps) || [];
  const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
  const app = apps.find(function (a) { return a && a.familyName === family; }) || apps.find(function (a) { return a && /Tiramisu/i.test(String(a.fullName || a.familyName || '')); });
  if (!app) throw new Error('Tiramisu-Paket nicht gefunden');
  const result = { ok: true, pfn: app.fullName, results: [], steps: out.steps };
  for (const target of job.paths || []) {
    const normalized = String(target).replace(/\\/g, '/').replace(/\/+$/, '');
    const parent = path.posix.dirname(normalized);
    const leaf = path.posix.basename(normalized);
    const entry = { target: normalized, removed: false };
    try {
      const parentListing = await xbox.listFiles(cfg, 'LocalAppData', app.fullName, parent);
      const parentItems = Array.isArray(parentListing) ? parentListing : ((parentListing && (parentListing.items || parentListing.files || parentListing.Entries)) || []);
      const item = parentItems.find(function (candidate) { return String((candidate && (candidate.name || candidate.Name || candidate.Id)) || '') === leaf; });
      entry.type = item && item.Type;
      if (!item || Number(item.Type) !== 16) {
        entry.skipped = 'Kein Verzeichnis im Parent-Listing';
        result.ok = false;
        result.results.push(entry);
        continue;
      }
      const childListing = await xbox.listFiles(cfg, 'LocalAppData', app.fullName, normalized);
      const childItems = Array.isArray(childListing) ? childListing : ((childListing && (childListing.items || childListing.files || childListing.Entries)) || []);
      entry.childCount = childItems.length;
      if (childItems.length) {
        entry.skipped = 'Verzeichnis nicht leer';
        result.ok = false;
        result.results.push(entry);
        continue;
      }
      await xbox.deleteFile(cfg, 'LocalAppData', app.fullName, parent, leaf);
      const afterListing = await xbox.listFiles(cfg, 'LocalAppData', app.fullName, parent);
      const afterItems = Array.isArray(afterListing) ? afterListing : ((afterListing && (afterListing.items || afterListing.files || afterListing.Entries)) || []);
      entry.presentAfter = afterItems.some(function (candidate) { return String((candidate && (candidate.name || candidate.Name || candidate.Id)) || '') === leaf; });
      entry.removed = !entry.presentAfter;
      if (!entry.removed) result.ok = false;
    } catch (e) {
      entry.error = String((e && e.message) || e);
      result.ok = false;
    }
    result.results.push(entry);
  }
  if (!result.ok) result.error = 'Nicht alle leeren Verzeichnisse wurden entfernt';
  const outputPath = job.outputPath || '/storage/emulated/0/sc-console/xbox-remove-empty-dirs-result.json';
  result.outputPath = outputPath;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
  out.steps.push('Leere Verzeichnisse entfernt: ' + result.results.filter(function (entry) { return entry.removed; }).length + '/' + result.results.length);
  return result;
}

module.exports = { run: run };
