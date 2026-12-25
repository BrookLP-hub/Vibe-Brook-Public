#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const gameArtifact = require('./game-artifact.js');

const DEFAULT_INPUT_DIR = '/storage/emulated/0/Roms/TloD roms';
const DEFAULT_DISCS = [
  { name: 'Legend of Dragoon, The (USA) (Disc 1).bin', bytes: 484951824 },
  { name: 'Legend of Dragoon, The (USA) (Disc 2).bin', bytes: 576009504 },
  { name: 'Legend of Dragoon, The (USA) (Disc 3).bin', bytes: 559173888 },
  { name: 'Legend of Dragoon, The (USA) (Disc 4).bin', bytes: 748204128 }
];

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function discoverDiscs(inputDir, expectedDiscs) {
  const expected = expectedDiscs || DEFAULT_DISCS;
  return expected.map(function (disc) {
    const filePath = path.join(inputDir, disc.name);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('BIN ist keine Datei: ' + filePath);
    if (stat.size !== disc.bytes) {
      throw new Error('BIN-Groesse stimmt nicht: ' + disc.name + ': erwartet ' + disc.bytes + ', gefunden ' + stat.size);
    }
    if (stat.size % 2352 !== 0) throw new Error('BIN ist nicht sektoraligniert: ' + filePath);
    return { name: disc.name, bytes: stat.size, path: filePath };
  });
}

function itemName(item) {
  return String((item && (item.Name || item.name || item.FileName)) || '');
}

function itemSize(item) {
  const value = item && (item.FileSize !== undefined ? item.FileSize : item.Size);
  return value === undefined || value === null ? null : Number(value);
}

function isDirectory(item) {
  if (!item) return false;
  if (item.Type !== undefined || item.type !== undefined) return Number(item.Type !== undefined ? item.Type : item.type) === 16;
  return itemSize(item) === null;
}

async function listItems(xboxApi, xboxCfg, pfn, sub) {
  const listing = await xboxApi.listFiles(xboxCfg, 'LocalAppData', pfn, sub);
  return (listing && (listing.items || listing.files || listing.Entries)) || (Array.isArray(listing) ? listing : []);
}

async function findPackage(xboxApi, xboxCfg) {
  const response = await xboxApi.listApps(xboxCfg);
  const apps = (response && response.apps) || [];
  const app = apps.find(function (candidate) {
    return /^Xan\.Tiramisu/i.test(candidate.fullName || '') && candidate.fullName;
  });
  if (!app) throw new Error('Tiramisu-Paket nicht gefunden; paket mit --package <full-name> angeben');
  return app.fullName;
}

async function readExistingConfig(xboxApi, xboxCfg, pfn, gameRoot, overlayRoot) {
  try {
    const config = await xboxApi.readFileFull(xboxCfg, 'LocalAppData', pfn, overlayRoot, 'config.conf');
    if (typeof config !== 'string') throw new Error('config.conf ist kein Text');
    return { text: config, source: overlayRoot };
  } catch (overlayError) {
    try {
      const config = await xboxApi.readFileFull(xboxCfg, 'LocalAppData', pfn, gameRoot, 'config.conf');
      if (typeof config !== 'string') throw new Error('config.conf ist kein Text');
      return { text: config, source: gameRoot };
    } catch (baseError) {
      throw new Error('config.conf weder im Overlay noch im Spielroot lesbar: ' + String((baseError && baseError.message) || baseError));
    }
  }
}

async function ensureRemoteDirectory(xboxApi, xboxCfg, pfn, parent, name, stagingRoot) {
  const items = await listItems(xboxApi, xboxCfg, pfn, parent);
  const existing = items.find(function (item) { return itemName(item).toLowerCase() === name.toLowerCase(); });
  if (existing) {
    if (!isDirectory(existing)) throw new Error('Remote-Pfad ist keine Directory: ' + parent + '/' + name);
    return false;
  }
  const staging = path.join(stagingRoot, name);
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(path.join(staging, '.keep'), '');
  await xboxApi.pushPath(xboxCfg, staging, pfn, parent, true, 'LocalAppData');
  const updated = await listItems(xboxApi, xboxCfg, pfn, parent);
  const created = updated.find(function (item) { return itemName(item).toLowerCase() === name.toLowerCase() && isDirectory(item); });
  if (!created) throw new Error('Remote-Directory wurde nicht sichtbar: ' + parent + '/' + name);
  return true;
}

async function pushFileVerified(xboxApi, xboxCfg, pfn, remoteDir, disc) {
  const before = await listItems(xboxApi, xboxCfg, pfn, remoteDir);
  const existing = before.find(function (item) { return itemName(item).toLowerCase() === disc.name.toLowerCase(); });
  if (existing && isDirectory(existing)) throw new Error('BIN-Ziel ist eine Directory: ' + remoteDir + '/' + disc.name);
  if (existing && itemSize(existing) === disc.bytes) return 'skipped';
  await xboxApi.pushPath(xboxCfg, disc.path, pfn, remoteDir, false, 'LocalAppData');
  const after = await listItems(xboxApi, xboxCfg, pfn, remoteDir);
  const uploaded = after.find(function (item) { return itemName(item).toLowerCase() === disc.name.toLowerCase() && !isDirectory(item); });
  if (!uploaded || itemSize(uploaded) !== disc.bytes) {
    throw new Error('Remote-Groesse nach Upload falsch: ' + disc.name);
  }
  return 'pushed';
}

async function prepareBinUnpack(options) {
  const xboxApi = options.xboxApi;
  const xboxCfg = options.xboxCfg || {};
  const logger = options.logger || function () {};
  const inputDir = options.inputDir || DEFAULT_INPUT_DIR;
  const discs = discoverDiscs(inputDir, options.expectedDiscs);
  const pfn = options.pfn || await findPackage(xboxApi, xboxCfg);
  const gameRoot = 'games/severedchains';
  const overlayRoot = 'drive_c/_z_write';
  let currentConfig = options.apply ? null : await readExistingConfig(xboxApi, xboxCfg, pfn, gameRoot, overlayRoot);
  const result = {
    applied: Boolean(options.apply),
    pfn: pfn,
    inputDir: inputDir,
    totalBytes: discs.reduce(function (sum, disc) { return sum + disc.bytes; }, 0),
    configSource: currentConfig ? currentConfig.source : null,
    discs: []
  };
  if (!options.apply) {
    result.message = 'Dry-run erfolgreich; mit --apply uebertragen und Neuaufbau vorbereiten';
    return result;
  }

  try {
    await xboxApi.killApp(xboxCfg, pfn);
  } catch (error) {
    logger('Tiramisu war nicht aktiv oder liess sich nicht stoppen: ' + String((error && error.message) || error));
  }
  await (options.sleep || sleep)(options.appStopDelayMs === undefined ? 3000 : options.appStopDelayMs);
  currentConfig = await readExistingConfig(xboxApi, xboxCfg, pfn, gameRoot, overlayRoot);
  result.configSource = currentConfig.source;

  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-bin-unpack-'));
  try {
    await ensureRemoteDirectory(xboxApi, xboxCfg, pfn, gameRoot, 'isos', stagingRoot);
    for (const disc of discs) {
      const status = await pushFileVerified(xboxApi, xboxCfg, pfn, gameRoot + '/isos', disc);
      result.discs.push({ name: disc.name, bytes: disc.bytes, status: status });
      logger(disc.name + ': ' + status);
    }

    await ensureRemoteDirectory(xboxApi, xboxCfg, pfn, overlayRoot, 'files', stagingRoot);
    const versionPath = path.join(stagingRoot, 'version');
    fs.writeFileSync(versionPath, '0\n');
    await xboxApi.pushPath(xboxCfg, versionPath, pfn, overlayRoot + '/files', false, 'LocalAppData');
    const versionItems = await listItems(xboxApi, xboxCfg, pfn, overlayRoot + '/files');
    const remoteVersion = versionItems.find(function (item) { return itemName(item) === 'version' && !isDirectory(item); });
    if (!remoteVersion || itemSize(remoteVersion) !== 2) throw new Error('version=0 wurde auf der Xbox nicht verifiziert');

    const configPath = path.join(stagingRoot, 'config.conf');
    const updatedConfig = gameArtifact.withExistingFilesValue(currentConfig.text, false);
    fs.writeFileSync(configPath, updatedConfig);
    await xboxApi.pushPath(xboxCfg, configPath, pfn, overlayRoot, false, 'LocalAppData');
    const confirmedConfig = await xboxApi.readFileFull(xboxCfg, 'LocalAppData', pfn, overlayRoot, 'config.conf');
    if (confirmedConfig !== updatedConfig) throw new Error('use_existing_files=false wurde auf der Xbox nicht verifiziert');
    result.version = '0';
    result.useExistingFiles = false;
    result.message = 'BIN-Normalunpack vorbereitet; keine Runde gestartet';
    return result;
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = { apply: false, inputDir: DEFAULT_INPUT_DIR, pfn: '', help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--apply') options.apply = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--input-dir' || argument === '--package') {
      const value = argv[++index];
      if (!value) throw new Error('Option braucht einen Wert: ' + argument);
      if (argument === '--input-dir') options.inputDir = value;
      else options.pfn = value;
    } else throw new Error('Unbekannte Option: ' + argument);
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv || process.argv.slice(2));
  if (options.help) {
    process.stdout.write('Usage: node sc-console/prepare-bin-unpack.js [--apply] [--input-dir <dir>] [--package <full-name>]\n');
    return null;
  }
  const configPath = process.env.SC_CONFIG || '/storage/emulated/0/sc-console/config.json';
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const xboxCfg = {
    host: String(process.env.XBOX_HOST || config.xboxHost || '').trim(),
    user: String(process.env.XBOX_USER || config.xboxUser || '').trim(),
    pass: String(process.env.XBOX_PASS || config.xboxPass || ''),
    romDir: String(process.env.XBOX_ROM_DIR || config.romDir || '/storage/emulated/0/Roms').trim()
  };
  if (!xboxCfg.host) throw new Error('Xbox nicht konfiguriert');
  const result = await prepareBinUnpack({
    xboxApi: require('./xbox.js'),
    xboxCfg: xboxCfg,
    inputDir: options.inputDir,
    pfn: options.pfn,
    apply: options.apply,
    logger: function (message) { console.log(message); }
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (require.main === module) {
  main().catch(function (error) {
    process.stderr.write('Fehler: ' + String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_DISCS: DEFAULT_DISCS,
  DEFAULT_INPUT_DIR: DEFAULT_INPUT_DIR,
  discoverDiscs: discoverDiscs,
  prepareBinUnpack: prepareBinUnpack,
  parseArgs: parseArgs,
  main: main
};
