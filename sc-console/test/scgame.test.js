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
  assert.ok(args.endsWith(' -cp ' + scgame.classpath + ' legend.game.MainWindows'));
  assert.ok(scgame.classpath.startsWith('lod-game-'));
  assert.ok(scgame.classpath.includes(';libs/'));
});

test('C2 diagnostic probe preserves the classpath and main class', function () {
  const args = scgame.buildArgs('full');
  assert.ok(args.startsWith('-XX:-TieredCompilation '));
  assert.ok(args.endsWith(' -cp ' + scgame.classpath + ' legend.game.MainWindows'));
  assert.equal(scgame.buildArgs('version').includes('-XX:-TieredCompilation'), false);
});

test('heap and assertion options are JVM args before the main class', function () {
  const tokens = scgame.buildArgs('full').split(' ');
  const mainClass = tokens.indexOf('legend.game.MainWindows');
  assert.ok(mainClass > 0);
  assert.ok(tokens.indexOf('-Xmx3G') < mainClass);
  assert.ok(tokens.indexOf('-ea') < mainClass);
  assert.equal(tokens.slice(mainClass).join(' '), 'legend.game.MainWindows');
});

test('full args avoid exception-per-line logging but retain GC diagnostics', function () {
  const args = scgame.buildArgs('full');
  assert.equal(args.includes('exceptions=info'), false);
  assert.equal(args.includes('gc=info:file=Z:/jvm-gc.log'), true);
});

test('job-local JVM args stay before the classpath and do not change the default', function () {
  const baseline = scgame.buildArgs('full');
  const args = scgame.buildArgs('full', '  -XX:-ClassUnloading  ');
  const tokens = args.split(' ');
  const flag = tokens.indexOf('-XX:-ClassUnloading');
  assert.ok(flag > 0);
  assert.ok(flag < tokens.indexOf('-cp'));
  assert.ok(flag < tokens.indexOf('legend.game.MainWindows'));
  assert.equal(tokens.filter(function (token) { return token === '-XX:-ClassUnloading'; }).length, 1);
  assert.equal(scgame.buildArgs('full'), baseline);
  assert.equal(baseline.includes('-XX:-ClassUnloading'), false);
});
