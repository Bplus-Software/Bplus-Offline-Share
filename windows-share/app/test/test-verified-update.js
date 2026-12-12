'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createVerifiedUpdate } = require('../src/verifiedUpdate');
const { sha256File } = require('../src/download');
(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bplus-update-check-'));
  try {
    const file = path.join(dir, 'setup.exe');
    const gate = createVerifiedUpdate();
    await fs.writeFile(file, 'fixture setup');
    const sha = await sha256File(file);
    assert.equal(await gate.consume(file), null);
    gate.record(file, sha);
    assert.equal(await gate.consume(path.join(dir, 'other.exe')), null);
    assert.equal(await gate.consume(file), file);
    assert.equal(await gate.consume(file), null);
    gate.record(file, sha);
    await fs.writeFile(file, 'new bytes');
    assert.equal(await gate.consume(file), null);
    gate.record(file, sha);
    await fs.unlink(file);
    assert.equal(await gate.consume(file), null);
    gate.record(file, sha);
    gate.clear();
    assert.equal(await gate.consume(file), null);
    console.log('update handoff: requires prior verification, exact file, unchanged bytes, and single use');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
