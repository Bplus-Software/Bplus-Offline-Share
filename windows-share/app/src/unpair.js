'use strict';
// Unpair protocol v1 (capability: pairing-unpair-v1), byte-exact contract
// shared with Android 1.0.17. Canonical form: UTF-8, LF-joined, no trailing LF.
// mac = lowercase hex of HMAC-SHA256(keyBytes, canonical lines).
const crypto = require('crypto');

const HEX64 = /^[a-f0-9]{64}$/;
const lf = lines => lines.join('\n');
const newEvent = () => crypto.randomBytes(32).toString('hex');

// Ids sorted ASCII lexicographic (NOT lowercased); each id's token follows it.
function sortedPair(idA, tokenA, idB, tokenB) {
  return String(idA) < String(idB)
    ? [String(idA), String(tokenA), String(idB), String(tokenB)]
    : [String(idB), String(tokenB), String(idA), String(tokenA)];
}
function keyBytes(idA, tokenA, idB, tokenB) {
  const [lo, loTok, hi, hiTok] = sortedPair(idA, tokenA, idB, tokenB);
  return crypto.createHash('sha256').update(lf(['bplus-pair-key-v1', lo, loTok, hi, hiTok]), 'utf8').digest();
}
function legacyEpoch(idA, tokenA, idB, tokenB) {
  const [lo, loTok, hi, hiTok] = sortedPair(idA, tokenA, idB, tokenB);
  return crypto.createHash('sha256').update(lf(['bplus-pair-epoch-v1', lo, loTok, hi, hiTok]), 'utf8').digest('hex');
}
function nearbyEpoch(requestId, requestSecret) {
  return crypto.createHash('sha256').update(lf(['bplus-pair-epoch-v1', String(requestId), String(requestSecret)]), 'utf8').digest('hex');
}
function macHex(key, prefix, from, to, epoch, event) {
  return crypto.createHmac('sha256', key).update(lf([prefix, String(from), String(to), String(epoch), String(event)]), 'utf8').digest('hex');
}
function macEq(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8'), bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function signNotice(key, from, to, epoch, event) {
  return { v: 1, from: String(from), to: String(to), epoch, event, mac: macHex(key, 'bplus-unpair-v1', from, to, epoch, event) };
}
function signAck(key, from, to, epoch, event) {
  return { v: 1, from: String(from), to: String(to), epoch, event, status: 'unpaired', mac: macHex(key, 'bplus-unpair-ack-v1', from, to, epoch, event) };
}
function validShape(o) {
  return o && typeof o === 'object' && o.v === 1 && typeof o.from === 'string' && typeof o.to === 'string' &&
    HEX64.test(String(o.epoch)) && HEX64.test(String(o.event)) && HEX64.test(String(o.mac));
}
function verifyNotice(key, n) {
  return validShape(n) && macEq(n.mac, macHex(key, 'bplus-unpair-v1', n.from, n.to, n.epoch, n.event));
}
function verifyAck(key, a) {
  return validShape(a) && a.status === 'unpaired' && macEq(a.mac, macHex(key, 'bplus-unpair-ack-v1', a.from, a.to, a.epoch, a.event));
}
// POST a JSON body to a peer's dedicated unpair endpoint (LAN only, plain HTTP like the rest of v1)
function postJson(ip, route, obj, timeoutMs, port) {
  const http = require('http');
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({ host: ip, port: port || 47200, path: route, method: 'POST', timeout: timeoutMs || 5000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'Connection': 'close' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
module.exports = { keyBytes, legacyEpoch, nearbyEpoch, signNotice, signAck, verifyNotice, verifyAck, newEvent, HEX64, postJson };
