'use strict';
// B+ Offline Share for Windows - main process
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, screen, Tray, Menu, Notification } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const Store = require('./src/store');
const { createProtocolServer, sendText, sendFile, recallRequest } = require('./src/protocolServer');
const { Groups } = require('./src/groups');
const { Outbox, verifyPeerAddress } = require('./src/syncV2');
const UPD = require('./src/updates');
const UPKG = require('./src/updatePkg');
const DLD = require('./src/download');
const NEAR = require('./src/nearby');
const UNPAIR = require('./src/unpair');
const { NearbyGate, MdnsAdvertiser, MdnsBrowser } = require('./src/nearbyGate');
const { pickLanIp } = require('./src/lanip');
const cp = require('child_process');
const { staleRunValues, legacyShortcutOwned } = require('./src/loginCleanup');
const { createAutostartRepair } = require('./src/autostart');
const { createVerifiedUpdate } = require('./src/verifiedUpdate');

// 1.0.28: UI language for main-process chrome (tray, notifications, dialogs,
// shell verb). The renderer picks app.js (Arabic, source of truth) or
// app.en.js (generated English) itself; here we mirror the choice for the
// strings Windows shows outside the page. Default: device language.
const TR = {
  open:        { ar: 'فتح', en: 'Open' },
  exit:        { ar: 'خروج', en: 'Exit' },
  balloon:     { ar: 'ما زال يعمل بجانب الساعة. انقر الأيقونة للفتح، وانقر بالزر الأيمن للخروج.',
                 en: 'Still running next to the clock. Click the icon to open, right-click to exit.' },
  newMsg:      { ar: 'رسالة جديدة', en: 'New message' },
  newFile:     { ar: 'ملف جديد', en: 'New file' },
  member:      { ar: 'عضو', en: 'Member' },
  filePfx:     { ar: 'ملف: ', en: 'File: ' },
  fileWord:    { ar: 'ملف', en: 'file' },
  saveCopy:    { ar: 'حفظ نسخة', en: 'Save a copy' },
  saveSelTo:   { ar: 'حفظ الملفات المحددة في', en: 'Save selected files to' },
  cancelled:   { ar: 'أُلغي', en: 'Cancelled' },
  unreachable: { ar: 'تعذر الوصول إلى الهاتف على هذه الشبكة', en: 'Phone is not reachable on this Wi-Fi' },
  refused:     { ar: 'رفض الهاتف الملف (HTTP ', en: 'Phone refused the file (HTTP ' },
  sendVerb:    { ar: 'إرسال عبر B+ Share', en: 'Send with B+ Share' },
  storeBackup: { ar: 'تعذرت قراءة ملف البيانات، تمت استعادة آخر نسخة سليمة. تحقق من محادثاتك.', en: 'Your data file could not be read. The last good copy was restored. Please check your chats.' },
  storeFresh:  { ar: 'تعذرت قراءة ملف البيانات ولا توجد نسخة سليمة. بدأ التطبيق ببيانات جديدة، والملف القديم محفوظ في مجلد البيانات باسم bplus-store.corrupt.', en: 'Your data file could not be read and no good copy exists. The app started fresh; the old file is kept in the data folder as bplus-store.corrupt.' },
};
// 1.0.29: 'device' (default) follows the Windows display language -
// Arabic system -> Arabic UI, anything else -> English.
const SET_LANG = () => {
  const l = store && store.data && store.data.language;
  return (l === 'ar' || l === 'en' || l === 'device') ? l : 'device';
};
const LANG = () => {
  const l = SET_LANG();
  if (l !== 'device') return l;
  return String(app.getLocale() || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
};
const tr = k => TR[k][LANG()];
// 1.0.18: projects moved to the Bplus-Software organization. Older installs
// keep working through GitHub's rename/transfer redirects on the old path.
const UPD_REPO = 'Bplus-Software/Bplus-Offline-Share';

const VERSION = '1.0.53'; // 1.0.37 shipped with this still reading 1.0.36, so the updater offered itself
const AVATAR_COLORS = ['#4C8DFF', '#2EC48C', '#D98E3A', '#8B6FE8', '#E0655F'];
let win = null;
let store = null;
let tray = null;
let isQuitting = false;
let pendingSendPaths = []; // 1.0.21: files passed on the command line (Explorer Send to)

// Real file arguments: existing files, not flags, not the app path itself.
function fileArgs(argv) {
  const out = [];
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-') || a === '.') continue;
    try { if (fs.statSync(a).isFile()) out.push(path.resolve(a)); } catch (_) {}
  }
  return out.slice(0, 50);
}

// 1.0.21: Windows toast for arrivals while the window is hidden/minimized or
// unfocused. 1.0.22: balloon-first. Balloon tips render as toasts on Win10/11
// and do NOT need an AppUserModelID-stamped shortcut (the likely reason 1.0.21
// toasts never appeared); Electron Notification stays as the no-tray fallback.
function notifyIncoming(title, body) {
  try {
    if (win && win.isVisible() && !win.isMinimized() && win.isFocused()) return;
    const t = String(title || 'B+ Offline Share').slice(0, 120), b = String(body || '').slice(0, 200);
    if (tray) { tray.displayBalloon({ title: t, content: b }); return; }
    const n = new Notification({ title: t, body: b });
    n.on('click', showMainWindow);
    n.show();
  } catch (_) {}
}

// 1.0.28: boot-launch self-defense. Basem's PC launched the app at every
// Windows boot with "Start with Windows" OFF. The login-item APIs only manage
// the entry under the current identity (AppUserModelId com.bplus.share); any
// stale HKCU Run value under an older name, or a Startup-folder shortcut, that
// still points at this install dir launches us at boot while Settings honestly
// shows OFF. So: on every launch (and whenever the autostart toggle changes),
// delete EVERY Run value whose command line points into our install dir and
// every Startup shortcut that targets it. The caller then re-adds the single
// managed entry only when autostart is enabled.
function cleanStaleLoginEntries(done) {
  const finish = () => { try { if (done) done(); } catch (_) {} };
  if (process.platform !== 'win32' || !app.isPackaged) return finish();
  const dir = path.dirname(process.execPath);
  const local = process.env.LOCALAPPDATA;
  // Only shortcuts targeting the current executable or a known prior installation.
  try {
    const su = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    for (const f of fs.readdirSync(su)) {
      if (!/\.lnk$/i.test(f)) continue;
      const p = path.join(su, f);
      try { if (legacyShortcutOwned(shell.readShortcutLink(p).target, local, process.execPath)) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
  // 2) HKCU Run values whose command line points into this install dir
  cp.execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { windowsHide: true }, (err, stdout) => {
    if (err || !stdout) return finish();
    const names = staleRunValues(stdout, dir, local);
    if (!names.length) return finish();
    // wait for every delete before done() runs: the callback re-adds the
    // managed entry, and a late delete of the same value name would eat it.
    let pending = names.length;
    const doneOne = () => { if (--pending === 0) finish(); };
    for (const name of names) {
      cp.execFile('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', name, '/f'], { windowsHide: true }, doneOne);
    }
  });
}

const LOGIN_NAME = 'B+ Offline Share';
const LOGIN_ARGS = ['--hidden'];
function readWindowsAutostart() {
  if (process.platform !== 'win32' || !app.isPackaged) return null;
  return app.getLoginItemSettings({ path: process.execPath, args: LOGIN_ARGS });
}
const reconcileWindowsAutostart = createAutostartRepair({
  name: LOGIN_NAME, args: LOGIN_ARGS,
  apply: openAtLogin => {
    if (process.platform === 'win32' && app.isPackaged) {
      app.setLoginItemSettings({ name: LOGIN_NAME, path: process.execPath, args: LOGIN_ARGS, openAtLogin });
    }
  },
  read: readWindowsAutostart,
  cleanup: () => new Promise(resolve => cleanStaleLoginEntries(resolve)),
  warn: msg => console.warn('[autostart]', msg)
});

// 1.0.22: self-healing shell integration for installed copies (Basem's 1.0.21
// PC never got working toasts or a Send to entry):
//  - stamp the Start Menu shortcut with our AppUserModelID (required for modern
//    Windows toasts; Electron can write it without any COM code)
//  - create the Explorer Send to shortcut if missing
//  - add a classic right-click verb "Send with B+ Share" (HKCU, no admin)
function ensureShellIntegration() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const sm = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const group = path.join(sm, 'Bplus Software');
  const local = process.env.LOCALAPPDATA;
  // 1.0.38: the exe itself carries the five icon frames, so every shortcut points
  // at it. The old versioned .ico file was never installed, which left the desktop
  // shortcut with a blank icon.
  const icon = process.execPath;
  function removeOwned(file) {
    try { if (legacyShortcutOwned(shell.readShortcutLink(file).target, local, process.execPath)) fs.unlinkSync(file); } catch (_) {}
  }
  for (const file of [path.join(sm, 'bplus-share.lnk'), path.join(group, 'bplus-share.lnk'), path.join(app.getPath('desktop'), 'bplus-share.lnk'), path.join(sm, 'bplus-share', 'bplus-share.lnk'), path.join(sm, 'B+ Offline Share', 'B+ Offline Share.lnk')]) removeOwned(file);
  for (const folder of ['bplus-share', 'B+ Offline Share']) {
    try { fs.rmdirSync(path.join(sm, folder)); } catch (_) {} // only if empty
  }
  try {
    fs.mkdirSync(group, { recursive: true });
    const lnk = path.join(group, 'B+ Offline Share.lnk');
    const exists = fs.existsSync(lnk);
    if (exists && !legacyShortcutOwned(shell.readShortcutLink(lnk).target, local, process.execPath)) {
      console.warn('[shell] Preserving unverified shortcut at canonical Start location');
    } else {
      const ok = shell.writeShortcutLink(lnk, exists ? 'update' : 'create', {
        target: process.execPath, appUserModelId: 'com.bplus.share', description: 'B+ Offline Share', icon, iconIndex: 0
      });
      const verified = ok && shell.readShortcutLink(lnk);
      if (!verified || String(verified.target).toLowerCase() !== process.execPath.toLowerCase() || String(verified.icon).toLowerCase() !== icon.toLowerCase()) console.warn('[shell] Could not verify Start shortcut');
    }
  } catch (_) { console.warn('[shell] Could not read or write Start shortcut'); }
  try {
    // 1.0.38: an install that predates the icon fix keeps a desktop shortcut
    // pointing at a missing .ico; rewrite it on every launch.
    const desktop = path.join(app.getPath('desktop'), 'B+ Offline Share.lnk');
    const desktopExists = fs.existsSync(desktop);
    if (!desktopExists || legacyShortcutOwned(shell.readShortcutLink(desktop).target, local, process.execPath)) {
      shell.writeShortcutLink(desktop, desktopExists ? 'update' : 'create', { target: process.execPath, appUserModelId: 'com.bplus.share', description: 'B+ Offline Share', icon, iconIndex: 0 });
    }
  } catch (_) { console.warn('[shell] Could not write the desktop shortcut'); }
  try {
    const sendTo = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'SendTo', 'B+ Share.lnk');
    const exists = fs.existsSync(sendTo);
    if (!exists || legacyShortcutOwned(shell.readShortcutLink(sendTo).target, local, process.execPath)) {
      shell.writeShortcutLink(sendTo, exists ? 'update' : 'create', { target: process.execPath, description: 'Send with B+ Share', icon, iconIndex: 0 });
    }
  } catch (_) {}
  try {
    cp.execFile('reg', ['add', 'HKCU\\Software\\Classes\\*\\shell\\BplusShare', '/ve', '/d', tr('sendVerb'), '/f'], { windowsHide: true }, () => {});
    cp.execFile('reg', ['add', 'HKCU\\Software\\Classes\\*\\shell\\BplusShare', '/v', 'Icon', '/d', process.execPath, '/f'], { windowsHide: true }, () => {});
    cp.execFile('reg', ['add', 'HKCU\\Software\\Classes\\*\\shell\\BplusShare\\command', '/ve', '/d', '"' + process.execPath + '" "%1"', '/f'], { windowsHide: true }, () => {});
  } catch (_) {}
}

// 1.0.21: tray mode. The window can hide to the system tray and keep
// receiving; the login item passes --hidden so a start-with-Windows launch
// can stay by the clock until the user clicks the tray icon.
function showMainWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: tr('open'), click: showMainWindow },
    { type: 'separator' },
    { label: tr('exit'), click: () => { isQuitting = true; app.quit(); } }
  ]);
}
function createTray() {
  if (tray) return;
  try {
    tray = new Tray(path.join(__dirname, 'renderer', 'assets', 'icon.png'));
    tray.setToolTip('B+ Offline Share');
    tray.setContextMenu(trayMenu());
    tray.on('click', showMainWindow);
    tray.on('balloon-clicked', showMainWindow);
  } catch (_) { tray = null; } // no tray host (some Linux sessions): closing quits
}

// 1.0.14: skip virtual adapters (Hyper-V/WSL/VMware/VirtualBox/Tailscale etc.) -
// they add useless /24 sweeps and can put an unroutable IP into the pairing QR.
const VIRTUAL_IF = /vethernet|hyper-v|wsl|vmware|virtualbox|vbox|tailscale|zerotier|loopback|bluetooth|tunnel|tap-|tun/i;
function realNets() {
  const out = {};
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_IF.test(name)) continue;
    out[name] = addrs;
  }
  return out;
}
function localIPv4(peerIps) {
  return pickLanIp(realNets(), peerIps);
}
function pairedIps() {
  try { return Object.values(store.listedPeers()).map(p => p && p.ip).filter(Boolean); } catch (e) { return []; }
}

function send(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }

function qrPayload() {
  const l = store.local();
  return JSON.stringify({ v: 1, app: 'bplus-share', id: l.id, name: l.name, ip: localIPv4(), port: 47200, token: l.token, pairEpoch: crypto.randomBytes(32).toString('hex') }); // unpair v1: fresh epoch per QR
}

// Every private IPv4 interface's /24 (phones answer /ping anonymously, so
// identity is NOT required here - pairing happens through the /nearby gate).
function privatePrefixes() {
  const prefixes = new Set(); const self = [];
  for (const addrs of Object.values(realNets())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) {
        prefixes.add(a.address.split('.').slice(0, 3).join('.'));
        self.push(a.address);
      }
    }
  }
  return { prefixes: [...prefixes], self };
}

function scanWifi() {
  const { prefixes, self } = privatePrefixes();
  return NEAR.sweep(prefixes, self, 900);
}

// pending /nearby requests keyed by ip, so the dialog can poll and cancel
const nearbyPending = new Map();
// 1.0.25 targeted re-pair: while a named re-pair sheet is open, /pair only
// accepts the saved device id (QR fallback rejects a different device).
let expectedPairId = null;

function createWindow() {
  // fit the work area: a fixed 1280x800 frameless window overflows smaller
  // laptop screens (e.g. 1366x768) and hides the rail bottom + pair button
  // 1.0.28 (Basem): "Start hidden in the tray" defaults to ON; an explicit
  // OFF in settings is honored. Only applies to start-with-Windows launches.
  const startHidden = !(store && store.data.startHidden === false) && process.argv.includes('--hidden');
  const wa = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1280, wa.width), height: Math.min(800, wa.height),
    minWidth: Math.min(940, wa.width), minHeight: Math.min(600, wa.height),
    frame: false, backgroundColor: '#10141B', title: 'B+ Offline Share', maximizable: true,
    show: !startHidden,
    icon: path.join(__dirname, 'renderer', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  // Closing the window hides to the tray; receiving keeps running in the main
  // process either way. Exit lives on the tray menu.
  win.on('close', e => {
    if (isQuitting || !tray || process.env.BPLUS_SHOT) return;
    e.preventDefault();
    win.hide();
    if (store && !store.data.trayHintShown) {
      store.data.trayHintShown = true; store.save();
      try { tray.displayBalloon({ title: 'B+ Offline Share', content: tr('balloon') }); } catch (_) {}
    }
  });
  win.on('closed', () => { win = null; });
  win.webContents.on('did-finish-load', () => {
    if (pendingSendPaths.length) win.webContents.send('open-send-picker', pendingSendPaths.splice(0));
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { search: '?lang=' + LANG() }); // 1.0.28: main-process language is authoritative
  if (process.env.BPLUS_SHOT) { // CI visual check hook
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      try {
        if (process.env.BPLUS_SHOT_JS) await win.webContents.executeJavaScript(process.env.BPLUS_SHOT_JS);
        // Optional real-input hooks for hover/pressed-state renders.
        if (process.env.BPLUS_SHOT_MOVE) {
          const [hx, hy] = process.env.BPLUS_SHOT_MOVE.split(',').map(Number);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: hx, y: hy });
          await new Promise(r => setTimeout(r, 350));
        }
        let pressed = null;
        if (process.env.BPLUS_SHOT_PRESS) {
          pressed = process.env.BPLUS_SHOT_PRESS.split(',').map(Number);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: pressed[0], y: pressed[1] });
          win.webContents.sendInputEvent({ type: 'mouseDown', x: pressed[0], y: pressed[1], button: 'left', clickCount: 1 });
          await new Promise(r => setTimeout(r, 300));
        }
        await new Promise(r => setTimeout(r, 900));
        const img = await win.capturePage();
        if (pressed) win.webContents.sendInputEvent({ type: 'mouseUp', x: pressed[0], y: pressed[1], button: 'left', clickCount: 1 });
        require('fs').writeFileSync(process.env.BPLUS_SHOT, img.toPNG());
      } catch (e) { console.error('shot failed', e); }
      app.quit();
    }, 1200));
  }
}

app.whenReady().then(() => {
  // 1.0.47 (Basem): keep the original data folder; see src/datadir.js.
  try {
    const dataDir = require('./src/datadir').resolveDataDir(app.getPath('appData'));
    app.setPath('userData', dataDir.dir);
    if (dataDir.recovered) console.warn('[store] recovered the store from the folder 1.0.44/1.0.45 used');
  } catch (e) { console.error('[store] could not pin the data folder', e && e.message); }
  app.setAppUserModelId('com.bplus.share');
  pendingSendPaths = fileArgs(process.argv); // Explorer "Send to" launches with file paths
  store = new Store(app.getPath('userData'));
  store.load();
  const saveDir = path.join(app.getPath('downloads'), 'B+ Share');
  // 1.0.14: Nearby gate + mDNS advertisement, open only while the pair sheet is
  // open (Android Find-nearby parity), so phones can discover and pair TO the PC.
  const gate = new NearbyGate();
  let mdns = null, mdnsBrowser = null;
  // 1.0.32 (B): background rediscovery of PAIRED peers. Runs whenever at least
  // one active pairing exists (not only while the pair sheet is open). A found
  // address is adopted only after an authenticated hello proves the pair.
  let peerBrowser = null;
  const adoptPeerAddress = d => {
    const id = String(d.instance || '').toLowerCase().replace(/^bplus-/, '');
    const peer = id && store.peerById(id);
    if (!peer || peer.ip === d.ip) return;
    verifyPeerAddress(Object.assign({}, peer, { ip: d.ip }), store.local()).then(ok => {
      if (ok) { store.updatePeerIp(id, d.ip); send('peer-added', store.peerById(id)); }
    }).catch(() => {});
  };
  // 1.0.49: a paired phone could never find this PC again after its address
  // changed, because the advertisement only ran while the pair sheet was open.
  // Keep it up whenever a device is paired; the phone adopts the new address
  // only after its authenticated hello, so nothing else can use it.
  function ensureAdvertiser() {
    let has = false;
    try { const lp = store.listedPeers(); has = Object.keys(lp).some(k => !lp[k].unpaired); } catch (e) {}
    if (!has) return;
    const lanIp = localIPv4(pairedIps());
    if (!mdns) mdns = new MdnsAdvertiser({ instanceId: store.local().id, port: 47200, host: os.hostname(), ip: lanIp });
    else { mdns.opts.instanceId = store.local().id; mdns.opts.ip = lanIp; mdns.opts.host = os.hostname(); }
    mdns.start();
  }
  // 1.0.50: on a phone hotspot multicast usually does not cross between the
  // phone and its clients, so discovery alone cannot repair a changed address.
  // Announce by unicast to each paired phone: the phone adopts our new address
  // from the authenticated request (Android Recall.authenticate -> adoptDrift),
  // and only the real pair can answer, so a reply proves the address.
  let announcing = false;
  async function announceToPairedPeers() {
    if (announcing) return;
    announcing = true;
    try {
      let peers = [];
      try { peers = Object.values(store.listedPeers()).filter(p => p && !p.unpaired && p.ip); } catch (e) {}
      for (const p of peers) {
        const ok = await verifyPeerAddress(p, store.local()).catch(() => false);
        if (ok) { try { send('peer-added', store.peerById(p.id)); } catch (e) {} }
      }
    } finally { announcing = false; }
  }
  function ensurePeerBrowser() {
    let has = false;
    try { const lp = store.listedPeers(); has = Object.keys(lp).some(k => !lp[k].unpaired); } catch (e) {}
    if (has && !peerBrowser) {
      peerBrowser = new MdnsBrowser({ selfId: store.local().id, onFound: adoptPeerAddress });
      peerBrowser.start();
    } else if (!has && peerBrowser) { peerBrowser.stop(); peerBrowser = null; }
  }
  // 1.0.32 (C): network-change watcher. Wi-Fi/hotspot switches used to leave
  // every mDNS socket joined to the dead interface and our advertised A record
  // pointing at the old address. Re-bind and re-announce on any change.
  let netFp = null;
  function netFingerprint() {
    const parts = [];
    try {
      for (const [name, addrs] of Object.entries(realNets()))
        for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) parts.push(name + '=' + a.address);
    } catch (e) {}
    return parts.sort().join('|');
  }
  function netWatchTick() {
    const fp = netFingerprint();
    if (netFp === null) { netFp = fp; return; }
    if (fp === netFp) return;
    netFp = fp;
    if (mdns) { mdns.opts.ip = localIPv4(); mdns.opts.host = os.hostname(); mdns.stop(); mdns.start(); }
    if (mdnsBrowser) { mdnsBrowser.stop(); mdnsBrowser.start(); }
    if (peerBrowser) { peerBrowser.stop(); peerBrowser.start(); }
    ensurePeerBrowser();
    ensureAdvertiser();
    announceToPairedPeers();
    send('net-changed', { ip: localIPv4() });
  }
  const netWatch = setInterval(netWatchTick, 5000);
  if (netWatch.unref) netWatch.unref();
  setImmediate(() => { ensurePeerBrowser(); ensureAdvertiser(); setTimeout(() => announceToPairedPeers(), 4000); });
  const announceTimer = setInterval(() => announceToPairedPeers(), 180000);
  if (announceTimer.unref) announceTimer.unref();
  const groups = new Groups({
    store, saveDir, httpPort: 47200,
    onChanged: () => send('groups-changed', {}),
    onGroupDeleted: name => send('group-deleted', { name }),
    onMessage: (gid, msg) => {
      const g = store.groupGet(gid);
      notifyIncoming((msg.senderName || tr('member')) + (g ? ' · ' + g.name : ''), msg.kind === 'text' ? (msg.body || msg.text || '') : tr('filePfx') + (msg.name || tr('fileWord')));
    }
  });
  // 1.0.19: retry queued file-deletes / group-deleted notices for members who
  // were offline (or on an older app) when the delete happened.
  setInterval(() => groups.flushAllPending().catch(() => {}), 60000).unref();
  const server = createProtocolServer({
    store, saveDir, gate, groups,
    onNearbyRequest: r => send('nearby-request', { id: r.id, ip: r.ip, profile: { id: r.profile.id, name: r.profile.name, device: r.profile.device || '', photo: r.profile.photo || '' } }),
    onPeer: p => { expectedPairId = null; send('peer-added', p); },
    expectedPair: () => expectedPairId,
    onPeerRemoved: id => send('peer-removed', { id }),
    onMessage: (threadId, msg) => {
      send('message-in', { threadId, msg });
      const p = store.peerById(threadId);
      notifyIncoming(p ? p.name : tr('newMsg'), msg.text || '');
    },
    // 1.0.23: a successful /recall removed this inbound row - refresh the UI.
    onRecall: (threadId, wire) => send('recall-in', { threadId, wire }),
    // Erase goes to the Recycle Bin (friendlier than Android's permanent
    // MediaStore delete); an already-gone file counts as erased (Android parity).
    eraseFile: async p => {
      try { await shell.trashItem(p); return true; }
      catch (_) { return !fs.existsSync(p); }
    },
    onFile: (threadId, info) => {
      send('file-in', { threadId, info });
      const p = store.peerById(threadId);
      notifyIncoming(p ? p.name : tr('newFile'), tr('filePfx') + (info.name || tr('fileWord')));
    }
  });
  server.listen().catch(() => send('server-error', 'Port 47200 is busy. Is another copy running?'));
  const outbox = new Outbox({
    store,
    onUnpaired: peerId => send('peer-removed', { id: peerId }),
    onStatus: (peerId, wire, status) => send('msg-status', { peerId, wire, status }),
    onPeerUpdate: ({ id, presence, renamed }) => {
      const p = store.peerById(id);
      send('peer-update', { id, presence, renamed: !!renamed, name: p ? p.name : null, ip: p ? p.ip : null });
    }
  });
  outbox.start();
  // Reconcile saved intent on launch, including an OFF choice that failed previously.
  if (process.platform === 'win32' && app.isPackaged) void reconcileWindowsAutostart(!!store.data.autostart);
  // 1.0.14: heal presence after network switches (hotspot <-> Wi-Fi): when the
  // set of private IPv4 addresses changes, re-ping stored peers at once.
  let lastNetSig = '';
  setInterval(() => {
    const sig = Object.values(realNets()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address).sort().join('|');
    if (lastNetSig && sig !== lastNetSig) outbox.kick();
    lastNetSig = sig;
  }, 5000).unref();
  app.on('before-quit', () => { isQuitting = true; outbox.stop(); server.close(); });

  ipcMain.handle('get-state', () => {
    const d = store.load();
    // peers = active pairings merged over token-free archived (unpaired)
    // display records, so removed devices stay visible with their badge.
    return { id: d.id, name: d.name, ip: localIPv4(), version: VERSION, peers: store.listedPeers(), threads: d.threads, saveDir, autoRetry: d.autoRetrySends !== false, devMode: !!d.devMode };
  });
  ipcMain.handle('qr-payload', () => qrPayload());
  ipcMain.handle('qr-png', async () => {
    const QR = require('qrcode');
    return QR.toDataURL(qrPayload(), { width: 380, margin: 1, color: { dark: '#10141B', light: '#FFFFFF' } });
  });
  ipcMain.handle('pair-expect', (e, id) => { expectedPairId = id ? String(id) : null; return { ok: true }; });
  ipcMain.handle('scan-wifi', () => scanWifi());
  // 1.0.15: pair-sheet diagnostics for Basem's "Copy details" (Android parity).
  // No secrets: interface names/IPs, chosen IP, listener/gate/mDNS state.
  ipcMain.handle('pair-diagnostics', () => {
    const ifs = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces()))
      for (const a of addrs || [])
        if (a.family === 'IPv4') ifs.push({ name, address: a.address, virtual: VIRTUAL_IF.test(name), internal: !!a.internal });
    return {
      version: VERSION, chosenIp: localIPv4(), port: 47200,
      interfaces: ifs,
      sweepPrefixes: Array.from(privatePrefixes().prefixes),
      nearbyOpen: gate.visible, mdnsActive: !!mdns,
      pairedDevices: Object.keys(store.listedPeers()).length
    };
  });
  // Android Nearby handshake (mirrors the 1.0.8 Nearby module + gate):
  // profile -> request (32-char secret) -> poll status -> on accepted store
  // the peer with the phone's token, then confirm with OUR token so the
  // phone stores us. The phone answers only while its Find-nearby screen is
  // open; the gate enforces rate limits, 60s expiry and its block list.
  ipcMain.handle('nearby-profile', async (e, ip) => {
    try { return { ok: true, profile: await NEAR.profile(ip, 4000) }; }
    catch (err) { return { ok: false, reason: err.message }; }
  });
  ipcMain.handle('nearby-request', async (e, ip, expectedId) => {
    try {
      const secret = NEAR.randomSecret();
      const r = await NEAR.request(ip, store.localProfile(), secret, 5000);
      if (!r.request) return { ok: false, reason: 'No request id from device' };
      nearbyPending.set(ip, { request: r.request, secret, expectedId: expectedId ? String(expectedId) : null });
      return { ok: true, request: r.request, secret, status: r.status };
    } catch (err) { return { ok: false, reason: err.message }; }
  });
  ipcMain.handle('nearby-status', async (e, ip) => {
    const p = nearbyPending.get(ip);
    if (!p) return { ok: false, reason: 'No pending request for this device' };
    try {
      const r = await NEAR.status(ip, p.request, p.secret, 5000);
      if (r.status === 'accepted' && r.profile && r.token) {
        const profile = NEAR.cleanProfile(r.profile);
        // 1.0.25 re-pair: the answering device must be the saved target -
        // never let a different device slip into a named re-pair.
        if (p.expectedId && profile.id !== p.expectedId) {
          try { await NEAR.cancel(ip, p.request, p.secret, 3000); } catch (_) {}
          nearbyPending.delete(ip);
          return { ok: false, status: 'wrong-device', reason: 'A different device answered. Only the saved device can complete this pairing.' };
        }
        // Fresh epoch from request+secret (Android UnpairWire.nearby parity);
        // a tombstoned epoch must never resurrect.
        const epoch = UNPAIR.nearbyEpoch(p.request, p.secret);
        const tomb = store.tombstone(profile.id);
        if (tomb && tomb.epoch === epoch) {
          nearbyPending.delete(ip);
          return { ok: false, reason: 'That pairing was revoked. Send a fresh request.' };
        }
        const peer = {
          id: profile.id, name: profile.name, token: String(r.token), ip,
          pairedAt: Date.now(), photo: profile.photo || '', pairEpoch: epoch
        };
        if (profile.username) peer.username = profile.username;
        if (profile.device) peer.device = profile.device;
        // 1.0.15: confirm first, store after - a failed confirm no longer
        // leaves a one-sided peer on the PC.
        const conf = await NEAR.confirm(ip, p.request, p.secret, store.local().token, epoch, 5000);
        if (conf && conf.pairEpoch && conf.pairEpoch !== epoch) {
          nearbyPending.delete(ip);
          return { ok: false, reason: 'Pair confirmation did not come back intact. Try again.' };
        }
        store.addPeer(peer); // confirmed fresh pairing: clears the old tombstone atomically
        ensurePeerBrowser();
        ensureAdvertiser();
        announceToPairedPeers();
        send('peer-added', peer);
        nearbyPending.delete(ip);
        return { ok: true, status: 'paired', peer };
      }
      if (r.status === 'paired') { // phone already stored us (e.g. retry): recover
        nearbyPending.delete(ip);
        const known = store.peerById(r.profile && r.profile.id);
        if (known) return { ok: true, status: 'paired', peer: known };
      }
      if (['declined', 'blocked', 'expired', 'cancelled'].includes(r.status)) nearbyPending.delete(ip);
      return { ok: true, status: r.status };
    } catch (err) { return { ok: false, reason: err.message }; }
  });
  ipcMain.handle('nearby-cancel', async (e, ip) => {
    const p = nearbyPending.get(ip);
    if (!p) return { ok: true };
    nearbyPending.delete(ip);
    try { await NEAR.cancel(ip, p.request, p.secret, 3000); } catch (ignored) {}
    return { ok: true };
  });
  ipcMain.handle('nearby-set-open', (e, on) => {
    gate.setVisible(!!on);
    if (on) {
      if (!mdns) mdns = new MdnsAdvertiser({ instanceId: store.local().id, port: 47200, host: os.hostname(), ip: localIPv4() });
      else { mdns.opts.instanceId = store.local().id; mdns.opts.ip = localIPv4(); mdns.opts.host = os.hostname(); }
      mdns.start();
      // 1.0.16: active discovery too - query for phones' services and listen
      // for their announcements, so the Wi-Fi tab fills within seconds.
      if (!mdnsBrowser) mdnsBrowser = new MdnsBrowser({ selfId: store.local().id, onFound: d => send('nearby-found', d) });
      else mdnsBrowser.selfInstance = ('bplus-' + store.local().id).toLowerCase();
      mdnsBrowser.start();
    } else {
      if (mdns) mdns.stop();
      if (mdnsBrowser) mdnsBrowser.stop();
      ensureAdvertiser(); // stays advertised while a device is paired
    }
    return { ok: true };
  });
  ipcMain.handle('nearby-decide', (e, id, state) => {
    try { gate.decide(String(id || ''), String(state || ''), Date.now()); return { ok: true }; }
    catch (err) { return { ok: false, reason: err.message }; }
  });
  ipcMain.handle('pair-with-ip', async (e, ip) => {
    // PC initiates pair to a discovered device: needs that device to show its QR/token; v1 PC flow is phone-scans-PC.
    return { ok: false, reason: 'Show the code on this PC and scan it from the phone' };
  });
  // v2: every outbound text goes into the durable queue; the outbox worker
  // negotiates /sync and retries with the same stable wire/key.
  ipcMain.handle('send-text', (e, peerId, text) => {
    try {
      const msg = outbox.enqueue(peerId, String(text || '').trim());
      return { ok: true, queued: true, msg };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  });
  ipcMain.handle('remove-peer', async (e, peerId) => {
    const peer = store.peerById(peerId);
    if (!peer) { const mode = store.removePeer(peerId); return { ok: !!mode, mode, delivered: false }; }
    // unpair v1 initiator: sign a notice, unpair locally, try to tell the device
    const local = store.local();
    const epoch = peer.pairEpoch || UNPAIR.legacyEpoch(local.id, local.token, peer.id, peer.token);
    const key = UNPAIR.keyBytes(local.id, local.token, peer.id, peer.token);
    const event = UNPAIR.newEvent();
    const notice = UNPAIR.signNotice(key, local.id, peer.id, epoch, event);
    const mode = store.removePeer(peerId);
    store.saveTombstone(peerId, { token: peer.token, epoch, event, name: peer.name, ts: Date.now(), weInitiated: true, acked: false });
    let delivered = false;
    try {
      const ack = await UNPAIR.postJson(peer.ip, '/pairing/unpair', notice, 4000);
      if (UNPAIR.verifyAck(key, ack) && String(ack.from) === peer.id && String(ack.to) === local.id && ack.event === event) {
        store.markTombstoneAcked(peerId);
        delivered = true;
      }
    } catch (_) {} // offline: the hello fallback delivers the notice later
    return { ok: !!mode, mode, delivered };
  });
  ipcMain.handle('delete-device', (e, peerId) => ({ ok: store.deleteDevice(peerId) }));

  // ---- live host groups (Android LocalGroups parity) ----
  ipcMain.handle('groups-list', () => store.groupsAll());
  ipcMain.handle('group-thread', (e, gid) => (store.load().threads || {})['live_' + gid] || []);
  ipcMain.handle('group-create', (e, name) => { try { return { ok: true, group: groups.create(name) }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-invite', async (e, gid, peerId) => { try { await groups.invite(gid, peerId); return { ok: true }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-join', async (e, gid) => { try { await groups.join(gid); return { ok: true }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-send-text', async (e, gid, body) => { try { const msg = await groups.sendText(gid, body); return { ok: true, msg }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-send-file', async (e, gid, filePath) => { try { const msg = await groups.sendFile(gid, filePath); return { ok: true, msg }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  // 1.0.19: delete a group file for everyone (creator: any file; member: own
  // uploads), retry a failed own upload with the same id, creator deletes the
  // whole group, and a purely-local delete of a received copy.
  ipcMain.handle('group-delete-file', async (e, gid, id) => { try { return await groups.deleteFile(gid, String(id || '')); } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-retry-file', async (e, gid, id) => { try { return await groups.retryFile(gid, String(id || '')); } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-delete-group', async (e, gid) => { try { return await groups.deleteGroup(gid); } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  // 1.0.20: creator promotes/demotes member admins; a delegated admin on a
  // member device asks the host to delete the group.
  ipcMain.handle('group-set-admin', async (e, gid, memberId, on) => { try { return await groups.setAdmin(gid, String(memberId || ''), !!on); } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-request-delete-group', async (e, gid) => { try { return await groups.requestGroupDelete(gid); } catch (err) { return { ok: false, error: String(err.message || err) }; } });
  ipcMain.handle('group-delete-local-file', async (e, gid, id) => {
    try {
      const d = store.load();
      const t = (d.threads || {})['live_' + gid] || [];
      const i = t.findIndex(m => m && m.id === id && m.kind === 'file');
      if (i < 0) return { ok: true, already: true }; // already absent counts as done
      const m = t[i];
      if (m.path) {
        try { await shell.trashItem(m.path); }
        catch (err) { if (fs.existsSync(m.path)) return { ok: false, error: String(err.message || err) }; }
      }
      // 1.0.20: keep a "Local file deleted" row where the card was (matches Android).
      t[i] = { id: m.id, kind: 'file', deletedLocal: true, name: m.name, sender: m.sender, senderName: m.senderName, me: m.me, ts: Date.now() };
      store.save();
      return { ok: true };
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
  });
  ipcMain.handle('mark-read', (e, peerId, wires) => {
    if (!Array.isArray(wires)) return { ok: false };
    for (const w of wires.slice(0, 200)) store.markReceiptRead(peerId, String(w));
    return { ok: true };
  });
  ipcMain.handle('pick-files', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  const activeSends = new Map(); // transferId -> cancel fn, for the Cancel button
  ipcMain.handle('cancel-send', (e, peerId, transferId) => {
    const cancel = activeSends.get(String(transferId || ''));
    if (!cancel) return { ok: false };
    cancel();
    return { ok: true };
  });
  ipcMain.handle('send-files', async (e, peerId, paths, fresh) => {
    const peer = store.peerById(peerId);
    if (!peer) return { ok: false, reason: 'Device is not paired' };
    const results = [];
    const autoRetry = store.data.autoRetrySends !== false; // Settings toggle; default ON
    for (const p of paths) {
      const name = path.basename(p);
      let size = 0;
      try { size = fs.statSync(p).size; } catch (_) {}
      const id = crypto.randomBytes(6).toString('hex');
      // One job/wire/key triple per logical file, reused across every retry
      // (internal attempts AND the Retry button): the phone dedups a retry it
      // already delivered instead of double-saving, and a successful delivery
      // stays recallable. Forward passes fresh=true for a new pair (Android).
      const triple = store.sendTriple(peerId + ':' + p + ':' + size, !!fresh);
      const job = triple.job;
      send('file-progress', { id, peerId, name, sent: 0, total: size, path: p, attempt: 1 }); // row exists from the first moment
      const t0 = Date.now();
      const maxAttempts = autoRetry ? 3 : 1;
      let code = 0, err = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) {
          send('file-progress', { id, peerId, name, sent: 0, total: size, path: p, attempt, retrying: true });
          await new Promise(r => setTimeout(r, attempt === 2 ? 2000 : 5000)); // bounded backoff, same as Android: 3 attempts, 2s/5s
        }
        try {
          activeSends.set(id, null);
          code = await sendFile(peer, store.local().id, p, (sent, total) => send('file-progress', { id, peerId, name, sent, total, path: p, attempt }), job,
            req => activeSends.set(id, () => req.destroy(new Error('cancelled'))),
            { wire: triple.wire, key: triple.key, senderToken: store.local().token });
          err = null;
        } catch (e2) { code = 0; err = e2; }
        activeSends.delete(id);
        if (err && err.message === 'cancelled') break; // user cancel: never auto-retried
        if (code === 200) break;
        if (code >= 400 && code < 500) break; // refusal: never retry a deliberate no
      }
      const secs = Math.max(0.1, (Date.now() - t0) / 1000);
      if (code === 200) {
        const msg = { kind: 'file', dir: 'out', name, size, path: p, ts: Date.now(), wire: triple.wire, key: triple.key };
        store.addMessage(peerId, msg);
        results.push({ name, ok: true, msg });
        send('file-done', { id, peerId, name, ok: true, secs, mbps: Math.round(size / secs / 10485.76) / 100 });
      } else {
        const cancelled = !!(err && err.message === 'cancelled');
        const reason = cancelled ? tr('cancelled') : err ? tr('unreachable') : tr('refused') + code + ')';
        results.push({ name, ok: false, reason, path: p });
        send('file-done', { id, peerId, name, ok: false, reason, path: p, cancelled });
      }
    }
    return { ok: results.every(r => r.ok), results };
  });
  ipcMain.handle('open-path', (e, p) => shell.openPath(p));
  ipcMain.handle('save-file-as', async (e, srcPath, name) => {
    try {
      const r = await dialog.showSaveDialog(win, { defaultPath: name || path.basename(srcPath), title: tr('saveCopy') });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      fs.copyFileSync(srcPath, r.filePath);
      return { ok: true, dest: r.filePath };
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
  });
  ipcMain.handle('save-files-to-folder', async (e, files) => {
    try {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: tr('saveSelTo') });
      if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
      const dir = r.filePaths[0]; let n = 0, failed = 0;
      for (const f of files) {
        try { fs.copyFileSync(f.path, path.join(dir, path.basename(f.name || f.path))); n++; } catch (_) { failed++; }
      }
      return { ok: true, dest: dir, count: n, failed };
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
  });
  ipcMain.handle('delete-file-message', async (e, peerId, ts, name, filePath) => {
    // Dec 2026 review: only ever trash the path stored on that chat row, never
    // a path the UI sends. Row not found = nothing to delete.
    const row = ((store.data.threads || {})[peerId] || []).find(m => m.kind === 'file' && m.ts === ts && m.name === name);
    if (!row) return { ok: true, trashed: false, alreadyGone: false, removed: false };
    if (row.path) filePath = row.path;
    let trashed = false, alreadyGone = false, trashError = null;
    try { await shell.trashItem(filePath); trashed = true; }
    catch (err) { alreadyGone = !fs.existsSync(filePath); if (!alreadyGone) trashError = String(err.message || err); }
    if (trashError) return { ok: false, error: trashError };
    const th = (store.data.threads || {})[peerId] || [];
    const i = th.findIndex(m => m.kind === 'file' && m.ts === ts && m.name === name);
    if (i >= 0) { th.splice(i, 1); store.save(); }
    return { ok: true, trashed, alreadyGone, removed: i >= 0 };
  });
  // 1.0.23: direct-chat delete-for-everyone (Android RecallAction parity).
  // Only an exact status 'deleted' removes the sender row; unknown, refused
  // and transport errors mark it "not confirmed" and keep retry available.
  ipcMain.handle('recall-message', async (e, peerId, ts) => {
    const peer = store.peerById(peerId);
    if (!peer) return { ok: false, detail: 'Device is not paired' };
    const th = (store.data.threads || {})[peerId] || [];
    const m = th.find(x => x.ts === ts && x.dir === 'out');
    const HEX = /^[a-f0-9]{64}$/;
    if (!m || !HEX.test(m.wire || '') || !HEX.test(m.key || '')) return { ok: false, detail: 'receiver status=unknown' };
    try {
      const r = await recallRequest(peer, store.local().id, store.local().token, m.wire, m.key);
      if (r && r.status === 'deleted') {
        const i = th.indexOf(m);
        if (i >= 0) { th.splice(i, 1); store.save(); }
        return { ok: true };
      }
      m.recallFailed = true; store.save();
      return { ok: false, detail: 'receiver status=' + ((r && r.status) || 'missing') };
    } catch (err) {
      m.recallFailed = true; store.save();
      return { ok: false, detail: String(err.message || err) };
    }
  });
  // 1.0.24: chat options (Android ChatActions parity). Removing records never
  // removes disk files; a snapshot of the thread is kept for diagnostics.
  ipcMain.handle('clear-chat', (e, peerId, filesOnly) => {
    const th = (store.data.threads || {})[peerId] || [];
    const kept = filesOnly ? th.filter(m => m.kind !== 'file') : [];
    const removed = th.length - kept.length;
    store.data.chatActionSnapshots = store.data.chatActionSnapshots || {};
    store.data.chatActionSnapshots['lastChatActionSnapshot_' + peerId] = th;
    store.data.threads[peerId] = kept;
    store.save();
    return { ok: true, removed };
  });
  ipcMain.handle('first-missing-path', (e, paths) => {
    for (const p of paths || []) {
      const base = String(p).split(/[\\/]/).pop();
      try { if (!fs.existsSync(p)) return base; } catch (_) { return base; }
    }
    return null;
  });
  ipcMain.handle('show-in-folder', (e, p) => shell.showItemInFolder(p));
  ipcMain.handle('set-name', (e, name) => {
    const n = String(name || '').trim().slice(0, 60);
    if (!n) return { ok: false };
    if (!saveOption('name', n).ok) return { ok: false };
    return { ok: true, name: n };
  });

  // 1.0.4 profile: optional contact fields with per-field paired-only sharing
  ipcMain.handle('get-profile', () => {
    const d = store.load();
    return { name: d.name, email: d.profileEmail, phone: d.profilePhone, shareEmail: !!d.shareProfileEmail, sharePhone: !!d.shareProfilePhone, photo: d.photo, username: d.username };
  });
  ipcMain.handle('save-profile', (e, p) => {
    try { store.saveLocalProfile(p || {}); if (outbox) outbox.kick(); return { ok: true }; } catch (err) { return { ok: false, reason: err.message }; }
  });
  ipcMain.handle('pick-photo', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }] });
    if (r.canceled || !r.filePaths.length) return { ok: false };
    try {
      let img = nativeImage.createFromPath(r.filePaths[0]);
      if (img.isEmpty()) return { ok: false, reason: 'Unsupported photo' };
      const sz = img.getSize();
      const scale = Math.min(1, 256 / Math.max(sz.width, sz.height));
      if (scale < 1) img = img.resize({ width: Math.max(1, Math.round(sz.width * scale)), height: Math.max(1, Math.round(sz.height * scale)), quality: 'good' });
      let buf = img.toJPEG(75);
      if (buf.length > 29000) buf = img.resize({ width: 160, height: Math.max(1, Math.round(img.getSize().height * 160 / img.getSize().width)), quality: 'good' }).toJPEG(70);
      if (buf.length > 29000) return { ok: false, reason: 'Photo too large' };
      const b64 = buf.toString('base64');
      store.setPhoto(b64);
      if (outbox) outbox.kick(); // 1.0.14: push the new photo to paired peers now
      return { ok: true, photo: b64 };
    } catch (err) { return { ok: false, reason: err.message }; }
  });
  // Paired-device contact card: fresh authenticated fetch every time, never
  // cached (Android Net.contactProfile + ProfileCard parity).
  ipcMain.handle('fetch-contact-card', (e, peerId) => {
    const peer = store.peerById(peerId);
    if (!peer) return { ok: false, reason: 'not-paired' };
    const local = store.local();
    return new Promise(resolve => {
      const body = Buffer.from(JSON.stringify({ from: local.id, senderToken: local.token, targetToken: peer.token }), 'utf8');
      const req = http.request({ host: peer.ip, port: peer.port || 47200, path: '/profile-details', method: 'POST', timeout: 6000, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, res => {
        if (res.statusCode !== 200) { res.resume(); return resolve({ ok: false, reason: 'unavailable' }); }
        const chunks = []; let n = 0;
        res.on('data', c => { n += c.length; if (n > 2000) { req.destroy(); resolve({ ok: false, reason: 'unavailable' }); } else chunks.push(c); });
        res.on('end', () => {
          try {
            const r = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (String(r.id) !== peer.id) return resolve({ ok: false, reason: 'unavailable' });
            const email = String(r.email || ''), phone = String(r.phone || '');
            if (email.length > 254 || phone.length > 40) return resolve({ ok: false, reason: 'unavailable' });
            resolve({ ok: true, email, phone });
          } catch (err) { resolve({ ok: false, reason: 'unavailable' }); }
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'unavailable' }); });
      req.on('error', () => resolve({ ok: false, reason: 'unavailable' }));
      req.end(body);
    });
  });
  function saveOption(key, value) {
    const data = store.data;
    const hadValue = Object.prototype.hasOwnProperty.call(data, key);
    const previous = data[key];
    data[key] = value;
    try { store.save(); return { ok: true }; }
    catch (error) {
      if (hadValue) data[key] = previous; else delete data[key];
      console.warn('Could not save setting ' + key, error.message);
      return { ok: false };
    }
  }
  ipcMain.handle('set-autostart', (_e, on) => {
    if (!saveOption('autostart', !!on).ok) {
      let effective = null;
      try { effective = readWindowsAutostart()?.executableWillLaunchAtLogin ?? null; } catch (_) {}
      return { ok: false, effective };
    }
    return reconcileWindowsAutostart(!!on);
  });
  ipcMain.handle('get-autostart', () => {
    try { return readWindowsAutostart()?.executableWillLaunchAtLogin ?? null; } catch (_) { return null; }
  });
  // 1.0.21: start-with-Windows can launch straight into the tray.
  ipcMain.handle('set-start-hidden', (e, on) => saveOption('startHidden', !!on));
  ipcMain.handle('get-language', () => LANG());
  ipcMain.handle('get-language-setting', () => SET_LANG());
  ipcMain.handle('set-language', (e, l) => {
    if (!saveOption('language', (l === 'en' || l === 'ar') ? l : 'device').ok) return { ok: false };
    if (tray) try { tray.setContextMenu(trayMenu()); } catch (_) {}
    return { ok: true, language: LANG() };
  });
  ipcMain.handle('get-start-hidden', () => !(store && store.data.startHidden === false)); // 1.0.28: default ON
  // 1.0.22: developer mode shows diagnostic controls (default OFF).
  ipcMain.handle('set-dev-mode', (e, on) => saveOption('devMode', !!on));

  // ---- auto-update (GitHub releases; mirrors the Android ReleaseChoice rules)
  ipcMain.handle('get-include-test-versions', () => !!store.data.includeTestVersions);
  ipcMain.handle('set-include-test-versions', (e, on) => saveOption('includeTestVersions', !!on));
  ipcMain.handle('set-auto-retry', (e, on) => saveOption('autoRetrySends', !!on));
  // 1.0.11: cache a successful check for 5 minutes (the unauthenticated
  // GitHub API allows 60/hour per source IP, often shared on home/mobile
  // networks), and on a 403/429 fall back to the releases Atom feed for the
  // test-versions channel (the feed is not on the API bucket).
  let updCache = { at: 0, tests: null, result: null };
  const verifiedUpdate = createVerifiedUpdate();
  let downloadInProgress = false;
  // 1.0.53: a staged small update waiting for update-install (see trySmallUpdate).
  let smallPlan = null;
  function updLog(line) {
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'update.log'), new Date().toISOString() + ' ' + line + '\n'); } catch (_) {}
  }
  // 1.0.53: small updates. When the release also carries update-<ver>.json and
  // update-<ver>.bin, download only the changed blocks and files (a few MB instead
  // of the whole ~160 MB installer) and let the swap helper replace them once the
  // app has exited. Anything unexpected falls back to the full installer below, so
  // this can only make the update smaller, never break it.
  async function trySmallUpdate(info) {
    const urls = UPKG.smallUrls(info.asset.url, info.version);
    if (!urls) return null;
    const stagingDir = path.join(app.getPath('userData'), 'updates', 'small-' + info.version);
    send('update-progress', { stage: 'small' });
    const r = await UPKG.stage({
      manifestUrl: urls.manifestUrl,
      blobUrl: urls.blobUrl,
      installDir: path.dirname(process.execPath),
      exeName: path.basename(process.execPath),
      stagingDir,
      version: info.version,
      expectExeSha: info.sha,
      onProgress: (have, total) => send('update-progress', { stage: 'downloading', small: true, pct: total ? Math.min(100, Math.round(have * 100 / total)) : 0, have, total })
    });
    if (!r.ok) { updLog('small update not used for ' + info.version + ': ' + r.reason); return null; }
    smallPlan = r.plan;
    updLog('small update staged for ' + info.version + ': ' + r.plan.bytes + ' bytes, ' + r.plan.blocks + ' blocks, ' + r.plan.files.length + ' files');
    return { status: 'done', small: true, path: 'small:' + info.version, sha: info.sha, bytes: r.plan.bytes };
  }
  ipcMain.handle('update-check', async () => {
    const tests = !!store.data.includeTestVersions;
    if (updCache.result && updCache.tests === tests && Date.now() - updCache.at < 5 * 60 * 1000) return updCache.result;
    const finish = r => { if (r.status === 'available' || r.status === 'latest') updCache = { at: Date.now(), tests, result: r }; return r; };
    const pickFrom = rels => {
      const r = UPD.chooseRelease(rels, tests, VERSION);
      if (!r) return { status: 'latest' };
      let sha = '';
      try { sha = UPD.pinnedSha(r.notes); } catch (e) { return { status: 'error', error: 'release has no pinned Windows SHA-256' }; }
      try { UPD.assertHttps(r.asset.url); } catch (e) { return { status: 'error', error: 'asset URL is not HTTPS' }; }
      return { status: 'available', version: r.version, asset: r.asset, sha, _needsHead: true };
    };
    const rateMsg = e => {
      let when = '';
      if (e && e.rateReset) {
        const d = new Date(e.rateReset * 1000);
        when = ' Try again after ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.';
      } else when = ' Try again in a few minutes.';
      return { status: 'error', friendly: true, error: 'GitHub is limiting update checks right now.' + when };
    };
    try {
      const rels = await UPD.fetchJsonHttps('https://api.github.com/repos/' + UPD_REPO + '/releases?per_page=100');
      if (!rels) return { status: 'error', error: 'not found' };
      const r = pickFrom(rels);
      delete r._needsHead;
      return finish(r);
    } catch (e) {
      const limited = e && (e.httpStatus === 403 || e.httpStatus === 429);
      if (!limited || !tests) return finish(limited ? rateMsg(e) : { status: 'error', error: String(e.message || e) });
      try { // Atom-feed fallback, test channel only (the feed has no prerelease flag)
        const rels2 = await UPD.fetchAtomReleases(UPD_REPO);
        const r = pickFrom(rels2);
        if (r.status === 'available') {
          const ok = await UPD.headOkHttps(r.asset.url);
          if (!ok) return finish(rateMsg(e));
        }
        delete r._needsHead;
        return finish(r);
      } catch (e2) { return finish(rateMsg(e)); }
    }
  });
  ipcMain.handle('update-download', async (e, info) => {
    const trusted = updCache.result;
    if (downloadInProgress || !trusted || trusted.status !== 'available' || updCache.tests !== !!store.data.includeTestVersions ||
        info?.version !== trusted.version || info?.sha !== trusted.sha || !UPD.isInstallerName(info?.asset?.name, trusted.version) || info?.asset?.url !== trusted.asset.url) {
      return { status: 'error', error: 'Check for updates again before downloading' };
    }
    downloadInProgress = true;
    verifiedUpdate.clear();
    smallPlan = null;
    info = trusted;
    try {
      const small = await trySmallUpdate(info);
      if (small) return small;
      const dir = path.join(app.getPath('userData'), 'updates');
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, String(info.asset.name));
      const d = await DLD.downloadResumable({ url: info.asset.url, dest, expectedSize: info.asset.size, onProgress: (pct, have, x) => send('update-progress', { stage: 'downloading', pct, have, total: info.asset.size, bps: x && x.bps, elapsedMs: x && x.elapsedMs }) });
      if (!d.ok) return { status: 'error', error: d.error };
      send('update-progress', { stage: 'verifying' }); // 1.0.15: visible stage, not a silent pause
      const sha = await DLD.sha256File(d.path);
      if (sha !== String(info.sha || '').toLowerCase()) { try { fs.unlinkSync(d.path); } catch (_) {} return { status: 'error', error: 'SHA-256 mismatch (download discarded)' }; }
      verifiedUpdate.record(d.path, sha);
      return { status: 'done', path: d.path, sha };
    } catch (e) { return { status: 'error', error: String(e.message || e) }; }
    finally { downloadInProgress = false; }
  });
  ipcMain.handle('update-install', async (e, setupPath) => {
    try {
      if (downloadInProgress) return false;
      // 1.0.53: small update already staged. Start the swap helper, which waits for
      // this process to exit, replaces the exe and app.asar, and starts the app
      // again (putting everything back if it cannot).
      if (smallPlan && setupPath === 'small:' + smallPlan.version) {
        const plan = smallPlan;
        smallPlan = null;
        try {
          UPKG.runSwap(plan, { execPath: process.execPath, appDir: __dirname, helperDir: path.join(app.getPath('userData'), 'updates'), log: updLog });
        } catch (err) {
          updLog('small update helper did not start: ' + String((err && err.message) || err));
          return false;
        }
        setTimeout(() => app.quit(), 1500);
        return true;
      }
      const file = await verifiedUpdate.consume(setupPath);
      if (!file || downloadInProgress) return false;
      const c = cp.spawn(file, [], { detached: true, stdio: 'ignore' });
      // Dec 2026 review: a setup that fails to launch (antivirus, file gone)
      // used to look like success and the app quit. Wait for spawn or error.
      const launched = await new Promise(res => { c.once('spawn', () => res(true)); c.once('error', () => res(false)); setTimeout(() => res(false), 4000); });
      if (!launched) return false;
      c.unref();
      // 1.0.15: keep the "setup is opening" message on screen for a moment
      // before closing - Windows can take a while to check a big unsigned
      // setup file, and an instant quit read as a hang.
      setTimeout(() => app.quit(), 3500);
      return true;
    } catch (e) { return false; }
  });
  ipcMain.handle('update-open-page', () => shell.openExternal('https://github.com/' + UPD_REPO + '/releases'));
  // chat links: only http/https ever leave the app, in the external browser
  ipcMain.handle('open-url', (e, u) => {
    const s = String(u || '');
    // 1.0.30: About page mailto (address-only, no headers/body params).
    if (/^mailto:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s) && s.length <= 200) { shell.openExternal(s); return; }
    if (!/^https?:\/\//i.test(s) || s.length > 2000) return;
    shell.openExternal(s);
  });
  ipcMain.on('win-min', () => win.minimize());
  ipcMain.on('win-max', () => { win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on('win-close', () => win.close());

  createTray();
  createWindow();
  if (store.recovered) setTimeout(() => send('server-error', tr(store.recovered === 'backup' ? 'storeBackup' : 'storeFresh')), 4000);
  ensureShellIntegration();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// 1.0.21: one running copy. A second launch (e.g. Explorer Send to) hands its
// file paths to the first copy, which shows the device/group picker. 1.0.22:
// debounce - the context-menu verb launches one process PER selected file, so
// bursts merge into one picker instead of overwriting each other.
let pickerFlushTimer = null;
function queueSendPicker(paths) {
  pendingSendPaths.push(...paths);
  showMainWindow();
  clearTimeout(pickerFlushTimer);
  pickerFlushTimer = setTimeout(() => {
    if (win && pendingSendPaths.length) win.webContents.send('open-send-picker', pendingSendPaths.splice(0));
  }, 800);
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (e, argv) => {
    const files = fileArgs(argv);
    if (files.length) queueSendPicker(files);
    else showMainWindow();
  });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
