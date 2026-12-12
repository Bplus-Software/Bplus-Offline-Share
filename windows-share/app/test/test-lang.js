'use strict';
// 1.0.28/1.0.29: English UI option + 'device' default. app.en.js must carry
// zero Arabic outside the allowed lines, expose the same function surface as
// app.js, and both renderers must offer the 3-option language selector.
const fs = require('fs');
const assert = require('assert');
const ar = fs.readFileSync(__dirname + '/../renderer/app.js', 'utf8');
const en = fs.readFileSync(__dirname + '/../renderer/app.en.js', 'utf8');
const html = fs.readFileSync(__dirname + '/../renderer/index.html', 'utf8');

// Arabic is allowed only on the language pill (العربية) and the dev name line
const arLines = en.split('\n').filter(l => /[؀-ۿ]/.test(l));
assert.ok(arLines.length === 2 && arLines.every(l => l.includes('lang-ar') || l.includes('Developed by')),
  'app.en.js Arabic only in the language pill and dev name: ' + arLines);
assert.ok(/[؀-ۿ]/.test(ar), 'app.js is the Arabic source');
for (const f of ['setLanguage', 'setTheme', 'showView', 'selectPeer', 'openPair', 'deviceInfo', 'renderList']) {
  assert.ok(ar.includes('function ' + f), 'ar has ' + f);
  assert.ok(en.includes('function ' + f), 'en has ' + f);
}
assert.ok(html.includes("app' + (L === 'en' ? '.en' : '') + '.js"), 'index.html picks renderer by language');
assert.ok(html.includes("document.documentElement.dir = L === 'en' ? 'ltr' : 'rtl'"), 'dir follows language');
assert.ok(ar.includes("setLanguage('en')") && en.includes("setLanguage('ar')"), 'selector cross-links both ways');
assert.ok(ar.includes('location.reload()') && en.includes('location.reload()'), 'language switch reloads');
// 1.0.29: device-language option in both renderers + identical setLanguage
assert.ok(ar.includes('id="lang-device"') && en.includes('id="lang-device"'), 'device pill in both renderers');
assert.ok(ar.includes("setLanguage('device')") && en.includes("setLanguage('device')"), 'device option wired in both');
const sl = s => s.split('setLanguage(l)')[1].split('location.reload();')[0];
assert.ok(sl(ar).trim() === sl(en).trim(), 'setLanguage identical across renderers');
const main = fs.readFileSync(__dirname + '/../main.js', 'utf8');
assert.ok(main.includes('SET_LANG') && main.includes("getLocale()"), 'main resolves device language');
assert.ok(main.includes("ipcMain.handle('get-language-setting'"), 'setting IPC exposed');
assert.ok(fs.readFileSync(__dirname + '/../preload.js', 'utf8').includes('getLanguageSetting'), 'preload exposes setting');
const htmlDev = html.includes("|| 'device'") && html.includes('navigator.language');
assert.ok(htmlDev, 'boot loader resolves device language');
const css = fs.readFileSync(__dirname + '/../renderer/style.css', 'utf8');
assert.ok(css.includes('[dir="rtl"]'), 'RTL overrides present');
assert.ok(/\.ric,.*cursor:pointer/.test(css), 'pointer cursor on clickable controls');
assert.ok(css.includes('[dir="rtl"] .emoji-pop{left:auto;right:76px}'), 'emoji pop mirrored only in RTL');
// Dec 2026: the "My apps" list was removed from About; GitHub org button stays.
for (const f of [ar, en]) {
  assert.ok(!f.includes('abt-sec') && !f.includes('abt-app'), 'my-apps list removed');
  for (const r of ['Bplus-media-player', 'Bplus-windows-tweaks', 'Bplus-Cad-Tools', 'Bplus-Offline-Share']) assert.ok(!f.includes('github.com/Bplus-Software/' + r), 'no row link ' + r);
  for (const u of ['mailto:basem.sadoun@gmail.com', 'https://www.facebook.com/share/1Dc1WUNHUF/', 'https://youtube.com/@basem.sadoun', "openUrl('https://github.com/Bplus-Software')"]) assert.ok(f.includes(u), 'keeps ' + u);
  assert.ok(!f.includes('ko-fi'), 'no donation button');
}
assert.ok(ar.includes('رحم الله والدي وغفر له (حلمي سعدون)'), 'prayer ar');
assert.ok(en.includes('May God have mercy and forgiveness on my father (Helmi Saadoun)'), 'prayer en');
assert.ok(main.includes('^mailto:'), 'mailto allowed narrowly in open-url');
console.log('language suite: all vectors green');
