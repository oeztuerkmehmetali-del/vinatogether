// Prep operations behind the worker protocol (kept free of `self` so node tests can call them directly).
import type { GridSet, Ligand } from '../core/types';
import { XS_NAMES } from './atomTypes';
import { buildGrids, CUTOFF, type GridBox } from './grid';
import { parseLigandPdbqt, parseReceptorPdbqt, type Receptor } from './pdbqt';
import { receptorFromPdb } from './protonate';
import { prepareMolecule, type MolFormat } from './molecule';

export type LigandFormat = MolFormat | 'pdbqt';
export interface LigandInput { format: LigandFormat; text: string; name?: string }
export interface LigandResult {
  ligand: Ligand;
  /** qvina conf-independent num_tors; affinity = e / (1 + 0.05846 * numTors). */
  numTors: number;
  warnings: string[];
}
export interface ReceptorSummary { atoms: number; scoredAtoms: number; min: [number, number, number]; max: [number, number, number] }

/** PDBQT as-is; a PDB is the Prepare (pH 7.4) output, i.e. with hydrogens, typed natively (src/prep/protonate.ts). */
export function parseReceptor(text: string, format?: string): Receptor {
  if (format !== 'pdb') return parseReceptorPdbqt(text);
  const { summary, ...r } = receptorFromPdb(text);
  if (!summary.polarH) throw new Error('receptor PDB has no hydrogens: click "Prepare (pH 7.4)" first');
  return r;
}

export function parseLigand(inp: LigandInput): LigandResult {
  if (inp.format === 'pdbqt') {
    const { ligand, numTors } = parseLigandPdbqt(inp.text, inp.name);
    return { ligand, numTors, warnings: [] };
  }
  const { ligand, numTors, warnings } = prepareMolecule(inp.text, inp.format);
  return { ligand: inp.name ? { ...ligand, name: inp.name } : ligand, numTors, warnings };
}

export function summarizeReceptor(r: Receptor): ReceptorSummary {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < r.xs.length; i++) for (let a = 0; a < 3; a++) {
    min[a] = Math.min(min[a], r.xyz[3 * i + a]); max[a] = Math.max(max[a], r.xyz[3 * i + a]);
  }
  return { atoms: r.xs.length, scoredAtoms: r.xs.reduce((n, t) => n + (t >= 0 ? 1 : 0), 0), min, max };
}

export interface BuildGridsInput { box: GridBox; types?: string[]; spacing?: number }

/** Grid types default to the XS types present in `ligand` when given. */
export function gridTypesFor(ligand: Ligand): string[] {
  return [...new Set(ligand.atoms.map((a) => a.type).filter((t) => t !== 'H'))];
}

/** Scored receptor atoms for exact direct-sum rescoring. `types` index into `typeNames` (= XS_NAMES, the 17 XS types). */
export interface ReceptorAtoms { xyz: Float32Array; types: Uint8Array; typeNames: string[] }

/** Heavy (scored) receptor atoms within the box expanded by CUTOFF; hydrogens are dropped as in buildGrids. */
export function receptorAtomsNear(r: Receptor, box: GridBox): ReceptorAtoms {
  const keep: number[] = [];
  for (let i = 0; i < r.xs.length; i++) {
    if (r.xs[i] < 0) continue;
    let inside = true;
    for (let k = 0; k < 3; k++) if (Math.abs(r.xyz[3 * i + k] - box.center[k]) > box.size[k] / 2 + CUTOFF) inside = false;
    if (inside) keep.push(i);
  }
  const xyz = new Float32Array(3 * keep.length);
  keep.forEach((i, n) => { xyz.set(r.xyz.subarray(3 * i, 3 * i + 3), 3 * n); });
  return { xyz, types: Uint8Array.from(keep, (i) => r.xs[i]), typeNames: [...XS_NAMES] };
}

/** buildGrids reply: the GridSet fields plus `receptor`. */
export type GridsReply = GridSet & { receptor: ReceptorAtoms };

export function buildGridsReply(r: Receptor, p: BuildGridsInput): GridsReply {
  return { ...buildGrids(r, p.box, p.types, p.spacing), receptor: receptorAtomsNear(r, p.box) };
}

let kept: { key: string; rec: Receptor; atoms: ReceptorAtoms; maps: Map<string, Float32Array>; geo?: Pick<GridSet, 'origin' | 'spacing' | 'dims'> } | undefined;

/**
 * buildGridsReply for the ligands of one library: the receptor is parsed once and each atom-type map is built once per receptor and box
 * (a map depends on its own type only), so later ligands pay only for types not seen yet. The reply carries copies: the caller moves them away.
 */
export function prepareGrids(receptor: { text: string; format?: string }, box: GridBox, types: string[], spacing?: number): GridsReply {
  const key = `${receptor.format}\n${spacing ?? 0.375}\n${JSON.stringify(box)}\n${receptor.text}`;
  if (kept?.key !== key) {
    const rec = parseReceptor(receptor.text, receptor.format);
    kept = { key, rec, atoms: receptorAtomsNear(rec, box), maps: new Map() };
  }
  const k = kept, need = types.filter((t) => !k.maps.has(t));
  if (need.length || !k.geo) {
    const { maps, types: _t, ...geo } = buildGrids(k.rec, box, need, spacing);
    need.forEach((t, i) => k.maps.set(t, maps[i]));
    k.geo = geo;
  }
  return {
    ...k.geo,
    types,
    maps: types.map((t) => k.maps.get(t)!.slice()),
    receptor: { xyz: k.atoms.xyz.slice(), types: k.atoms.types.slice(), typeNames: [...k.atoms.typeNames] },
  };
}

export const transferablesOf = (g: GridsReply): ArrayBuffer[] => [...g.maps.map((m) => m.buffer as ArrayBuffer), g.receptor.xyz.buffer as ArrayBuffer, g.receptor.types.buffer as ArrayBuffer];

export { parseReceptorPdbqt, buildGrids };
export type { GridSet };
