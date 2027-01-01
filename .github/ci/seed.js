// Seeds the store the installed app reads, with one paired phone and a long thread.
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(process.env.APPDATA, 'bplus-share');
fs.mkdirSync(dir, { recursive: true });
const now = Date.now();
const msgs = [];
for (let i = 1; i <= 60; i++) {
  msgs.push({ kind: 'text', dir: i % 2 ? 'in' : 'out', text: 'message ' + i + ' of a long thread',
    ts: now - (61 - i) * 60000, wire: String(i).padStart(64, '0'), key: 'k' + i, state: 'delivered' });
}
const store = {
  id: 'pc-ci', name: 'CI-PC', token: 'c'.repeat(24), username: 'user_ci',
  peers: { 'phone-1': { id: 'phone-1', name: 'Basem', unpaired: false, pairedAt: now - 86400000, token: '2'.repeat(64), ip: '10.9.9.9', port: 47200 } },
  threads: { 'phone-1': msgs }, receipts: {}, tombstones: {}, unpaired: {}, batches: {}, sendLedger: {}, liveGroups: {}
};
fs.writeFileSync(path.join(dir, 'bplus-store.json'), JSON.stringify(store));
console.log('seeded', path.join(dir, 'bplus-store.json'), 'messages:', msgs.length);
