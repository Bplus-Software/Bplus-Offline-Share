// Wi-Fi discovery and pairing handshake, mirroring the Android Nearby module.
// Pure functions; HTTP is injectable for tests.
const http = require('http');
const crypto = require('crypto');
// Mutable via exports so tests can point the module at a mock gate's port.
const DEFAULT_PORT = 47200;

function postJson(ip, path, obj, timeoutMs, httpModule) {
  const impl = httpModule || http;
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(obj || {}));
    const req = impl.request(
      { host: ip, port: module.exports.PORT, path, method: 'POST', timeout: timeoutMs || 3000, headers: { 'Content-Type': 'application/json' } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let data = {};
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (ignored) {}
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
          else reject(new Error(data.error || ('HTTP ' + res.statusCode)));
        });
      }
    );
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end(body);
  });
}

function getPing(ip, timeoutMs, httpModule) {
  const impl = httpModule || http;
  return new Promise((resolve) => {
    const req = impl.request({ host: ip, port: module.exports.PORT, path: '/ping', method: 'GET', timeout: timeoutMs || 300 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          resolve(j && j.reachable ? j : null); // identity optional: phones answer anonymously
        } catch (e) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

// Sweep every given /24 prefix (e.g. ['192.168.1', '10.0.0']) for hosts answering /ping.
// Returns [{ip, id?, name?}] - id/name present only when the host volunteers them (PCs do, phones do not).
async function sweep(prefixes, selfIps, timeoutMs, httpModule, limit) {
  const self = new Set(selfIps || []);
  const ips = [];
  for (const p of prefixes) for (let i = 1; i < 255; i++) ips.push(p + '.' + i);
  const found = [];
  const conc = limit || 50;
  let idx = 0;
  async function worker() {
    while (idx < ips.length) {
      const ip = ips[idx++];
      if (self.has(ip)) continue;
      const j = await getPing(ip, timeoutMs, httpModule);
      if (j) found.push(j.id && j.name ? { ip, id: j.id, name: j.name } : { ip });
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return found;
}

// Android Profile.clean caps, applied to profiles we RECEIVE.
function cleanProfile(p) {
  if (!p || typeof p !== 'object') throw new Error('bad profile');
  const id = String(p.id || '');
  const name = String(p.name || '');
  const username = String(p.username || '');
  const device = String(p.device || '').slice(0, 80);
  const photo = String(p.photo || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('bad profile id');
  if (name.length > 80 || username.length > 40 || photo.length > 40000) throw new Error('profile too large');
  if (photo && !photo.startsWith('/9j/')) throw new Error('bad profile photo');
  return { id, name, username, device, photo };
}

function randomSecret() { return crypto.randomBytes(16).toString('hex'); } // 32 chars, Android gate requirement

function profile(ip, timeoutMs, httpModule) {
  return postJson(ip, '/nearby/profile', {}, timeoutMs, httpModule).then((j) => cleanProfile(j));
}
function request(ip, ourProfile, secret, timeoutMs, httpModule) {
  return postJson(ip, '/nearby/request', { profile: ourProfile, secret }, timeoutMs, httpModule);
}
function status(ip, requestId, secret, timeoutMs, httpModule) {
  return postJson(ip, '/nearby/status', { request: requestId, secret }, timeoutMs, httpModule);
}
function confirm(ip, requestId, secret, token, pairEpoch, timeoutMs, httpModule) {
  // 1.0.25 re-pair: the fresh derived epoch goes in the confirm body (Android
  // Nearby.handle verifies it against request+secret and stores it).
  const body = { request: requestId, secret, token };
  if (pairEpoch) body.pairEpoch = pairEpoch;
  return postJson(ip, '/nearby/confirm', body, timeoutMs, httpModule);
}
function cancel(ip, requestId, secret, timeoutMs, httpModule) {
  return postJson(ip, '/nearby/cancel', { request: requestId, secret }, timeoutMs, httpModule);
}

module.exports = { PORT: DEFAULT_PORT, postJson, sweep, cleanProfile, randomSecret, profile, request, status, confirm, cancel };
