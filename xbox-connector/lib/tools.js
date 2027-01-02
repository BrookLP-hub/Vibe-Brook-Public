'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function assertArgs(args, allowed) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Argumente muessen ein Objekt sein');
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new Error('Unbekanntes Argument: ' + key.slice(0, 64));
  }
}

function stringArg(args, name, required, maxLength) {
  const value = args[name];
  if (value === undefined || value === null) {
    if (required) throw new Error(name + ' ist erforderlich');
    return '';
  }
  if (typeof value !== 'string') throw new Error(name + ' muss ein String sein');
  const result = value.trim();
  if (required && !result) throw new Error(name + ' ist erforderlich');
  if (result.length > (maxLength || 512) || /[\u0000-\u001f]/.test(result)) throw new Error(name + ' ist ungueltig');
  return result;
}

function numberArg(args, name, fallback, minimum, maximum) {
  if (args[name] === undefined) return fallback;
  const value = args[name];
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(name + ' ist ungueltig');
  return value;
}

function normalizeLocalPath(value) {
  const raw = String(value || '').trim().replace(/\\/g, '/');
  if (raw.includes('\u0000')) throw new Error('Pfad ist ungueltig');
  if (raw.startsWith('/') && raw !== '/LocalState' && !raw.startsWith('/LocalState/')) {
    throw new Error('Nur LocalState-Pfade sind erlaubt');
  }
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] === 'LocalState') parts.shift();
  if (parts.some(function (part) { return part === '.' || part === '..'; })) {
    throw new Error('Pfad-Traversal ist nicht erlaubt');
  }
  return '/LocalState' + (parts.length ? '/' + parts.join('/') : '');
}

function fileNameArg(args) {
  const fileName = stringArg(args, 'fileName', true, 255);
  if (fileName === '.' || fileName === '..' || /[\\/\u0000]/.test(fileName)) throw new Error('fileName ist ungueltig');
  return fileName;
}

function requireWdp(context) {
  if (!context.wdp) throw new Error('Xbox Device Portal ist nicht konfiguriert');
  return context.wdp;
}

function assertWrite(config, packageId) {
  if (!config.allowWrites) throw new Error('Schreibzugriff ist deaktiviert');
  if (!config.packagePrefixes.some(function (prefix) { return packageId.startsWith(prefix); })) {
    throw new Error('Paket ist nicht fuer Schreibzugriffe freigegeben');
  }
}

function resolveAllowedFile(config, input) {
  if (!config.allowedRoot) throw new Error('XBOX_CONNECTOR_ALLOWED_ROOT ist nicht konfiguriert');
  const root = fs.realpathSync(config.allowedRoot);
  const candidate = path.resolve(config.allowedRoot, input);
  const real = fs.realpathSync(candidate);
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error('Datei liegt ausserhalb des freigegebenen Roots');
  if (!fs.statSync(real).isFile()) throw new Error('Quelle ist keine Datei');
  return real;
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyFile(file, expected) {
  if (!/^[a-f0-9]{64}$/i.test(String(expected || ''))) throw new Error('SHA-256 muss 64 Hex-Zeichen haben');
  const actual = await sha256File(file);
  const left = Buffer.from(actual, 'hex');
  const right = Buffer.from(String(expected).toLowerCase(), 'hex');
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    throw new Error('SHA-256 stimmt nicht ueberein: ' + path.basename(file));
  }
  return actual;
}

function createToolRegistry(config) {
  const registry = [];
  const packageSchema = { type: 'string', maxLength: 512, description: 'Paket- oder App-Identifikator' };
  const pathSchema = { type: 'string', maxLength: 1024, description: 'Pfad relativ zu LocalState' };

  function add(name, title, description, readOnly, properties, required, handler, destructive) {
    registry.push({
      definition: {
        name: name,
        title: title,
        description: description,
        inputSchema: {
          type: 'object',
          properties: properties,
          required: required,
          additionalProperties: false
        },
        annotations: {
          title: title,
          readOnlyHint: readOnly,
          destructiveHint: readOnly ? false : Boolean(destructive),
          idempotentHint: readOnly,
          openWorldHint: true
        }
      },
      handler: handler
    });
  }

  add('get_device_info', 'Xbox-Informationen lesen', 'Liest Geraeteinformationen ueber das Xbox Device Portal.', true, {}, [], async function (args, context) {
    assertArgs(args, []);
    return requireWdp(context).getDeviceInfo();
  });

  add('list_installed_apps', 'Installierte Apps listen', 'Listet die auf der Xbox installierten Pakete.', true, {}, [], async function (args, context) {
    assertArgs(args, []);
    const raw = await requireWdp(context).listInstalledApps();
    return { apps: raw.InstalledPackages || raw.installedPackages || [] };
  });

  add('list_running_apps', 'Laufende Apps listen', 'Listet Prozesse und laufende Apps auf der Xbox.', true, {}, [], async function (args, context) {
    assertArgs(args, []);
    const raw = await requireWdp(context).listRunningApps();
    return { processes: raw.Processes || raw.processes || [] };
  });

  add('get_install_state', 'Installationsstatus lesen', 'Liest den letzten Paket-Installationsstatus; akzeptiert einen Upload nicht als Erfolgsnachweis.', true, {}, [], async function (args, context) {
    assertArgs(args, []);
    return requireWdp(context).getInstallState();
  });

  add('list_app_files', 'App-Dateien listen', 'Listet Dateien ausschliesslich im LocalState eines Pakets.', true, {
    packageFullName: packageSchema,
    path: pathSchema
  }, ['packageFullName'], async function (args, context) {
    assertArgs(args, ['packageFullName', 'path']);
    const packageFullName = stringArg(args, 'packageFullName', true, 512);
    const localPath = normalizeLocalPath(stringArg(args, 'path', false, 1024));
    const raw = await requireWdp(context).listAppFiles(packageFullName, localPath);
    return { path: localPath, items: raw.Items || raw.items || [] };
  });

  add('read_app_file', 'App-Textdatei lesen', 'Liest das Ende einer UTF-8-Textdatei aus LocalState; maxChars begrenzt die Rueckgabe.', true, {
    packageFullName: packageSchema,
    path: pathSchema,
    fileName: { type: 'string', maxLength: 255 },
    maxChars: { type: 'integer', minimum: 1, maximum: 262144 }
  }, ['packageFullName', 'fileName'], async function (args, context) {
    assertArgs(args, ['packageFullName', 'path', 'fileName', 'maxChars']);
    const packageFullName = stringArg(args, 'packageFullName', true, 512);
    const localPath = normalizeLocalPath(stringArg(args, 'path', false, 1024));
    const fileName = fileNameArg(args);
    const maxChars = numberArg(args, 'maxChars', 65536, 1, 262144);
    const response = await requireWdp(context).readAppFile(packageFullName, localPath, fileName);
    const text = response.body.toString('utf8');
    return {
      fileName: fileName,
      size: response.body.length,
      truncated: text.length > maxChars,
      content: text.slice(-maxChars)
    };
  });

  add('capture_screenshot', 'Xbox-Screenshot erstellen', 'Liest das aktuelle Konsolenbild als PNG ueber das Device Portal.', true, {}, [], async function (args, context) {
    assertArgs(args, []);
    const response = await requireWdp(context).captureScreenshot();
    const mimeType = String(response.headers['content-type'] || 'image/png').split(';')[0];
    return {
      kind: 'image',
      mimeType: mimeType,
      data: response.body.toString('base64'),
      size: response.body.length
    };
  });

  add('launch_app', 'App starten', 'Startet eine ausdruecklich freigegebene App mit Paketname und App-ID.', false, {
    packageFullName: packageSchema,
    appId: { type: 'string', maxLength: 512, description: 'PackageRelativeId oder PackageFamilyName!App' }
  }, ['packageFullName', 'appId'], async function (args, context) {
    assertArgs(args, ['packageFullName', 'appId']);
    const packageFullName = stringArg(args, 'packageFullName', true, 512);
    const appId = stringArg(args, 'appId', true, 512);
    assertWrite(config, packageFullName);
    const response = await requireWdp(context).launchApp(packageFullName, appId);
    return { ok: true, status: response.status, packageFullName: packageFullName, appId: appId };
  }, false);

  add('stop_app', 'App stoppen', 'Stoppt ausschliesslich eine ausdruecklich freigegebene Ziel-App.', false, {
    packageFullName: packageSchema
  }, ['packageFullName'], async function (args, context) {
    assertArgs(args, ['packageFullName']);
    const packageFullName = stringArg(args, 'packageFullName', true, 512);
    assertWrite(config, packageFullName);
    const response = await requireWdp(context).stopApp(packageFullName);
    return { ok: true, status: response.status, packageFullName: packageFullName };
  }, true);

  add('install_package', 'Paket-Upload starten', 'Prueft lokale Dateien per SHA-256 und laedt Paket sowie optionales Zertifikat hoch. Danach get_install_state pollen; der Upload allein belegt keine Installation.', false, {
    packageFamily: { type: 'string', maxLength: 256, description: 'Freizugebende Paketfamilie fuer die Schreibberechtigung' },
    packagePath: { type: 'string', maxLength: 1024, description: 'Paketdatei innerhalb von XBOX_CONNECTOR_ALLOWED_ROOT' },
    packageSha256: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' },
    certificatePath: { type: 'string', maxLength: 1024 },
    certificateSha256: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' }
  }, ['packageFamily', 'packagePath', 'packageSha256'], async function (args, context) {
    assertArgs(args, ['packageFamily', 'packagePath', 'packageSha256', 'certificatePath', 'certificateSha256']);
    const packageFamily = stringArg(args, 'packageFamily', true, 256);
    assertWrite(config, packageFamily);
    const packagePath = resolveAllowedFile(config, stringArg(args, 'packagePath', true, 1024));
    const packageSha256 = await verifyFile(packagePath, stringArg(args, 'packageSha256', true, 64));
    const files = [{ path: packagePath }];
    const certificateInput = stringArg(args, 'certificatePath', false, 1024);
    const certificateHash = stringArg(args, 'certificateSha256', false, 64);
    if (Boolean(certificateInput) !== Boolean(certificateHash)) throw new Error('Zertifikatspfad und SHA-256 muessen gemeinsam angegeben werden');
    let certificateSha256 = '';
    if (certificateInput) {
      const certificatePath = resolveAllowedFile(config, certificateInput);
      certificateSha256 = await verifyFile(certificatePath, certificateHash);
      files.push({ path: certificatePath });
    }
    const response = await requireWdp(context).installPackage(files);
    return {
      accepted: true,
      status: response.status,
      packageFamily: packageFamily,
      package: path.basename(packagePath),
      packageSha256: packageSha256,
      certificateSha256: certificateSha256 || undefined
    };
  }, true);

  return registry;
}

module.exports = {
  createToolRegistry: createToolRegistry,
  normalizeLocalPath: normalizeLocalPath,
  resolveAllowedFile: resolveAllowedFile,
  sha256File: sha256File,
  verifyFile: verifyFile
};
