// Launches the installed app with a devtools port, then proves with a real wheel
// gesture that the chat list scrolls. Prints everything; exits non-zero on failure.
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');

const inst = path.join(process.env.LOCALAPPDATA, 'Programs', 'Bplus Software', 'B+ Offline Share');
const exe = path.join(inst, 'bplus-share.exe');
const PORT = 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = url => new Promise((res, rej) => { http.get(url, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej); });

(async () => {
  // The app takes a single-instance lock: a leftover copy (the installer starts one)
  // would make this launch exit at once and there would be no devtools target.
  spawnSync('taskkill', ['/IM', 'bplus-share.exe', '/T', '/F']);
  await sleep(1500);
  console.log('launching', exe);
  const child = spawn(exe, ['--remote-debugging-port=' + PORT], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500);
    try { const list = JSON.parse(await get('http://127.0.0.1:' + PORT + '/json/list')); target = (list || []).find(t => t.type === 'page'); } catch (e) {}
  }
  if (!target) { console.log('FAIL: no devtools page target'); child.kill(); process.exit(1); }
  // Node 22 has a global WebSocket, so this needs no npm install at all.
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map(); let id = 0;
  ws.addEventListener('message', ev => { const d = JSON.parse(ev.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result.result.value;
  };
  await sleep(3000);
  console.log('version the installed app reports:', await evaluate('(async () => (await bplus.getState()).version)()'));
  await evaluate('selectPeer("phone-1")');
  await sleep(900);
  const before = await evaluate('(() => { const b = document.querySelector("#chatbody"); const r = b.getBoundingClientRect(); return { overflowY: getComputedStyle(b).overflowY, scrollHeight: b.scrollHeight, clientHeight: b.clientHeight, scrollTop: b.scrollTop, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), messages: b.children.length }; })()');
  console.log('before:', JSON.stringify(before));
  for (let i = 0; i < 4; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.x, y: before.y, deltaX: 0, deltaY: 240 }); await sleep(150); }
  await sleep(500);
  const after = await evaluate('(() => { const b = document.querySelector("#chatbody"); const r = b.getBoundingClientRect(); let first = null; for (const el of b.children) { const q = el.getBoundingClientRect(); if (q.bottom > r.top + 4) { first = el.textContent.replace(/\\s+/g, " ").slice(0, 40); break; } } return { scrollTop: b.scrollTop, firstVisible: first }; })()');
  console.log('after wheel:', JSON.stringify(after));
  const ok = before.overflowY === 'auto' && before.scrollHeight > before.clientHeight && after.scrollTop < before.scrollTop;
  console.log(ok ? 'PASS: older messages are reachable in the installed app' : 'FAIL: the chat did not scroll');
  child.kill();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.log('ERROR', e.message); process.exit(1); });
