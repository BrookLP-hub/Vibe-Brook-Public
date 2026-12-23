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

module.exports = { JAR_NAME: JAR_NAME, stageExistingFilesJar: stageExistingFilesJar };
