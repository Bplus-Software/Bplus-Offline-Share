'use strict';
// 1.0.23 direct-chat delete-for-everyone: real request vectors, both directions.
// Phone double speaks the exact Android 1.0.23 shapes: /recv?token&name&from&
// wire&key&senderToken&job and POST /recall {from, token:<own>, id, key}.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const Store = require('../src/store');
const { createProtocolServer, sendFile, recallRequest } = require('../src/protocolServer');
const crypto = require('crypto');
const hex64 = () => crypto.randomBytes(32).toString('hex');

function req(method, port, route, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    if (body && !headers['Content-Length'] && !headers['content-length']) headers['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port, path: route, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
// Same erase semantics main.js wires in: bytes go away; already-gone counts as erased.
const eraseFile = async p => { try { fs.unlinkSync(p); return true; } catch (_) { return !fs.existsSync(p); } };

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bplus-recall-'));
  const pcStore = new Store(path.join(tmp, 'pc'));
  const phoneStore = new Store(path.join(tmp, 'phone'));
  const pcDir = path.join(tmp, 'pc-dl'), phoneDir = path.join(tmp, 'phone-dl');
  fs.mkdirSync(pcDir); fs.mkdirSync(phoneDir);
  const recalled = { pc: [], phone: [] };
  let phoneRefuseErase = false;
  const pc = createProtocolServer({ store: pcStore, saveDir: pcDir, port: 0, eraseFile, onRecall: (t, w) => recalled.pc.push([t, w]) });
  const phone = createProtocolServer({ store: phoneStore, saveDir: phoneDir, port: 0, eraseFile: async p => phoneRefuseErase ? false : eraseFile(p), onRecall: (t, w) => recalled.phone.push([t, w]) });
  const pcPort = await pc.listen(), phonePort = await phone.listen();
  const pcTok = pcStore.local().token, phoneTok = phoneStore.local().token;
  const pcId = pcStore.local().id, phoneId = phoneStore.local().id;
  await req('POST', pcPort, '/pair?token=' + pcTok, { body: JSON.stringify({ id: phoneId, name: 'Phone', token: phoneTok }) });
  await req('POST', phonePort, '/pair?token=' + phoneTok, { body: JSON.stringify({ id: pcId, name: 'PC', token: pcTok }) });

  // --- Android -> PC: tracked send, exact Android vector ---
  const wire = hex64(), key = hex64(), payload = Buffer.from('recall me');
  let r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=photo.jpg&from=' + phoneId + '&wire=' + wire + '&key=' + key + '&senderToken=' + phoneTok + '&job=' + crypto.randomBytes(12).toString('hex'), { body: payload });
  assert.equal(r.status, 200, 'tracked send accepted');
  assert.deepEqual(pcStore.receipt(phoneId, wire), { key, kind: 'file', uri: path.join(pcDir, 'Photos', 'photo.jpg'), status: 'received' });
  assert.equal(pcStore.data.threads[phoneId][0].wire, wire, 'chat row carries wire id');
  const savedPath = pcStore.receipt(phoneId, wire).uri;
  assert(fs.existsSync(savedPath), 'bytes on disk');

  // duplicate retry (lost ACK): same wire/key -> duplicate, no second file
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=photo.jpg&from=' + phoneId + '&wire=' + wire + '&key=' + key + '&senderToken=' + phoneTok, { body: payload });
  assert.equal(r.status, 200); assert.equal(r.body.duplicate, true);
  assert.equal(pcStore.data.threads[phoneId].length, 1, 'no double row');
  // same wire, different key -> collision rejected
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=photo.jpg&from=' + phoneId + '&wire=' + wire + '&key=' + hex64() + '&senderToken=' + phoneTok, { body: payload });
  assert.equal(r.status, 400);
  // tracked with wrong senderToken -> 403; malformed wire -> 400
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=x.jpg&from=' + phoneId + '&wire=' + hex64() + '&key=' + hex64() + '&senderToken=wrong', { body: payload });
  assert.equal(r.status, 403);
  r = await req('POST', pcPort, '/recv?token=' + phoneTok + '&name=x.jpg&from=' + phoneId + '&wire=abc&key=' + hex64() + '&senderToken=' + phoneTok, { body: payload });
  assert.equal(r.status, 400);

  // --- /recall against the PC ---
  // unknown id (pre-1.0.23 file has no receipt): unknown, never a filename guess
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: phoneTok, id: hex64(), key: hex64() }) });
  assert.deepEqual(r.body, { status: 'unknown' });
  // wrong key -> 403
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: phoneTok, id: wire, key: hex64() }) });
  assert.equal(r.status, 403);
  // bad token -> 403
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: 'nope', id: wire, key }) });
  assert.equal(r.status, 403);
  // happy path -> deleted: chat row gone, bytes gone, receipt marked
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: phoneTok, id: wire, key }) });
  assert.deepEqual(r.body, { status: 'deleted' });
  assert.equal((pcStore.data.threads[phoneId] || []).length, 0, 'row removed');
  assert(!fs.existsSync(savedPath), 'bytes erased');
  assert.equal(pcStore.receipt(phoneId, wire).status, 'deleted');
  assert(!pcStore.receipt(phoneId, wire).uri, 'uri dropped');
  assert.equal(recalled.pc.length, 1, 'UI notified');
  // idempotent: second recall of the same item -> deleted
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: phoneTok, id: wire, key }) });
  assert.deepEqual(r.body, { status: 'deleted' });

  // file_refused: receiver cannot erase -> row + receipt kept for retry
  const wire2 = hex64(), key2 = hex64();
  r = await req('POST', phonePort, '/recv?token=' + pcTok + '&name=doc.pdf&from=' + pcId + '&wire=' + wire2 + '&key=' + key2 + '&senderToken=' + pcTok, { body: Buffer.from('pdf') });
  assert.equal(r.status, 200);
  phoneRefuseErase = true;
  r = await req('POST', phonePort, '/recall', { body: JSON.stringify({ from: pcId, token: pcTok, id: wire2, key: key2 }) });
  assert.deepEqual(r.body, { status: 'file_refused' });
  assert.equal((phoneStore.data.threads[pcId] || []).length, 1, 'refused row kept');
  phoneRefuseErase = false;
  r = await req('POST', phonePort, '/recall', { body: JSON.stringify({ from: pcId, token: pcTok, id: wire2, key: key2 }) });
  assert.deepEqual(r.body, { status: 'deleted' }, 'retry after refusal succeeds');

  // tracked text via /msg (Net.sendMsg vector) -> recall removes it too
  const wire3 = hex64(), key3 = hex64();
  r = await req('POST', pcPort, '/msg?token=' + phoneTok, { body: JSON.stringify({ text: 'secret', from: phoneId, wire: wire3, key: key3, senderToken: phoneTok }) });
  assert.equal(r.status, 200);
  assert.equal(pcStore.receipt(phoneId, wire3).kind, 'text');
  r = await req('POST', pcPort, '/msg?token=' + phoneTok, { body: JSON.stringify({ text: 'secret', from: phoneId, wire: wire3, key: key3, senderToken: phoneTok }) });
  assert.equal(r.status, 200); assert.equal(r.body.duplicate, true, 'text dedupe');
  r = await req('POST', pcPort, '/recall', { body: JSON.stringify({ from: phoneId, token: phoneTok, id: wire3, key: key3 }) });
  assert.deepEqual(r.body, { status: 'deleted' });
  assert.equal((pcStore.data.threads[phoneId] || []).length, 0);

  // --- PC -> phone double, using the real client helpers ---
  const up = path.join(tmp, 'up.txt'); fs.writeFileSync(up, 'upload');
  const pcPeer = phoneStore.peerById(pcId); pcPeer.port = phonePort; // test ports; device runs 47200
  const twire = hex64(), tkey = hex64();
  const code = await sendFile(phoneStore.peerById(pcId), pcId, up, null, 'job' + Date.now(), null, { wire: twire, key: tkey, senderToken: pcTok });
  assert.equal(code, 200, 'tracked client send accepted');
  assert(phoneStore.receipt(pcId, twire), 'phone double stored the receipt from PC wire format');
  const phoneSaved = phoneStore.receipt(pcId, twire).uri;
  assert(fs.existsSync(phoneSaved));
  const ans = await recallRequest(phoneStore.peerById(pcId), pcId, pcTok, twire, tkey);
  assert.deepEqual(ans, { status: 'deleted' }, 'client recall confirmed');
  assert(!fs.existsSync(phoneSaved), 'phone double erased bytes');
  assert.equal((phoneStore.data.threads[pcId] || []).length, 0, 'phone double row removed');
  // unknown from client surfaces as a status, not an exception
  const unk = await recallRequest(phoneStore.peerById(pcId), pcId, pcTok, hex64(), hex64());
  assert.deepEqual(unk, { status: 'unknown' });
  // 404 server (pre-1.0.23 PC behaviour) rejects as "Recall HTTP 404"
  const dead = http.createServer((rq, rs) => { rs.writeHead(404); rs.end('{}'); });
  await new Promise(r2 => dead.listen(0, r2));
  try {
    await recallRequest({ ip: '127.0.0.1', port: dead.address().port, token: 'x' }, pcId, pcTok, hex64(), hex64());
    assert.fail('should have thrown');
  } catch (e) { assert.equal(e.message, 'Recall HTTP 404'); }
  dead.close();

  pc.close(); phone.close();
  console.log('recall suite: all vectors green');
}
main().catch(e => { console.error(e); process.exit(1); });
