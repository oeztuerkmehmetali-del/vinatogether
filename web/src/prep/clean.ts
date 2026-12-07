/**
 * Structure clean-up before hydrogens (the part of PDBFixer that needs no force field): first model only, the
 * highest-occupancy alternate location per atom, selenomethionine as methionine, no waters and no crystal
 * ligands/cofactors (ions the scorer knows are kept), and a report of chain breaks. It does NOT rebuild missing
 * residues or atoms (that needs PDBFixer/OpenMM, which has no browser build).
 */
import { AA, COFACTORS, IONS, PTMS } from './protonate';

export interface CleanReport { removedHeterogens: string[]; waters: number; altlocs: number; chainBreaks: string[]; models: number; mse: number }

const resKey = (l: string) => l.slice(21, 27); // chain + resSeq + iCode

export function cleanReceptor(pdb: string): { text: string; report: CleanReport } {
  const all = pdb.split('\n');
  const end = all.findIndex((l) => l.startsWith('ENDMDL'));
  const lines = end < 0 ? all : all.slice(0, end);
  const report: CleanReport = { removedHeterogens: [], waters: 0, altlocs: 0, chainBreaks: [], models: all.filter((l) => l.startsWith('ENDMDL')).length, mse: 0 };

  // pass 1: per residue (not per atom, so conformers A/B never mix inside one sidechain), pick highest mean occupancy altloc
  const resAlts = new Map<string, Map<string, { sum: number; n: number }>>();
  for (const l of lines) {
    if (!/^(ATOM|HETATM)/.test(l) || l.length < 27 || l[16] === ' ') continue;
    const rk = resKey(l), alt = l[16], occ = parseFloat(l.slice(54, 60));
    let m = resAlts.get(rk);
    if (!m) { m = new Map(); resAlts.set(rk, m); }
    const e = m.get(alt) ?? { sum: 0, n: 0 };
    e.sum += Number.isNaN(occ) ? 0 : occ;
    e.n += 1;
    m.set(alt, e);
  }
  const bestAlt = new Map<string, string>();
  for (const [rk, m] of resAlts) {
    let pick = '', bestOcc = -1;
    for (const [alt, { sum, n }] of m) {
      const mean = sum / n;
      if (mean > bestOcc) { bestOcc = mean; pick = alt; }
    }
    bestAlt.set(rk, pick);
  }

  const out: string[] = [], het = new Set<string>();
  const lastCA = new Map<string, { num: number; x: number; y: number; z: number }>();
  let atomRecords = 0;
  for (let l of lines) {
    const atom = l.startsWith('ATOM'), hetatm = l.startsWith('HETATM');
    if (!atom && !hetatm) { if (l.startsWith('TER')) out.push(l); continue; }
    if (++atomRecords > 200_000) throw new Error('receptor PDB exceeds 200,000 atoms');
    if (l.length > 16 && l[16] !== ' ') {
      if (bestAlt.get(resKey(l)) !== l[16]) { report.altlocs++; continue; }
      l = l.slice(0, 16) + ' ' + l.slice(17); // clear altloc indicator so downstream reduce/parsers see clean conformer
    }
    const resn = l.slice(17, 20).trim().toUpperCase();
    if (hetatm) {
      if (resn === 'HOH' || resn === 'WAT') { report.waters++; continue; }
      if (resn === 'MSE') { // selenomethionine -> methionine, as PDBFixer does
        const sd = l.slice(12, 16).trim() === 'SE';
        l = 'ATOM  ' + l.slice(6, 17) + 'MET' + l.slice(20);
        if (sd) l = (l.slice(0, 12) + ' SD ' + l.slice(16)).padEnd(76).slice(0, 76) + ' S' + l.slice(78);
        report.mse++;
      } else if (PTMS.has(resn)) {
        // Keep modified backbone residues (PTR, SEP, TPO, CSO, etc.) as ATOM so CA chain-break checks & reduce preserve them
        l = 'ATOM  ' + l.slice(6);
      } else if (!IONS.has(resn) && !COFACTORS.has(resn) && !AA.has(resn)) {
        het.add(resn);
        continue;
      }
    }
    if (l.startsWith('ATOM') && l.slice(12, 16).trim() === 'CA') {
      const chain = l[21], num = parseInt(l.slice(22, 26), 10), x = +l.slice(30, 38), y = +l.slice(38, 46), z = +l.slice(46, 54);
      const p = lastCA.get(chain);
      // CA-CA is 3.8 A in a peptide bond; more than 4.5 A means missing residues (numbering gaps alone are not a break)
      if (p && Math.hypot(x - p.x, y - p.y, z - p.z) > 4.5) report.chainBreaks.push(`${chain}:${p.num}-${num}`);
      lastCA.set(chain, { num, x, y, z });
    }
    out.push(l);
  }
  report.removedHeterogens = [...het];
  out.push('END');
  return { text: out.join('\n'), report };
}
