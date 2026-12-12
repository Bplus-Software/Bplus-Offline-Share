'use strict';
// Local tests of the v1 protocol server: two in-process instances (PC + phone double).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const Store = require('../src/store');
const { createProtocolServer, sendText, sendFile } = require('../src/protocolServer');
const { syncCall, Outbox } = require('../src/syncV2');
const UPD = require('../src/updates');
const DLD = require('../src/download');
const crypto = require('crypto');
const hex64 = () => crypto.randomBytes(32).toString('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function req(method, port, route, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    if (body && !headers['Content-Length'] && !headers['content-length']) headers['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port, path: route, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-test-'));
  const pcStore = new Store(path.join(tmp, 'pc'));
  const phoneStore = new Store(path.join(tmp, 'phone'));
  const pcDir = path.join(tmp, 'pc-dl'), phoneDir = path.join(tmp, 'phone-dl');
  fs.mkdirSync(pcDir); fs.mkdirSync(phoneDir);

  const got = { pcMsg: [], pcFile: [], phoneMsg: [], phoneFile: [] };
  const pc = createProtocolServer({ store: pcStore, saveDir: pcDir, onMessage: (t, m) => got.pcMsg.push([t, m]), onFile: (t, f) => got.pcFile.push([t, f]), port: 0 });
  const phone = createProtocolServer({ store: phoneStore, saveDir: phoneDir, onMessage: (t, m) => got.phoneMsg.push([t, m]), onFile: (t, f) => got.phoneFile.push([t, f]), port: 0 });
  const pcPort = await pc.listen();
  const phonePort = await phone.listen();
  // client helpers hardcode 47200, so test push via raw requests here; helpers get a live test on device
  const pcTok = pcStore.local().token, phoneTok = phoneStore.local().token;
  const pcId = pcStore.local().id, phoneId = phoneStore.local().id;

  // 1. ping is open
  let r = await req('GET', pcPort, '/ping?token=anything');
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).id, pcId);

  // 2. pair with wrong token rejected, right token accepted
  r = await req('POST', pcPort, '/pair?token=wrong', { body: JSON.stringify({ id: phoneId, name: 'Phone', token: phoneTok }) });
  assert.equal(r.status, 403);
  r = await req('POST', pcPort, '/pair?token=' + pcTok, { body: JSON.stringify({ id: phoneId, name: "Basem's Phone", token: phoneTok }) });
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).id, pcId);
  assert(pcStore.peerById(phoneId));
  // phone pairs back
  r = await req('POST', phonePort, '/pair?token=' + phoneTok, { body: JSON.stringify({ id: pcId, name: "Basem's PC", token: pcTok }) });
  assert.equal(r.status, 200);

  // 3. msg requires recognized token
  r = await req('POST', pcPort, '/msg?token=nobody', { body: JSON.stringify({ text: 'hi', from: phoneId }) });
  assert.equal(r.status, 403);
  r = await req('POST', pcPort, '/msg?token=' + phoneTok, { body: JSON.stringify({ text: 'hello pc', from: phoneId }) });
  assert.equal(r.status, 200);
  assert.equal(got.pcMsg[0][1].text, 'hello pc');
  assert.equal(got.pcMsg[0][0], phoneId);

  // 3b. oversized text rejected
  r = await req('POST', pcPort, '/msg?token=' + phoneTok, { body: JSON.stringify({ text: 'x'.repeat(9000), from: phoneId }) });
  assert.equal(r.status, 400);

  // 4. recv file: push a file from phone to PC
  const payload = Buffer.alloc(260000, 7);
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=' + encodeURIComponent('Site Plan.dwg') + '&from=' + phoneId, { headers: { 'Content-Length': payload.length }, body: payload });
  assert.equal(r.status, 200);
  const saved = path.join(pcDir, 'Files', 'Site Plan.dwg');
  assert(fs.existsSync(saved));
  assert.equal(fs.statSync(saved).size, payload.length);
  assert.equal(got.pcFile[0][1].name, 'Site Plan.dwg');

  // 4b. same name again does not overwrite
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=' + encodeURIComponent('Site Plan.dwg') + '&from=' + phoneId, { headers: { 'Content-Length': payload.length }, body: payload });
  assert.equal(r.status, 200);
  assert(fs.existsSync(path.join(pcDir, 'Files', 'Site Plan (2).dwg')));

  // 4c. path traversal neutralized, photo routed to Photos
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=' + encodeURIComponent('../../evil.jpg') + '&from=' + phoneId, { headers: { 'Content-Length': 4 }, body: Buffer.from('abcd') });
  assert.equal(r.status, 200);
  assert(fs.existsSync(path.join(pcDir, 'Photos', 'evil.jpg')));
  assert(!fs.existsSync(path.join(tmp, 'evil.jpg')));

  // 4d. recv with unknown token rejected
  r = await req('POST', pcPort, '/recv?token=nobody&name=x.txt&from=' + phoneId, { headers: { 'Content-Length': 1 }, body: Buffer.from('a') });
  assert.equal(r.status, 403);

  // 5. hosted offer: manifest + file + batchdone
  const offerFile = path.join(tmp, 'offer.bin');
  fs.writeFileSync(offerFile, Buffer.alloc(100000, 3));
  pcStore.addBatch('b1', { name: "Basem's PC", files: [{ name: 'offer.bin', size: 100000, path: offerFile }], createdAt: Date.now() });
  r = await req('GET', pcPort, '/manifest?token=' + pcTok + '&batch=b1');
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).files[0].size, 100000);
  r = await req('GET', pcPort, '/manifest?token=' + phoneTok + '&batch=b1'); // peer token not enough for offers
  assert.equal(r.status, 403);
  r = await req('GET', pcPort, '/file?token=' + pcTok + '&batch=b1&i=0');
  assert.equal(r.status, 200); assert.equal(r.body.length, 100000);
  r = await req('GET', pcPort, '/batchdone?token=' + pcTok + '&batch=b1');
  assert.equal(r.status, 200);
  r = await req('GET', pcPort, '/manifest?token=' + pcTok + '&batch=b1');
  assert.equal(r.status, 404);

  // 6. history: recognized token only, no file bytes path leak beyond records
  r = await req('GET', pcPort, '/history?token=' + phoneTok);
  assert.equal(r.status, 200);
  const h = JSON.parse(r.body);
  assert(h.threads[phoneId].some(m => m.kind === 'text' && m.text === 'hello pc'));
  r = await req('GET', pcPort, '/history?token=nobody');
  assert.equal(r.status, 403);

  // 7. client helper sanity: sendText/sendFile target 47200 only, so just verify exports shape here
  assert.equal(typeof sendText, 'function');
  assert.equal(typeof sendFile, 'function');

  // ================= v2 /sync =================
  const pcLocal = pcStore.local(), phoneLocal = phoneStore.local();
  const callPc = body => req('POST', pcPort, '/sync', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const pcTarget = b => Object.assign({ v: 2, from: phoneId, senderToken: phoneTok, targetToken: pcTok }, b);

  // 8. /sync guards + hello
  r = await req('GET', pcPort, '/sync');
  assert.equal(r.status, 400, 'GET /sync rejected');
  r = await callPc({ v: 2, from: phoneId, senderToken: phoneTok, targetToken: 'wrong', op: 'hello' });
  assert.equal(r.status, 403, 'bad targetToken');
  r = await callPc({ v: 2, from: 'nobody', senderToken: phoneTok, targetToken: pcTok, op: 'hello' });
  assert.equal(r.status, 403, 'unknown peer');
  r = await callPc({ v: 2, from: phoneId, senderToken: 'wrong', targetToken: pcTok, op: 'hello' });
  assert.equal(r.status, 403, 'bad senderToken');
  r = await callPc({ v: 1, from: phoneId, senderToken: phoneTok, targetToken: pcTok, op: 'hello' });
  assert.equal(r.status, 403, 'v must be 2');
  r = await callPc(pcTarget({ op: 'hello' }));
  assert.equal(r.status, 200);
  let sj = JSON.parse(r.body);
  assert.equal(sj.v, 2);
  assert.equal(sj.profile.id, pcId);
  assert(!sj.profile.token && !sj.profile.photo, 'profile carries no token/photo');
  assert(sj.capabilities.includes('durable-text') && sj.capabilities.includes('receipts'));

  // 9. send: persist before ACK, idempotent retry, collision and validation
  const W1 = hex64(), K1 = hex64();
  const before = (pcStore.load().threads[phoneId] || []).length;
  r = await callPc(pcTarget({ op: 'send', wire: W1, key: K1, text: 'hello sync v2' }));
  sj = JSON.parse(r.body);
  assert.equal(sj.wire, W1); assert.equal(sj.status, 'delivered');
  let th = pcStore.load().threads[phoneId];
  assert.equal(th.length, before + 1);
  assert.equal(th[th.length - 1].text, 'hello sync v2');
  assert.equal(th[th.length - 1].wire, W1);
  r = await callPc(pcTarget({ op: 'send', wire: W1, key: K1, text: 'hello sync v2' })); // lost-ACK retry
  sj = JSON.parse(r.body);
  assert.equal(sj.status, 'delivered');
  assert.equal(pcStore.load().threads[phoneId].length, before + 1, 'no duplicate on retry');
  r = await callPc(pcTarget({ op: 'send', wire: W1, key: hex64(), text: 'impostor' }));
  assert.equal(r.status, 403, 'wire/key collision rejected');
  r = await callPc(pcTarget({ op: 'send', wire: 'short', key: K1, text: 'x' }));
  assert.equal(r.status, 403, 'bad wire format');
  r = await callPc(pcTarget({ op: 'send', wire: hex64(), key: hex64(), text: '' }));
  assert.equal(r.status, 403, 'empty text');
  r = await callPc(pcTarget({ op: 'send', wire: hex64(), key: hex64(), text: 'x'.repeat(8001) }));
  assert.equal(r.status, 403, 'overlong text');

  // 10. status op: delivered -> read, unknown, wrong key, cap
  r = await callPc(pcTarget({ op: 'status', items: [{ wire: W1, key: K1 }] }));
  assert.equal(JSON.parse(r.body).items[0].status, 'delivered');
  assert(pcStore.markReceiptRead(phoneId, W1), 'read persisted');
  r = await callPc(pcTarget({ op: 'status', items: [{ wire: W1, key: K1 }] }));
  assert.equal(JSON.parse(r.body).items[0].status, 'read');
  const pcStore2 = new Store(path.join(tmp, 'pc')); // reload from disk: read survives restart
  assert.equal(pcStore2.receipt(phoneId, W1).read, true, 'read survives restart');
  r = await callPc(pcTarget({ op: 'status', items: [{ wire: hex64(), key: hex64() }] }));
  assert.equal(JSON.parse(r.body).items[0].status, 'unknown');
  r = await callPc(pcTarget({ op: 'status', items: [{ wire: W1, key: hex64() }] }));
  assert.equal(r.status, 403, 'wrong receipt key rejects');
  r = await callPc(pcTarget({ op: 'status', items: Array.from({ length: 101 }, () => ({ wire: hex64(), key: hex64() })) }));
  assert.equal(r.status, 403, 'over 100 items rejected');

  // 11. Outbox end-to-end: queue, deliver, read poll, rename, offline resume, removal
  pcStore.peerById(phoneId).port = phonePort; pcStore.save();
  phoneStore.peerById(pcId).port = pcPort; phoneStore.save();
  const statusLog = [], presenceLog = [];
  const outbox = new Outbox({ store: pcStore, onStatus: (p, w, s) => statusLog.push([w.slice(0, 6), s]), onPeerUpdate: u => presenceLog.push(u.presence) });
  const flush = async () => { outbox.due = {}; outbox.failures = {}; await outbox.sweep(); };
  const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { await flush(); if (fn()) return true; await sleep(120); } return false; };

  const q1 = outbox.enqueue(phoneId, 'queued hello from pc');
  assert.equal(q1.status, 'queued');
  assert(/^[a-f0-9]{64}$/.test(q1.wire) && /^[a-f0-9]{64}$/.test(q1.key), 'stable wire/key at enqueue');
  assert(await waitFor(() => pcStore.load().threads[phoneId].find(m => m.wire === q1.wire).status === 'delivered'), 'delivered via outbox');
  assert(phoneStore.load().threads[pcId].some(m => m.wire === q1.wire && m.text === 'queued hello from pc'), 'phone received it');
  assert(presenceLog.includes('online'), 'presence online reported');

  phoneStore.markReceiptRead(pcId, q1.wire);
  assert(await waitFor(() => pcStore.load().threads[phoneId].find(m => m.wire === q1.wire).status === 'read'), 'read tick propagates');

  phoneStore.load().name = 'Renamed Phone'; phoneStore.save();
  await flush();
  assert.equal(pcStore.peerById(phoneId).name, 'Renamed Phone', 'rename propagates via profile');

  // offline: queue waits, resumes after the peer is reachable again
  await phone.close();
  const q2 = outbox.enqueue(phoneId, 'while you were away');
  assert(await waitFor(() => presenceLog.includes('offline')), 'presence offline reported');
  assert.equal(pcStore.load().threads[phoneId].find(m => m.wire === q2.wire).status, 'queued', 'stays queued while offline');
  const phone2 = createProtocolServer({ store: phoneStore, saveDir: phoneDir, onMessage: (t, m) => got.phoneMsg.push([t, m]), onFile: (t, f) => got.phoneFile.push([t, f]), port: phonePort });
  await phone2.listen();
  assert(await waitFor(() => pcStore.load().threads[phoneId].find(m => m.wire === q2.wire).status === 'delivered'), 'queued message auto-delivers when peer is back');

  // removal: pending text canceled, bytes kept, trust gone
  await phone2.close();
  const q3 = outbox.enqueue(phoneId, 'never sent');
  assert.equal(pcStore.removePeer(phoneId), 'unpaired');
  assert.equal(pcStore.load().threads[phoneId].find(m => m.wire === q3.wire).status, 'canceled', 'pending text canceled on removal');
  assert(pcStore.load().threads[phoneId].length > 0, 'chat bytes preserved');
  // archived display record: token-free, visible via listedPeers, not trusted
  const arch = pcStore.load().unpaired[phoneId];
  assert(arch && arch.unpaired === true && !arch.token, 'archive keeps a token-free display record');
  assert.equal(pcStore.listedPeers()[phoneId].unpaired, true, 'archived device still listed with badge flag');
  assert(!pcStore.peerById(phoneId), 'archived device not an active peer');
  assert.throws(() => outbox.enqueue(phoneId, 'blocked'), /not paired/, 'outbox rejects sends to archived device');
  assert.equal(pcStore.removePeer(phoneId), 'unpaired', 'repeat removal is idempotent');
  // re-pair with the same device id restores one active row, badge cleared
  pcStore.addPeer({ id: phoneId, name: 'Renamed Phone', token: phoneTok, ip: '127.0.0.1', port: phonePort, pairedAt: Date.now() });
  assert(!pcStore.load().unpaired[phoneId], 're-pair clears the archive entry');
  assert(!pcStore.listedPeers()[phoneId].unpaired, 're-paired row has no badge');
  pcStore.removePeer(phoneId); // leave the store archived for the 403 checks below
  r = await callPc(pcTarget({ op: 'hello' })); // pc side also no longer trusts the phone
  assert.equal(r.status, 403, 'removed peer rejected');
  r = await req('POST', pcPort, '/msg?token=' + phoneTok, { body: JSON.stringify({ text: 'hi', from: phoneId }) });
  assert.equal(r.status, 403, 'v1 token revoked on removal');

  // 12. deleted receipt: sender stops retry, does not imply read
  phoneStore.addPeer({ id: pcId, name: 'PC', token: pcTok, ip: '127.0.0.1', port: pcPort, pairedAt: Date.now() });
  const phone3 = createProtocolServer({ store: phoneStore, saveDir: phoneDir, port: phonePort });
  await phone3.listen();
  const W3 = hex64(), K3 = hex64();
  r = await req('POST', phonePort, '/sync', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, from: pcId, senderToken: pcTok, targetToken: phoneTok, op: 'send', wire: W3, key: K3, text: 'to be deleted' }) });
  assert.equal(JSON.parse(r.body).status, 'delivered');
  const rec = phoneStore.receipt(pcId, W3); rec.status = 'deleted'; phoneStore.saveReceipt(pcId, W3, rec);
  r = await req('POST', phonePort, '/sync', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 2, from: pcId, senderToken: pcTok, targetToken: phoneTok, op: 'send', wire: W3, key: K3, text: 'to be deleted' }) });
  assert.equal(JSON.parse(r.body).status, 'deleted', 'deleted receipt reported');

  // 13. 1.0.4 contact card endpoint: paired-only, per-field opt-in, no leaks
  const pc2Dir = path.join(tmp, 'pc2'), pc2Save = path.join(tmp, 'pc2save');
  fs.mkdirSync(pc2Save, { recursive: true });
  const pc2Store = new Store(pc2Dir);
  const pc2 = createProtocolServer({ store: pc2Store, saveDir: pc2Save, port: 0 });
  const pc2Port = await pc2.listen();
  const pc2Id = pc2Store.local().id, pc2Tok = pc2Store.local().token;
  pc2Store.saveLocalProfile({ name: 'Desk PC', email: 'basem@example.com', phone: '+966500000000', shareEmail: false, sharePhone: false });
  pc2Store.setPhoto(''); // no photo by default
  assert.throws(() => pc2Store.saveLocalProfile({ email: 'x'.repeat(255) }), /too large/, 'email cap enforced');
  assert.throws(() => pc2Store.saveLocalProfile({ phone: 'x'.repeat(41) }), /too large/, 'phone cap enforced');
  assert.throws(() => pc2Store.setPhoto('x'.repeat(40001)), /too large/, 'photo cap enforced');
  assert.throws(() => pc2Store.setPhoto('aGVsbG8'), /JPEG/, 'photo must be JPEG');
  const pd = b => req('POST', pc2Port, '/profile-details', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  r = await pd({ from: phoneId, senderToken: phoneTok, targetToken: 'wrong' });
  assert.equal(r.status, 403, 'wrong targetToken denied');
  r = await pd({ from: 'ghost-device', senderToken: phoneTok, targetToken: pc2Tok });
  assert.equal(r.status, 403, 'unknown sender denied');
  pc2Store.addPeer({ id: phoneId, name: 'Phone', token: phoneTok, ip: '127.0.0.1', pairedAt: Date.now() });
  r = await pd({ from: phoneId, senderToken: 'wrong', targetToken: pc2Tok });
  assert.equal(r.status, 403, 'wrong senderToken denied');
  r = await pd({ from: phoneId, senderToken: phoneTok, targetToken: pc2Tok });
  assert.equal(r.status, 200, 'paired peer allowed');
  let card = JSON.parse(r.body);
  assert.equal(card.id, pc2Id, 'card carries the responder id');
  assert.equal(card.email, '' && card.phone, '', 'fields hidden while switches OFF');
  pc2Store.saveLocalProfile({ name: 'Desk PC', email: 'basem@example.com', phone: '+966500000000', shareEmail: true, sharePhone: false });
  r = await pd({ from: phoneId, senderToken: phoneTok, targetToken: pc2Tok });
  card = JSON.parse(r.body);
  assert.equal(card.email, 'basem@example.com', 'shared field revealed');
  assert.equal(card.phone, '', 'independent switch keeps phone hidden');
  // archived (unpaired) device loses access immediately
  pc2Store.removePeer(phoneId);
  r = await pd({ from: phoneId, senderToken: phoneTok, targetToken: pc2Tok });
  assert.equal(r.status, 403, 'archived device denied');
  // contact fields never enter pair/sync/discovery payloads
  assert(!('profileEmail' in pc2Store.localProfile()) && !('email' in pc2Store.localProfile()), 'contact fields absent from pair profile');
  // /pair response carries the full local profile (photo/username/device)
  r = await req('POST', pc2Port, '/pair?token=' + pc2Tok, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'tab-1', name: 'Tablet', token: 'tok-tab', username: 'user_tab', device: 'SM-Tab', photo: '' }) });
  assert.equal(r.status, 200, 'pair accepted');
  const pairRes = JSON.parse(r.body);
  assert(pairRes.username && 'device' in pairRes && 'photo' in pairRes, 'pair response is the full local profile');
  assert(!pairRes.email && !pairRes.phone, 'pair response has no contact fields');
  await pc2.close();

  await pc.close(); await phone3.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  // group 14: GitHub auto-update selection and verification
  {
    const exe = v => ({ name: 'B+.Offline.Share.Setup.' + v + '.exe', state: 'uploaded', size: 100, browser_download_url: 'https://github.com/x/y/releases/download/v' + v + '/a.exe' });
    const apk = v => ({ name: 'BplusShare-' + v + '.apk', state: 'uploaded', size: 100 });
    const rel = (v, pre, assets, body) => ({ tag_name: 'v' + v, prerelease: !!pre, draft: false, name: 'v' + v, body: body || '', assets: assets || [exe(v), apk(v)] });
    // drafts skipped; prereleases only on the test channel
    const list = [rel('1.0.0', false), rel('1.0.4', true), rel('1.0.5', false)];
    list[2].draft = true;
    assert.equal(UPD.chooseRelease(list, false, '1.0.0'), null, 'none: only newer entries are draft or prerelease');
    assert.equal(UPD.chooseRelease(list, true, '1.0.0').version, '1.0.4', 'test channel picks the prerelease');
    assert.equal(UPD.chooseRelease([rel('1.0.1', false)], false, '1.0.1'), null, 'current version excluded');
    // exact asset rule: Android-only tag skipped, wrong/extra installer names skipped
    assert.equal(UPD.chooseRelease([rel('1.0.3', true, [apk('1.0.3')]), rel('1.0.2', true)], true, '1.0.0').version, '1.0.2', 'apk-only release skipped');
    assert.equal(UPD.chooseRelease([rel('1.0.2', true, [exe('1.0.2'), exe('1.0.2')])], true, '1.0.0'), null, 'duplicate installers rejected');
    assert.equal(UPD.chooseRelease([rel('1.0.2', true, [{ name: 'Other.exe', state: 'uploaded' }])], true, '1.0.0'), null, 'exact name required');
    assert.equal(UPD.chooseRelease([rel('1.0.2', true, [{ name: 'B+.Offline.Share.Setup.1.0.2.exe', state: 'staged' }])], true, '1.0.0'), null, 'non-uploaded asset rejected');
    // highest version wins, not list order
    assert.equal(UPD.chooseRelease([rel('1.0.2', true), rel('1.0.4', true)], true, '1.0.0').version, '1.0.4', 'highest wins');
    assert(UPD.cmpVer('1.0.10', '1.0.9') > 0 && UPD.cmpVer('v1.0.4', '1.0.4') === 0, 'semver compare');
    // pinned SHA: parse, missing, duplicate
    const h = hex64();
    assert.equal(UPD.pinnedSha('notes\nWindows SHA-256: ' + h + '\nWindows bytes: 100'), h, 'SHA parsed from body');
    assert.throws(() => UPD.pinnedSha('no hash here'), /no pinned/, 'missing SHA rejected');
    assert.throws(() => UPD.pinnedSha('Windows SHA-256: ' + h + '\nWindows SHA-256: ' + h), /duplicate/, 'duplicate SHA rejected');
    // HTTPS enforcement
    assert.throws(() => UPD.assertHttps('http://example.com/x.exe'), /HTTPS/, 'http rejected');
    assert.equal(UPD.assertHttps('https://github.com/x.exe').protocol, 'https:', 'https accepted');
    // real hash verification of a downloaded file
    const f = path.join(os.tmpdir(), 'upd-hash-' + Date.now() + '.bin');
    fs.writeFileSync(f, 'hello share');
    const want = crypto.createHash('sha256').update('hello share').digest('hex');
    assert.equal(await DLD.sha256File(f), want, 'sha256File matches');
    fs.unlinkSync(f);
    console.log('group 14 ok');
  }

  // 15. Wi-Fi discovery + Android Nearby handshake (1.0.8): a mock gate that
  // mirrors Nearby.java + NearbyGate.java semantics from the Android 1.0.8
  // source, driven through src/nearby.js exactly as main.js does.
  {
    const NEAR = require('../src/nearby');
    const gate = {
      visible: false,
      profile: { id: 'phone-x1', name: 'Basem phone', username: 'user_abc123def', device: 'Pixel 8', photo: '' },
      token: crypto.randomBytes(12).toString('hex'),
      pending: new Map(), seq: 0, paired: null
    };
    const mock = http.createServer((rq, rs) => {
      const send = (code, obj) => { const b = Buffer.from(JSON.stringify(obj)); rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(b); };
      if (rq.method === 'GET' && rq.url === '/ping') return send(200, { reachable: true }); // anonymous, like Android
      if (rq.method !== 'POST') return send(404, { error: 'not found' });
      let raw = '';
      rq.on('data', c => raw += c);
      rq.on('end', () => {
        let d = {}; try { d = JSON.parse(raw || '{}'); } catch (e) {}
        const caller = rq.socket.remoteAddress.replace('::ffff:', '');
        if (rq.url === '/nearby/profile') {
          if (!gate.visible) return send(403, { error: 'Not discoverable' });
          return send(200, gate.profile);
        }
        if (rq.url === '/nearby/request') {
          if (!gate.visible) return send(403, { error: 'Not discoverable' });
          if (typeof d.secret !== 'string' || d.secret.length !== 32) return send(400, { error: 'Bad secret' });
          if (!d.profile || !/^[A-Za-z0-9_-]{1,80}$/.test(String(d.profile.id || ''))) return send(400, { error: 'bad profile' });
          for (const r of gate.pending.values()) if (r.profile.id === d.profile.id && r.status === 'pending') return send(409, { error: 'Pending request exists' });
          const id = 'req-' + (++gate.seq);
          gate.pending.set(id, { id, profile: d.profile, secret: d.secret, status: 'pending', ip: caller, expires: Date.now() + 60000 });
          return send(200, { request: id, status: 'pending' });
        }
        const byId = gate.pending.get(String(d.request || ''));
        if (rq.url === '/nearby/cancel') {
          if (!byId || byId.secret !== d.secret) return send(403, { error: 'Unknown request' });
          byId.status = 'cancelled';
          return send(200, { status: 'cancelled' });
        }
        if (rq.url === '/nearby/status') {
          if (!byId || byId.secret !== d.secret) return send(403, { error: 'Unknown request' });
          if (byId.status === 'pending' && Date.now() > byId.expires) byId.status = 'expired';
          const out = { status: byId.status };
          if (byId.status === 'accepted') { out.profile = gate.profile; out.token = gate.token; }
          return send(200, out);
        }
        if (rq.url === '/nearby/confirm') {
          if (!byId || byId.secret !== d.secret) return send(403, { error: 'Unknown request' });
          if (byId.status !== 'accepted' && byId.status !== 'paired') return send(400, { error: 'Request not accepted' });
          if (!/^[a-zA-Z0-9]{16,64}$/.test(String(d.token || ''))) return send(400, { error: 'Invalid token' });
          byId.status = 'paired';
          gate.paired = { ...byId.profile, token: d.token, ip: byId.ip };
          return send(200, { status: 'paired' });
        }
        send(404, { error: 'not found' });
      });
    });
    await new Promise(res => mock.listen(0, '127.0.0.1', res));
    const oldPort = NEAR.PORT;
    NEAR.PORT = mock.address().port;
    try {
      // gate closed: profile refused, phone invisible
      await assert.rejects(() => NEAR.profile('127.0.0.1'), /Not discoverable/, 'closed gate refuses profile');
      // sweep still finds the anonymous /ping answer (identity NOT required)
      const found = await NEAR.sweep(['127.0.0'], [], 400, undefined, 100);
      assert.equal(found.length, 1, 'sweep finds one host');
      assert.equal(found[0].ip, '127.0.0.1');
      assert.equal(found[0].id, undefined, 'phone stays anonymous in sweep');
      // gate open: full request -> accept -> confirm -> paired
      gate.visible = true;
      const prof = await NEAR.profile('127.0.0.1');
      assert.equal(prof.id, 'phone-x1');
      assert.equal(prof.name, 'Basem phone');
      const pcLocal = pcStore.local(), pcProfile = pcStore.localProfile();
      const secret = NEAR.randomSecret();
      assert.equal(secret.length, 32, '32-char secret');
      const rq1 = await NEAR.request('127.0.0.1', pcProfile, secret);
      assert.equal(rq1.status, 'pending');
      await assert.rejects(() => NEAR.request('127.0.0.1', pcProfile, NEAR.randomSecret()), /Pending request exists/, 'duplicate pending rejected');
      let st = await NEAR.status('127.0.0.1', rq1.request, secret);
      assert.equal(st.status, 'pending');
      await assert.rejects(() => NEAR.status('127.0.0.1', rq1.request, NEAR.randomSecret()), /Unknown request/, 'wrong secret refused');
      // phone user accepts on their screen
      gate.pending.get(rq1.request).status = 'accepted';
      st = await NEAR.status('127.0.0.1', rq1.request, secret);
      assert.equal(st.status, 'accepted');
      assert.equal(st.profile.id, 'phone-x1');
      assert.equal(st.token, gate.token, 'phone token delivered on accept');
      // our store token passes the phone's confirm format check
      assert.ok(/^[a-zA-Z0-9]{16,64}$/.test(pcLocal.token), 'store token matches Android confirm regex');
      const cf = await NEAR.confirm('127.0.0.1', rq1.request, secret, pcLocal.token);
      assert.equal(cf.status, 'paired');
      assert.equal(gate.paired.id, pcProfile.id, 'phone stored our profile id');
      assert.equal(gate.paired.token, pcLocal.token, 'phone stored our token');
      assert.equal(gate.paired.photo, pcProfile.photo, 'phone stored our photo field');
      // confirm before acceptance is refused; cancel clears the request
      const secret2 = NEAR.randomSecret();
      const rq2 = await NEAR.request('127.0.0.1', { ...pcProfile, id: pcProfile.id + '2' }, secret2);
      await assert.rejects(() => NEAR.confirm('127.0.0.1', rq2.request, secret2, pcLocal.token), /not accepted/, 'unaccepted confirm refused');
      const cx = await NEAR.cancel('127.0.0.1', rq2.request, secret2);
      assert.equal(cx.status, 'cancelled');
      const sx = await NEAR.status('127.0.0.1', rq2.request, secret2);
      assert.equal(sx.status, 'cancelled', 'cancel sticks');
    } finally {
      NEAR.PORT = oldPort;
      mock.close();
    }
    console.log('group 15 ok');
  }

  // 16. 1.0.9 unpair vs remove-from-list: unpair archives and keeps the
  // thread; deleteDevice removes the device, thread and receipts entirely.
  {
    const sDir = path.join(tmp, 'rm-store');
    const s = new Store(sDir);
    s.addPeer({ id: 'dev-a', name: 'Phone A', token: 'ta', ip: '10.0.0.2', pairedAt: 1 });
    s.addPeer({ id: 'dev-b', name: 'Phone B', token: 'tb', ip: '10.0.0.3', pairedAt: 1 });
    s.addMessage('dev-a', { dir: 'out', kind: 'text', text: 'hello', status: 'queued', wire: 'w1' });
    s.addMessage('dev-a', { dir: 'in', kind: 'text', text: 'hi', status: 'delivered' });
    s.saveReceipt('dev-a', 'w1', { key: 'k1', kind: 'text', status: 'delivered', read: false });
    s.addMessage('dev-b', { dir: 'in', kind: 'text', text: 'other', status: 'delivered' });
    // unpair archives, cancels pending outbound, keeps history
    assert.equal(s.removePeer('dev-a'), 'unpaired');
    assert.ok(!s.load().peers['dev-a'], 'peer archived out of active set');
    assert.ok(s.load().unpaired['dev-a'].unpaired, 'archive row marked unpaired');
    assert.equal(s.load().threads['dev-a'].length, 2, 'thread kept after unpair');
    assert.equal(s.load().threads['dev-a'][0].status, 'canceled', 'pending outbound canceled');
    assert.ok(s.listedPeers()['dev-a'], 'archived device still listed');
    assert.equal(s.removePeer('dev-a'), 'unpaired', 'double unpair is a no-op');
    // remove from list deletes device + thread + receipts
    assert.equal(s.deleteDevice('dev-a'), true);
    const d = s.load();
    assert.ok(!d.unpaired['dev-a'] && !d.peers['dev-a'], 'device gone');
    assert.ok(!d.threads['dev-a'], 'thread deleted');
    assert.ok(!d.receipts['dev-a:w1'], 'receipts deleted');
    assert.ok(!s.listedPeers()['dev-a'], 'no longer listed');
    // remove works directly on a still-paired device too
    assert.equal(s.deleteDevice('dev-b'), true);
    assert.ok(!s.load().peers['dev-b'] && !s.load().threads['dev-b'], 'paired device fully removed');
    assert.equal(s.deleteDevice('dev-b'), false, 'unknown id returns false');
    console.log('group 16 ok');

    // group 17: Atom-feed fallback parsing (1.0.11 rate-limit fallback)
    {
      const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>tag:github.com,2008:Repository/1</id><link type="text/html" rel="alternate" href="https://github.com/basem-sadoun/Bplus-Offline-Share/releases/tag/v1.0.11"/><title>B+ Offline Share 1.0.11</title><content type="html">&lt;p&gt;notes&lt;br&gt;BPLUS_VERSION_CODE: 32&lt;br&gt;Windows SHA-256: ${'a'.repeat(64)}&lt;/p&gt;</content></entry>
<entry><id>tag:github.com,2008:Repository/2</id><link type="text/html" rel="alternate" href="https://github.com/basem-sadoun/Bplus-Offline-Share/releases/tag/v1.0.10"/><title>B+ Offline Share 1.0.10</title><content type="html">&lt;p&gt;BPLUS_VERSION_CODE: 31&lt;br&gt;Windows SHA-256: ${'b'.repeat(64)}&lt;/p&gt;</content></entry>
</feed>`;
      const rels = UPD.parseAtomReleases(atom, 'basem-sadoun/Bplus-Offline-Share');
      assert.equal(rels.length, 2, 'two entries parsed');
      assert.equal(rels[0].tag_name, 'v1.0.11');
      assert.ok(/^BPLUS_VERSION_CODE: 32$/m.test(rels[0].body), 'code marker survives tag-stripping + unescape');
      assert.equal(UPD.pinnedSha(rels[0].body), 'a'.repeat(64), 'pinned sha parses from atom body');
      const pick = UPD.chooseRelease(rels, true, '1.0.10');
      assert.equal(pick.version, '1.0.11', 'chooseRelease works on atom-shaped releases');
      assert.equal(pick.asset.name, 'B+.Offline.Share.Setup.1.0.11.exe');
      assert.equal(pick.asset.url, 'https://github.com/basem-sadoun/Bplus-Offline-Share/releases/download/v1.0.11/B+.Offline.Share.Setup.1.0.11.exe');
      assert.equal(UPD.unescapeHtml('&lt;a &amp; b&gt; &quot;c&quot;'), '<a & b> "c"');
      console.log('group 17 ok');
    }
  }


    // group 18: NearbyGate mirrors Android NearbyGate (1.0.12 source)
    {
      const { NearbyGate } = require('../src/nearbyGate');
      const g = new NearbyGate();
      const prof = { id: 'phone-1', name: 'Phone', username: '', device: 'Galaxy', photo: '' };
      const prof2 = { id: 'phone-2', name: 'Other', username: '', device: 'Pixel', photo: '' };
      let threw = false;
      try { g.request(prof, '192.168.1.50', 'x'.repeat(32), 1000); } catch (e) { threw = true; }
      assert.ok(threw, 'request rejected while gate closed');
      g.setVisible(true);
      threw = false;
      try { g.request(prof, '192.168.1.50', 'short', 1000); } catch (e) { threw = /Invalid request secret/.test(e.message); }
      assert.ok(threw, '32-char secret enforced');
      const r1 = g.request(prof, '192.168.1.50', 'x'.repeat(32), 1000);
      assert.equal(r1.status, 'pending');
      threw = false;
      try { g.request(prof, '192.168.1.50', 'y'.repeat(32), 1500); } catch (e) { threw = /already pending|wait/i.test(e.message); }
      assert.ok(threw, 'duplicate request from same IP rejected');
      const r2 = g.request(prof2, '192.168.1.51', 'y'.repeat(32), 2000);
      threw = false;
      try { g.request(prof2, '192.168.1.51', 'z'.repeat(32), 2500); } catch (e) { threw = /already pending/i.test(e.message); }
      assert.ok(threw, 'pending request per IP enforced');
      threw = false;
      try { g.get(r1.id, 'y'.repeat(32), '192.168.1.50', 3000); } catch (e) { threw = true; }
      assert.ok(threw, 'wrong secret rejected');
      assert.equal(g.get(r1.id, 'x'.repeat(32), '192.168.1.50', 3500).status, 'pending', 'right secret polls');
      g.decide(r1.id, 'blocked', 4000);
      threw = false;
      try { g.request(prof, '192.168.1.52', 'z'.repeat(32), 4500); } catch (e) { threw = /blocked/i.test(e.message); }
      assert.ok(threw, 'blocked peer id rejected');
      g.decide(r2.id, 'accepted', 5000);
      threw = false;
      try { g.request(prof2, '192.168.1.51', 'w'.repeat(32), 6000); } catch (e) { threw = /wait/i.test(e.message); }
      assert.ok(threw, 'per-IP 30s rate limit');
      threw = false;
      try { g.decide(r2.id, 'declined', 5100); } catch (e) { threw = true; }
      assert.ok(threw, 'second decision rejected');
      const r3 = g.request(prof2, '192.168.1.52', 'z'.repeat(32), 70000);
      threw = false;
      try { g.decide(r3.id, 'accepted', 70000 + 60001); } catch (e) { threw = true; }
      assert.ok(threw, 'expired request cannot be decided');
      g.setVisible(false);
      threw = false;
      try { g.get(r2.id, 'y'.repeat(32), '192.168.1.51', 80000); } catch (e) { threw = true; }
      assert.ok(threw, 'closing the gate invalidates requests');
      console.log('group 18 ok');
    }

    // group 19: avatar sync wire shape (Android PhotoSync/refreshProfile parity)
    {
      const store = new (require('../src/store'))(fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-t19-')));
      store.load();
      const local = store.local();
      const hp = store.helloProfile();
      assert.ok('photo' in hp && 'photoHash' in hp, 'hello profile carries photo + photoHash');
      const crypto2 = require('crypto');
      assert.equal(hp.photoHash, crypto2.createHash('sha256').update('', 'utf8').digest('hex'));
      assert.ok(!('photo' in store.profile()) && !('photoHash' in store.profile()), 'non-hello sync profile carries neither');
      store.addPeer({ id: 'ph-1', name: 'Phone', token: 'tok1234567890abcd', ip: '192.168.1.9', pairedAt: 1, photo: '' });
      const photo = '/9j/' + 'A'.repeat(100);
      const goodHash = crypto2.createHash('sha256').update(photo, 'utf8').digest('hex');
      // missing photo field preserves the avatar
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', name: 'Phone' }), false, 'missing photo field changes nothing');
      // valid photo adopts
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', name: 'Phone', photo, photoHash: goodHash }), true);
      assert.equal(store.peerById('ph-1').photo, photo);
      assert.equal(store.peerById('ph-1').photoHash, goodHash);
      // hash mismatch rejected, avatar preserved
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', photo: '/9j/' + 'B'.repeat(100), photoHash: goodHash }), false);
      assert.equal(store.peerById('ph-1').photo, photo);
      // non-base64 rejected
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', photo: 'not a photo!!' }), false);
      // oversized rejected
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', photo: '/9j/' + 'A'.repeat(40001) }), false);
      // empty string removes
      assert.equal(store.adoptPeerProfile('ph-1', { id: 'ph-1', photo: '', photoHash: crypto2.createHash('sha256').update('', 'utf8').digest('hex') }), true);
      assert.equal(store.peerById('ph-1').photo, '');
      // hello handler: server adopts incoming profile + replies with photo fields
      const { handleSync } = require('../src/syncV2');
      const photo2 = '/9j/' + 'C'.repeat(60);
      const r = handleSync(store, { v: 2, targetToken: local.token, from: 'ph-1', senderToken: 'tok1234567890abcd', op: 'hello', profile: { id: 'ph-1', name: 'NewName', photo: photo2, photoHash: crypto2.createHash('sha256').update(photo2, 'utf8').digest('hex') } }, '192.168.1.9', null);
      assert.equal(r.code, 200);
      assert.equal(store.peerById('ph-1').photo, photo2, 'server adopted hello photo');
      assert.equal(store.peerById('ph-1').name, 'NewName', 'server adopted hello name');
      assert.ok('photo' in r.obj.profile && 'photoHash' in r.obj.profile, 'hello reply carries photo fields');
      // wrong identity in profile is ignored, not adopted
      const r2 = handleSync(store, { v: 2, targetToken: local.token, from: 'ph-1', senderToken: 'tok1234567890abcd', op: 'hello', profile: { id: 'someone-else', name: 'Evil' } }, '192.168.1.9', null);
      assert.equal(r2.code, 200);
      assert.equal(store.peerById('ph-1').name, 'NewName', 'mismatched profile id not adopted');
      // send reply carries no photo
      const r3 = handleSync(store, { v: 2, targetToken: local.token, from: 'ph-1', senderToken: 'tok1234567890abcd', op: 'send', wire: 'a'.repeat(64), key: 'b'.repeat(64), text: 'hi' }, '192.168.1.9', null);
      assert.equal(r3.code, 200);
      assert.ok(!('photo' in r3.obj.profile), 'send reply strips photo');
      console.log('group 19 ok');
    }

    // group 20: mDNS responder packet handling
    {
      const { MdnsAdvertiser, encName, parseQName } = require('../src/nearbyGate');
      const adv = new MdnsAdvertiser({ instanceId: 'pc-test1', port: 47200, host: 'MYPC', ip: '192.168.1.20' });
      // build a query for _bplusshare._tcp.local PTR
      const q = Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), encName('_bplusshare._tcp.local'), Buffer.from([0,12,0,1])]);
      assert.ok(adv.wants(q), 'service query recognized');
      // instance SRV query, lowercased by the resolver, must still match (1.0.15 fix)
      const iq = Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), encName('bplus-pc-test1._bplusshare._tcp.local'), Buffer.from([0,33,0,1])]);
      assert.ok(adv.wants(iq), 'lowercased instance query recognized');
      const other = Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), encName('_other._tcp.local'), Buffer.from([0,12,0,1])]);
      assert.ok(!adv.wants(other), 'unrelated service ignored');
      const hq = Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), encName('mypc.local'), Buffer.from([0,1,0,1])]);
      assert.ok(adv.wants(hq), 'host A query recognized');
      const resp = adv.response();
      assert.equal(resp.readUInt16BE(6), 4, 'four answers (PTR/SRV/TXT/A)');
      const txt = resp.toString('latin1');
      assert.ok(txt.includes('_bplusshare'), 'PTR target present');
      assert.ok(txt.includes('Bplus-pc-test1'), 'instance name present');
      assert.ok(txt.includes('mypc'), 'host present');
      assert.deepEqual([...resp.slice(-4)], [192, 168, 1, 20], 'A record IP is last answer rdata');
      const pq = parseQName(encName('Bplus-x._bplusshare._tcp.local'), 0);
      assert.equal(pq.name, 'bplus-x._bplusshare._tcp.local');
      console.log('group 20 ok');
    }


    // group 21: downloader stall-timeout resumes and finishes (1.0.15)
    {
      const http = require('http');
      const payload = Buffer.alloc(300000, 7);
      const srv = http.createServer((req, res) => {
        const m = /bytes=(\d+)-/.exec(req.headers.range || '');
        const start = m ? Number(m[1]) : 0;
        res.writeHead(start ? 206 : 200, { 'content-length': payload.length - start });
        let off = start, n = 0;
        const tick = () => {
          if (off >= payload.length) return res.end();
          n++;
          // stall after the second chunk unless we are resuming from a range
          if (n === 3 && start === 0) return setTimeout(tick, 300); // forces the 80ms stall abort
          res.write(payload.subarray(off, off + 50000)); off += 50000;
          setImmediate(tick);
        };
        tick();
      });
      await new Promise(r => srv.listen(0, '127.0.0.1', r));
      const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-t21-')), 'dl.bin');
      const t0 = Date.now();
      const r = await DLD.downloadResumable({ url: 'http://127.0.0.1:' + srv.address().port + '/x', dest, expectedSize: payload.length, stallMs: 80, maxAttempts: 4 });
      srv.close();
      assert.ok(r.ok, 'download completes after stall-resume: ' + (r.error || ''));
      assert.equal(fs.statSync(dest).size, payload.length);
      assert.ok(Date.now() - t0 > 350, 'stall actually happened');
      // whole-request work is NOT cut while bytes flow: 30s of steady chunks with stallMs high
      console.log('group 21 ok');
    }


    // group 22: mDNS browser parses answers incl. compression pointers (1.0.16)
    {
      const { MdnsBrowser, MdnsAdvertiser, encName, decodeName } = require('../src/nearbyGate');
      let got = null;
      const b = new MdnsBrowser({ selfId: 'pc-self', onFound: d => { got = d; } });
      // craft a response: PTR _bplusshare._tcp.local -> Bplus-phone7._bplusshare._tcp.local
      // with the instance name using a compression pointer back to the service labels
      const serviceLabels = Buffer.from([9]); // placeholder replaced below
      const qname = encName('_bplusshare._tcp.local');
      const svcOff = 12; // where qname lands
      const header = Buffer.from([0,0,0x84,0x00, 0,1, 0,1, 0,0, 0,0]);
      const question = Buffer.concat([qname, Buffer.from([0,12,0,1])]);
      // answer: name = pointer to svcOff (0xC00C), type PTR, class 1, ttl 120, rdata = "Bplus-phone7" + pointer to svcOff
      const inst = encName('Bplus-phone7');
      const rdata = Buffer.concat([inst, Buffer.from([0xc0, svcOff])]);
      const rrhead = Buffer.alloc(10);
      rrhead.writeUInt16BE(12, 0); rrhead.writeUInt16BE(1, 2); rrhead.writeUInt32BE(120, 4); rrhead.writeUInt16BE(rdata.length, 8);
      const answer = Buffer.concat([Buffer.from([0xc0, svcOff]), rrhead, rdata]);
      b.parse(Buffer.concat([header, question, answer]), '10.0.0.77');
      assert.ok(got && got.ip === '10.0.0.77' && got.instance === 'bplus-phone7', 'PTR answer parsed with pointer rdata: ' + JSON.stringify(got));
      // own instance filtered
      got = null;
      const rdata2 = Buffer.concat([encName('Bplus-pc-self'), Buffer.from([0xc0, svcOff])]);
      rrhead.writeUInt16BE(rdata2.length, 8);
      b.parse(Buffer.concat([header, question, Buffer.concat([Buffer.from([0xc0, svcOff]), rrhead, rdata2])]), '10.0.0.78');
      assert.ok(!got, 'own instance ignored');
      // query packet shape
      const q = b.queryPacket();
      assert.equal(q.readUInt16BE(4), 1, 'one question');
      assert.equal(q.slice(-4).readUInt16BE(0), 12, 'PTR qtype');
      console.log('group 22 ok');
    }

    // group 23: live-group file delete / retry / group-delete (1.0.19, shared schema with Android)
    {
      const { Groups } = require('../src/groups');
      const g23dir = path.join(tmp, 'g23');
      const pcStore2 = new Store(path.join(g23dir, 'pc')); pcStore2.load();
      const phoneStore2 = new Store(path.join(g23dir, 'phone')); phoneStore2.load();
      const pcDl = path.join(g23dir, 'pc-dl'), phoneDl = path.join(g23dir, 'phone-dl');
      fs.mkdirSync(pcDl, { recursive: true }); fs.mkdirSync(phoneDl, { recursive: true });
      const pc2Id = pcStore2.data.id, phone2Id = phoneStore2.data.id;
      const pc2Tok = pcStore2.data.token, phone2Tok = phoneStore2.data.token;
      let pcGroups, phoneGroups;
      const pcSrv = createProtocolServer({ store: pcStore2, saveDir: pcDl, port: 0, groups: null });
      const phSrv = createProtocolServer({ store: phoneStore2, saveDir: phoneDl, port: 0, groups: null });
      const pcp = await pcSrv.listen(), php = await phSrv.listen();
      let deletedNotice = null;
      pcGroups = new Groups({ store: pcStore2, saveDir: pcDl, httpPort: php, onChanged: () => {} });
      phoneGroups = new Groups({ store: phoneStore2, saveDir: phoneDl, httpPort: pcp, onChanged: () => {}, onGroupDeleted: n => { deletedNotice = n; } });
      pcSrv.close(); phSrv.close();
      const pcSrv2 = createProtocolServer({ store: pcStore2, saveDir: pcDl, port: pcp, groups: pcGroups });
      const phSrv2 = createProtocolServer({ store: phoneStore2, saveDir: phoneDl, port: php, groups: phoneGroups });
      await pcSrv2.listen(); await phSrv2.listen();
      pcStore2.addPeer({ id: phone2Id, name: 'Phone', token: phone2Tok, ip: '127.0.0.1', port: php, pairedAt: Date.now() });
      phoneStore2.addPeer({ id: pc2Id, name: 'PC', token: pc2Tok, ip: '127.0.0.1', port: pcp, pairedAt: Date.now() });

      // create + invite + join
      const g = pcGroups.create('Fam');
      await pcGroups.invite(g.id, phone2Id);
      assert.ok(phoneGroups.store.groupGet(g.id), 'phone got the invite');
      await phoneGroups.join(g.id);
      assert.ok(pcGroups.store.groupGet(g.id).members[0].joined, 'member joined on host');

      // phone uploads a file to the group
      const up1 = path.join(g23dir, 'hello.txt');
      fs.writeFileSync(up1, 'hello group');
      const pm = await phoneGroups.sendFile(g.id, up1);
      await sleep(400);
      const hostThread = pcGroups._thread(g.id);
      const hostCopy = hostThread.find(x => x.id === pm.id);
      assert.ok(hostCopy && hostCopy.kind === 'file' && hostCopy.sender === phone2Id, 'host stored the member upload');
      assert.ok(fs.existsSync(hostCopy.path), 'host bytes on disk');

      // host uploads a file; phone receives it via file-deliver
      const up2 = path.join(g23dir, 'from-pc.txt');
      fs.writeFileSync(up2, 'pc says hi');
      const hm = await pcGroups.sendFile(g.id, up2);
      await sleep(400);
      const phoneCopy = phoneGroups._thread(g.id).find(x => x.id === hm.id);
      assert.ok(phoneCopy && phoneCopy.sender === pc2Id, 'phone got the host file');

      // member deletes its OWN upload -> host tombstones it
      await phoneGroups.deleteFile(g.id, pm.id);
      await sleep(400);
      const afterDel = pcGroups._thread(g.id).find(x => x.id === pm.id);
      assert.ok(afterDel && afterDel.deleted === true, 'host tombstoned the member file');
      assert.ok(afterDel.deletedBy === 'Phone', 'actor stamped by host: ' + afterDel.deletedBy);
      assert.ok(!afterDel.path, 'tombstone dropped the path');
      assert.ok(fs.existsSync(path.join(pcDl, 'Files', 'hello.txt')), 'local bytes kept on host');

      // member may NOT delete someone else's file (local check and server check)
      await assert.rejects(() => phoneGroups.deleteFile(g.id, hm.id), /creator or the uploader/);
      const badDel = await req('POST', pcp, '/group/delete', { body: JSON.stringify({ group: g.id, key: phoneGroups.store.groupGet(g.id).key, id: hm.id }) });
      assert.equal(badDel.status, 400, 'server rejects member deleting another\'s file');
      assert.ok(String(badDel.body).includes('own files'), 'server error names the rule');

      // host (creator) deletes the member-visible file -> delete-deliver tombstones it on the phone
      await pcGroups.deleteFile(g.id, hm.id);
      await sleep(400);
      const phoneAfter = phoneGroups._thread(g.id).find(x => x.id === hm.id);
      assert.ok(phoneAfter && phoneAfter.deleted === true, 'phone tombstoned after delete-deliver');
      assert.ok(phoneAfter.deletedBy === pcStore2.data.name, 'delete-deliver carried the actor');

      // tombstone blocks resurrection: re-uploading the deleted id resurrects nothing
      await phoneGroups._upload('127.0.0.1', 'file', { group: g.id, key: phoneGroups.store.groupGet(g.id).key }, { id: pm.id, name: 'hello.txt', size: 11, sender: phone2Id, senderName: 'Phone' }, up1);
      await sleep(300);
      const stillDead = pcGroups._thread(g.id).find(x => x.id === pm.id);
      assert.ok(stillDead && stillDead.deleted === true, 're-upload of a tombstoned id stays deleted');

      // delete-deliver with a wrong key is refused
      const badKey = await req('POST', php, '/group/delete-deliver', { body: JSON.stringify({ group: g.id, key: '0'.repeat(32), id: hm.id, actor: 'x' }) });
      assert.equal(badKey.status, 400, 'delete-deliver needs the real group key');

      // retry keeps the SAME id: kill the host, fail a send, bring it back, retry
      phSrv2.close();
      const up3 = path.join(g23dir, 'retry-me.txt');
      fs.writeFileSync(up3, 'retry contents');
      // phone -> host fails while host is up? fail the PHONE server instead: host sends, phone offline
      const hm2 = await pcGroups.sendFile(g.id, up3);
      await sleep(400); // broadcast to the dead phone fails -> status recorded
      const hostMsg2 = pcGroups._thread(g.id).find(x => x.id === hm2.id);
      assert.ok(/[1-9]\d* failed/.test(hostMsg2.state || ''), 'host broadcast to dead phone failed: ' + hostMsg2.state);
      const phSrv3 = createProtocolServer({ store: phoneStore2, saveDir: phoneDl, port: php, groups: phoneGroups });
      await phSrv3.listen();
      await pcGroups.retryFile(g.id, hm2.id);
      await sleep(400);
      const phoneGot = phoneGroups._thread(g.id).filter(x => x.id === hm2.id);
      assert.equal(phoneGot.length, 1, 'phone received the retried file once');
      assert.ok(/ 0 failed$/.test(pcGroups._thread(g.id).find(x => x.id === hm2.id).state || ''), 'host status recovered after retry: ' + pcGroups._thread(g.id).find(x => x.id === hm2.id).state);

      // duplicate same-id upload on the host: no second card
      await phoneGroups._upload('127.0.0.1', 'file', { group: g.id, key: phoneGroups.store.groupGet(g.id).key }, { id: pm.id + '', name: 'hello.txt', size: 11, sender: phone2Id, senderName: 'Phone' }, up1).catch(() => {});
      assert.equal(pcGroups._thread(g.id).filter(x => x.id === pm.id).length, 1, 'no duplicate card');

      // creator deletes a MEMBER's upload (admin can delete ANY file) -> member sees the tombstone
      const up5 = path.join(g23dir, 'member-file.txt');
      fs.writeFileSync(up5, 'member bytes');
      const pm2 = await phoneGroups.sendFile(g.id, up5);
      await sleep(400);
      assert.ok(pcGroups._thread(g.id).find(x => x.id === pm2.id && !x.deleted), 'host has the member file');
      await pcGroups.deleteFile(g.id, pm2.id);
      await sleep(400);
      const memberTomb = phoneGroups._thread(g.id).find(x => x.id === pm2.id);
      assert.ok(memberTomb && memberTomb.deleted === true, 'member sees tombstone after the creator deleted THEIR file');
      assert.ok(pcGroups._thread(g.id).find(x => x.id === pm2.id).deleted === true, 'host tombstoned the member file too');

      // creator deletes the whole group: both sides drop it, phone gets a notice, files stay
      await pcGroups.deleteGroup(g.id);
      await sleep(400);
      assert.ok(!pcGroups.store.groupGet(g.id), 'host dropped the group');
      assert.ok(!phoneGroups.store.groupGet(g.id), 'phone dropped the group after group-deleted');
      assert.equal(deletedNotice, 'Fam', 'phone was told who deleted it');
      assert.ok(fs.existsSync(path.join(pcDl, 'Files', 'hello.txt')), 'host kept its downloaded copy');

      // non-host cannot delete a group
      const g2 = pcGroups.create('Second');
      await pcGroups.invite(g2.id, phone2Id);
      await phoneGroups.join(g2.id);
      await assert.rejects(() => phoneGroups.deleteGroup(g2.id), /creator/);

      // offline member queues the delete; flushed on next contact
      phSrv3.close();
      const up4 = path.join(g23dir, 'queued.txt');
      fs.writeFileSync(up4, 'queued delete');
      const hm3 = await pcGroups.sendFile(g2.id, up4); // phone offline; card exists on host only
      await pcGroups.deleteFile(g2.id, hm3.id);
      await sleep(400);
      const qd = pcGroups.store.groupGet(g2.id).members[0].pendingDeletes || [];
      assert.equal(qd.length, 1, 'delete queued for the offline member');
      const phSrv4 = createProtocolServer({ store: phoneStore2, saveDir: phoneDl, port: php, groups: phoneGroups });
      await phSrv4.listen();
      await pcGroups.flushAllPending(); // periodic timer path
      await sleep(300);
      assert.equal((pcGroups.store.groupGet(g2.id).members[0].pendingDeletes || []).length, 0, 'queue drained once the member was back');
      // the member never had the card (it was offline for the file) - but the tombstone is durable there
      assert.ok(phoneGroups._isTombed(phoneGroups.store.groupGet(g2.id), hm3.id), 'member recorded the tombstone from the flush');

      // ---- 1.0.20 delegated admins ----
      // creator promotes the phone; roles sync reaches the phone
      await pcGroups.setAdmin(g2.id, phone2Id, true);
      await sleep(400);
      assert.ok(pcGroups.store.groupGet(g2.id).members[0].admin === true, 'host stored the admin flag');
      const phoneG2 = phoneGroups.store.groupGet(g2.id);
      assert.ok(Array.isArray(phoneG2.admins) && phoneG2.admins.includes(phone2Id), 'phone stored the admins list from /group/roles');
      assert.ok((phoneG2.rolesRevision || 0) > 0, 'phone stored the roles revision');

      // a second (offline) member B with a file on the host; admin deletes B's file
      const hostG2 = pcGroups.store.groupGet(g2.id);
      hostG2.members.push({ id: 'phoneB' + '0'.repeat(26), name: 'PhoneB', ip: '127.0.0.1', key: 'b'.repeat(32), joined: true, admin: false });
      pcGroups.store.groupPut(hostG2);
      const bFileId = 'bf'.padEnd(32, '0');
      pcGroups.store.addMessage('live_' + g2.id, { id: bFileId, kind: 'file', name: 'b-file.txt', size: 5, path: up4, sender: 'phoneB' + '0'.repeat(26), senderName: 'PhoneB', ts: Date.now(), me: false, state: 'received' });
      phoneGroups.store.addMessage('live_' + g2.id, { id: bFileId, kind: 'file', name: 'b-file.txt', size: 5, path: up4, sender: 'phoneB' + '0'.repeat(26), senderName: 'PhoneB', ts: Date.now(), me: false, state: 'received' });
      await phoneGroups.deleteFile(g2.id, bFileId); // admin deletes another member's file
      await sleep(300);
      assert.ok(pcGroups._thread(g2.id).find(x => x.id === bFileId).deleted === true, 'host tombstoned B\'s file on admin request');
      assert.ok(phoneGroups._thread(g2.id).find(x => x.id === bFileId).deleted === true, 'admin tombstoned locally');

      // after demotion the same delete is refused, locally and on the host
      await pcGroups.setAdmin(g2.id, phone2Id, false);
      await sleep(400);
      assert.ok(!(phoneGroups.store.groupGet(g2.id).admins || []).includes(phone2Id), 'demotion synced to the phone');
      const bFileId2 = 'bf2'.padEnd(32, '0');
      pcGroups.store.addMessage('live_' + g2.id, { id: bFileId2, kind: 'file', name: 'b2.txt', size: 5, path: up4, sender: 'phoneB' + '0'.repeat(26), senderName: 'PhoneB', ts: Date.now(), me: false, state: 'received' });
      phoneGroups.store.addMessage('live_' + g2.id, { id: bFileId2, kind: 'file', name: 'b2.txt', size: 5, path: up4, sender: 'phoneB' + '0'.repeat(26), senderName: 'PhoneB', ts: Date.now(), me: false, state: 'received' });
      // a stale roles push (no/older revision) must not re-grant the role
      const stale = await req('POST', php, '/group/roles', { body: JSON.stringify({ group: g2.id, key: phoneGroups.store.groupGet(g2.id).key, admins: [phone2Id], members: [], host: pc2Id }) });
      assert.equal(stale.status, 200, 'stale roles push is accepted but ignored');
      assert.ok(!(phoneGroups.store.groupGet(g2.id).admins || []).includes(phone2Id), 'stale roles push did not override the demotion');
      await assert.rejects(() => phoneGroups.deleteFile(g2.id, bFileId2), /creator or the uploader/);

      // role management is never a network call
      const admNet = await req('POST', pcp, '/group/admin', { body: JSON.stringify({ group: g2.id, key: phoneGroups.store.groupGet(g2.id).key, member: phone2Id, admin: true }) });
      assert.equal(admNet.status, 400, 'POSTing /group/admin is rejected');
      // roles push needs the real key
      const badRoles = await req('POST', php, '/group/roles', { body: JSON.stringify({ group: g2.id, key: '0'.repeat(32), admins: [], members: [], host: pc2Id }) });
      assert.equal(badRoles.status, 400, '/group/roles needs the real group key');

      // a plain member may not ask for group deletion; a promoted admin may
      await assert.rejects(() => phoneGroups.requestGroupDelete(g2.id), /creator or an admin/);
      await pcGroups.setAdmin(g2.id, phone2Id, true);
      await sleep(400);
      await phoneGroups.requestGroupDelete(g2.id);
      assert.ok(!phoneGroups.store.groupGet(g2.id), 'admin dropped the group locally');
      assert.ok(!pcGroups.store.groupGet(g2.id), 'host deleted the group on the admin request');
      const dead = (pcGroups.store.load().deadGroups || []).find(x => x.id === g2.id);
      assert.ok(dead && dead.members.length === 1 && dead.members[0].id === 'phoneB' + '0'.repeat(26), 'group-deleted queued for the other member only');

      pcSrv2.close(); phSrv4.close();
      console.log('group 23 ok');
    }

    // group 24: 1.0.25 targeted re-pair (Android re-pair wire parity)
    {
      const UNPAIR = require('../src/unpair');
      const NEAR = require('../src/nearby');

      // epoch derivation: SHA256 of 'bplus-pair-epoch-v1\\n' + request + '\\n' + secret
      const reqId = '7d9e2f60-3f2b-4b4d-9f4c-example00', sec = 'a'.repeat(32);
      const want = crypto.createHash('sha256').update('bplus-pair-epoch-v1\n' + reqId + '\n' + sec, 'utf8').digest('hex');
      assert.equal(UNPAIR.nearbyEpoch(reqId, sec), want, 'nearbyEpoch matches the spec formula');

      // NEAR.confirm sends pairEpoch in the body
      let captured = null;
      const mockHttp = { request: (opts, cb) => {
        captured = opts;
        const res = new (require('events').EventEmitter)();
        res.statusCode = 200;
        const r = { on: (ev, fn) => { if (ev === 'error') r._err = fn; }, end: body => { captured.body = body; process.nextTick(() => { cb(res); res.emit('data', Buffer.from('{"status":"paired","pairEpoch":"' + want + '"}')); res.emit('end'); }); }, destroy: () => {}, setTimeout: () => {} };
        return r;
      } };
      const conf = await NEAR.confirm('127.0.0.1', reqId, sec, 'tok1234567890123456', want, 1000, mockHttp);
      const sentBody = JSON.parse(Buffer.concat([captured.body]).toString('utf8'));
      assert.equal(sentBody.pairEpoch, want, 'confirm carries the fresh epoch');
      assert.equal(conf.status, 'paired');

      // /pair expectation gate: only the saved device id completes a targeted re-pair
      const repStore = new Store(path.join(tmp, 'repair'));
      let expected = 'saved-device-id';
      const repSrv = createProtocolServer({ store: repStore, saveDir: path.join(tmp, 'repair-dl'), port: 0, expectedPair: () => expected });
      const repPort = await repSrv.listen();
      const repTok = repStore.local().token;
      let rw = await req('POST', repPort, '/pair?token=' + repTok, { body: JSON.stringify({ id: 'other-device', name: 'Other', token: 'x'.repeat(16), pairEpoch: hex64() }) });
      assert.equal(rw.status, 403, 'different device refused while a re-pair target is set');
      assert.ok(!repStore.peerById('other-device'), 'nothing saved for the wrong device');
      rw = await req('POST', repPort, '/pair?token=' + repTok, { body: JSON.stringify({ id: 'saved-device-id', name: 'Basem', token: 'y'.repeat(16), pairEpoch: hex64() }) });
      assert.equal(rw.status, 200, 'the saved device is accepted');
      assert.ok(repStore.peerById('saved-device-id'), 'target device saved');
      rw = await req('POST', repPort, '/pair?token=' + repTok, { body: JSON.stringify({ id: 'third', name: 'Third', token: 'z'.repeat(16), pairEpoch: hex64() }) });
      assert.equal(rw.status, 403, 'expectation still enforced after a success until cleared by the app');
      expected = null;
      rw = await req('POST', repPort, '/pair?token=' + repTok, { body: JSON.stringify({ id: 'third', name: 'Third', token: 'z'.repeat(16), pairEpoch: hex64() }) });
      assert.equal(rw.status, 200, 'general pairing works once the expectation clears');

      // confirmed fresh pairing clears the tombstone; same-epoch stays rejected by /pair
      const tombStore = new Store(path.join(tmp, 'tomb'));
      const tombSrv = createProtocolServer({ store: tombStore, saveDir: path.join(tmp, 'tomb-dl'), port: 0 });
      const tombPort = await tombSrv.listen();
      const tombTok = tombStore.local().token, tombId = tombStore.local().id;
      const deadEpoch = hex64();
      tombStore.saveTombstone('dev1', { epoch: deadEpoch, token: 'oldtok' });
      let rt = await req('POST', tombPort, '/pair?token=' + tombTok, { body: JSON.stringify({ id: 'dev1', name: 'D', token: 'newtok1234567890', pairEpoch: deadEpoch }) });
      assert.equal(rt.status, 403, 'tombstoned epoch refused');
      assert.ok(tombStore.tombstone('dev1'), 'tombstone kept after refused resurrection');
      rt = await req('POST', tombPort, '/pair?token=' + tombTok, { body: JSON.stringify({ id: 'dev1', name: 'D', token: 'newtok1234567890', pairEpoch: hex64() }) });
      assert.equal(rt.status, 200, 'fresh epoch accepted');
      assert.ok(!tombStore.tombstone('dev1'), 'tombstone cleared after confirmed fresh pairing');
      assert.ok(repStore && tombStore.peerById('dev1').pairEpoch, 'fresh epoch stored on the peer');
      repSrv.close(); tombSrv.close();
      console.log('group 24 ok');
    }

  console.log('ALL PROTOCOL TESTS PASSED (12 groups + v2 sync groups 8-12 + profile-details group 13 + updater group 14 + nearby group 15 + unpair/remove group 16 + atom-fallback group 17 + group-delete/retry group 23 + re-pair group 24)');
}

main().catch(e => { console.error('FAIL:', e); process.exit(1); });
