'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function run(ctx, job, out) {
  const xbox = ctx.xboxApi;
  const cfg = ctx.xboxCfg || {};
  const appsResult = await xbox.listApps(cfg);
  const apps = (appsResult && appsResult.apps) || [];
  const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
  const app = apps.find(function (a) { return a && a.familyName === family; }) || apps.find(function (a) { return a && /Tiramisu/i.test(String(a.fullName || a.familyName || '')); });
  if (!app) throw new Error('Tiramisu-Paket nicht gefunden');
  const downloadDir = job.downloadDir || '/storage/emulated/0/sc-console/xbox-hash';
  fs.mkdirSync(downloadDir, { recursive: true });
  const result = { ok: true, pfn: app.fullName, entries: [], steps: out.steps };
  for (const file of job.files || []) {
    const local = path.join(downloadDir, path.basename(file.name));
    const received = await xbox.readFileFull(cfg, 'LocalAppData', app.fullName, file.sub, file.name, local);
    const actualSha256 = await hashFile(local);
    const size = fs.statSync(local).size;
    const entry = { sub: file.sub, name: file.name, local: local, receivedSize: received && received.size, size: size, expectedSha256: file.expectedSha256, actualSha256: actualSha256 };
    entry.ok = !file.expectedSha256 || String(file.expectedSha256).toLowerCase() === actualSha256;
    if (!entry.ok) result.ok = false;
    result.entries.push(entry);
  }
  if (!result.ok) result.error = 'Mindestens ein Konsolen-Hash weicht ab';
  const outputPath = job.outputPath || '/storage/emulated/0/sc-console/xbox-hash-result.json';
  result.outputPath = outputPath;
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n');
  out.steps.push('Konsolen-Hashes geprueft: ' + result.entries.length);
  return result;
}

module.exports = { run: run, hashFile: hashFile };
