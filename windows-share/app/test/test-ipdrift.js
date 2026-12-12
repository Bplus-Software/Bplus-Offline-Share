'use strict';
// 1.0.32: authenticated IP drift. A paired peer whose network changed must be
// adopted at its new source address once the pair token checks out - and must
// NOT be adopted when the token is wrong.
const assert = require('assert');
const { handleSync } = require('../src/syncV2');

function mkStore() {
  const data = {
    local: { id: 'pc-id', name: 'PC', token: 'L'.repeat(64) },
    peers: { 'phone-id': { id: 'phone-id', name: 'Phone', token: 'T'.repeat(64), ip: '192.168.1.50', pairedAt: 1, photo: '', username: '', device: '' } },
    unpaired: {}, tombstones: {}
  };
  return {
    data,
    local() { return data.local; },
    peerById(id) { return data.peers[id] || null; },
    tombstone() { return null; },
    updatePeerIp(id, ip) { const p = data.peers[id]; if (!p) return false; p.ip = String(ip); return true; },
    profile() { return { id: 'pc-id', name: 'PC' }; },
    helloProfile() { return { id: 'pc-id', name: 'PC' }; },
    receipt() { return null; },
    receiveAtomic() {}
  };
}
const body = (tok, op) => ({ v: 2, op, from: 'phone-id', senderToken: tok, targetToken: 'L'.repeat(64) });

// drift: right token, new IP -> accepted and adopted
let st = mkStore();
let r = handleSync(st, body('T'.repeat(64), 'hello'), '10.0.0.7');
assert.strictEqual(r.code, 200, 'drift hello accepted');
assert.strictEqual(st.data.peers['phone-id'].ip, '10.0.0.7', 'stored IP adopted');

// no drift: wrong token from a new IP -> denied, address untouched
st = mkStore();
r = handleSync(st, body('X'.repeat(64), 'hello'), '10.0.0.7');
assert.strictEqual(r.code, 403, 'wrong token denied');
assert.strictEqual(st.data.peers['phone-id'].ip, '192.168.1.50', 'IP NOT adopted on bad token');

// same IP, right token: unchanged behavior
st = mkStore();
r = handleSync(st, body('T'.repeat(64), 'hello'), '192.168.1.50');
assert.strictEqual(r.code, 200, 'same-IP hello still accepted');
assert.strictEqual(st.data.peers['phone-id'].ip, '192.168.1.50');

// wrong targetToken still denied before any drift
st = mkStore();
const b = body('T'.repeat(64), 'hello'); b.targetToken = 'Z'.repeat(64);
r = handleSync(st, b, '10.0.0.7');
assert.strictEqual(r.code, 403, 'bad targetToken denied');
assert.strictEqual(st.data.peers['phone-id'].ip, '192.168.1.50');

console.log('ip-drift suite: all vectors green');
