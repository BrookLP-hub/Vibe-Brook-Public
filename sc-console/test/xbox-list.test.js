'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const listing = require('../jobs/xbox-list.js');

test('xbox list reads only the requested paths and preserves item metadata', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-list-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const calls = [];
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () { return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'pfn' }] }; },
      listFiles: async function (cfg, folder, pfn, sub) {
        calls.push(sub);
        return { items: [{ Name: 'LODXA00.XA', Type: 16, FileSize: 10010112 }] };
      }
    }
  };
  const outputPath = path.join(root, 'listing.json');
  const result = await listing.run(ctx, { paths: ['files/XA', 'files/XA/LODXA00.XA'], outputPath: outputPath }, { steps: [] });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['files/XA', 'files/XA/LODXA00.XA']);
  assert.equal(result.listings['files/XA'].items[0].Type, 16);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).pfn, 'pfn');
});
