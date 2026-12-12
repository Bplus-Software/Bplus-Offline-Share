'use strict';
// Dec 2026 review fixes: store corruption never silently wipes data.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const Store = require('../src/store');
const S = Store.Store || Store;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bst-'));
let st = new S(dir); st.load();
const id = st.data.id; st.data.threads['p1'] = [{ kind: 'text', dir: 'in', text: 'hello', ts: 1 }]; st.save(); st.save();
assert.ok(fs.existsSync(path.join(dir, 'bplus-store.json.bak')), '.bak written');
assert.strictEqual(st.recovered, null);
// corrupt main file -> restored from .bak, corrupt copy kept
fs.writeFileSync(path.join(dir, 'bplus-store.json'), '{"id": "pc-x", trunc');
st = new S(dir); st.load();
assert.strictEqual(st.recovered, 'backup'); assert.strictEqual(st.data.id, id, 'identity preserved');
assert.strictEqual(st.data.threads.p1[0].text, 'hello', 'chat preserved');
assert.ok(fs.readdirSync(dir).some(f => f.startsWith('bplus-store.corrupt-')), 'corrupt copy kept');
// both corrupt -> fresh, flagged, corrupt copy kept
fs.writeFileSync(path.join(dir, 'bplus-store.json'), 'garbage'); fs.writeFileSync(path.join(dir, 'bplus-store.json.bak'), 'garbage');
st = new S(dir); st.load();
assert.strictEqual(st.recovered, 'fresh'); assert.notStrictEqual(st.data.id, id);
// first run (no file) is not flagged
const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bst-')); const s2 = new S(d2); s2.load(); assert.strictEqual(s2.recovered, null);
// save failure is loud: rename onto a directory fails after retries and throws
const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'bst-')); const s3 = new S(d3); s3.load();
fs.rmSync(path.join(d3, 'bplus-store.json')); fs.mkdirSync(path.join(d3, 'bplus-store.json'));
assert.throws(() => s3.save(), 'failed save throws');
assert.ok(fs.readFileSync(path.join(d3, 'bplus-errors.log'), 'utf8').includes('store save failed'), 'failure logged');
console.log('store safety suite: all vectors green');
