'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function normalizePort(value, fallback, name) {
  const port = Number(value === undefined || value === null || value === '' ? fallback : value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(name + ' muss eine gueltige TCP-Portnummer sein');
  }
  return port;
}

function packagePrefixesFromEnv(value) {
  const prefixes = String(value || '').split(',').map(function (item) {
    return item.trim();
  }).filter(Boolean);
  if (prefixes.length > 32 || prefixes.some(function (item) {
    return item.length > 128 || /[\u0000-\u001f]/.test(item);
  })) {
    throw new Error('XBOX_CONNECTOR_PACKAGE_PREFIXES ist ungueltig');
  }
  return prefixes;
}

function configFromEnv(env) {
  const token = String(env.XBOX_CONNECTOR_TOKEN || '').trim();
  if (token.length < 32) {
    throw new Error('XBOX_CONNECTOR_TOKEN muss mindestens 32 Zeichen lang sein');
  }
  const host = String(env.XBOX_CONNECTOR_HOST || '127.0.0.1').trim();
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('XBOX_CONNECTOR_HOST darf nur 127.0.0.1 oder ::1 sein');
  }
  const allowWrites = String(env.XBOX_CONNECTOR_ALLOW_WRITES || '') === '1';
  const packagePrefixes = packagePrefixesFromEnv(env.XBOX_CONNECTOR_PACKAGE_PREFIXES);
  if (allowWrites && packagePrefixes.length === 0) {
    throw new Error('Schreibzugriff braucht mindestens ein Paket-Prefix');
  }
  const allowedRoot = String(env.XBOX_CONNECTOR_ALLOWED_ROOT || '').trim();
  const caFile = String(env.XBOX_CA_FILE || '').trim();
  const wdpHost = String(env.XBOX_HOST || '').trim();
  if (wdpHost && /[\/?#]/.test(wdpHost)) {
    throw new Error('XBOX_HOST darf nur Hostname oder IP ohne Protokoll und Pfad enthalten');
  }
  return {
    token: token,
    host: host,
    port: normalizePort(env.XBOX_CONNECTOR_PORT, 8194, 'XBOX_CONNECTOR_PORT'),
    auditPath: path.resolve(String(env.XBOX_CONNECTOR_AUDIT || path.join(os.tmpdir(), 'vibe-xbox-connector-audit.jsonl'))),
    allowWrites: allowWrites,
    packagePrefixes: packagePrefixes,
    allowedRoot: allowedRoot ? path.resolve(allowedRoot) : '',
    wdp: {
      host: wdpHost,
      port: normalizePort(env.XBOX_PORT, 11443, 'XBOX_PORT'),
      user: String(env.XBOX_USER || ''),
      pass: String(env.XBOX_PASS || ''),
      ca: caFile ? fs.readFileSync(caFile) : undefined,
      servername: String(env.XBOX_TLS_SERVERNAME || '').trim() || undefined,
      timeoutMs: 60000
    }
  };
}

module.exports = {
  configFromEnv: configFromEnv,
  normalizePort: normalizePort,
  packagePrefixesFromEnv: packagePrefixesFromEnv
};
