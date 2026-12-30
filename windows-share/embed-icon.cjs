const fs = require('node:fs');
const r = require('resedit');
const target = 'dist/win-unpacked/bplus-share.exe';
const VERSION = require('./app/package.json').version;
const exe = r.NtExecutable.from(fs.readFileSync(target));
const res = r.NtExecutableResource.from(exe);
const ico = r.Data.IconFile.from(fs.readFileSync('build/icon.ico'));
const group = res.entries.find(e => e.type === 14);
if (!group || ico.icons.length !== 5) throw Error('Missing required packaged icon frames or EXE icon group');
r.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, ico.icons.map(i=>i.data));

// 1.0.44 (Basem): Task Manager names a process by the exe's FileDescription, so an
// untouched Electron build shows "Electron" instead of the program. Write the
// version info resource so every surface reads B+ Offline Share.
const vis = r.Resource.VersionInfo.fromEntries(res.entries);
if (!vis.length) throw Error('Missing version info resource');
const vi = vis[0];
const lang = { lang: 1033, codepage: 1200 };
const strings = {
  CompanyName: 'Bplus Software',
  FileDescription: 'B+ Offline Share',
  InternalName: 'bplus-share',
  LegalCopyright: 'Copyright (c) 2026 Bplus Software',
  OriginalFilename: 'bplus-share.exe',
  ProductName: 'B+ Offline Share',
};
for (const [k, v] of Object.entries(strings)) vi.setStringValue(lang, k, v, true);
vi.setFileVersion(VERSION + '.0');
vi.setProductVersion(VERSION + '.0');
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(target, Buffer.from(exe.generate()));

const unpacked = r.NtExecutableResource.from(r.NtExecutable.from(fs.readFileSync(target)));
const frames = r.Resource.IconGroupEntry.fromEntries(unpacked.entries)[0].getIconItemsFromEntries(unpacked.entries);
if (frames.map(f => f.width || 256).sort((a,b)=>a-b).join(',') !== '16,24,32,48,256') throw Error('Incorrect EXE icon frames');
const back = r.Resource.VersionInfo.fromEntries(unpacked.entries)[0];
const got = back.getStringValues({ lang: 1033, codepage: 1200 }) || {};
if (got.FileDescription !== 'B+ Offline Share' || got.ProductName !== 'B+ Offline Share') throw Error('Version info not written: ' + JSON.stringify(got));
console.log('exe metadata:', JSON.stringify({ FileDescription: got.FileDescription, ProductName: got.ProductName, CompanyName: got.CompanyName, FileVersion: got.FileVersion, ProductVersion: got.ProductVersion, OriginalFilename: got.OriginalFilename }));
