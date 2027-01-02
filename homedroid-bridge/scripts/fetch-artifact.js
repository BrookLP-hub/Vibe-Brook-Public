#!/usr/bin/env node
'use strict';

const { fetchArtifact } = require('../src/client');
const { safeText } = require('../src/security');

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const options = {
  baseUrl: argument('--url', process.env.HOMEDROID_BRIDGE_URL),
  token: process.env.HOMEDROID_BRIDGE_TOKEN,
  root: argument('--root', ''),
  path: argument('--path', ''),
  outputPath: argument('--output', '')
};

fetchArtifact(options).then((result) => {
  console.log(JSON.stringify(result));
}).catch((err) => {
  console.error(safeText(err.message || err, [options.token], 300));
  process.exitCode = 1;
});
