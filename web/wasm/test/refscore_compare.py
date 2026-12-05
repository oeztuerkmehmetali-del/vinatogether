#!/usr/bin/env python3
"""Scores every refscore pose with the native wd_* build and compares to qvina2.1 --score_only (refscore.json).
Also writes wasm/test/intra_ref.json (intramolecular energy per pose, qvina eval_intramolecular terms)."""
import json, subprocess, os
here = os.path.dirname(os.path.abspath(__file__))
ref = json.load(open(os.path.join(here, '../../src/prep/__fixtures__/refscore/refscore.json')))
files = []
for p in ref['poses']:
    f = os.path.join(here, '../build', f"ref_{p['name']}.pdbqt"); files.append(f)
    with open(f, 'w') as o:
        for i, (x, y, z) in enumerate(p['xyz']):
            o.write("ATOM  %5d  C   LIG A   1    %8.3f%8.3f%8.3f\n" % (i + 1, x, y, z))
out = subprocess.run([os.path.join(here, '../build/native/wdtest'), os.path.join(here, '../build/case.bin'), '1', '1', '1'] + files,
                     capture_output=True, text=True).stdout
got = {}
for l in out.splitlines():
    if l.startswith('pose '):
        t = l.split(); got[os.path.basename(t[1])] = (float(t[3]), float(t[5]))
mx = 0; intra = {}
for p in ref['poses']:
    s, i = got[f"ref_{p['name']}.pdbqt"]; q = p['qvina']['affinity']; d = abs(s - q); mx = max(mx, d); intra[p['name']] = i
    print(f"{p['name']:22s} qvina {q:10.4f} wasm {s:10.4f} |diff| {d:.4f}  intra {i:.4f}")
print('max abs diff', round(mx, 4))
json.dump({'note': 'wd_intra(): intramolecular pair energy as qvina model::eval_intramolecular (curl 1000), native build of wasm/src/webdock_api.cpp',
           'intra': intra}, open(os.path.join(here, 'intra_ref.json'), 'w'), indent=1)
