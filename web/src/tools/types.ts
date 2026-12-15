export type ReceptorFormat = 'pdb' | 'pdbqt';

export interface Pocket {
  /** 1 = best fpocket score. */
  rank: number;
  /** fpocket pocket score (not a druggability or affinity prediction). */
  score: number;
  /** Centre of the alpha-sphere bounding box, A. */
  center: [number, number, number];
  /** Suggested docking box: alpha-sphere extent + 2*padding per axis, A. */
  size: [number, number, number];
  /** fpocket pocket volume, A^3. */
  volume: number;
  /** Lining residues, "chain:resname+resi". */
  residues: string[];
}

export interface DetectOptions {
  /** Padding added on each side of the pocket extent, A. Default 4. */
  padding?: number;
}

export type LigandFormat = 'smi' | 'sdf' | 'mol2' | 'pdb';
export interface LigandJob { name: string; smiles: string; text: string; format: LigandFormat | 'pdbqt' }
export interface LigandPrep {
  name: string; smiles: string; ok: boolean;
  /** MDL molfile at pH 7.4 with 3D coordinates (when ok); PDBQT text for a PDBQT input. */
  mol?: string;
  /** Distinct low-energy non-aromatic ring puckers (2–4 V2000 SDF blocks) when RDKit multi-pucker sampling finds alternatives. */
  puckers?: string[];
  /** Internal handoff: pH-protonated isomeric SMILES awaiting lazy RDKit ETKDGv3 embedding in tools.worker.ts. */
  phSmiles?: string;
  error?: string;
  atoms: number; hydrogens: number;
  /** Sum of formal charges. */
  charge: number;
  /** 3D coordinates were generated (input had none). */
  gen3d: boolean;
  /** Alternate protonation states found within pH ± 1.0 (when protomer enumeration is enabled or ambiguous). */
  protomers?: { ph: number; charge: number; hydrogens: number; mol: string }[];
}
export interface ReceptorPrep {
  text: string; format: ReceptorFormat; hydrogens: number; added: number;
  /** Residues shifted from standard pH 7.4 states by the PROPKA 3 empirical pKa model. */
  pkaShifted?: { residue: string; state: string; pka: number }[];
}
export interface PrepRequest {
  receptor: { text: string; format: ReceptorFormat };
  ligands: LigandJob[];
  /** Target physiological pH (default 7.4). */
  ph?: number;
  /** Enumerate alternate ligand protomers within ph ± phWindow (default 0 = single dominant state; e.g. 1.0 = pH 6.4..8.4). */
  phWindow?: number;
  /** Maximum distinct low-energy non-aromatic ring puckers kept for 1D SMILES / 2D inputs (default 4; set 1 for single conformer). */
  maxPuckers?: number;
}
export interface PrepResult { receptor: ReceptorPrep; ligands: LigandPrep[] }

/** Comma- or newline-separated "SMILES [name]" entries; unnamed ligands are lig1, lig2, … */
export function parseSmilesList(text: string): { smiles: string; name: string }[] {
  const list = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  return list.map((s, i) => { const [smiles, ...rest] = s.split(/\s+/); return { smiles, name: rest.join(' ') || `lig${i + 1}` }; });
}
