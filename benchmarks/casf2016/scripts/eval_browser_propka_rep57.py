#!/usr/bin/env python3
"""Validate VinaTogether's pure-TypeScript receptor pKa predictor (web/src/prep/propka.ts)
against official reference PROPKA 3.5.1 across all 57 CASF-2016 cluster representatives.
Paper target: Section 2.6 & Extended Methods E2 (in-browser structure preparation validation).

[INPUTS]
  --raw-dir   CASF-2016 coreset directory (<pdb>/<pdb>_protein.pdb; default: benchmarks/casf2016/inputs/raw/CASF-2016/coreset)
  --manifest  57-representative manifest (default: benchmarks/casf2016/inputs/prep/manifest_rep57.tsv)
[OUTPUT]
  --out       benchmarks/casf2016/results/browser_propka_rep57.tsv
"""
import argparse
import json
import math
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import propka.run as propka_run

IONIZABLE = {"ASP", "GLU", "HIS", "CYS", "TYR", "LYS", "ARG"}
ACIDIC = {"ASP", "GLU", "CYS", "TYR"}

HERE = Path(__file__).resolve().parent
CASF = HERE.parent
REPO = CASF.parent.parent
WEB = REPO / "web"

NODE_HELPER = r"""
import fs from 'node:fs';
import { createServer } from 'vite';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const vite = await createServer({
  root: payload.webDir,
  configFile: false,
  logLevel: 'silent',
  server: { middlewareMode: true, ws: false, watch: { ignored: () => true } },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { cleanReceptor } = await vite.ssrLoadModule('/src/prep/clean.ts');
  const { predictReceptorPka } = await vite.ssrLoadModule('/src/prep/propka.ts');
  const out = {};
  for (const [pdb, pdbPath] of Object.entries(payload.pdbs)) {
    const raw = fs.readFileSync(pdbPath, 'utf8');
    const { text } = cleanReceptor(raw);
    const rep = predictReceptorPka(text, payload.ph);
    out[pdb] = rep.residues.map((r) => ({
      chain: r.chain, resSeq: r.resSeq, iCode: (r.iCode || '').trim(),
      resName: r.resName, pka: r.pka, modelPka: r.modelPka,
      buried: r.buried, state: r.state, shifted: r.shifted,
    }));
  }
  process.stdout.write(JSON.stringify(out));
} finally {
  await vite.close();
}
"""


def protonated_at_ph(res_name: str, pka: float, ph: float) -> bool:
    """True when the ionizable group carries its extra proton at the given pH."""
    return pka > ph


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw-dir", default=str(CASF / "inputs/raw/CASF-2016/coreset"))
    ap.add_argument("--manifest", default=str(CASF / "inputs/prep/manifest_rep57.tsv"))
    ap.add_argument("--ph", type=float, default=7.4)
    ap.add_argument("--out", default=str(CASF / "results/browser_propka_rep57.tsv"))
    args = ap.parse_args()

    raw_dir = Path(args.raw_dir)
    manifest = Path(args.manifest)
    pdbs = []
    with manifest.open() as fh:
        hdr = fh.readline().strip().split("\t")
        idx = hdr.index("rec_pdb")
        for ln in fh:
            if ln.strip():
                pdbs.append(ln.strip().split("\t")[idx])

    pdb_paths = {p: str(raw_dir / p / f"{p}_protein.pdb") for p in pdbs}

    # 1. Run VinaTogether web/src/prep/propka.ts in one Node batch
    node_payload = json.dumps({"webDir": str(WEB), "pdbs": pdb_paths, "ph": args.ph})
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", NODE_HELPER],
        input=node_payload,
        cwd=str(WEB),
        text=True,
        capture_output=True,
        check=True,
    )
    vt_all = json.loads(proc.stdout)

    # 2. Run official reference PROPKA 3.5.1 and pair every ionizable residue
    rows = []
    for pdb in pdbs:
        mol = propka_run.single(pdb_paths[pdb], write_pka=False)
        conf = mol.conformations["AVR"]
        ref_map = {}
        for g in conf.groups:
            if g.residue_type in IONIZABLE:
                key = (g.atom.chain_id.strip(), int(g.atom.res_num), g.atom.icode.strip(), g.residue_type)
                ref_map[key] = (float(g.pka_value), float(g.buried))

        for r in vt_all[pdb]:
            key = (r["chain"].strip(), int(r["resSeq"]), r["iCode"].strip(), r["resName"])
            if key not in ref_map:
                continue
            ref_pka, ref_buried = ref_map[key]
            vt_pka = float(r["pka"])
            if not (math.isfinite(ref_pka) and math.isfinite(vt_pka)):
                continue
            ref_prot = protonated_at_ph(r["resName"], ref_pka, args.ph)
            vt_prot = protonated_at_ph(r["resName"], vt_pka, args.ph)
            rows.append({
                "pdb": pdb, "chain": key[0], "res_seq": key[1], "icode": key[2],
                "res_name": key[3], "ref_pka": ref_pka, "vt_pka": vt_pka,
                "diff": vt_pka - ref_pka, "ref_buried": ref_buried, "vt_buried": float(r["buried"]),
                "ref_prot": int(ref_prot), "vt_prot": int(vt_prot), "state_match": int(ref_prot == vt_prot),
            })

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cols = ["pdb", "chain", "res_seq", "icode", "res_name", "ref_pka", "vt_pka", "diff",
            "ref_buried", "vt_buried", "ref_prot", "vt_prot", "state_match"]
    with out_path.open("w") as fh:
        fh.write("\t".join(cols) + "\n")
        for r in rows:
            fh.write("\t".join(
                f"{r[c]:.3f}" if isinstance(r[c], float) else str(r[c]) for c in cols
            ) + "\n")

    ref_arr = np.array([r["ref_pka"] for r in rows])
    vt_arr = np.array([r["vt_pka"] for r in rows])
    diff_arr = vt_arr - ref_arr
    mae = float(np.mean(np.abs(diff_arr)))
    rmse = float(np.sqrt(np.mean(diff_arr ** 2)))
    corr = float(np.corrcoef(ref_arr, vt_arr)[0, 1])
    agree = 100.0 * sum(r["state_match"] for r in rows) / len(rows)

    print(f"Wrote {out_path} ({len(rows)} paired ionizable residues across {len(pdbs)} CASF-2016 reps)")
    print(f"OVERALL: N={len(rows)}, MAE={mae:.3f} pKa, RMSE={rmse:.3f} pKa, R={corr:.4f}, pH {args.ph} state agreement={agree:.2f}%")
    by_type = defaultdict(list)
    for r in rows:
        by_type[r["res_name"]].append(r)
    for rt in ["ASP", "GLU", "HIS", "CYS", "TYR", "LYS", "ARG"]:
        sub = by_type[rt]
        if not sub:
            continue
        d = np.array([x["diff"] for x in sub])
        ag = 100.0 * sum(x["state_match"] for x in sub) / len(sub)
        sh_ref = sum(1 for x in sub if x["ref_prot"] != protonated_at_ph(rt, {"ASP":3.8,"GLU":4.5,"HIS":6.5,"CYS":9.0,"TYR":10.0,"LYS":10.5,"ARG":12.5}[rt], args.ph))
        sh_vt = sum(1 for x in sub if x["vt_prot"] != protonated_at_ph(rt, {"ASP":3.8,"GLU":4.5,"HIS":6.5,"CYS":9.0,"TYR":10.0,"LYS":10.5,"ARG":12.5}[rt], args.ph))
        print(f"  {rt:3s}: n={len(sub):4d}  MAE={np.mean(np.abs(d)):.2f}  RMSE={np.sqrt(np.mean(d**2)):.2f}  agree={ag:6.2f}%  shifted(ref/vt)={sh_ref}/{sh_vt}")


if __name__ == "__main__":
    main()
