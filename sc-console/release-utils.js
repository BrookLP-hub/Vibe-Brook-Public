'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALLOWED_ASSETS = ['Tiramisu.msix', 'dev.cer', 'SHA256SUMS'];

function normalizeHash(value) {
  const text = String(value || '').trim();
  const match = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(text);
  return match ? match[1].toLowerCase() : '';
}

function assetHash(asset) {
  return normalizeHash(asset && asset.digest);
}

function parseSha256Sums(text) {
  const sums = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*([a-f0-9]{64})\s+[ *]?(.+?)\s*$/i.exec(line);
    if (!match) continue;
    const name = match[2].replace(/\\/g, '/').split('/').pop();
    if (ALLOWED_ASSETS.indexOf(name) >= 0) sums[name] = match[1].toLowerCase();
  }
  return sums;
}

function selectAssets(assets) {
  const selected = [];
  const seen = new Set();
  for (const asset of assets || []) {
    if (!asset || ALLOWED_ASSETS.indexOf(asset.name) < 0) continue;
    if (seen.has(asset.name)) throw new Error('Doppeltes Release-Asset: ' + asset.name);
    seen.add(asset.name);
    selected.push(asset);
  }
  return selected;
}

function sha256File(file) {
  return new Promise(function (resolve, reject) {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', function (chunk) { hash.update(chunk); });
    stream.on('end', function () { resolve(hash.digest('hex')); });
    stream.on('error', reject);
  });
}

async function verifyFile(file, expected) {
  const expectedHash = normalizeHash(expected);
  if (!expectedHash) throw new Error('Ungültiger SHA-256-Wert für ' + path.basename(file));
  const actualHash = await sha256File(file);
  if (actualHash !== expectedHash) {
    throw new Error('SHA-256-Mismatch für ' + path.basename(file) + ': erwartet ' + expectedHash + ', erhalten ' + actualHash);
  }
  return actualHash;
}

function temporaryPath(dest) {
  return dest + '.tmp-' + process.pid + '-' + crypto.randomUUID();
}

function removeFile(file) {
  try { fs.unlinkSync(file); } catch (err) {}
}

async function downloadVerified(asset, dest, expected, download) {
  const expectedHash = normalizeHash(expected);
  if (!expectedHash) throw new Error('Kein SHA-256 für ' + asset.name + ' in Asset-Metadaten oder SHA256SUMS');
  if (fs.existsSync(dest)) {
    const cachedHash = await sha256File(dest).catch(function () { return ''; });
    if (cachedHash === expectedHash) return dest;
  }
  const temp = temporaryPath(dest);
  try {
    await download(asset.browser_download_url, temp);
    await verifyFile(temp, expectedHash);
    fs.renameSync(temp, dest);
    return dest;
  } catch (err) {
    removeFile(temp);
    throw err;
  }
}

async function downloadChecksums(asset, dest, download) {
  const metadataHash = assetHash(asset);
  if (metadataHash) {
    await downloadVerified(asset, dest, metadataHash, download);
    return parseSha256Sums(fs.readFileSync(dest, 'utf8'));
  }
  const temp = temporaryPath(dest);
  try {
    await download(asset.browser_download_url, temp);
    const sums = parseSha256Sums(fs.readFileSync(temp, 'utf8'));
    if (!Object.keys(sums).length) throw new Error('SHA256SUMS enthält keine verwendbaren Hashes');
    fs.renameSync(temp, dest);
    return sums;
  } catch (err) {
    removeFile(temp);
    throw err;
  }
}

async function downloadReleaseAssets(release, downloadDir, download) {
  fs.mkdirSync(downloadDir, { recursive: true });
  const assets = selectAssets(release && release.assets);
  const byName = {};
  for (const asset of assets) byName[asset.name] = asset;
  let sums = {};
  if (byName.SHA256SUMS) {
    sums = await downloadChecksums(byName.SHA256SUMS, path.join(downloadDir, release.tag + '__SHA256SUMS'), download);
  }
  const files = [];
  for (const name of ['Tiramisu.msix', 'dev.cer']) {
    const asset = byName[name];
    if (!asset) throw new Error('Pflicht-Asset fehlt: ' + name);
    const expected = assetHash(asset) || sums[name];
    const dest = path.join(downloadDir, release.tag + '__' + name);
    files.push(await downloadVerified(asset, dest, expected, download));
  }
  return files;
}

module.exports = {
  ALLOWED_ASSETS: ALLOWED_ASSETS,
  assetHash: assetHash,
  downloadReleaseAssets: downloadReleaseAssets,
  downloadVerified: downloadVerified,
  normalizeHash: normalizeHash,
  parseSha256Sums: parseSha256Sums,
  selectAssets: selectAssets,
  sha256File: sha256File,
  verifyFile: verifyFile
};
