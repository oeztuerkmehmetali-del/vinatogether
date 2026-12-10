#!/usr/bin/env python3
"""Prepare CASF-2016 (285 complexes = 57 clusters x 5 ligands) for pocket, blind, and cross-docking.
Paper targets: Tables 1, 2, E1, E2; Figures 2–3; Extended Methods E2 (see benchmarks/README.md).

CASF-2016 preparation protocol:
- Receptors: obabel -xr (Gasteiger + nonpolar-H merge), filtered to ATOM/HETATM/TER/REMARK.
- Ligands: RDKit + Meeko PDBQT (preserving exact crystal coordinates for symmetry-corrected RMSD).
- Pocket box: crystal ligand heavy-atom bbox + 8 A pad per side (min 22.5 A).
- Blind box: whole receptor heavy-atom bbox + 6 A pad per side (purely receptor-derived; guarantees >= 2.7 A margin for surface-bound crystal ligands across all 285 CASF-2016 complexes).

Also supports `--make-smoke` using bundled `web/src/prep/__fixtures__` (2P3U) to verify the pipeline without CASF-2016.tar.gz.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np


def parse_coreset_dat(path: Path):
    """Parse CASF-2016 CoreSet.dat -> list of dicts {pdb, res, year, logka, target}."""
    rows = []
    for line in path.read_text().splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        parts = s.split()
        if len(parts) < 6:
            continue
        # Official format: #code resolution year logKa Ka/Ki target
        rows.append({
            "pdb": parts[0].lower(),
            "res": parts[1],
            "year": parts[2],
            "logka": float(parts[3]),
            "target": parts[5],
        })
    return rows


def heavy_xyz_from_pdbqt(path: Path) -> np.ndarray:
    pts = []
    for line in path.read_text().splitlines():
        if line.startswith(("ATOM", "HETATM")):
            atom_type = line.split()[-1]
            if atom_type in ("H", "HD"):
                continue
            pts.append([float(line[30:38]), float(line[38:46]), float(line[46:54])])
    return np.asarray(pts, dtype=np.float64)


def write_box(path: Path, pts: np.ndarray, pad: float, min_size: float = 0.0, assert_inside: np.ndarray | None = None) -> str:
    lo = pts.min(axis=0) - pad
    hi = pts.max(axis=0) + pad
    c = (lo + hi) / 2.0
    sz = np.maximum(hi - lo, min_size)
    if assert_inside is not None:
        # Assert every crystal-ligand heavy atom sits inside the box with >= 2.0 A margin
        margin = np.min((sz / 2.0) - np.abs(assert_inside - c))
        if margin < 2.0:
            raise ValueError(f"crystal ligand within {margin:.2f} A of box edge (< 2.0 A)")
    txt = " ".join(f"--center_{a} {c[i]:.3f} --size_{a} {sz[i]:.3f}" for i, a in enumerate("xyz"))
    path.write_text(txt + "\n")
    return txt


def count_h_pdb(path: Path) -> int:
    n = 0
    for line in path.read_text().splitlines():
        if line.startswith(("ATOM", "HETATM")):
            el = line[76:78].strip().upper()
            if el == "H":
                n += 1
            elif not el:
                aname = line[12:16].strip().lstrip("0123456789").upper()
                if aname.startswith("H"):
                    n += 1
    return n


def count_hd_pdbqt(path: Path) -> int:
    n = 0
    for line in path.read_text().splitlines():
        if line.startswith(("ATOM", "HETATM")) and line.split()[-1] == "HD":
            n += 1
    return n


def count_tors_pdbqt(path: Path) -> int:
    n = 0
    for line in path.read_text().splitlines():
        if line.startswith("BRANCH "):
            n += 1
    return n


def prep_receptor(src_pdb: Path, dst_pdbqt: Path, obabel: str) -> None:
    tmp_in = src_pdb
    tmp_h = None
    if count_h_pdb(src_pdb) == 0:
        tmp_h = dst_pdbqt.with_suffix(".H.pdb")
        subprocess.run([obabel, str(src_pdb), "-O", str(tmp_h), "-h", "-p", "7.4"],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        tmp_in = tmp_h
    raw_out = dst_pdbqt.with_suffix(".raw.pdbqt")
    subprocess.run([obabel, str(tmp_in), "-O", str(raw_out), "-xr"],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    lines = [l for l in raw_out.read_text().splitlines() if l.startswith(("ATOM", "HETATM", "TER", "REMARK"))]
    dst_pdbqt.write_text("\n".join(lines) + "\n")
    raw_out.unlink(missing_ok=True)
    if tmp_h is not None:
        tmp_h.unlink(missing_ok=True)


def prep_ligand(src_lig: Path, dst_pdbqt: Path, obabel: str) -> tuple[int, str]:
    """Convert crystal ligand (.mol2 preferred, fallback .sdf) -> PDBQT via RDKit + Meeko(rigid_macrocycles=True).
    Never silently falls back to Open Babel: returns (n_heavy, engine_used) and validates no CG0/G0 glue atoms."""
    from rdkit import Chem
    from meeko import MoleculePreparation, PDBQTWriterLegacy

    mol = None
    if src_lig.suffix.lower() == ".mol2":
        mol = Chem.MolFromMol2File(str(src_lig), removeHs=False)
    elif src_lig.suffix.lower() == ".sdf":
        sup = Chem.SDMolSupplier(str(src_lig), removeHs=False)
        mol = sup[0] if len(sup) > 0 else None

    if mol is None:
        raise ValueError(f"RDKit failed to parse {src_lig.name}")

    mol_h = Chem.AddHs(mol, addCoords=True)
    # rigid_macrocycles=True avoids Vina-incompatible CG0/G0 glue atoms on 12/285 macrocycles
    mk = MoleculePreparation(rigid_macrocycles=True)
    setups = mk(mol_h)
    pdbqt, ok, err = PDBQTWriterLegacy.write_string(setups[0])
    if not ok:
        raise ValueError(f"Meeko PDBQT write failed on {src_lig.name}: {err}")
    for line in pdbqt.splitlines():
        if line.startswith(("ATOM", "HETATM")):
            ad = line.split()[-1]
            if ad in ("CG0", "G0"):
                raise ValueError(f"Unexpected macrocycle glue atom {ad} in {src_lig.name}")
    dst_pdbqt.write_text(pdbqt)
    return int(mol.GetNumHeavyAtoms()), "meeko"


def prep_one_complex(args):
    row, coreset_dir, out_complex_dir, obabel = args
    pdb = row["pdb"]
    cdir = coreset_dir / pdb
    rec_src = cdir / f"{pdb}_protein.pdb"
    # Prefer .mol2 over .sdf: CASF-2016 .sdf files carry PDBbind 2014 X-TOOL valence/query bugs (92 valence + 193 query),
    # whereas .mol2 parses 285/285 cleanly in RDKit + Meeko(rigid_macrocycles=True) with exact curated protonation.
    lig_src = cdir / f"{pdb}_ligand.mol2"
    if not lig_src.exists():
        lig_src = cdir / f"{pdb}_ligand.sdf"
    if not rec_src.exists() or not lig_src.exists():
        return (pdb, False, f"missing files in {cdir}")

    dst = out_complex_dir / pdb
    dst.mkdir(parents=True, exist_ok=True)
    rec_qt = dst / "rec.pdbqt"
    lig_qt = dst / "lig.pdbqt"
    started_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    t0 = time.perf_counter()
    try:
        prep_receptor(rec_src, rec_qt, obabel)
        t1 = time.perf_counter()
        n_heavy, lig_engine = prep_ligand(lig_src, lig_qt, obabel)
        t2 = time.perf_counter()
        lig_xyz = heavy_xyz_from_pdbqt(lig_qt)
        rec_xyz = heavy_xyz_from_pdbqt(rec_qt)
        rec_hd = count_hd_pdbqt(rec_qt)
        lig_hd = count_hd_pdbqt(lig_qt)
        lig_rot = count_tors_pdbqt(lig_qt)
        if lig_xyz.size == 0 or rec_xyz.size == 0:
            return (pdb, False, "empty heavy atoms")
        if rec_hd == 0:
            return (pdb, False, "receptor PDBQT has 0 polar hydrogens (HD)")
        if "ROOT" not in lig_qt.read_text():
            return (pdb, False, "ligand PDBQT missing ROOT")
        write_box(dst / "box_pocket.txt", lig_xyz, pad=8.0, min_size=22.5, assert_inside=lig_xyz)
        write_box(dst / "box_blind.txt", rec_xyz, pad=6.0, min_size=22.5, assert_inside=lig_xyz)
        t3 = time.perf_counter()
        finished_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        timing = {
            "pdb": pdb, "n_heavy": int(n_heavy), "rec_heavy": int(rec_xyz.shape[0]),
            "rec_hd": rec_hd, "lig_hd": lig_hd, "lig_rot": lig_rot,
            "lig_src": lig_src.suffix.lstrip("."), "lig_engine": lig_engine,
            "rec_prep_s": t1 - t0, "lig_prep_s": t2 - t1, "box_prep_s": t3 - t2, "total_prep_s": t3 - t0,
            "started_utc": started_utc, "finished_utc": finished_utc,
        }
        return (pdb, True, timing)
    except Exception as e:
        return (pdb, False, str(e))


def parse_target_info(path: Path):
    """Parse official CASF-2016 power_screening/TargetInfo.dat -> list of (rep_pdb, [true_binder_pdbs])."""
    out = []
    for line in path.read_text().splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        parts = [p.lower() for p in s.split()]
        if len(parts) >= 2:
            out.append((parts[0], parts[1:]))
    return out


def write_manifests(rows, out_dir: Path, heavy_map: dict, include_screening: bool, target_info_path: Path | None = None):
    # Group by target cluster
    clusters = {}
    for r in rows:
        clusters.setdefault(r["target"], []).append(r)

    # Sort each cluster by descending logKa so index 0 is the representative (highest affinity) structure
    for t in clusters:
        clusters[t].sort(key=lambda r: -r["logka"])

    # 1. Core metadata table
    meta_lines = ["pdb\ttarget\tlogka\tn_heavy"]
    for r in rows:
        meta_lines.append(f"{r['pdb']}\t{r['target']}\t{r['logka']:.2f}\t{heavy_map[r['pdb']]}")
    (out_dir / "coreset_meta.tsv").write_text("\n".join(meta_lines) + "\n")

    # 2. Cognate manifest (285)
    cog = ["pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native"]
    for r in rows:
        cog.append(f"{r['pdb']}__{r['pdb']}\t{r['pdb']}\t{r['pdb']}\t{r['target']}\t{r['logka']:.2f}\t1")
    (out_dir / "manifest_cognate.tsv").write_text("\n".join(cog) + "\n")

    # 3. Representative cross-docking (285 pairs: all 5 ligands into highest-affinity cluster receptor)
    crep = ["pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native"]
    for t, members in sorted(clusters.items()):
        rep = members[0]["pdb"]
        for m in members:
            nat = 1 if m["pdb"] == rep else 0
            crep.append(f"{rep}__{m['pdb']}\t{rep}\t{m['pdb']}\t{t}\t{m['logka']:.2f}\t{nat}")
    (out_dir / "manifest_cross_rep.tsv").write_text("\n".join(crep) + "\n")

    # 4. Intra-cluster non-native cross-docking (57 x 20 = 1,140 pairs)
    cintra = ["pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native"]
    for t, members in sorted(clusters.items()):
        for rec in members:
            for lig in members:
                if rec["pdb"] == lig["pdb"]:
                    continue
                cintra.append(f"{rec['pdb']}__{lig['pdb']}\t{rec['pdb']}\t{lig['pdb']}\t{t}\t{lig['logka']:.2f}\t0")
    (out_dir / "manifest_cross_intra.tsv").write_text("\n".join(cintra) + "\n")

    # 5. Official full 57 x 285 forward screening cross-docking (16,245 pairs)
    # Uses official power_screening/TargetInfo.dat when available (exact 57 representative receptors + multi-target true binders).
    if include_screening:
        ok_set = {r["pdb"] for r in rows}
        scr = ["pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native"]
        if target_info_path and target_info_path.exists():
            tinfo = parse_target_info(target_info_path)
            for rep, binders in tinfo:
                if rep not in ok_set:
                    continue
                bset = set(binders)
                for lig in rows:
                    nat = 1 if lig["pdb"] in bset else 0
                    scr.append(f"{rep}__{lig['pdb']}\t{rep}\t{lig['pdb']}\t{rep}\t{lig['logka']:.2f}\t{nat}")
        else:
            for t, members in sorted(clusters.items()):
                rep = members[0]["pdb"]
                active_pdbs = {m["pdb"] for m in members}
                for lig in rows:
                    nat = 1 if lig["pdb"] in active_pdbs else 0
                    scr.append(f"{rep}__{lig['pdb']}\t{rep}\t{lig['pdb']}\t{t}\t{lig['logka']:.2f}\t{nat}")
        (out_dir / "manifest_screening.tsv").write_text("\n".join(scr) + "\n")

    # 6. Official 57 cluster representative complexes (cognate, from TargetInfo.dat) for multithread scaling / fast suite
    row_by_pdb = {r["pdb"]: r for r in rows}
    rep57 = ["pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native"]
    if target_info_path and target_info_path.exists():
        rep_pdbs = [rep for rep, _ in parse_target_info(target_info_path) if rep in row_by_pdb]
    else:
        rep_pdbs = [members[0]["pdb"] for _t, members in sorted(clusters.items())]
    for pdb in rep_pdbs:
        r = row_by_pdb[pdb]
        rep57.append(f"{pdb}__{pdb}\t{pdb}\t{pdb}\t{r['target']}\t{r['logka']:.2f}\t1")
    (out_dir / "manifest_rep57.tsv").write_text("\n".join(rep57) + "\n")


def make_smoke(bench_dir: Path, out_dir: Path):
    """Create a 1-cluster (5-entry) smoke fixture from bundled web/src/prep/__fixtures__ (2P3U) to verify harness mechanics."""
    rec_src = bench_dir / "rec.pdbqt"
    lig_src = bench_dir / "lig.pdbqt"
    if not rec_src.exists() or not lig_src.exists():
        sys.exit(f"Smoke source files missing in {bench_dir}")
    cdir = out_dir / "complexes"
    cdir.mkdir(parents=True, exist_ok=True)
    rec_xyz = heavy_xyz_from_pdbqt(rec_src)
    lig_xyz = heavy_xyz_from_pdbqt(lig_src)
    n_heavy = int(lig_xyz.shape[0])

    # Create 5 synthetic cluster entries (same 2P3U complex, varying target/logKa metadata) so Ranking/Scoring/Docking code paths all execute
    rows = []
    heavy_map = {}
    for idx, logka in enumerate([9.50, 8.20, 7.10, 6.00, 4.80], start=1):
        pdb = f"2p3u_s{idx}"
        dst = cdir / pdb
        dst.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(rec_src, dst / "rec.pdbqt")
        shutil.copyfile(lig_src, dst / "lig.pdbqt")
        write_box(dst / "box_pocket.txt", lig_xyz, pad=8.0, min_size=22.5)
        write_box(dst / "box_blind.txt", rec_xyz, pad=5.0, min_size=22.5)
        rows.append({"pdb": pdb, "target": "T_SMOKE_FXA", "logka": logka})
        heavy_map[pdb] = n_heavy
    write_manifests(rows, out_dir, heavy_map, include_screening=False)
    print(f"Smoke CASF-2016 fixture created in {out_dir} (1 cluster x 5 entries from 2P3U)")


def main():
    ap = argparse.ArgumentParser(description="Prepare CASF-2016 receptors, ligands, boxes, and manifests.")
    ap.add_argument("--casf-dir", type=Path, help="Extracted CASF-2016 directory (contains coreset/ and power_ranking/CoreSet.dat)")
    ap.add_argument("--coreset-dir", type=Path, help="Optional override path to coreset/ directory holding <pdb>/{<pdb>_protein.pdb,<pdb>_ligand.*}")
    ap.add_argument("--out-dir", type=Path, required=True, help="Output directory for prepared PDBQTs and manifests")
    env_obabel = Path(sys.executable).parent / "obabel"
    ap.add_argument("--obabel", default=str(env_obabel) if env_obabel.exists() else "obabel", help="Path to obabel binary")
    ap.add_argument("--procs", type=int, default=os.cpu_count() or 4)
    ap.add_argument("--screening", action="store_true", help="Also emit full 57x285 forward screening manifest")
    ap.add_argument("--make-smoke", action="store_true", help="Build a local 2P3U smoke fixture instead of ingesting CASF-2016")
    ap.add_argument("--bench-dir", type=Path, default=Path(__file__).resolve().parents[3] / "web" / "src" / "prep" / "__fixtures__")
    args = ap.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    if args.make_smoke:
        make_smoke(args.bench_dir, args.out_dir)
        return

    if not args.casf_dir:
        sys.exit("Specify --casf-dir <path/to/CASF-2016> (or --make-smoke for local smoke test)")

    coreset_dat = None
    for cand in [
        args.casf_dir / "power_ranking" / "CoreSet.dat",
        args.casf_dir / "power_scoring" / "CoreSet.dat",
        args.casf_dir / "CoreSet.dat",
    ]:
        if cand.exists():
            coreset_dat = cand
            break
    if coreset_dat is None:
        sys.exit(f"Could not find CoreSet.dat inside {args.casf_dir}")

    coreset_dir = args.coreset_dir if args.coreset_dir else (args.casf_dir / "coreset")
    if not coreset_dir.exists():
        sys.exit(f"Could not find coreset/ directory at {coreset_dir}")

    rows = parse_coreset_dat(coreset_dat)
    print(f"Loaded {len(rows)} complexes from {coreset_dat}")
    out_complex = args.out_dir / "complexes"
    out_complex.mkdir(parents=True, exist_ok=True)

    tasks = [(r, coreset_dir, out_complex, args.obabel) for r in rows]
    ok_rows, heavy_map, prep_timings, failed = [], {}, [], []
    t_prep_all = time.perf_counter()
    prep_started_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.procs) as ex:
        for pdb, ok, info in ex.map(prep_one_complex, tasks):
            if ok:
                heavy_map[pdb] = int(info["n_heavy"])
                prep_timings.append(info)
            else:
                failed.append((pdb, info))
    prep_wall_s = time.perf_counter() - t_prep_all
    prep_finished_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    tlines = ["pdb\tn_heavy\trec_heavy\trec_hd\tlig_hd\tlig_rot\tlig_src\tlig_engine\trec_prep_s\tlig_prep_s\tbox_prep_s\ttotal_prep_s\tstarted_utc\tfinished_utc"]
    for t in sorted(prep_timings, key=lambda x: x["pdb"]):
        tlines.append(
            f"{t['pdb']}\t{t['n_heavy']}\t{t['rec_heavy']}\t{t['rec_hd']}\t{t['lig_hd']}\t{t['lig_rot']}\t"
            f"{t['lig_src']}\t{t['lig_engine']}\t{t['rec_prep_s']:.4f}\t"
            f"{t['lig_prep_s']:.4f}\t{t['box_prep_s']:.4f}\t{t['total_prep_s']:.4f}\t"
            f"{t['started_utc']}\t{t['finished_utc']}"
        )
    (args.out_dir / "prep_timings.tsv").write_text("\n".join(tlines) + "\n")

    ok_rows = [r for r in rows if r["pdb"] in heavy_map]
    target_info = args.casf_dir / "power_screening" / "TargetInfo.dat"
    write_manifests(ok_rows, args.out_dir, heavy_map, args.screening, target_info if target_info.exists() else None)
    shutil.copyfile(coreset_dat, args.out_dir / "CoreSet.dat")
    if target_info.exists():
        shutil.copyfile(target_info, args.out_dir / "TargetInfo.dat")
    if failed:
        (args.out_dir / "prep_failed.tsv").write_text("\n".join(f"{p}\t{e}" for p, e in failed) + "\n")
    import rdkit, meeko
    ob_ver = subprocess.run([args.obabel, "-V"], capture_output=True, text=True).stdout.strip()
    prep_meta = {
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "prep_started_utc": prep_started_utc,
        "prep_finished_utc": prep_finished_utc,
        "prep_wall_s": round(prep_wall_s, 2),
        "coreset_dat": str(coreset_dat),
        "coreset_dat_sha256": hashlib.sha256(coreset_dat.read_bytes()).hexdigest(),
        "coreset_dir": str(coreset_dir),
        "total_in_coreset": len(rows),
        "prepared_ok": len(ok_rows),
        "prepared_failed": len(failed),
        "n_clusters": len({r["target"] for r in ok_rows}),
        "screening_manifest": args.screening,
        "lig_engines": {e: sum(1 for t in prep_timings if t["lig_engine"] == e) for e in sorted({t["lig_engine"] for t in prep_timings})},
        "lig_sources": {s: sum(1 for t in prep_timings if t["lig_src"] == s) for s in sorted({t["lig_src"] for t in prep_timings})},
        "versions": {"rdkit": rdkit.__version__, "meeko": getattr(meeko, "__version__", "unknown"), "obabel": ob_ver},
        "meeko_options": {"rigid_macrocycles": True},
    }
    (args.out_dir / "prep_meta.json").write_text(json.dumps(prep_meta, indent=2) + "\n")
    print(f"Prepared {len(ok_rows)}/{len(rows)} complexes ({len(failed)} failed, {prep_meta['n_clusters']} clusters). Manifests written to {args.out_dir}")


if __name__ == "__main__":
    main()
