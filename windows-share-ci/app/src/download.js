'use strict';
// Resumable, stall-proof installer download (adapted from the B+ player
// updater-dl). Pure Node + fetch so it is unit-testable. Writes to dest with
// a .part suffix while in flight; verifies the byte size; the caller verifies
// the pinned SHA-256 before anything is executed.
// 1.0.15: the abort signal is now a STALL timer (no bytes for stallMs), not a
// whole-request timeout - a big download on a slow link used to be cut every
// 30s and pay reconnect + backoff each cycle.
const fs = require('fs');
const crypto = require('crypto');

async function downloadResumable({ url, dest, expectedSize, onProgress, maxAttempts = 8, stallMs = 30000 }) {
  const startedAt = Date.now();
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;
    let have = 0;
    try { have = fs.statSync(dest).size; } catch (e) {}
    if (expectedSize && have === expectedSize) return { ok: true, path: dest, bytes: have };
    if (expectedSize && have > expectedSize) { fs.unlinkSync(dest); have = 0; }
    const ctl = new AbortController();
    let stallTimer = null;
    const armStall = () => { clearTimeout(stallTimer); stallTimer = setTimeout(() => ctl.abort(new Error('stalled (no data for ' + Math.round(stallMs / 1000) + 's)')), stallMs); };
    try {
      const headers = have > 0 ? { Range: 'bytes=' + have + '-' } : {};
      armStall();
      const r = await fetch(url, { headers, signal: ctl.signal, redirect: 'follow' });
      if (!r.ok && r.status !== 206 && r.status !== 200) throw new Error('HTTP ' + r.status);
      if (r.url && !r.url.startsWith('https:') && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(r.url)) throw new Error('HTTPS only'); // loopback http: local tests only
      if (have > 0 && r.status === 200) { have = 0; try { fs.unlinkSync(dest); } catch (e) {} } // server ignored Range: restart
      const out = fs.createWriteStream(dest, { flags: have > 0 ? 'a' : 'w' });
      const reader = r.body.getReader();
      const attemptStartHave = have, attemptStartAt = Date.now();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        armStall(); // bytes are flowing: reset the stall timer
        have += value.length;
        out.write(value);
        if (onProgress && expectedSize) {
          const secs = Math.max(0.001, (Date.now() - attemptStartAt) / 1000);
          onProgress(Math.min(100, Math.round(have * 100 / expectedSize)), have, {
            bps: Math.round((have - attemptStartHave) / secs),
            elapsedMs: Date.now() - startedAt
          });
        }
      }
      clearTimeout(stallTimer);
      await new Promise(res => out.end(res));
      if (expectedSize && have !== expectedSize) throw new Error('size mismatch ' + have + '/' + expectedSize);
      return { ok: true, path: dest, bytes: have };
    } catch (e) {
      clearTimeout(stallTimer);
      if (attempt >= maxAttempts) return { ok: false, error: String(e.message || e) };
      await new Promise(res => setTimeout(res, 1000 * attempt));
    }
  }
  return { ok: false, error: 'attempts exhausted' };
}

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(path);
    s.on('data', d => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

module.exports = { downloadResumable, sha256File };
