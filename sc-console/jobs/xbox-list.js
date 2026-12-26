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
  const result = { ok: true, pfn: app.fullName, listings: {}, steps: out.steps };
  for (const sub of job.paths || []) {
    try {
      const listing = await xbox.listFiles(cfg, 'LocalAppData', app.fullName, sub);
      const items = Array.isArray(listing) ? listing : ((listing && (listing.items || listing.files || listing.Entries)) || []);
      result.listings[sub] = { ok: true, items: items };
    } catch (e) {
      result.listings[sub] = { ok: false, error: String((e && e.message) || e) };
    }
  }
  const outputPath = job.outputPath || '/storage/emulated/0/sc-console/xbox-list-result.json';
  result.outputPath = outputPath;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
  out.steps.push('Xbox-Listings gelesen: ' + Object.keys(result.listings).length);
  return result;
}

module.exports = { run: run };
