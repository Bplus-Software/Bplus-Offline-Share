'use strict';
/* B+ Offline Share - renderer logic */
let state = null;          // {id,name,ip,version,peers,threads,saveDir}
let view = 'chats';
let selected = null;       // peer id
let transfers = [];        // in-memory transfer list
let unread = {};           // peerId -> count
let online = {};           // peerId -> 'online'|'offline'|'denied'|'legacy'
const markedRead = new Set(); // inbound text wires we already marked read this session
const drafts = {};         // peerId -> unsent composer text (survives re-renders)
let composerPeer = null;   // peer the visible composer belongs to
let selMode = false;      // file multi-select mode in the open chat
let selSet = new Set();   // selected file message keys (ts:name)
const COLORS = ['#4C8DFF', '#2EC48C', '#D98E3A', '#8B6FE8', '#E0655F'];
const EMOJI = ['👍','❤️','😂','😊','😍','🙏','👌','🔥','😢','😮','🎉','💪','🤝','😉','😅','🥰','✅','⭐','👏','🤔','😴','🙌','💙','🫡'];

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtSize = n => n >= 1048576 ? (n/1048576).toFixed(1)+' MB' : Math.max(1, Math.round(n/1024))+' KB';
const fmtTime = ts => { const d = new Date(ts); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); };
const colorFor = id => { let h = 0; for (const c of String(id)) h = (h*31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const isImage = n => /\.(jpe?g|png|gif|webp|bmp)$/i.test(n||'');

function toast(t, body) {
  const e = $('#toast');
  e.innerHTML = body ? `<div class="tt">${esc(t)}</div><div class="tb">${esc(body)}</div>` : esc(t);
  e.style.display = 'block'; clearTimeout(e._t); e._t = setTimeout(() => e.style.display = 'none', 3200);
}

function showView(v) {
  view = v;
  for (const t of ['chats','groups','transfers','library','settings']) $('#tab-'+t).classList.toggle('on', t === v);
  if (v === 'groups') loadGroups();
  if (v === 'chats') $('#unread-dot').style.display = 'none';
  if (v === 'transfers') $('#transfer-dot').style.display = 'none';
  renderList(); render();
}

// 1.0.4: avatar with optional profile photo (peers carry photo from pairing)
function avDiv(p, extra) {
  const pres = extra || '';
  if (p.photo) return `<div class="av avp">${pres}<img class="avimg" src="data:image/jpeg;base64,${p.photo}" alt=""></div>`;
  return `<div class="av" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}${pres}</div>`;
}

/* ---------- 1.0.4 paired-device contact card (fresh fetch, never cached) ---------- */
async function openContactCard(id) {
  const p = state.peers[id]; if (!p) return;
  const ov = $('#pair-overlay');
  const av = p.photo
    ? `<div class="av big"><img class="avimg" src="data:image/jpeg;base64,${p.photo}" alt=""></div>`
    : `<div class="av big" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}</div>`;
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Device details</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody contactcard">
      ${av}
      <div class="cc-name">${esc(p.name)}</div>
      <div class="cc-user">@${esc(p.username||'unknown')}</div>
      <div class="cc-fields" id="cc-fields">${p.unpaired ? '<span class="unpaired">Not paired</span>' : '<span class="cc-un">Loading…</span>'}</div>
    </div></div>`;
  ov.style.display = 'flex';
  if (p.unpaired) return;
  const r = await bplus.fetchContactCard(id);
  const f = $('#cc-fields'); if (!f) return;
  const cur = state.peers[id];
  if (cur && cur.unpaired) { f.innerHTML = '<span class="unpaired">Not paired</span>'; return; }
  if (!r.ok) { f.innerHTML = '<div class="cc-un">Details unavailable</div>'; return; }
  f.innerHTML = `<div class="cc-lab">Email</div><div class="cc-val">${r.email ? esc(r.email) : 'Not shown'}</div>
    <div class="cc-lab">Phone</div><div class="cc-val">${r.phone ? esc(r.phone) : 'Not shown'}</div>`;
}

function peerList() {
  const peers = Object.values(state.peers || {});
  const lastMsg = p => { const th = (state.threads || {})[p.id] || []; return th.length ? th[th.length-1].ts : (p.pairedAt || 0); };
  return peers.sort((a, b) => lastMsg(b) - lastMsg(a));
}

/* ---------- incoming media wording (mirrors Android 1.0.2 IncomingText) ---------- */
// kind must be 'file'; classification by mime/extension, never a raw filename.
function mediaType(m) {
  if (m.kind !== 'file') return 'text';
  const n = String(m.name || '').toLowerCase();
  if (/\.(m4a|aac|mp3|ogg|opus|wav|flac|amr)$/.test(n)) return 'voice';
  if (/\.(jpe?g|png|gif|webp|heic|heif|bmp)$/.test(n)) return 'photo';
  if (/\.(mp4|mkv|webm|mov|avi|3gp)$/.test(n)) return 'video';
  return 'file';
}
const PREVIEW_LABEL = { voice: '🎙 Voice message', photo: '📷 Photo', video: '▶ Video', file: '📎 File' };
const INCOMING_LABEL = { voice: 'You received a voice message', photo: 'You received a photo', video: 'You received a video', file: 'You received a file' };
// chat-list preview (HTML-safe)
function previewOf(peerId) {
  const th = (state.threads || {})[peerId] || [];
  const m = th[th.length-1];
  if (!m) return 'Paired';
  const you = m.dir === 'out' ? 'You: ' : '';
  const t = mediaType(m);
  if (t === 'text') return esc(you + m.text);
  return esc(you + PREVIEW_LABEL[t]);
}
// toast/notification: title = sender name, body = wording (never a filename)
function incomingToast(peerId, m) {
  const peer = state.peers[peerId];
  const title = (peer && peer.name) || 'Unknown sender';
  const t = mediaType(m);
  toast(title, t === 'text' ? String(m.text || '').slice(0, 120) : INCOMING_LABEL[t]);
}

/* ---------- list column ---------- */
function renderList() {
  const el = $('#listcol');
  if (view === 'chats') {
    el.innerHTML = `
      <div class="listhead"><h2>Chats</h2>
        <div class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input id="q" placeholder="Search" oninput="renderList()"></div>
      </div>
      <div class="rows" id="chat-rows"></div>
      <div style="padding:12px 14px"><button class="savebtn" style="width:100%;padding:10px" onclick="openPair()">+ Pair new device</button></div>`;
    const q = ($('#q').value || '').toLowerCase();
    const rows = peerList().filter(p => !q || p.name.toLowerCase().includes(q));
    $('#chat-rows').innerHTML = rows.length ? rows.map(p => `
      <div class="row ${selected === p.id ? 'on' : ''}" onclick="selectPeer('${esc(p.id)}')" oncontextmenu="event.preventDefault();rowMenu('${esc(p.id)}', this)">
        <div onclick="event.stopPropagation();openContactCard('${esc(p.id)}')" style="cursor:pointer;flex:none">${avDiv(p, online[p.id]==='online'?'<span class="pres"></span>':'')}</div>
        <div class="mid"><div class="nm">${esc(p.name)}</div>${p.unpaired ? '<div class="unpaired">Not paired</div>' : ''}<div class="pv">${previewOf(p.id)}</div></div>
        <div class="side">${unread[p.id] ? '<span class="badge">'+unread[p.id]+'</span>' : ''}
          <div class="rowmenu" title="Device options" onclick="event.stopPropagation();rowMenu('${esc(p.id)}', this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5.5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="18.5" r="1.7"/></svg></div></div>
      </div>`).join('') :
      `<div style="padding:26px 18px;color:var(--dim);font-size:13px;text-align:center">No devices yet.<br>Pair your phone to start.<br><button class="savebtn" style="margin-top:12px;padding:9px 22px" onclick="openPair()">+ Pair new device</button></div>`;
  } else if (view === 'groups') {
    el.innerHTML = `
      <div class="listhead"><h2>Groups</h2></div>
      <div class="rows" id="group-rows"></div>
      <div style="padding:12px 14px"><button class="savebtn" style="width:100%;padding:10px" onclick="groupCreateUi()">+ New group</button></div>`;
    const rows = state.groups || [];
    $('#group-rows').innerHTML = rows.length ? rows.map(g => `
      <div class="row ${selGroup === g.id ? 'on' : ''}" onclick="selectGroup('${esc(g.id)}')">
        <div class="av" style="background:${colorFor(g.id)}">${esc((g.name||'?')[0].toUpperCase())}</div>
        <div class="mid"><div class="nm">${esc(g.name)}</div>
          <div class="pv">${g.host === state.id ? 'Created by you · ' + ((g.members||[]).filter(m=>m.joined).length) + ' joined' : (g.joined ? 'Joined · host ' + esc(g.hostName||'') : 'Invited · tap to join')}</div></div>
      </div>`).join('') :
      `<div style="padding:26px 18px;color:var(--dim);font-size:13px;text-align:center">No groups yet.<br>Create one, then invite paired devices.<br>Invites from your phone show up here too.</div>`;
  } else if (view === 'transfers') {
    el.innerHTML = `<div class="listhead"><h2>Transfers</h2></div>
      <div class="rows">${transfers.length ? '' : '<div style="padding:26px 18px;color:var(--dim);font-size:13px;text-align:center">Files you send and receive<br>show up here.</div>'}</div></div>`;
  } else if (view === 'library') {
    el.innerHTML = `<div class="listhead"><h2>Library</h2></div>
      <div class="rows"><div style="padding:10px 16px;color:var(--dim);font-size:12.5px">Received files, newest first.<br>Saved under Downloads\\B+ Share.</div></div>`;
  } else if (view === 'settings') {
    // 1.0.10 (Basem): each section opens its own page, no long scrolling page
    el.innerHTML = `<div class="listhead"><h2>Settings</h2></div>
      <div class="rows">${['Profile','General','Transfer','Updates','About'].map(s => `<div class="row ${setSec===s.toLowerCase()?'on':''}" onclick="setSection('${s.toLowerCase()}')"><div class="mid"><div class="nm">${s}</div></div></div>`).join('')}</div>`;
  }
}
let setSec = 'general';
function setSection(s) { setSec = s; renderList(); render(); }

/* 1.0.53: keep the reader's place. Every render used to jump the chat to the
   newest message (scrollTop = scrollHeight), so scrolling up was undone by the
   next presence or delivery update. Now the distance from the bottom is kept:
   at the bottom it still follows new messages, scrolled up it stays put. */
let chatAnchor = { peer: null, fromBottom: 0 };
function chatScrollBefore() {
  const cb = $('#chatbody');
  if (!cb) return;
  if (chatAnchor.peer !== selected) chatAnchor = { peer: selected, fromBottom: 0 };
  chatAnchor.fromBottom = cb.scrollHeight - cb.scrollTop - cb.clientHeight;
}
function chatScrollAfter() {
  const cb = $('#chatbody');
  if (!cb) return;
  if (chatAnchor.peer !== selected) { chatAnchor = { peer: selected, fromBottom: 0 }; cb.scrollTop = cb.scrollHeight; return; }
  cb.scrollTop = chatAnchor.fromBottom < 40 ? cb.scrollHeight : Math.max(0, cb.scrollHeight - cb.clientHeight - chatAnchor.fromBottom);
}

/* ---------- main pane ---------- */
async function render() {
  chatScrollBefore();
  const el = $('#pane');
  if (view === 'chats') {
    if (!selected) {
      el.innerHTML = `<div class="empty"><svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" style="opacity:.5"><path d="M21 12c0 4.4-4 8-9 8-1.2 0-2.4-.2-3.4-.6L3 21l1.7-4.4C3.6 15.3 3 13.7 3 12c0-4.4 4-8 9-8s9 3.6 9 8z"/></svg>
        <div style="margin-top:12px;font-size:14px;font-weight:600">Select a chat, or pair a device to start</div>
        <div style="margin-top:5px;font-size:12px">Files and messages stay on this Wi-Fi · nothing goes online</div></div>`;
      return;
    }
    const p = state.peers[selected];
    if (!p) { selected = null; return render(); }
    // preserve an unsent composer draft across re-renders (presence/message events rebuild the pane)
    const oldField = $('#msgfield');
    const refocus = oldField && document.activeElement === oldField;
    if (oldField && composerPeer) drafts[composerPeer] = oldField.innerText;
    const th = (state.threads || {})[selected] || [];
    const pres = online[selected];
    const statusTxt = p.unpaired ? 'Not paired · pair again to send'
      : pres === 'online' ? 'On this Wi-Fi · ' + esc(p.ip||'')
      : pres === 'denied' ? 'Pairing expired on the other device · pair again'
      : pres === 'legacy' ? 'Older app on this device · update it for auto-delivery'
      : 'Offline · messages will deliver when it\'s back';
    el.innerHTML = `
      <div class="chathead">
        <div onclick="openContactCard('${esc(p.id)}')" style="cursor:pointer;flex:none">${avDiv(p)}</div>
        <div><div class="nm">${esc(p.name)}${p.unpaired ? ' <span class="unpaired">Not paired</span>' : ''}</div><div class="st ${pres==='online'&&!p.unpaired?'':'off'}" id="peer-status">${statusTxt}</div></div>
        <div class="acts"><div class="ric" title="Unpair this device" onclick="deviceInfo()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 14a5 5 0 0 0 7.1 0l1.4-1.4a5 5 0 0 0-7.1-7.1l-.8.8"/><path d="M14 10a5 5 0 0 0-7.1 0l-1.4 1.4a5 5 0 0 0 7.1 7.1l.8-.8"/><path d="M4.5 4.5l15 15"/></svg></div><div class="ric" title="Chat options" onclick="chatMenu(this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5.5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="18.5" r="1.7"/></svg></div></div>
      </div>
      <div class="selbar" id="selbar" style="display:${selMode?'flex':'none'}">
        <span style="flex:1">${selSet.size} selected</span>
        <span class="pill acc" onclick="saveSelected()">Save to…</span>
        <span class="pill" style="color:var(--danger)" onclick="askDeleteFiles()">Delete</span>
        <span class="pill" onclick="exitSelect()">Cancel</span>
      </div>
      <div class="chatbody" id="chatbody">${th.map(renderMsg).join('') || '<div class="daytag">Say hello or drop a file</div>'}</div>
      <div class="inputbar">
        <div class="ibtn" id="emoji-btn" onclick="toggleEmoji()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="12" r="9"/><circle cx="9" cy="9.8" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="9.8" r="1.15" fill="currentColor" stroke="none"/><path d="M8.3 13.8s1.3 2 3.7 2 3.7-2 3.7-2"/></svg></div>
        <div class="ibtn" onclick="attachFiles()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M20 11.5l-8.5 8.5a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L9.5 18a2 2 0 0 1-3-3l7.5-7.5"/></svg></div>
        <div class="field" contenteditable="true" id="msgfield" data-ph="Type a message"></div>
        <div class="ibtn" onclick="toast('Voice messages record on the phone in this version')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></div>
        <div class="sendbtn" onclick="sendNow()"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 11.5L21 3l-4.5 18-5-7-8.5-2.5z"/><path d="M11.5 14L21 3" stroke="#1E3A5F" stroke-width="1.4"/></svg></div>
      </div>`;
    if (p.unpaired) {
      // archived device: chat stays readable, sending is blocked until re-pair
      $('.inputbar').innerHTML = '<div class="pair-note">Not paired · open the device icon above to pair again</div>';
    } else {
    const f = $('#msgfield');
    if (drafts[selected]) f.innerText = drafts[selected];
    composerPeer = selected;
    if (refocus) f.focus();
    f.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendNow(); } });
    }
    chatScrollAfter();
    markVisibleRead();
  } else if (view === 'groups') {
    const g = (state.groups || []).find(x => x.id === selGroup);
    if (!g) {
      el.innerHTML = `<div class="empty"><div style="font-size:14px;font-weight:600">Select a group</div>
        <div style="margin-top:5px;font-size:12px">Group messages stay on this Wi-Fi · nothing goes online</div></div>`;
      return;
    }
    const isHost = g.host === state.id;
    const th = await bplus.groupThread(g.id);
    gThread = th; // cached for the file-options menu
    // 1.0.19: deletes queued for members who were offline or on an older app
    const pendDel = (g.members||[]).reduce((n,m)=>n+((m.pendingDeletes||[]).length),0);
    const pendRoles = (g.members||[]).filter(m=>m.pendingRoles).length;
    const selfAdmin = !isHost && Array.isArray(g.admins) && g.admins.includes(state.id);
    const head = (isHost
      ? `You created this group · ${((g.members||[]).filter(m=>m.joined).length)}/${(g.members||[]).length} joined`
      : (g.joined ? `${selfAdmin ? 'You are an admin · ' : ''}Host: ${esc(g.hostName||g.host)}` : 'Invited — join to take part'))
      + (isHost && pendDel ? ` · ${pendDel} delete${pendDel>1?'s':''} pending (member offline or older app)` : '')
      + (isHost && pendRoles ? ` · role sync pending` : '');
    el.innerHTML = `
      <div class="chathead">
        <div class="av" style="background:${colorFor(g.id)};flex:none">${esc((g.name||'?')[0].toUpperCase())}</div>
        <div><div class="nm">${esc(g.name)}</div><div class="st off">${head}</div></div>
        <div class="acts">${isHost ? `<div class="ric" title="Invite a paired device" onclick="groupInviteUi('${esc(g.id)}')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg></div>` : ''}
        ${!isHost && !g.joined ? `<span class="pill acc" onclick="groupJoinNow('${esc(g.id)}')">Join</span>` : ''}
        ${isHost || selfAdmin ? `<div class="ric" title="Group options" onclick="groupMenu('${esc(g.id)}', this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></div>` : ''}</div>
      </div>
      <div class="chatbody" id="chatbody">${th.map(m => renderGroupMsg(m)).join('') || '<div class="daytag">No messages yet</div>'}</div>
      <div class="inputbar" id="ginput"></div>`;
    if (!g.joined) {
      $('#ginput').innerHTML = '<div class="pair-note">Join the group to send messages or files</div>';
    } else {
      $('#ginput').innerHTML = `
        <div class="ibtn" onclick="groupAttach()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M20 11.5l-8.5 8.5a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L9.5 18a2 2 0 0 1-3-3l7.5-7.5"/></svg></div>
        <div class="field" contenteditable="true" id="gmsgfield" data-ph="Message the group"></div>
        <div class="sendbtn" onclick="groupSendNow()"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 11.5L21 3l-4.5 18-5-7-8.5-2.5z"/><path d="M11.5 14L21 3" stroke="#1E3A5F" stroke-width="1.4"/></svg></div>`;
      const f = $('#gmsgfield');
      f.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); groupSendNow(); } });
      f.focus();
    }
    chatScrollAfter();
  } else if (view === 'transfers') {
    el.innerHTML = `<div style="padding-top:14px;overflow:auto;flex:1" id="trwrap">${transfers.map(renderTransfer).join('') ||
      '<div class="empty"><div style="font-size:13.5px">Nothing moving right now</div></div>'}</div>`;
  } else if (view === 'library') {
    const files = [];
    for (const th of Object.values(state.threads || {})) for (const m of th) if (m.kind === 'file' && m.dir === 'in') files.push(m);
    files.sort((a,b) => b.ts - a.ts);
    el.innerHTML = `<div class="libgrid">${files.map(m => `
      <div class="libitem" onclick="bplus.openPath('${esc(m.path||'').replace(/\\/g,'\\\\')}')">
        ${isImage(m.name) && m.path ? `<img src="file:///${esc(m.path).replace(/\\/g,'/')}" style="width:100%;height:110px;object-fit:cover;border-radius:8px">` :
          `<div class="fic" style="width:100%;height:110px;border-radius:8px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="width:26px;height:26px"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v5h5"/></svg></div>`}
        <div class="ln">${esc(m.name)}</div><div class="ls">${fmtSize(m.size||0)} · ${new Date(m.ts).toLocaleDateString()}</div>
      </div>`).join('') || '<div class="empty" style="grid-column:1/-1"><div style="font-size:13.5px">No received files yet</div></div>'}</div>`;
  } else if (view === 'settings') {
    // 1.0.10 (Basem): one section per page, picked from the side list
    let card = '', label = '';
    if (setSec === 'profile') {
      label = 'Profile';
      card = `<div class="setcard setfade" id="profile-card"><div style="padding:14px;color:var(--dim);font-size:12.5px">Loading…</div></div>`;
    } else if (setSec === 'transfer') {
      label = 'Transfer';
      card = `<div class="setcard setfade">
        <div class="setrow"><div class="lab"><div class="t">Transfer mode</div><div class="s">Direct PC-to-phone over this Wi-Fi. Nothing is sent through the internet. Devices on a different network are not supported yet.</div></div>
          <div style="display:flex;gap:6px"><span class="pill acc">This Wi-Fi</span><span class="pill">Internet · soon</span></div></div>
        <div class="setrow"><div class="lab"><div class="t">Auto-retry failed sends</div><div class="s">A send that fails because the phone was unreachable tries again up to 2 times, then waits for a tap on Retry</div></div>
          <div class="toggle" id="autoretry" onclick="toggleAutoRetry()"><i></i></div></div>
        <div class="setrow"><div class="lab"><div class="t">Save received files to</div></div><div class="val">${esc(state.saveDir)}</div></div>
        <div class="setrow"><div class="lab"><div class="t">Auto-send from folder</div><div class="s">Coming in a later version</div></div><span class="pill">Soon</span></div>
      </div>`;
    } else if (setSec === 'updates') {
      label = 'Updates';
      card = `<div class="setcard setfade">
        <div class="setrow"><div class="lab"><div class="t">Current version</div></div><div class="val">v${esc(state.version)}</div></div>
        <div class="setrow"><div class="lab"><div class="t">Include test versions</div><div class="s">Pre-releases get the newest fixes first, less proven</div></div>
          <div class="toggle" id="testchan" onclick="toggleTestChannel()"><i></i></div></div>
        <div class="setrow"><div class="lab"><div class="t">App updates</div><div class="s" id="upd-status">One tap downloads and installs, only over HTTPS</div></div>
          <button class="savebtn" id="upd-btn" onclick="checkUpdates()">Check now</button></div>
        <div id="upd-extra"></div>
      </div>`;
    } else if (setSec === 'about') {
      label = 'About';
      card = `<div class="setcard setfade" id="set-about">
        <div class="aboutbox">
          <img src="assets/icon.png" style="width:64px;height:64px;border-radius:15px">
          <div class="anm">B+ Offline Share</div>
          <div class="avr">v${esc(state.version)} for Windows</div>
          <div class="dev">Developed by Basem Helmy (أبو عمر) · basem.sadoun@gmail.com</div>
          <div class="prayer">May God have mercy and forgiveness on my father (Helmi Saadoun)</div>
          <div class="abt-btns">
            <span class="abt-btn" onclick="bplus.openUrl('mailto:basem.sadoun@gmail.com')">Email me</span>
            <span class="abt-btn" onclick="bplus.openUrl('https://www.facebook.com/share/1Dc1WUNHUF/')">Facebook</span>
            <span class="abt-btn" onclick="bplus.openUrl('https://youtube.com/@basem.sadoun')">YouTube</span>
            <span class="abt-btn" onclick="bplus.openUrl('https://github.com/Bplus-Software')">GitHub</span>
          </div>
        </div>
      </div>`;
    } else {
      label = 'General';
      card = `<div class="setcard setfade">
        <div class="setrow"><div class="lab"><div class="t">Device name</div><div class="s">Shown to phones when pairing</div></div>
          <input class="nameedit" id="nameedit" value="${esc(state.name)}"><button class="savebtn" onclick="saveName()">Save</button></div>
        <div class="setrow"><div class="lab"><div class="t">Language</div></div><div style="display:flex;gap:6px">
          <span class="pill" id="lang-device" onclick="setLanguage('device')">Device language</span>
          <span class="pill" id="lang-ar" onclick="setLanguage('ar')">العربية</span>
          <span class="pill" id="lang-en" onclick="setLanguage('en')">English</span></div></div>
        <div class="setrow"><div class="lab"><div class="t">Theme</div></div><div style="display:flex;gap:6px">
          <span class="pill" id="th-light" onclick="setTheme('light')">Light</span><span class="pill acc" id="th-dark" onclick="setTheme('dark')">Dark</span></div></div>
        <div class="setrow"><div class="lab"><div class="t">Start with Windows</div><div class="s">Phones can reach this PC while it's on</div></div>
          <div class="toggle" id="autostart" onclick="toggleAutostart()"><i></i></div></div>
        <div class="setrow"><div class="lab"><div class="t">Start hidden in the tray</div><div class="s">At Windows sign-in nothing pops up - the app waits next to the clock and keeps receiving. Click the tray icon to open, right-click to exit.</div></div>
          <div class="toggle" id="starthidden" onclick="toggleStartHidden()"><i></i></div></div>
        <div class="setrow"><div class="lab"><div class="t">Developer mode</div><div class="s">Show diagnostics (Copy details) on files, transfers and the pair sheet, for tracing problems</div></div>
          <div class="toggle off" id="devmode" onclick="toggleDevMode()"><i></i></div></div>
      </div>`;
    }
    el.innerHTML = `<div class="setwrap" style="overflow:auto">
      <div class="seclabel" style="padding-left:2px">${label}</div>${card}</div>`;
    const as1 = $('#autostart'); if (as1) bplus.getAutostart().then(on => showAutostartState(as1, on)).catch(() => showAutostartState(as1, null));
    const sh1 = $('#starthidden'); if (sh1) bplus.getStartHidden().then(on => sh1.classList.toggle('off', !on));
    const dm1 = $('#devmode'); if (dm1) dm1.classList.toggle('off', !state.devMode);
    const tc = $('#testchan'); if (tc) bplus.getIncludeTestVersions().then(on => tc.classList.toggle('off', !on));
    const ar = $('#autoretry'); if (ar) ar.classList.toggle('off', state.autoRetry === false);
    bplus.getLanguageSetting().then(ls => { for (const k of ['device', 'ar', 'en']) { const p = $('#lang-' + k); if (p) p.classList.toggle('acc', k === ls); } });
    if (setSec === 'profile') bplus.getProfile().then(renderProfileCard);
  }
}

/* ---------- 1.0.4 own profile (centered photo, optional contact fields) ---------- */
function renderProfileCard(pr) {
  const c = $('#profile-card'); if (!c) return;
  const av = pr.photo
    ? `<div class="profav"><img class="avimg" src="data:image/jpeg;base64,${pr.photo}" alt=""></div>`
    : `<div class="profav"><div class="av big2" style="background:#4C8DFF">${esc((pr.name||'?')[0].toUpperCase())}</div></div>`;
  c.innerHTML = `<div class="profwrap">
      ${av}
      <button class="savebtn profphoto" onclick="changePhoto()">Change photo</button>
      <div class="setrow"><div class="lab"><div class="t">Name</div><div class="s">Shown to devices when pairing</div></div>
        <input class="nameedit" id="p-name" value="${esc(pr.name)}"></div>
      <div class="setrow"><div class="lab"><div class="t">Email <span class="opt">(optional)</span></div><div class="s">Show to accepted paired devices</div></div>
        <input class="nameedit" id="p-email" value="${esc(pr.email)}" placeholder="Not set">
        <div class="toggle ${pr.shareEmail?'':'off'}" id="p-semail" onclick="this.classList.toggle('off')"><i></i></div></div>
      <div class="setrow"><div class="lab"><div class="t">Phone <span class="opt">(optional)</span></div><div class="s">Show to accepted paired devices</div></div>
        <input class="nameedit" id="p-phone" value="${esc(pr.phone)}" placeholder="Not set">
        <div class="toggle ${pr.sharePhone?'':'off'}" id="p-sphone" onclick="this.classList.toggle('off')"><i></i></div></div>
      <button class="savebtn" style="width:100%;padding:10px" onclick="saveProfile()">Save profile</button>
    </div>`;
}
async function saveProfile() {
  const p = {
    name: $('#p-name').value.trim(), email: $('#p-email').value.trim(), phone: $('#p-phone').value.trim(),
    shareEmail: !$('#p-semail').classList.contains('off'), sharePhone: !$('#p-sphone').classList.contains('off')
  };
  const r = await bplus.saveProfile(p);
  if (r.ok) { if (p.name) { state.name = p.name; $('#my-avatar').textContent = p.name[0].toUpperCase(); } toast('Profile saved'); showView('chats'); }
  else toast(r.reason || 'Could not save the profile');
}
async function changePhoto() {
  const r = await bplus.pickPhoto();
  if (r.ok) { toast('Photo saved'); renderProfileCard(await bplus.getProfile()); }
  else if (r.reason) toast(r.reason);
}

function tickHtml(m) {
  // v2 states: queued/sending (clock), sent (legacy single tick), delivered
  // (double gray), read (double blue), failed / canceled (explicit).
  const s = m.status || 'sent'; // pre-1.0.1 outbound messages are legacy sent
  if (s === 'queued' || s === 'sending') return ' <svg class="ticks dim" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7" cy="7" r="5.6"/><path d="M7 4.2V7l1.9 1.2"/></svg>';
  if (s === 'failed') return ' <span class="st-fail" title="Will retry automatically">Failed</span>';
  if (s === 'canceled') return ' <span class="st-cancel">Canceled</span>';
  if (s === 'sent') return ' <svg class="ticks dim" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1.5 6.5l3 3L10.5 3"/></svg>';
  const cls = s === 'read' ? 'ticks read' : 'ticks dim';
  return ` <svg class="${cls}" viewBox="0 0 18 12" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1 6.5l3 3L10 3M8 6.5l3 3L17 3"/></svg>`;
}
function msgKey(m) { return m.ts + ':' + m.name; }
// 1.0.14: clickable links in chat text. Tokenize the RAW text, escape every
// part, and wrap only http/https URLs; the URL reaches the handler via
// encodeURIComponent, so message text can never inject markup or handlers.
const URL_RE = /https?:\/\/[^\s<>"'()\[\]{}]+/gi;
function linkify(text) {
  const s = String(text || '');
  let out = '', last = 0;
  for (const mt of s.matchAll(URL_RE)) {
    let url = mt[0];
    // trim trailing punctuation that was never meant to be part of the link
    const trail = url.match(/[.,;:!?»›"']+$/) || url.match(/[)\]]+$/);
    let tail = '';
    if (trail) { tail = trail[0]; url = url.slice(0, -trail[0].length); }
    out += esc(s.slice(last, mt.index));
    out += `<a href="#" class="msglink" onclick="event.preventDefault();event.stopPropagation();bplus.openUrl(decodeURIComponent('${encodeURIComponent(url).replace(/'/g, '%27')}'));return false">${esc(url)}</a>${esc(tail)}`;
    last = mt.index + mt[0].length;
  }
  return out + esc(s.slice(last));
}
function renderMsg(m) {
  const t = `<div class="mt">${fmtTime(m.ts)}${m.dir==='out'?tickHtml(m):''}</div>`;
  if (m.kind === 'text') {
    // 1.0.19: text messages get an options button too (Forward)
    const tdots = `<div class="msgdots" title="Message options" onclick="event.stopPropagation();textMenu(${m.ts},this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></div>`;
    const pad = m.dir==='out' ? 'padding-left:26px' : 'padding-right:26px';
    const rfail = m.recallFailed ? `<div style="color:var(--danger);font-size:11px;margin-top:2px">Delete for everyone not confirmed</div>` : '';
    return `<div class="msg ${m.dir==='out'?'out':'in'}" style="${pad}" oncontextmenu="event.preventDefault();textMenu(${m.ts},this)">${linkify(m.text)}${tdots}${t}${rfail}</div>`;
  }
  const key = msgKey(m), canAct = !!m.path;
  const sel = selMode && canAct;
  const chk = sel ? `<span class="selchk ${selSet.has(key)?'on':''}"></span>` : '';
  const selCls = sel && selSet.has(key) ? ' selon' : '';
  const ctx = canAct ? ` oncontextmenu="event.preventDefault();fileMenu(${m.ts},this)"` : '';
  // 1.0.10: visible three-dots button opens the same menu as right-click (right-click still works)
  const dots = canAct ? `<div class="msgdots" title="File options" onclick="event.stopPropagation();fileMenu(${m.ts},this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></div>` : '';
  const p = (m.path||'').replace(/\\/g,'\\\\');
  const click = sel ? `toggleSel('${esc(key)}')` : `bplus.openPath('${p}')`;
  if (isImage(m.name) && m.dir === 'in' && m.path)
    return `<div class="msg in${selCls}" style="padding:8px"${ctx}><div class="imgmsg" style="padding:0"><img src="file:///${esc(m.path).replace(/\\/g,'/')}" style="width:100%;height:100%;object-fit:cover" onclick="${click}"></div>${chk}${dots}${t}</div>`;
  const rfail = m.recallFailed ? `<div style="color:var(--danger);font-size:11px;margin-top:2px">Delete for everyone not confirmed</div>` : '';
  return `<div class="msg ${m.dir==='out'?'out':'in'}${selCls}" style="padding:8px"${ctx}>
    <div class="filecard"><div class="fic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v5h5"/></svg></div>
    <div class="fmeta"><div class="fnm">${esc(m.name)}</div><div class="fsz">${fmtSize(m.size||0)}</div></div>
    ${m.path?`<div class="dlbtn" onclick="${click}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v10M7 11l5 5 5-5M4 20h16"/></svg></div>`:''}</div>${chk}${dots}${t}${rfail}</div>`;
}

function renderTransfer(tr, i) {
  const pct = tr.total ? Math.round(100 * tr.sent / tr.total) : 0;
  const cls = tr.failed ? 'style="background:var(--danger)"' : tr.done ? 'class="done"' : '';
  const stat = tr.failed ? `<span style="color:var(--danger)">${esc(tr.status||'Failed')}</span>` :
    tr.done ? `<span class="ok">${esc(tr.status||'Done')}</span>` :
    tr.retrying ? `<span>Retrying (attempt ${tr.attempt || 2})…</span>` :
    `<span>${fmtSize(tr.sent)} of ${fmtSize(tr.total)}${tr.speed ? ' · ' + esc(tr.speed) : ''}</span>`;
  const retry = tr.failed && tr.path && tr.peerId ? `<span class="pill acc" style="cursor:pointer" onclick="retryTransfer(${i})">Retry</span>` :
    !tr.done && tr.id ? `<span class="pill" style="cursor:pointer;color:var(--danger)" onclick="cancelTransfer(${i})">Cancel</span>` : '<span></span>';
  const dev = state.devMode && tr.failed ? `<span class="pill" style="cursor:pointer" onclick="copyTransferDetails(${i})">Copy details</span>` : '';
  return `<div class="trcard"><div class="trtop">
    <div class="fic ${tr.done?'green':tr.failed?'orange':''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v5h5"/></svg></div>
    <div class="trmeta"><div class="fnm">${esc(tr.name)}</div><div class="trsub">${esc(tr.dir)} ${esc(tr.peer)} · ${fmtSize(tr.total)}</div></div>
    <div class="trpct" ${tr.failed?'style="color:var(--danger)"':tr.done?'style="color:var(--green)"':''}>${tr.failed?'Failed':tr.done?'Done':pct+'%'}</div></div>
    <div class="trbar"><i ${cls} style="width:${tr.done?100:pct}%"></i></div>
    <div class="trstat">${stat}${retry}${dev}</div></div>`;
}
function cancelTransfer(i) {
  const tr = transfers[i];
  if (tr && tr.id && !tr.done && !tr.failed) { tr.status = 'Cancelling…'; bplus.cancelSend(tr.peerId, tr.id); }
}
async function retryTransfer(i) {
  const tr = transfers[i];
  if (!tr || !tr.failed || !tr.path || !tr.peerId) return;
  transfers.splice(i, 1);
  transfers.unshift({ name: tr.name, total: tr.total, sent: 0, dir: 'Sending to', peer: tr.peer, path: tr.path, peerId: tr.peerId, _t0: Date.now() });
  render();
  const r = await bplus.sendFiles(tr.peerId, [tr.path]);
  if (r.ok && r.results && r.results[0] && r.results[0].ok) {
    state.threads[tr.peerId] = state.threads[tr.peerId] || [];
    state.threads[tr.peerId].push(r.results[0].msg);
    renderList(); render();
  }
}

/* ---------- actions ---------- */
function selectPeer(id) { selected = id; unread[id] = 0; selMode = false; selSet = new Set(); renderList(); render(); }

async function sendNow() {
  const sp = state.peers[selected];
  if (sp && sp.unpaired) { toast('Not paired · pair again to send'); return; }
  const f = $('#msgfield'); const text = f.innerText.trim();
  if (!text || !selected) return;
  f.innerText = '';
  const r = await bplus.sendText(selected, text);
  if (r.ok) {
    state.threads[selected] = state.threads[selected] || []; state.threads[selected].push(r.msg);
    if (online[selected] === 'offline') toast('Device offline — the message will deliver automatically when it\'s back');
    renderList(); render();
  } else { toast(r.reason || 'Could not send'); f.innerText = text; }
}

/* ---------- device info + removal ---------- */
let confirmRm = null;
function rowMenu(id, anchor) {
  closeRowMenu();
  const p = state.peers[id]; if (!p) return;
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML = (p.unpaired ? `<div class="cmitem" onclick="closeRowMenu();rePair('${esc(id)}')">Pair</div>` : `<div class="cmitem" onclick="closeRowMenu();deviceInfo('${esc(id)}')">Unpair</div>`)
    + `<div class="cmitem danger" onclick="closeRowMenu();deviceInfo('${esc(id)}','remove')">Remove from list</div>`;
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 180)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 60) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
function closeRowMenu() { const m = $('#row-menu'); if (m) m.remove(); }
// 1.0.25: Esc dismisses whatever popup is open: context menu, emoji panel, dialog.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const m = $('#row-menu'); if (m) { closeRowMenu(); return; }
  const ep = $('#emoji-pop'); if (ep && ep.style.display === 'grid') { closeEmoji(); return; }
  const ov = $('#pair-overlay'); if (ov && ov.style.display === 'flex') closePair();
});
// 1.0.25: tapping the dim outside a dialog dismisses it (Android outside-tap parity).
$('#pair-overlay').addEventListener('click', e => { if (e.target === e.currentTarget) closePair(); });

/* ---------- file options: open / show / save a copy / select / delete ---------- */
function findMsg(ts) { return ((state.threads||{})[selected]||[]).find(x => x.kind==='file' && x.ts===ts); }
function findAnyMsg(ts) { return ((state.threads||{})[selected]||[]).find(x => x.ts===ts); }
// 1.0.19: text-message menu (Forward)
function textMenu(ts, anchor) {
  closeRowMenu();
  const m = findAnyMsg(ts); if (!m || m.kind !== 'text') return;
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML = `<div class="cmitem" onclick="closeRowMenu();forwardText(${ts})">Forward…</div>`+
    (trackable(m) ? `<div class="cmitem danger" onclick="closeRowMenu();askRecall(${ts})">Delete for everyone</div>` : '');
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 120) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
function forwardText(ts) {
  const m = findAnyMsg(ts); if (!m) return;
  forwardPicker({ kind: 'text', text: m.text || '', fromPeer: selected });
}
function forwardFile(ts) {
  const m = findMsg(ts); if (!m || !m.path) return toast('The local file is gone');
  forwardPicker({ kind: 'file', path: m.path, name: m.name, fromPeer: selected });
}
// 1.0.19: Forward picker - every joined group + every paired device, one tap.
// Forwarding is a fresh local resend to the picked target (same on Android).
// 1.0.25: Android parity - the source chat's own device/group is a valid
// target too (Android ForwardAction lists every peer and joined group). The
// old exclusion left single-device users with an empty picker: Forward looked
// broken when the only paired device was the chat you forwarded from.
let fwdPayload = null;
function forwardPicker(p) {
  fwdPayload = p;
  const ov = $('#pair-overlay');
  const devs = peerList().filter(x => !x.unpaired);
  const grps = (state.groups || []).filter(g => g.joined && !g.deleted);
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Forward to…</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      ${grps.length ? '<div class="seclabel" style="padding:2px 0 6px">Groups</div>' + grps.map(g => `
        <div class="row" style="cursor:pointer" onclick="doForward('g','${esc(g.id)}')">
          <div class="av" style="background:${colorFor(g.id)}">${esc((g.name||'?')[0].toUpperCase())}</div>
          <div class="mid"><div class="nm">${esc(g.name)}</div><div class="pv">Group</div></div>
        </div>`).join('') : ''}
      ${devs.length ? '<div class="seclabel" style="padding:8px 0 6px">Devices</div>' + devs.map(x => `
        <div class="row" style="cursor:pointer" onclick="doForward('d','${esc(x.id)}')">
          ${avDiv(x)}<div class="mid"><div class="nm">${esc(x.name)}</div><div class="pv">Device</div></div>
        </div>`).join('') : ''}
      ${!grps.length && !devs.length ? '<div style="color:var(--dim);font-size:13px">Pair a device to start chatting.</div>' : ''}
    </div></div>`;
  ov.style.display = 'flex';
}
async function doForward(kind, id) {
  const p = fwdPayload; fwdPayload = null; closePair();
  if (!p) return;
  if (p.kind === 'file' && !p.path) return toast('The local file is gone');
  if (kind === 'g') {
    const r = p.kind === 'file' ? await bplus.groupSendFile(id, p.path) : await bplus.groupSendText(id, p.text);
    if (!r.ok) { toast(r.error || 'Forward failed'); return; }
  } else if (p.kind === 'file') {
    toast('Sending ' + (p.name || 'file') + '…');
    const r = await bplus.sendFiles(id, [p.path], true); // Forward: fresh wire/key pair (Android parity)
    if (!(r.ok && r.results && r.results[0] && r.results[0].ok)) { toast((r.results && r.results[0] && r.results[0].reason) || 'Forward failed'); return; }
    state.threads[id] = state.threads[id] || [];
    state.threads[id].push(r.results[0].msg);
  } else {
    const r = await bplus.sendText(id, p.text);
    if (!r.ok) { toast(r.reason || 'Forward failed'); return; }
    state.threads[id] = state.threads[id] || [];
    state.threads[id].push(r.msg);
  }
  toast('Forwarded'); renderList(); render();
}
// 1.0.23: Delete for everyone is offered on items you sent that carry a
// tracked wire/key pair (Android RecallAction gate parity).
function trackable(m) { return m && m.dir === 'out' && /^[a-f0-9]{64}$/.test(m.wire || '') && /^[a-f0-9]{64}$/.test(m.key || ''); }
// 1.0.24: chat header options menu (Android ChatActions parity). Removing
// records never removes disk files; the other device is never touched.
function chatMenu(anchorEl) {
  closeRowMenu();
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML =
    `<div class="cmitem" onclick="closeRowMenu();askClearChat(true)">Remove all file cards from this chat</div>`+
    `<div class="cmitem" onclick="closeRowMenu();askClearChat(false)">Clear this conversation on this PC</div>`+
    `<div class="cmitem" onclick="closeRowMenu();sendAllChatFiles()">Send all chat files to another device</div>`;
  document.body.appendChild(menu);
  const r = anchorEl.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.right - 230, window.innerWidth - 240)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 190) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
function askClearChat(filesOnly) {
  const th = (state.threads || {})[selected] || [];
  if (!th.length) return toast('Nothing to clear');
  confirmDlg(filesOnly ? 'Remove all file cards from this chat?' : 'Clear this conversation on this PC?',
    filesOnly ? 'File cards are removed on this PC only. Text messages, actual disk files and other devices stay unchanged. This is not disk-file deletion.'
              : 'Every message and file card in this conversation is removed on this PC. Actual disk files, pairing and other devices stay unchanged.',
    filesOnly ? 'Remove' : 'Clear', async () => {
      await bplus.clearChat(selected, filesOnly);
      state = await bplus.getState();
      renderList(); render();
      toast(filesOnly ? 'File cards removed' : 'Conversation cleared');
    });
}
// 1.0.24: Android send_all_files parity - resend every chat file to one other
// paired device. Aborts naming the first file whose local copy is gone.
async function sendAllChatFiles() {
  const ms = ((state.threads || {})[selected] || []).filter(m => m.kind === 'file' && m.path);
  if (!ms.length) return toast('No file cards in this chat');
  const missing = await bplus.firstMissingPath(ms.map(m => m.path));
  if (missing) return infoDlg('Send all chat files', 'The local copy of ' + missing + ' is gone, so the batch was not sent.');
  const devs = peerList().filter(x => !x.unpaired && x.id !== selected);
  if (!devs.length) return toast('No other paired device');
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Send all chat files to…</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">${devs.map(d => `
      <div class="row" style="cursor:pointer" onclick="sendAllTo('${esc(d.id)}')">
        <div class="av" style="background:${colorFor(d.id)}">${esc((d.name || '?')[0].toUpperCase())}</div>
        <div style="flex:1"><div class="fnm">${esc(d.name)}</div></div></div>`).join('')}</div></div>`;
  ov.style.display = 'flex';
  window._sendAllPaths = ms.map(m => m.path);
}
async function sendAllTo(id) {
  closePair();
  const d = state.peers[id]; if (!d || !window._sendAllPaths) return;
  const paths = window._sendAllPaths; window._sendAllPaths = null;
  confirmDlg('Send all chat files', 'Send copies of ' + paths.length + ' chat file entries to ' + d.name + '? Originals and cards stay here. Repeated entries may send duplicate copies.',
    'Send now', async () => {
      const r = await bplus.sendFiles(id, paths, true);
      const ok = (r.results || []).filter(x => x.ok).length;
      state = await bplus.getState();
      renderList(); render();
      toast('Sent ' + ok + ' of ' + paths.length + ' files');
    });
}
function fileMenu(ts, anchorEl) {
  closeRowMenu();
  const m = findMsg(ts); if (!m || !m.path) return;
  const p = m.path.replace(/\\/g,'\\\\');
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML =
    `<div class="cmitem" onclick="closeRowMenu();bplus.openPath('${p}')">Open</div>`+
    `<div class="cmitem" onclick="closeRowMenu();bplus.showInFolder('${p}')">Show in folder</div>`+
    `<div class="cmitem" onclick="closeRowMenu();saveCopy(${ts})">Save a copy to…</div>`+
    `<div class="cmitem" onclick="closeRowMenu();forwardFile(${ts})">Forward…</div>`+
    (state.devMode ? `<div class="cmitem" onclick="closeRowMenu();copyFileDetails(${ts})">Copy details</div>` : '')+
    `<div class="cmitem" onclick="closeRowMenu();enterSelect(${ts})">Select</div>`+
    (trackable(m) ? `<div class="cmitem danger" onclick="closeRowMenu();askRecall(${ts})">Delete for everyone</div>` : '')+
    `<div class="cmitem danger" onclick="closeRowMenu();askDeleteFiles([${ts}])">Delete</div>`;
  document.body.appendChild(menu);
  const r = anchorEl.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 180) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
async function saveCopy(ts) {
  const m = findMsg(ts); if (!m) return;
  const r = await bplus.saveFileAs(m.path, m.name);
  if (r.ok) toast('Saved a copy to ' + r.dest);
  else if (!r.canceled) toast('Could not save: ' + (r.error || ''));
}
// 1.0.22 developer mode: file diagnostics for tracing (Android parity).
function copyFileDetails(ts) {
  const m = findMsg(ts); if (!m) return;
  const lines = [
    'B+ Offline Share ' + (state.version || '') + ' (Windows)',
    'file: ' + (m.name || ''),
    'size: ' + (m.size || 0) + ' bytes',
    'direction: ' + (m.dir || ''),
    'status: ' + (m.status || m.state || ''),
    'path: ' + (m.path || ''),
    'time: ' + new Date(m.ts || 0).toISOString()
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Details copied'), () => toast('Could not copy'));
}
function enterSelect(ts) { selMode = true; selSet = new Set(); const m = findMsg(ts); if (m) selSet.add(msgKey(m)); render(); }
function toggleSel(key) { if (selSet.has(key)) selSet.delete(key); else selSet.add(key); render(); }
function exitSelect() { selMode = false; selSet = new Set(); render(); }
function selectedMsgs() { return ((state.threads||{})[selected]||[]).filter(m => m.kind==='file' && m.path && selSet.has(msgKey(m))); }
async function saveSelected() {
  const ms = selectedMsgs(); if (!ms.length) return;
  const r = await bplus.saveFilesToFolder(ms.map(m => ({ path: m.path, name: m.name })));
  if (r.ok) { exitSelect(); toast(r.count + ' file(s) saved to ' + r.dest + (r.failed ? ' · ' + r.failed + ' failed' : '')); }
  else if (!r.canceled) toast('Could not save: ' + (r.error || ''));
}
function askDeleteFiles(tss) {
  const ms = tss ? tss.map(findMsg).filter(Boolean) : selectedMsgs();
  if (!ms.length) return;
  const names = ms.length === 1 ? ms[0].name : ms.length + ' files';
  confirmDlg('Delete ' + names + '?',
    'The local ' + (ms.length === 1 ? 'copy goes' : 'copies go') + ' to the Recycle Bin and the message is removed from this chat. The other device keeps its copy.',
    'Delete', async () => {
      let ok = 0, fail = 0;
      for (const m of ms) { const r = await bplus.deleteFileMessage(selected, m.ts, m.name, m.path); if (r.ok) ok++; else fail++; }
      state = await bplus.getState();
      exitSelect();
      toast(ok + ' deleted' + (fail ? ' · ' + fail + ' failed' : ''));
    });
}
// 1.0.23: Delete for everyone (Android RecallAction parity). Only an exact
// 'deleted' removes the row; anything else keeps it, marks it not-confirmed,
// and shows a failure dialog with details + Copy details inside.
function askRecall(ts) {
  const m = findAnyMsg(ts); if (!m || !trackable(m)) return;
  const what = m.kind === 'text' ? 'message' : 'file';
  confirmDlg('Delete for everyone?',
    'Delete this ' + what + ' on both devices' + (m.kind === 'file' ? ' and its B+ Offline Share received copy on the other device' : '') + '? Your original stays here. This cannot be undone.',
    'Delete for everyone', async () => {
      const r = await bplus.recallMessage(selected, m.ts);
      if (r.ok) {
        const th = (state.threads[selected] || []); const i = th.findIndex(x => x.ts === m.ts); if (i >= 0) th.splice(i, 1);
        renderList(); render(); toast('Deleted on both devices');
      } else {
        m.recallFailed = true; render();
        recallFailDlg(m, String(r.detail || 'unknown error'));
      }
    });
}
function recallFailDlg(m, detail) {
  const label = m.kind === 'text' ? 'message' : (m.name || 'file');
  const details = label + ': ' + detail;
  let hint = '';
  if (detail.indexOf('status=unknown') >= 0) hint = 'The other device has no saved receipt for this item. Old files cannot be matched safely by name. Send it again after both apps are updated to 1.0.23.';
  else if (detail.indexOf('HTTP 404') >= 0) hint = 'The other device does not support this request. Update both apps to 1.0.23 and retry.';
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Delete for everyone</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody"><div class="qrsub" style="margin:10px 0">Deleted on both devices: 0. Not confirmed: 1. Unconfirmed items stay in this chat. The other device may be offline, outdated, or unable to delete the file. Try again or choose Delete.${hint ? '<br><br>' + esc(hint) : ''}</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--text);border:1px solid var(--border)" id="cfcopy">Copy details</button>
        <button class="savebtn" style="flex:1" onclick="closePair()">OK</button>
      </div></div></div>`;
  ov.style.display = 'flex';
  $('#cfcopy').onclick = () => { navigator.clipboard.writeText(details).then(() => toast('Details copied'), () => toast('Could not copy')); };
}
// 1.0.24: single-button informational dialog (Android AppDialog OK parity).
function infoDlg(title, body) {
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>${esc(title)}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody"><div class="qrsub" style="margin:10px 0">${esc(body)}</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1" onclick="closePair()">OK</button>
      </div></div></div>`;
  ov.style.display = 'flex';
}
function confirmDlg(title, body, okLabel, onOk) {
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>${esc(title)}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody"><div class="qrsub" style="margin:10px 0">${esc(body)}</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--text);border:1px solid var(--border)" onclick="closePair()">Cancel</button>
        <button class="savebtn" style="flex:1;background:var(--danger)" id="cfok">${esc(okLabel)}</button>
      </div></div></div>`;
  ov.style.display = 'flex';
  $('#cfok').onclick = async () => { closePair(); await onOk(); };
}
function deviceInfo(id, mode) {
  id = id || selected;
  const p = state.peers[id]; if (!p) return;
  const ov = $('#pair-overlay');
  const head = `<div class="dlghead"><h3>${esc(p.name)}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>`;
  const row = `<div class="devrow"><div class="av" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}</div>
        <div style="flex:1"><div class="fnm">${esc(p.name)}${p.unpaired ? ' <span class="unpaired">Not paired</span>' : ''}</div>
        <div class="fsz">${esc(p.ip||'')} · ${p.unpaired ? 'not paired' : 'paired ' + (p.pairedAt?new Date(p.pairedAt).toLocaleDateString():'')}</div></div></div>`;
  let body;
  if (mode === 'remove') {
    body = `<div class="qrsub" style="margin:10px 0">Delete ${esc(p.name)} and its whole chat from this PC? The device disappears from your list. This cannot be undone. The other device keeps its own copy.</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--text);border:1px solid var(--border)" onclick="closePair()">Cancel</button>
        <button class="savebtn" style="flex:1;background:var(--danger)" id="delbtn" onclick="deleteDevice('${esc(p.id)}')">Remove from list</button>
      </div>`;
  } else if (p.unpaired) {
    body = `<div class="qrsub" style="margin:10px 0">This device is not paired. Local chats and files stay. Pairing again is a fresh pairing on both sides: the old key is never reused, and ${esc(p.name)} must accept on that device. Nothing reconnects silently.</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--danger);border:1px solid var(--border)" onclick="deviceInfo('${esc(p.id)}','remove')">Remove from list</button>
        <button class="savebtn" style="flex:1" onclick="rePair('${esc(p.id)}')">Pair</button>
      </div>`;
  } else {
    body = `<div class="qrsub" style="margin:10px 0">Unpair this device and stop pending messages? The device stays in your list as Not paired. Local chats and files stay. The other device is not erased. Pair again to reconnect.</div>
      <div style="display:flex;gap:8px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--text);border:1px solid var(--border)" onclick="closePair()">Cancel</button>
        <button class="savebtn" style="flex:1;background:var(--danger)" id="rmbtn" onclick="removePeer('${esc(p.id)}')">Unpair</button>
      </div>`;
  }
  ov.innerHTML = `<div class="dialog">${head}<div class="dlgbody">${row}${body}</div></div>`;
  ov.style.display = 'flex';
}
async function removePeer(id) {
  if (confirmRm !== id) {
    confirmRm = id;
    const b = $('#rmbtn'); if (b) b.textContent = 'Tap again to confirm';
    setTimeout(() => { confirmRm = null; const b2 = $('#rmbtn'); if (b2) b2.textContent = 'Unpair'; }, 4000);
    return;
  }
  const r = await bplus.removePeer(id);
  if (r.ok) {
    confirmRm = null;
    // the device stays listed as a token-free archived row with the badge
    if (state.peers[id]) { state.peers[id] = Object.assign({}, state.peers[id], { unpaired: true }); delete state.peers[id].token; }
    delete online[id];
    closePair();
    toast(r.delivered ? 'Device unpaired' : "Unpaired here; the other device will be told when it's reachable");
    renderList(); render();
  } else toast('Could not unpair the device');
}
let confirmDel = null;
async function deleteDevice(id) {
  if (confirmDel !== id) {
    confirmDel = id;
    const b = $('#delbtn'); if (b) b.textContent = 'Tap again to confirm';
    setTimeout(() => { confirmDel = null; const b2 = $('#delbtn'); if (b2) b2.textContent = 'Remove from list'; }, 4000);
    return;
  }
  const r = await bplus.deleteDevice(id);
  if (r.ok) {
    confirmDel = null;
    delete state.peers[id];
    delete online[id];
    delete unread[id];
    delete state.threads[id];
    if (selected === id) selected = null;
    closePair(); toast('Device removed from list'); renderList(); render();
  } else toast('Could not remove the device');
}

/* ---------- read receipts: only when rows are visible in the active chat ---------- */
function markVisibleRead() {
  if (view !== 'chats' || !selected || !document.hasFocus()) return;
  const th = (state.threads || {})[selected] || [];
  const wires = th.filter(m => m.dir === 'in' && m.kind === 'text' && m.wire && !markedRead.has(m.wire)).map(m => m.wire);
  if (!wires.length) return;
  wires.forEach(w => markedRead.add(w));
  bplus.markRead(selected, wires);
}
window.addEventListener('focus', markVisibleRead);

// every file path (picker or drag-drop) passes through this confirmation first
let pendingSend = null;
function confirmSend(paths) {
  const p = state.peers[selected]; if (!p || !paths.length) return;
  if (p.unpaired) { toast('Not paired · pair again to send'); return; }
  pendingSend = paths;
  const names = paths.map(x => x.split(/[\\/]/).pop());
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>${paths.length === 1 ? 'Send this file' : 'Send ' + paths.length + ' files'} to ${esc(p.name)}?</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      <div class="sendlist">${names.map(n => `<div class="sendfile"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v5h5"/></svg><span>${esc(n)}</span></div>`).join('')}</div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="savebtn" style="flex:1;background:var(--card);color:var(--text);border:1px solid var(--border)" onclick="closePair()">Cancel</button>
        <button class="savebtn" style="flex:1" onclick="doSendFiles()">Send</button>
      </div>
    </div></div>`;
  ov.style.display = 'flex';
}
async function doSendFiles() {
  const paths = pendingSend; pendingSend = null;
  closePair();
  if (!paths || !paths.length || !selected) return;
  const ap = state.peers[selected];
  if (ap && ap.unpaired) { toast('Not paired · pair again to send'); return; }
  toast('Sending ' + paths.length + (paths.length === 1 ? ' file…' : ' files…'));
  for (const p of paths) transfers.unshift({ name: p.split(/[\\/]/).pop(), total: 0, sent: 0, dir: 'Sending to', peer: state.peers[selected].name, path: p, peerId: selected, _t0: Date.now() });
  const r = await bplus.sendFiles(selected, paths);
  if (r.ok) {
    state.threads[selected] = state.threads[selected] || [];
    for (const res of r.results) if (res.ok) state.threads[selected].push(res.msg);
    renderList(); render();
  } else {
    const bad = (r.results || []).find(x => !x.ok);
    toast(bad ? bad.reason : 'Some files failed');
    render();
  }
}
async function attachFiles() {
  closeEmoji();
  if (!selected) return;
  const ap = state.peers[selected];
  if (ap && ap.unpaired) { toast('Not paired · pair again to send'); return; }
  const paths = await bplus.pickFiles();
  if (!paths.length) return;
  confirmSend(paths);
}
function closeEmoji() { const p = $('#emoji-pop'); if (p) p.style.display = 'none'; }
function toggleEmoji() {
  const pop = $('#emoji-pop');
  if (pop.style.display === 'grid') { pop.style.display = 'none'; return; }
  pop.innerHTML = EMOJI.map(e => `<span onclick="insertEmoji('${e}')">${e}</span>`).join('');
  pop.style.display = 'grid';
  // 1.0.25 (Basem): tapping anywhere else closes the panel, same as menus
  setTimeout(() => document.addEventListener('click', closeEmoji, { once: true }), 0);
}
function insertEmoji(e) {
  const f = $('#msgfield'); if (f) { f.innerText += e; f.focus(); }
  $('#emoji-pop').style.display = 'none';
}

function settingSaveFailed() { toast('Could not save the setting'); }
async function saveName() {
  try {
    const r = await bplus.setName($('#nameedit').value);
    if (!r?.ok) return settingSaveFailed();
    state.name = r.name; $('#my-avatar').textContent = r.name[0].toUpperCase(); toast('Device name saved');
  } catch (_) { settingSaveFailed(); }
}
let languagePending = false;
async function setLanguage(l) {
  if (languagePending) return;
  languagePending = true;
  try {
    if (l === await bplus.getLanguageSetting()) return;
    const result = await bplus.setLanguage(l);
    if (!result?.ok || !['ar', 'en'].includes(result.language)) return settingSaveFailed();
    const url = new URL(location.href);
    url.searchParams.set('lang', result.language);
    if (url.href === location.href) location.reload();
    else location.replace(url.href);
  } catch (_) { settingSaveFailed(); }
  finally { languagePending = false; }
}
function setTheme(t) {
  document.documentElement.classList.toggle('light', t === 'light');
  $('#th-light').classList.toggle('acc', t === 'light');
  $('#th-dark').classList.toggle('acc', t === 'dark');
}
let autostartPending = false;
function showAutostartState(el, on) {
  if (!el) return;
  el.dataset.effective = typeof on === 'boolean' ? String(on) : 'unknown';
  el.classList.toggle('off', on !== true);
  el.style.opacity = on === null ? '0.55' : '';
  el.title = on === null ? 'Windows startup status could not be verified' : '';
}
async function changeAutostart(on) {
  if (autostartPending) return;
  autostartPending = true;
  try {
    const r = await bplus.setAutostart(on);
    showAutostartState($('#autostart'), r?.effective ?? null);
    if (!r?.ok) settingSaveFailed();
  } catch (_) { showAutostartState($('#autostart'), null); settingSaveFailed(); }
  finally { autostartPending = false; }
}
function toggleAutostart() {
  const el = $('#autostart');
  if (el) void changeAutostart(el.dataset.effective !== 'true');
}
const settingsPending = new Set();
async function saveToggle(id, write, applied) {
  const el = $('#' + id);
  if (!el || settingsPending.has(id)) return;
  const on = el.classList.contains('off');
  settingsPending.add(id);
  try {
    const result = await write(on);
    if (!result?.ok) return settingSaveFailed();
    $('#' + id)?.classList.toggle('off', !on);
    if (applied) applied(on);
  } catch (_) { settingSaveFailed(); }
  finally { settingsPending.delete(id); }
}
function toggleStartHidden() {
  return saveToggle('starthidden', on => bplus.setStartHidden(on), on => {
    if (on && $('#autostart')?.dataset.effective === 'false') void changeAutostart(true);
  });
}
function toggleDevMode() {
  return saveToggle('devmode', on => bplus.setDevMode(on), on => { state.devMode = on; });
}
function copyTransferDetails(i) {
  const tr = transfers[i]; if (!tr) return;
  const lines = [
    'B+ Offline Share ' + (state.version || ''),
    'file: ' + (tr.name || ''),
    'to: ' + (tr.peer || '') + ' (' + (tr.peerId || '') + ')',
    'status: ' + (tr.status || ''),
    'size: ' + (tr.total || 0) + ' bytes, sent ' + (tr.sent || 0),
    'path: ' + (tr.path || '')
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Details copied'), () => toast('Could not copy'));
}
function groupCopyDetails(id) {
  const m = (gThread || []).find(x => x && x.id === id); if (!m) return;
  const g = (state.groups || []).find(x => x.id === selGroup);
  const lines = [
    'B+ Offline Share ' + (state.version || '') + ' (Windows)',
    'group: ' + (g ? g.name : '') + ' (' + selGroup + ')',
    'file: ' + (m.name || ''),
    'size: ' + (m.size || 0) + ' bytes',
    'from: ' + (m.senderName || m.sender || '') + (m.me ? ' (me)' : ''),
    'state: ' + (m.state || '') + (m.deleted ? ' deleted' : '') + (m.deletedLocal ? ' deleted-local' : ''),
    'path: ' + (m.path || ''),
    'id: ' + m.id,
    'time: ' + new Date(m.ts || 0).toISOString()
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Details copied'), () => toast('Could not copy'));
}

/* ---------- pairing dialog ---------- */
// 1.0.15: one-tap diagnostics for discovery problems (no secrets)
async function copyPairDetails() {
  try {
    const d = await bplus.pairDiagnostics();
    const lines = [
      'B+ Offline Share ' + d.version,
      'chosen IP: ' + d.chosenIp + ' (port ' + d.port + ')',
      'interfaces: ' + d.interfaces.map(i => i.name + '=' + i.address + (i.virtual ? ' [virtual, skipped]' : '')).join(', '),
      'sweeps: ' + d.sweepPrefixes.map(p => p + '.*').join(', '),
      'pair sheet open (nearby gate): ' + (d.nearbyOpen ? 'yes' : 'no'),
      'mDNS advertising: ' + (d.mdnsActive ? 'yes' : 'no'),
      'paired devices: ' + d.pairedDevices
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    toast('Details copied - paste them in the chat');
  } catch (e) { toast('Could not copy details'); }
}
// 1.0.25: named re-pair sheet for an unpaired device (Android re-pair
// parity). Same wire flows as a first pairing, locked to the saved device id.
let pairTargetId = null;
function rePair(id) {
  const p = state.peers[id]; if (!p || !p.unpaired) return;
  openPair(id, 'wifi');
}
async function openPair(targetId, tab) {
  pairTargetId = targetId || null;
  bplus.pairExpect(pairTargetId);
  const wantTab = tab || (pairTargetId ? 'wifi' : 'qr');
  mdnsFound.clear();
  bplus.nearbySetOpen(true); // 1.0.14: phone can discover + pair to us while open
  const ov = $('#pair-overlay');
  const png = await bplus.qrPng();
  const tp = pairTargetId ? state.peers[pairTargetId] : null;
  const qrText = tp
    ? `On ${esc(tp.name)}, open B+ Offline Share and choose "Scan a code".<br>Only ${esc(tp.name)} is accepted for this pairing. A fresh code - the old one never works again.`
    : `Open B+ Offline Share on the phone and choose "Scan a code".<br>On this Wi-Fi · ${esc(state.ip)} · the code holds a pairing key, don't share it.`;
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>${tp ? 'Pair ' + esc(tp.name) + ' again' : 'Pair a device'}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      <div class="segt"><div id="seg-wifi" class="${wantTab === 'wifi' ? 'on' : ''}" onclick="pairTab('wifi')">Devices on this Wi-Fi</div><div id="seg-qr" class="${wantTab === 'qr' ? 'on' : ''}" onclick="pairTab('qr')">Show my code</div></div>
      <div id="pair-body">
        ${wantTab === 'qr' ? `<div class="qrwrap">
          <div class="qrbox"><img src="${png}"></div>
          <div class="qrname">${esc(state.name)}</div>
          <div class="qrsub">${qrText}</div>
        </div>` : ''}
      </div>
      ${state.devMode ? `<div class="qrsub" style="padding-top:10px"><span style="color:var(--accent);cursor:pointer" onclick="copyPairDetails()">Copy details</span> - send it when devices can't find each other</div>` : ''}
    </div></div>`;
  ov.style.display = 'flex';
  renderNearbyCard(); // 1.0.14: a request that arrived while the sheet was building
  if (wantTab === 'wifi') wifiScan();
}
// Injected-state hook for off-device renders/tests: when window.BPLUS_NB is
// set, discovery calls route through it instead of the real bridge.
const NB = {
  scan: () => (window.BPLUS_NB && window.BPLUS_NB.scan) ? window.BPLUS_NB.scan() : bplus.scanWifi(),
  profile: ip => (window.BPLUS_NB && window.BPLUS_NB.profile) ? window.BPLUS_NB.profile(ip) : bplus.nearbyProfile(ip),
  request: (ip, expectedId) => (window.BPLUS_NB && window.BPLUS_NB.request) ? window.BPLUS_NB.request(ip, expectedId) : bplus.nearbyRequest(ip, expectedId),
  status: ip => (window.BPLUS_NB && window.BPLUS_NB.status) ? window.BPLUS_NB.status(ip) : bplus.nearbyStatus(ip),
  cancel: ip => bplus.nearbyCancel(ip)
};
let nearbyPendingIp = null;   // ip with an unanswered /nearby request
let pairScanGen = 0;          // stale-scan guard across tab switches
// 1.0.14: incoming pairing request card (phone found us via Wi-Fi/mDNS)
let nearbyIncoming = null;
function showNearbyIncoming(r) {
  nearbyIncoming = r;
  if ($('#pair-overlay').style.display === 'none') { toast((r.profile.name || 'A device') + ' wants to pair'); return; }
  renderNearbyCard();
}
function renderNearbyCard() {
  const r = nearbyIncoming; if (!r) return;
  const body = document.querySelector('#pair-overlay .dlgbody');
  if (!body) return;
  const old = document.getElementById('nb-in'); if (old) old.remove();
  const p = r.profile;
  const av = p.photo ? `<div class="av"><img class="avimg" src="data:image/jpeg;base64,${p.photo}" alt=""></div>`
    : `<div class="av" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}</div>`;
  const card = document.createElement('div');
  card.id = 'nb-in';
  card.innerHTML = `<div class="devrow" style="border:1px solid var(--accent);border-radius:12px;padding:8px;margin-bottom:10px">${av}
    <div style="flex:1"><div class="fnm">${esc(p.name)}</div><div class="fsz">${esc(p.device || 'Device')} wants to pair</div></div>
    <span class="pill acc" style="cursor:pointer" onclick="nearbyDecide('accepted')">Accept</span>
    <span class="pill" style="cursor:pointer;color:var(--danger)" onclick="nearbyDecide('declined')">Decline</span></div>`;
  body.insertBefore(card, body.firstChild);
}
async function nearbyDecide(state) {
  const r = nearbyIncoming; if (!r) return;
  const res = await bplus.nearbyDecide(r.id, state);
  const card = document.getElementById('nb-in'); if (card) card.remove();
  nearbyIncoming = null;
  if (!res || !res.ok) { toast(res && res.reason ? res.reason : 'Request is no longer available'); return; }
  if (state === 'accepted') toast('Accepted - waiting for ' + r.profile.name + ' to finish…');
}
function closePair() {
  pairTargetId = null;
  if (bplus.pairExpect) bplus.pairExpect(null);
  $('#pair-overlay').style.display = 'none';
  bplus.nearbySetOpen(false);
  nearbyIncoming = null;
  pairScanGen++;
  if (nearbyPendingIp) { const ip = nearbyPendingIp; nearbyPendingIp = null; NB.cancel(ip); }
}
async function pairTab(t) {
  await openPair(pairTargetId, t);
}
async function wifiScan() { return wifiScanRun(0); }
// 1.0.16: phones found over mDNS (they announce/answer while their Find
// nearby screen is open) are merged into the Wi-Fi tab as they arrive.
const mdnsFound = new Map(); // ip -> { ip, instance }
function wifiTabOpen() {
  return $('#pair-overlay').style.display !== 'none' && $('#seg-wifi') && $('#seg-wifi').classList.contains('on');
}
async function addMdnsRow(d) {
  if (!wifiTabOpen() || document.getElementById('dev-mdns-' + d.ip)) return;
  const body = $('#pair-body'); if (!body) return;
  const known = state.peers || {};
  let row;
  const pr = await NB.profile(d.ip);
  if (!wifiTabOpen()) return;
  if (pr.ok) {
    const p = pr.profile;
    if (pairTargetId && p.id !== pairTargetId) return; // re-pair: only the saved device
    if (known[p.id] && !known[p.id].unpaired) return; // paired devices already show from the sweep
    const av = p.photo ? `<div class="av"><img class="avimg" src="data:image/jpeg;base64,${p.photo}" alt=""></div>`
      : `<div class="av" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}</div>`;
    row = `<div class="devrow" id="dev-mdns-${esc(d.ip)}">${av}
      <div style="flex:1"><div class="fnm">${esc(p.name)}</div><div class="fsz">${esc(p.device || '')} · ${esc(d.ip)}</div></div>
      <span class="pill acc" style="cursor:pointer" onclick="nearbyAsk('${esc(d.ip)}','${esc(p.id)}')">Send request</span></div>`;
  } else {
    row = `<div class="devrow" id="dev-mdns-${esc(d.ip)}"><div class="av" style="background:${colorFor(d.ip)}">?</div>
      <div style="flex:1"><div class="fnm">${esc(d.instance)}</div><div class="fsz">${esc(d.ip)}</div></div>
      <span class="pill">Found</span></div>`;
  }
  const host = body.querySelector('.qrsub') || body.firstChild;
  const div = document.createElement('div');
  div.innerHTML = row;
  body.insertBefore(div.firstChild, host && host.nextSibling);
}
// keep searching on our own: up to 6 attempts (~40s) while the sheet stays open
async function wifiScanRun(retry) {
  const gen = retry === 0 ? ++pairScanGen : pairScanGen;
  const body = $('#pair-body');
  body.innerHTML = '<div class="qrsub" style="text-align:center;padding:18px">Looking for devices on this Wi-Fi' + (retry ? ' (attempt ' + (retry + 1) + ')' : '') + '…</div>';
  const found = await NB.scan();
  if (gen !== pairScanGen) return;
  const known = new Set(Object.keys(state.peers || {}));
  const rows = []; let anonymous = 0;
  for (const d of pairTargetId ? found.filter(x => !x.id || x.id === pairTargetId) : found) {
    // phones answer /ping anonymously: identity comes only from the gated
    // /nearby/profile, which answers while the phone's Find-nearby screen is open
    if (d.id && known.has(d.id) && !(state.peers[d.id] && state.peers[d.id].unpaired)) {
      const p = state.peers[d.id];
      rows.push(`<div class="devrow"><div class="av" style="background:${colorFor(d.id)}">${esc((d.name||'?')[0].toUpperCase())}</div>
        <div style="flex:1"><div class="fnm">${esc(p.name || d.name)}</div><div class="fsz">${esc(d.ip)}</div></div>
        <span class="pill">Paired</span></div>`);
      continue;
    }
    const pr = await NB.profile(d.ip);
    if (gen !== pairScanGen) return;
    if (pr.ok) {
      const p = pr.profile;
      if (pairTargetId && p.id !== pairTargetId) continue; // re-pair: only the saved device
      const av = p.photo ? `<div class="av"><img class="avimg" src="data:image/jpeg;base64,${p.photo}" alt=""></div>`
        : `<div class="av" style="background:${colorFor(p.id)}">${esc((p.name||'?')[0].toUpperCase())}</div>`;
      rows.push(`<div class="devrow" id="dev-${esc(p.id)}">${av}
        <div style="flex:1"><div class="fnm">${esc(p.name)}</div><div class="fsz">${esc(p.device || '')} · ${esc(d.ip)}</div></div>
        <span class="pill acc" style="cursor:pointer" onclick="nearbyAsk('${esc(d.ip)}','${esc(p.id)}')">Send request</span></div>`);
    } else anonymous++;
  }
  const tname = pairTargetId && state.peers[pairTargetId] ? state.peers[pairTargetId].name : '';
  const hint = '<div class="qrsub" style="text-align:center;padding:6px 10px 10px">' +
    (pairTargetId ? esc(tname) + ' shows here only while its Find-nearby screen is open.' :
    'A phone shows here only while its Find-nearby screen is open.') + '</div>';
  if (!rows.length && !anonymous) {
    if (retry < 5) { // nothing yet: wait a moment and search again on our own
      body.innerHTML = '<div class="qrsub" style="text-align:center;padding:18px 10px 6px">Nothing yet - searching again on its own…</div>' +
        '<div class="qrsub" style="text-align:center;padding:0 10px 14px">Keep the phone\'s Find-nearby screen open.</div>';
      setTimeout(() => { if (gen === pairScanGen && $('#pair-overlay').style.display !== 'none') wifiScanRun(retry + 1); }, 3500);
      return;
    }
    body.innerHTML = '<div class="qrsub" style="text-align:center;padding:18px 10px 6px">' +
      (pairTargetId ? esc(tname) + ' is not visible on this Wi-Fi yet.' : 'No devices found on this Wi-Fi.') + '</div>' +
      '<div class="qrsub" style="text-align:center;padding:0 10px 14px">On ' + (pairTargetId ? esc(tname) : 'the phone') + ', open B+ Offline Share and tap the round Find-nearby button, keep that screen open, then scan again.</div>' +
      '<div style="text-align:center;padding-bottom:10px"><span class="pill acc" style="cursor:pointer" onclick="wifiScan()">Scan again</span></div>';
    return;
  }
  body.innerHTML = hint + rows.join('') +
    (anonymous ? `<div class="qrsub" style="text-align:center;padding:2px 10px 10px">${anonymous} device${anonymous>1?'s':''} answered but ${anonymous>1?'aren\'t':'isn\'t'} discoverable - open Find nearby on ${anonymous>1?'them':'it'} and <a href="#" style="color:var(--accent)" onclick="wifiScan();return false">scan again</a>.</div>` : '');
}
async function nearbyAsk(ip, pid) {
  const row = document.getElementById('dev-' + pid);
  if (!row || nearbyPendingIp) return;
  const btn = row.querySelector('.pill.acc');
  btn.textContent = 'Sending…'; btn.style.pointerEvents = 'none';
  const r = await NB.request(ip, pairTargetId);
  if (!r.ok) { btn.textContent = 'Send request'; btn.style.pointerEvents = ''; toast(r.reason || 'Request failed'); return; }
  nearbyPendingIp = ip;
  btn.textContent = 'Waiting for the phone…';
  const t0 = Date.now();
  while (nearbyPendingIp === ip && Date.now() - t0 < 70000) {
    await new Promise(res => setTimeout(res, 2000));
    if (nearbyPendingIp !== ip) return; // dialog closed / cancelled
    const s = await NB.status(ip);
    if (!s.ok) { toast(s.reason || 'Lost the device'); break; }
    if (s.status === 'paired') { nearbyPendingIp = null; closePair(); return; } // 'peer-added' event toasts + refreshes
    if (s.status === 'declined' || s.status === 'blocked') { toast('The phone declined the request'); break; }
    if (s.status === 'expired' || s.status === 'cancelled') { toast('The request expired'); break; }
  }
  if (nearbyPendingIp === ip) { nearbyPendingIp = null; NB.cancel(ip); }
  btn.textContent = 'Send request'; btn.style.pointerEvents = '';
}

/* ---------- events from main ---------- */
// pairing approved on the phone: confirm inside the sheet, then close it back to the main screen
function showPairedAndReturn(name) {
  pairScanGen++; // stop any auto-retry scan
  $('#pair-body').innerHTML = '<div class="qrsub" style="text-align:center;padding:26px 10px 6px;font-size:16px;color:var(--green)">Paired with ' + esc(name) + '</div>' +
    '<div class="qrsub" style="text-align:center;padding:0 10px 18px">Back to your chats…</div>';
  setTimeout(() => { closePair(); showView('chats'); }, 1400);
}
bplus.on('nearby-request', r => showNearbyIncoming(r));
bplus.on('nearby-found', d => { if (!mdnsFound.has(d.ip)) { mdnsFound.set(d.ip, d); addMdnsRow(d); } });
bplus.on('net-changed', () => mdnsFound.clear()); // 1.0.32: stale rows from the old network
bplus.on('peer-removed', ({ id }) => {
  if (state.peers[id]) { state.peers[id] = Object.assign({}, state.peers[id], { unpaired: true }); delete state.peers[id].token; }
  delete online[id];
  renderList(); render();
  toast('Unpaired by the other device');
});
bplus.on('peer-added', p => {
  state.peers[p.id] = p; renderList(); render();
  if ($('#pair-overlay').style.display !== 'none' && document.getElementById('pair-body')) showPairedAndReturn(p.name); // only when the pair sheet itself is open
  toast(p.name + ' is now paired');
});

/* drag-drop files onto the chat pane: same Send/Cancel confirmation as the picker */
{
  const pane = $('#pane');
  const canDrop = () => view === 'chats' && selected && !(state.peers[selected] && state.peers[selected].unpaired);
  pane.addEventListener('dragover', e => { if (canDrop()) { e.preventDefault(); pane.classList.add('drop'); } });
  pane.addEventListener('dragleave', e => { if (e.target === pane) pane.classList.remove('drop'); });
  pane.addEventListener('drop', e => {
    e.preventDefault(); pane.classList.remove('drop');
    if (!canDrop()) return;
    const paths = [...(e.dataTransfer.files || [])].map(f => bplus.pathForFile(f)).filter(Boolean);
    if (paths.length) confirmSend(paths);
  });
}
bplus.on('message-in', ({ threadId, msg }) => {
  state.threads[threadId] = state.threads[threadId] || [];
  state.threads[threadId].push(msg);
  if (selected !== threadId || view !== 'chats') {
    unread[threadId] = (unread[threadId]||0)+1; $('#unread-dot').style.display = 'block';
    incomingToast(threadId, msg);
  }
  renderList(); render();
});
bplus.on('recall-in', ({ threadId, wire }) => {
  // 1.0.23: the other device deleted this item for everyone; drop the row.
  const th = (state.threads || {})[threadId] || [];
  const i = th.findIndex(x => x.dir === 'in' && x.wire === wire);
  if (i >= 0) th.splice(i, 1);
  renderList(); render();
});
bplus.on('file-in', ({ threadId, info }) => {
  state.threads[threadId] = state.threads[threadId] || [];
  state.threads[threadId].push(info);
  const peer = state.peers[threadId];
  transfers.unshift({ name: info.name, total: info.size, sent: info.size, dir: 'Received from', peer: peer ? peer.name : threadId, done: true, status: 'Saved to ' + state.saveDir });
  $('#transfer-dot').style.display = 'block';
  if (selected !== threadId || view !== 'chats') { unread[threadId] = (unread[threadId]||0)+1; $('#unread-dot').style.display = 'block'; }
  incomingToast(threadId, info);
  renderList(); render();
});
let _lastTrRender = 0;
bplus.on('file-progress', ({ id, peerId, name, sent, total, path: fpath, attempt, retrying }) => {
  const tr = transfers.find(t => t.name === name && !t.done && !t.failed);
  const now = Date.now();
  let speed = '';
  if (tr) {
    if (!tr.id) { tr.id = id; tr.peerId = peerId; }
    if (tr._lt && now > tr._lt && sent > tr._ls) speed = fmtSize(Math.round((sent - tr._ls) * 1000 / (now - tr._lt))) + '/s';
    tr._lt = now; tr._ls = sent;
    tr.sent = sent; tr.total = total; tr.retrying = !!retrying; tr.attempt = attempt;
    if (speed) tr.speed = speed;
    if (fpath && !tr.path) { tr.path = fpath; tr.peerId = peerId; }
  }
  // Live progress inside the open chat: one updating bubble, from the first moment.
  if (view === 'chats' && selected === peerId) {
    const cb = $('#chatbody');
    if (cb) {
      let b = $('#sendprog-' + id);
      if (!b) {
        b = document.createElement('div');
        b.id = 'sendprog-' + id;
        b.className = 'msg out';
        b.style.cssText = 'font-size:12.5px;opacity:.85';
        const nearBottom = cb.scrollHeight - cb.scrollTop - cb.clientHeight < 40;
        cb.appendChild(b); if (nearBottom) cb.scrollTop = cb.scrollHeight;
      }
      const pct = total ? Math.round(100 * sent / total) : 0;
      b.textContent = (retrying ? 'Retrying ' : 'Sending ') + name + ' · ' + pct + '%' + (speed ? ' · ' + speed : '');
      let x = b.querySelector('.cancelx');
      if (!x) {
        x = document.createElement('span');
        x.className = 'cancelx';
        x.textContent = '✕';
        x.style.cssText = 'cursor:pointer;margin-inline-start:8px;opacity:.7';
        x.onclick = () => bplus.cancelSend(peerId, id);
        b.appendChild(x);
      }
    }
  }
  // Throttle full re-renders: the old per-chunk render storm (17+/sec on a 70 MB
  // file) was itself a throughput limit. 4/sec is smooth and cheap.
  if (view === 'transfers' && now - _lastTrRender >= 250) { _lastTrRender = now; render(); }
});
bplus.on('file-done', ({ id, peerId, name, ok, reason, mbps, cancelled }) => {
  const tr = transfers.find(t => t.name === name && !t.done && !t.failed);
  if (tr) {
    tr.done = ok; tr.failed = !ok; tr.sent = ok ? tr.total : tr.sent;
    tr.status = ok ? 'Sent' + (mbps ? ' · ' + mbps + ' MB/s' : '') : (reason || 'Phone unreachable or refused');
    if (!ok && !tr.path) tr.peerId = peerId;
  }
  const b = id && $('#sendprog-' + id); if (b) b.remove();
  if (!ok) toast((cancelled ? 'Cancelled: ' : 'Failed: ') + name);
  if (view === 'transfers') render();
});
/* ---------- updates (GitHub releases, one-tap download & install) ---------- */
let updInfo = null;
function toggleTestChannel() {
  return saveToggle('testchan', on => bplus.setIncludeTestVersions(on), () => {
    updInfo = null;
    if ($('#upd-status')) $('#upd-status').textContent = 'One tap downloads and installs, only over HTTPS';
    if ($('#upd-extra')) $('#upd-extra').innerHTML = '';
  });
}
function toggleAutoRetry() {
  return saveToggle('autoretry', on => bplus.setAutoRetry(on), on => { state.autoRetry = on; });
}
async function checkUpdates() {
  const st = $('#upd-status'), btn = $('#upd-btn');
  btn.disabled = true; btn.textContent = 'Checking…'; st.textContent = 'Checking GitHub for a newer version…';
  $('#upd-extra').innerHTML = '';
  // injected-state hook for off-device renders/tests (same pattern as BPLUS_NB)
  let r;
  try { r = await ((window.BPLUS_UPD && window.BPLUS_UPD.check) ? window.BPLUS_UPD.check() : bplus.updateCheck()); }
  catch (_) { r = {status: 'error', friendly: true, error: 'Could not check for updates. Try again.'}; }
  btn.disabled = false; btn.textContent = 'Check again';
  if (r.status === 'latest') { st.textContent = 'You have the latest version'; }
  else if (r.status === 'error') {
    st.textContent = r.friendly ? r.error : 'Could not check: ' + r.error;
    $('#upd-extra').innerHTML = `<div class="setfade" style="padding:0 14px 10px"><span onclick="bplus.updateOpenPage()" style="color:var(--accent);font-size:12px;cursor:pointer">Open the releases page instead</span></div>`;
  }
  else if (r.status === 'available') {
    updInfo = r;
    st.textContent = 'Version ' + r.version + ' is available';
    $('#upd-extra').innerHTML = `<div class="setfade"><div class="setrow"><div class="lab"><div class="t" style="color:var(--green)">v${esc(r.version)} available</div><div class="s" id="upd-dl-s">The download is verified with the SHA-256 pinned in the release notes before anything installs</div></div>
      <button class="savebtn" id="upd-dl-btn" onclick="downloadUpdate()">Download & install</button></div>
      <div class="updprog" id="upd-prog" style="display:none"><i id="upd-prog-i"></i></div>
      <div style="padding:0 14px 10px"><span onclick="bplus.updateOpenPage()" style="color:var(--accent);font-size:12px;cursor:pointer">Open the releases page instead</span></div></div>`;
  }
}
// 1.0.15: visible stage + elapsed time through the whole update so a slow
// step (big download, Windows checking the setup file) never looks stuck.
let updStartedAt = 0;
function fmtClock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function showUpdateProgress(d) {
  const s = $('#upd-dl-s'), i = $('#upd-prog-i');
  const el = updStartedAt ? ' · elapsed ' + fmtClock(Date.now() - updStartedAt) : '';
  if (d.stage === 'small') { if (s) s.textContent = 'Downloading only what changed…' + el; return; }
  if (d.stage === 'verifying') { if (s) s.textContent = 'Verifying the download…' + el; return; }
  if (d.stage === 'installing') { if (s) s.textContent = d.text + el; return; }
  let t = 'Downloading… ' + d.pct + '% (' + fmtSize(d.have) + ' / ' + fmtSize(d.total) + ')';
  if (d.bps > 0 && d.total > d.have) {
    const left = Math.round((d.total - d.have) / d.bps);
    t += ' · ' + fmtSize(d.bps) + '/s · about ' + (left >= 60 ? Math.ceil(left / 60) + ' min' : left + 's') + ' left';
  }
  if (s) s.textContent = t + el;
  if (i) i.style.width = d.pct + '%';
}
async function downloadUpdate() {
  const btn = $('#upd-dl-btn'), s = $('#upd-dl-s'), prog = $('#upd-prog');
  btn.disabled = true; prog.style.display = 'block';
  updStartedAt = Date.now();
  s.textContent = 'Starting the download…';
  let r;
  try { r = await bplus.updateDownload(updInfo); }
  catch (_) { r = {status: 'error', error: 'The update could not be started. Try again.'}; }
  if (r.status !== 'done') { btn.disabled = false; prog.style.display = 'none'; s.textContent = 'Download failed: ' + r.error; return; }
  // 1.0.53: a small update has no installer to open - the app closes, the swap
  // helper replaces the changed files, and the app opens again.
  showUpdateProgress({ stage: 'installing', text: r.small
    ? 'Verified. Closing the app to install the update, then opening it again.'
    : 'Verified. Opening setup… Windows may check the file for a minute before it opens. The app then closes so setup can update it.' });
  setTimeout(() => { const p = $('#upd-prog-i'); if (p) p.style.width = '100%'; }, 50);
  let started = false;
  try { started = await bplus.updateInstall(r.path); } catch (_) {}
  if (started === false) { btn.disabled = false; prog.style.display = 'none'; s.textContent = 'Could not open the installer. The app was not closed. Try again or download it from the releases page.'; }
}
bplus.on('update-progress', d => showUpdateProgress(d));

bplus.on('server-error', msg => toast(msg));
bplus.on('msg-status', ({ peerId, wire, status }) => {
  let changed = false;
  for (const m of (state.threads[peerId] || [])) if (m.wire === wire) { m.status = status; changed = true; }
  if (changed) { renderList(); render(); }
});
bplus.on('peer-update', p => {
  let changed = false;
  const peer = state.peers[p.id];
  if (peer && p.name && peer.name !== p.name) { peer.name = p.name; changed = true; }
  if (peer && p.ip && peer.ip !== p.ip) { peer.ip = p.ip; changed = true; }
  if (online[p.id] !== p.presence) { online[p.id] = p.presence; changed = true; }
  if (p.renamed && p.name) toast('A device changed its name to ' + p.name);
  if (changed) { renderList(); render(); }
});

/* ---------- boot ---------- */
(async () => {
  state = await bplus.getState();
  // 1.0.28: if the store language and the loaded UI language disagree
  // (e.g. store restored from a backup), trust the store and reload once.
  const srvLang = await bplus.getLanguage();
  if (['ar', 'en'].includes(srvLang) && srvLang !== window.BPLUS_LANG) {
    const url = new URL(location.href);
    url.searchParams.set('lang', srvLang);
    if (url.href !== location.href) { location.replace(url.href); return; }
  }

  $('#my-avatar').textContent = (state.name || '?')[0].toUpperCase();
  renderList(); render();
})();


/* ---------- live host groups (Android LocalGroups parity) ---------- */
let selGroup = null;
let gThread = []; // cached thread of the open group (for the file-options menu)

async function loadGroups() {
  try { state.groups = await bplus.groupsList(); } catch (_) { state.groups = []; }
  if (view === 'groups') { renderList(); render(); }
}

function selectGroup(id) { selGroup = id; renderList(); render(); }

function renderGroupMsg(m) {
  const t = `<div class="time">${fmtTime(m.ts)}${m.me && m.state ? ' · ' + esc(m.state) : ''}</div>`;
  const who = m.me ? '' : `<div style="font-size:11px;color:var(--dim);margin-bottom:2px">${esc(m.senderName || 'member')}</div>`;
  if (m.kind === 'text') {
    const tdots = `<div class="msgdots" title="Message options" onclick="event.stopPropagation();groupTextMenu('${esc(m.id)}', this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></div>`;
    return `<div class="msg ${m.me ? 'out' : 'in'}" style="${m.me ? 'padding-left:26px' : 'padding-right:26px'}" oncontextmenu="event.preventDefault();groupTextMenu('${esc(m.id)}', this)">${who}${linkify(m.body || '')}${tdots}${t}</div>`;
  }
  if (m.kind === 'file') {
    // 1.0.19: a deleted file becomes an inert tombstone - the card is gone for
    // everyone, each device keeps the copy it already downloaded.
    if (m.deleted) return `<div class="msg ${m.me ? 'out' : 'in'} gdel">${who}<span class="gdeltxt">🗑 File deleted by ${esc(m.deletedBy || 'the group creator')}</span>${t}</div>`;
    if (m.deletedLocal) return `<div class="msg ${m.me ? 'out' : 'in'} gdel">${who}<span class="gdeltxt">🗑 Local file deleted</span>${t}</div>`;
    const p = (m.path || '').replace(/\\/g, '\\\\');
    const open = m.path ? `onclick="bplus.openPath('${p}')"` : '';
    const dots = `<div class="msgdots" title="File options" onclick="event.stopPropagation();groupFileMenu('${esc(m.id)}', this)"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></div>`;
    const ctx = ` oncontextmenu="event.preventDefault();groupFileMenu('${esc(m.id)}', this)"`;
    const failed = m.me && /^failed/.test(m.state || '');
    const retry = failed ? `<div style="margin-top:5px"><span class="pill acc" style="cursor:pointer" onclick="event.stopPropagation();groupRetry('${esc(m.id)}')">Retry</span></div>` : '';
    const fpad = m.me ? 'padding-left:26px' : 'padding-right:26px';
    if (isImage(m.name) && m.path)
      return `<div class="msg ${m.me ? 'out' : 'in'}" style="padding:8px"${ctx}>${who}<div class="imgmsg" style="padding:0"><img src="file:///${esc(m.path).replace(/\\/g,'/')}" style="width:100%;height:100%;object-fit:cover" ${open}></div>${dots}${retry}${t}</div>`;
    return `<div class="msg ${m.me ? 'out' : 'in'}" style="padding:8px"${ctx}>${who}
      <div class="filemsg" ${open} style="cursor:pointer;${fpad}"><div class="fname">${esc(m.name || 'file')}</div>
      <div class="fsize">${fmtSize(m.size || 0)}</div></div>${dots}${retry}${t}</div>`;
  }
  return '';
}

/* ---------- 1.0.19 group file options + group management ---------- */
function groupFileMsg(id) { return (gThread || []).find(x => x && x.id === id && x.kind === 'file'); }
function groupFileMenu(id, anchor) {
  closeRowMenu();
  const m = groupFileMsg(id); if (!m || m.deleted) return;
  const g = (state.groups || []).find(x => x.id === selGroup); if (!g) return;
  const isHost = g.host === state.id;
  const p = (m.path || '').replace(/\\/g, '\\\\');
  const failed = m.me && /^failed/.test(m.state || '');
  const items = [];
  if (m.path) {
    items.push(`<div class="cmitem" onclick="closeRowMenu();bplus.openPath('${p}')">Open</div>`);
    items.push(`<div class="cmitem" onclick="closeRowMenu();bplus.showInFolder('${p}')">Show in folder</div>`);
    items.push(`<div class="cmitem" onclick="closeRowMenu();groupSaveCopy('${esc(m.id)}')">Save a copy to…</div>`);
    items.push(`<div class="cmitem" onclick="closeRowMenu();groupFwdFile('${esc(m.id)}')">Forward…</div>`);
  }
  if (failed) items.push(`<div class="cmitem" onclick="closeRowMenu();groupRetry('${esc(m.id)}')">Retry send</div>`);
  if (state.devMode) items.push(`<div class="cmitem" onclick="closeRowMenu();groupCopyDetails('${esc(m.id)}')">Copy details</div>`);
  // roles: the creator and delegated admins can delete any file for everyone,
  // a member only their own uploads; a received copy can always be deleted locally.
  const selfAdmin = !isHost && Array.isArray(g.admins) && g.admins.includes(state.id);
  if (isHost || selfAdmin || m.me) items.push(`<div class="cmitem danger" onclick="closeRowMenu();groupAskDelete('${esc(m.id)}')">Delete for everyone</div>`);
  if (!m.me && m.path) items.push(`<div class="cmitem danger" onclick="closeRowMenu();groupAskDeleteLocal('${esc(m.id)}')">Delete local file</div>`);
  if (!items.length) return;
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML = items.join('');
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 220)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 220) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
function groupTextMenu(id, anchor) {
  closeRowMenu();
  const m = (gThread || []).find(x => x && x.id === id && x.kind === 'text'); if (!m) return;
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML = `<div class="cmitem">Forward…</div>`;
  menu.firstChild.onclick = () => { closeRowMenu(); forwardPicker({ kind: 'text', text: m.body || '', fromGroup: selGroup }); };
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 120) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
function groupFwdFile(id) {
  const m = groupFileMsg(id); if (!m || !m.path) return toast('The local file is gone');
  forwardPicker({ kind: 'file', path: m.path, name: m.name, fromGroup: selGroup });
}
async function groupSaveCopy(id) {
  const m = groupFileMsg(id); if (!m || !m.path) return;
  const r = await bplus.saveFileAs(m.path, m.name);
  if (r.ok) toast('Saved a copy to ' + r.dest);
  else if (!r.canceled) toast('Could not save: ' + (r.error || ''));
}
async function groupRetry(id) {
  const r = await bplus.groupRetryFile(selGroup, id);
  if (!r.ok) toast(r.error || 'Retry failed');
  loadGroups();
}
function groupAskDelete(id) {
  const m = groupFileMsg(id); if (!m) return;
  confirmDlg('Delete ' + (m.name || 'this file') + ' for everyone?',
    'The file card is removed for everyone in the group. Devices keep copies they already downloaded.',
    'Delete for everyone', async () => {
      const r = await bplus.groupDeleteFile(selGroup, id);
      if (!r.ok) toast(r.error || 'Could not delete');
      loadGroups();
    });
}
function groupAskDeleteLocal(id) {
  const m = groupFileMsg(id); if (!m) return;
  confirmDlg('Delete your copy of ' + (m.name || 'this file') + '?',
    'Your downloaded copy goes to the Recycle Bin and the card leaves this device only. Everyone else keeps theirs.',
    'Delete local file', async () => {
      const r = await bplus.groupDeleteLocalFile(selGroup, id);
      if (r.ok) {
        gThread = gThread.map(x => x.id === id ? { id, kind: 'file', deletedLocal: true, me: x.me, ts: Date.now() } : x);
        toast(r.already ? 'Already gone on this device' : 'Local file deleted');
      }
      else toast('Not deleted - ' + (r.error || 'could not delete'));
      loadGroups();
    });
}
function groupMenu(gid, anchor) {
  closeRowMenu();
  const g = (state.groups || []).find(x => x.id === gid); if (!g) return;
  const isHost = g.host === state.id;
  const selfAdmin = !isHost && Array.isArray(g.admins) && g.admins.includes(state.id);
  if (!isHost && !selfAdmin) return; // creator manages; admins may delete the group
  const items = [];
  if (isHost) items.push(`<div class="cmitem" onclick="closeRowMenu();manageAdminsUi('${esc(gid)}')">Manage admins</div>`);
  items.push(`<div class="cmitem danger" onclick="closeRowMenu();groupAskDeleteGroup('${esc(gid)}')">Delete group</div>`);
  const menu = document.createElement('div');
  menu.className = 'contextmenu'; menu.id = 'row-menu';
  menu.innerHTML = items.join('');
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 80) + 'px';
  setTimeout(() => document.addEventListener('click', closeRowMenu, { once: true }), 0);
}
// 1.0.20: creator promotes/demotes admins. Admins can delete any file and the
// group; only the creator manages roles; the host must be online for sync.
function manageAdminsUi(gid) {
  const g = (state.groups || []).find(x => x.id === gid); if (!g || g.host !== state.id) return;
  const joined = (g.members || []).filter(m => m.joined);
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Admins in ${esc(g.name)}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      <div class="qrsub" style="margin:6px 0 10px">Admins can delete any file in the group and delete the group. Only you (the creator) can manage admins. This PC must stay reachable for roles to sync.</div>
      ${joined.length ? joined.map(m => `
        <div class="row"><div class="av" style="background:${colorFor(m.id)}">${esc((m.name||'?')[0].toUpperCase())}</div>
          <div class="mid"><div class="nm">${esc(m.name || 'member')}</div><div class="pv">${m.admin ? 'Admin' : 'Member'}${m.pendingRoles ? ' · role sync pending' : ''}</div></div>
          <span class="pill ${m.admin ? '' : 'acc'}" style="cursor:pointer" onclick="groupSetAdminNow('${esc(gid)}','${esc(m.id)}',${m.admin ? 'false' : 'true'})">${m.admin ? 'Remove admin' : 'Make admin'}</span>
        </div>`).join('') : '<div style="color:var(--dim);font-size:13px">No joined members yet.</div>'}
    </div></div>`;
  ov.style.display = 'flex';
}
async function groupSetAdminNow(gid, memberId, on) {
  const r = await bplus.groupSetAdmin(gid, memberId, on);
  if (!r.ok) { toast(r.error || 'Could not change the role'); return; }
  toast(on ? 'Admin added' : 'Admin removed');
  await loadGroups();
  manageAdminsUi(gid); // refresh the dialog in place
}
function groupAskDeleteGroup(gid) {
  const g = (state.groups || []).find(x => x.id === gid); if (!g) return;
  const isHost = g.host === state.id;
  confirmDlg('Delete the group "' + (g.name || '') + '"?',
    'The group is removed for you and every member is told to remove it. Files each device already downloaded stay on that device. This cannot be undone.',
    'Delete group', async () => {
      const r = isHost ? await bplus.groupDeleteGroup(gid) : await bplus.groupRequestDeleteGroup(gid);
      if (r.ok) { if (selGroup === gid) selGroup = null; toast('Group deleted'); }
      else toast(r.error || 'Could not delete the group');
      loadGroups();
    });
}

function groupCreateUi() {
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>New group</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      <input id="gname" maxlength="60" placeholder="Group name" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg)">
      <div style="margin-top:12px;text-align:right"><button class="savebtn" style="padding:9px 22px" onclick="groupCreateNow()">Create</button></div>
    </div></div>`;
  ov.style.display = 'flex';
  setTimeout(() => { const f = $('#gname'); if (f) f.focus(); }, 50);
}

async function groupCreateNow() {
  const name = ($('#gname').value || '').trim();
  if (!name) return toast('Name the group first');
  const r = await bplus.groupCreate(name);
  if (!r.ok) return toast(r.error || 'Could not create the group');
  closePair(); await loadGroups();
  selectGroup(r.group.id);
  toast('Group created — invite paired devices from the + up top');
}

function groupInviteUi(gid) {
  const g = (state.groups || []).find(x => x.id === gid); if (!g) return;
  const peers = peerList().filter(p => !p.unpaired);
  const members = (g.members || []).map(m => m.id);
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Invite to ${esc(g.name)}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">${peers.length ? peers.map(p => `
      <div class="row" style="cursor:${members.includes(p.id) ? 'default' : 'pointer'}" ${members.includes(p.id) ? '' : `onclick="groupInviteNow('${esc(gid)}','${esc(p.id)}')"`}>
        ${avDiv(p, online[p.id]==='online'?'<span class="pres"></span>':'')}
        <div class="mid"><div class="nm">${esc(p.name)}</div>
        <div class="pv">${members.includes(p.id) ? ((g.members.find(m=>m.id===p.id)||{}).joined ? 'Joined' : 'Invited') : (online[p.id]==='online' ? 'On this Wi-Fi' : 'Offline — invite waits in the outbox')}</div></div>
      </div>`).join('') : '<div style="color:var(--dim);font-size:13px">No paired devices yet. Pair your phone first.</div>'}</div></div>`;
  ov.style.display = 'flex';
}

async function groupInviteNow(gid, peerId) {
  const r = await bplus.groupInvite(gid, peerId);
  if (!r.ok) return toast(r.error || 'Invite failed');
  closePair(); toast('Invite sent'); loadGroups();
}

async function groupJoinNow(gid) {
  const r = await bplus.groupJoin(gid);
  if (!r.ok) return toast(r.error || 'Could not join');
  toast('Joined'); loadGroups();
}

async function groupSendNow() {
  const f = $('#gmsgfield'); if (!f || !selGroup) return;
  const body = f.innerText.trim(); if (!body) return;
  f.innerText = '';
  const r = await bplus.groupSendText(selGroup, body);
  if (!r.ok) toast(r.error || 'Send failed');
  loadGroups();
}

async function groupAttach() {
  const files = await bplus.pickFiles();
  if (!files || !files.length || !selGroup) return;
  for (const p of files) {
    const r = await bplus.groupSendFile(selGroup, p);
    if (!r.ok) toast(r.error || 'File send failed');
  }
  loadGroups();
}

bplus.on('groups-changed', () => loadGroups());

/* ---------- 1.0.21 Explorer "Send to" picker ---------- */
// Files arrive from the command line; pick a paired device or a joined group.
function sendPickerUi(paths) {
  if (!Array.isArray(paths) || !paths.length) return;
  const peers = Object.values(state.peers || {});
  const grps = (state.groups || []).filter(g => g.joined);
  const names = paths.map(p => esc(p.split(/[\\/]/).pop())).join(', ');
  const row = (kind, id, nm, sub) => `<div class="row" style="cursor:pointer" onclick="sendPicked('${kind}','${esc(id)}')">
    <div class="av" style="background:${colorFor(id)}">${esc((nm || '?')[0].toUpperCase())}</div>
    <div class="mid"><div class="nm">${esc(nm)}</div><div class="pv">${esc(sub)}</div></div></div>`;
  const ov = $('#pair-overlay');
  ov.innerHTML = `<div class="dialog">
    <div class="dlghead"><h3>Send ${paths.length > 1 ? paths.length + ' files' : 'file'}</h3><div class="x" onclick="closePair()"><svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 1l10 10M11 1L1 11"/></svg></div></div>
    <div class="dlgbody">
      <div class="qrsub" style="margin:6px 0 10px">${names}</div>
      ${peers.length ? `<div class="seclabel" style="padding:2px 0 6px">Devices</div>` + peers.map(p => row('peer', p.id, p.name || p.id, p.ip || '')).join('') : ''}
      ${grps.length ? `<div class="seclabel" style="padding:8px 0 6px">Groups</div>` + grps.map(g => row('group', g.id, g.name || 'group', g.host === state.id ? 'Created by you' : 'Host: ' + (g.hostName || g.host || ''))).join('') : ''}
      ${!peers.length && !grps.length ? '<div style="color:var(--dim);font-size:13px">No paired devices or joined groups yet.</div>' : ''}
    </div></div>`;
  ov.style.display = 'flex';
  window._sendPickerPaths = paths;
}
async function sendPicked(kind, id) {
  const paths = window._sendPickerPaths || []; window._sendPickerPaths = null;
  closePair();
  if (!paths.length) return;
  let ok = 0, fail = 0;
  if (kind === 'peer') {
    const r = await bplus.sendFiles(id, paths);
    if (r && r.results) { ok = r.results.filter(x => x.ok).length; fail = r.results.length - ok; }
    else if (r && r.ok) ok = paths.length; else fail = paths.length;
  } else {
    for (const p of paths) { const r = await bplus.groupSendFile(id, p); if (r && r.ok) ok++; else fail++; }
  }
  toast(fail ? `${ok} sent, ${fail} failed` : (paths.length > 1 ? `${ok} files on the way` : 'File on the way'));
  loadGroups();
}
bplus.onOpenSendPicker(paths => sendPickerUi(paths));
bplus.on('group-deleted', ({ name }) => { toast('The group "' + (name || '') + '" was deleted by its creator'); if (view === 'groups') { selGroup = null; loadGroups(); } });
bplus.on('message-in', ({ threadId }) => { if (threadId && threadId.startsWith('live_')) loadGroups(); });
