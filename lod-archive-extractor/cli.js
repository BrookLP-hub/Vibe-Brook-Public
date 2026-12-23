'use strict';

const fs = require('node:fs');
const { discoverImages } = require('./lib/cue.js');
const { Extractor } = require('./lib/extractor.js');

const USAGE = `Legend of Dragoon BIN/CUE- und Archiv-Extractor

Benutzung:
  node cli.js --input-dir <ordner> --output-dir <ordner> [optionen]
  node cli.js --input <datei.cue|datei.bin> --output-dir <ordner> [optionen]

Optionen:
  --resume          Vorhandene vollständige Dateien überspringen und Marker fortsetzen
  --only <text>     Nur Images verarbeiten, deren Name den Text enthält
  --list            Images und BIN-Grössen auflisten, nichts entpacken
  --reserve-mb <n>  Freie Speicherreserve (Standard: 1024)
  --max-rss-mb <n>  RSS-Abbruchgrenze (Standard: 256)
  --max-file-mb <n> Maximale Ausgabedateigroesse (Standard: 2048)
  --help            Diese Hilfe

Unterstützt werden Single-Track-MODE2/2352-BIN/CUEs sowie rekursiv MRG, DEFF und BPE.
Die Original-Images bleiben unverändert. SC-Scriptpatches und andere SC-Transformationen sind nicht enthalten.
`;

function numericOption(value, name, minimum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum) {
    throw new Error(`${name} braucht eine Zahl >= ${minimum}`);
  }
  return number;
}

function parseArgs(argv) {
  const options = {
    input: null,
    outputDir: null,
    resume: false,
    only: null,
    list: false,
    reserveMb: 1024,
    maxRssMb: 256,
    maxFileMb: 2048,
    help: false
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const next = () => {
      index++;
      if (index >= argv.length) {
        throw new Error(`${argument} braucht einen Wert`);
      }
      return argv[index];
    };
    if (argument === '--input' || argument === '--input-dir') {
      options.input = next();
    } else if (argument === '--output-dir') {
      options.outputDir = next();
    } else if (argument === '--resume') {
      options.resume = true;
    } else if (argument === '--only') {
      options.only = next();
    } else if (argument === '--list') {
      options.list = true;
    } else if (argument === '--reserve-mb') {
      options.reserveMb = numericOption(next(), argument, 0);
    } else if (argument === '--max-rss-mb') {
      options.maxRssMb = numericOption(next(), argument, 64);
    } else if (argument === '--max-file-mb') {
      options.maxFileMb = numericOption(next(), argument, 1);
    } else if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unbekannte Option: ${argument}`);
    }
  }
  return options;
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (!options.input) {
    throw new Error('--input oder --input-dir ist erforderlich');
  }
  if (options.list) {
    const images = await discoverImages(options.input);
    const listed = [];
    for (const image of images) {
      const stat = await fs.promises.stat(image.binPath);
      listed.push({ name: image.name, cue: image.cuePath, bin: image.binPath, bytes: stat.size });
    }
    process.stdout.write(JSON.stringify(listed, null, 2) + '\n');
    return;
  }
  if (!options.outputDir) {
    throw new Error('--output-dir ist erforderlich');
  }
  const extractor = new Extractor({
    outputDir: options.outputDir,
    resume: options.resume,
    only: options.only,
    reserveMb: options.reserveMb,
    maxRssMb: options.maxRssMb,
    maxFileMb: options.maxFileMb,
    logger: message => process.stdout.write(message + '\n')
  });
  const reports = await extractor.run(options.input);
  process.stdout.write(JSON.stringify(reports, null, 2) + '\n');
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`Fehler: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  USAGE,
  main,
  parseArgs
};
