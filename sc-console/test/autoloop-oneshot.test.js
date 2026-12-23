'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const autoloop = require('../autoloop.js');

function makeCtx(overrides) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-oneshot-'));
  const calls = { listApps: 0, pullLogs: [] };
  const state = Object.assign({ saveRoot: '/tmp/xboxlogs', familyFallback: 'Xan.Tiramisu_x81jywntpvgne' }, (overrides && overrides.state) || {});
  fs.writeFileSync(path.join(dir, 'autoloop.json'), JSON.stringify(state));
  const xboxApi = {
    listApps: async function () {
      calls.listApps++;
      return { apps: [{ fullName: 'Xan.Tiramisu_0.2.54.54_x64__x81jywntpvgne', familyName: 'Xan.Tiramisu_x81jywntpvgne' }] };
    },
    pullLogs: async function (cfg, pfn, saveRoot) {
      calls.pullLogs.push({ host: cfg.host, pfn: pfn, saveRoot: saveRoot });
      return { ok: true, dir: '/tmp/xboxlogs/out', files: [], message: '1 Log-Datei(en) gesichert in /tmp/xboxlogs/out' };
    }
  };
  const ctx = { persistDir: dir, xboxApi: xboxApi, xboxCfg: { host: '192.168.1.104:11443' } };
  return { dir: dir, calls: calls, ctx: ctx };
}

test('Fix 91 one-shot log pull runs once with the installed package full name', async function () {
  const t = makeCtx();
  const r1 = await autoloop.oneShotLogPull(t.ctx);
  assert.equal(r1.skipped, false);
  assert.equal(r1.pfn, 'Xan.Tiramisu_0.2.54.54_x64__x81jywntpvgne');
  assert.equal(t.calls.pullLogs.length, 1);
  assert.equal(t.calls.pullLogs[0].pfn, 'Xan.Tiramisu_0.2.54.54_x64__x81jywntpvgne');
  assert.equal(t.calls.pullLogs[0].saveRoot, '/tmp/xboxlogs');
  const s = JSON.parse(fs.readFileSync(path.join(t.dir, 'autoloop.json'), 'utf8'));
  assert.equal(s.oneShotLogPullDone, true);

  const r2 = await autoloop.oneShotLogPull(t.ctx);
  assert.equal(r2.skipped, true);
  assert.equal(t.calls.pullLogs.length, 1);
});

test('Fix 91 one-shot log pull uses family fallback when the app is not found', async function () {
  const t = makeCtx();
  t.ctx.xboxApi.listApps = async function () { return { apps: [] }; };
  const r = await autoloop.oneShotLogPull(t.ctx);
  assert.equal(r.pfn, 'Xan.Tiramisu_x81jywntpvgne');
  assert.equal(t.calls.pullLogs.length, 1);
});

test('Fix 91 one-shot log pull refuses to run without a configured Xbox', async function () {
  const t = makeCtx();
  t.ctx.xboxCfg = {};
  await assert.rejects(autoloop.oneShotLogPull(t.ctx), /Xbox nicht konfiguriert/);
  assert.equal(t.calls.pullLogs.length, 0);
});
