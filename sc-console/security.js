'use strict';

const crypto = require('crypto');

function isLoopbackHost(host) {
  const value = String(host || '').trim().toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === 'localhost';
}

function isLoopbackAddress(address) {
  const value = String(address || '').trim().toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function safeEqual(actual, expected) {
  const actualHash = crypto.createHash('sha256').update(String(actual || '')).digest();
  const expectedHash = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

function fromEnv(env) {
  const source = env || {};
  const explicitHost = String(source.SC_HOST || '').trim();
  const host = explicitHost || '127.0.0.1';
  const token = String(source.SC_API_TOKEN || '').trim();
  const allowLoopbackNoAuth = source.SC_ALLOW_LOOPBACK_NO_AUTH === '1' && isLoopbackHost(host);
  if (!token && !allowLoopbackNoAuth) {
    throw new Error('SC_API_TOKEN fehlt. Setze einen langen Zufalls-Token oder ausdrücklich SC_ALLOW_LOOPBACK_NO_AUTH=1 nur für Loopback.');
  }
  if (!isLoopbackHost(host) && (!explicitHost || !token)) {
    throw new Error('Ein Remote-Bind benötigt ausdrücklich SC_HOST und SC_API_TOKEN.');
  }
  return {
    host: host,
    token: token,
    allowLoopbackNoAuth: allowLoopbackNoAuth
  };
}

function requestToken(req) {
  const authorization = String((req && req.headers && req.headers.authorization) || '');
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  return match ? match[1].trim() : '';
}

function isAuthorized(req, security) {
  const remoteAddress = req && req.socket && req.socket.remoteAddress;
  if (security.allowLoopbackNoAuth && isLoopbackAddress(remoteAddress)) return true;
  if (!security.token) return false;
  return safeEqual(requestToken(req), security.token);
}

module.exports = {
  fromEnv: fromEnv,
  isAuthorized: isAuthorized,
  isLoopbackAddress: isLoopbackAddress,
  isLoopbackHost: isLoopbackHost,
  requestToken: requestToken,
  safeEqual: safeEqual
};
