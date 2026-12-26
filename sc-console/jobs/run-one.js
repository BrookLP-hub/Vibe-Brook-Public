'use strict';

// sc-console/jobs/run-one.js — Einmal-Job-Runner (Redeploy-getriggert).
//
// Der Homedroid-Dirigent kann kein Kommando auf dem Phone ausfuehren, aber ein
// git-Redeploy von sc-console. Damit ein Redeploy gezielt einen Xbox-Job
// ausfuehren kann, legt der Dirigent jobs/pending.json mit dem Auftrag in
// dieses Repo; beim Serverstart laeuft der Job genau einmal:
//
//   Hash-Gate (msix muss den freigegebenen SHA-256 haben) -> optionaler
//   Force-Stop des alten Pakets -> Installation -> Launch -> warten ->
//   Log + Screenshot ziehen -> Ergebnis nach jobs/result.json und ins
//   Server-Log (der Dirigent liest beides).
//
// pending.json wird nach dem Lauf in done-<ts>.json umbenannt: ein weiterer
// Redeploy fuehrt den Job nie erneut aus. Ohne pending.json tut der Runner
// nichts. Keine Abhaengigkeiten, Node >= 18.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function log(msg) { console.log(new Date().toISOString(), '[job]', msg); }

module.exports = function (ctx) {
  const api = {};

  api.run = async function () {
    const dir = __dirname;
    const pending = path.join(dir, 'pending.json');
    if (!fs.existsSync(pending)) return { ran: false, reason: 'keine pending.json' };
    let job = null;
    try {
      job = JSON.parse(fs.readFileSync(pending, 'utf8'));
    } catch (e) {
      log('pending.json unlesbar: ' + e.message);
      return { ran: false, error: 'pending.json unlesbar: ' + e.message };
    }
    const out = { job: job, steps: [], started: new Date().toISOString() };
    log('Einmal-Job gefunden: ' + (job.name || '(unbenannt)'));
    try {
      if (job.mode === 'log') {
        // Log-only: killt haengende Prozesse und liest deren Log. Kein
        // Install, kein Launch — die Probe laeuft/haengt bereits aus dem
        // freigegebenen Lauf.
        const killList = [job.killPackageFullName, job.packageFullName].filter(Boolean);
        for (const pfn of killList) {
          let killed = false;
          for (let attempt = 1; attempt <= 2 && !killed; attempt++) {
            try {
              await ctx.xboxApi.killApp(ctx.xboxCfg, pfn);
              killed = true;
              out.steps.push('kill ' + pfn + ' ok');
              log('kill ' + pfn + ': ok');
            } catch (e) {
              log('kill ' + pfn + ' Versuch ' + attempt + ': ' + ((e && e.message) || e));
              if (attempt < 2) await new Promise(function (res) { setTimeout(res, 2000); });
            }
          }
        }
        await new Promise(function (res) { setTimeout(res, 3000); });
        try {
          const lf = await ctx.xboxApi.readFile(ctx.xboxCfg, 'LocalAppData', job.packageFullName, job.logSubPath, job.logFileName);
          out.logContent = lf.content;
          out.steps.push('log gelesen');
          log('== ' + job.logFileName + ' ==');
          String(lf.content).split(/\r?\n/).forEach(function (l) { if (l) log('LOG|' + l); });
        } catch (e) {
          out.steps.push('log nicht da: ' + ((e && e.message) || e));
          log('Log nicht da: ' + ((e && e.message) || e));
        }
        try {
          const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
          await ctx.xboxApi.screenshot(ctx.xboxCfg, shot);
          out.screenshot = shot;
          out.steps.push('screenshot ok');
          log('Screenshot: ' + shot);
        } catch (e) {
          out.steps.push('screenshot fehlgeschlagen: ' + ((e && e.message) || e));
          log('Screenshot: ' + ((e && e.message) || e));
        }
        out.ok = true;
        out.finished = new Date().toISOString();
        try {
          fs.renameSync(pending, path.join(dir, 'done-' + Date.now() + '.json'));
          fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(out, null, 1));
          log('Ergebnis: jobs/result.json; pending.json -> done');
        } catch (e) {
          log('Ergebnis schreiben fehlgeschlagen: ' + e.message);
        }
        return out;
      }
      const msix = fs.readFileSync(job.msixPath);
      const sha = crypto.createHash('sha256').update(msix).digest('hex');
      out.msixSha256 = sha;
      log('msix sha256: ' + sha);
      if (sha !== String(job.expectedSha256 || '').toLowerCase()) {
        throw new Error('HASH-STIMMT-NICHT: ' + sha + ' != ' + job.expectedSha256);
      }
      out.steps.push('hash ok');

      if (job.killPackageFullName) {
        try {
          await ctx.xboxApi.killApp(ctx.xboxCfg, job.killPackageFullName);
          out.steps.push('kill ' + job.killPackageFullName + ' ok');
          log('kill ' + job.killPackageFullName + ': ok');
        } catch (e) {
          out.steps.push('kill fehlgeschlagen: ' + ((e && e.message) || e));
          log('kill: ' + ((e && e.message) || e));
        }
      }

      const files = [job.msixPath].concat(job.certPath ? [job.certPath] : []);
      const inst = await ctx.xboxApi.installAppx(ctx.xboxCfg, files);
      out.install = inst;
      out.steps.push('install ok');
      log('install: ' + JSON.stringify(inst));

      const r = await ctx.xboxApi.launchApp(ctx.xboxCfg, null, job.packageFamilyName, job.packageFullName);
      out.launch = r.message;
      out.steps.push('launch ok');
      log('launch: ' + r.message);

      const waitMs = Number(job.waitMs || 30000);
      log('warte ' + waitMs + ' ms ...');
      await new Promise(function (res) { setTimeout(res, waitMs); });

      if (job.logSubPath && job.logFileName) {
        try {
          const lf = await ctx.xboxApi.readFile(ctx.xboxCfg, 'LocalAppData', job.packageFullName, job.logSubPath, job.logFileName);
          out.logContent = lf.content;
          out.steps.push('log gelesen');
          log('== ' + job.logFileName + ' ==');
          String(lf.content).split(/\r?\n/).forEach(function (l) { if (l) log('LOG|' + l); });
        } catch (e) {
          out.steps.push('log nicht da: ' + ((e && e.message) || e));
          log('Log nicht da: ' + ((e && e.message) || e));
        }
      }

      // Haengt die Probe, bleibt ihr Log vom Prozess gesperrt (HTTP 423).
      // killAfterWait: Force-Stop des (ggf. noch laufenden) alten und des
      // neuen Pakets, dann Log erneut lesen — der flush steht nun auf Platte.
      if (job.killAfterWait && job.logSubPath && job.logFileName) {
        const killList = [job.killPackageFullName, job.packageFullName].filter(Boolean);
        for (const pfn of killList) {
          let killed = false;
          for (let attempt = 1; attempt <= 2 && !killed; attempt++) {
            try {
              await ctx.xboxApi.killApp(ctx.xboxCfg, pfn);
              killed = true;
              out.steps.push('kill-nach-wait ' + pfn + ' ok');
              log('kill-nach-wait ' + pfn + ': ok');
            } catch (e) {
              log('kill-nach-wait ' + pfn + ' Versuch ' + attempt + ': ' + ((e && e.message) || e));
              if (attempt < 2) await new Promise(function (res) { setTimeout(res, 2000); });
            }
          }
        }
        await new Promise(function (res) { setTimeout(res, 3000); });
        try {
          const lf = await ctx.xboxApi.readFile(ctx.xboxCfg, 'LocalAppData', job.packageFullName, job.logSubPath, job.logFileName);
          out.logContentAfterKill = lf.content;
          out.steps.push('log nach kill gelesen');
          log('== ' + job.logFileName + ' (nach kill) ==');
          String(lf.content).split(/\r?\n/).forEach(function (l) { if (l) log('LOG|' + l); });
        } catch (e) {
          out.steps.push('log nach kill nicht da: ' + ((e && e.message) || e));
          log('Log nach kill nicht da: ' + ((e && e.message) || e));
        }
      }

      try {
        const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
        await ctx.xboxApi.screenshot(ctx.xboxCfg, shot);
        out.screenshot = shot;
        out.steps.push('screenshot ok');
        log('Screenshot: ' + shot);
      } catch (e) {
        out.steps.push('screenshot fehlgeschlagen: ' + ((e && e.message) || e));
        log('Screenshot: ' + ((e && e.message) || e));
      }

      out.ok = true;
    } catch (e) {
      out.ok = false;
      out.error = String((e && e.message) || e);
      log('JOB-FEHLER: ' + out.error);
    }
    out.finished = new Date().toISOString();
    try {
      fs.renameSync(pending, path.join(dir, 'done-' + Date.now() + '.json'));
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(out, null, 1));
      log('Ergebnis: jobs/result.json; pending.json -> done');
    } catch (e) {
      log('Ergebnis schreiben fehlgeschlagen: ' + e.message);
    }
    return out;
  };

  return api;
};
