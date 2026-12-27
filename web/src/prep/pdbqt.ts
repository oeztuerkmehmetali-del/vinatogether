// Native .pdbqt parsing for receptor and ligand (fixed-column PDBQT, as parse_pdbqt.cpp).
import type { Ligand, RotatableBond } from '../core/types';
import { adInfo, adIsHydrogen, assignXs, bondsByDistance, XS_NAMES } from './atomTypes';

export interface Receptor {
  /** 3*n Angstrom, double precision as parsed. */
  xyz: Float64Array;
  /** XS index per atom, -1 for hydrogens (never scored). */
  xs: Int8Array;
  ad: string[];
}

export interface ParsedLigand {
  ligand: Ligand;
  /** qvina's conf-independent num_tors (fractional); affinity = e / (1 + 0.05846 * numTors). */
  numTors: number;
  /** Neighbor lists from the bond graph, used for numTors. */
  neighbors: number[][];
}

interface PdbqtAtom { x: number; y: number; z: number; charge: number; ad: string; serial: number }

function parseAtom(line: string): PdbqtAtom {
  const num = (a: number, b: number, what: string) => {
    const v = Number(line.slice(a, b));
    if (!Number.isFinite(v) || line.slice(a, b).trim() === '') throw new Error(`bad ${what} in PDBQT line: ${line}`);
    return v;
  };
  const chargeStr = line.slice(68, 76).trim();
  const charge = chargeStr ? Number(chargeStr) : 0;
  if (!Number.isFinite(charge)) throw new Error(`bad charge in PDBQT line: ${line}`);
  const ad = line.slice(77, 79).trim() || line.trim().split(/\s+/).pop()!;
  adInfo(ad); // validates
  return {
    serial: num(6, 11, 'atom number'), x: num(30, 38, 'x'), y: num(38, 46, 'y'), z: num(46, 54, 'z'),
    charge, ad,
  };
}

/** Lines of the first MODEL only. */
function* atomLines(text: string): Generator<string> {
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('ENDMDL')) return;
    yield line;
  }
}

export function parseReceptorPdbqt(text: string): Receptor {
  const atoms: PdbqtAtom[] = [];
  let hasCharge = false;
  for (const l of atomLines(text)) {
    if (l.startsWith('ATOM') || l.startsWith('HETATM')) {
      if (atoms.length >= 200_000) throw new Error('receptor PDBQT exceeds 200,000 atoms');
      if (Number.isFinite(parseFloat(l.slice(68, 76)))) hasCharge = true;
      atoms.push(parseAtom(l));
    }
  }
  if (!atoms.length) throw new Error('receptor PDBQT has no ATOM records');
  if (!hasCharge) throw new Error('receptor PDBQT lacks partial-charge column (69-76); pass format "pdb" for raw PDB files');
  const xyz = new Float64Array(3 * atoms.length);
  atoms.forEach((a, i) => { xyz[3 * i] = a.x; xyz[3 * i + 1] = a.y; xyz[3 * i + 2] = a.z; });
  const ad = atoms.map((a) => a.ad);
  return { xyz, xs: assignXs(ad, bondsByDistance(ad, xyz)), ad };
}

/** qvina num_tors: 0.5 * sum over heavy atoms of rotatable bonds to heavy atoms with >1 heavy neighbors. */
export function vinaNumTors(ad: string[], neighbors: number[][], bonds: { a: number; b: number }[]): number {
  const heavy = (i: number) => !adIsHydrogen(ad[i]);
  const nHeavy = (i: number) => neighbors[i].filter(heavy).length;
  let t = 0;
  for (const { a, b } of bonds) {
    if (heavy(a) && heavy(b)) {
      if (nHeavy(b) > 1) t += 0.5; // seen from atom a
      if (nHeavy(a) > 1) t += 0.5; // seen from atom b
    }
  }
  return t;
}

export function parseLigandPdbqt(text: string, name = 'ligand'): ParsedLigand {
  const atoms: PdbqtAtom[] = [];
  const seg: number[] = [];                       // segment id per atom (0 = root)
  const segAxis: number[] = [-1];                 // parent axis atom (index) per segment
  const stack: { seg: number; a: number; b: number; start: number }[] = [];
  const bondsOut: { a: number; b: number; start: number; end: number }[] = [];
  const serialToIdx = new Map<number, number>();
  const cur = () => (stack.length ? stack[stack.length - 1].seg : 0);
  for (const l of atomLines(text)) {
    if (l.startsWith('ATOM') || l.startsWith('HETATM')) {
      if (atoms.length >= 2000) throw new Error('ligand PDBQT exceeds 2000 atoms');
      const a = parseAtom(l);
      if (serialToIdx.has(a.serial)) throw new Error(`duplicate atom serial ${a.serial} in ligand PDBQT`);
      serialToIdx.set(a.serial, atoms.length);
      atoms.push(a); seg.push(cur());
    } else if (l.startsWith('BRANCH')) {
      if (bondsOut.length + stack.length >= 128) throw new Error('ligand PDBQT exceeds 128 rotatable bonds');
      const [, a, b] = l.trim().split(/\s+/).map(Number);
      const ai = serialToIdx.get(a);
      if (ai === undefined || seg[ai] !== cur()) throw new Error(`BRANCH references invalid parent atom ${a}`);
      segAxis.push(ai);
      stack.push({ seg: segAxis.length - 1, a, b, start: atoms.length });
    } else if (l.startsWith('ENDBRANCH')) {
      const br = stack.pop();
      if (!br) throw new Error('ENDBRANCH without BRANCH');
      const [, ea, eb] = l.trim().split(/\s+/).map(Number);
      if ((Number.isFinite(ea) && ea !== br.a) || (Number.isFinite(eb) && eb !== br.b)) {
        throw new Error(`ENDBRANCH ${ea} ${eb} does not match BRANCH ${br.a} ${br.b}`);
      }
      const bi = serialToIdx.get(br.b);
      if (bi === undefined || seg[bi] !== br.seg) throw new Error(`BRANCH axis atom ${br.b} not directly inside its branch`);
      bondsOut.push({ a: serialToIdx.get(br.a)!, b: bi, start: br.start, end: atoms.length });
    } else if (l.startsWith('MODEL') && atoms.length) throw new Error('multi-MODEL ligand PDBQT');
  }
  if (stack.length) throw new Error('unterminated BRANCH');
  if (!atoms.length) throw new Error('ligand PDBQT has no ATOM records');

  const ad = atoms.map((a) => a.ad);
  if (!ad.some((t) => !adIsHydrogen(t))) throw new Error('ligand PDBQT has no heavy atoms');
  const xyz = new Float64Array(3 * atoms.length);
  atoms.forEach((a, i) => { xyz[3 * i] = a.x; xyz[3 * i + 1] = a.y; xyz[3 * i + 2] = a.z; });
  // Atom pairs that do not move relative to each other: neither separated by any torsion around whose axis (a, b) neither atom sits
  const movesRelative = (i: number, j: number) =>
    bondsOut.some(({ a, b, start, end }) => i !== a && i !== b && j !== a && j !== b && (i >= start && i < end) !== (j >= start && j < end));
  const fixedPair = (i: number, j: number) => !movesRelative(i, j);
  const neighbors = bondsByDistance(ad, xyz, fixedPair);
  const xs = assignXs(ad, neighbors);

  const rotatableBonds: RotatableBond[] = bondsOut
    .sort((p, q) => p.start - q.start) // parent before child
    .map((b) => ({ a: b.a, b: b.b, moves: Uint32Array.from({ length: b.end - b.start }, (_, k) => b.start + k) }));
  return {
    ligand: {
      name,
      atoms: atoms.map((a, i) => ({ x: a.x, y: a.y, z: a.z, charge: a.charge, ad: a.ad, type: xs[i] < 0 ? 'H' : XS_NAMES[xs[i]] })),
      rotatableBonds,
    },
    numTors: vinaNumTors(ad, neighbors, bondsOut),
    neighbors,
  };
}
