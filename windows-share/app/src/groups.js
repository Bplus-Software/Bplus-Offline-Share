'use strict';
// Live local host groups — mirrors Android LocalGroups wire semantics exactly:
// POST /group/invite|join|message|deliver (JSON), POST /group/file|file-deliver (raw bytes, metadata in query).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { postJson } = require('./unpair');

const ID_RE = /^[a-zA-Z0-9]{32}$/;
const MAX_NAME = 60, MAX_BODY = 8000, MAX_FILE_NAME = 240, MAX_FILE = 2 ** 31 - 1;

const newId = () => crypto.randomBytes(16).toString('hex'); // 32 alnum, like Android UUID-nodashes
const threadOf = (gid) => 'live_' + gid;

function typedSubdir(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.bmp'].includes(ext)) return 'Photos';
  if (['.mp4', '.mkv', '.mov', '.avi', '.webm', '.3gp'].includes(ext)) return 'Videos';
  return 'Files';
}

class Groups {
  constructor({ store, saveDir, httpPort, onChanged, onGroupDeleted, onMessage }) {
    this.store = store; this.saveDir = saveDir; this.httpPort = httpPort;
    this.onChanged = onChanged || (() => {});
    this.onGroupDeleted = onGroupDeleted || (() => {}); // 1.0.19: host deleted a group we were in
    this.onMessage = onMessage || (() => {}); // 1.0.21: inbound group message (for notifications)
  }

  changed(gid) { this.onChanged(gid); }

  _isHost(g) { return g.host === this.store.local().id; }

  // ---- 1.0.19 durable tombstones: a deleted file's id can never come back,
  // so late/retried uploads and broadcasts can't resurrect it (Android parity).
  _isTombed(g, id) { return Array.isArray(g.tombs) && g.tombs.includes(id); }
  _addTomb(g, id) {
    g.tombs = Array.isArray(g.tombs) ? g.tombs : [];
    if (!g.tombs.includes(id)) g.tombs.push(id);
    if (g.tombs.length > 500) g.tombs = g.tombs.slice(-500);
  }

  _thread(gid) { return (this.store.load().threads || {})[threadOf(gid)] || []; }

  _applyTombstone(gid, id, actor) {
    const d = this.store.load();
    const t = (d.threads || {})[threadOf(gid)] || [];
    const m = t.find(x => x && x.id === id && x.kind === 'file');
    if (m && !m.deleted) {
      m.deleted = true;
      m.deletedBy = String(actor || '').slice(0, 80);
      delete m.path; delete m.uri; // card goes inert; local bytes stay on disk
      this.store.save();
    }
  }

  // ---- local model ----
  create(name) {
    name = (name || '').trim();
    if (!name || name.length > MAX_NAME) throw new Error('Invalid group name');
    const g = { id: newId(), name, host: this.store.local().id, joined: true, members: [] };
    this.store.groupPut(g); this.changed(g.id);
    return g;
  }

  async invite(gid, peerId) {
    const g = this.store.groupGet(gid);
    if (!g || g.host !== this.store.local().id) throw new Error('Host required');
    const peer = this.store.listedPeers()[peerId];
    if (!peer || peer.unpaired || peer.tombstoned) throw new Error('Device not paired');
    let members = g.members || [];
    let m = members.find(x => x.id === peerId);
    if (!m) { m = { id: peerId, name: peer.name, ip: peer.ip, key: newId(), joined: false }; members.push(m); }
    else { m.ip = peer.ip; m.name = peer.name; } // re-invite reuses the key, refreshes ip (Android parity)
    this.store.groupPut(g);
    const body = { group: gid, name: g.name, host: this.store.local().id, hostName: this.store.local().name, key: m.key, token: this.store.local().token };
    await postJson(peer.ip, '/group/invite', body, 15000, this.httpPort);
    this.changed(gid);
  }

  async join(gid) {
    const g = this.store.groupGet(gid);
    if (!g || g.host === this.store.local().id) throw new Error('Unknown invite');
    await postJson(g.ip, '/group/join', { group: gid, key: g.key, member: this.store.local().id }, 15000, this.httpPort);
    g.joined = true; this.store.groupPut(g); this.changed(gid);
  }

  _msg(gid, msg) {
    // returns true if freshly added (Android add() parity: dedupe by id, stamp ts/me/state)
    const g = this.store.groupGet(gid);
    if (g && this._isTombed(g, msg.id)) return false; // 1.0.19: deleted files stay deleted
    const thread = (this.store.load().threads || {})[threadOf(gid)] || [];
    if (thread.some(x => x && x.id === msg.id)) return false;
    if (!msg.ts) msg.ts = Date.now();
    msg.me = msg.sender === this.store.local().id;
    msg.state = 'received';
    this.store.addMessage(threadOf(gid), msg);
    if (!msg.me) this.onMessage(gid, msg);
    return true;
  }

  _status(gid, id, state) {
    const d = this.store.load();
    const t = d.threads[threadOf(gid)] || [];
    const m = t.find(x => x && x.id === id);
    if (m) { m.state = state; this.store.save(); this.changed(gid); }
  }

  async sendText(gid, body) {
    body = String(body || '');
    if (!body || body.length > MAX_BODY) throw new Error('Message too long');
    const g = this.store.groupGet(gid);
    if (!g || !g.joined) throw new Error('Join first');
    const m = { id: newId(), kind: 'text', body, sender: this.store.local().id, senderName: this.store.local().name };
    this._msg(gid, m);
    try {
      if (g.host === this.store.local().id) this._broadcast(g, m);
      else {
        await postJson(g.ip, '/group/message', { group: gid, key: g.key, message: m }, 15000, this.httpPort);
        this._status(gid, m.id, 'received by host');
      }
    } catch (e) { this._status(gid, m.id, 'failed: ' + e.constructor.name); throw e; }
    this.changed(gid);
    return m;
  }

  async sendFile(gid, filePath) {
    const g = this.store.groupGet(gid);
    if (!g || !g.joined) throw new Error('Join first');
    const st = fs.statSync(filePath);
    const name = path.basename(filePath);
    if (name.length > MAX_FILE_NAME || st.size < 0 || st.size >= MAX_FILE) throw new Error('File size unsupported');
    const m = { id: newId(), kind: 'file', name, size: st.size, path: filePath, mime: '', sender: this.store.local().id, senderName: this.store.local().name };
    this._msg(gid, m);
    try {
      if (g.host === this.store.local().id) this._broadcast(g, m);
      else {
        await this._upload(g.ip, 'file', { group: gid, key: g.key }, m, filePath);
        this._status(gid, m.id, 'received by host');
      }
    } catch (e) { this._status(gid, m.id, 'failed: ' + e.constructor.name); throw e; }
    this.changed(gid);
    return m;
  }

  _upload(ip, route, auth, m, filePath) {
    return new Promise((resolve, reject) => {
      const http = require('http');
      const q = 'group=' + encodeURIComponent(auth.group) + '&key=' + encodeURIComponent(auth.key) +
        '&id=' + encodeURIComponent(m.id) + '&name=' + encodeURIComponent(m.name || 'file') +
        '&sender=' + encodeURIComponent(m.sender || '') + '&senderName=' + encodeURIComponent(m.senderName || '');
      const req = http.request({ host: ip, port: this.httpPort, path: '/group/' + route + '?' + q, method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': m.size }, timeout: 120000 }, (res) => {
          res.resume();
          res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error('HTTP ' + res.statusCode))));
        });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      const rs = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
      rs.on('error', reject);
      rs.pipe(req);
    });
  }

  _broadcast(g, m) {
    const members = (g.members || []).filter(p => p.joined && p.id !== m.sender);
    let good = 0, bad = 0, pending = members.length;
    const done = () => { this._status(g.id, m.id, good + ' delivered / ' + bad + ' failed'); };
    if (!pending) return done();
    for (const p of members) {
      (async () => {
        const b = { group: g.id, key: p.key };
        if (m.kind === 'file') await this._upload(p.ip, 'file-deliver', b, m, m.path);
        else { const portable = { ...m }; delete portable.path; b.message = portable; await postJson(p.ip, '/group/deliver', b, 15000, this.httpPort); }
        good++;
      })().catch(() => { bad++; }).finally(() => { if (--pending === 0) done(); });
    }
  }

  // ---- 1.0.19 delete / retry / group-delete (shared schema with Android 1.0.19) ----

  // Who may delete a file for everyone: the group creator (host) anything, a
  // delegated admin any file, a member only their own uploads. Roles come from
  // stored records, never from client-supplied sender fields (1.0.20 admins).
  _isAdmin(g, id) {
    if (!id) return false;
    if (this._isHost(g)) return (g.members || []).some(m => m.id === id && m.admin === true);
    return Array.isArray(g.admins) && g.admins.includes(id);
  }
  canDeleteForEveryone(g, m) {
    return !!m && (this._isHost(g) || m.sender === this.store.local().id || this._isAdmin(g, this.store.local().id));
  }

  // ---- 1.0.20 delegated admins (shared schema with Android 1.0.20) ----
  // The creator stays the network host and alone manages roles: promote/demote
  // is a LOCAL action on the host (POSTing /group/admin over the network is
  // rejected as an unknown route on both platforms).
  async setAdmin(gid, memberId, on) {
    const g = this.store.groupGet(gid);
    if (!g) throw new Error('Unknown group');
    if (!this._isHost(g)) throw new Error('Only the group creator manages admins');
    const m = (g.members || []).find(x => x.id === memberId);
    if (!m || !m.joined) throw new Error('Not a joined member');
    m.admin = !!on;
    this.store.groupPut(g);
    this._syncRoles(g);
    this.changed(gid);
    return { ok: true, admin: m.admin };
  }

  // Host-monotonic revision (never repeats, even inside one millisecond) and a
  // push to every joined member; mirrors Android LocalGroups.syncRoles.
  _syncRoles(g) {
    g.rolesRevision = Math.max(Date.now(), (g.rolesRevision || 0) + 1);
    this.store.groupPut(g);
    this._broadcastRoles(g);
  }

  _rolesPayload(g, key) {
    const members = (g.members || []).map(m => ({ id: m.id, name: String(m.name || '').slice(0, 80), admin: m.admin === true }));
    return { group: g.id, key, revision: g.rolesRevision || 0, admins: members.filter(m => m.admin).map(m => m.id), members, host: g.host };
  }

  _sendRoles(g, m) {
    return postJson(m.ip, '/group/roles', this._rolesPayload(g, m.key), 12000, this.httpPort);
  }

  // Roles sync rides the same durable-queue pattern as deletes: a member who
  // is offline or on 1.0.19 gets pendingRoles=true and the full payload later.
  _broadcastRoles(g) {
    for (const p of (g.members || []).filter(x => x.joined)) {
      (async () => {
        try {
          await this._sendRoles(g, p);
          if (p.pendingRoles) { p.pendingRoles = false; this.store.groupPut(g); }
        } catch (_) {
          if (!p.pendingRoles) { p.pendingRoles = true; this.store.groupPut(g); this.changed(g.id); }
        }
      })();
    }
  }

  // A delegated admin asks the host to delete the whole group. The requester
  // removes the group locally on success; the host notifies everyone else.
  async requestGroupDelete(gid) {
    const g = this.store.groupGet(gid);
    if (!g || !g.joined) throw new Error('Join first');
    if (this._isHost(g)) return this.deleteGroup(gid);
    if (!this._isAdmin(g, this.store.local().id)) throw new Error('Only the group creator or an admin can delete the group');
    await postJson(g.ip, '/group/delete-group', { group: gid, key: g.key }, 15000, this.httpPort);
    this._removeGroupLocal(gid);
    this.changed(gid);
    return { ok: true };
  }

  async deleteFile(gid, id) {
    const g = this.store.groupGet(gid);
    if (!g || !g.joined) throw new Error('Join first');
    const m = this._thread(gid).find(x => x && x.id === id && x.kind === 'file');
    if (!m) throw new Error('Unknown file');
    if (m.deleted) return { ok: true, already: true };
    if (!this.canDeleteForEveryone(g, m)) throw new Error('Only the group creator or the uploader can delete this file');
    const actor = this.store.local().name;
    if (this._isHost(g)) {
      this._applyTombstone(gid, id, actor);
      this._addTomb(g, id); this.store.groupPut(g);
      this._broadcastDelete(g, id, actor, null);
    } else {
      await postJson(g.ip, '/group/delete', { group: gid, key: g.key, id }, 15000, this.httpPort);
      this._applyTombstone(gid, id, actor);
      this._addTomb(g, id); this.store.groupPut(g);
    }
    this.changed(gid);
    return { ok: true };
  }

  // Host -> each joined member. Failures go on a durable per-member queue so
  // offline (or older-app) members get the delete later; the host UI shows the
  // pending count instead of pretending.
  _broadcastDelete(g, id, actor, exceptId) {
    const members = (g.members || []).filter(p => p.joined && p.id !== exceptId);
    for (const p of members) {
      (async () => {
        try {
          await postJson(p.ip, '/group/delete-deliver', { group: g.id, key: p.key, id, actor }, 15000, this.httpPort);
          this._dequeueDelete(g.id, p.id, id);
        } catch (_) { this._enqueueDelete(g.id, p.id, id, actor); }
      })();
    }
  }

  _enqueueDelete(gid, memberId, id, actor) {
    const g = this.store.groupGet(gid); if (!g) return;
    const m = (g.members || []).find(x => x.id === memberId); if (!m) return;
    m.pendingDeletes = Array.isArray(m.pendingDeletes) ? m.pendingDeletes : [];
    if (!m.pendingDeletes.some(x => x.id === id)) m.pendingDeletes.push({ id, actor: String(actor || '').slice(0, 80), ts: Date.now() });
    this.store.groupPut(g); this.changed(gid);
  }

  _dequeueDelete(gid, memberId, id) {
    const g = this.store.groupGet(gid); if (!g) return;
    const m = (g.members || []).find(x => x.id === memberId); if (!m || !Array.isArray(m.pendingDeletes)) return;
    const n = m.pendingDeletes.filter(x => x.id !== id);
    if (n.length !== m.pendingDeletes.length) { m.pendingDeletes = n; this.store.groupPut(g); this.changed(gid); }
  }

  // Flush one member's queued roles sync + deletes (in order). Called on any
  // later contact from that member (join/message/file/delete) and from the
  // periodic flush timer.
  async flushMember(gid, memberId) {
    const g = this.store.groupGet(gid); if (!g || !this._isHost(g)) return;
    const m = (g.members || []).find(x => x.id === memberId);
    if (!m || !m.joined) return;
    if (m.pendingRoles) {
      try {
        await postJson(m.ip, '/group/roles', this._rolesPayload(g, m.key), 8000, this.httpPort);
        m.pendingRoles = false; this.store.groupPut(g);
      } catch (_) { return; } // unreachable - deletes wait too
    }
    if (!Array.isArray(m.pendingDeletes)) return;
    for (const op of [...m.pendingDeletes]) {
      try {
        await postJson(m.ip, '/group/delete-deliver', { group: gid, key: m.key, id: op.id, actor: op.actor }, 8000, this.httpPort);
        this._dequeueDelete(gid, memberId, op.id);
      } catch (_) { break; } // still unreachable - keep the rest queued, in order
    }
  }

  pendingDeleteCount(g) {
    return (g.members || []).reduce((n, m) => n + ((m.pendingDeletes || []).length), 0);
  }

  pendingRolesCount(g) {
    return (g.members || []).filter(m => m.pendingRoles).length;
  }

  // Creator deletes the whole group: local removal first, then best-effort
  // /group/group-deleted to joined members. Offline members are retried from a
  // durable dead-groups list (kept up to 7 days) so their copy doesn't linger.
  async deleteGroup(gid) {
    const g = this.store.groupGet(gid);
    if (!g) throw new Error('Unknown group');
    if (!this._isHost(g)) throw new Error('Only the group creator can delete the group');
    return this._deleteGroupAsHost(g, null);
  }

  _deleteGroupAsHost(g, excludeMemberId) {
    const gid = g.id;
    const members = (g.members || []).filter(p => p.joined && p.id !== excludeMemberId).map(p => ({ id: p.id, ip: p.ip, key: p.key }));
    this._removeGroupLocal(gid);
    if (members.length) {
      const d = this.store.load();
      d.deadGroups = Array.isArray(d.deadGroups) ? d.deadGroups : [];
      const dead = { id: gid, ts: Date.now(), members: members.map(m => ({ ...m, acked: false })) };
      d.deadGroups.push(dead);
      this.store.save();
      this._notifyDeadGroup(dead);
    }
    this.changed(gid);
    return { ok: true };
  }

  _notifyDeadGroup(dead) {
    for (const m of dead.members) {
      if (m.acked) continue;
      (async () => {
        try {
          await postJson(m.ip, '/group/group-deleted', { group: dead.id, key: m.key }, 12000, this.httpPort);
          m.acked = true; this._pruneDead(dead);
        } catch (_) {}
      })();
    }
  }

  _pruneDead(dead) {
    const d = this.store.load();
    if (!Array.isArray(d.deadGroups)) return;
    d.deadGroups = d.deadGroups.filter(x => x !== dead && !(x.id === dead.id));
    if (!dead.members.every(m => m.acked) && Date.now() - dead.ts < 7 * 24 * 3600 * 1000) d.deadGroups.push(dead);
    this.store.save();
  }

  _removeGroupLocal(gid) {
    const d = this.store.load();
    d.liveGroups = (d.liveGroups || []).filter(x => x && x.id !== gid);
    if (d.threads) delete d.threads[threadOf(gid)];
    this.store.save();
  }

  // Periodic + on-contact flush: pending deletes for group members, and
  // group-deleted notices for members of already-deleted groups.
  async flushAllPending() {
    for (const g of this.store.groupsAll()) {
      if (!this._isHost(g)) continue;
      for (const m of g.members || []) if ((m.pendingDeletes || []).length) await this.flushMember(g.id, m.id);
    }
    const d = this.store.load();
    for (const dead of (d.deadGroups || [])) this._notifyDeadGroup(dead);
  }

  // Resend a failed own upload, reusing the SAME message id: the host's
  // duplicate handler rebroadcasts the stored file to the other members, and a
  // fresh upload of the same id is deduped by whoever already has it.
  async retryFile(gid, id) {
    const g = this.store.groupGet(gid);
    if (!g || !g.joined) throw new Error('Join first');
    const m = this._thread(gid).find(x => x && x.id === id && x.kind === 'file');
    if (!m || m.deleted) throw new Error('Nothing to retry');
    if (m.sender !== this.store.local().id) throw new Error('Only the uploader can retry');
    if (!m.path || !fs.existsSync(m.path)) throw new Error('The local file is gone - send it again as new');
    this._status(gid, id, 'sending');
    try {
      if (this._isHost(g)) this._broadcast(g, m);
      else {
        await this._upload(g.ip, 'file', { group: gid, key: g.key }, m, m.path);
        this._status(gid, m.id, 'received by host');
      }
    } catch (e) { this._status(gid, m.id, 'failed: ' + e.constructor.name); this.changed(gid); throw e; }
    this.changed(gid);
    return { ok: true };
  }

  // ---- server side ----
  handle(route, b, ip) {
    b = b || {};
    if (route === 'invite') {
      const host = this.store.peerById(b.host);
      if (!host || host.tombstoned || host.ip !== ip || host.token !== b.token) throw new Error('Pair first');
      const id = b.group, key = b.key, name = String(b.name || '');
      if (!ID_RE.test(id || '') || !ID_RE.test(key || '') || name.length > MAX_NAME) throw new Error('Invalid invite');
      const existing = this.store.groupGet(id);
      if (existing) return { status: 'exists' };
      this.store.groupPut({ id, name, host: host.id, hostName: host.name, ip, key, joined: false });
      this.changed(id);
      return { status: 'invited' };
    }
    const g = this.store.groupGet(b.group);
    if (!g) throw new Error('Unknown group');
    const isHost = g.host === this.store.local().id;
    if (route === 'join') {
      if (!isHost) throw new Error('Host required');
      const m = (g.members || []).find(x => x.key === b.key && x.ip === ip);
      if (!m || m.id !== b.member) throw new Error('Not a member');
      m.joined = true; this.store.groupPut(g); this.changed(g.id);
      this.flushMember(g.id, m.id).catch(() => {}); // 1.0.19: contact = flush queued deletes
      this._syncRoles(g); // 1.0.20: joiners get the current roles
      return { status: 'joined' };
    }
    if (route === 'message') {
      if (!isHost) throw new Error('Host required');
      const m = (g.members || []).find(x => x.key === b.key && x.ip === ip);
      if (!m || !m.joined) throw new Error('Join first');
      const msg = this._clean(b.message);
      msg.sender = m.id; msg.senderName = m.name || '';
      if (this._msg(g.id, msg)) this._broadcast(g, msg);
      this.flushMember(g.id, m.id).catch(() => {});
      return { status: 'received by host' };
    }
    if (route === 'deliver') {
      if (!g.joined || g.ip !== ip || g.key !== b.key) throw new Error('Host unavailable');
      this._msg(g.id, this._clean(b.message));
      return { status: 'received' };
    }
    // 1.0.19: member asks the host to delete one of ITS OWN uploads.
    // Permission comes from the stored sender, never from the request body.
    if (route === 'delete') {
      if (!isHost) throw new Error('Host required');
      const m = (g.members || []).find(x => x.key === b.key && x.ip === ip);
      if (!m || !m.joined) throw new Error('Join first');
      const id = String(b.id || '');
      if (!ID_RE.test(id)) throw new Error('Invalid delete');
      if (this._isTombed(g, id)) return { status: 'already deleted' };
      const msg = this._thread(g.id).find(x => x && x.id === id && x.kind === 'file');
      if (!msg) throw new Error('Unknown file');
      // 1.0.20: the uploader or a delegated admin (stored flag, never a claim)
      if (msg.sender !== m.id && m.admin !== true) throw new Error('Members can delete only their own files');
      const actor = m.name || 'member';
      this._applyTombstone(g.id, id, actor);
      this._addTomb(g, id); this.store.groupPut(g);
      this._broadcastDelete(g, id, actor, m.id);
      this.changed(g.id);
      this.flushMember(g.id, m.id).catch(() => {});
      return { status: 'deleted' };
    }
    // 1.0.20: host pushes the roles roster to a member (each member gets it
    // with its own key; auth is the same as delete-deliver).
    if (route === 'roles') {
      if (!g.joined || g.ip !== ip || g.key !== b.key) throw new Error('Host unavailable');
      if (String(b.host || '') !== String(g.host)) throw new Error('Host mismatch');
      // revision is host-monotonic; a delayed queued push must not override a
      // newer state. Missing revision means 0 (the initial unversioned state).
      const rev = Number(b.revision) || 0;
      if (rev < (g.rolesRevision || 0)) return { status: 'stale roles ignored' };
      const admins = Array.isArray(b.admins) ? b.admins.map(x => String(x)).filter(x => x.length <= 80) : [];
      const roster = Array.isArray(b.members) ? b.members.slice(0, 200).map(x => ({ id: String(x && x.id || '').slice(0, 80), name: String(x && x.name || '').slice(0, 80), admin: !!(x && x.admin) })) : [];
      g.admins = admins;
      g.roster = roster;
      g.rolesRevision = rev;
      this.store.groupPut(g);
      this.changed(g.id);
      return { status: 'roles updated' };
    }
    // 1.0.20: a delegated admin asks the host to delete the whole group. The
    // host authenticates the admin flag from its own member record, deletes
    // locally and notifies everyone else with the normal group-deleted.
    if (route === 'delete-group') {
      if (!isHost) throw new Error('Host required');
      const m = (g.members || []).find(x => x.key === b.key && x.ip === ip);
      if (!m || !m.joined) throw new Error('Join first');
      if (m.admin !== true) throw new Error('Only an admin can delete the group');
      this._deleteGroupAsHost(g, m.id);
      return { status: 'deleted' };
    }
    // 1.0.19: host tells a member a file was deleted (by the uploader or the creator).
    if (route === 'delete-deliver') {
      if (!g.joined || g.ip !== ip || g.key !== b.key) throw new Error('Host unavailable');
      const id = String(b.id || '');
      if (!ID_RE.test(id)) throw new Error('Invalid delete');
      const actor = String(b.actor || '').slice(0, 80) || 'the group creator';
      this._applyTombstone(g.id, id, actor);
      this._addTomb(g, id); this.store.groupPut(g);
      this.changed(g.id);
      return { status: 'deleted' };
    }
    // 1.0.19: creator deleted the whole group. Members drop it, keep their files.
    if (route === 'group-deleted') {
      if (!g.joined || g.ip !== ip || g.key !== b.key) throw new Error('Host unavailable');
      const name = g.name;
      this._removeGroupLocal(g.id);
      this.onGroupDeleted(name);
      this.changed(g.id);
      return { status: 'removed' };
    }
    throw new Error('Unknown group route');
  }

  _clean(inm) {
    inm = inm || {};
    if (!ID_RE.test(inm.id || '') || String(inm.body || '').length > MAX_BODY) throw new Error('Invalid message');
    return { id: inm.id, kind: 'text', body: String(inm.body || ''),
      sender: String(inm.sender || '').slice(0, 80), senderName: String(inm.senderName || '').slice(0, 80), ts: Date.now() };
  }

  // raw file routes: route 'file' (member→host) or 'file-deliver' (host→member); q = query params
  async receiveFile(route, q, ip, req) {
    const g = this.store.groupGet(q.group);
    const len = Number(q['content-length'] || -1);
    if (!g || !(len >= 0)) throw new Error('Unknown group');
    let sender, senderName;
    if (route === 'file') {
      if (g.host !== this.store.local().id) throw new Error('Host required');
      const m = (g.members || []).find(x => x.key === q.key && x.ip === ip);
      if (!m || !m.joined) throw new Error('Join first');
      sender = m.id; senderName = m.name || '';
      this.flushMember(g.id, m.id).catch(() => {}); // 1.0.19: contact = flush queued deletes
    } else {
      if (!g.joined || g.ip !== ip || g.key !== q.key) throw new Error('Host unavailable');
      sender = String(q.sender || ''); senderName = String(q.senderName || '');
    }
    if (!ID_RE.test(q.id || '')) throw new Error('Invalid message');
    const name = String(q.name || 'file');
    if (name.length > MAX_FILE_NAME) throw new Error('Invalid name');
    const existing = (((this.store.load().threads || {})[threadOf(g.id)]) || []).some(x => x && x.id === q.id);
    if (existing) {
      // duplicate: drain the body fully, then answer (Android parity — avoids a broken pipe on their client)
      await this._drain(req, len);
      // 1.0.19: a same-id retry after a lost ACK means "the broadcast may not
      // have reached everyone" - the host rebroadcasts the stored file instead
      // of silently dropping the duplicate.
      if (g.host === this.store.local().id) {
        const m = this._thread(g.id).find(x => x && x.id === q.id);
        if (m && !m.deleted && m.path && fs.existsSync(m.path)) this._broadcast(g, m);
      }
      return { duplicate: true };
    }
    // 1.0.19: durable tombstones block late/retried uploads from resurrecting
    // a deleted file. Still drain the body before answering.
    if (this._isTombed(g, q.id)) { await this._drain(req, len); return { duplicate: true, deleted: true }; }
    const dir = path.join(this.saveDir, typedSubdir(name));
    fs.mkdirSync(dir, { recursive: true });
    let base = name.replace(/[/\\]/g, '_'), target = path.join(dir, base), n = 1;
    while (fs.existsSync(target)) { const ext = path.extname(base); target = path.join(dir, path.basename(base, ext) + ' (' + (n++) + ')' + ext); }
    const tmp = target + '.part';
    try {
      await this._receive(req, tmp, len);
      fs.renameSync(tmp, target);
    } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
    const msg = { id: q.id, kind: 'file', name: path.basename(target), size: len, path: target, mime: '', sender, senderName, ts: Date.now() };
    this._msg(g.id, msg);
    if (g.host === this.store.local().id) this._broadcast(g, msg);
    this.changed(g.id);
    return { ok: true };
  }

  _drain(req, len) {
    return new Promise((resolve, reject) => {
      let got = 0;
      req.on('data', (c) => { got += c.length; });
      req.on('end', () => (got >= len ? resolve() : reject(new Error('Incomplete duplicate'))));
      req.on('error', reject);
    });
  }

  _receive(req, tmp, len) {
    return new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      let got = 0;
      req.on('data', (c) => { got += c.length; });
      req.on('error', (e) => { ws.destroy(); reject(e); });
      ws.on('error', reject);
      ws.on('finish', () => (got === len ? resolve() : reject(new Error('Incomplete file'))));
      req.pipe(ws);
    });
  }
}

module.exports = { Groups };
