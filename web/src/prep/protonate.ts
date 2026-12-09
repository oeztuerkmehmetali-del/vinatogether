// Protein typing at pH 7.4 after empirical pKa residue shifting (src/prep/propka.ts) + reduce -BUILD H-bond/flip
// optimisation (src/tools/run.ts). Supports ASH/GLH/HIP/HID/HIE/CYM/LYN/TYM states, PTMs, catalytic cofactors, and ions;
// types that PDB(H) like prepare_receptor4.py so buildGrids/prepare accept a raw PDB receptor.
import { adInfo, assignXs, bondsByDistance } from './atomTypes';
import type { Receptor } from './pdbqt';

/** Residue names of ions kept as receptor atoms (also kept by clean-up). */
export const IONS = new Set(['NA', 'CL', 'K', 'MG', 'CA', 'ZN', 'MN', 'FE', 'FE2', 'CU', 'CO', 'NI', 'CD', 'HG', 'BR', 'I', 'IOD']);
/** Common post-translational modifications kept as protein residues (not stripped as crystal ligands). */
export const PTMS = new Set(['PTR', 'SEP', 'TPO', 'CSO', 'PCA', 'KCX', 'MLY', 'ALY', 'LLP']);
/** Common catalytic cofactors kept as receptor context (heme, flavins, nicotinamides, nucleotides, Fe-S clusters). */
export const COFACTORS = new Set(['HEM', 'HEC', 'NAD', 'NAI', 'NAP', 'NDP', 'FAD', 'FMN', 'SAM', 'SAH', 'PLP', 'ATP', 'ADP', 'GTP', 'GDP', 'COA', 'BH4', 'H4B', 'SF4', 'FES']);
/** Standard amino acids plus Amber/CHARMM/PROPKA protonation-state names and caps. */
export const AA = new Set([
  'ALA', 'ARG', 'ASN', 'ASP', 'CYS', 'GLN', 'GLU', 'GLY', 'HIS', 'ILE', 'LEU', 'LYS', 'MET', 'PHE', 'PRO', 'SER', 'THR', 'TRP', 'TYR', 'VAL',
  'HID', 'HIE', 'HIP', 'HSD', 'HSE', 'HSP', 'ASH', 'GLH', 'CYX', 'CYM', 'LYN', 'TYM', 'ACE', 'NME',
]);
const HIS_NAMES = new Set(['HIS', 'HID', 'HIE', 'HIP', 'HSD', 'HSE', 'HSP']);
const POLAR = new Set(['N', 'O', 'S']);
const BY_ELEMENT: Record<string, string> = {
  C: 'C', N: 'N', O: 'OA', S: 'S', Se: 'S', P: 'P', F: 'F', Cl: 'Cl', Br: 'Br', I: 'I',
  Fe: 'Fe', Mg: 'Mg', Mn: 'Mn', Zn: 'Zn', Ca: 'Ca', Cu: 'Cu', Co: 'Co', Ni: 'Ni', Na: 'Na', K: 'K', Cd: 'Cd', Hg: 'Hg',
};
const ION_AD: Record<string, string> = { FE2: 'Fe', IOD: 'I' };

/** PDB element: cols 77-78 when they name an element (case-insensitive, e.g. FE/Fe), else leading letters of atom name. */
export function pdbElement(line: string): string {
  const col = line.slice(76, 78).trim();
  if (/^[A-Za-z]{1,2}$/.test(col)) return col[0].toUpperCase() + col.slice(1).toLowerCase();
  const name = line.slice(12, 16).trim().replace(/\d+/g, '');
  const resn = line.slice(17, 20).trim().toUpperCase();
  if (IONS.has(name) && !AA.has(resn) && !PTMS.has(resn) && !COFACTORS.has(resn)) {
    return Object.hasOwn(ION_AD, name) ? ION_AD[name] : (name[0] + name.slice(1).toLowerCase());
  }
  return name.length > 1 && /[a-z]/.test(name[1]) ? name.slice(0, 2) : name[0];
}

export interface ReceptorSummary { heavy: number; polarH: number; dropped: string[] }

/**
 * Types a PDB with hydrogens (reduce output) as a Vina receptor: keeps standard & PROPKA/Amber/CHARMM residues,
 * PTMs, catalytic cofactors, and known ions; merges H on C away; keeps H on N/O/S as HD; types unprotonated His ND1/NE2 as NA.
 */
export function receptorFromPdb(pdb: string): Receptor & { summary: ReceptorSummary } {
  interface Heavy { resn: string; aname: string; el: string; x: number; y: number; z: number; ad: string }
  const heavy: Heavy[] = [], hyd: [number, number, number][] = [], dropped = new Set<string>(), seen = new Set<string>();
  for (const l of pdb.split('\n')) {
    if (l.startsWith('ENDMDL')) break;
    if (!l.startsWith('ATOM') && !l.startsWith('HETATM')) continue;
    const resn = l.slice(17, 20).trim().toUpperCase();
    const aname = l.slice(12, 16).trim().toUpperCase();
    const key = `${l.slice(21, 27)}:${aname}`;
    if (seen.has(key)) continue; // keep first altloc (cleanReceptor already picks highest-occupancy per residue)
    seen.add(key);
    const x = Number(l.slice(30, 38)), y = Number(l.slice(38, 46)), z = Number(l.slice(46, 54));
    if (![x, y, z].every(Number.isFinite)) throw new Error(`bad coordinates in PDB line: ${l}`);
    if (heavy.length + hyd.length >= 200_000) throw new Error('receptor PDB exceeds 200,000 atoms');
    const el = pdbElement(l);
    if (el === 'H' || el === 'D') { hyd.push([x, y, z]); continue; }
    const ad = IONS.has(resn)
      ? (Object.hasOwn(ION_AD, resn) ? ION_AD[resn] : (resn[0] + resn.slice(1).toLowerCase()))
      : (AA.has(resn) || PTMS.has(resn) || COFACTORS.has(resn)) ? (Object.hasOwn(BY_ELEMENT, el) ? BY_ELEMENT[el] : undefined) : undefined;
    if (!ad) { dropped.add(resn); continue; }
    adInfo(ad); // validates atom type; throws on anything Vina cannot score
    heavy.push({ resn, aname, el, x, y, z, ad });
  }
  if (!heavy.length) throw new Error(`receptor has no protein atoms (dropped: ${[...dropped].join(', ') || 'nothing'})`);

  // O(N) spatial hash (2.0 A cells) to find nearest heavy atom of each H: HD when on N/O/S, else merged
  const CELL = 2.0, inv = 1 / CELL;
  const grid = new Map<string, number[]>();
  const ckey = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  for (let i = 0; i < heavy.length; i++) {
    const a = heavy[i];
    const k = ckey(Math.floor(a.x * inv), Math.floor(a.y * inv), Math.floor(a.z * inv));
    let list = grid.get(k);
    if (!list) { list = []; grid.set(k, list); }
    list.push(i);
  }
  const hasH = new Uint8Array(heavy.length);
  const polarH: [number, number, number][] = [];
  for (const [hx, hy, hz] of hyd) {
    let best = -1, bd = 1.6 ** 2; // O-H 0.96, N-H 1.01, S-H 1.34 A
    const cx = Math.floor(hx * inv), cy = Math.floor(hy * inv), cz = Math.floor(hz * inv);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = grid.get(ckey(cx + dx, cy + dy, cz + dz));
      if (!bucket) continue;
      for (const i of bucket) {
        const b = heavy[i];
        const d = (hx - b.x) ** 2 + (hy - b.y) ** 2 + (hz - b.z) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best >= 0 && POLAR.has(heavy[best].el)) { hasH[best] = 1; polarH.push([hx, hy, hz]); }
  }
  const xyz = new Float64Array(3 * (heavy.length + polarH.length));
  const ad: string[] = [];
  heavy.forEach((a, i) => { xyz.set([a.x, a.y, a.z], 3 * i); ad.push(a.ad); });
  polarH.forEach((h, i) => { xyz.set(h, 3 * (heavy.length + i)); ad.push('HD'); });
  const nb = bondsByDistance(ad, xyz);
  // Neutral deprotonated lysine (LYN NZ -> N_DA), unprotonated imidazole ring nitrogens (ND1/NE2), and low-coordination sp2 cofactor ring nitrogens are NA acceptors
  heavy.forEach((a, i) => {
    if (a.resn === 'LYN' && a.aname === 'NZ') { ad[i] = 'NA'; return; }
    if (hasH[i]) return;
    if (HIS_NAMES.has(a.resn) && (a.aname === 'ND1' || a.aname === 'NE2')) { ad[i] = 'NA'; return; }
    if (COFACTORS.has(a.resn) && a.el === 'N' && nb[i].length > 0 && nb[i].length <= 2 && !nb[i].some((j) => adInfo(ad[j]).metalXs)) ad[i] = 'NA';
  });
  return { xyz, xs: assignXs(ad, nb), ad, summary: { heavy: heavy.length, polarH: polarH.length, dropped: [...dropped] } };
}
