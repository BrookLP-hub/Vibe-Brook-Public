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
      if (job.mode === 'scuwpp-release-probes') {
        Object.assign(out, await require('./scuwpp-probes').run(ctx, job, out));
      } else if (job.mode === 'scuwpp-runtime-provision') {
        Object.assign(out, await require('./scuwpp-runtime-provision').run(ctx, job, out));
      } else if (job.mode === 'scuwpp-game-runtime-provision') {
        Object.assign(out, await require('./scuwpp-game-runtime-provision').run(ctx, job, out));
      } else if (job.mode === 'dw1-disc-provision') {
        Object.assign(out, await require('./dw1-disc-provision').run(ctx, job, out));
      } else if (job.mode === 'dw1-native-release') {
        Object.assign(out, await require('./dw1-native-release').run(ctx, job));
      } else if (job.mode === 'dw1-kill-only') {
        Object.assign(out, await require('./dw1-kill-only').run(ctx, job));
      } else if (job.mode === 'sc-release-raw-boot') {
        Object.assign(out, await require('./release-raw-boot').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out, ctx.releaseRawBootDeps));
      } else if (job.mode === 'sc-raw-boot') {
        Object.assign(out, await require('./raw-boot').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out));
      } else if (job.mode === 'sc-raw-plan-slice') {
        Object.assign(out, await require('./raw-plan-slice').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out));
      } else if (job.mode === 'sc-xbox-list') {
        Object.assign(out, await require('./xbox-list').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out));
      } else if (job.mode === 'sc-xbox-remove-empty-dirs') {
        Object.assign(out, await require('./xbox-remove-empty-dirs').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out));
      } else if (job.mode === 'sc-xbox-hash') {
        Object.assign(out, await require('./xbox-hash').run({ xboxApi: ctx.xboxApi, xboxCfg: ctx.xboxCfg }, job, out));
      } else if (job.mode === 'sc-disc4-diff') {
        Object.assign(out, await require('./disc4-diff').run(job, out));
      } else if (job.mode === 'log') {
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
      } else if (job.mode === 'sc-read-state') {
        // WP2 Dirigenten-Freigabe (strikter read-only): settings.ini aus dem
        // Tiramisu-LocalState-ROOT lesen + Root-Listing. KEIN Kill, KEIN
        // Launch, KEIN Push, KEIN Loeschen.
        const xbox = ctx.xboxApi;
        const cfg = ctx.xboxCfg || {};
        const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
        let pfn = job.tiramisuFullName || '';
        try {
          const res = await xbox.listApps(cfg);
          const app = ((res && res.apps) || []).find(function (a) { return /Tiramisu/i.test(String((a && (a.fullName || a.name)) || '')); });
          if (app && app.fullName) pfn = app.fullName;
        } catch (e) {}
        pfn = pfn || family;
        out.pfn = pfn;
        try {
          const ini = await xbox.readFileFull(cfg, 'LocalAppData', pfn, '', 'settings.ini');
          out.settingsIni = String(ini);
          log('== settings.ini ==');
          String(ini).split(/\r?\n/).forEach(function (l) { if (l) log('LOG|' + l); });
        } catch (e) { out.settingsIni = 'NICHT LESBAR: ' + String((e && e.message) || e); log('settings.ini nicht lesbar: ' + String((e && e.message) || e).slice(0, 200)); }
        try {
          const lst = await xbox.listFiles(cfg, 'LocalAppData', pfn, '');
          const arr = Array.isArray(lst) ? lst : ((lst && (lst.items || lst.files || lst.Entries)) || []);
          out.rootEntries = arr.map(function (e) { return String((e && (e.name || e.Name || e.Id)) || '?') + (Number((e && (e.type !== undefined ? e.type : e.Type))) === 32 ? '' : '/'); });
          log('Root-Listing: ' + out.rootEntries.join(', '));
        } catch (e) { out.rootEntries = ['LISTE FEHLGESCHLAGEN: ' + String((e && e.message) || e).slice(0, 160)]; }
        out.ok = true;
      } else if (job.mode === 'sc-boot-diag') {
        // WP2 Boot-Diagnose: nackter Launch + 120-s-Zeitlinie. Alle 5 s:
        // Portal-9127-Poll UND WDP-Prozessliste (lebt tiramisu.exe?), um
        // sofortigen Exit/Crash vs. Suspend vs. laeuft-ohne-Portal zu
        // unterscheiden. Kein Push, kein ISO-Zugriff, kein Spielstart.
        const xbox = ctx.xboxApi;
        const cfg = ctx.xboxCfg || {};
        const host = String(cfg.host || '').trim();
        if (!host) throw new Error('Xbox nicht konfiguriert');
        const sleep = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
        const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
        let pfn = job.tiramisuFullName || '';
        try {
          const res = await xbox.listApps(cfg);
          const app = ((res && res.apps) || []).find(function (a) { return /Tiramisu/i.test(String((a && (a.fullName || a.name)) || '')); });
          if (app && app.fullName) pfn = app.fullName;
        } catch (e) {}
        pfn = pfn || family;
        out.pfn = pfn;
        const http = require('http');
        const portalGet = function () {
          return new Promise(function (res, rej) {
            const rq = http.request({ host: host, port: 9127, path: '/', method: 'GET', timeout: 1500 }, function (r) { r.resume(); res('up'); });
            rq.on('timeout', function () { rq.destroy(); rej(new Error('portal timeout')); });
            rq.on('error', function (e) { rej(e); });
            rq.end();
          });
        };
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
        await sleep(3000);
        await xbox.launchApp(cfg, null, family, pfn);
        log('Diagnose-Launch: ' + pfn);
        out.timeline = [];
        let portalUp = false;
        for (let t = 0; t <= 120 && !portalUp; t += 5) {
          let up = false;
          try { await portalGet(); up = true; portalUp = true; } catch (e) {}
          let proc = null;
          try {
            const res = await xbox.runningApps(cfg);
            const hit = ((res && res.apps) || []).find(function (a) { return /tiramisu/i.test(String(a && (a.name || a.id)) || ''); });
            proc = hit ? (hit.name + ' ' + hit.id) : 'NICHT IN PROZESSLISTE';
          } catch (e) { proc = 'PS FEHLGESCHLAGEN: ' + String((e && e.message) || e).slice(0, 100); }
          const line = 't+' + t + 's portal=' + (up ? 'UP' : 'down') + ' tiramisu.exe=' + proc;
          out.timeline.push(line);
          log('DIAG|' + line);
          if (!up && t < 120) await sleep(5000);
        }
        out.portal9127Up = portalUp;
        out.ok = portalUp;
        if (!portalUp) out.error = 'Portal 9127 DOWN ueber 120 s; Prozess-Zeitlinie im Feld timeline';
        try {
          const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
          await xbox.screenshot(cfg, shot);
          out.screenshot = shot;
        } catch (e) { /* optional */ }
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
      } else if (job.mode === 'sc-clean-boot') {
        // WP2 Cleanup + nackter Tiramisu-Boot (Dirigent): Versuch 0 pushte
        // Auto-Start-Dateien; seitdem reisst der SC-Autolaunch-Crash die
        // ganze App mit (9127 nie oben). Hier: (1) Startdateien vom Versuch 0
        // loeschen (tiramisu_exe.txt, tiramisu_args.txt, .tiramisu/steam-
        // launch-exe.txt in games/severedchains), (2) Listing vorher/nachher,
        // (3) nackter App-Launch, Poll 9127 bis 120 s. Config use_existing_files
        // und files/version bleiben UNANGETASTET. Kein ISO-Zugriff.
        const xbox = ctx.xboxApi;
        const cfg = ctx.xboxCfg || {};
        const host = String(cfg.host || '').trim();
        if (!host) throw new Error('Xbox nicht konfiguriert');
        const sleep = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
        const game = job.game || 'severedchains';
        const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
        const dest = 'games/' + game;
        let pfn = job.tiramisuFullName || '';
        try {
          const res = await xbox.listApps(cfg);
          const app = ((res && res.apps) || []).find(function (a) { return /Tiramisu/i.test(String((a && (a.fullName || a.name)) || '')); });
          if (app && app.fullName) pfn = app.fullName;
        } catch (e) { log('App-Suche fehlgeschlagen: ' + String((e && e.message) || e)); }
        pfn = pfn || family;
        out.pfn = pfn;
        const listNames = async function (sub) {
          try {
            const res = await xbox.listFiles(cfg, 'LocalAppData', pfn, sub);
            const arr = Array.isArray(res) ? res : ((res && (res.items || res.files || res.Entries)) || []);
            return arr.map(function (e) { return String((e && (e.name || e.Name || e.Id)) || '?') + (Number((e && (e.type !== undefined ? e.type : e.Type))) === 32 ? '' : '/'); });
          } catch (e) { return ['LISTE FEHLGESCHLAGEN: ' + String((e && e.message) || e).slice(0, 120)]; }
        };
        out.before = { root: await listNames(dest), tiramisuDir: await listNames(dest + '/.tiramisu') };
        log('vorher: ' + dest + ' = [' + out.before.root.join(', ') + '] ; .tiramisu = [' + out.before.tiramisuDir.join(', ') + ']');
        const targets = [
          [dest, 'tiramisu_exe.txt'],
          [dest, 'tiramisu_args.txt'],
          [dest + '/.tiramisu', 'steam-launch-exe.txt']
        ];
        out.deleted = [];
        for (const t of targets) {
          try { await xbox.deleteFile(cfg, 'LocalAppData', pfn, t[0], t[1]); out.deleted.push(t[0] + '/' + t[1]); log('geloescht: ' + t[0] + '/' + t[1]); }
          catch (e) { out.deleted.push('FEHLGESCHLAGEN ' + t[0] + '/' + t[1] + ': ' + String((e && e.message) || e).slice(0, 120)); log('loeschen fehlgeschlagen (' + t[0] + '/' + t[1] + '): ' + String((e && e.message) || e).slice(0, 160)); }
        }
        out.after = { root: await listNames(dest), tiramisuDir: await listNames(dest + '/.tiramisu') };
        log('nachher: ' + dest + ' = [' + out.after.root.join(', ') + '] ; .tiramisu = [' + out.after.tiramisuDir.join(', ') + ']');
        // Nackter Boot: App-Stopp, Launch, Poll 9127 bis 120 s
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
        await sleep(3000);
        await xbox.launchApp(cfg, null, family, pfn);
        out.steps.push('app gestartet (nackt, ohne Auto-Start-Dateien)');
        log('nackter App-Launch: ' + pfn);
        const http = require('http');
        const portalGet = function () {
          return new Promise(function (res, rej) {
            const rq = http.request({ host: host, port: 9127, path: '/', method: 'GET', timeout: 1500 }, function (r) { r.resume(); res('up'); });
            rq.on('timeout', function () { rq.destroy(); rej(new Error('portal timeout')); });
            rq.on('error', function (e) { rej(e); });
            rq.end();
          });
        };
        let portalUp = false;
        let polls = 0;
        for (let poll = 0; poll < 120 && !portalUp; poll++) {
          if (poll > 0) await sleep(1000);
          try { await portalGet(); portalUp = true; } catch (e) { /* weiter */ }
          polls = poll + 1;
        }
        out.portal9127Up = portalUp;
        out.portalPolls = polls;
        out.steps.push(portalUp ? 'portal 9127 UP nach ' + polls + ' s' : 'portal 9127 DOWN nach ' + polls + ' s');
        log(portalUp ? 'Portal 9127 ANTWORTET (nach ~' + polls + ' s)' : 'Portal 9127 antwortet NICHT (120 s)');
        try {
          const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
          await xbox.screenshot(cfg, shot);
          out.screenshot = shot;
        } catch (e) { /* optional */ }
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
        out.ok = portalUp;
        if (!portalUp) out.error = 'Portal 9127 auch nach Cleanup + nacktem Boot DOWN';
      } else if (job.mode === 'probe-console') {
        // Konsolen-Reichweiten-Probe NACH Reboot (Dirigent): WDP 11443 via
        // listApps, App-Start, Portal-9127-Poll — KEIN Spielstart, KEIN
        // Jar-/Config-/Version-Push, KEIN ISO-Zugriff. Bei Portal-aus werden
        // die Tiramisu-Startup-Logs aus dem Overlay gelesen und gemeldet.
        const xbox = ctx.xboxApi;
        const cfg = ctx.xboxCfg || {};
        const host = String(cfg.host || '').trim();
        if (!host) throw new Error('Xbox nicht konfiguriert');
        const sleep = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
        const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
        let pfn = job.tiramisuFullName || '';
        try {
          const res = await xbox.listApps(cfg);
          const apps = (res && res.apps) || [];
          const app = apps.find(function (a) { return /Tiramisu/i.test(String((a && (a.fullName || a.name)) || '')); });
          if (app && app.fullName) pfn = app.fullName;
          out.wdpOk = true;
          out.appCount = apps.length;
          out.steps.push('wdp 11443 ok (' + apps.length + ' Apps)');
          log('WDP ok: ' + apps.length + ' Apps');
        } catch (e) {
          out.wdpOk = false;
          out.error = 'WDP nicht erreichbar: ' + String((e && e.message) || e);
          log(out.error);
          throw new Error(out.error);
        }
        pfn = pfn || family;
        out.pfn = pfn;
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
        await sleep(3000);
        await xbox.launchApp(cfg, null, family, pfn);
        out.steps.push('app gestartet');
        log('App gestartet: ' + pfn);
        const http = require('http');
        const portalGet = function () {
          return new Promise(function (res, rej) {
            const rq = http.request({ host: host, port: 9127, path: '/', method: 'GET', timeout: 1200 }, function (r) { r.resume(); res('up'); });
            rq.on('timeout', function () { rq.destroy(); rej(new Error('portal timeout')); });
            rq.on('error', function (e) { rej(e); });
            rq.end();
          });
        };
        let portalUp = false;
        let attempts = 0;
        for (let attempt = 1; attempt <= 4 && !portalUp; attempt++) {
          if (attempt > 1) { await xbox.launchApp(cfg, null, family, pfn); log('Probe: App re-gestartet (Versuch ' + attempt + ')'); }
          for (let poll = 0; poll < 25 && !portalUp; poll++) {
            if (poll > 0) await sleep(1000);
            try { await portalGet(); portalUp = true; } catch (e) { /* weiter */ }
          }
          attempts = attempt;
        }
        out.portal9127Up = portalUp;
        out.portalAttempts = attempts;
        out.steps.push(portalUp ? 'portal 9127 UP (Versuch ' + attempts + ')' : 'portal 9127 DOWN nach ' + attempts + ' Versuchen');
        log(portalUp ? 'Portal 9127 antwortet (Versuch ' + attempts + ')' : 'Portal 9127 antwortet NICHT (' + attempts + ' Versuche)');
        if (!portalUp) {
          const persistDir = job.saveRoot || '/storage/emulated/0/XboxLogs';
          const probeDir = path.join(persistDir, 'wp2-probe-' + Date.now());
          try { fs.mkdirSync(probeDir, { recursive: true }); } catch (e) { log('Probe-Persist-Dir nicht anlegbar: ' + e.message); }
          let k = 0;
          const persist = function (name, content) {
            const safe = String(name).replace(/[^a-z0-9_.-]/gi, '_') + '.' + (k++) + '.txt';
            if (probeDir) { try { fs.writeFileSync(path.join(probeDir, safe), String(content)); } catch (e2) { log('Probe-Log nicht sicherbar: ' + e2.message); } }
          };
          // Host-tiramisu.log (letzte 64k via readFile) - Host-Sicht des Boots
          try {
            const t = await xbox.readFile(cfg, 'LocalAppData', pfn, '', 'tiramisu.log');
            out.hostLogTail = t.content;
            persist('tiramisu.log.tail', t.content);
            log('== tiramisu.log (Host, letzte 64k) ==');
            String(t.content).split(/\r?\n/).forEach(function (l, i) { if (l && i < 60) log('LOG|' + l.slice(0, 300)); });
          } catch (e) { log('tiramisu.log nicht lesbar: ' + String((e && e.message) || e).slice(0, 160)); }
          // hs_err_pid*.log aus drive_c/Temp (C:\Temp des Gastes)
          try {
            const lst = await xbox.listFiles(cfg, 'LocalAppData', pfn, 'drive_c/Temp');
            const arr = Array.isArray(lst) ? lst : ((lst && (lst.items || lst.files || lst.Entries)) || []);
            const hsErrs = arr.filter(function (e) { return /hs_err_pid/i.test(String((e && (e.name || e.Name)) || '')); });
            log('drive_c/Temp: ' + arr.length + ' Eintraege, ' + hsErrs.length + ' hs_err');
            out.tempEntries = arr.map(function (e) { return String((e && (e.name || e.Name)) || '?'); });
            for (const f of hsErrs.slice(-3)) {
              const nm = String((f && (f.name || f.Name)) || '');
              try {
                const r = await xbox.readFile(cfg, 'LocalAppData', pfn, 'drive_c/Temp', nm);
                persist(nm, r.content);
                log('== ' + nm + ' (letzte 64k) ==');
                String(r.content).split(/\r?\n/).forEach(function (l, i) { if (l && i < 70) log('LOG|' + l.slice(0, 300)); });
              } catch (e) { log('hs_err nicht lesbar (' + nm + '): ' + String((e && e.message) || e).slice(0, 160)); }
            }
          } catch (e) { log('drive_c/Temp nicht listbar: ' + String((e && e.message) || e).slice(0, 160)); }
          for (const lf of [['drive_c/_z_write', 'guest-console.log'], ['drive_c/_z_write', 'tiramisu_startup_crash.log'], ['drive_c/_z_write/jdk25/bin', 'tiramisu_startup_crash.log']]) {
            try {
              const r = await xbox.readFile(cfg, 'LocalAppData', pfn, lf[0], lf[1]);
              out['startuplog_' + lf[1]] = r.content;
              const safe = lf[1].replace(/[^a-z0-9_.-]/gi, '_') + '.' + (k++) + '.txt';
              if (probeDir) { try { fs.writeFileSync(path.join(probeDir, safe), String(r.content)); } catch (e2) { log('Probe-Log nicht sicherbar: ' + e2.message); } }
              log('== ' + lf[1] + ' (' + lf[0] + ') ==');
              String(r.content).split(/\r?\n/).forEach(function (l, i) { if (l && i < 80) log('LOG|' + l); });
            } catch (e) { log('Startup-Log nicht da (' + lf[0] + '/' + lf[1] + '): ' + String((e && e.message) || e).slice(0, 120)); }
          }
          try { fs.writeFileSync(path.join(probeDir, 'result.json'), JSON.stringify(out, null, 1)); } catch (e) { log('Probe-result nicht sicherbar: ' + e.message); }
          out.probeDir = probeDir;
          out.error = 'Portal 9127 antwortet nach Reboot NICHT (' + attempts + ' Versuche)';
        }
        try {
          const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
          await xbox.screenshot(cfg, shot);
          out.screenshot = shot;
        } catch (e) { /* optional */ }
        try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
        out.ok = portalUp;
      } else if (job.mode === 'sc-ab') {
        // WP2 SC-Stabilitaets-A/B (Freigabe 2026-12-26): voller SC-Lauf gegen
        // die INSTALLIERTE Tiramisu-.68 (kein Install, kein Paket-Change).
        // Pro Lauf genau eine Variable: das Varianten-Jar unter dem festen
        // Classpath-Namen. Hash-Gate auf das Jar VOR dem Push (WDP kennt kein
        // Binary-Read zurueck; Push-Receipt + job.log belegen den Stand),
        // use_existing_files ERZWUNGEN false (kein Existing-Files-Shortcut),
        // Voll-Rebuild per invalider files/version-Marke (SC loescht selbst
        // und entpackt die ISO komplett), Launch + Spielstart ueber das
        // Tiramisu-Portal 9127, warten, Screenshot, Kill (Log-Flush),
        // Log-Pull, WP2-Marker-Digest. Ergebnisse: jobs/result.json,
        // wp2-digest.txt + result.json im Pull-Verzeichnis (Agent-lesbar
        // unter /storage/emulated/0/XboxLogs) und Dienst-Log.
        const xbox = ctx.xboxApi;
        const cfg = ctx.xboxCfg || {};
        const host = String(cfg.host || '').trim();
        if (!host) throw new Error('Xbox nicht konfiguriert');
        const sleep = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
        const game = job.game || 'severedchains';
        const jarName = job.jarName || 'lod-game-ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb.jar';
        const jarPath = path.resolve(__dirname, '..', job.jarRelPath);
        const jarBuf = fs.readFileSync(jarPath);
        const jsha = crypto.createHash('sha256').update(jarBuf).digest('hex');
        out.jarSha256 = jsha;
        out.variant = job.variant || '?';
        log('jar sha256 (' + out.variant + '): ' + jsha);
        if (jsha !== String(job.expectedJarSha256 || '').toLowerCase()) {
          throw new Error('HASH-STIMMT-NICHT: ' + jsha + ' != ' + job.expectedJarSha256);
        }
        out.steps.push('hash ok (' + out.variant + ' ' + jsha + ')');

        // FOREGROUND-GATE (Dirigent, geaenderte Laufprozedur): App per WDP
        // stoppen, starten, Portal-Poll 9127 bis 120 s. Antwortet das Portal:
        // Lauf normal weiter. Antwortet es NICHT: sauber abbrechen OHNE
        // jeglichen Push (nichts kontaminieren) — der Versuch zaehlt nicht.
        const http = require('http');
        const portalGet = function () {
          return new Promise(function (res, rej) {
            const rq = http.request({ host: host, port: 9127, path: '/', method: 'GET', timeout: 1500 }, function (r) { r.resume(); res('up'); });
            rq.on('timeout', function () { rq.destroy(); rej(new Error('portal timeout')); });
            rq.on('error', function (e) { rej(e); });
            rq.end();
          });
        };
        const portalPost = function (p) {
          return new Promise(function (res, rej) {
            const rq = http.request({ host: host, port: 9127, path: p, method: 'POST', timeout: 15000 }, function (r) { r.resume(); r.statusCode < 400 ? res('ok') : rej(new Error('HTTP ' + r.statusCode)); });
            rq.on('error', function (e) { rej(e); });
            rq.end();
          });
        };

        // Tiramisu-Paket aufloesen (Konsole ist die Wahrheit)
        const family = job.tiramisuFamily || 'Xan.Tiramisu_x81jywntpvgne';
        let pfn = job.tiramisuFullName || '';
        try {
          const res = await xbox.listApps(cfg);
          const app = ((res && res.apps) || []).find(function (a) { return /Tiramisu/i.test(String((a && (a.fullName || a.name)) || '')); });
          if (app && app.fullName) pfn = app.fullName;
        } catch (e) { log('App-Suche fehlgeschlagen - nutze Fallback: ' + String((e && e.message) || e)); }
        pfn = pfn || family;
        out.pfn = pfn;
        // Gate-Vorstufe: Antwortet das Portal bereits (User hat die App
        // manuell im Foreground gestartet), wird die App NICHT gekillt —
        // der manuelle Foreground-Zustand ist genau das, was wir brauchen.
        let alreadyUp = false;
        for (let pre = 0; pre < 10 && !alreadyUp; pre++) {
          try { await portalGet(); alreadyUp = true; } catch (e) { if (pre < 9) await sleep(1000); }
        }
        let gateUp = false;
        if (alreadyUp) {
          gateUp = true;
          out.steps.push('gate vorlauf: portal 9127 bereits UP (App laeuft, kein Kill)');
          log('Foreground-Gate: Portal bereits UP — App laeuft, kein Kill/Re-Launch');
        } else {
        // Foreground-Automatik (User-Vorgabe): automatischer close->open->
        // Portal-Poll-Zyklus, bis zu 3 Iterationen (2. Iteration mit dem
        // close+open+close-Muster). Kein User-Eingriff, kein Abbruch vor
        // dem 3. Zyklus. Erst danach gilt es als Plattformbefund.
        for (let cycle = 1; cycle <= 3 && !gateUp; cycle++) {
          try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
          await sleep(2000);
          await xbox.launchApp(cfg, null, family, pfn);
          if (cycle === 2) {
            try { await xbox.killApp(cfg, pfn); } catch (e) { /* erwartbar */ }
            await sleep(2000);
            await xbox.launchApp(cfg, null, family, pfn);
          }
          out.steps.push('gate-zyklus ' + cycle + ': close->open' + (cycle === 2 ? '->close->open' : '') + '->poll(90s)');
          log('Foreground-Zyklus ' + cycle + ': App gestartet, poll 9127 (90 s)');
          for (let poll = 0; poll < 90 && !gateUp; poll++) {
            if (poll > 0) await sleep(1000);
            try { await portalGet(); gateUp = true; } catch (e) { /* weiter */ }
          }
        }
        }
        out.gatePortalUp = gateUp;
        if (!gateUp) {
          out.ok = false;
          out.error = 'FOREGROUND-ZYKLUS: Portal 9127 nach 3 close->open-Zyklen nicht erreichbar — Lauf abgebrochen, zaehlt nicht, keine Dateien gepusht (Plattformbefund)';
          log('GATE-ABBRUCH: ' + out.error);
          try {
            const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
            await xbox.screenshot(cfg, shot);
            out.screenshot = shot;
          } catch (e) { /* optional */ }
          out.finished = new Date().toISOString();
          try {
            fs.renameSync(pending, path.join(dir, 'done-' + Date.now() + '.json'));
            fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(out, null, 1));
          } catch (e) { log('Ergebnis schreiben fehlgeschlagen: ' + e.message); }
          return out;
        }
        out.steps.push('gate ok: portal 9127 UP');
        log('Foreground-Gate bestanden: Portal 9127 UP');

        const dest = 'games/' + game;
        const overlayDest = 'drive_c/_z_write';
        log('Ziel-Paket: ' + pfn);

        // KEIN Kill hier: Das Gate hat die App bewusst am Laufen (entweder
        // Vorlauf oder nach Zyklus) — der Spielstart-POST geht an die
        // LAUFENDE App. Kill erfolgt erst nach der Wartezeit (Log-Flush).

        // config.conf: use_existing_files=false erzwingen (Overlay vor Spielroot)
        let configText = '';
        let configSource = overlayDest;
        try { configText = await xbox.readFileFull(cfg, 'LocalAppData', pfn, overlayDest, 'config.conf'); }
        catch (e) {
          configSource = dest;
          try { configText = await xbox.readFileFull(cfg, 'LocalAppData', pfn, dest, 'config.conf'); }
          catch (e2) { log('config.conf nicht lesbar - leere Config wird gepusht: ' + String((e2 && e2.message) || e2)); }
        }
        out.configSource = configSource;
        const cfgLines = String(configText || '').split(/\r?\n/);
        while (cfgLines.length && cfgLines[cfgLines.length - 1] === '') cfgLines.pop();
        let foundCfg = false;
        const cfgUpdated = cfgLines.map(function (line) {
          if (/^(\s*)use_existing_files(?:\s*[=:]\s*|\s+)/.test(line)) { foundCfg = true; return line.replace(/^(.*?)use_existing_files(?:\s*[=:]\s*|\s+).*$/, '$1use_existing_files=false'); }
          return line;
        });
        if (!foundCfg) cfgUpdated.push('use_existing_files=false');
        const tmp = path.join(dir, 'wp2-tmp');
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        fs.writeFileSync(path.join(tmp, 'config.conf'), cfgUpdated.join('\n') + '\n');
        await xbox.pushPath(cfg, path.join(tmp, 'config.conf'), pfn, overlayDest, false, 'LocalAppData');
        out.steps.push('config use_existing_files=false -> ' + overlayDest);
        log('config use_existing_files=false gepusht (Quelle ' + configSource + ')');

        // Voll-Rebuild erzwingen: files/version=0 -> SCs Unpacker loescht
        // selbst den alten Baum und entpackt die ISO komplett (VERSION=5).
        // Referenzlog-Beweis (00-55-13-963Z): gelesen wird Z:\files\version,
        // und das Overlay drive_c/_z_write/files/version SCHATTET den Base-
        // Baum (Z:-Schreibzugriffe landen dort; ein Base-Push nach
        // games/severedchains/files scheitert an WPd "File move failed",
        // weil der Base-Pfad nicht existiert). Marke NUR ins Overlay.
        fs.writeFileSync(path.join(tmp, 'version'), '0\n');
        await xbox.pushPath(cfg, path.join(tmp, 'version'), pfn, overlayDest + '/files', false, 'LocalAppData');
        out.steps.push('files/version=0 -> ' + overlayDest + '/files (Voll-Rebuild erzwungen)');
        log('files/version=0 gepusht (Overlay)');

        // Varianten-Jar unter dem festen Classpath-Namen pushen
        const jarLocal = path.join(tmp, jarName);
        fs.copyFileSync(jarPath, jarLocal);
        await xbox.pushPath(cfg, jarLocal, pfn, dest, false, 'LocalAppData');
        out.steps.push('jar gepusht -> ' + dest + '/' + jarName);
        log('jar (' + out.variant + ') gepusht nach ' + dest + '/' + jarName);

        // Startdateien (wie autoloop .249/.254: exe, full-Args mit -Xlog, launch)
        const scgame = require(path.join(__dirname, '..', 'scgame.js'));
        fs.writeFileSync(path.join(tmp, 'tiramisu_exe.txt'), scgame.exe);
        fs.writeFileSync(path.join(tmp, 'tiramisu_args.txt'), scgame.buildArgs('full'));
        const launchDir = path.join(tmp, scgame.launchDir);
        fs.mkdirSync(launchDir, { recursive: true });
        fs.writeFileSync(path.join(launchDir, scgame.launchName), scgame.launchContent);
        const modsDir = path.join(tmp, 'sc-mods', 'mods');
        fs.rmSync(modsDir, { recursive: true, force: true });
        fs.mkdirSync(modsDir, { recursive: true });
        fs.writeFileSync(path.join(modsDir, 'placeholder.txt'), '');
        await xbox.pushPath(cfg, modsDir, pfn, dest, false, 'LocalAppData');
        await xbox.pushPath(cfg, path.join(tmp, 'tiramisu_exe.txt'), pfn, dest, false, 'LocalAppData');
        await xbox.pushPath(cfg, path.join(tmp, 'tiramisu_args.txt'), pfn, dest, false, 'LocalAppData');
        await xbox.pushPath(cfg, launchDir, pfn, dest, false, 'LocalAppData');
        out.steps.push('startdateien gepusht');
        log('startdateien gepusht');

        // Spielstart-POST (Gate bestanden: Portal ist oben). Zwei POST-
        // Versuche ohne Re-Launch (kein Doppel-Launch erzwingen).
        let gameStart = '';
        for (let attempt = 1; attempt <= 2 && gameStart !== 'ok'; attempt++) {
          try {
            await portalPost('/launch/' + encodeURIComponent(game));
            gameStart = 'ok';
          } catch (e) {
            gameStart = 'fehlgeschlagen: ' + String((e && e.message) || e);
            log('Spielstart-POST Versuch ' + attempt + '/2: ' + gameStart);
            if (attempt < 2) await sleep(3000);
          }
        }
        out.gameStart = gameStart;
        out.steps.push('spielstart: ' + gameStart);
        log('spielstart: ' + gameStart);

        // Warte-Logik (User-Vorgabe: 90 s Default). BENANNTE AUSNAHME mit
        // Messgrund: Der Voll-Unpack dauert nachweislich >150 s (.62-Runde
        // mitten in DRGN24 bei 150 s; 4 Discs) — files/version=5 wird erst
        // AM UNPACK-ENDE geschrieben, der Voll-Unpack-Nachweis (version=5 +
        // DRGN22.BIN/1104/1..6) ist bei fixem 90-s-Wait UNMOEGLICH. Deshalb:
        // 90 s Floor, danach abschluss-basiert — alle 10 s Overlay-files/
        // version pollen (==5 => Unpack fertig, 45 s Gnadenfrist fuer
        // Renderer/Title), FRUEH-AUS bei Portal-Tod >=45 s (App/Gast-Crash,
        // kein sinnloses Warten), Hartdeckel waitCapMs (Default 15 min).
        const waitCapMs = Number(job.waitCapMs || 900000);
        const waitMinMs = Number(job.waitMinMs || 90000);
        let waitedMs = 0;
        let portalDownSince = null;
        out.waitEvents = [];
        log('warte: Floor 90 s, dann abschluss-basiert (version=5 / Portal-Tod >=45s / Deckel ' + waitCapMs + ' ms)');
        while (waitedMs < waitCapMs) {
          await sleep(10000);
          waitedMs += 10000;
          let up = false;
          try { await portalGet(); up = true; } catch (e) { /* unten */ }
          if (!up) {
            if (portalDownSince === null) { portalDownSince = waitedMs; out.waitEvents.push('t+' + waitedMs + 'ms portal down'); }
            if (waitedMs - portalDownSince >= 45000 && waitedMs >= waitMinMs) { out.gameEnd = 'portal down >=45s (App/Gast-Ende)'; break; }
          } else portalDownSince = null;
          if (waitedMs >= waitMinMs) {
            try {
              const v = await xbox.readFileFull(cfg, 'LocalAppData', pfn, 'drive_c/_z_write/files', 'version');
              if (String(v).trim() === '5') { out.gameEnd = 'unpack complete (version=5) at t+' + waitedMs + 'ms'; out.waitEvents.push(out.gameEnd); await sleep(45000); waitedMs += 45000; break; }
            } catch (e) { /* version noch nicht lesbar/geschrieben */ }
          }
        }
        out.waitedMs = waitedMs;
        out.steps.push('wartezeit ' + waitedMs + ' ms (' + (out.gameEnd || 'Deckel erreicht') + ')');
        log('wartezeit vorbei: ' + waitedMs + ' ms — ' + (out.gameEnd || 'Deckel erreicht'));

        // Screenshot (vor Kill - Zustand am Ende der Wartezeit)
        try {
          const shot = path.join(dir, 'screenshot-' + Date.now() + '.png');
          await xbox.screenshot(cfg, shot);
          out.screenshot = shot;
          out.steps.push('screenshot ok');
          log('Screenshot: ' + shot);
        } catch (e) { out.steps.push('screenshot fehlgeschlagen: ' + String((e && e.message) || e)); }

        // Kill vor Pull (laufende App haelt Logs offen - Flush erzaehlen)
        try { await xbox.killApp(cfg, pfn); out.steps.push('kill-nach-wait ok'); log('kill-nach-wait ok'); }
        catch (e) { out.steps.push('kill-nach-wait ignoriert: ' + String((e && e.message) || e).slice(0, 120)); }
        await sleep(5000);

        let pulled = null;
        try {
          pulled = await xbox.pullLogs(cfg, pfn, job.saveRoot || '/storage/emulated/0/XboxLogs');
          out.steps.push('logs: ' + (pulled && pulled.message));
          out.pullDir = pulled && pulled.dir;
          log('logs: ' + (pulled && pulled.message));
        } catch (e) { out.steps.push('log-pull fehlgeschlagen: ' + String((e && e.message) || e)); }

        // Nachweis Voll-Unpack (Dirigent, ISO-Session-Befund): files/version
        // am Unpack-Ende + files/SECT/DRGN22.BIN/1104/1..6 im Overlay.
        const listNames = async function (sub) {
          try {
            const res = await xbox.listFiles(cfg, 'LocalAppData', pfn, sub);
            const arr = Array.isArray(res) ? res : ((res && (res.items || res.files || res.Entries)) || []);
            return arr.map(function (e) { return String((e && (e.name || e.Name || e.Id)) || '?') + (Number((e && (e.type !== undefined ? e.type : e.Type))) === 32 ? '' : '/'); });
          } catch (e) { return ['LISTE FEHLGESCHLAGEN: ' + String((e && e.message) || e).slice(0, 120)]; }
        };
        const filesRootEntries = await listNames(overlayDest + '/files');
        const drgn1104Entries = await listNames(overlayDest + '/files/SECT/DRGN22.BIN/1104');
        let versionContent = null;
        try {
          const vf = await xbox.readFileFull(cfg, 'LocalAppData', pfn, overlayDest + '/files', 'version');
          versionContent = String(vf).trim();
        } catch (e) { versionContent = 'NICHT LESBAR: ' + String((e && e.message) || e).slice(0, 120); }
        out.unpackVerify = { filesVersion: versionContent, filesRootEntries: filesRootEntries, drgn22_1104: drgn1104Entries };
        log('unpackVerify: version=' + versionContent + ' drgn1104=' + drgn1104Entries.join(',').slice(0, 300));
        out.steps.push('unpackVerify version=' + versionContent + ' drgn1104=' + drgn1104Entries.length + ' Eintraege');

        // WP2-Marker-Digest ueber ALLE gezogenen Logs (letzte N Treffer je Muster)
        const markerSets = [
          ['scuwpp-serial', /scuwpp_serial_unpack/, 20],
          ['unpack-rebuild', /Deleting old unpacked files|Files deleted in|version/, 8],
          ['unpack-progress', /unpack|Unpack|DRGN|SECT|ISO/i, 40],
          ['stringtable', /StringTable|intern/i, 20],
          ['heap-corrupt', /c0000374|c0000|heap corruption|corrupt/i, 20],
          ['renderer', /RENDERER|RenderEngine|render/i, 20],
          ['fatal', /fatal|EXCEPTION_ACCESS_VIOLATION|hs_err|exit code|ExitProcess|terminate/i, 30],
          ['java-exc', /Exception in thread|Error occurred during initialization|UnsatisfiedLink|ClassNot|OutOfMemory/i, 20],
          ['existing-files', /use_existing_files|Using existing files/, 4],
          ['mods-audio', /findMods|bootMods|mods|audio|Audio/i, 12]
        ];
        if (pulled && pulled.dir) {
          try {
            const pfiles = ((pulled.files || []).filter(function (f) { return f.ok; })).map(function (f) { return f.local; });
            let digest = '# WP2 A/B marker digest - ' + (job.name || '?') + ' (' + new Date().toISOString() + ')\n';
            digest += '# variant=' + out.variant + ' jar=' + jsha + ' pfn=' + pfn + ' gameStart=' + gameStart + '\n';
            for (const f of pfiles) {
              let text = '';
              try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
              const base = path.basename(f);
              for (const ms of markerSets) {
                const hits = String(text).split(/\r?\n/).filter(function (l) { return ms[1].test(l); });
                const last = hits.slice(-ms[2]);
                if (last.length) digest += '\n## ' + base + ' :: ' + ms[0] + '\n' + last.join('\n') + '\n';
              }
            }
            const digestPath = path.join(pulled.dir, 'wp2-digest.txt');
            fs.writeFileSync(digestPath, digest);
            out.wp2Digest = digestPath;
            log('WP2-Digest: ' + digestPath);
            String(digest).split(/\r?\n/).forEach(function (l) { if (l) log('WP2|' + l.slice(0, 300)); });
            fs.writeFileSync(path.join(pulled.dir, 'result.json'), JSON.stringify(out, null, 1));
          } catch (e) { log('Digest fehlgeschlagen: ' + String((e && e.message) || e)); }
        }
        out.ok = gameStart === 'ok';
      } else {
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
      }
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
