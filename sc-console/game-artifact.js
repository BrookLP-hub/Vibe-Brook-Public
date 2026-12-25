'use strict';

const fs = require('fs');
const path = require('path');

const JAR_NAME = 'lod-game-ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb.jar';

function stageExistingFilesJar(romDir, artifactsDir) {
  const sourceDir = artifactsDir || path.join(__dirname, 'artifacts');
  const source = path.join(sourceDir, JAR_NAME);
  if (!fs.existsSync(source)) return null;
  fs.mkdirSync(romDir, { recursive: true });
  const target = path.join(romDir, JAR_NAME);
  fs.copyFileSync(source, target);
  return target;
}

function getExistingFilesJar(romDir) {
  const candidate = path.join(romDir, JAR_NAME);
  return fs.existsSync(candidate) ? candidate : null;
}

function withExistingFilesValue(configText, enabled) {
  const value = Boolean(enabled);
  const lines = String(configText || '').split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  let found = false;
  const updated = lines.map(function (line) {
    const match = line.match(/^(\s*)use_existing_files(?:\s*[=:]\s*|\s+).*$/);
    if (!match) return line;
    found = true;
    return match[1] + 'use_existing_files=' + value;
  });
  if (!found) {
    while (updated.length && updated[updated.length - 1] === '') updated.pop();
    updated.push('use_existing_files=' + value);
  }
  return updated.join('\n') + '\n';
}

function withExistingFilesEnabled(configText) {
  return withExistingFilesValue(configText, true);
}

module.exports = {
  JAR_NAME: JAR_NAME,
  stageExistingFilesJar: stageExistingFilesJar,
  getExistingFilesJar: getExistingFilesJar,
  withExistingFilesValue: withExistingFilesValue,
  withExistingFilesEnabled: withExistingFilesEnabled
};
