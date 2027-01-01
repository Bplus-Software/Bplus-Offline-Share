/* End-to-end check of the small-update path for B+ Offline Share, run on a real
 * Windows runner.
 *
 *   1. the installed 1.0.52 gets the branch's app files and a bumped version, so
 *      the starting install is one that actually carries the small updater
 *      (exactly what the 1.0.53 build will be)
 *   2. a 1.0.54 payload is built from that install, the way the release build does
 *   3. the app's own staging code downloads it over loopback HTTP and rebuilds the
 *      exe and app.asar, verifying every piece
 *   4. the app is started the normal way, then the swap helper is started the way
 *      main.js starts it: the app's own exe with ELECTRON_RUN_AS_NODE=1
 *   5. the app exits, the helper replaces the exe and the asar, then starts the
 *      app again
 *   6. the relaunched app must report 1.0.54 and open a working window
 *   7. a payload that fails its hash must be refused and change nothing
 *
 * usage: node update-e2e.js <installDir> <branchRoot>
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const installDir = process.argv[2];
const branchRoot = process.argv[3] || process.cwd();
const appSrc = path.join(branchRoot, 'app');
const EXE = 'bplus-share.exe';
const asar = require('@electron/asar');

const log = (...a) => console.log('[e2e]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Run the asar CLI with node directly: going through npx with a shell splits the
// install path at its spaces on Windows. @electron/asar 4 ships an ESM CLI
// (bin/asar.mjs) and needs Node 22+, so the workflow sets that up.
// Resolve the CLI from the library path (the package does not export ./package.json).
const ASAR_CLI = path.join(path.dirname(path.dirname(require.resolve('@electron/asar'))), 'bin', 'asar.mjs');

function pack(src, dest) {
  const r = spawnSync(process.execPath, [ASAR_CLI, 'pack', src, dest], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('asar pack failed: ' + r.status);
  const st = fs.statSync(dest);
  if (st.isDirectory()) throw new Error('asar pack produced a directory at ' + dest);
  log('packed', dest, st.size, 'bytes');
}

function extract(archive, dir) {
  const r = spawnSync(process.execPath, [ASAR_CLI, 'extract', archive, dir], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('asar extract failed: ' + r.status);
}

function setVersion(pkgPath, version) {
  const p = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  p.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(p, null, 2));
}

// Harness-only: make the app write its own version at startup, so the relaunched
// process can prove which build it is running (the shipped main.js does not).
function patchStartupLog(mainPath) {
  let s = fs.readFileSync(mainPath, 'utf8');
  if (s.includes('startup.log')) return;
  const line = "try{require('fs').appendFileSync(require('path').join(require('electron').app.getPath('userData'),'startup.log'),new Date().toISOString()+' version '+require('electron').app.getVersion()+'\\n')}catch(e){}\n";
  fs.writeFileSync(mainPath, line + s);
}

function appDataRoot() {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'));
}

function findStartupLogs() {
  const out = [];
  const root = appDataRoot();
  for (const name of fs.readdirSync(root)) {
    const p = path.join(root, name, 'startup.log');
    if (fs.existsSync(p)) out.push(p);
  }
  return out;
}

function isRunning(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

function serve(dir, port) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.replace(/^\//, '').split('?')[0]);
    const p = path.join(dir, name);
    if (!p.startsWith(dir) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Length': fs.statSync(p).size });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise(res => server.listen(port, '127.0.0.1', () => res(server)));
}

async function main() {
  const liveAsar = path.join(installDir, 'resources', 'app.asar');
  const exePath = path.join(installDir, EXE);
  const work = path.join(os.tmpdir(), 'share-small-update');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const pkg = require(path.join(appSrc, 'src', 'updatePkg.js'));

  // 1. starting install = the published 1.0.52 + the branch's app files as 1.0.53
  const start = path.join(work, 'start');
  extract(liveAsar, start);
  const before = JSON.parse(fs.readFileSync(path.join(start, 'package.json'), 'utf8'));
  log('installed 1.0.52 app.asar version:', before.version);
  for (const f of ['main.js', 'preload.js', 'src', 'renderer', 'build']) {
    const src = path.join(appSrc, f);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(start, f), { recursive: true });
  }
  patchStartupLog(path.join(start, 'main.js'));
  setVersion(path.join(start, 'package.json'), '1.0.53');
  const tmpAsar = path.join(work, 'app-1.0.53.asar');
  pack(start, tmpAsar);
  const roundTrip = JSON.parse(asar.extractFile(tmpAsar, 'package.json').toString('utf8'));
  if (roundTrip.version !== '1.0.53') throw new Error('packed asar reads back the wrong package.json');
  fs.copyFileSync(tmpAsar, liveAsar);
  log('starting install prepared with the small updater, version 1.0.53');

  // 2. the 1.0.54 build of that install, and the payload the release build makes
  const nextTree = path.join(work, 'next');
  extract(liveAsar, nextTree);
  setVersion(path.join(nextTree, 'package.json'), '1.0.54');
  fs.writeFileSync(path.join(nextTree, 'E2E_MARKER.txt'), 'reached 1.0.54');
  const nextAsar = path.join(work, 'app-1.0.54.asar');
  pack(nextTree, nextAsar);
  const build54 = path.join(work, 'build54');
  fs.cpSync(installDir, build54, { recursive: true });
  fs.copyFileSync(nextAsar, path.join(build54, 'resources', 'app.asar'));
  const payloadDir = path.join(work, 'payload');
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const mk = spawnSync(py, [path.join(branchRoot, 'tools', 'make_update_manifest.py'), installDir, build54, '1.0.54', payloadDir, EXE], { stdio: 'inherit' });
  if (mk.status !== 0) throw new Error('payload build failed: ' + mk.status);
  const manifest = JSON.parse(fs.readFileSync(path.join(payloadDir, 'update-1.0.54.json'), 'utf8'));
  const binBytes = fs.statSync(path.join(payloadDir, 'update-1.0.54.bin')).size;
  const installerBytes = fs.statSync(exePath).size;
  log('payload', binBytes, 'bytes vs exe', installerBytes, 'bytes; blocks', manifest.exe.blocks.length, 'files', manifest.files.length);

  // 3. the app's own staging code, over loopback HTTP
  const server = await serve(payloadDir, 8765);
  const base = {
    manifestUrl: 'http://127.0.0.1:8765/update-1.0.54.json',
    blobUrl: 'http://127.0.0.1:8765/update-1.0.54.bin',
    installDir, exeName: EXE, stagingDir: path.join(installDir, '.stage'), version: '1.0.54',
    expectExeSha: manifest.exe.sha256
  };
  const staged = await pkg.stage(base);
  log('stage result', JSON.stringify(staged));
  if (!staged.ok) throw new Error('staging failed: ' + staged.reason);
  server.close();

  // 4. start the app the normal way. Nothing else may be running: the app takes a
  // single-instance lock, and a leftover copy would make this one exit at once.
  if (process.platform === 'win32') spawnSync('taskkill', ['/IM', EXE, '/T', '/F']);
  await sleep(1000);
  const out = fs.openSync(path.join(work, 'app-out.log'), 'a');
  const app1 = spawn(exePath, [], { detached: true, stdio: ['ignore', out, out] });
  app1.unref();
  let exitedEarly = null;
  app1.on('exit', (code, sig) => { exitedEarly = code; });
  for (let i = 0; i < 20 && !isRunning(app1.pid); i++) await sleep(500);
  await sleep(5000);
  if (!isRunning(app1.pid)) {
    let appOut = '';
    try { appOut = fs.readFileSync(path.join(work, 'app-out.log'), 'utf8').slice(-2000); } catch (e) {}
    for (const p of findStartupLogs()) { try { appOut += '\nstartup.log: ' + fs.readFileSync(p, 'utf8').slice(-500); } catch (e) {} }
    throw new Error('app did not stay running (exit ' + exitedEarly + '): ' + appOut);
  }
  log('app running, pid', app1.pid);

  // 5. start the helper exactly the way main.js does
  const helperDir = path.join(work, 'updates');
  const helperPid = pkg.runSwap(staged.plan, { execPath: exePath, appDir: appSrc, helperDir, log, pid: app1.pid });
  log('helper started, pid', helperPid);
  await sleep(1500);

  // 6. the app exits, as it does when the user accepts an update
  spawnSync('taskkill', ['/PID', String(app1.pid), '/T', '/F']);
  log('app closed');

  const swapLog = path.join(helperDir, 'swap.log');
  const dump = () => { try { log('helper log:\n' + fs.readFileSync(swapLog, 'utf8')); } catch (e) { log('helper log missing'); } };
  let relaunched = null;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    const out = spawnSync('powershell', ['-NoProfile', '-Command',
      "(Get-Process -Name 'bplus-share' -ErrorAction SilentlyContinue | Select-Object -First 1).Id"], { encoding: 'utf8' });
    const pid = parseInt((out.stdout || '').trim(), 10);
    if (pid && pid !== app1.pid) { relaunched = pid; break; }
  }
  if (!relaunched) { dump(); throw new Error('app did not relaunch after the swap'); }
  log('app relaunched, pid', relaunched);
  await sleep(7000);

  const installedVersion = JSON.parse(asar.extractFile(liveAsar, 'package.json').toString('utf8')).version;
  log('installed asar version after the swap:', installedVersion);
  const logs = findStartupLogs();
  let last = '';
  for (const p of logs) {
    const lines = fs.readFileSync(p, 'utf8').trim().split(/\r?\n/);
    last = lines[lines.length - 1] || last;
  }
  log('last startup line:', last);
  if (installedVersion !== '1.0.54') { dump(); throw new Error('installed asar is not 1.0.54'); }
  if (!/version 1\.0\.54/.test(last)) { dump(); throw new Error('relaunched app did not report 1.0.54 (got: ' + last + ')'); }
  // the marker is an app file, so it must be inside the swapped-in asar
  let marker = '';
  try { marker = asar.extractFile(liveAsar, 'E2E_MARKER.txt').toString(); } catch (e) {}
  if (!/reached 1\.0\.54/.test(marker)) { dump(); throw new Error('the changed app file from the payload is not in the install'); }
  log('SMALL UPDATE OK');

  // 6b. the relaunched window actually renders the app
  if (process.platform === 'win32') spawnSync('taskkill', ['/IM', EXE, '/T', '/F']);
  await sleep(2000);
  const ui = spawn(exePath, ['--remote-debugging-port=9333'], { detached: true, stdio: 'ignore' });
  ui.unref();
  let list = null;
  for (let i = 0; i < 40 && !list; i++) {
    await sleep(1000);
    try { list = await (await fetch('http://127.0.0.1:9333/json/list')).json(); } catch (e) { list = null; }
  }
  if (!list) throw new Error('the relaunched app opened no debuggable window');
  const page = list.find(t => t.type === 'page');
  if (!page) throw new Error('the relaunched app opened no window');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const evaluate = (expression) => new Promise((res, rej) => {
    const id = Math.floor(Math.random() * 1e6);
    const onMsg = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.id === id) { ws.removeEventListener('message', onMsg); res(m.result && m.result.result && m.result.result.value); }
      } catch (_) {}
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    setTimeout(() => rej(new Error('evaluate timeout')), 8000);
  });
  const probe = "(() => ({ title: document.title, nodes: document.body ? document.body.querySelectorAll('*').length : 0, version: (document.body ? document.body.innerText : '').match(/\\d+\\.\\d+\\.\\d+/g) || [] }))()";
  const s1 = await evaluate(probe);
  log('window:', JSON.stringify(s1).slice(0, 300));
  ws.close();
  spawnSync('taskkill', ['/PID', String(ui.pid), '/T', '/F']);
  if (!s1 || s1.nodes < 50) throw new Error('the relaunched window rendered nothing');
  log('WINDOW OK', s1.nodes, 'nodes');

  // 7. a payload that fails its hash must be refused and change nothing
  const bad = path.join(work, 'payload-bad');
  fs.cpSync(payloadDir, bad, { recursive: true });
  const binPath = path.join(bad, 'update-1.0.54.bin');
  const buf = fs.readFileSync(binPath);
  buf[0] = buf[0] ^ 0xff;
  fs.writeFileSync(binPath, buf);
  const server2 = await serve(bad, 8766);
  const refused = await pkg.stage({ ...base, manifestUrl: 'http://127.0.0.1:8766/update-1.0.54.json', blobUrl: 'http://127.0.0.1:8766/update-1.0.54.bin', stagingDir: path.join(installDir, '.stage-bad') });
  server2.close();
  const afterBad = JSON.parse(asar.extractFile(liveAsar, 'package.json').toString('utf8')).version;
  log('refusal:', JSON.stringify(refused), 'version before/after', installedVersion, afterBad);
  if (refused.ok) throw new Error('a corrupt payload was accepted');
  if (afterBad !== installedVersion) throw new Error('the install changed after a refused payload');
  log('REFUSAL OK');

  // 8. no manifest at all (the normal case for a release without a payload):
  // staging refuses, which is what sends the app to the full installer.
  const server3 = await serve(path.join(work, 'empty'), 8767);
  const none = await pkg.stage({ ...base, manifestUrl: 'http://127.0.0.1:8767/update-1.0.54.json', blobUrl: 'http://127.0.0.1:8767/update-1.0.54.bin', stagingDir: path.join(installDir, '.stage-none') });
  server3.close();
  log('no-manifest result:', JSON.stringify(none));
  if (none.ok || !/no-manifest/.test(String(none.reason))) throw new Error('a missing manifest did not fall back: ' + JSON.stringify(none));
  log('FALLBACK OK');
}

main().catch(e => { console.error('[e2e] FAILED', e && e.message); process.exit(1); });
