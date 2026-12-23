'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch);
const script = scriptMatch[1];

function functionSource(name, nextName) {
  const start = script.indexOf('async function ' + name + '()');
  const end = script.indexOf('\nasync function ' + nextName + '()', start);
  assert.ok(start >= 0 && end > start, name + ' source not found');
  return script.slice(start, end);
}

function makeSelect() {
  return {
    options: [],
    value: '',
    _html: '',
    set innerHTML(value) {
      this._html = value;
      this.options = Array.from(value.matchAll(/<option value="([^"]*)"/g)).map(function (match) {
        return { value: match[1] };
      });
      this.value = this.options.length ? this.options[0].value : '';
    },
    get innerHTML() { return this._html; }
  };
}

test('primary run and log actions precede collapsed advanced tools', function () {
  const mainStart = html.indexOf('<div class="card" id="sc-main">');
  const advancedStart = html.indexOf('<details class="card" id="sc-advanced">');
  assert.ok(mainStart >= 0 && advancedStart > mainStart);
  const main = html.slice(mainStart, advancedStart);
  assert.match(main, /onclick="autoloopRun\(\)">▶ Runde starten/);
  assert.match(main, /onclick="xboxLogs\(\)">📋 Logs sichern/);
  assert.match(main, /id="xb_autoloop"/);
  assert.match(main, /id="xb_logs"/);
  assert.match(main, /id="xb_logs_list"/);
  assert.ok(html.indexOf('<details class="card" id="xbox_controls">') > advancedStart);
});

test('status refresh also updates the main round status', function () {
  const start = script.indexOf('async function refresh()');
  const end = script.indexOf('\nvar fsBound', start);
  const source = script.slice(start, end);
  assert.match(source, /autoloopRefresh\(\);/);
});

test('element ids are unique and the inline script parses', function () {
  const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g)).map(function (match) { return match[1]; });
  const duplicates = ids.filter(function (id, index) { return ids.indexOf(id) !== index; });
  assert.deepEqual(duplicates, []);
  for (const id of ['sc-main', 'sc-advanced', 'xbox_controls', 'xb_autoloop', 'xb_logs', 'xb_logs_list', 'xbox_pkg', 'up_files', 'hd_list']) {
    assert.ok(ids.includes(id), 'missing id ' + id);
  }
  new vm.Script(script);
});

test('files view puts secured logs before upload and config', function () {
  const start = html.indexOf('<section class="view" id="view-files">');
  const end = html.indexOf('<section class="view" id="view-setup">');
  const files = html.slice(start, end);
  assert.ok(files.indexOf("hdRoot('XboxLogs')") < files.indexOf('id="up_files"'));
  assert.ok(files.indexOf('id="up_files"') < files.indexOf("hdRoot('sc-console')"));
  assert.match(files, /<summary>Dateien auf den Homedroid laden<\/summary>/);
  assert.match(files, /<summary>App-Konfiguration \(nur für Einrichtung\)<\/summary>/);
});

test('xboxApps selects Tiramisu and returns the app list', async function () {
  const pkg = 'Xan.Tiramisu_0.2.54.51_x64__x81jywntpvgne';
  const apps = [
    { fullName: 'Contoso.Other_1.0.0.0_x64__abc', name: 'Other', familyName: 'Contoso.Other_abc', rid: 'Other!App' },
    { fullName: pkg, name: 'Tiramisu', familyName: 'Xan.Tiramisu_x81jywntpvgne', rid: 'Tiramisu!App' }
  ];
  const select = makeSelect();
  const context = {
    XBOX_FAMILY: {},
    XBOX_RID: {},
    $: function (id) { return id === 'xbox_pkg' ? select : null; },
    setRes: function () {},
    esc: function (value) { return String(value); },
    fetch: async function () { return { json: async function () { return { apps: apps }; } }; }
  };
  vm.runInNewContext(functionSource('xboxApps', 'xboxLaunch') + ';this.xboxApps = xboxApps;', context);
  const result = await context.xboxApps();
  assert.equal(result, apps);
  assert.equal(select.value, pkg);
  assert.equal(context.XBOX_FAMILY[pkg], 'Xan.Tiramisu_x81jywntpvgne');
});

test('xboxLogs discovers Tiramisu when no package is selected', async function () {
  const pkg = 'Xan.Tiramisu_0.2.54.51_x64__x81jywntpvgne';
  const select = { value: '' };
  const elements = { xbox_pkg: select, xb_logs_list: { innerHTML: '' } };
  let appLoads = 0;
  let requested = '';
  const context = {
    $: function (id) { return elements[id]; },
    setRes: function () {},
    esc: function (value) { return String(value); },
    encodeURIComponent: encodeURIComponent,
    xboxApps: async function () {
      appLoads += 1;
      select.value = pkg;
      return [{ fullName: pkg }];
    },
    fetch: async function (url) {
      requested = url;
      return { json: async function () { return { files: [], message: 'Logs gesichert' }; } };
    }
  };
  vm.runInNewContext(functionSource('xboxLogs', 'xboxSrc') + ';this.xboxLogs = xboxLogs;', context);
  await context.xboxLogs();
  assert.equal(appLoads, 1);
  assert.match(requested, /\/api\/xbox\/logs\?package=Xan\.Tiramisu/);
});
