'use strict';
const win = require('node:path').win32;
const known = ['Programs\\Bplus Software\\B+ Offline Share', 'Programs\\B+ Offline Share', 'Programs\\bplus-share'];
function clean(s) { return typeof s === 'string' ? s.trim().replace(/^"(.*)"$/, '$1').toLowerCase() : ''; }
function legacyShortcutOwned(target, localAppData, currentExe) {
  const t = clean(target), local = clean(localAppData);
  if (!t) return false;
  return (!!currentExe && t === clean(currentExe) && win.basename(t) === 'bplus-share.exe') ||
    (!!local && known.some(d => clean(win.join(local, d, 'bplus-share.exe')) === t));
}
function shortcutTargetsInstall(target, installDir) {
  return !!installDir && clean(target) === clean(win.join(installDir, 'bplus-share.exe'));
}
function staleRunValues(text, installDir, localAppData) {
  if (!installDir) return [];
  const exe = win.join(installDir, 'bplus-share.exe');
  return String(text || '').split(/\r?\n/).flatMap(line => {
    const m = line.match(/^ {4}(.+?) {4}REG_SZ {4}(.+?)\s*$/);
    if (!m) return [];
    const command = m[2].trim();
    const target = command.startsWith('"') ? command.match(/^"([^"\r\n]+)"(?:\s|$)/)?.[1] : command.match(/^([^"\r\n]+?\.exe)(?:\s|$)/i)?.[1];
    return legacyShortcutOwned(target, localAppData, exe) ? [m[1]] : [];
  });
}
module.exports = { staleRunValues, shortcutTargetsInstall, legacyShortcutOwned };
