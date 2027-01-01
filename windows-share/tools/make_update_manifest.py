#!/usr/bin/env python3
"""Build the small-update payload for B+ Offline Share (Windows).

Compares the previous release's install folder with the new build, then writes
two files to upload beside the installer in the same release:

  update-<ver>.json   what changed, where each piece goes, and every hash
  update-<ver>.bin    the changed bytes only, concatenated

The app downloads the .bin (a few hundred KB to a few MB), checks its SHA-256,
then writes each piece to its place: changed blocks into a copy of the exe,
changed files into a staging folder. It then verifies the finished files against
the hashes in the manifest before swapping anything, and falls back to the full
installer if any check fails.

usage: make_update_manifest.py OLD_DIR NEW_DIR VERSION OUT_DIR [EXE_NAME]
"""
import hashlib, json, os, sys

BLOCK = 512 * 1024
DEFAULT_EXE = 'bplus-share.exe'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def sha_file(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for c in iter(lambda: f.read(1 << 20), b''):
            h.update(c)
    return h.hexdigest()


def main(old, new, version, outdir, exe=DEFAULT_EXE):
    os.makedirs(outdir, exist_ok=True)
    new_exe = os.path.join(new, exe)
    old_exe = os.path.join(old, exe)
    if not os.path.isfile(new_exe):
        sys.exit('missing new exe: ' + new_exe)
    if not os.path.isfile(old_exe):
        sys.exit('missing old exe: ' + old_exe)
    blob = bytearray()
    blocks = []
    with open(new_exe, 'rb') as fn, open(old_exe, 'rb') as fo:
        i = 0
        while True:
            b = fn.read(BLOCK)
            if not b:
                break
            o = fo.read(BLOCK)
            if b != o:
                blocks.append({'offset': i * BLOCK, 'size': len(b), 'sha256': sha(b), 'src': len(blob)})
                blob += b
            i += 1
    files = []
    for base, dirs, fs in os.walk(new):
        dirs[:] = [d for d in dirs if d not in ('$PLUGINSDIR', '$TEMP')]
        for name in fs:
            p = os.path.join(base, name)
            rel = os.path.relpath(p, new).replace('\\', '/')
            if rel == exe:
                continue
            op = os.path.join(old, rel)
            data = open(p, 'rb').read()
            same = (os.path.exists(op) and os.path.getsize(op) == len(data)
                    and sha_file(op) == sha(data))
            if not same:
                files.append({'path': rel, 'size': len(data), 'sha256': sha(data), 'src': len(blob)})
                blob += data
    binname = 'update-%s.bin' % version
    binpath = os.path.join(outdir, binname)
    open(binpath, 'wb').write(bytes(blob))
    manifest = {
        'version': version,
        'blob': {'name': binname, 'size': len(blob), 'sha256': sha(bytes(blob))},
        'exe': {'name': exe, 'size': os.path.getsize(new_exe),
                'sha256': sha_file(new_exe), 'blockSize': BLOCK, 'blocks': blocks},
        'files': files,
    }
    mpath = os.path.join(outdir, 'update-%s.json' % version)
    json.dump(manifest, open(mpath, 'w'), indent=1)
    print('exe blocks changed:', len(blocks))
    print('files changed:', len(files), [f['path'] for f in files[:8]])
    print('payload: %.2f MB' % (len(blob) / 1048576))
    print('new exe sha256:', manifest['exe']['sha256'])
    print(mpath, binpath)


if __name__ == '__main__':
    main(*sys.argv[1:6])
