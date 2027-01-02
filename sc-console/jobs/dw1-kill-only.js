'use strict';

const probes = require('./scuwpp-probes.js');

const FAMILY = 'BrookLP-hub.DW1UWP';

async function run(ctx, job) {
  const settings = job || {};
  if (settings.family !== FAMILY) throw new Error('DW1-Kill-only ist nur fuer BrookLP-hub.DW1UWP zulaessig');
  const releaseXbox = ctx.acquireXboxLock ? await ctx.acquireXboxLock('dw1-kill-only') : null;
  try {
    const listed = await ctx.xboxApi.listApps(ctx.xboxCfg);
    const apps = Array.isArray(listed) ? listed : ((listed && listed.apps) || []);
    const app = probes.selectPackage(apps, FAMILY);
    if (!app) {
      return { ok: true, stopped: false, family: FAMILY, reason: 'not-installed', steps: ['DW1UWP nicht installiert'] };
    }
    const fullName = String(app.fullName || '');
    if (!fullName) throw new Error('DW1UWP-Paket ohne fullName');
    await ctx.xboxApi.killApp(ctx.xboxCfg, fullName);
    return { ok: true, stopped: true, family: FAMILY, packageFullName: fullName, steps: ['kill ' + fullName + ' ok'] };
  } finally {
    if (releaseXbox) releaseXbox();
  }
}

module.exports = { run: run, FAMILY: FAMILY };
