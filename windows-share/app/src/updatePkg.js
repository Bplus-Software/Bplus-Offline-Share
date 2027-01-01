'use strict';
// Small updates for B+ Offline Share (Windows): download only what changed.
//
// The release publishes two extra files beside the installer:
//   update-<ver>.json  what changed: the changed 512 KB blocks of bplus-share.exe
//                      and the changed files of the install folder, each with its
//                      SHA-256, and where each piece sits in the .bin
//   update-<ver>.bin   those changed bytes, concatenated
// The app downloads the .bin (a few hundred KB instead of ~160 MB), rebuilds the
// files locally, verifies every piece and the finished files, then hands the swap
// to updateSwap.js once this process has exited.
//
// Anything unexpected returns {ok:false} and the caller falls back to the full
// installer, so a failed small update can never leave a broken install.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA = { 'User-Agent': 'Bplus-Share-Windows' };
const MAX_BLOB = 200 * 1024 * 1024; // a payload this big means something is wrong; use the installer

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

// The updater is HTTPS-only. Loopback http is allowed so the Windows test harness
// can serve a payload locally (same rule as download.js).
function assertUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (e) { throw new Error('bad URL'); }
  const loop = u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
  if (u.protocol !== 'https:' && !loop) throw new Error('HTTPS only');
  return u;
}

async function getJson(url) {
  assertUrl(url);
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000), redirect: 'follow' });
  if (r.url) assertUrl(r.url);
  if (!r.ok) throw new Error('manifest HTTP ' + r.status);
  return r.json();
}

async function getBin(url) {
  assertUrl(url);
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(180000), redirect: 'follow' });
  if (r.url) assertUrl(r.url);
  if (!r.ok) throw new Error('payload HTTP ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch (e) {
    return false;
  }
}

// A manifest path must stay inside the install folder and must not be the exe
// (the exe is patched block by block, never replaced from the file list).
function safeRelPath(rel, exeName) {
  const p = String(rel || '').replace(/\\/g, '/');
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null;
  if (p.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) return null;
  if (p === String(exeName).replace(/\\/g, '/')) return null;
  return p;
}

// Where the two small-update files sit: beside the installer in the same release.
function smallUrls(assetUrl, version) {
  const m = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/)/.exec(String(assetUrl || ''));
  if (!m || !/^\d+\.\d+\.\d+$/.test(String(version || ''))) return null;
  const base = m[1];
  return { manifestUrl: base + 'update-' + version + '.json', blobUrl: base + 'update-' + version + '.bin' };
}

/* Downloads and stages the update. Returns {ok:true, plan} or {ok:false, reason}. */
async function stage({ manifestUrl, blobUrl, installDir, exeName, stagingDir, version, expectExeSha, onProgress, fetchJson, fetchBin }) {
  const getJ = fetchJson || getJson;
  const getB = fetchBin || getBin;
  let manifest;
  try {
    manifest = await getJ(manifestUrl);
  } catch (e) {
    return { ok: false, reason: 'no-manifest: ' + String((e && e.message) || e) };
  }
  if (!manifest || manifest.version !== version || !manifest.exe || !manifest.blob) {
    return { ok: false, reason: 'manifest-mismatch' };
  }
  // The manifest must describe the same build the release notes pin, so a small
  // update is held to the same hash the full installer is.
  if (expectExeSha && String(manifest.exe.sha256 || '').toLowerCase() !== String(expectExeSha).toLowerCase()) {
    return { ok: false, reason: 'manifest-exe-hash' };
  }
  const exePath = path.join(installDir, exeName);
  if (!fs.existsSync(exePath)) return { ok: false, reason: 'exe-missing' };
  // A block patch only means anything if the local exe is the build the manifest was made against.
  if (fs.statSync(exePath).size !== manifest.exe.size) return { ok: false, reason: 'exe-size-differs' };
  if (!(manifest.blob.size > 0) || manifest.blob.size > MAX_BLOB) return { ok: false, reason: 'blob-size' };
  // An install folder we cannot write to goes to the full installer.
  if (!writable(installDir) || !writable(path.dirname(exePath))) return { ok: false, reason: 'no-write-access' };
  const files = [];
  for (const f of manifest.files || []) {
    const rel = safeRelPath(f && f.path, exeName);
    if (!rel) return { ok: false, reason: 'bad-path ' + String(f && f.path) };
    files.push(Object.assign({}, f, { path: rel }));
  }
  const blocks = manifest.exe.blocks || [];
  for (const b of blocks) {
    if (!(b.offset >= 0) || !(b.size > 0) || b.offset + b.size > manifest.exe.size || !(b.src >= 0)) {
      return { ok: false, reason: 'bad-block' };
    }
  }

  try {
    const blob = await getB(blobUrl || manifest.blob.name);
    if (blob.length !== manifest.blob.size || sha256(blob) !== manifest.blob.sha256) {
      throw new Error('payload hash');
    }
    if (onProgress) onProgress(blob.length, manifest.blob.size);

    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const stagedExe = path.join(stagingDir, exeName);
    fs.copyFileSync(exePath, stagedExe);
    if (blocks.length) {
      const fd = fs.openSync(stagedExe, 'r+');
      try {
        for (const b of blocks) {
          const piece = blob.subarray(b.src, b.src + b.size);
          if (piece.length !== b.size || sha256(piece) !== b.sha256) throw new Error('block hash ' + b.offset);
          fs.writeSync(fd, piece, 0, piece.length, b.offset);
        }
      } finally {
        fs.closeSync(fd);
      }
    }
    if (sha256File(stagedExe) !== manifest.exe.sha256) throw new Error('exe hash');

    const stagedFiles = [];
    for (const f of files) {
      const piece = blob.subarray(f.src, f.src + f.size);
      if (piece.length !== f.size || sha256(piece) !== f.sha256) throw new Error('file hash ' + f.path);
      const out = path.join(stagingDir, f.path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, piece);
      stagedFiles.push(f.path);
    }
    return {
      ok: true,
      plan: { version, installDir, exeName, stagingDir, files: stagedFiles, bytes: blob.length, blocks: blocks.length }
    };
  } catch (e) {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, reason: String((e && e.message) || e) };
  }
}

/* Starts the swap helper. It waits for this process to exit, replaces the files,
 * and starts the app again. If it cannot replace them it puts everything back and
 * starts the app with the previous files untouched.
 *
 * The helper must be a real file on disk: it runs while the app is being replaced
 * and it cannot be executed from inside app.asar. Its source ships inside the
 * asar, so it is written out beside the staging folder before it is started; that
 * way it works whatever the build put in resources/. */
function runSwap(plan, { execPath, appDir, helperDir, log, pid }) {
  const src = path.join(appDir, 'src', 'updateSwap.js');
  const dir = helperDir || path.join(plan.stagingDir, '..');
  fs.mkdirSync(dir, { recursive: true });
  const helper = path.join(dir, 'update-swap.js');
  fs.writeFileSync(helper, fs.readFileSync(src));
  const args = [
    helper,
    JSON.stringify({
      pid: pid || process.pid,
      installDir: plan.installDir,
      exeName: plan.exeName,
      stagingDir: plan.stagingDir,
      version: plan.version,
      files: plan.files,
      execPath,
      logFile: path.join(dir, 'swap.log')
    })
  ];
  const { spawn } = require('child_process');
  const child = spawn(execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
  });
  child.unref();
  if (log) log('swap helper started pid ' + child.pid + ' for ' + plan.version);
  return child.pid;
}

module.exports = { stage, runSwap, smallUrls, safeRelPath, sha256File, sha256, assertUrl };
