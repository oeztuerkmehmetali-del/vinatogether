#!/usr/bin/env node
/**
 * Paper target: Section 2.6 & Extended Methods E2 (57-complex browser wd-st.wasm f32-grid parity).
 * Reproduces benchmarks/casf2016/results/browser_wasm_rep57_pocket_e8.tsv
 * using the exact production browser WebAssembly engine (wd-st.wasm) on single-precision
 * (f32) grids across the 57 official CASF-2016 cluster representatives (pocket, exhaustiveness 8,
 * seed 20260101), alongside symmetry-corrected RMSDs computed via RDKit.
 *
 * Prerequisites:
 *   1. Prepared CASF-2016 PDBQTs and boxes in benchmarks/casf2016/inputs/prep/ (via prep_casf2016.py)
 *   2. web/node_modules installed (`cd web && npm ci`) and python3 with RDKit available
 *
 * Usage:
 *   node benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs [--prep-dir DIR] [--limit N] [--out PATH]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASF = path.resolve(HERE, '..');
const REPO = path.resolve(CASF, '../..');
const WEB = path.join(REPO, 'web');

const args = process.argv.slice(2);
const argVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PREP_DIR = path.resolve(argVal('--prep-dir', path.join(CASF, 'inputs/prep')));
const OUT = path.resolve(argVal('--out', path.join(CASF, 'results/browser_wasm_rep57_pocket_e8.tsv')));
const LIMIT = Number(argVal('--limit', '0')) || 0;
const SEED = 20260101;

const MODES = [
  { mode: 'wasm_std', nativeMode: 'vt_std', quickShare: undefined, wideMode: false },
  { mode: 'wasm_quick', nativeMode: 'vt_std_quick', quickShare: 0.2, wideMode: false },
  { mode: 'wasm_w_quick', nativeMode: 'vt_w_quick', quickShare: 0.2, wideMode: true },
];

function parseBox(boxFile) {
  const txt = fs.readFileSync(boxFile, 'utf8');
  const get = (k) => Number(txt.match(new RegExp(`--${k}\\s+([-0-9.]+)`))?.[1]);
  return { center: [get('center_x'), get('center_y'), get('center_z')], size: [get('size_x'), get('size_y'), get('size_z')] };
}

function loadNativeTable(nativeMode) {
  const map = new Map();
  const f = path.join(CASF, 'runs/cognate_pocket_e8_t1', nativeMode, 'rmsds.tsv');
  if (!fs.existsSync(f)) return map;
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  const hdr = lines[0].split('\t');
  for (const ln of lines.slice(1)) {
    const r = Object.fromEntries(ln.split('\t').map((v, i) => [hdr[i], v]));
    map.set(r.rec_pdb, { aff: Number(r.score), rmsd1: Number(r.rmsd_top1), rmsd3: Number(r.rmsd_top3_min) });
  }
  return map;
}

function calcSymRmsds(refPdbqtPath, poses, ligAtoms) {
  const heavyIdx = [];
  for (let i = 0; i < ligAtoms.length; i++) if (ligAtoms[i].type !== 'H') heavyIdx.push(i);
  const models = poses.slice(0, 3).map((p) =>
    heavyIdx.map((i) => [p.coords[3 * i], p.coords[3 * i + 1], p.coords[3 * i + 2]]),
  );
  const py = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(HERE)})
import eval_casf2016 as ev
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds, rdMolAlign
ref_atoms = ev.parse_pdbqt_models(Path(sys.argv[1]), max_models=1)[0]
ref = ev.mol_from_atoms(ref_atoms)
rdDetermineBonds.DetermineConnectivity(ref)
Chem.SanitizeMol(ref, Chem.SANITIZE_NONE)
bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in ref.GetBonds()]
models = json.loads(sys.stdin.read())
out = []
for coords in models:
    atoms = [(ref_atoms[i][0], coords[i][0], coords[i][1], coords[i][2]) for i in range(len(ref_atoms))]
    rw = Chem.RWMol(ev.mol_from_atoms(atoms))
    for a, b in bonds: rw.AddBond(a, b, Chem.BondType.SINGLE)
    mob = rw.GetMol(); Chem.SanitizeMol(mob, Chem.SANITIZE_NONE)
    out.append(float(rdMolAlign.CalcRMS(mob, ref, maxMatches=100000)))
print(json.dumps(out))
`;
  const raw = execFileSync('python3', ['-c', py, refPdbqtPath], { input: JSON.stringify(models), encoding: 'utf8' });
  return JSON.parse(raw.trim());
}

const manifestPath = path.join(PREP_DIR, 'manifest_rep57.tsv');
if (!fs.existsSync(manifestPath)) {
  throw new Error(`Missing ${manifestPath}. Run prep_casf2016.py first (see benchmarks/casf2016/EXTERNAL.md).`);
}
let pdbs = fs.readFileSync(manifestPath, 'utf8').trim().split('\n').slice(1).map((l) => l.split('\t')[1]);
if (LIMIT > 0) pdbs = pdbs.slice(0, LIMIT);

const nativeTables = Object.fromEntries(MODES.map((m) => [m.nativeMode, loadNativeTable(m.nativeMode)]));
const { createServer } = await import(pathToFileURL(path.join(WEB, 'node_modules/vite/dist/node/index.js')).href);
const vite = await createServer({
  root: WEB,
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: { ignored: () => true } },
  optimizeDeps: { noDiscovery: true },
  appType: 'custom',
  logLevel: 'error',
});

try {
  const { WasmEngine } = await vite.ssrLoadModule('/src/engines/wasm/engine.ts');
  const { parseReceptor, parseLigand, buildGridsReply, gridTypesFor } = await vite.ssrLoadModule('/src/prep/api.ts');

  const lines = ['pdb\tmode\tnative_mode\twasm_aff\tnative_aff\taff_diff\twasm_rmsd1\twasm_rmsd3\tnative_rmsd1\tnative_rmsd3\twasm_wall_s'];
  for (let idx = 0; idx < pdbs.length; idx++) {
    const pdb = pdbs[idx];
    const cdir = path.join(PREP_DIR, 'complexes', pdb);
    const rec = parseReceptor(fs.readFileSync(path.join(cdir, 'rec.pdbqt'), 'utf8'), 'pdbqt');
    const ligPath = path.join(cdir, 'lig.pdbqt');
    const { ligand: lig } = parseLigand({ format: 'pdbqt', text: fs.readFileSync(ligPath, 'utf8'), name: pdb });
    const box = parseBox(path.join(cdir, 'box_pocket.txt'));
    const grids = buildGridsReply(rec, { box, types: gridTypesFor(lig) });

    const eng = new WasmEngine('wasm-st');
    await eng.init(grids.receptor);
    try {
      for (const m of MODES) {
        const t0 = performance.now();
        const res = await eng.dock({
          grids, ligand: lig, box, exhaustiveness: 8, seed: SEED, numModes: 9,
          quickShare: m.quickShare, wideMode: m.wideMode,
        });
        const wallS = (performance.now() - t0) / 1000;
        const rmsds = calcSymRmsds(ligPath, res.poses, lig.atoms);
        const r1 = rmsds[0], r3 = Math.min(...rmsds);
        const nat = nativeTables[m.nativeMode].get(pdb) ?? { aff: Number.NaN, rmsd1: Number.NaN, rmsd3: Number.NaN };
        const wAff = res.poses[0].affinity;
        lines.push([
          pdb, m.mode, m.nativeMode, wAff.toFixed(3),
          Number.isFinite(nat.aff) ? nat.aff.toFixed(1) : 'NA',
          Number.isFinite(nat.aff) ? (wAff - nat.aff).toFixed(3) : 'NA',
          r1.toFixed(3), r3.toFixed(3),
          Number.isFinite(nat.rmsd1) ? nat.rmsd1.toFixed(3) : 'NA',
          Number.isFinite(nat.rmsd3) ? nat.rmsd3.toFixed(3) : 'NA',
          wallS.toFixed(2),
        ].join('\t'));
      }
    } finally {
      eng.dispose();
    }
    console.error(`[${idx + 1}/${pdbs.length}] ${pdb} complete`);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n') + '\n');
  console.log(`Wrote ${OUT} (${lines.length - 1} rows).`);
} finally {
  await vite.close();
}
