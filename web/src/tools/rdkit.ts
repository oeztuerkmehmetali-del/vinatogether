// Lazy-loaded BSD-3-Clause RDKit ETKDGv3 + MMFF94s ring-pucker conformer generator.
// Loaded on demand ONLY for 1D SMILES / 2D ligand inputs (zero download overhead for 3D SDF/MOL2/PDB users).
// Runs in permissive tools.worker.ts with zero GPL-2.0 imports.
interface RdkitEtkdgInstance {
  _rdkit_embed_puckers(smilesPtr: number, maxPuckers: number, seed: number): number;
  _free(ptr: number): void;
  stringToNewUTF8(str: string): number;
  UTF8ToString(ptr: number): string;
}

let instancePromise: Promise<RdkitEtkdgInstance> | null = null;

async function getRdkit(): Promise<RdkitEtkdgInstance> {
  if (!instancePromise) {
    instancePromise = import('../../tools/build/rdkit_etkdg.js')
      .then((mod) => mod.default())
      .catch((err) => {
        instancePromise = null;
        throw err;
      });
  }
  return instancePromise;
}

/** Verifies an MDL V2000 molblock has finite non-zero 3D coordinates and physical covalent bond lengths (0.5–3.0 A). */
export function hasValid3dMol(mol: string): boolean {
  const L = mol.split(/\r?\n/);
  if (L.length < 5) return false;
  const n = parseInt(L[3]?.slice(0, 3) ?? '', 10) || 0;
  const nb = parseInt(L[3]?.slice(3, 6) ?? '', 10) || 0;
  if (n <= 0 || n > 999 || nb < 0 || nb > 2000 || L.length < 4 + n + nb) return false;
  const pts = L.slice(4, 4 + n).map((l) => [+l.slice(0, 10), +l.slice(10, 20), +l.slice(20, 30)]);
  if (!pts.every((p) => p.every(Number.isFinite))) return false;
  if (n > 1 && nb === 0 && !pts.some((p) => Math.hypot(p[0], p[1], p[2]) > 1e-4)) return false;
  for (let i = 4 + n; i < 4 + n + nb; i++) {
    const a = parseInt(L[i].slice(0, 3), 10) - 1;
    const b = parseInt(L[i].slice(3, 6), 10) - 1;
    if (a < 0 || a >= n || b < 0 || b >= n) return false;
    const d = Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1], pts[a][2] - pts[b][2]);
    if (!Number.isFinite(d) || d <= 0.5 || d >= 3.0) return false;
  }
  return true;
}

/**
 * Embeds a pH-protonated isomeric SMILES via RDKit ETKDGv3 + MMFF94s (fallback UFF),
 * returning 1 conformer for rigid/aromatic ligands or up to `maxPuckers` (default 4)
 * distinct low-energy ring puckers when non-aromatic rings (>= 5 atoms) are present.
 */
export async function embedPuckersRdkit(phSmiles: string, maxPuckers = 4, seed = 20260101): Promise<string[]> {
  const smi = phSmiles.trim().split(/\s+/)[0] ?? '';
  if (!smi) throw new Error('Empty SMILES for RDKit 3D embedding');
  const rk = await getRdkit();
  const ptr = rk.stringToNewUTF8(smi);
  let raw = '';
  try {
    const outPtr = rk._rdkit_embed_puckers(ptr, Math.max(1, Math.min(8, Math.floor(maxPuckers))), seed | 0);
    raw = rk.UTF8ToString(outPtr);
  } finally {
    rk._free(ptr);
  }
  if (!raw || raw.startsWith('ERR:')) {
    throw new Error(raw ? raw.slice(4) : 'RDKit ETKDGv3 3D conformer generation failed');
  }
  const puckers = raw.split('$$$$\n').map((s) => s.trimEnd()).filter((s) => s.length > 0 && hasValid3dMol(s));
  if (!puckers.length) {
    throw new Error('RDKit ETKDGv3 returned no physically valid 3D conformers');
  }
  return puckers;
}
