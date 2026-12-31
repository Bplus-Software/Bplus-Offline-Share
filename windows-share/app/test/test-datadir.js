'use strict';
// The data folder must stay %APPDATA%\bplus-share, and the store 1.0.44/1.0.45
// actually used in the new folder must come back with it - the newest one wins,
// and nothing is thrown away.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { resolveDataDir, STORE } = require('../src/datadir');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-datadir-'));
const legacy = path.join(root, 'bplus-share');
const moved = path.join(root, 'B+ Offline Share');
const put = (dir, id, at) => {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, STORE);
  fs.writeFileSync(f, JSON.stringify({ id, token: 't-' + id }));
  const d = new Date(at);
  fs.utimesSync(f, d, d);
};
const id = dir => JSON.parse(fs.readFileSync(path.join(dir, STORE), 'utf8')).id;

// 1. only the old folder: used as is
put(legacy, 'pc-old', Date.now() - 60000);
let r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(r.recovered, false); assert.equal(id(legacy), 'pc-old');

// 2. only the new folder (what 1.0.44/1.0.45 left): taken back
fs.rmSync(legacy, { recursive: true, force: true });
put(moved, 'pc-moved', Date.now());
r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(r.recovered, true); assert.equal(id(legacy), 'pc-moved');

// 3. both present, the new one is newer (he paired again there): it wins, old kept
put(legacy, 'pc-old', Date.now() - 120000);
put(moved, 'pc-repaired', Date.now());
r = resolveDataDir(root);
assert.equal(r.recovered, true); assert.equal(id(legacy), 'pc-repaired');
assert.ok(fs.readdirSync(legacy).some(n => n.startsWith(STORE + '.before-1.0.52-')), 'old store kept beside the new one');

// 3b. both present, the new file is newer but empty of pairings, the old one has one:
//     the paired identity wins, because 1.0.44 started empty
put(legacy, 'pc-paired', Date.now() - 600000);
fs.writeFileSync(path.join(legacy, STORE), JSON.stringify({ id: 'pc-paired', token: 't', peers: { 'phone-1': { id: 'phone-1', token: 'x', ip: '1.2.3.4' } } }));
fs.writeFileSync(path.join(moved, STORE), JSON.stringify({ id: 'pc-empty', token: 't', peers: {} }));
let now = new Date(); fs.utimesSync(path.join(moved, STORE), now, now);
r = resolveDataDir(root);
assert.equal(r.recovered, false); assert.equal(id(legacy), 'pc-paired');

// 3c. the state 1.0.47 left behind on his PC: the live store is the empty one
//     and the pairing survives only in the "before-1.0.47" copy beside it.
fs.rmSync(legacy, { recursive: true, force: true }); fs.rmSync(moved, { recursive: true, force: true });
fs.mkdirSync(legacy, { recursive: true });
const live = path.join(legacy, STORE);
fs.writeFileSync(live, JSON.stringify({ id: 'pc-empty', token: 't', peers: {} }));
const backup = path.join(legacy, STORE + '.before-1.0.47-1700000000000');
fs.writeFileSync(backup, JSON.stringify({ id: 'pc-paired', token: 't', peers: { 'phone-1': { id: 'phone-1', token: 'x', ip: '1.2.3.4' } } }));
const old = new Date(Date.now() - 86400000); fs.utimesSync(backup, old, old);
r = resolveDataDir(root);
assert.equal(r.recovered, true);
assert.equal(id(legacy), 'pc-paired', 'the paired copy comes back');
assert.ok(fs.readdirSync(legacy).some(n => n.startsWith(STORE + '.before-1.0.52-')), 'the empty live store is kept, not deleted');

// 3d. and if he paired again on the newer empty store, that newer pairing wins
fs.writeFileSync(live, JSON.stringify({ id: 'pc-newpair', token: 't', peers: { 'phone-2': { id: 'phone-2', token: 'y', ip: '5.6.7.8' } } }));
now = new Date(); fs.utimesSync(live, now, now);
r = resolveDataDir(root);
assert.equal(id(legacy), 'pc-newpair');

// 4. both present, the old one is newer: it is untouched
for (const n of fs.readdirSync(legacy)) if (n.includes('.before-')) fs.rmSync(path.join(legacy, n));
put(legacy, 'pc-current', Date.now());
put(moved, 'pc-stale', Date.now() - 120000);
r = resolveDataDir(root);
assert.equal(r.recovered, false); assert.equal(id(legacy), 'pc-current');

// 5. nothing at all: the original folder is the one that will be created
fs.rmSync(legacy, { recursive: true, force: true }); fs.rmSync(moved, { recursive: true, force: true });
r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(fs.existsSync(legacy), false);

// 6. a read-only failure must not throw
const failing = { existsSync: () => true, statSync: () => ({ mtimeMs: Date.now() }), mkdirSync: () => { throw new Error('denied'); }, copyFileSync: () => { throw new Error('denied'); } };
r = resolveDataDir('/nonexistent-root-for-test', failing);
assert.equal(r.dir, path.join('/nonexistent-root-for-test', 'bplus-share'));

fs.rmSync(root, { recursive: true, force: true });
console.log('data folder suite: original folder kept, newest store wins, nothing thrown away');
