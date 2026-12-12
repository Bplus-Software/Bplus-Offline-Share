'use strict';
// Launch smoke: every module main.js loads at boot imports and exposes its entry points.
const assert = require('assert'), path = require('path');
const S = p => require(path.join('..', 'src', p));
const NG = S('nearbyGate');
for (const k of ['NearbyGate', 'MdnsBrowser', 'MdnsAdvertiser']) assert.strictEqual(typeof NG[k], 'function', k);
assert.ok(new NG.MdnsAdvertiser({ instanceId: 'x', port: 47200, host: 'h', ip: '192.168.1.2' }).response().length > 12);
const SV = S('syncV2'); for (const k of ['handleSync', 'syncCall', 'verifyPeerAddress', 'Outbox']) assert.strictEqual(typeof SV[k], 'function', k);
assert.strictEqual(typeof S('protocolServer').createProtocolServer, 'function');
const St = S('store'); const proto = (St.Store || St).prototype;
for (const k of ['load', 'save', 'local', 'peerById', 'listedPeers', 'updatePeerIp', 'addPeer', 'removePeer']) assert.strictEqual(typeof proto[k], 'function', k);
for (const m of ['groups', 'download', 'loginCleanup', 'nearby', 'updates', 'unpair']) { const x = S(m); assert.ok(x && (typeof x === 'function' || Object.keys(x).length)); }
console.log('launch smoke: every boot module imports and exposes its entry points');
