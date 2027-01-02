'use strict';

const crypto = require('crypto');
const { invalid } = require('./errors');

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest();
}

function safeEqual(actual, expected) {
  if (!actual || !expected) return false;
  return crypto.timingSafeEqual(digest(actual), digest(expected));
}

function requestToken(req) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1] : '';
}

function loopbackHostname(value) {
  const hostname = String(value || '').toLowerCase().replace(/^\[|\]$/g, '');
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

function isLoopbackAddress(value) {
  const address = String(value || '').toLowerCase();
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function normalizeHostPattern(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw.includes('/') || raw.includes('@') || raw.includes('*')) throw invalid('Invalid host allowance');
  let url;
  try {
    url = new URL('http://' + raw);
  } catch (err) {
    throw invalid('Invalid host allowance');
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw invalid('Invalid host allowance');
  return { hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port };
}

function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch (err) {
    throw invalid('Invalid origin allowance');
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw invalid('Invalid origin allowance');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHostname(url.hostname))) throw invalid('Remote origins require HTTPS');
  return url.origin.toLowerCase();
}

function defaultHosts() {
  return [normalizeHostPattern('127.0.0.1'), normalizeHostPattern('[::1]'), normalizeHostPattern('localhost')];
}

function isAllowedHost(req, config) {
  try {
    const actual = normalizeHostPattern(req.headers.host || '');
    const allowed = config.allowedHosts || defaultHosts();
    return allowed.some((candidate) => candidate.hostname === actual.hostname && (!candidate.port || candidate.port === actual.port));
  } catch (err) {
    return false;
  }
}

function isAllowedOrigin(req, config) {
  if (!req.headers.origin) return true;
  try {
    const actual = normalizeOrigin(req.headers.origin);
    const allowed = config.allowedOrigins || [];
    if (allowed.includes(actual)) return true;
    const host = normalizeHostPattern(req.headers.host || '');
    const hostOrigin = new URL('http://' + req.headers.host).origin.toLowerCase();
    return loopbackHostname(host.hostname) && actual === hostOrigin;
  } catch (err) {
    return false;
  }
}

function isAuthorized(req, config) {
  return isLoopbackAddress(req.socket.remoteAddress) && safeEqual(requestToken(req), config.token);
}

function safeText(value, secrets, maximum) {
  let text = String(value || '').replace(/[\r\n]+/g, ' ');
  for (const secret of secrets || []) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text.slice(0, maximum || 500);
}

module.exports = {
  safeEqual,
  requestToken,
  loopbackHostname,
  isLoopbackAddress,
  normalizeHostPattern,
  normalizeOrigin,
  isAllowedHost,
  isAllowedOrigin,
  isAuthorized,
  safeText
};
