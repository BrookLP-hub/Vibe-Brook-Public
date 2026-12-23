'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const scgame = require('../scgame.js');

test('launch override sets the working directory to the game root', function () {
  assert.equal(scgame.launchDir, '.tiramisu');
  assert.equal(scgame.launchName, 'steam-launch-exe.txt');
  assert.equal(scgame.launchContent, scgame.exe + '\n.\n');
  assert.deepEqual(scgame.launchContent.split('\n'), [scgame.exe, '.', '']);
});

test('full args keep the complete relative classpath and main class', function () {
  const args = scgame.buildArgs('full');
  assert.ok(args.includes(' -cp ' + scgame.classpath + ' legend.game.MainWindows -Xmx3G -ea'));
  assert.ok(scgame.classpath.startsWith('lod-game-'));
  assert.ok(scgame.classpath.includes(';libs/'));
});

test('C2 diagnostic probe preserves the classpath and main class', function () {
  const args = scgame.buildArgs('full');
  assert.ok(args.startsWith('-XX:-TieredCompilation '));
  assert.ok(args.includes(' -cp ' + scgame.classpath + ' legend.game.MainWindows -Xmx3G -ea'));
  assert.equal(scgame.buildArgs('version').includes('-XX:-TieredCompilation'), false);
});
