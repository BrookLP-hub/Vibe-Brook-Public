'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const hashing = require('../jobs/xbox-hash.js');

test('xbox hash downloads a console file and compares SHA-256', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-hash-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const expectedSha256 = crypto.createHash('sha256').update('abc').digest('hex');
  const ctx = {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () { return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'pfn' }] }; },
      readFileFull: async function (cfg, folder, pfn, sub, name, local) {
        fs.writeFileSync(local, 'abc');
        return { size: 3, local: local };
      }
    }
  };
  const outputPath = path.join(root, 'result.json');
  const result = await hashing.run(ctx, { files: [{ sub: 'games/severedchains', name: 'game.jar', expectedSha256: expectedSha256 }], downloadDir: root, outputPath: outputPath }, { steps: [] });
  assert.equal(result.ok, true);
  assert.equal(result.entries[0].size, 3);
  assert.equal(result.entries[0].actualSha256, expectedSha256);
  assert.equal(JSON.parse(fs.readFileSync(outputPath, 'utf8')).entries[0].ok, true);
});
