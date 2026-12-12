'use strict';
const fs = require('node:fs/promises');
const { sha256File } = require('./download');

function createVerifiedUpdate() {
  let ready = null;
  return {
    clear() { ready = null; },
    record(file, sha) {
      if (typeof file !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) throw Error('Invalid installer verification record');
      ready = { file, sha };
    },
    async consume(file) {
      const entry = ready;
      if (!entry || file !== entry.file) return null;
      ready = null;
      try {
        if (!(await fs.lstat(file)).isFile() || await sha256File(file) !== entry.sha) return null;
        return entry.file;
      } catch (_) { return null; }
    }
  };
}
module.exports = { createVerifiedUpdate };
