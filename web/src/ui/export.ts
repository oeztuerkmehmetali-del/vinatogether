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

export function buildResultsCsv(rows: ExportRow[], s: RunSettings | null, corrId = 'N00'): string {
  const lines: string[] = [];
  if (s) {
    lines.push(`# VinaTogether ranked results (${safeLine(s.version, 32)}, exhaustiveness=${s.exhaustiveness}, seed=${s.seed}, pH=7.4)`);
    lines.push(`# Search box center (A): ${s.box.center.map((x) => x.toFixed(2)).join(', ')} | size (A): ${s.box.size.map((x) => x.toFixed(2)).join(', ')}`);
    lines.push('# Note: AutoDock Vina affinities (kcal/mol) are empirical ranking scores, not calibrated thermodynamic free energies.');
  }
  const hasCorr = corrId !== 'N00' && rows.some((r) => r.corrected?.length);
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
    modes.forEach((p, mIdx) => {
      for (let c = 0; c < 3 * n; c++) {
        if (!(p.coords[c] >= -999.9999 && p.coords[c] <= 9999.9999)) return; // V2000 fixed 10.4f column limit
      }
      const xyz64 = Float64Array.from(p.coords);
      const nb = bondsByDistance(ad, xyz64);
      const bonds: Array<[number, number]> = [];
      for (let i = 0; i < n; i++) for (const j of nb[i]) if (i < j) bonds.push([i + 1, j + 1]);
      if (bonds.length > 999) return;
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
