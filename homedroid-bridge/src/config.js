'use strict';

const path = require('path');
const { invalid } = require('./errors');
const { normalizeHostPattern, normalizeOrigin } = require('./security');

function integerEnv(env, name, fallback, minimum, maximum) {
  const value = env[name] === undefined ? fallback : Number(env[name]);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalid(name + ' must be an integer between ' + minimum + ' and ' + maximum);
  }
  return value;
}

function arrayEnv(env, name, fallback) {
  if (env[name] === undefined) return fallback;
  let parsed;
  try {
    parsed = JSON.parse(String(env[name]));
  } catch (err) {
    throw invalid(name + ' must be a JSON string array');
  }
  if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== 'string')) throw invalid(name + ' must be a JSON string array');
  return parsed;
}

function rootsFromEnv(env) {
  const raw = String(env.HOMEDROID_BRIDGE_ROOTS || '{}').trim();
  let parsed;
  try {
    parsed = JSON.parse(raw || '{}');
  } catch (err) {
    throw invalid('HOMEDROID_BRIDGE_ROOTS must be a JSON object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('HOMEDROID_BRIDGE_ROOTS must be a JSON object');
  const roots = Object.create(null);
  for (const [name, value] of Object.entries(parsed)) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) throw invalid('Invalid root name: ' + name);
    if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) throw invalid('Root ' + name + ' must be an absolute path');
    roots[name] = path.resolve(value);
  }
  return Object.freeze(roots);
}

function fromEnv(env) {
  const source = env || {};
  const token = String(source.HOMEDROID_BRIDGE_TOKEN || '').trim();
  if (token.length < 32 || token.length > 512) throw invalid('HOMEDROID_BRIDGE_TOKEN must contain 32 to 512 characters');
  const host = String(source.HOMEDROID_BRIDGE_HOST || '127.0.0.1').trim().toLowerCase();
  if (host !== '127.0.0.1' && host !== '::1') throw invalid('HOMEDROID_BRIDGE_HOST must be 127.0.0.1 or ::1');
  const auditPath = String(source.HOMEDROID_BRIDGE_AUDIT || '/storage/emulated/0/homedroid-bridge/audit.jsonl').trim();
  if (!auditPath) throw invalid('HOMEDROID_BRIDGE_AUDIT must not be empty');
  return Object.freeze({
    token,
    host,
    port: integerEnv(source, 'HOMEDROID_BRIDGE_PORT', 8194, 1, 65535),
    roots: rootsFromEnv(source),
    allowedHosts: arrayEnv(source, 'HOMEDROID_BRIDGE_ALLOWED_HOSTS', ['127.0.0.1', '[::1]', 'localhost']).map(normalizeHostPattern),
    allowedOrigins: arrayEnv(source, 'HOMEDROID_BRIDGE_ALLOWED_ORIGINS', []).map(normalizeOrigin),
    maxFileBytes: integerEnv(source, 'HOMEDROID_BRIDGE_MAX_FILE_BYTES', 16777216, 1024, 67108864),
    chunkBytes: integerEnv(source, 'HOMEDROID_BRIDGE_CHUNK_BYTES', 131072, 1024, 131072),
    textBytes: integerEnv(source, 'HOMEDROID_BRIDGE_TEXT_BYTES', 262144, 1024, 262144),
    auditPath
  });
}

module.exports = { fromEnv, rootsFromEnv };
