'use strict';
// 1.0.28: stale boot-launch cleanup. Basem's scenario: "Start with Windows"
// OFF in Settings, yet the app launched at every boot - a Run value under an
// older identity still pointed at the install dir, invisible to the toggle.
const assert = require('assert');
const { staleRunValues, shortcutTargetsInstall } = require('../src/loginCleanup');

const DIR = 'C:\\Users\\basem\\AppData\\Local\\Programs\\Bplus Software\\B+ Offline Share';

const REG_OUT = [
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  // the stale entry from an older identity - the one that kept booting the app
  '    bplus-share    REG_SZ    C:\\Users\\basem\\AppData\\Local\\Programs\\Bplus Software\\B+ Offline Share\\bplus-share.exe --hidden',
  // the managed entry (autostart ON case): cleanup removes it too, main re-adds
  '    com.bplus.share    REG_SZ    "C:\\Users\\basem\\AppData\\Local\\Programs\\Bplus Software\\B+ Offline Share\\bplus-share.exe" --hidden',
  // a name with spaces, same dir
  '    B+ Offline Share    REG_SZ    "C:\\Users\\basem\\AppData\\Local\\Programs\\Bplus Software\\B+ Offline Share\\bplus-share.exe"',
  // foreign entries that must survive untouched
  '    OneDrive    REG_SZ    "C:\\Users\\basem\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
  '    SecurityHealth    REG_EXPAND_SZ    %windir%\\system32\\SecurityHealthSystray.exe',
  // different casing in the path still matches
  '    OLDTRAY    REG_SZ    c:\\users\\basem\\appdata\\local\\programs\\bplus software\\b+ offline share\\bplus-share.exe',
  ''
].join('\r\n');

const stale = staleRunValues(REG_OUT, DIR);
assert.deepStrictEqual(stale.sort(), ['B+ Offline Share', 'OLDTRAY', 'bplus-share', 'com.bplus.share'].sort(),
  'every value pointing into the install dir is removed, foreign entries survive');
assert.ok(!stale.includes('OneDrive') && !stale.includes('SecurityHealth'), 'foreign entries untouched');

// nothing matches a different install dir
assert.deepStrictEqual(staleRunValues(REG_OUT, 'D:\\Other\\Place'), [], 'no dir, no deletions');
// empty/undefined inputs never throw and never delete
assert.deepStrictEqual(staleRunValues('', DIR), []);
assert.deepStrictEqual(staleRunValues(null, DIR), []);
assert.deepStrictEqual(staleRunValues(REG_OUT, ''), []);

// Startup-folder shortcut targets
assert.strictEqual(shortcutTargetsInstall(DIR + '\\bplus-share.exe', DIR), true);
assert.strictEqual(shortcutTargetsInstall('"C:\\Users\\basem\\AppData\\Local\\Programs\\Bplus Software\\B+ Offline Share\\bplus-share.exe"', DIR), true);
assert.strictEqual(shortcutTargetsInstall('C:\\Users\\basem\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe', DIR), false);
assert.strictEqual(shortcutTargetsInstall('', DIR), false);
assert.strictEqual(shortcutTargetsInstall(DIR + '\\bplus-share.exe', ''), false);

console.log('login-cleanup suite: all vectors green');

const { legacyShortcutOwned } = require('../src/loginCleanup');
const local = 'C:\\Users\\Fixture\\AppData\\Local';
const appExe = local + '\\Programs\\Bplus Software\\B+ Offline Share\\bplus-share.exe';
const oldExe = local + '\\Programs\\bplus-share\\bplus-share.exe';
assert.equal(legacyShortcutOwned(oldExe, local, appExe), true);
assert.equal(legacyShortcutOwned(appExe.toUpperCase(), local, appExe), true);
assert.equal(legacyShortcutOwned(appExe.replace('bplus-share.exe', 'mybplus-share.exe'), local, appExe), false);
assert.equal(legacyShortcutOwned('C:\\Other\\bplus-share.exe', local, appExe), false);
assert.equal(legacyShortcutOwned(undefined, local, appExe), false);
assert.deepStrictEqual(staleRunValues([
  '    owned    REG_SZ    "' + oldExe + '" --hidden',
  '    similar    REG_SZ    "' + oldExe.replace('bplus-share.exe', 'mybplus-share.exe') + '"',
  '    foreign    REG_SZ    "C:\\Other\\bplus-share.exe" "' + appExe + '"'
].join('\r\n'), DIR, local), ['owned']);
console.log('shortcut/Run ownership fixtures: all vectors green');
