'use strict';
// GitHub auto-update for B+ Offline Share (Windows), mirroring the Android
// ReleaseChoice semantics and the B+ player one-tap flow:
// - drafts skipped, pre-releases only when the test channel is on
// - EXACTLY ONE uploaded installer asset, exact name match:
//   B.Offline.Share.Setup.<tag-version>.exe  (Android-only tags are skipped)
// - highest version newer than the installed one wins
// - integrity: SHA-256 pinned in the release body ("Windows SHA-256: <hex>"),
//   unique marker required. The installer itself is unsigned; the body hash
//   (fetched over HTTPS from GitHub release metadata) is the verification.
// - HTTPS only: every URL must be https:, and the final response URL too.

function cmpVer(a, b) {
  const p = s => String(s || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] - y[i]; }
  return 0;
}

// 1.0.45: GitHub rewrites '+' to '.' in an uploaded asset name, so the name it
// actually stores for our installer is B.Offline.Share.Setup.<version>.exe. The
// old '+' spelling never matched a real asset, so no Windows update was offered.
function exactAssetName(tag) { return 'B.Offline.Share.Setup.' + String(tag).replace(/^v/i, '') + '.exe'; }
// Releases published before GitHub started rewriting the '+' carry that spelling.
// Accept either, so an older asset name still verifies; the canonical one is what
// GitHub stores for anything uploaded now.
function isInstallerName(name, tag) {
  const v = String(tag).replace(/^v/i, '');
  return name === 'B.Offline.Share.Setup.' + v + '.exe' || name === 'B+.Offline.Share.Setup.' + v + '.exe';
}

function chooseRelease(releases, includeTests, currentVersion) {
  let best = null;
  for (const r of releases || []) {
    if (!r || r.draft) continue;
    if (r.prerelease && !includeTests) continue;
    const tag = String(r.tag_name || '');
    if (!tag || cmpVer(tag, currentVersion) <= 0) continue;
    const matches = (r.assets || []).filter(a => a && isInstallerName(a.name, tag) && (a.state || 'uploaded') === 'uploaded');
    if (matches.length !== 1) continue; // exactly one installer, exact name
    if (best && cmpVer(tag, best.tag_name) <= 0) continue;
    best = r;
  }
  if (!best) return null;
  const asset = (best.assets || []).find(a => isInstallerName(a.name, best.tag_name));
  return {
    version: String(best.tag_name).replace(/^v/i, ''),
    name: best.name || '',
    notes: best.body || '',
    asset: { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 }
  };
}

// Unique "Windows SHA-256: <64 hex>" marker in the release body; throws on
// missing or duplicate, like Android's build-code rule.
function pinnedSha(body) {
  const re = /^Windows SHA-256: ([0-9a-f]{64})\r?$/gm;
  const m1 = re.exec(String(body || ''));
  if (!m1) throw new Error('no pinned Windows SHA-256 in the release notes');
  if (re.exec(String(body || ''))) throw new Error('duplicate Windows SHA-256 marker');
  return m1[1];
}

function assertHttps(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('bad URL'); }
  if (u.protocol !== 'https:') throw new Error('HTTPS only');
  return u;
}

async function fetchJsonHttps(url, timeoutMs = 15000) {
  assertHttps(url);
  const r = await fetch(url, { headers: { 'User-Agent': 'Bplus-Share-Windows' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (r.url) assertHttps(r.url); // a redirect to plain http fails here
  if (r.status === 404) return null;
  if (!r.ok) {
    const e = new Error('HTTP ' + r.status);
    e.httpStatus = r.status;
    const reset = r.headers.get('x-ratelimit-reset');
    if (reset && /^\d+$/.test(reset)) e.rateReset = Number(reset); // epoch seconds
    throw e;
  }
  return r.json();
}

// --- 1.0.11: non-API fallback for update checks ---
// api.github.com caps unauthenticated calls at 60/hour per source IP; home
// networks and mobile carriers often share one egress IP, so the cap can be
// hit by other apps or other subscribers. github.com pages (incl. the Atom
// feed) are not on that bucket.

function unescapeHtml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
}

// Parse releases.atom into the same shape chooseRelease consumes. The feed
// has no prerelease flag, so callers use this only for the test-versions
// channel and treat every entry as a prerelease.
function parseAtomReleases(xml, repo) {
  const out = [];
  const entries = String(xml || '').match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const e of entries) {
    const link = (e.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
    const tm = link.match(/\/releases\/tag\/([^"\/]+)$/);
    if (!tm) continue;
    const tag = decodeURIComponent(tm[1]);
    const title = (e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    let body = (e.match(/<content[^>]*>([\s\S]*?)<\/content>/) || [])[1] || '';
    body = unescapeHtml(body).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    out.push({
      tag_name: tag,
      name: unescapeHtml(title),
      body,
      draft: false,
      prerelease: true, // unknown from the feed; test channel only
      assets: [{ name: exactAssetName(tag), browser_download_url: 'https://github.com/' + repo + '/releases/download/' + tag + '/' + exactAssetName(tag), state: 'uploaded', size: 0 }]
    });
  }
  return out;
}

async function fetchAtomReleases(repo, timeoutMs = 15000) {
  const url = 'https://github.com/' + repo + '/releases.atom';
  assertHttps(url);
  const r = await fetch(url, { headers: { 'User-Agent': 'Bplus-Share-Windows' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.httpStatus = r.status; throw e; }
  return parseAtomReleases(await r.text(), repo);
}

// HEAD-verify a constructed asset URL before offering it (follows redirects).
async function headOkHttps(url, timeoutMs = 15000) {
  assertHttps(url);
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': 'Bplus-Share-Windows' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    if (r.url) assertHttps(r.url);
    return r.ok;
  } catch (e) { return false; }
}

module.exports = { cmpVer, exactAssetName, isInstallerName, chooseRelease, pinnedSha, assertHttps, fetchJsonHttps, unescapeHtml, parseAtomReleases, fetchAtomReleases, headOkHttps };
