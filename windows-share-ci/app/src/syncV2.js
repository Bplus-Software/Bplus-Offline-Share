'use strict';
// B+ Offline Share LAN sync v2: additive extension over protocol v1.
// Mirrors the Android 1.0.1 implementation (LanSync + Outbox) so both apps
// inter-operate: durable text queue, receipts (delivered/read), and profile
// (rename) propagation. Trusted same-LAN HTTP only; no tokens in logs.
const http = require('http');
const crypto = require('crypto');

const MAX_SYNC_BODY = 48000;
const CAPS = ['durable-text', 'receipts', 'profile', 'pairing-unpair-v1'];
const HEX64 = /^[a-f0-9]{64}$/;
const newId64 = () => crypto.randomBytes(32).toString('hex');
const UNPAIR = require('./unpair');

// ---------- server side ----------
// Returns {code, obj}; every failure is 403, mirroring Android's catch-all.
function handleSync(store, body, remoteIp, onMessage) {
  const deny = () => ({ code: 403, obj: { error: 'denied' } });
  try {
    if (!body || typeof body !== 'object' || body.v !== 2) return deny();
    const op = String(body.op || '');
    const op0 = b => String((b && b.op) || '');
    const local = store.local();
    if (body.targetToken !== local.token) return deny();
    const from = String(body.from || '');
    const peer = store.peerById(from);
    if (!peer) {
      // unpair v1 fallback: a device we tombstoned still hellos us - tell it,
      // matching old from/senderToken/targetToken only (its IP may have changed)
      const t = store.tombstone(from);
      if (t && t.weInitiated && !t.acked && body.senderToken === t.token && op0(body) === 'hello') {
        const key = UNPAIR.keyBytes(local.id, local.token, from, t.token);
        return { code: 200, obj: { v: 2, unpair: UNPAIR.signNotice(key, local.id, from, t.epoch, t.event) } };
      }
      return deny();
    }
    if (!body.senderToken || body.senderToken !== peer.token) return deny();
    // 1.0.32: authenticated IP drift. The pair token is the identity proof;
    // after a network change the peer arrives from a new address - adopt it.
    if (peer.ip !== remoteIp) { store.updatePeerIp(from, remoteIp); peer.ip = remoteIp; }
    const base = () => ({ v: 2, profile: store.profile(), capabilities: CAPS.slice() });

    if (op === 'hello') {
      // 1.0.14 (Android LanSync parity): hello profiles carry the raw base64
      // photo + photoHash both ways; adopt the sender's hello profile here.
      if (body.profile && typeof body.profile === 'object' && body.profile.id === from) store.adoptPeerProfile(from, body.profile);
      return { code: 200, obj: Object.assign(base(), { profile: store.helloProfile() }) };
    }

    if (op === 'send') {
      const wire = String(body.wire || ''), key = String(body.key || ''), text = String(body.text || '');
      // JS .length counts UTF-16 units, same as Java String.length()
      if (!HEX64.test(wire) || !HEX64.test(key) || !text || text.length > 8000) return deny();
      const existing = store.receipt(from, wire);
      if (existing) {
        if (existing.key !== key) return deny(); // same wire, different key: reject
        const status = existing.status === 'deleted' ? 'deleted' : existing.read ? 'read' : 'delivered';
        return { code: 200, obj: Object.assign(base(), { wire, status }) };
      }
      const msg = { mid: crypto.randomBytes(8).toString('hex'), kind: 'text', dir: 'in', text, ts: Date.now(), wire, state: 'received' };
      const receipt = { key, kind: 'text', status: 'received', read: false };
      store.receiveAtomic(from, wire, msg, receipt); // persisted before ACK
      if (onMessage) onMessage(from, msg);
      return { code: 200, obj: Object.assign(base(), { wire, status: 'delivered' }) };
    }

    if (op === 'status') {
      const items = Array.isArray(body.items) ? body.items : null;
      if (!items || items.length > 100) return deny();
      const out = [];
      for (const it of items) {
        const wire = String((it || {}).wire || ''), key = String((it || {}).key || '');
        if (!HEX64.test(wire) || !HEX64.test(key)) return deny();
        const r = store.receipt(from, wire);
        if (!r) { out.push({ wire, status: 'unknown' }); continue; }
        if (r.key !== key) return deny(); // wrong receipt key rejects the request
        out.push({ wire, status: r.status === 'deleted' ? 'deleted' : r.read ? 'read' : 'delivered' });
      }
      return { code: 200, obj: Object.assign(base(), { items: out }) };
    }

    return deny();
  } catch (e) {
    return deny();
  }
}

// ---------- client side ----------
function syncCall(peer, local, body, helloProfile) {
  return new Promise((resolve, reject) => {
    // hello bodies carry our full profile (photo + photoHash), like Android
    const extra = { v: 2, from: local.id, senderToken: local.token, targetToken: peer.token };
    if (helloProfile) extra.profile = helloProfile;
    const payload = Buffer.from(JSON.stringify(Object.assign({}, body, extra)), 'utf8');
    const req = http.request({
      host: peer.ip, port: peer.port || 47200, path: '/sync', method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Connection': 'close' },
      timeout: 4000
    }, res => {
      const chunks = [];
      let n = 0;
      let failed = false;
      res.on('data', c => {
        n += c.length;
        if (n > MAX_SYNC_BODY && !failed) { failed = true; req.destroy(); reject(new Error('Sync response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        if (failed) return;
        if (res.statusCode !== 200) return reject(new Error('Sync HTTP ' + res.statusCode));
        let reply;
        try { reply = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return reject(new Error('Bad sync reply')); }
        // verify the responder is the device we paired with before adopting anything
        if (reply.v !== 2 || (!reply.unpair && (!reply.profile || reply.profile.id !== peer.id))) return reject(new Error('Wrong sync peer')); // unpair notices carry no profile; the caller verifies the signature
        resolve(reply);
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Sync timeout')));
    req.end(payload);
  });
}

// ---------- outgoing text queue ----------
// One worker, per-peer bounded backoff, durable queued state, resume after
// restart (queue lives in the store). Mirrors Android's Outbox sweep.
class Outbox {
  constructor(opts) {
    this.store = opts.store;
    this.onStatus = opts.onStatus || (() => {});       // (peerId, wire, status)
    this.onPeerUpdate = opts.onPeerUpdate || (() => {}); // ({id, presence}) presence: online|offline|denied|legacy
    this.onUnpaired = opts.onUnpaired || (() => {});     // (peerId) a verified notice removed this pairing
    this.timer = null;
    this.due = {};       // peerId -> next attempt timestamp
    this.failures = {};  // peerId -> consecutive failure count (capped)
    this.presence = {};  // peerId -> last reported presence
    this.running = false;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.sweep().catch(() => {}); }, 5000);
    if (this.timer.unref) this.timer.unref();
    setImmediate(() => { this.sweep().catch(() => {}); });
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  kick(peerId) {
    if (peerId) delete this.due[peerId];
    this.sweep().catch(() => {});
  }

  enqueue(peerId, text) {
    const peer = this.store.peerById(peerId);
    if (!peer) throw new Error('Device is not paired');
    if (!text || text.length > 8000) throw new Error('Message is empty or too long');
    // stable wire/key generated and durably stored before the first network attempt
    const msg = { mid: crypto.randomBytes(8).toString('hex'), wire: newId64(), key: newId64(), kind: 'text', dir: 'out', text, ts: Date.now(), status: 'queued' };
    this.store.addMessage(peerId, msg);
    this.kick(peerId);
    return msg;
  }

  static pending(m) {
    return m.dir === 'out' && m.kind === 'text' && HEX64.test(m.wire || '') && HEX64.test(m.key || '') &&
      ['queued', 'sending', 'failed'].includes(m.status);
  }

  reportPresence(id, presence) {
    if (this.presence[id] !== presence) {
      this.presence[id] = presence;
      this.onPeerUpdate({ id, presence });
    }
  }
  adopt(peerId, profile) {
    if (profile && this.store.adoptPeerProfile(peerId, profile)) this.onPeerUpdate({ id: peerId, presence: this.presence[peerId] || 'online', renamed: true });
  }
  setStatus(peerId, wire, status) {
    if (this.store.updateMessageByWire(peerId, wire, status)) this.onStatus(peerId, wire, status);
  }

  async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      const peers = Object.values(this.store.load().peers);
      for (const p of peers) await this.sweepPeer(p).catch(() => {});
    } finally {
      this.running = false;
    }
  }

  async sweepPeer(p) {
    if (Date.now() < (this.due[p.id] || 0)) return;
    const local = this.store.local();
    try {
      const hello = await syncCall(p, local, { op: 'hello' }, this.store.helloProfile());
      if (hello && hello.unpair) { // unpair v1: they unpaired us while we were away
        const n = hello.unpair;
        const epoch = p.pairEpoch || UNPAIR.legacyEpoch(local.id, local.token, p.id, p.token);
        const key = UNPAIR.keyBytes(local.id, local.token, p.id, p.token);
        if (String(n.to) === local.id && String(n.from) === p.id && String(n.epoch) === epoch && UNPAIR.verifyNotice(key, n)) {
          this.store.removePeer(p.id);
          this.store.saveTombstone(p.id, { token: p.token, epoch, event: String(n.event), name: p.name, ts: Date.now(), weInitiated: false, acked: false });
          const ack = UNPAIR.signAck(key, local.id, p.id, epoch, String(n.event));
          UNPAIR.postJson(p.ip, '/pairing/unpair-ack', ack, 4000, p.port).catch(() => {}); // best effort; tombstones keep it idempotent
          if (this.onUnpaired) this.onUnpaired(p.id);
        }
        return;
      }
      this.reportPresence(p.id, 'online');
      this.adopt(p.id, hello.profile);
      const caps = hello.capabilities || [];
      if (!caps.includes('durable-text')) { const e = new Error('Peer upgrade required'); e.legacy = true; throw e; }

      // flush queued texts in thread order, same stable wire/key on every retry
      const thread = (this.store.load().threads[p.id]) || [];
      for (const m of thread) {
        if (!Outbox.pending(m)) continue;
        const live = this.store.peerById(p.id);
        if (!live) break; // unpaired mid-flush
        const cur = ((this.store.load().threads[p.id]) || []).find(q => q.wire === m.wire);
        if (!cur || !Outbox.pending(cur)) continue; // canceled or already settled
        this.store.updateMessageByWire(p.id, m.wire, 'queued');
        const reply = await syncCall(live, local, { op: 'send', wire: m.wire, key: m.key, text: m.text });
        this.adopt(p.id, reply.profile);
        if (reply.wire !== m.wire) throw new Error('Wrong acknowledgement');
        const st = String(reply.status || '');
        if (st === 'delivered' || st === 'read') this.setStatus(p.id, m.wire, st);
        else if (st === 'deleted') this.setStatus(p.id, m.wire, 'delivered'); // stops retry, does not imply read
        else throw new Error('Invalid acknowledgement');
      }

      // read-receipt poll: newest 100 outbound texts still in sent/delivered
      const live = this.store.peerById(p.id);
      if (live) {
        const th = (this.store.load().threads[p.id]) || [];
        const items = [];
        for (let i = th.length - 1; i >= 0 && items.length < 100; i--) {
          const m = th[i];
          if (m.dir === 'out' && m.kind === 'text' && ['sent', 'delivered'].includes(m.status) && HEX64.test(m.wire || '') && HEX64.test(m.key || '')) {
            items.push({ wire: m.wire, key: m.key });
          }
        }
        if (items.length) {
          const reply = await syncCall(live, local, { op: 'status', items });
          this.adopt(p.id, reply.profile);
          for (const r of (reply.items || [])) {
            if (r.status === 'delivered' || r.status === 'read') this.setStatus(p.id, r.wire, r.status);
          }
        }
      }

      delete this.failures[p.id];
      this.due[p.id] = Date.now() + 10000; // per-peer rhythm after success
    } catch (e) {
      if (e.legacy || e.message === 'Sync HTTP 404') this.reportPresence(p.id, 'legacy');
      else if (e.message === 'Sync HTTP 403') this.reportPresence(p.id, 'denied');
      else this.reportPresence(p.id, 'offline');
      const n = Math.min(5, (this.failures[p.id] || 0) + 1);
      this.failures[p.id] = n;
      this.due[p.id] = Date.now() + Math.min(60000, 2000 * Math.pow(2, n));
    }
  }
}

// 1.0.32: probe a peer's candidate new address with an authenticated hello.
// syncCall rejects unless the responder proves it holds the pair (profile.id),
// so a true answer is safe to adopt; used by mDNS rediscovery.
function verifyPeerAddress(peer, local) {
  return syncCall(peer, local, { op: 'hello' }, null).then(r => !!(r && r.v === 2)).catch(() => false);
}

module.exports = { handleSync, syncCall, verifyPeerAddress, Outbox, CAPS, MAX_SYNC_BODY, HEX64 };
