'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const remover = require('../jobs/xbox-remove-empty-dirs.js');

function context(state, calls) {
  return {
    xboxCfg: {},
    xboxApi: {
      listApps: async function () { return { apps: [{ familyName: 'Xan.Tiramisu_x81jywntpvgne', fullName: 'pfn' }] }; },
      listFiles: async function (cfg, folder, pfn, sub) {
        if (sub === 'files/XA') return { items: state.present ? [{ Name: 'LODXA00.XA', Type: 16 }] : [] };
        if (sub === 'files/XA/LODXA00.XA') return { items: state.children || [] };
        throw new Error('unexpected path ' + sub);
      },
      deleteFile: async function (cfg, folder, pfn, sub, leaf) {
        calls.push({ sub: sub, leaf: leaf });
        state.present = false;
      }
    }
  };
}

test('empty directory removal requires directory type and an empty child listing', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-remove-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const state = { present: true, children: [] };
  const calls = [];
  const result = await remover.run(context(state, calls), { paths: ['files/XA/LODXA00.XA'], outputPath: path.join(root, 'result.json') }, { steps: [] });
  assert.equal(result.ok, true);
  assert.equal(result.results[0].removed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sub, 'files/XA');
});

test('nonempty directory is not deleted', async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-xbox-remove-'));
  t.after(function () { fs.rmSync(root, { recursive: true, force: true }); });
  const state = { present: true, children: [{ Name: 'keep' }] };
  const calls = [];
  const result = await remover.run(context(state, calls), { paths: ['files/XA/LODXA00.XA'], outputPath: path.join(root, 'result.json') }, { steps: [] });
  assert.equal(result.ok, false);
  assert.equal(result.results[0].skipped, 'Verzeichnis nicht leer');
  assert.equal(calls.length, 0);
});
