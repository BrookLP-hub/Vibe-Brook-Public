'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const test = require('node:test');

const projectRoot = path.resolve(__dirname, '..');

test('runtime sources stay independent from layered project implementations', function () {
  const files = ['server.js'].concat(fs.readdirSync(path.join(projectRoot, 'lib')).map(function (file) {
    return path.join('lib', file);
  }));
  for (const file of files) {
    const source = fs.readFileSync(path.join(projectRoot, file), 'utf8');
    assert.equal(/sc-console|sc-mcp|DW1|SCUWPP|Tiramisu|Contoso|Fabrikam/i.test(source), false, file + ' enthaelt eine projektbezogene Abhängigkeit');
  }
});

test('prototype has no runtime package dependencies', function () {
  const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
});
