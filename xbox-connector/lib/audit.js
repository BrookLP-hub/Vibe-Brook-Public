'use strict';

const fs = require('fs');
const path = require('path');

const MAX_AUDIT_BYTES = 1048576;

function safeText(value, secrets, maxLength) {
  let text = String(value === undefined || value === null ? '' : value).replace(/[\r\n]+/g, ' ');
  for (const secret of secrets || []) {
    if (secret) text = text.split(String(secret)).join('[redacted]');
  }
  return text.slice(0, maxLength || 500);
}

function sanitize(value, secrets, depth) {
  const level = depth || 0;
  if (level > 3) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(function (item) {
      return sanitize(item, secrets, level + 1);
    });
  }
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = /(token|pass(word)?|secret|authorization|cookie|credential)/i.test(key) ? '[redacted]' : sanitize(item, secrets, level + 1);
    }
    return result;
  }
  if (typeof value === 'string') return safeText(value, secrets, 1000);
  return value;
}

function createAudit(file, secrets) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  let size = fs.statSync(file).size;
  return {
    write: function (entry) {
      const line = JSON.stringify(sanitize(Object.assign({ time: new Date().toISOString() }, entry), secrets, 0)) + '\n';
      const bytes = Buffer.byteLength(line, 'utf8');
      if (size > 0 && size + bytes > MAX_AUDIT_BYTES) {
        try {
          fs.renameSync(file, file + '.1');
          size = 0;
        } catch (err) {
          return;
        }
      }
      fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
      size += bytes;
    }
  };
}

module.exports = {
  createAudit: createAudit,
  safeText: safeText,
  sanitize: sanitize
};
