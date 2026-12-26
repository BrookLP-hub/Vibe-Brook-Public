const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

function log(msg) { console.log(new Date().toISOString(), '[release-raw-boot]', msg); }

function findExactRelease(apps, family, releaseTag) {
  const expected = String(releaseTag || '').replace(/^v/, '');
  if (!expected) return null;
  const matching = (apps || []).filter(function (app) { return app && app.familyName === family; });
  const candidates = matching.length ? matching : (apps || []);
  return candidates.find(function (app) {
    return app && String(app.fullName || '').includes('_' + expected + '_');
  }) || null;
}

function downloadFile(url, dest, redirects) {
  const count = redirects || 0;
  return new Promise(function (resolve, reject) {
    let parsed;
    try { parsed = new URL(url); } catch (e) { reject(e); return; }
    if (parsed.protocol !== 'https:') {
      reject(new Error('Nur HTTPS-Downloads sind erlaubt: ' + url));
      return;
    }
    const req = https.get(parsed, { headers: { 'User-Agent': 'sc-console-release-boot' } }, function (res) {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (count >= 5) {
          reject(new Error('Zu viele Download-Redirects: ' + url));
          return;
        }
        let next;
        try { next = new URL(res.headers.location, parsed).toString(); } catch (e) { reject(e); return; }
        downloadFile(next, dest, count + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        let data = '';
        res.on('data', function (chunk) { data += chunk; });
        res.on('end', function () { reject(new Error('Download HTTP ' + status + ': ' + data.slice(0, 160))); });
        return;
      }
      const ws = fs.createWriteStream(dest, { flags: 'wx' });
      res.on('error', function (e) { ws.destroy(); reject(e); });
      ws.on('error', reject);
      ws.on('finish', function () { resolve(dest); });
      res.pipe(ws);
    });
    req.on('error', reject);
    req.setTimeout(30000, function () { req.destroy(new Error('Download-Timeout: ' + url)); });
  });
}

async function run(ctx, job, out, deps) {
  const injected = deps || {};
  const download = injected.downloadFile || downloadFile;
  const rawBoot = injected.rawBootRun || require('./raw-boot').run;
  const expected = String(job.expectedSha256 || '').toLowerCase();
  const bootJob = Object.assign({}, job, job.rawBoot || {});
  if (!job.msixUrl || !job.certUrl) throw new Error('msixUrl und certUrl fehlen');
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('expectedSha256 fehlen oder ungueltig');
  if (bootJob.skipRawPush !== true || !bootJob.expectedJarSha256) {
    throw new Error('Release-Raw-Boot erfordert skipRawPush=true und expectedJarSha256');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-release-boot-'));
  try {
    out.releaseTag = job.releaseTag || '';
    if (job.skipInstallIfPresent === true) {
      let appsResult;
      try {
        appsResult = await ctx.xboxApi.listApps(ctx.xboxCfg || {});
      } catch (e) {
        throw new Error('Release-Prüfung fehlgeschlagen: ' + String((e && e.message) || e));
      }
      const family = bootJob.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
      const apps = (appsResult && appsResult.apps) || [];
      const installed = findExactRelease(apps, family, job.releaseTag);
      if (installed) {
        out.install = { ok: true, skipped: true, pfn: installed.fullName };
        out.steps.push('release bereits installiert: ' + installed.fullName);
        log('Release bereits installiert, Installation uebersprungen: ' + installed.fullName);
        const result = await rawBoot(ctx, bootJob, out);
        out.ok = Boolean(result && result.ok);
        return out;
      }
      const visible = apps.filter(function (app) {
        return app && /Tiramisu/i.test(String(app.fullName || app.familyName || ''));
      }).map(function (app) {
        return String(app.fullName || '?') + ' [' + String(app.familyName || '?') + ']';
      });
      throw new Error('Release ist nicht eindeutig installiert: ' + out.releaseTag + (visible.length ? '; sichtbar: ' + visible.join(', ').slice(0, 600) : '; kein Tiramisu-Paket sichtbar'));
    }

    const msixPath = path.join(tmp, 'Tiramisu.msix');
    const certPath = path.join(tmp, 'dev.cer');
    out.steps.push('release download: ' + out.releaseTag);
    log('Lade ' + job.msixUrl);
    await download(job.msixUrl, msixPath);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(msixPath)).digest('hex');
    out.msixSha256 = sha;
    if (sha !== expected) throw new Error('HASH-STIMMT-NICHT: ' + sha + ' != ' + expected);
    out.steps.push('release hash ok');

    log('Lade ' + job.certUrl);
    await download(job.certUrl, certPath);
    const inst = await ctx.xboxApi.installAppx(ctx.xboxCfg || {}, [msixPath, certPath]);
    out.install = inst;
    if (!inst || inst.ok !== true) {
      throw new Error('Installation fehlgeschlagen: ' + String((inst && inst.message) || 'unbekannt'));
    }
    out.steps.push('release install ok: ' + out.releaseTag);
    log('Installation ok, starte kontrollierten Raw-Boot');

    const result = await rawBoot(ctx, bootJob, out);
    out.ok = Boolean(result && result.ok);
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { run: run, downloadFile: downloadFile };
