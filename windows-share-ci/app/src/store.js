'use strict';
// Local persistent store for B+ Share (Windows): identity, pairing token,
// paired peers, chat/file threads, and v2 sync receipts. JSON files only;
// no secrets in logs.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'bplus-store.json');
    this.data = null;
  }
  load() {
    if (this.data) return this.data;
    // Dec 2026 review: an unreadable store used to be replaced silently by a
    // fresh identity. Now: try the last good copy (.bak); if the main file
    // existed but is unreadable, keep it as bplus-store.corrupt-<ts>.json.
    this.recovered = null;
    const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
    this.data = readJson(this.file);
    if (!this.data || !this.data.id || !this.data.token) {
      const existed = fs.existsSync(this.file);
      if (existed) { try { fs.copyFileSync(this.file, path.join(this.dir, 'bplus-store.corrupt-' + Date.now() + '.json')); } catch (e) {} }
      const bak = readJson(this.file + '.bak');
      if (bak && bak.id && bak.token) { this.data = bak; this.recovered = 'backup'; }
      else { this.data = null; if (existed) this.recovered = 'fresh'; }
    }
    if (!this.data || !this.data.id || !this.data.token) {
      this.data = {
        id: 'pc-' + crypto.randomBytes(5).toString('hex'),
        name: os.hostname() || 'This PC', // default = the PC's own hostname, editable in Settings
        token: crypto.randomBytes(12).toString('hex'), // local bearer token, 24 hex chars
        username: 'user_' + crypto.randomBytes(5).toString('hex').slice(0, 9),
        peers: {},      // id -> {id, name, token, ip, pairedAt, username?, device?}
        threads: {},    // peerId -> [{kind:'text'|'file', dir:'in'|'out', text?, name?, size?, path?, ts, mid?, wire?, key?, status?}]
        receipts: {},   // 'peerId:wire' -> {key, kind, status, read} for inbound v2 texts
        batches: {}     // batchId -> {name, files:[{name,size,path}], createdAt} (outgoing offers we host)
      };
      this.save();
    }
    // backfill fields added after 1.0.0
    let dirty = false;
    if (!this.data.username) { this.data.username = 'user_' + crypto.randomBytes(5).toString('hex').slice(0, 9); dirty = true; }
    if (!this.data.receipts) { this.data.receipts = {}; dirty = true; }
    if (!this.data.unpaired) { this.data.unpaired = {}; dirty = true; }
    if (!this.data.tombstones) { this.data.tombstones = {}; dirty = true; } // unpair v1: old token+epoch kept privately, never recognized
    if (!this.data.liveGroups) { this.data.liveGroups = []; dirty = true; } // live host groups (Android LocalGroups parity)
    // 1.0.4 profile: optional contact fields, per-field paired-only sharing (default OFF)
    if (this.data.profileEmail === undefined) { this.data.profileEmail = ''; dirty = true; }
    if (this.data.profilePhone === undefined) { this.data.profilePhone = ''; dirty = true; }
    if (this.data.shareProfileEmail === undefined) { this.data.shareProfileEmail = false; dirty = true; }
    if (this.data.shareProfilePhone === undefined) { this.data.shareProfilePhone = false; dirty = true; }
    if (this.data.photo === undefined) { this.data.photo = ''; dirty = true; }
    // updater: test channel (pre-releases) on by default, mirroring Android
    if (this.data.includeTestVersions === undefined) { this.data.includeTestVersions = true; dirty = true; }
    if (dirty) this.save();
    return this.data;
  }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    // keep the previous good file as .bak (best effort)
    try { if (fs.existsSync(this.file) && fs.statSync(this.file).size > 2) fs.copyFileSync(this.file, this.file + '.bak'); } catch (e) {}
    // Windows antivirus/indexers can lock the target for a moment: retry the
    // rename, and log + rethrow if it still fails (never a silent success).
    let lastErr = null;
    for (let i = 0; i < 6; i++) {
      try { fs.renameSync(tmp, this.file); return; }
      catch (e) { lastErr = e; try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120); } catch (x) {} }
    }
    try { fs.appendFileSync(path.join(this.dir, 'bplus-errors.log'), new Date().toISOString() + ' store save failed: ' + String(lastErr && lastErr.message) + '\n'); } catch (e) {}
    throw lastErr;
  }
  local() { const d = this.load(); return { id: d.id, name: d.name, token: d.token }; }
  profile() {
    // v2 sync profile: never includes token or photo (photo rides on hello only)
    const d = this.load();
    return { id: d.id, name: d.name, username: d.username, device: os.hostname() || d.name };
  }
  // 1.0.14 avatar wire shape (Android PhotoSync parity): hello profiles carry
  // the raw base64 JPEG photo plus photoHash = sha256 hex of the photo string.
  photoHash() {
    const d = this.load();
    return crypto.createHash('sha256').update(String(d.photo || ''), 'utf8').digest('hex');
  }
  helloProfile() {
    const p = this.localProfile();
    p.photoHash = this.photoHash();
    return p;
  }
  groupsAll() { return this.load().liveGroups || []; }
  groupGet(id) { return this.groupsAll().find(g => g && g.id === id) || null; }
  groupPut(g) {
    const d = this.load();
    d.liveGroups = d.liveGroups || [];
    const i = d.liveGroups.findIndex(x => x && x.id === g.id);
    if (i >= 0) d.liveGroups[i] = g; else d.liveGroups.push(g);
    this.save();
  }
  tombstone(id) { return (this.load().tombstones || {})[String(id || '')] || null; }
  saveTombstone(id, t) { const d = this.load(); d.tombstones = d.tombstones || {}; d.tombstones[String(id)] = t; this.save(); }
  clearTombstone(id) { const d = this.load(); if (d.tombstones && d.tombstones[String(id)]) { delete d.tombstones[String(id)]; this.save(); } }
  markTombstoneAcked(id) { const d = this.load(); const t = d.tombstones && d.tombstones[String(id)]; if (t && !t.acked) { t.acked = true; this.save(); } }
  recvJob(fromId, job) {
    const j = (this.data.recvJobs || {})[String(fromId || '') + ':' + job];
    return j || null;
  }
  saveRecvJob(fromId, job, info) {
    this.data.recvJobs = this.data.recvJobs || {};
    this.data.recvJobs[String(fromId || '') + ':' + job] = info;
    const keys = Object.keys(this.data.recvJobs);
    if (keys.length > 200) { // keep the newest 200 completed jobs
      keys.sort((a, b) => (this.data.recvJobs[a].ts || 0) - (this.data.recvJobs[b].ts || 0));
      for (const k of keys.slice(0, keys.length - 200)) delete this.data.recvJobs[k];
    }
    this.save();
  }
  peerByToken(tok) {
    const d = this.load();
    for (const k of Object.keys(d.peers)) if (d.peers[k].token === tok) return d.peers[k];
    return null;
  }
  peerById(id) { return this.load().peers[id] || null; }
  // 1.0.32: authenticated IP drift - adopt a verified peer's current address
  // after a network change (identity already proven by the pair token).
  updatePeerIp(id, ip) {
    const d = this.load(); const p = d.peers[id];
    if (!p) return false;
    p.ip = String(ip); this.save(); return true;
  }
  recognizedToken(tok) {
    const d = this.load();
    return !!tok && (tok === d.token || !!this.peerByToken(tok));
  }
  // Re-pairing the same device id restores one active row: the archive entry
  // is dropped and the existing thread (keyed by id) simply continues.
  addPeer(p) {
    // 1.0.14: normalize optional profile fields so later adopts compare
    // strings to strings (Android peers always carry these keys).
    p = Object.assign({ username: '', device: '', photo: '' }, p);
    const d = this.load(); d.peers[p.id] = p; delete d.unpaired[p.id]; if (d.tombstones) delete d.tombstones[p.id]; this.save(); // explicit re-pair replaces the old tombstone and epoch
  }
  // 1.0.4: atomic profile save (Android Store.saveLocalProfile parity). Caps
  // mirror Android Profile.clean / ProfileCard (name 80, email 254, phone 40).
  saveLocalProfile(p) {
    const name = String(p.name == null ? '' : p.name);
    const email = String(p.email == null ? '' : p.email);
    const phone = String(p.phone == null ? '' : p.phone);
    if (name.length > 80 || email.length > 254 || phone.length > 40) throw new Error('Profile too large');
    const d = this.load();
    if (name) d.name = name;
    d.profileEmail = email; d.profilePhone = phone;
    d.shareProfileEmail = !!p.shareEmail; d.shareProfilePhone = !!p.sharePhone;
    this.save();
  }
  // Profile photo: base64 JPEG, same 40000-char cap Android Profile.clean uses.
  setPhoto(b64) {
    const v = String(b64 || '');
    if (v.length > 40000) throw new Error('Photo too large');
    if (v && !v.startsWith('/9j/')) throw new Error('Photo must be JPEG');
    const d = this.load(); d.photo = v; this.save();
  }
  // What the paired /profile-details endpoint may reveal right now. Contact
  // values never leave this method anywhere else (no sync/discovery/pair).
  contactShared() {
    const d = this.load();
    return { email: d.shareProfileEmail ? d.profileEmail : '', phone: d.shareProfilePhone ? d.profilePhone : '', id: d.id };
  }
  // Full local profile for the /pair response (Android Profile.local parity).
  localProfile() {
    const d = this.load();
    return { id: d.id, name: d.name, username: d.username, device: os.hostname() || 'Windows PC', photo: d.photo };
  }
  // Active peers merged over token-free archived records, for display only.
  // Trust/auth/outbox paths read peers (or peerById/peerByToken) and never
  // see archived rows.
  listedPeers() {
    const d = this.load();
    const out = {};
    for (const [k, v] of Object.entries(d.unpaired || {})) out[k] = v;
    for (const [k, v] of Object.entries(d.peers || {})) out[k] = v;
    return out;
  }
  // Adopt a v2 sync profile (name/username/device, and photo on hello) after
  // the caller verified profile.id matches the paired peer. Mirrors Android
  // Store.refreshProfile + PhotoSync.validate: a MISSING photo field (older
  // app) preserves the saved avatar; an empty string removes it; a present
  // photo must be <=40000 base64 chars, and when photoHash is present it must
  // match the photo string. Returns true when anything changed.
  adoptPeerProfile(peerId, profile) {
    const d = this.load();
    const peer = d.peers[peerId];
    if (!peer || !profile) return false;
    // Photo validation runs first (Android PhotoSync.validate): an invalid
    // photo rejects the whole adopt, nothing is written.
    let photo = null, hasPhoto = false;
    if (Object.prototype.hasOwnProperty.call(profile, 'photo')) {
      hasPhoto = true;
      photo = String(profile.photo == null ? '' : profile.photo);
      if (photo.length > 40000 || (photo && !/^[A-Za-z0-9+/]*={0,2}$/.test(photo))) return false;
      if (profile.photoHash != null && profile.photoHash !== crypto.createHash('sha256').update(photo, 'utf8').digest('hex')) return false;
    }
    let changed = false;
    const caps = { name: 80, username: 40, device: 80 };
    for (const f of ['name', 'username', 'device']) {
      const v = String(profile[f] == null ? '' : profile[f]).slice(0, caps[f]);
      if (peer[f] !== v) { peer[f] = v; changed = true; }
    }
    if (hasPhoto) {
      if (peer.photo !== photo) { peer.photo = photo; changed = true; }
      const h = crypto.createHash('sha256').update(photo, 'utf8').digest('hex');
      if (peer.photoHash !== h) { peer.photoHash = h; changed = true; }
    }
    if (changed) this.save();
    return changed;
  }
  // Remove pairing: the device STAYS in the list as a token-free archived
  // record (unpaired: true, no token) so the row can show the red
  // "Not paired" badge. Active trust is gone (peers entry deleted), queued
  // text is canceled, local chats/files stay. Returns 'unpaired' (also for an
  // already-archived id), false when the id is unknown.
  removePeer(id) {
    const d = this.load();
    if (d.unpaired[id]) return 'unpaired';
    const p = d.peers[id];
    if (!p) return false;
    for (const m of (d.threads[id] || [])) {
      if (m.dir === 'out' && m.kind === 'text' && ['queued', 'sending', 'failed'].includes(m.status)) m.status = 'canceled';
    }
    d.unpaired[id] = { id: p.id, name: p.name, username: p.username, device: p.device, ip: p.ip, photo: p.photo || '', pairedAt: p.pairedAt, unpaired: true };
    delete d.peers[id];
    this.save();
    return 'unpaired';
  }
  // 1.0.9 (Basem): delete the device AND its whole local chat from the list.
  // Separate from removePeer, which only archives the pairing and keeps the
  // thread. Local only - the other device keeps its own copy either way.
  deleteDevice(id) {
    const d = this.load();
    if (!d.peers[id] && !d.unpaired[id]) return false;
    delete d.peers[id];
    delete d.unpaired[id];
    delete d.threads[id];
    for (const k of Object.keys(d.receipts || {})) if (k.startsWith(id + ':')) delete d.receipts[k];
    this.save();
    return true;
  }
  addMessage(peerId, msg) {
    const d = this.load();
    if (!d.threads[peerId]) d.threads[peerId] = [];
    d.threads[peerId].push(msg);
    this.save();
  }
  // Update every outbound message carrying this wire id (never resurrect a
  // canceled one, never downgrade read). Returns true when anything changed.
  updateMessageByWire(peerId, wire, status) {
    const d = this.load();
    let changed = false;
    for (const m of (d.threads[peerId] || [])) {
      if (m.dir !== 'out' || m.wire !== wire || m.status === 'canceled') continue;
      if (m.status === 'read' && status !== 'read') continue;
      if (m.status !== status) { m.status = status; changed = true; }
    }
    if (changed) this.save();
    return changed;
  }
  // 1.0.23 recall: remove the inbound chat row a successful /recall erases
  // (Android Recall.handle parity: match by wire id, inbound rows only).
  deleteMessageByWire(peerId, wire) {
    const d = this.load();
    const th = d.threads[peerId] || [];
    const i = th.findIndex(m => m.dir === 'in' && m.wire === wire);
    if (i < 0) return null;
    const [removed] = th.splice(i, 1);
    this.save();
    return removed;
  }
  // 1.0.23: one durable job/wire/key triple per logical outgoing file, reused
  // across every retry (internal attempts and the Retry button) so the phone
  // dedupes instead of double-saving; Forward passes fresh=true for a new pair.
  sendTriple(ledgerKey, fresh) {
    const d = this.load();
    d.sendLedger = d.sendLedger || {};
    if (!fresh && d.sendLedger[ledgerKey]) return d.sendLedger[ledgerKey];
    const crypto = require('crypto');
    const triple = { job: crypto.randomBytes(12).toString('hex'), wire: crypto.randomBytes(32).toString('hex'), key: crypto.randomBytes(32).toString('hex'), ts: Date.now() };
    d.sendLedger[ledgerKey] = triple;
    const keys = Object.keys(d.sendLedger);
    if (keys.length > 200) {
      keys.sort((a, b) => (d.sendLedger[a].ts || 0) - (d.sendLedger[b].ts || 0));
      for (const k of keys.slice(0, keys.length - 200)) delete d.sendLedger[k];
    }
    this.save();
    return triple;
  }
  receipt(from, wire) { return this.load().receipts[from + ':' + wire] || null; }
  saveReceipt(from, wire, r) { const d = this.load(); d.receipts[from + ':' + wire] = r; this.save(); }
  // Persist inbound message and its receipt in one write (before ACK).
  receiveAtomic(from, wire, msg, receipt) {
    const d = this.load();
    if (!d.threads[from]) d.threads[from] = [];
    d.threads[from].push(msg);
    d.receipts[from + ':' + wire] = receipt;
    this.save();
  }
  markReceiptRead(from, wire) {
    const d = this.load();
    const r = d.receipts[from + ':' + wire];
    if (r && !r.read) { r.read = true; this.save(); return true; }
    return false;
  }
  addBatch(id, batch) { const d = this.load(); d.batches[id] = batch; this.save(); }
  getBatch(id) { return this.load().batches[id] || null; }
  removeBatch(id) { const d = this.load(); delete d.batches[id]; this.save(); }
}
module.exports = Store;
