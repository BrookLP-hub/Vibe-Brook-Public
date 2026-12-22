'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const releaseUtils = require('../release-utils');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-release-test-'));
  t.after(function () { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

function hash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function asset(name, content, withDigest) {
  return {
    name: name,
    browser_download_url: 'https://example.invalid/' + name,
    digest: withDigest === false ? null : 'sha256:' + hash(content)
  };
}

test('hash metadata and SHA256SUMS are parsed', function () {
  const digest = hash('msix');
  assert.equal(releaseUtils.normalizeHash('sha256:' + digest.toUpperCase()), digest);
  assert.equal(releaseUtils.assetHash({ digest: 'sha256:' + digest }), digest);
  const sums = releaseUtils.parseSha256Sums(digest + '  Tiramisu.msix\n' + hash('cer') + ' *dev.cer\n' + hash('x') + ' EdgeSpoof.msix\n');
  assert.deepEqual(sums, { 'Tiramisu.msix': digest, 'dev.cer': hash('cer') });
});

test('only allowed assets are selected and duplicates fail', function () {
  const selected = releaseUtils.selectAssets([
    asset('Tiramisu.msix', 'a'),
    asset('EdgeSpoof.msix', 'b'),
    asset('dev.cer', 'c'),
    asset('notes.txt', 'd')
  ]);
  assert.deepEqual(selected.map(function (item) { return item.name; }), ['Tiramisu.msix', 'dev.cer']);
  assert.throws(function () {
    releaseUtils.selectAssets([asset('dev.cer', 'a'), asset('dev.cer', 'b')]);
  }, /Doppeltes Release-Asset/);
});

test('matching cached hash avoids a download', async function (t) {
  const dir = tempDir(t);
  const dest = path.join(dir, 'Tiramisu.msix');
  fs.writeFileSync(dest, 'good');
  let calls = 0;
  const result = await releaseUtils.downloadVerified(asset('Tiramisu.msix', 'good'), dest, hash('good'), async function () { calls += 1; });
  assert.equal(result, dest);
  assert.equal(calls, 0);
});

test('same-size corrupt cache is replaced after verification', async function (t) {
  const dir = tempDir(t);
  const dest = path.join(dir, 'Tiramisu.msix');
  fs.writeFileSync(dest, 'bad');
  let calls = 0;
  await releaseUtils.downloadVerified(asset('Tiramisu.msix', 'good'), dest, hash('good'), async function (url, out) {
    calls += 1;
    fs.writeFileSync(out, 'good');
  });
  assert.equal(calls, 1);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'good');
});

test('hash mismatch never renames the temporary download', async function (t) {
  const dir = tempDir(t);
  const dest = path.join(dir, 'Tiramisu.msix');
  await assert.rejects(releaseUtils.downloadVerified(asset('Tiramisu.msix', 'good'), dest, hash('good'), async function (url, out) {
    fs.writeFileSync(out, 'bad');
  }), /SHA-256-Mismatch/);
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.readdirSync(dir).some(function (name) { return name.includes('.tmp-'); }), false);
});

test('SHA256SUMS verifies both required assets and ignores spoof files', async function (t) {
  const dir = tempDir(t);
  const contents = { 'Tiramisu.msix': 'msix', 'dev.cer': 'cer' };
  const sums = hash('msix') + '  Tiramisu.msix\n' + hash('cer') + '  dev.cer\n';
  const calls = [];
  const files = await releaseUtils.downloadReleaseAssets({
    tag: 'v1.2.3.4',
    assets: [
      asset('Tiramisu.msix', 'msix', false),
      asset('dev.cer', 'cer', false),
      asset('SHA256SUMS', sums, false),
      asset('EdgeSpoof.msix', 'spoof', false)
    ]
  }, dir, async function (url, out) {
    const name = url.split('/').pop();
    calls.push(name);
    fs.writeFileSync(out, name === 'SHA256SUMS' ? sums : contents[name]);
  });
  assert.equal(files.length, 2);
  assert.deepEqual(calls.sort(), ['SHA256SUMS', 'Tiramisu.msix', 'dev.cer'].sort());
  assert.equal(calls.includes('EdgeSpoof.msix'), false);
});

test('asset metadata digests work without SHA256SUMS', async function (t) {
  const dir = tempDir(t);
  const files = await releaseUtils.downloadReleaseAssets({
    tag: 'v1.2.3.4',
    assets: [asset('Tiramisu.msix', 'msix'), asset('dev.cer', 'cer')]
  }, dir, async function (url, out) {
    fs.writeFileSync(out, url.endsWith('dev.cer') ? 'cer' : 'msix');
  });
  assert.equal(files.length, 2);
});

test('missing trust root fails before installation files are accepted', async function (t) {
  const dir = tempDir(t);
  let calls = 0;
  await assert.rejects(releaseUtils.downloadReleaseAssets({
    tag: 'v1.2.3.4',
    assets: [asset('Tiramisu.msix', 'msix', false), asset('dev.cer', 'cer', false)]
  }, dir, async function () { calls += 1; }), /Kein SHA-256/);
  assert.equal(calls, 0);
});
