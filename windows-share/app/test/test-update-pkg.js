'use strict';
// Small-update staging: what it accepts, what it refuses, and that a refused
// payload leaves the install untouched.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { stage, smallUrls, safeRelPath } = require('../src/updatePkg');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const BLOCK = 512 * 1024;
const EXE = 'bplus-share.exe';

function buildPayload(oldExe, newExe, files, version, exeShaOverride) {
  const blob = [];
  let at = 0;
  const blocks = [];
  for (let i = 0; i * BLOCK < newExe.length; i++) {
    const nb = newExe.subarray(i * BLOCK, (i + 1) * BLOCK);
    const ob = oldExe.subarray(i * BLOCK, (i + 1) * BLOCK);
    if (!nb.equals(ob)) {
      blocks.push({ offset: i * BLOCK, size: nb.length, sha256: sha(nb), src: at });
      blob.push(nb); at += nb.length;
    }
  }
  const list = [];
  for (const [rel, data] of Object.entries(files)) {
    list.push({ path: rel, size: data.length, sha256: sha(data), src: at });
    blob.push(data); at += data.length;
  }
  const bin = Buffer.concat(blob);
  return {
    bin,
    manifest: {
      version,
      blob: { name: 'update-' + version + '.bin', size: bin.length, sha256: sha(bin) },
      exe: { name: EXE, size: newExe.length, sha256: exeShaOverride || sha(newExe), blockSize: BLOCK, blocks },
      files: list
    }
  };
}

(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bplus-small-'));
  try {
    // --- URL + path rules ---
    const urls = smallUrls('https://github.com/Bplus-Software/Bplus-Offline-Share/releases/download/v1.0.54/B.Offline.Share.Setup.1.0.54.exe', '1.0.54');
    assert.equal(urls.manifestUrl, 'https://github.com/Bplus-Software/Bplus-Offline-Share/releases/download/v1.0.54/update-1.0.54.json');
    assert.equal(urls.blobUrl, 'https://github.com/Bplus-Software/Bplus-Offline-Share/releases/download/v1.0.54/update-1.0.54.bin');
    assert.equal(smallUrls('http://example.test/x/y.exe', '1.0.54'), null);
    assert.equal(smallUrls('https://github.com/a/b/releases/download/v1.0.54/x.exe', 'not-a-version'), null);
    assert.equal(safeRelPath('resources/app.asar', EXE), 'resources/app.asar');
    assert.equal(safeRelPath('resources\\app.asar', EXE), 'resources/app.asar');
    assert.equal(safeRelPath('../evil.dll', EXE), null);
    assert.equal(safeRelPath('resources/../../evil.dll', EXE), null);
    assert.equal(safeRelPath('/abs/path.dll', EXE), null);
    assert.equal(safeRelPath('C:/windows/system32/x.dll', EXE), null);
    assert.equal(safeRelPath(EXE, EXE), null);

    // --- a fake installed 1.0.53 and the 1.0.54 build of it ---
    const installDir = path.join(dir, 'install');
    await fs.mkdir(path.join(installDir, 'resources'), { recursive: true });
    const oldExe = crypto.randomBytes(BLOCK * 3);
    const newExe = Buffer.from(oldExe);
    crypto.randomBytes(1000).copy(newExe, BLOCK);          // one changed block
    const oldAsar = Buffer.from('old app.asar bytes');
    const newAsar = Buffer.from('new app.asar bytes with the 1.0.54 code');
    await fs.writeFile(path.join(installDir, EXE), oldExe);
    await fs.writeFile(path.join(installDir, 'resources', 'app.asar'), oldAsar);
    const files = { 'resources/app.asar': newAsar };
    const good = buildPayload(oldExe, newExe, files, '1.0.54');
    const stagingDir = path.join(dir, 'stage');
    const base = {
      manifestUrl: 'http://127.0.0.1:1/update-1.0.54.json',
      blobUrl: 'http://127.0.0.1:1/update-1.0.54.bin',
      installDir, exeName: EXE, stagingDir, version: '1.0.54', expectExeSha: sha(newExe)
    };
    const serve = (payload, over) => ({
      fetchJson: async () => (over && over.manifest) || payload.manifest,
      fetchBin: async () => (over && over.bin) || payload.bin
    });

    // refusals: each returns {ok:false} and must not touch the install
    const refusals = [
      ['manifest-mismatch', { manifest: { ...good.manifest, version: '1.0.99' } }],
      ['manifest-exe-hash', {}, { expectExeSha: sha(Buffer.from('some other build')) }],
      ['payload hash', { bin: Buffer.concat([good.bin, Buffer.from('x')]) }],
      ['bad-path', { manifest: { ...good.manifest, files: [{ path: '../evil.dll', size: 1, sha256: sha(Buffer.from('x')), src: 0 }] } }]
    ];
    for (const [label, over, extra] of refusals) {
      const r = await stage({ ...base, ...(extra || {}), ...serve(good, over) });
      assert.equal(r.ok, false, 'should refuse: ' + label);
      assert.match(String(r.reason), new RegExp(label.split(' ')[0]), 'reason for ' + label + ': ' + r.reason);
      assert.equal(sha(await fs.readFile(path.join(installDir, EXE))), sha(oldExe), 'exe changed after ' + label);
      assert.equal((await fs.readFile(path.join(installDir, 'resources', 'app.asar'))).toString(), oldAsar.toString(), 'asar changed after ' + label);
    }
    // a payload whose manifest names a different exe size is refused too
    const wrongSize = await stage({ ...base, ...serve(good, { manifest: { ...good.manifest, exe: { ...good.manifest.exe, size: oldExe.length + 1 } } }) });
    assert.equal(wrongSize.ok, false);
    assert.equal(wrongSize.reason, 'exe-size-differs');

    // the good payload stages and rebuilds both files
    let progress = null;
    const ok = await stage({ ...base, ...serve(good), onProgress: (have, total) => { progress = [have, total]; } });
    assert.equal(ok.ok, true, 'good payload refused: ' + ok.reason);
    assert.deepEqual(ok.plan.files, ['resources/app.asar']);
    assert.deepEqual(progress, [good.bin.length, good.bin.length]);
    assert.equal(sha(await fs.readFile(path.join(stagingDir, EXE))), sha(newExe), 'staged exe is not the new build');
    assert.equal((await fs.readFile(path.join(stagingDir, 'resources', 'app.asar'))).toString(), newAsar.toString());
    assert.equal(sha(await fs.readFile(path.join(installDir, EXE))), sha(oldExe), 'staging must not touch the live exe');

    console.log('small update staging: URL rules, path rules, every refusal, and the good payload');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
