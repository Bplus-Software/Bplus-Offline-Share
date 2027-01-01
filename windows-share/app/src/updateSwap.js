'use strict';
/* Swap helper for a small update of B+ Offline Share. Runs as plain Node
 * (ELECTRON_RUN_AS_NODE=1), detached from the app it is replacing.
 *
 *   1. wait for the app process to exit
 *   2. rename the live files to .old, move the staged files in
 *   3. start the app again
 *   4. if any step fails, put the .old files back and start the app as it was
 *
 * Exit codes: 0 swapped, 2 rolled back, 3 could not roll back.
 */
const path = require('path');
const { spawn } = require('child_process');

/* Electron patches fs so that any path ending in .asar is treated as a directory
 * (that is how require() reads inside an archive). This helper runs under
 * ELECTRON_RUN_AS_NODE, and with the patched fs every copy or rename of
 * resources\app.asar fails with EISDIR. original-fs is the unpatched module. */
let fs;
try {
  fs = require('original-fs');
} catch (_) {
  fs = require('fs');
}

const cfg = JSON.parse(process.argv[2] || '{}');
const logFile = cfg.logFile || path.join(cfg.stagingDir || '.', 'swap.log');

function log(s) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, new Date().toISOString() + ' ' + s + '\n');
  } catch (_) {}
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function waitExit(pid, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!alive(pid)) return true;
    await sleep(250);
  }
  return !alive(pid);
}

/* Windows keeps a file locked for a moment after the process that had it open
   exits (renderer and GPU children outlive the main pid), so a rename can fail
   with EBUSY/EPERM for a second or two. Retry instead of rolling back. */
function retry(fn, label, tries = 40, waitMs = 250) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try { return fn(); } catch (e) {
      last = e;
      const code = e && e.code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') throw e;
      if (i === 0) log('busy on ' + label + ' (' + code + '), waiting');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
  throw last;
}

function move(from, to) {
  try { fs.rmSync(to, { force: true }); } catch (_) {}
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (!e || e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
  }
}

function replaceFile(src, dest) {
  // Put the new file next to the old one first, so the last step is a rename on
  // one volume, then keep the old file as .old until the swap has finished.
  const tmp = dest + '.new';
  try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  retry(() => fs.copyFileSync(src, tmp), 'copy ' + path.basename(dest));
  const backup = dest + '.old';
  let hadOld = false;
  if (fs.existsSync(dest)) {
    try { fs.rmSync(backup, { force: true }); } catch (_) {}
    retry(() => fs.renameSync(dest, backup), 'backup ' + path.basename(dest));
    hadOld = true;
  }
  try {
    retry(() => fs.renameSync(tmp, dest), 'replace ' + path.basename(dest));
  } catch (e) {
    if (hadOld) { try { fs.renameSync(backup, dest); } catch (_) {} }
    throw e;
  }
  return { dest, backup, hadOld };
}

/* Start the app again after a swap. The helper itself runs under
   ELECTRON_RUN_AS_NODE=1, so that flag has to be removed from the child's
   environment: with it set, Electron starts as plain Node and exits immediately,
   and the user is left with no window. */
function relaunch() {
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  try {
    spawn(cfg.execPath, [], { detached: true, stdio: 'ignore', env }).unref();
    return true;
  } catch (e) {
    log('relaunch failed: ' + String((e && e.message) || e));
    return false;
  }
}

async function main() {
  log('start for pid ' + cfg.pid + ' version ' + cfg.version);
  const exited = await waitExit(cfg.pid, 60000);
  if (!exited) {
    log('app did not exit, leaving it alone');
    return 2;
  }
  await sleep(1200); // let Windows release the file handles

  const done = [];
  const backups = [];
  try {
    const exePath = path.join(cfg.installDir, cfg.exeName);
    const stagedExe = path.join(cfg.stagingDir, cfg.exeName);
    if (!fs.existsSync(stagedExe)) throw new Error('staged exe missing');
    backups.push(replaceFile(stagedExe, exePath));
    done.push(exePath);

    try { log('fs module: ' + (fs === require('fs') ? 'patched (electron)' : 'original-fs')); } catch (_) {}
    for (const rel of cfg.files) {
      const live = path.join(cfg.installDir, rel);
      const staged = path.join(cfg.stagingDir, rel);
      const kind = (p) => { try { const st = fs.statSync(p); return st.isDirectory() ? 'dir' : 'file:' + st.size; } catch (e) { return 'missing'; } };
      log('file ' + rel + ' staged=' + kind(staged) + ' live=' + kind(live));
      if (!fs.existsSync(staged)) throw new Error('staged file missing ' + rel);
      fs.mkdirSync(path.dirname(live), { recursive: true });
      backups.push(replaceFile(staged, live));
      done.push(live);
    }
    log('swapped ' + done.length + ' files');
    for (const b of backups) {
      try { if (b.hadOld) fs.rmSync(b.backup, { force: true }); } catch (_) {}
    }
    try { fs.rmSync(cfg.stagingDir, { recursive: true, force: true }); } catch (_) {}
    relaunch();
    log('restarted');
    return 0;
  } catch (e) {
    log('swap failed: code=' + (e && e.code) + ' syscall=' + (e && e.syscall) + ' path=' + (e && e.path) + ' msg=' + String((e && e.message) || e));
    let rolledBack = true;
    for (const b of backups) {
      try {
        if (b.hadOld && fs.existsSync(b.backup)) {
          try { fs.rmSync(b.dest, { force: true }); } catch (_) {}
          fs.renameSync(b.backup, b.dest);
        }
      } catch (err) {
        rolledBack = false;
        log('rollback failed for ' + b.dest + ': ' + String((err && err.message) || err));
      }
    }
    relaunch();
    return rolledBack ? 2 : 3;
  }
}

main().then(code => process.exit(code)).catch(e => {
  log('fatal ' + String((e && e.message) || e));
  process.exit(3);
});
