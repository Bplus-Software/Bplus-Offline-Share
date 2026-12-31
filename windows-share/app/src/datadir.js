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

// A store that still knows a paired device is worth more than a fresh one that
// does not: 1.0.44 started empty, so its file is newer without being the right
// identity. Paired first, then the newer write.
function pairedCount(fs, file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const peers = (d && d.peers) || {};
    return Object.keys(peers).filter(k => peers[k] && !peers[k].unpaired).length;
  } catch (e) { return 0; }
}

// 1.0.52 (Basem): 1.0.47 could copy the empty 1.0.44 store over the paired one
// and keep the paired file only as "bplus-store.json.before-1.0.47-<time>".
// Nothing read that file afterwards, so the pairing looked gone for good. Every
// sibling store is a candidate now, and the newest one that still knows a
// device wins, because that is the identity the phone was last paired with.
function storeCandidates(fs, dirs) {
  const out = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { continue; }
    for (const n of names) {
      if (n !== STORE && !/^bplus-store\.json\.before-/.test(n)) continue;
      const file = path.join(dir, n);
      const at = mtime(fs, file);
      if (!at) continue;
      out.push({ file, at, peers: pairedCount(fs, file) });
    }
  }
  return out;
}

function resolveDataDir(appDataDir, fsImpl) {
  const fs = fsImpl || require('fs');
  const legacyDir = path.join(appDataDir, LEGACY);
  const movedDir = path.join(appDataDir, MOVED);
  const legacyStore = path.join(legacyDir, STORE);
  const movedStore = path.join(movedDir, STORE);
  let recovered = false;
  try {
    const all = storeCandidates(fs, [legacyDir, movedDir]);
    const paired = all.filter(c => c.peers > 0);
    const pool = paired.length ? paired : all;
    let best = null;
    for (const c of pool) if (!best || c.at > best.at) best = c;
    if (best && best.file !== legacyStore) {
      fs.mkdirSync(legacyDir, { recursive: true });
      if (mtime(fs, legacyStore)) {
        fs.copyFileSync(legacyStore, legacyStore + '.before-1.0.52-' + Date.now());
      }
      fs.copyFileSync(best.file, legacyStore);
      try { fs.copyFileSync(best.file + '.bak', legacyStore + '.bak'); } catch (e) {}
      recovered = true;
    }
  } catch (e) {
    // A locked or unreadable file must not stop the program from starting; the
    // store falls back to its own recovery path.
  }
  return { dir: legacyDir, recovered };
}

module.exports = { resolveDataDir, STORE, LEGACY, MOVED };
