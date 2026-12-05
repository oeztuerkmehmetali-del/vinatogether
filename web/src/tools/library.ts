import type { LigandFormat, LigandJob } from './types';

type Fmt = LigandFormat | 'pdbqt';
const ext = (file: string) => file.match(/\.(\w+)$/)?.[1] ?? '';
const base = (file: string) => file.replace(/\.\w+$/, '');
const lines = (t: string) => t.split(/\r?\n/);

/** Splits an ASCII chunk list into jobs named `name.ext` (the panel strips the extension for display). */
function jobs(file: string, format: Fmt, parts: { name: string; text: string }[]): LigandJob[] {
  if (parts.length === 1) return [{ name: file, smiles: '', text: parts[0].text, format }]; // one molecule: the file as it was uploaded
  return parts.map((p) => ({ name: `${p.name}.${ext(file)}`, smiles: '', text: p.text, format }));
}

/** SDF/MOL: records end at a `$$$$` line; the name is the header line. Empty records are skipped. */
function splitSdf(file: string, text: string): LigandJob[] {
  const recs: string[][] = [[]];
  for (const l of lines(text)) { if (l.startsWith('$$$$')) recs.push([]); else recs[recs.length - 1].push(l); }
  const parts = recs.flatMap((r, i) => (r.every((l) => !l.trim()) ? [] : [{ name: r[0].trim() || `${base(file)}_${i + 1}`, text: r.join('\n') }]));
  return jobs(file, 'sdf', parts);
}

/** MOL2: each `@<TRIPOS>MOLECULE` starts a molecule; the name is the line after it. */
function splitMol2(file: string, text: string): LigandJob[] {
  const recs: string[][] = [];
  for (const l of lines(text)) { if (l.startsWith('@<TRIPOS>MOLECULE')) recs.push([]); if (recs.length) recs[recs.length - 1].push(l); }
  if (recs.length <= 1) return [{ name: file, smiles: '', text, format: 'mol2' }]; // 0 or 1 molecule: unchanged (a bad file fails later as before)
  return jobs(file, 'mol2', recs.map((r, i) => ({ name: r[1]?.trim() || `${base(file)}_${i + 1}`, text: r.join('\n') })));
}

/** PDB/PDBQT: several MODEL..ENDMDL blocks are several ligands; one model (or none) is left alone. */
function splitModels(file: string, format: Fmt, text: string): LigandJob[] {
  const ls = lines(text);
  if (ls.filter((l) => l.startsWith('MODEL')).length < 2) return [{ name: file, smiles: '', text, format }];
  const blocks: string[][] = [];
  let cur: string[] | null = null;
  for (const l of ls) {
    if (l.startsWith('MODEL')) cur = [];
    else if (l.startsWith('ENDMDL')) { if (cur) blocks.push(cur); cur = null; } else if (cur) cur.push(l);
  }
  if (cur) blocks.push(cur); // last model without ENDMDL
  const parts = blocks.flatMap((b, i) => (b.some((l) => /^(ATOM|HETATM)/.test(l)) ? [{ name: `${base(file)}_${i + 1}`, text: [...b, 'END'].join('\n') }] : []));
  return jobs(file, format, parts);
}

/**
 * SMILES list: one `SMILES [name]` per line (a SMILES has no space or comma, so either separates it from the name).
 * Blank lines and `#` comments are skipped. A .csv/.tsv header row naming a `smiles` column picks that column (and a
 * `name`/`title`/`id` column for the name); without one, column 1 is the SMILES and column 2 the name.
 * Unnamed entries are `<file>_<n>`.
 */
function splitSmiles(file: string, text: string): LigandJob[] {
  const table = /^(csv|tsv)$/i.test(ext(file));
  const out: LigandJob[] = [];
  let first = true, sc = 0, nc = 1;
  for (const raw of lines(text)) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const head = first; first = false;
    let smiles: string, name: string;
    if (table) {
      const f = l.split(/[,\t;]/).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
      const s = f.findIndex((c) => /^smiles?$/i.test(c));
      if (head && s >= 0) {
        const n = f.findIndex((c) => /^(name|title|id|compound)$/i.test(c));
        sc = s; nc = n >= 0 ? n : s === 0 ? 1 : -1;
        continue;
      }
      smiles = f[sc] ?? ''; name = f[nc] ?? '';
      if (!smiles) continue;
    } else {
      const m = l.match(/^([^\s,;]+)(?:[\s,;]+(.*))?$/)!;
      if (head && /^smiles?$/i.test(m[1])) continue;
      smiles = m[1]; name = (m[2] ?? '').trim().replace(/^"(.*)"$/, '$1');
    }
    out.push({ name: name || `${base(file)}_${out.length + 1}`, smiles, text: smiles, format: 'smi' });
  }
  return out;
}

/** One uploaded ligand file as one job per molecule. A single-molecule file comes back unchanged. */
export function splitLigandFile(file: string, format: Fmt, text: string): LigandJob[] {
  if (format === 'smi') return splitSmiles(file, text);
  if (format === 'sdf') return splitSdf(file, text);
  if (format === 'mol2') return splitMol2(file, text);
  return splitModels(file, format, text);
}
