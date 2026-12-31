'use strict';
// 1.0.51 (Basem): with Wi-Fi and Ethernet both up (or a hotspot next to a
// router), the old code advertised whichever interface Windows listed first,
// so a paired phone on the other network was given an address it could not
// reach. A paired device's own address now decides the interface; the old
// order stays as the fallback, unchanged.

function inSubnet(n, ip) {
  try {
    const a = String(n.address || '').split('.').map(Number);
    const m = String(n.netmask || '255.255.255.0').split('.').map(Number);
    const t = String(ip || '').split('.').map(Number);
    if (a.length !== 4 || m.length !== 4 || t.length !== 4) return false;
    for (let i = 0; i < 4; i++) {
      if (!(a[i] >= 0 && a[i] <= 255 && m[i] >= 0 && m[i] <= 255 && t[i] >= 0 && t[i] <= 255)) return false;
      if ((a[i] & m[i]) !== (t[i] & m[i])) return false;
    }
    return true;
  } catch (e) { return false; }
}

function pickLanIp(nets, peerIps) {
  const table = nets || {};
  const wanted = (Array.isArray(peerIps) ? peerIps : [])
    .map(ip => String(ip || ''))
    .filter(ip => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ip.startsWith('127.'));
  if (wanted.length) {
    for (const name of Object.keys(table)) {
      for (const n of table[name] || []) {
        if (!n || n.family !== 'IPv4' || n.internal) continue;
        if (wanted.some(ip => inSubnet(n, ip))) return n.address;
      }
    }
  }
  let fallback = null;
  for (const name of Object.keys(table)) {
    for (const n of table[name] || []) {
      if (!n || n.family !== 'IPv4' || n.internal) continue;
      const a = n.address;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) return a;
      if (!fallback && !a.startsWith('169.254.')) fallback = a;
    }
  }
  return fallback || '127.0.0.1';
}

module.exports = { pickLanIp, inSubnet };
