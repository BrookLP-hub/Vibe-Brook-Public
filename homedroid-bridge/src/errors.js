'use strict';

class BridgeError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'BridgeError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function invalid(message) {
  return new BridgeError(400, 'invalid_argument', message);
}

function denied(message) {
  return new BridgeError(403, 'forbidden', message);
}

function notFound(message) {
  return new BridgeError(404, 'not_found', message);
}

function tooLarge(message) {
  return new BridgeError(413, 'too_large', message);
}

function objectValue(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(name + ' must be an object');
  return value;
}

function integerValue(value, name, minimum, maximum, fallback) {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || resolved < minimum || resolved > maximum) {
    throw invalid(name + ' must be an integer between ' + minimum + ' and ' + maximum);
  }
  return resolved;
}

function stringValue(value, name, maximum) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw invalid(name + ' must be a non-empty string of at most ' + maximum + ' characters');
  }
  return value;
}

module.exports = { BridgeError, invalid, denied, notFound, tooLarge, objectValue, integerValue, stringValue };
