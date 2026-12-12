'use strict';
// 1.0.14: server side of the Nearby pairing gate, mirroring Android's
// NearbyGate (1.0.12 source) rule for rule: the gate only answers while the
// pair sheet is open, requests expire after 60s, one pending request per IP,
// one new request per IP per 30s, 32 live requests max, block list by peer id.
const crypto = require('crypto');

class NearbyGate {
  constructor() {
    this.requests = new Map(); // id -> {id, secret, ip, status, profile, expires}
    this.recent = new Map();   // ip -> last request ms
    this.blocked = new Set();  // peer ids
    this.visible = false;
  }
  setVisible(on) {
    this.visible = !!on;
    if (!on) this.requests.clear();
  }
  request(profile, ip, secret, now) {
    if (!this.visible) throw new Error('Nearby screen closed');
    const peer = String((profile && profile.id) || '');
    for (const [k, r] of this.requests) if (r.expires <= now) this.requests.delete(k);
    for (const [k, t] of this.recent) if (now - t > 60000) this.recent.delete(k);
    if (this.blocked.has(peer)) throw new Error('Request blocked');
    if (String(secret || '').length !== 32) throw new Error('Invalid request secret');
    for (const r of this.requests.values())
      if (r.ip === ip && r.expires > now && r.status === 'pending') throw new Error('Request already pending');
    const last = this.recent.get(ip);
    if (last != null && now - last < 30000) throw new Error('Please wait before sending another request');
    if (this.requests.size >= 32) {
      for (const [k, r] of this.requests) if (r.expires < now) this.requests.delete(k);
      if (this.requests.size >= 32) throw new Error('Too many requests');
    }
    const r = { id: crypto.randomUUID(), secret, profile, ip, status: 'pending', expires: now + 60000 };
    this.requests.set(r.id, r);
    this.recent.set(ip, now);
    return r;
  }
  get(id, secret, ip, now) {
    const r = this.requests.get(String(id || ''));
    if (!this.visible || !r || r.secret !== secret || r.ip !== ip || r.expires < now) throw new Error('Request expired or unavailable');
    return r;
  }
  cancel(id, secret, ip, now) {
    const r = this.get(id, secret, ip, now);
    if (r.status !== 'paired') r.status = 'cancelled';
  }
  decide(id, state, now) {
    if (!['accepted', 'declined', 'blocked'].includes(state)) throw new Error('Invalid decision');
    const r = this.requests.get(String(id || ''));
    if (!this.visible || !r || r.expires < now || r.status !== 'pending') throw new Error('Request unavailable');
    r.status = state;
    // 1.0.15 (Android parity): accept grants a fresh 60s for the phone's
    // status poll + confirm round trip; a late accept no longer expires mid-flow.
    if (state === 'accepted') r.expires = now + 60000;
    if (state === 'blocked') this.blocked.add(String((r.profile && r.profile.id) || ''));
  }
  block(id) { this.blocked.add(String(id || '')); }
}

// Minimal multicast-DNS responder: advertises _bplusshare._tcp while the pair
// sheet is open, so Android NSD can find this PC (PTR -> instance, SRV ->
// host:47200, A -> IPv4). TXT is not read by Android; IPv4 required.
const dgram = require('dgram');
const os = require('os');

function encName(name) {
  const parts = name.split('.').filter(Boolean);
  const out = [];
  for (const p of parts) { out.push(Buffer.from([p.length]), Buffer.from(p, 'utf8')); }
  out.push(Buffer.from([0]));
  return Buffer.concat(out);
}
function encRR(name, type, cls, ttl, rdata) {
  const h = Buffer.alloc(10);
  h.writeUInt16BE(type, 0); h.writeUInt16BE(cls, 2); h.writeUInt32BE(ttl, 4); h.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encName(name), h, rdata]);
}
function parseQName(buf, off) {
  const labels = [];
  let i = off, guard = 0;
  while (i < buf.length && guard++ < 128) {
    const len = buf[i];
    if (len === 0) { i++; break; }
    if ((len & 0xc0) === 0xc0) { i += 2; break; } // compression pointer: stop (queries rarely use it)
    labels.push(buf.slice(i + 1, i + 1 + len).toString('utf8'));
    i += 1 + len;
  }
  return { name: labels.join('.').toLowerCase(), next: i };
}

// Full name decoder for ANSWER parsing (mDNS compression pointers).
function decodeName(buf, off) {
  const labels = [];
  let i = off, next = 0, jumped = false, guard = 0;
  while (i < buf.length && guard++ < 128) {
    const len = buf[i];
    if (len === 0) { i++; if (!jumped) next = i; break; }
    if ((len & 0xc0) === 0xc0) {
      const ptr = ((len & 0x3f) << 8) | buf[i + 1];
      if (!jumped) next = i + 2;
      i = ptr; jumped = true; continue;
    }
    labels.push(buf.slice(i + 1, i + 1 + len).toString('utf8'));
    i += 1 + len;
  }
  return { name: labels.join('.').toLowerCase(), next: next || i };
}

// 1.0.16: mDNS browser - phones register Bplus-<id> with the system responder,
// which announces and answers queries while their Find-nearby screen is open.
// We query on start and every 3s and listen for answers, so the Wi-Fi tab
// sees a phone within seconds instead of waiting for the IP sweep.
class MdnsBrowser {
  constructor(opts) {
    this.service = '_bplusshare._tcp.local';
    this.selfInstance = ('bplus-' + (opts.selfId || '')).toLowerCase();
    this.onFound = opts.onFound || (() => {});
    this.seen = new Map(); // ip -> instance
    this.sock = null; this.timers = [];
  }
  queryPacket() {
    return Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), encName(this.service), Buffer.from([0,12,0,1])]);
  }
  sendQuery() {
    const sock = this.sock; if (!sock) return;
    const q = this.queryPacket();
    const ifs = (this.ifaces && this.ifaces.length) ? this.ifaces : [null];
    for (const a of ifs) {
      try { if (a) sock.setMulticastInterface(a); } catch (e) {}
      sock.send(q, 5353, '224.0.0.251', () => {});
    }
  }
  parse(buf, ip) {
    try {
      const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6);
      let off = 12;
      for (let q = 0; q < qd; q++) { const r = decodeName(buf, off); off = r.next + 4; }
      let found = null;
      for (let k = 0; k < an; k++) {
        const r = decodeName(buf, off); off = r.next;
        const type = buf.readUInt16BE(off), rdlen = buf.readUInt16BE(off + 8);
        const rdata = off + 10;
        if (type === 12 && r.name === this.service) {
          const inst = decodeName(buf, rdata).name;
          if (inst.startsWith('bplus-') && inst !== this.selfInstance) found = inst.split('.')[0];
        }
        if ((type === 33 || type === 16) && r.name.startsWith('bplus-') && r.name.endsWith('._bplusshare._tcp.local') && !r.name.startsWith(this.selfInstance)) found = found || r.name.split('.')[0];
        off = rdata + rdlen;
      }
      if (found && this.seen.get(ip) !== found) {
        this.seen.set(ip, found);
        this.onFound({ ip, instance: found });
      }
    } catch (e) { /* malformed */ }
  }
  start() {
    if (this.sock) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock = sock;
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => this.parse(msg, rinfo.address));
    sock.bind(5353, () => {
      this.ifaces = [];
      try {
        for (const addrs of Object.values(os.networkInterfaces()))
          for (const a of addrs || [])
            if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
              this.ifaces.push(a.address);
              try { sock.addMembership('224.0.0.251', a.address); } catch (e) {}
            }
      } catch (e) {}
      try { sock.addMembership('224.0.0.251'); } catch (e) {}
      this.sendQuery();
      const t = setInterval(() => this.sendQuery(), 3000);
      if (t.unref) t.unref();
      this.timers = [t];
    });
  }
  stop() {
    for (const t of this.timers || []) clearInterval(t);
    this.timers = []; this.seen.clear();
    const s = this.sock; this.sock = null;
    if (s) { try { s.close(); } catch (e) {} }
  }
}

class MdnsAdvertiser {
  constructor(opts) {
    this.service = '_bplusshare._tcp.local';
    this.opts = opts; // { instanceId, port, host, ip }
    this.sock = null;
  }
  names() {
    const host = (this.opts.host || 'pc').toLowerCase().replace(/[^a-z0-9-]/g, '-');
    return {
      instance: 'Bplus-' + this.opts.instanceId + '.' + this.service,
      host: host + '.local'
    };
  }
  answers() {
    const { instance, host } = this.names();
    const srv = Buffer.alloc(6);
    srv.writeUInt16BE(0, 0); srv.writeUInt16BE(0, 2); srv.writeUInt16BE(this.opts.port, 4);
    const ip = this.opts.ip.split('.').map(Number);
    return [
      encRR(this.service, 12, 1, 120, encName(instance)),              // PTR
      encRR(instance, 33, 0x8001, 120, Buffer.concat([srv, encName(host)])), // SRV (cache-flush)
      encRR(instance, 16, 0x8001, 120, Buffer.from([0])),              // TXT (empty, cache-flush)
      encRR(host, 1, 0x8001, 120, Buffer.from(ip))                     // A (cache-flush)
    ];
  }
  response() {
    const answers = this.answers();
    const h = Buffer.alloc(12);
    h.writeUInt16BE(0, 0);          // id
    h.writeUInt16BE(0x8400, 2);     // QR + authoritative
    h.writeUInt16BE(0, 4);          // qd
    h.writeUInt16BE(answers.length, 6); // an
    return Buffer.concat([h, ...answers]);
  }
  wants(buf) {
    // any question touching our service, instance or host name
    try {
      const qd = buf.readUInt16BE(4);
      let off = 12;
      const { host, instance } = this.names();
      const us = [this.service, instance.toLowerCase(), host];
      for (let q = 0; q < qd; q++) {
        const { name, next } = parseQName(buf, off);
        off = next + 4;
        if (us.includes(String(name).toLowerCase())) return true;
      }
    } catch (e) { /* malformed */ }
    return false;
  }
  start() {
    if (this.sock) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock = sock;
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => {
      if (!this.wants(msg)) return;
      this.sendAll(this.response());
    });
    sock.bind(5353, () => {
      // 1.0.15: join the group on EVERY IPv4 interface (multi-adapter PCs used
      // the default route only) and answer per interface.
      this.ifaces = [];
      try {
        for (const addrs of Object.values(os.networkInterfaces()))
          for (const a of addrs || [])
            if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
              this.ifaces.push(a.address);
              try { sock.addMembership('224.0.0.251', a.address); } catch (e) {}
            }
      } catch (e) {}
      try { sock.addMembership('224.0.0.251'); } catch (e) {}
      try { sock.setMulticastTTL(255); } catch (e) {}
      // unsolicited announcement so open Nearby screens see us at once
      // Announce on a cadence while the sheet is open, not just at start:
      // 3 quick bursts so an already-open Find-nearby screen sees us at once,
      // then a heartbeat so a screen that opens later (or an NSD daemon with
      // a backed-off query timer) still discovers us within a few seconds.
      const resp = this.response();
      let n = 0;
      const t = setInterval(() => {
        if (!this.sock) return clearInterval(t);
        n++;
        this.sendAll(this.response());
      }, 1000);
      if (t.unref) t.unref();
      const hb = setInterval(() => {
        if (!this.sock || n < 3) return; // heartbeat starts after the bursts
        this.sendAll(this.response());
      }, 5000); // heartbeat cadence: worst-case discovery ~5s
      if (hb.unref) hb.unref();
      this.timers = [t, hb];
    });
  }
  sendAll(resp) {
    const sock = this.sock; if (!sock) return;
    const ifs = (this.ifaces && this.ifaces.length) ? this.ifaces : [null];
    for (const a of ifs) {
      try { if (a) sock.setMulticastInterface(a); } catch (e) {}
      sock.send(resp, 5353, '224.0.0.251', () => {});
    }
  }
  stop() {
    for (const t of this.timers || []) clearInterval(t);
    this.timers = [];
    const s = this.sock;
    this.sock = null;
    if (s) { try { s.close(); } catch (e) {} }
  }
}

module.exports = { NearbyGate, MdnsAdvertiser, MdnsBrowser, encName, parseQName, decodeName };
