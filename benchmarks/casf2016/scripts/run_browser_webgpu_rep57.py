#!/usr/bin/env python3
"""Benchmark VinaTogether's production WebGPU docking engine (web/src/engines/webgpu/engine.ts)
and end-to-end in-browser structure preparation pipeline (cleanReceptor + propka.ts + reduce.wasm + obabel.wasm + lazy rdkit_etkdg.wasm)
inside real Chrome on all 57 official CASF-2016 cluster representatives.
Paper target: Section 2.6 & Extended Methods E2 (WebGPU search parity and in-browser preparation validation).

[INPUTS]
  --prep-dir  Prepared CASF-2016 directory (default: benchmarks/casf2016/inputs/prep)
  --raw-dir   CASF-2016 coreset directory for --mode e2e-prep (default: benchmarks/casf2016/inputs/raw/CASF-2016/coreset)
[OUTPUT]
  - benchmarks/casf2016/results/browser_webgpu_rep57_pocket_e8.tsv   (--mode webgpu)
  - benchmarks/casf2016/results/browser_prep_e2e_rep57_pocket_e8.tsv (--mode e2e-prep)
"""
import argparse
import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds, rdMolAlign

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import eval_casf2016 as ev  # noqa: E402

CASF = HERE.parent
REPO = CASF.parent.parent
WEB = REPO / "web"

DEFAULT_PREP = CASF / "inputs/prep"
DEFAULT_RAW = CASF / "inputs/raw/CASF-2016/coreset"

AD_TO_EL = {
    "A": "C", "C": "C", "NA": "N", "NS": "N", "N": "N", "OA": "O", "OS": "O", "O": "O",
    "SA": "S", "S": "S", "P": "P", "F": "F", "Cl": "Cl", "CL": "Cl", "Br": "Br", "BR": "Br",
    "I": "I", "Si": "Si", "B": "B", "Se": "Se", "Fe": "Fe", "Zn": "Zn", "Mg": "Mg",
}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def parse_box(box_path: Path):
    vals = {k: float(v) for k, v in re.findall(r"--(\w+)\s+([-+]?\d+(?:\.\d+)?)", box_path.read_text())}
    return {
        "center": [vals["center_x"], vals["center_y"], vals["center_z"]],
        "size": [vals["size_x"], vals["size_y"], vals["size_z"]],
    }


def load_native_ref(native_mode: str):
    f = CASF / "runs/cognate_pocket_e8_t1" / native_mode / "rmsds.tsv"
    out = {}
    if not f.exists():
        return out
    lines = f.read_text().strip().splitlines()
    hdr = lines[0].split("\t")
    for ln in lines[1:]:
        r = dict(zip(hdr, ln.split("\t")))
        out[r["rec_pdb"]] = {
            "aff": float(r["score"]),
            "rmsd1": float(r["rmsd_top1"]),
            "rmsd3": float(r["rmsd_top3_min"]),
        }
    return out


def calc_sym_rmsds_same_order(ref_pdbqt: Path, poses_heavy_xyz: list[list[list[float]]]) -> list[float]:
    """Exact same RDKit CalcRMS symmetry-corrected RMSD as run_browser_wasm_rep57.mjs / eval_casf2016.py."""
    ref_atoms = ev.parse_pdbqt_models(ref_pdbqt, max_models=1)[0]
    ref = ev.mol_from_atoms(ref_atoms)
    rdDetermineBonds.DetermineConnectivity(ref)
    Chem.SanitizeMol(ref, Chem.SANITIZE_NONE)
    bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in ref.GetBonds()]
    out = []
    for coords in poses_heavy_xyz:
        if len(coords) != len(ref_atoms):
            out.append(float("nan"))
            continue
        atoms = [(ref_atoms[i][0], coords[i][0], coords[i][1], coords[i][2]) for i in range(len(ref_atoms))]
        rw = Chem.RWMol(ev.mol_from_atoms(atoms))
        for a, b in bonds:
            rw.AddBond(a, b, Chem.BondType.SINGLE)
        mob = rw.GetMol()
        Chem.SanitizeMol(mob, Chem.SANITIZE_NONE)
        out.append(float(rdMolAlign.CalcRMS(mob, ref, maxMatches=100000)))
    return out


def calc_sym_rmsds_any_order(ref_pdbqt: Path, poses_heavy_el_xyz: list[list[list]]) -> list[float]:
    """Symmetry-corrected heavy-atom RMSD when atom ordering differs (e.g. obabel.wasm SMILES/SDF prep)."""
    ref_atoms = ev.parse_pdbqt_models(ref_pdbqt, max_models=1)[0]
    ref = ev.mol_from_atoms(ref_atoms)
    rdDetermineBonds.DetermineConnectivity(ref)
    Chem.SanitizeMol(ref, Chem.SANITIZE_NONE)
    out = []
    for atom_list in poses_heavy_el_xyz:
        if len(atom_list) != len(ref_atoms):
            out.append(float("nan"))
            continue
        mob_atoms = [(AD_TO_EL.get(el.split("_")[0], el.split("_")[0][:2].capitalize()), float(x), float(y), float(z)) for el, x, y, z in atom_list]
        mob = ev.mol_from_atoms(mob_atoms)
        rdDetermineBonds.DetermineConnectivity(mob)
        Chem.SanitizeMol(mob, Chem.SANITIZE_NONE)
        try:
            out.append(float(rdMolAlign.CalcRMS(mob, ref, maxMatches=100000)))
        except Exception:
            out.append(float("nan"))
    return out


def start_vite(port: int):
    npx = shutil.which("npx")
    if not npx:
        raise RuntimeError("npx not found on PATH; install Node.js >= 20 and run `cd web && npm ci`")
    proc = subprocess.Popen(
        [npx, "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
        cwd=str(WEB),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(60):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return proc
        except OSError:
            time.sleep(0.25)
    proc.terminate()
    raise RuntimeError("Vite dev server failed to start")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["webgpu", "e2e-prep"], default="webgpu")
    ap.add_argument("--prep-dir", default=str(DEFAULT_PREP))
    ap.add_argument("--raw-dir", default=str(DEFAULT_RAW))
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--shard", default="", help="Optional I/N (1-based) slice for parallel CPU runs")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    prep_dir = Path(args.prep_dir)
    raw_dir = Path(args.raw_dir)
    manifest = prep_dir / "manifest_rep57.tsv"
    pdbs = []
    with manifest.open() as fh:
        hdr = fh.readline().strip().split("\t")
        idx = hdr.index("rec_pdb")
        for ln in fh:
            if ln.strip():
                pdbs.append(ln.strip().split("\t")[idx])
    if args.limit > 0:
        pdbs = pdbs[: args.limit]
    if args.shard:
        si, sn = (int(x) for x in args.shard.split("/"))
        pdbs = pdbs[si - 1 :: sn]

    out_path = Path(args.out) if args.out else (
        CASF / ("results/browser_webgpu_rep57_pocket_e8.tsv" if args.mode == "webgpu" else "results/browser_prep_e2e_rep57_pocket_e8.tsv")
    )

    port = free_port()
    vite = start_vite(port)
    try:
        chrome_bin = os.environ.get("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
        with sync_playwright() as p:
            browser = p.chromium.launch(
                **({"executable_path": chrome_bin} if chrome_bin else {}),
                headless=True,
                args=[
                    "--headless=new",
                    "--enable-unsafe-webgpu",
                    "--enable-features=Vulkan",
                    "--use-angle=vulkan",
                    "--ignore-gpu-blocklist",
                ],
            )
            page = browser.new_page()
            page.on("console", lambda m: sys.stderr.write(f"[browser {m.type}] {m.text}\n") if m.type == "error" else None)
            page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")

            if args.mode == "webgpu":
                run_webgpu_mode(page, pdbs, prep_dir, out_path)
            else:
                run_e2e_prep_mode(page, pdbs, prep_dir, raw_dir, out_path)

            browser.close()
    finally:
        vite.terminate()
        try:
            vite.wait(timeout=5)
        except subprocess.TimeoutExpired:
            vite.kill()


def run_webgpu_mode(page, pdbs, prep_dir: Path, out_path: Path):
    def init_webgpu():
        return page.evaluate("""async () => {
            const [{ WebGPUEngine }, { parseReceptor, parseLigand, buildGridsReply, gridTypesFor }] = await Promise.all([
                import('/src/engines/webgpu/engine.ts'),
                import('/src/prep/api.ts'),
            ]);
            if (window.__VT?.eng) { try { window.__VT.eng.dispose(); } catch {} }
            const eng = new WebGPUEngine();
            await eng.init();
            window.__VT = { eng, WebGPUEngine, parseReceptor, parseLigand, buildGridsReply, gridTypesFor };
            return eng.adapter;
        }""")
    adapter = init_webgpu()
    print(f"WebGPU adapter initialized: {adapter}", flush=True)

    native_std = load_native_ref("vt_std")
    native_quick = load_native_ref("vt_std_quick")
    modes = [
        ("webgpu_std", "vt_std", None, native_std),
        ("webgpu_quick", "vt_std_quick", 0.2, native_quick),
    ]

    rows = []
    for i, pdb in enumerate(pdbs, 1):
        cdir = prep_dir / "complexes" / pdb
        rec_txt = (cdir / "rec.pdbqt").read_text()
        lig_path = cdir / "lig.pdbqt"
        lig_txt = lig_path.read_text()
        box = parse_box(cdir / "box_pocket.txt")

        for mode_name, native_mode, quick_share, native_map in modes:
            t0 = time.perf_counter()
            res = page.evaluate("""async ({ recTxt, ligTxt, box, quickShare }) => {
                const { eng, parseReceptor, parseLigand, buildGridsReply, gridTypesFor } = window.__VT;
                try {
                    const rec = parseReceptor(recTxt, 'pdbqt');
                    const lig = parseLigand({ format: 'pdbqt', text: ligTxt });
                    const grids = buildGridsReply(rec, { box, types: gridTypesFor(lig.ligand), spacing: 0.375 });
                    const tDock0 = performance.now();
                    const out = await eng.dock({
                        ligand: lig.ligand,
                        grids,
                        receptor: grids.receptor,
                        box,
                        exhaustiveness: 8,
                        seed: 20260101,
                        numModes: 9,
                        ...(quickShare != null ? { quickShare } : {}),
                    });
                    const dockMs = performance.now() - tDock0;
                    const heavyIdx = [];
                    for (let k = 0; k < lig.ligand.atoms.length; k++) {
                        if (lig.ligand.atoms[k].type !== 'H') heavyIdx.push(k);
                    }
                    const models = out.poses.slice(0, 3).map((p) =>
                        heavyIdx.map((k) => [p.coords[3 * k], p.coords[3 * k + 1], p.coords[3 * k + 2]])
                    );
                    return {
                        ok: true,
                        wall_ms: dockMs,
                        aff: out.poses[0]?.affinity ?? null,
                        n_poses: out.poses.length,
                        models,
                        error: '',
                    };
                } catch (e) {
                    return { ok: false, wall_ms: 0, aff: null, n_poses: 0, models: [], error: String(e) };
                }
            }""", {"recTxt": rec_txt, "ligTxt": lig_txt, "box": box, "quickShare": quick_share})
            wall_s = time.perf_counter() - t0
            nref = native_map.get(pdb, {"aff": float("nan"), "rmsd1": float("nan"), "rmsd3": float("nan")})
            if res["ok"]:
                rmsds = calc_sym_rmsds_same_order(lig_path, res["models"])
                rmsd1 = rmsds[0] if rmsds else float("nan")
                rmsd3 = min(r for r in rmsds if np.isfinite(r)) if any(np.isfinite(r) for r in rmsds) else float("nan")
            else:
                rmsd1 = float("nan")
                rmsd3 = float("nan")
                print(f"  [webgpu skip/fallback] {pdb} ({mode_name}): {res['error'][:140]}", flush=True)
                if "device lost" in res["error"].lower() or "vk_error" in res["error"].lower():
                    try:
                        page.reload(wait_until="domcontentloaded")
                        init_webgpu()
                    except Exception as rec_err:
                        print(f"  [webgpu reinit warn] {rec_err}", flush=True)
            rows.append({
                "pdb": pdb,
                "mode": mode_name,
                "ok": 1 if res["ok"] else 0,
                "gpu_aff": res["aff"] if res["aff"] is not None else float("nan"),
                "gpu_rmsd1": rmsd1,
                "gpu_rmsd3": rmsd3,
                "gpu_wall_s": res["wall_ms"] / 1000.0 if res["ok"] else float("nan"),
                "total_wall_s": wall_s,
                "native_aff": nref["aff"],
                "native_rmsd1": nref["rmsd1"],
                "native_rmsd3": nref["rmsd3"],
                "error": res["error"].replace("\t", " ").replace("\n", " ")[:120],
            })
        if i % 10 == 0 or i == len(pdbs):
            print(f"  WebGPU progress: {i}/{len(pdbs)} ({pdb})", flush=True)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    cols = ["pdb", "mode", "ok", "gpu_aff", "gpu_rmsd1", "gpu_rmsd3", "gpu_wall_s", "total_wall_s", "native_aff", "native_rmsd1", "native_rmsd3", "error"]
    with out_path.open("w") as fh:
        fh.write("\t".join(cols) + "\n")
        for r in rows:
            fh.write("\t".join(f"{r[c]:.4f}" if isinstance(r[c], float) else str(r[c]) for c in cols) + "\n")

    print(f"\nWrote {out_path} ({len(rows)} rows)")
    for mode_name, native_mode, _, _ in modes:
        sub = [r for r in rows if r["mode"] == mode_name]
        g1 = np.array([r["gpu_rmsd1"] for r in sub])
        g3 = np.array([r["gpu_rmsd3"] for r in sub])
        n1 = np.array([r["native_rmsd1"] for r in sub])
        n3 = np.array([r["native_rmsd3"] for r in sub])
        ga = np.array([r["gpu_aff"] for r in sub])
        na = np.array([r["native_aff"] for r in sub])
        gw = np.array([r["gpu_wall_s"] for r in sub])
        ok = np.isfinite(g1)
        corr = float(np.corrcoef(ga[ok], na[ok])[0, 1]) if ok.sum() > 2 else float("nan")
        mae = float(np.mean(np.abs(ga[ok] - na[ok])))
        print(
            f"  {mode_name:13s} (ok={ok.sum()}/{len(sub)}): "
            f"Top-1={100*np.mean(g1[ok]<=2.0):.1f}% (native {100*np.mean(n1[ok]<=2.0):.1f}%), "
            f"Top-3={100*np.mean(g3[ok]<=2.0):.1f}% (native {100*np.mean(n3[ok]<=2.0):.1f}%), "
            f"MedRMSD={np.median(g1[ok]):.2f} A (native {np.median(n1[ok]):.2f} A), "
            f"R={corr:.3f}, MAE={mae:.3f} kcal/mol, mean GPU wall={np.mean(gw[ok]):.2f} s"
        )


def run_e2e_prep_mode(page, pdbs, prep_dir: Path, raw_dir: Path, out_path: Path):
    """Test full in-browser preparation (cleanReceptor + propka.ts + reduce.wasm + obabel.wasm + lazy rdkit_etkdg.wasm) -> wd-st.wasm docking."""
    native_std = load_native_ref("vt_std")
    rows = []
    for i, pdb in enumerate(pdbs, 1):
        cdir = prep_dir / "complexes" / pdb
        lig_ref_pdbqt = cdir / "lig.pdbqt"
        raw_pdb = (raw_dir / pdb / f"{pdb}_protein.pdb").read_text()
        crystal_mol2 = raw_dir / pdb / f"{pdb}_ligand.mol2"
        raw_mol2 = crystal_mol2.read_text()
        box = parse_box(cdir / "box_pocket.txt")

        mol = Chem.MolFromMol2File(str(crystal_mol2), sanitize=True, removeHs=True)
        if mol is None:
            mol = Chem.MolFromMolFile(str(raw_dir / pdb / f"{pdb}_ligand.sdf"), sanitize=True, removeHs=True)
        smi = Chem.MolToSmiles(mol, isomericSmiles=True) if mol is not None else ""

        res = page.evaluate("""async ({ rawPdb, rawMol2, smi, box, pdb }) => {
            const [{ cleanReceptor }, { prepareAll }, { parseReceptor, parseLigand, buildGridsReply, gridTypesFor }, { WasmEngine }] = await Promise.all([
                import('/src/prep/clean.ts'),
                import('/src/tools/api.ts'),
                import('/src/prep/api.ts'),
                import('/src/engines/wasm/engine.ts'),
            ]);
            const cleaned = cleanReceptor(rawPdb);
            const ligInputs = [{ name: pdb + '_3d', smiles: '', text: rawMol2, format: 'mol2' }];
            if (smi) ligInputs.push({ name: pdb + '_smi', smiles: smi, text: smi, format: 'smi' });
            const tPrep0 = performance.now();
            const prepped = await prepareAll({
                receptor: { text: cleaned.text, format: 'pdb' },
                ligands: ligInputs,
                ph: 7.4,
                detectPockets: false,
            });
            const prepMs = performance.now() - tPrep0;
            const rec = parseReceptor(prepped.receptor.text, prepped.receptor.format);
            const results = {};
            const extractModels = (lig, out) => {
                const heavyIdx = [];
                for (let k = 0; k < lig.ligand.atoms.length; k++) {
                    if (lig.ligand.atoms[k].type !== 'H') heavyIdx.push(k);
                }
                return out.poses.slice(0, 3).map((p) =>
                    heavyIdx.map((k) => [lig.ligand.atoms[k].type, p.coords[3 * k], p.coords[3 * k + 1], p.coords[3 * k + 2]])
                );
            };
            for (const ligOut of prepped.ligands) {
                const isSmi = ligOut.name.endsWith('_smi');
                const tag = isSmi ? 'browser_prep_smiles' : 'browser_prep_3d';
                if (!ligOut.ok) {
                    results[tag] = { ok: false, error: ligOut.error || 'prep failed' };
                    if (isSmi) results['browser_prep_smiles_1p'] = { ok: false, error: ligOut.error || 'prep failed' };
                    continue;
                }
                try {
                    const cands = (ligOut.puckers && ligOut.puckers.length > 1) ? ligOut.puckers : [ligOut.mol];
                    const firstLig = parseLigand({ format: 'sdf', text: cands[0] });
                    const grids = buildGridsReply(rec, { box, types: gridTypesFor(firstLig.ligand), spacing: 0.375 });
                    const eng = new WasmEngine('wasm-st');
                    await eng.init(grids.receptor);
                    try {
                        let bestAff = Infinity, bestModels = [], totalDockMs = 0;
                        let firstAff = null, firstModels = [], firstDockMs = 0;
                        for (let pi = 0; pi < cands.length; pi++) {
                            const lig = pi === 0 ? firstLig : parseLigand({ format: 'sdf', text: cands[pi] });
                            const tDock0 = performance.now();
                            const out = await eng.dock({
                                ligand: lig.ligand,
                                grids,
                                receptor: grids.receptor,
                                box,
                                exhaustiveness: 8,
                                seed: 20260101,
                                numModes: 9,
                            });
                            const dockMs = performance.now() - tDock0;
                            totalDockMs += dockMs;
                            const aff = out.poses[0]?.affinity ?? Infinity;
                            const models = extractModels(lig, out);
                            if (pi === 0) {
                                firstAff = out.poses[0]?.affinity ?? null;
                                firstModels = models;
                                firstDockMs = dockMs;
                            }
                            if (aff < bestAff) {
                                bestAff = aff;
                                bestModels = models;
                            }
                        }
                        results[tag] = {
                            ok: true,
                            aff: Number.isFinite(bestAff) ? bestAff : null,
                            wallMs: totalDockMs,
                            prepMs,
                            puckers: cands.length,
                            models: bestModels,
                        };
                        if (isSmi) {
                            results['browser_prep_smiles_1p'] = {
                                ok: true,
                                aff: firstAff,
                                wallMs: firstDockMs,
                                prepMs,
                                puckers: 1,
                                models: firstModels,
                            };
                        }
                    } finally {
                        eng.dispose();
                    }
                } catch (e) {
                    results[tag] = { ok: false, error: String(e) };
                    if (isSmi) results['browser_prep_smiles_1p'] = { ok: false, error: String(e) };
                }
            }
            return results;
        }""", {"rawPdb": raw_pdb, "rawMol2": raw_mol2, "smi": smi, "box": box, "pdb": pdb})

        nref = native_std.get(pdb, {"aff": float("nan"), "rmsd1": float("nan"), "rmsd3": float("nan")})
        for tag in ("browser_prep_3d", "browser_prep_smiles", "browser_prep_smiles_1p"):
            r = res.get(tag, {"ok": False, "error": "missing"})
            if r.get("ok"):
                rmsds = calc_sym_rmsds_any_order(lig_ref_pdbqt, r["models"])
                rmsd1 = rmsds[0] if rmsds else float("nan")
                rmsd3 = min(x for x in rmsds if np.isfinite(x)) if any(np.isfinite(x) for x in rmsds) else float("nan")
                rows.append({
                    "pdb": pdb, "pipeline": tag, "ok": 1, "puckers": r.get("puckers", 1),
                    "aff": r["aff"], "rmsd1": rmsd1, "rmsd3": rmsd3,
                    "prep_s": r["prepMs"] / 1000.0, "dock_s": r["wallMs"] / 1000.0,
                    "native_aff": nref["aff"], "native_rmsd1": nref["rmsd1"], "native_rmsd3": nref["rmsd3"],
                    "error": "",
                })
            else:
                rows.append({
                    "pdb": pdb, "pipeline": tag, "ok": 0, "puckers": 0,
                    "aff": float("nan"), "rmsd1": float("nan"), "rmsd3": float("nan"),
                    "prep_s": float("nan"), "dock_s": float("nan"),
                    "native_aff": nref["aff"], "native_rmsd1": nref["rmsd1"], "native_rmsd3": nref["rmsd3"],
                    "error": r.get("error", "").replace("\t", " ").replace("\n", " ")[:120],
                })
        if i % 5 == 0 or i == len(pdbs):
            print(f"  E2E browser prep progress: {i}/{len(pdbs)} ({pdb})", flush=True)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    cols = ["pdb", "pipeline", "ok", "puckers", "aff", "rmsd1", "rmsd3", "prep_s", "dock_s", "native_aff", "native_rmsd1", "native_rmsd3", "error"]
    with out_path.open("w") as fh:
        fh.write("\t".join(cols) + "\n")
        for r in rows:
            fh.write("\t".join(f"{r[c]:.4f}" if isinstance(r[c], float) else str(r[c]) for c in cols) + "\n")

    print(f"\nWrote {out_path} ({len(rows)} rows)")
    for tag in ("browser_prep_3d", "browser_prep_smiles", "browser_prep_smiles_1p"):
        sub = [r for r in rows if r["pipeline"] == tag]
        ok_sub = [r for r in sub if r["ok"] == 1 and np.isfinite(r["rmsd1"])]
        g1 = np.array([r["rmsd1"] for r in ok_sub])
        g3 = np.array([r["rmsd3"] for r in ok_sub])
        ga = np.array([r["aff"] for r in ok_sub])
        na = np.array([r["native_aff"] for r in ok_sub])
        pk = np.array([r["puckers"] for r in ok_sub])
        corr = float(np.corrcoef(ga, na)[0, 1]) if len(ok_sub) > 2 else float("nan")
        mae = float(np.mean(np.abs(ga - na))) if len(ok_sub) else float("nan")
        print(
            f"  {tag:24s}: ok={len(ok_sub)}/{len(sub)} (avg puckers={np.mean(pk) if len(pk) else 0:.2f}), "
            f"Top-1={100*np.mean(g1<=2.0):.1f}% (of {len(sub)}: {100*np.sum(g1<=2.0)/len(sub):.1f}%), "
            f"Top-3={100*np.mean(g3<=2.0):.1f}% (of {len(sub)}: {100*np.sum(g3<=2.0)/len(sub):.1f}%), "
            f"MedRMSD={np.median(g1):.2f} A, R={corr:.3f}, MAE={mae:.3f} kcal/mol"
        )


if __name__ == "__main__":
    main()
