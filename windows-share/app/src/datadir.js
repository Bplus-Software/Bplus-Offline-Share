'use strict';
// 1.0.47 (Basem): Electron's userData folder is appData/<app name>, so 1.0.44's
// app.setName moved it to "%APPDATA%\B+ Offline Share" and the program came up
// with a fresh identity: a paired phone could no longer send to it.
// The data folder stays the original one. If the new folder holds the store the
// program actually used last (1.0.44/1.0.45 wrote there, and he may have paired
// again in that window), that store wins by its write time, and the older one is
// kept beside it rather than thrown away.
const path = require('path');

const STORE = 'bplus-store.json';
const LEGACY = 'bplus-share';
const MOVED = 'B+ Offline Share';

function mtime(fs, file) {
  try { return fs.statSync(file).mtimeMs || 0; } catch (e) { return 0; }
}

function resolveDataDir(appDataDir, fsImpl) {
  const fs = fsImpl || require('fs');
  const legacyDir = path.join(appDataDir, LEGACY);
  const movedDir = path.join(appDataDir, MOVED);
  const legacyStore = path.join(legacyDir, STORE);
  const movedStore = path.join(movedDir, STORE);
  let recovered = false;
  try {
    const movedAt = mtime(fs, movedStore);
    const legacyAt = mtime(fs, legacyStore);
    if (movedAt && movedAt > legacyAt) {
      fs.mkdirSync(legacyDir, { recursive: true });
      if (legacyAt) {
        const keep = legacyStore + '.before-1.0.47-' + Date.now();
        fs.copyFileSync(legacyStore, keep);
      }
      fs.copyFileSync(movedStore, legacyStore);
      try { fs.copyFileSync(movedStore + '.bak', legacyStore + '.bak'); } catch (e) {}
      recovered = true;
    }
  } catch (e) {
    // A locked or unreadable file must not stop the program from starting; the
    // store falls back to its own recovery path.
  }
  return { dir: legacyDir, recovered };
}

module.exports = { resolveDataDir, STORE, LEGACY, MOVED };
