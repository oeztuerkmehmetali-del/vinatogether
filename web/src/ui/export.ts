// Standard cheminformatics and tabular exports (.csv, .sdf V2000, .pdbqt) for docked results.
import type { Ligand, Pose } from '../core/types';
import { adInfo, bondsByDistance } from '../prep/atomTypes';
import type { RunSettings } from './session';

export interface ExportRow {
  name: string;
  smiles: string;
  ligand: Ligand | null;
  poses: Pose[];
  secs: number | null;
  device: string;
  source: string;
  status: string;
  corrected?: Array<number | null>;
}

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const FORMULA_LEAD_RE = /^(?:\s*[=+\-@|%]|[\t\r\n\v\f])/;

/** RFC 4180 quoting + OWASP CWE-1236 spreadsheet formula neutralization (including leading whitespace, pipes, and multiline cells). */
const csvCell = (v: string | number | null | undefined): string => {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v).replace(/[\r\n\v\f]+/g, ' ');
  const trimmed = s.trim();
  if (FORMULA_LEAD_RE.test(s) && !(NUMERIC_RE.test(trimmed) && Number.isFinite(Number(trimmed)))) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const safeLine = (s: string, max = 80) => s.replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, max);
const safeSdfText = (s: string, max = 80) => safeLine(s, max).replace(/^(?:>+|\$+)/, '_');
const fmtPdbqtCoord = (c: number) => {
  const clamped = Math.max(-999.999, Math.min(9999.999, Number.isFinite(c) ? c : 0));
  return clamped.toFixed(3).padStart(8);
};
const fmtPdbqtCharge = (q: number) => {
  const clamped = Math.max(-9.999, Math.min(99.999, Number.isFinite(q) ? q : 0));
  return clamped.toFixed(3).padStart(6);
};

const XS_TO_AD: Record<string, string> = {
  C_H: 'C', C_P: 'C', N_P: 'N', N_D: 'N', N_A: 'NA', N_DA: 'NA',
  O_P: 'O', O_D: 'O', O_A: 'OA', O_DA: 'OA', S_P: 'S', P_P: 'P',
  F_H: 'F', Cl_H: 'Cl', Br_H: 'Br', I_H: 'I', Met_D: 'Zn', H: 'HD',
};

const normAd = (adOrXs: string): string => {
  if (Object.hasOwn(XS_TO_AD, adOrXs)) return XS_TO_AD[adOrXs];
  try { adInfo(adOrXs); return adOrXs; } catch { return 'C'; }
};

const elemOf = (adOrXs: string): string => {
  const ad = normAd(adOrXs);
  if (ad === 'A') return 'C';
  if (ad === 'OA') return 'O';
  if (ad === 'NA') return 'N';
  if (ad === 'SA') return 'S';
  if (ad === 'HD' || ad === 'HS') return 'H';
  try {
    const info = adInfo(ad);
    return info.metalXs ? ad : info.el;
  } catch {
    return ad.slice(0, 2);
  }
};

export function buildResultsCsv(rows: ExportRow[], s: RunSettings | null, corrId = 'N0'): string {
  const lines: string[] = [];
  if (s) {
    lines.push(`# VinaTogether ranked results (${safeLine(s.version, 32)}, exhaustiveness=${s.exhaustiveness}, seed=${s.seed}, pH=${(s.ph ?? 7.4).toFixed(1)})`);
    lines.push(`# Search box center (A): ${s.box.center.map((x) => x.toFixed(2)).join(', ')} | size (A): ${s.box.size.map((x) => x.toFixed(2)).join(', ')}`);
    lines.push('# Note: AutoDock Vina affinities (kcal/mol) are empirical ranking scores, not calibrated thermodynamic free energies.');
  }
  const hasCorr = corrId !== 'N0' && rows.some((r) => r.corrected?.length);
  const hdr = ['rank', 'ligand', 'best_kcal_mol', ...(hasCorr ? [`best_${corrId}`] : []), 'modes', 'device', 'source', 'search_s', 'status', 'smiles'];
  lines.push(hdr.join(','));
  rows.forEach((r, idx) => {
    const best = r.poses.length ? r.poses[0].affinity.toFixed(2) : '';
    const corr = hasCorr ? (r.corrected?.[0] != null ? r.corrected[0].toFixed(3) : '') : null;
    const cols = [
      idx + 1,
      r.name,
      best,
      ...(hasCorr ? [corr] : []),
      r.poses.length,
      r.device,
      r.source,
      r.secs != null ? r.secs.toFixed(2) : '',
      r.status,
      r.smiles,
    ];
    lines.push(cols.map(csvCell).join(','));
  });
  return lines.join('\n') + '\n';
}

export function buildPosesPdbqt(rows: ExportRow[], allModes = false): string {
  const out: string[] = [];
  let modelNo = 0;
  for (const r of rows) {
    if (!r.ligand || !r.poses.length) continue;
    const lig = r.ligand;
    const modes = allModes ? r.poses : [r.poses[0]];
    const cleanName = safeLine(r.name || lig.name || 'LIG', 64);
    modes.forEach((p, mIdx) => {
      for (let c = 0; c < 3 * lig.atoms.length; c++) {
        if (!Number.isFinite(p.coords[c]) || p.coords[c] < -999.999 || p.coords[c] > 9999.999) return;
      }
      modelNo++;
      out.push(`MODEL ${modelNo}`);
      out.push(`REMARK Name = ${cleanName} (mode ${mIdx + 1})`);
      out.push(`REMARK VINA RESULT:   ${p.affinity.toFixed(3).padStart(7)}   ${p.rmsdLower.toFixed(3).padStart(7)}   ${p.rmsdUpper.toFixed(3).padStart(7)}`);
      if (r.smiles) out.push(`REMARK SMILES = ${safeLine(r.smiles, 240)}`);
      for (let i = 0; i < lig.atoms.length; i++) {
        const a = lig.atoms[i];
        const ad = normAd(a.ad ?? a.type);
        const el = elemOf(ad);
        const serial = String((i % 99999) + 1).padStart(5);
        const aname = `${el}${(i % 99) + 1}`.slice(0, 4).padEnd(4);
        const x = fmtPdbqtCoord(p.coords[3 * i]);
        const y = fmtPdbqtCoord(p.coords[3 * i + 1]);
        const z = fmtPdbqtCoord(p.coords[3 * i + 2]);
        const q = fmtPdbqtCharge(a.charge);
        const safeAd = (ad.replace(/[^A-Za-z]/g, '').slice(0, 2) || 'C').padEnd(2);
        out.push(`HETATM${serial} ${aname} LIG A   1    ${x}${y}${z}  1.00  0.00    ${q} ${safeAd}`);
      }
      out.push('ENDMDL');
    });
  }
  return out.join('\n') + (out.length ? '\n' : '');
}

export function buildPosesSdf(rows: ExportRow[], allModes = false): string {
  const blocks: string[] = [];
  for (const r of rows) {
    if (!r.ligand || !r.poses.length) continue;
    const lig = r.ligand;
    const n = lig.atoms.length;
    if (n > 999) continue; // V2000 fixed 3-digit atom count limit; use PDBQT for >999 atoms
    const ad = lig.atoms.map((a) => normAd(a.ad ?? a.type));
    const modes = allModes ? r.poses : [r.poses[0]];
    const cleanName = safeSdfText(r.name || lig.name || 'ligand', 80);
    // Compute invariant covalent bonds once from input geometry (respecting torsion tree) so folded poses never create spurious bonds or vary topology across states
    const hasRef = n <= 1 || lig.atoms.some((a) => a.x !== lig.atoms[0].x || a.y !== lig.atoms[0].y || a.z !== lig.atoms[0].z);
    const refXyz = hasRef
      ? Float64Array.from(lig.atoms.flatMap((a) => [a.x, a.y, a.z]))
      : Float64Array.from(r.poses[0].coords);
    const rbSets = lig.rotatableBonds.map((rb) => ({ a: rb.a, b: rb.b, moved: new Set(rb.moves) }));
    const fixedPair = rbSets.length
      ? (i: number, j: number) => !rbSets.some(({ a, b, moved }) => i !== a && i !== b && j !== a && j !== b && moved.has(i) !== moved.has(j))
      : undefined;
    const nb = bondsByDistance(ad, refXyz, fixedPair);
    const bonds: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) for (const j of nb[i]) if (i < j) bonds.push([i + 1, j + 1]);
    if (bonds.length > 999) continue;
    modes.forEach((p, mIdx) => {
      for (let c = 0; c < 3 * n; c++) {
        if (!(p.coords[c] >= -999.9999 && p.coords[c] <= 9999.9999)) return; // V2000 fixed 10.4f column limit
      }
      const lines: string[] = [
        modes.length > 1 ? `${cleanName}_mode${mIdx + 1}` : cleanName,
        '  VinaTogether 3D docked pose',
        '',
        `${String(n).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`,
      ];
      for (let i = 0; i < n; i++) {
        const x = p.coords[3 * i].toFixed(4).padStart(10);
        const y = p.coords[3 * i + 1].toFixed(4).padStart(10);
        const z = p.coords[3 * i + 2].toFixed(4).padStart(10);
        const el = elemOf(ad[i]).padEnd(3);
        lines.push(`${x}${y}${z} ${el} 0  0  0  0  0  0  0  0  0  0  0  0`);
      }
      for (const [u, v] of bonds) {
        lines.push(`${String(u).padStart(3)}${String(v).padStart(3)}  1  0  0  0  0`);
      }
      lines.push('M  END');
      lines.push('> <Vina_affinity_kcal_mol>', p.affinity.toFixed(3), '');
      lines.push('> <Mode>', String(mIdx + 1), '');
      lines.push('> <RMSD_lower_A>', p.rmsdLower.toFixed(3), '');
      lines.push('> <RMSD_upper_A>', p.rmsdUpper.toFixed(3), '');
      if (r.smiles) lines.push('> <SMILES>', safeSdfText(r.smiles, 1024), '');
      lines.push('$$$$');
      blocks.push(lines.join('\n'));
    });
  }
  return blocks.join('\n') + (blocks.length ? '\n' : '');
}

const RESERVED_PYMOL = new Set(['receptor', 'pocket', 'all', 'enabled', 'none', 'organic', 'inorganic', 'polymer', 'solvent', 'visible']);
const PDB_RECORD_RE = /^(?:ATOM  |HETATM|TER(?:\s|$)|CONECT|HELIX |SHEET |SSBOND|CRYST1|MODEL |ENDMDL|END(?:\s|$))/;
const EMBED_GUARD_RE = /^\s*embed\b/i;

function pymolObjectName(rawName: string, affinity: number, used: Set<string>): string {
  let base = rawName.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 48);
  if (!base || !/^[A-Za-z0-9]/.test(base)) base = `lig_${base || 'mol'}`;
  if (RESERVED_PYMOL.has(base.toLowerCase())) base = `lig_${base}`;
  const aff = Number.isFinite(affinity) ? affinity.toFixed(2) : '0.00';
  const root = `${base}_${aff}`;
  let name = root;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${root}_${n}`;
  used.add(name.toLowerCase());
  return name;
}

function sanitizeReceptorPdb(text: string): string {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[\x00-\x1f\x7f]+/g, '');
    if (!PDB_RECORD_RE.test(line) || EMBED_GUARD_RE.test(line)) continue;
    if ((line.startsWith('ATOM  ') || line.startsWith('HETATM')) && line.length >= 77) {
      // Normalize AutoDock4 PDBQT atom types (A, NA, OA, SA, HD) in cols 77-79 into standard PDB element symbols (cols 77-78)
      const tail = line.slice(76, 79).trim();
      const el = tail ? elemOf(tail).toUpperCase().slice(0, 2).padStart(2) : '  ';
      out.push(`${line.slice(0, 54).padEnd(54)}${line.slice(54, 66).padEnd(12)}          ${el}`);
    } else {
      out.push(line.slice(0, 80));
    }
  }
  if (out.length && !/^END(?:\s|$)/.test(out[out.length - 1])) out.push('END');
  return out.join('\n');
}

function buildLigandPdbFallback(r: ExportRow): string {
  if (!r.ligand || !r.poses.length) return '';
  const lig = r.ligand;
  const out: string[] = [];
  r.poses.forEach((p, mIdx) => {
    for (let c = 0; c < 3 * lig.atoms.length; c++) {
      if (!Number.isFinite(p.coords[c]) || p.coords[c] < -999.999 || p.coords[c] > 9999.999) return;
    }
    out.push(`MODEL ${String(mIdx + 1).padStart(8)}`);
    for (let i = 0; i < lig.atoms.length; i++) {
      const a = lig.atoms[i];
      const el = elemOf(normAd(a.ad ?? a.type));
      const serial = String((i % 99999) + 1).padStart(5);
      const aname = `${el}${(i % 99) + 1}`.slice(0, 4).padEnd(4);
      const x = fmtPdbqtCoord(p.coords[3 * i]);
      const y = fmtPdbqtCoord(p.coords[3 * i + 1]);
      const z = fmtPdbqtCoord(p.coords[3 * i + 2]);
      out.push(`HETATM${serial} ${aname} LIG A   1    ${x}${y}${z}  1.00  0.00          ${el.toUpperCase().slice(0, 2).padStart(2)}`);
    }
    out.push('ENDMDL');
  });
  return out.join('\n');
}

/**
 * Self-contained PyMOL safe embedded session (.p1m): loads the receptor and every docked ligand as a named
 * multi-state object `<ligand_name>_<affinity>` using PyMOL's native non-Python `embed` / `load_embedded` syntax.
 */
export function buildPymolSession(
  receptor: { name: string; text: string; format: string } | null,
  rows: ExportRow[],
  s: RunSettings | null = null,
): string {
  const lines: string[] = [
    '# VinaTogether PyMOL session (.p1m) — open directly in PyMOL (File -> Open... or: pymol <file>.p1m)',
  ];
  if (s) {
    lines.push(`# Settings: ${safeLine(s.version, 32)}, exhaustiveness=${s.exhaustiveness}, seed=${s.seed}, pH=${(s.ph ?? 7.4).toFixed(1)}`);
    lines.push(`# Search box center (A): ${s.box.center.map((x) => x.toFixed(2)).join(', ')} | size (A): ${s.box.size.map((x) => x.toFixed(2)).join(', ')}`);
  }
  lines.push('');

  const recPdb = receptor?.text ? sanitizeReceptorPdb(receptor.text) : '';
  const hasRec = recPdb.length > 0;
  if (hasRec) {
    lines.push('embed receptor, pdb', recPdb, 'embed end', 'load_embedded receptor', '');
  }

  const used = new Set<string>(['receptor', 'pocket']);
  const objNames: string[] = [];
  for (const r of rows) {
    if (!r.ligand || !r.poses.length) continue;
    const obj = pymolObjectName(r.name || r.ligand.name || 'ligand', r.poses[0].affinity, used);
    let fmt: 'sdf' | 'pdb' = 'sdf';
    let payload = buildPosesSdf([r], true).trimEnd();
    if (!payload) {
      fmt = 'pdb';
      payload = buildLigandPdbFallback(r).trimEnd();
    }
    if (!payload) continue;
    const safePayload = payload.split('\n').filter((l) => !EMBED_GUARD_RE.test(l)).join('\n');
    lines.push(`embed ${obj}, ${fmt}`, safePayload, 'embed end', `load_embedded ${obj}, ${obj}, discrete=0, multiplex=0`, '');
    objNames.push(obj);
  }

  lines.push('bg_color white', 'set valence, on', 'set cartoon_fancy_helices, on', 'set ray_opaque_background, off');
  if (hasRec) {
    lines.push(
      'hide everything, receptor',
      'show cartoon, receptor',
      'color gray80, receptor',
      'show sticks, organic and receptor',
      'show spheres, inorganic and receptor',
      'set sphere_scale, 0.35, inorganic and receptor',
    );
  }
  if (objNames.length) {
    const first = objNames[0];
    lines.push(
      hasRec ? 'show sticks, not receptor' : 'show sticks, all',
      hasRec ? 'util.cbac not receptor' : 'util.cbac all',
    );
    if (objNames.length > 5) {
      lines.push('disable all');
      if (hasRec) lines.push('enable receptor');
      lines.push(`enable ${first}`);
    }
    if (hasRec) {
      lines.push(`select pocket, byres (receptor within 5 of (model ${first}))`, 'show lines, pocket', 'deselect');
    }
    lines.push(`zoom (model ${first}), 8`);
  } else if (hasRec) {
    lines.push('zoom receptor');
  }
  return lines.join('\n') + '\n';
}
