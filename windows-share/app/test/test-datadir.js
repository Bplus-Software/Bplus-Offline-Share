'use strict';
// The data folder must stay %APPDATA%\bplus-share, and a store that 1.0.44/1.0.45
// wrote into %APPDATA%\B+ Offline Share must be taken back before it is read.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { resolveDataDir, STORE } = require('../src/datadir');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-datadir-'));
const legacy = path.join(root, 'bplus-share');
const moved = path.join(root, 'B+ Offline Share');
const store = (dir, id) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, STORE), JSON.stringify({ id, token: 't-' + id })); };
const read = dir => JSON.parse(fs.readFileSync(path.join(dir, STORE), 'utf8')).id;

// 1. only the old folder: it is used as is
store(legacy, 'pc-old');
let r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(r.recovered, false); assert.equal(read(legacy), 'pc-old');

// 2. only the new folder (what 1.0.44/1.0.45 left): taken back, not replaced
fs.rmSync(legacy, { recursive: true, force: true });
store(moved, 'pc-moved');
r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(r.recovered, true); assert.equal(read(legacy), 'pc-moved');

// 3. both present: the original folder wins and is never overwritten
fs.writeFileSync(path.join(legacy, STORE), JSON.stringify({ id: 'pc-old', token: 't' }));
r = resolveDataDir(root);
assert.equal(r.recovered, false); assert.equal(read(legacy), 'pc-old');

// 4. nothing at all: the original folder is the one that will be created
fs.rmSync(legacy, { recursive: true, force: true }); fs.rmSync(moved, { recursive: true, force: true });
r = resolveDataDir(root);
assert.equal(r.dir, legacy); assert.equal(fs.existsSync(legacy), false);

// 5. a read-only failure must not throw
const failing = { existsSync: () => true, mkdirSync: () => { throw new Error('denied'); }, copyFileSync: () => { throw new Error('denied'); } };
r = resolveDataDir('/nonexistent-root-for-test', failing);
assert.equal(r.dir, path.join('/nonexistent-root-for-test', 'bplus-share'));

fs.rmSync(root, { recursive: true, force: true });
console.log('data folder suite: old folder kept, moved store recovered, nothing overwritten');
