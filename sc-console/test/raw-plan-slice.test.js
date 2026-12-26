'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const slice = require('../jobs/raw-plan-slice.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-raw-slice-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const full = path.join(root, 'payload.bin');
  fs.writeFileSync(full, 'payload');
  const planPath = path.join(root, 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify([{ full: full, name: 'files/SECT/DRGN22.BIN/1104/1', relative: 'SECT/DRGN22.BIN/1104/1' }]));
  return { root: root, full: full, planPath: planPath };
}

test('raw plan slice reports selected entries without console access', async function (t) {
  const f = fixture(t);
  const outputPath = path.join(f.root, 'report.json');
  const out = { steps: [] };
  const result = await slice.run(null, { planCachePath: f.planPath, startIndex: 0, count: 1, outputPath: outputPath }, out);
  assert.equal(result.ok, true);
  assert.equal(result.pushed, false);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].size, 7);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).entries[0].name, 'files/SECT/DRGN22.BIN/1104/1');
});

test('raw plan slice direct push preserves the relative destination and verifies size', async function (t) {
  const f = fixture(t);
  const pushes = [];
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () { return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'pfn' }] }; },
      killApp: async function () {},
      pushPath: async function (cfg, source, pfn, dest) { pushes.push({ source: source, dest: dest }); },
      listFiles: async function () { return { items: [{ Name: '1', FileSize: 7 }] }; }
    }
  };
  const result = await slice.run(ctx, { planCachePath: f.planPath, startIndex: 0, count: 1, push: true, outputPath: path.join(f.root, 'push.json') }, { steps: [] });
  assert.equal(result.ok, true);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].dest, 'drive_c/_z_write/files/SECT/DRGN22.BIN/1104');
  assert.equal(result.verification[0].verified, true);
});

test('raw plan slice falls back to a relative ZIP when direct push fails', async function (t) {
  const f = fixture(t);
  const pushes = [];
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () { return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'pfn' }] }; },
      killApp: async function () {},
      pushPath: async function (cfg, source, pfn, dest) {
        pushes.push({ source: source, dest: dest });
        if (source === f.full) throw new Error('File move failed');
      },
      listFiles: async function () { return { items: [{ Name: '1', FileSize: 7 }] }; }
    }
  };
  const result = await slice.run(ctx, { planCachePath: f.planPath, startIndex: 0, count: 1, push: true, zipFallback: true, verifyPolls: 1, outputPath: path.join(f.root, 'fallback.json') }, { steps: [] });
  assert.equal(result.ok, true);
  assert.equal(pushes.length, 2);
  assert.equal(path.basename(pushes[1].source), 'files');
  assert.equal(result.verification[0].method, 'zip');
  assert.equal(result.verification[0].verified, true);
  assert.equal(result.verification[0].directError, 'File move failed');
});

test('raw plan slice rejects parent traversal in destination names', function () {
  assert.throws(function () { slice.destinationFor('files/../outside', 'drive_c/_z_write'); }, /Ungueltiger Plan-Pfad/);
});
