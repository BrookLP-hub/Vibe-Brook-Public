'use strict';

const fs = require('fs');
const path = require('path');

const MAX_AUDIT_BYTES = 1048576;

function createAudit(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  let size = fs.statSync(file).size;
  return {
    write(entry) {
      const line = JSON.stringify(Object.assign({ time: new Date().toISOString() }, entry)) + '\n';
      const bytes = Buffer.byteLength(line, 'utf8');
      if (size > 0 && size + bytes > MAX_AUDIT_BYTES) {
        try {
          fs.renameSync(file, file + '.1');
          size = 0;
        } catch (err) {}
      }
      fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
      size += bytes;
    }
  };
}

module.exports = { createAudit };
