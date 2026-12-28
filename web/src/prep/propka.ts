/**
 * Pure-TypeScript empirical receptor pKa predictor implementing the published PROPKA 3.1/3.5 physics model
 * (Olsson et al., J. Chem. Theory Comput. 2011, 7, 525-537; Søndergaard et al., JCTC 2011, 7, 2284-2295).
 *
 * Computes per-residue microenvironment pKa shifts from 3D coordinates:
 *   1. Radial-volume desolvation (Bondi VdW volumes, r^-4 radial kernel, buried-atom surface scaling)
 *   2. Backbone NH/CO and sidechain hydrogen-bond shifts (PROPKA 3 distance cutoffs & exception weights)
 *   3. Pairwise buried Coulomb interactions (burial-weighted dielectric 30..160) with iterative dyad coupling
 *   4. Catalytic metal ion electrostatic shifts (Zn2+, Mg2+, Ca2+, Mn2+, Fe2+/3+, Cu2+)
 *
 * Also provides `applyPkaStates()` to apply shifted protonation states (ASP->ASH, GLU->GLH, HIS->HIP,
 * CYS->CYM, LYS->LYN, TYR->TYM) onto a reduce-protonated PDB with geometrically placed/removed polar H.
 */

export interface PkaResidue {
  chain: string;
  resSeq: number;
  iCode: string;
  resName: string;
  modelPka: number;
  pka: number;
  buried: number; // 0 (exposed) .. 1 (fully buried)
  dpkaDesolv: number;
  dpkaHb: number;
  dpkaCoulomb: number;
  state: string; // standard name or shifted: ASH, GLH, HIP, CYM, LYN, TYM
  shifted: boolean;
}

export interface PkaReport {
  ph: number;
  residues: PkaResidue[];
  shifted: PkaResidue[];
}

// Published PROPKA 3.5.1 model pKa values and formal charges of the ionized state
const MODEL_PKA: Record<string, number> = {
  ASP: 3.80, GLU: 4.50, HIS: 6.50, CYS: 9.00, TYR: 10.00, LYS: 10.50, ARG: 12.50,
};
const ION_CHARGE: Record<string, number> = {
  ASP: -1, GLU: -1, CYS: -1, TYR: -1, HIS: 1, LYS: 1, ARG: 1,
};
const METAL_CHARGE: Record<string, number> = {
  ZN: 2, MG: 2, CA: 2, MN: 2, FE: 3, FE2: 2, CU: 2, CO: 2, NI: 2, CD: 2, HG: 2,
};
// Bondi relative Van der Waals volumes (Table 1, Olsson et al., JCTC 2011, 7, 525-537)
const VDW_VOL: Record<string, number> = {
  C: 1.40, C4: 2.64, N: 1.06, O: 1.00, S: 1.66, F: 0.90, Cl: 1.53, P: 1.66,
};

// Published PROPKA 3 desolvation & Coulomb parameters (Olsson et al. & Søndergaard et al., JCTC 2011)
const DESOLV_PREFACTOR = -14.0;
const DESOLV_SURF_SCALE = 0.15;
const DESOLV_CUTOFF_SQ = 20.0 * 20.0;
const BURIED_CUTOFF_SQ = 15.0 * 15.0;
const MIN_DIST_4TH = 57.19140625; // 2.75^4
const N_MIN = 280;
const N_MAX = 560;
const COUL_C1 = 4.0;
const COUL_C2 = 10.0;
const DIEL_BURIED = 30.0;
const PKA_SCALE = 244.12;

interface HeavyAtom {
  chain: string;
  resSeq: number;
  iCode: string;
  resKey: string;
  resName: string;
  name: string;
  el: string;
  x: number;
  y: number;
  z: number;
  vol: number;
}

interface TitratableGroup {
  resKey: string;
  chain: string;
  resSeq: number;
  iCode: string;
  resName: string; // normalized: ASP, GLU, HIS, CYS, TYR, LYS, ARG, N+, C-
  kind: 'COO' | 'HIS' | 'CYS' | 'TYR' | 'LYS' | 'ARG' | 'N+' | 'C-';
  charge: number;
  modelPka: number;
  // Center atom (CG/CD/CG/SG/OH/NZ/CZ) for desolvation & Coulomb
  cx: number; cy: number; cz: number;
  // Interacting polar atoms (e.g. OD1/OD2 for ASP, ND1/NE2 for HIS)
  sites: { name: string; x: number; y: number; z: number }[];
  numVol: number;
  buried: number;
  dpkaDesolv: number;
  dpkaHb: number;
  dpkaCoulomb: number;
  pka: number;
  terminal?: boolean;
}

interface PolarPartner {
  resKey: string;
  kind: 'ROH' | 'AMD_NH' | 'AMD_CO' | 'TRP' | 'BB_NH' | 'BB_CO';
  x: number; y: number; z: number;
  // Optional donor heavy-atom reference for angular check (e.g. C for BB_CO, CA/C for BB_NH)
  ax?: number; ay?: number; az?: number;
}

const RES_NORM: Record<string, string> = {
  ASH: 'ASP', GLH: 'GLU', HID: 'HIS', HIE: 'HIS', HIP: 'HIS', HSD: 'HIS', HSE: 'HIS', HSP: 'HIS',
  CYX: 'CYS', CYM: 'CYS', LYN: 'LYS', TYM: 'TYR',
};

const IGNORE_HET = new Set(['HOH', 'WAT', 'SO4', 'PO4', 'PEG', 'EPE', 'TRS', 'EDO', 'GOL', 'DMS', 'MPD', 'ACT', 'FMT']);
const AROM_RES = new Set(['PHE', 'TYR', 'TYM', 'TRP', 'HIS', 'HID', 'HIE', 'HIP', 'HSD', 'HSE', 'HSP']);

function isSp2Carbon(res: string, name: string): boolean {
  if (name === 'C') return true;
  if (name === 'CG' && (res === 'ASP' || res === 'ASH' || res === 'ASN' || AROM_RES.has(res))) return true;
  if (name === 'CD' && (res === 'GLU' || res === 'GLH' || res === 'GLN')) return true;
  if (name === 'CZ' && res === 'ARG') return true;
  return AROM_RES.has(res) && name !== 'CA' && name !== 'CB';
}

function parseElement(line: string): string {
  const c = line.slice(76, 78).trim();
  if (/^[A-Za-z]{1,2}$/.test(c)) return c[0].toUpperCase() + c.slice(1).toLowerCase();
  const n = line.slice(12, 16).trim().replace(/\d+/g, '');
  return n ? n[0].toUpperCase() + (n.length > 1 && /[a-z]/.test(n[1]) ? n[1] : '') : 'C';
}

function sqDist(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const dx = ax - bx, dy = ay - by, dz = az - bz;
  return dx * dx + dy * dy + dz * dz;
}

function ramp(d: number, c1: number, c2: number): number {
  if (d <= c1) return 1.0;
  if (d >= c2) return 0.0;
  return (c2 - d) / (c2 - c1);
}

function pairWeight(n1: number, n2: number): number {
  return Math.max(0, Math.min(1, (n1 + n2 - 2 * N_MIN) / (2 * (N_MAX - N_MIN))));
}

function coulombShift(d: number, w: number): number {
  if (w <= 0) return 0;
  const dist = Math.max(d, COUL_C1);
  const scale = ramp(dist, COUL_C1, COUL_C2);
  // Olsson et al. (2011) Eq. 8: buried Coulomb scales linearly with pair burial weight w (zero for solvent-exposed pairs)
  return w * (PKA_SCALE / (DIEL_BURIED * dist)) * scale;
}

/** Predict microenvironment pKa values and shifted protonation states for all titratable protein residues. */
export function predictReceptorPka(pdb: string, ph = 7.4): PkaReport {
  const atoms: HeavyAtom[] = [];
  const metals: { resKey: string; resName: string; charge: number; x: number; y: number; z: number }[] = [];
  const resMap = new Map<string, { resKey: string; chain: string; resSeq: number; iCode: string; resName: string; atoms: Map<string, HeavyAtom> }>();
  const seen = new Set<string>();

  for (const l of pdb.split('\n')) {
    if (l.startsWith('ENDMDL')) break;
    if (!l.startsWith('ATOM') && !l.startsWith('HETATM')) continue;
    if (atoms.length + metals.length >= 200_000) throw new Error('receptor PDB exceeds 200,000 atoms');
    const rawRes = l.slice(17, 20).trim().toUpperCase();
    if (IGNORE_HET.has(rawRes)) continue;
    const name = l.slice(12, 16).trim().toUpperCase();
    const chain = l[21] || ' ';
    const resSeq = parseInt(l.slice(22, 26), 10) || 0;
    const iCode = l[26] || ' ';
    const resKey = `${chain}:${resSeq}${iCode.trim()}`;
    const atomKey = `${resKey}:${name}`;
    if (seen.has(atomKey)) continue;
    seen.add(atomKey);
    const el = parseElement(l);
    if (el === 'H' || el === 'D') continue;
    const x = Number(l.slice(30, 38)), y = Number(l.slice(38, 46)), z = Number(l.slice(46, 54));
    if (![x, y, z].every(Number.isFinite)) continue;

    const metalKey = METAL_CHARGE[rawRes] !== undefined
      ? rawRes
      : (l.startsWith('HETATM') && METAL_CHARGE[el.toUpperCase()] !== undefined ? el.toUpperCase() : null);
    if (metalKey !== null) {
      metals.push({ resKey, resName: rawRes, charge: METAL_CHARGE[metalKey], x, y, z });
    }
    const vol = el === 'C' ? (isSp2Carbon(rawRes, name) ? VDW_VOL.C : VDW_VOL.C4) : (VDW_VOL[el] ?? 1.0);
    const ha: HeavyAtom = { chain, resSeq, iCode, resKey, resName: rawRes, name, el, x, y, z, vol };
    atoms.push(ha);

    let r = resMap.get(resKey);
    if (!r) { r = { resKey, chain, resSeq, iCode, resName: rawRes, atoms: new Map() }; resMap.set(resKey, r); }
    r.atoms.set(name, ha);
  }

  // Detect disulfide bonds (CYS SG-SG < 2.5 A) so oxidized CYX cysteines are not titrated
  const cysSG: HeavyAtom[] = [];
  for (const r of resMap.values()) {
    const nr = RES_NORM[r.resName] ?? r.resName;
    if (nr === 'CYS') { const sg = r.atoms.get('SG'); if (sg) cysSG.push(sg); }
  }
  const disulfide = new Set<string>();
  for (let i = 0; i < cysSG.length; i++) {
    for (let j = i + 1; j < cysSG.length; j++) {
      if (sqDist(cysSG[i].x, cysSG[i].y, cysSG[i].z, cysSG[j].x, cysSG[j].y, cysSG[j].z) < 2.5 * 2.5) {
        disulfide.add(cysSG[i].resKey);
        disulfide.add(cysSG[j].resKey);
      }
    }
  }

  // Build titratable groups (including chain N-/C-termini as electrostatic/H-bond coupling partners) and neutral polar H-bond partners
  const groups: TitratableGroup[] = [];
  const partners: PolarPartner[] = [];
  const chainFirst = new Map<string, { resKey: string; chain: string; resSeq: number; iCode: string; atoms: Map<string, HeavyAtom> }>();
  const chainLast = new Map<string, { resKey: string; chain: string; resSeq: number; iCode: string; atoms: Map<string, HeavyAtom> }>();

  // First pass: record chain N-/C-termini so N-terminal N+ is never double-counted as a backbone peptide BB_NH
  for (const r of resMap.values()) {
    if (r.atoms.has('CA') && r.atoms.has('N') && r.atoms.has('C')) {
      if (!chainFirst.has(r.chain)) chainFirst.set(r.chain, r);
      chainLast.set(r.chain, r);
    }
  }
  const nTermKeys = new Set([...chainFirst.values()].map((r) => r.resKey));

  for (const r of resMap.values()) {
    const nr = RES_NORM[r.resName] ?? r.resName;
    // Backbone NH and CO partners (exclude N-terminal amine from peptide BB_NH to avoid double-counting with N+ group)
    const bbN = r.atoms.get('N'), bbO = r.atoms.get('O'), bbC = r.atoms.get('C');
    if (bbN && nr !== 'PRO' && !nTermKeys.has(r.resKey)) partners.push({ resKey: r.resKey, kind: 'BB_NH', x: bbN.x, y: bbN.y, z: bbN.z });
    if (bbO) partners.push({ resKey: r.resKey, kind: 'BB_CO', x: bbO.x, y: bbO.y, z: bbO.z, ax: bbC?.x, ay: bbC?.y, az: bbC?.z });

    // Non-titratable sidechain polar partners
    if (nr === 'SER') { const o = r.atoms.get('OG'); if (o) partners.push({ resKey: r.resKey, kind: 'ROH', x: o.x, y: o.y, z: o.z }); }
    else if (nr === 'THR') { const o = r.atoms.get('OG1'); if (o) partners.push({ resKey: r.resKey, kind: 'ROH', x: o.x, y: o.y, z: o.z }); }
    else if (nr === 'ASN') {
      const n = r.atoms.get('ND2'), o = r.atoms.get('OD1');
      if (n) partners.push({ resKey: r.resKey, kind: 'AMD_NH', x: n.x, y: n.y, z: n.z });
      if (o) partners.push({ resKey: r.resKey, kind: 'AMD_CO', x: o.x, y: o.y, z: o.z });
    } else if (nr === 'GLN') {
      const n = r.atoms.get('NE2'), o = r.atoms.get('OE1');
      if (n) partners.push({ resKey: r.resKey, kind: 'AMD_NH', x: n.x, y: n.y, z: n.z });
      if (o) partners.push({ resKey: r.resKey, kind: 'AMD_CO', x: o.x, y: o.y, z: o.z });
    } else if (nr === 'TRP') {
      const n = r.atoms.get('NE1'); if (n) partners.push({ resKey: r.resKey, kind: 'TRP', x: n.x, y: n.y, z: n.z });
    }

    // Titratable sidechains
    if (nr === 'ASP') {
      const cg = r.atoms.get('CG'), od1 = r.atoms.get('OD1'), od2 = r.atoms.get('OD2');
      if (cg && od1 && od2) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'ASP', kind: 'COO',
        charge: ION_CHARGE.ASP, modelPka: MODEL_PKA.ASP, cx: cg.x, cy: cg.y, cz: cg.z,
        sites: [{ name: 'OD1', x: od1.x, y: od1.y, z: od1.z }, { name: 'OD2', x: od2.x, y: od2.y, z: od2.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.ASP,
      });
    } else if (nr === 'GLU') {
      const cd = r.atoms.get('CD'), oe1 = r.atoms.get('OE1'), oe2 = r.atoms.get('OE2');
      if (cd && oe1 && oe2) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'GLU', kind: 'COO',
        charge: ION_CHARGE.GLU, modelPka: MODEL_PKA.GLU, cx: cd.x, cy: cd.y, cz: cd.z,
        sites: [{ name: 'OE1', x: oe1.x, y: oe1.y, z: oe1.z }, { name: 'OE2', x: oe2.x, y: oe2.y, z: oe2.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.GLU,
      });
    } else if (nr === 'HIS') {
      const cg = r.atoms.get('CG'), nd1 = r.atoms.get('ND1'), ne2 = r.atoms.get('NE2');
      if (cg && nd1 && ne2) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'HIS', kind: 'HIS',
        charge: ION_CHARGE.HIS, modelPka: MODEL_PKA.HIS,
        cx: cg.x, cy: cg.y, cz: cg.z, // histidine imidazole group center at CG (Olsson et al., JCTC 2011)
        sites: [{ name: 'ND1', x: nd1.x, y: nd1.y, z: nd1.z }, { name: 'NE2', x: ne2.x, y: ne2.y, z: ne2.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.HIS,
      });
    } else if (nr === 'CYS' && !disulfide.has(r.resKey)) {
      const sg = r.atoms.get('SG');
      if (sg) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'CYS', kind: 'CYS',
        charge: ION_CHARGE.CYS, modelPka: MODEL_PKA.CYS, cx: sg.x, cy: sg.y, cz: sg.z,
        sites: [{ name: 'SG', x: sg.x, y: sg.y, z: sg.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.CYS,
      });
    } else if (nr === 'TYR') {
      const oh = r.atoms.get('OH');
      if (oh) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'TYR', kind: 'TYR',
        charge: ION_CHARGE.TYR, modelPka: MODEL_PKA.TYR, cx: oh.x, cy: oh.y, cz: oh.z,
        sites: [{ name: 'OH', x: oh.x, y: oh.y, z: oh.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.TYR,
      });
    } else if (nr === 'LYS') {
      const nz = r.atoms.get('NZ');
      if (nz) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'LYS', kind: 'LYS',
        charge: ION_CHARGE.LYS, modelPka: MODEL_PKA.LYS, cx: nz.x, cy: nz.y, cz: nz.z,
        sites: [{ name: 'NZ', x: nz.x, y: nz.y, z: nz.z }],
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.LYS,
      });
    } else if (nr === 'ARG') {
      const cz = r.atoms.get('CZ'), nh1 = r.atoms.get('NH1'), nh2 = r.atoms.get('NH2'), ne = r.atoms.get('NE');
      const sites = [nh1, nh2, ne].filter((x): x is HeavyAtom => !!x).map((a) => ({ name: a.name, x: a.x, y: a.y, z: a.z }));
      if (cz && sites.length) groups.push({
        resKey: r.resKey, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'ARG', kind: 'ARG',
        charge: ION_CHARGE.ARG, modelPka: MODEL_PKA.ARG, cx: cz.x, cy: cz.y, cz: cz.z, sites,
        numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: MODEL_PKA.ARG,
      });
    }
  }

  // Add polypeptide N-termini (model pKa 8.0) and C-termini (model pKa 3.2) as coupling partners
  for (const r of chainFirst.values()) {
    const n = r.atoms.get('N');
    if (n) groups.push({
      resKey: `${r.resKey}:N+`, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'N+', kind: 'N+',
      charge: 1, modelPka: 8.0, cx: n.x, cy: n.y, cz: n.z, sites: [{ name: 'N', x: n.x, y: n.y, z: n.z }],
      numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: 8.0, terminal: true,
    });
  }
  for (const r of chainLast.values()) {
    const c = r.atoms.get('C'), o = r.atoms.get('O'), oxt = r.atoms.get('OXT');
    if (c && o && oxt) groups.push({
      resKey: `${r.resKey}:C-`, chain: r.chain, resSeq: r.resSeq, iCode: r.iCode, resName: 'C-', kind: 'C-',
      charge: -1, modelPka: 3.2, cx: c.x, cy: c.y, cz: c.z,
      sites: [{ name: 'O', x: o.x, y: o.y, z: o.z }, { name: 'OXT', x: oxt.x, y: oxt.y, z: oxt.z }],
      numVol: 0, buried: 0, dpkaDesolv: 0, dpkaHb: 0, dpkaCoulomb: 0, pka: 3.2, terminal: true,
    });
  }

  // 1. Radial volume desolvation unified across all titratable groups (Olsson et al., JCTC 2011)
  for (const g of groups) {
    let vol = 0, numVol = 0;
    const baseKey = g.terminal ? g.resKey.slice(0, g.resKey.lastIndexOf(':')) : g.resKey;
    for (const a of atoms) {
      if (a.resKey === baseKey) continue;
      const d2 = sqDist(g.cx, g.cy, g.cz, a.x, a.y, a.z);
      if (d2 < DESOLV_CUTOFF_SQ) {
        vol += a.vol / Math.max(MIN_DIST_4TH, d2 * d2);
        if (d2 < BURIED_CUTOFF_SQ) numVol++;
      }
    }
    const buried = Math.max(0, Math.min(1, (numVol - N_MIN) / (N_MAX - N_MIN)));
    const scaleFactor = 1.0 - (1.0 - DESOLV_SURF_SCALE) * (1.0 - buried);
    g.numVol = numVol;
    g.buried = buried;
    g.dpkaDesolv = g.charge * DESOLV_PREFACTOR * vol * scaleFactor;
  }

  // 2. Backbone & neutral-sidechain H-bond shifts (PROPKA 3.5.1 heavy-atom effective cutoffs: H-bond + 1.0 A for heavy-heavy)
  const closestSite = (g: TitratableGroup, x: number, y: number, z: number) => {
    let m = Infinity;
    let best = g.sites[0];
    for (const s of g.sites) {
      const d = Math.hypot(s.x - x, s.y - y, s.z - z);
      if (d < m) { m = d; best = s; }
    }
    return { d: m, site: best };
  };
  const minSiteDist = (g: TitratableGroup, x: number, y: number, z: number) => closestSite(g, x, y, z).d;
  const minGroupDist = (a: TitratableGroup, b: TitratableGroup) => {
    let m = Infinity;
    for (const sa of a.sites) for (const sb of b.sites) {
      const d = Math.hypot(sa.x - sb.x, sa.y - sb.y, sa.z - sb.z);
      if (d < m) m = d;
    }
    return m;
  };

  for (const g of groups) {
    let hb = 0;
    for (const p of partners) {
      if (p.resKey === g.resKey) continue;
      const { d, site } = closestSite(g, p.x, p.y, p.z);
      if (d > 4.6) continue;
      if (p.kind === 'BB_NH') {
        // Effective heavy-atom N..O/S cutoff incorporating average N-H..O angular attenuation
        if (g.kind === 'COO') hb += -0.85 * ramp(d, 2.55, 3.45);
        else if (g.kind === 'CYS') hb += -0.85 * ramp(d, 3.2, 4.1);
        else if (g.kind === 'TYR') hb += -0.85 * ramp(d, 2.75, 3.65);
      } else if (p.kind === 'BB_CO') {
        if (g.kind === 'HIS') {
          let ang = 1.0;
          if (p.ax !== undefined && p.ay !== undefined && p.az !== undefined) {
            const uCO = norm3(p.x - p.ax, p.y - p.ay, p.z - p.az);
            const uOS = norm3(site.x - p.x, site.y - p.y, site.z - p.z);
            const cos = uCO[0] * uOS[0] + uCO[1] * uOS[1] + uCO[2] * uOS[2];
            ang = cos > 0 ? cos * cos : 0;
          }
          hb += 0.85 * ang * ramp(d, 2.55, 3.45);
        }
      } else if (p.kind === 'ROH' || p.kind === 'AMD_NH' || p.kind === 'TRP') {
        // Sidechain H-bond donors (ROH, amide NH2, Trp NE1) stabilize anionic acids (negative shift)
        if (g.kind === 'COO') {
          const c1 = p.kind === 'ROH' ? 2.55 : 2.70;
          hb += -0.85 * ramp(d, c1, c1 + 0.9);
        } else if (g.kind === 'CYS') {
          hb += -0.85 * ramp(d, 3.2, 4.1);
        } else if (g.kind === 'TYR') {
          hb += -0.85 * ramp(d, 2.65, 3.55);
        }
      } else if (p.kind === 'AMD_CO') {
        // Sidechain amide carbonyl oxygen (OD1/OE1) acts as an H-bond acceptor stabilizing cationic HIS
        if (g.kind === 'HIS') {
          hb += 0.85 * ramp(d, 2.65, 3.55);
        }
      }
    }
    // Catalytic metal ions strongly stabilize deprotonated anionic ligands (Zn-CYS, Zn/Mg/Ca-ASP/GLU) and lower HIS pKa
    for (const m of metals) {
      const d = minSiteDist(g, m.x, m.y, m.z);
      if (d > COUL_C2) continue;
      const w = Math.max(0.5, g.buried); // metal sites are locally low-dielectric
      const coul = coulombShift(d, w) * Math.min(2.0, m.charge);
      if (g.charge < 0) {
        // Direct inner-sphere metal coordination (< 2.8 A for CYS/ASP/GLU) lowers pKa dramatically
        const coord = g.kind === 'CYS' ? 4.5 * ramp(d, 2.5, 3.2) : 2.5 * ramp(d, 2.3, 3.0);
        hb -= (coul + coord);
      } else if (g.kind === 'HIS') {
        // Metal binding to HIS ring nitrogen displaces the proton -> lowers pKa
        hb -= (coul + 2.5 * ramp(d, 2.3, 3.0));
      } else {
        hb -= coul;
      }
    }
    g.dpkaHb = hb;
  }

  // 3. Self-consistent iterative sidechain H-bond + buried Coulomb coupling (Olsson et al., JCTC 2011)
  const intrinsic = groups.map((g) => g.modelPka + g.dpkaDesolv + g.dpkaHb);
  const effPka = Float64Array.from(intrinsic);
  const sideHb = new Float64Array(groups.length);
  const coul = new Float64Array(groups.length);

  // Precompute interacting pairs once before iterating
  const pairList: Array<{ i: number; j: number; dc: number; ds: number; pw: number }> = [];
  for (let i = 0; i < groups.length; i++) {
    const a = groups[i];
    for (let j = i + 1; j < groups.length; j++) {
      const b = groups[j];
      const dc = Math.hypot(a.cx - b.cx, a.cy - b.cy, a.cz - b.cz);
      const ds = minGroupDist(a, b);
      if (dc > COUL_C2 && ds > 4.6) continue;
      pairList.push({ i, j, dc, ds, pw: pairWeight(a.numVol, b.numVol) });
    }
  }

  for (let iter = 0; iter < 5; iter++) {
    sideHb.fill(0);
    coul.fill(0);
    for (const { i, j, dc, ds, pw } of pairList) {
      const a = groups[i], b = groups[j];
      if (a.charge === b.charge) {
        let shift = 0;
        if (ds < 4.5) {
          if ((a.kind === 'COO' || a.kind === 'C-') && (b.kind === 'COO' || b.kind === 'C-')) shift += 0.85 * ramp(ds, 2.5, 3.5);
          else if (a.kind === 'CYS' && b.kind === 'CYS') shift += 3.60 * ramp(ds, 3.0, 5.0);
          else if (((a.kind === 'COO' || a.kind === 'C-') && b.kind === 'TYR') || (a.kind === 'TYR' && (b.kind === 'COO' || b.kind === 'C-'))) shift += 0.85 * ramp(ds, 2.65, 3.65);
        }
        const cShift = dc < COUL_C2 ? coulombShift(dc, pw) : 0;
        if (a.charge < 0) {
          // Higher-pKa partner takes the upward determinant shift while lower-pKa partner stays deprotonated
          const hi = effPka[i] >= effPka[j] ? i : j;
          const lo = hi === i ? j : i;
          sideHb[hi] += shift;
          sideHb[lo] -= shift * 0.5;
          coul[hi] += cShift;
          if (effPka[hi] < ph) coul[lo] += cShift * 0.5;
        } else {
          const lo = effPka[i] <= effPka[j] ? i : j;
          coul[lo] -= (cShift + shift);
        }
      } else {
        const acidIdx = a.charge < 0 ? i : j;
        const baseIdx = a.charge > 0 ? i : j;
        const acid = groups[acidIdx], base = groups[baseIdx];
        let hbMax = 0.85, c1 = 2.75, c2 = 3.65;
        if ((acid.kind === 'COO' || acid.kind === 'C-') && base.kind === 'HIS') { hbMax = 1.60; c1 = 2.60; c2 = 3.50; }
        else if (acid.kind === 'CYS' && base.kind === 'HIS') { hbMax = 1.60; c1 = 3.00; c2 = 3.90; }
        else if ((acid.kind === 'COO' || acid.kind === 'C-') && base.kind === 'ARG') { hbMax = 0.85; c1 = 2.60; c2 = 3.50; }
        else if ((acid.kind === 'COO' || acid.kind === 'C-') && (base.kind === 'LYS' || base.kind === 'N+')) { hbMax = 0.85; c1 = 2.75; c2 = 3.65; }
        const hShift = hbMax * ramp(ds, c1, c2);
        const cShift = dc < COUL_C2 ? coulombShift(dc, pw) : 0;
        // Salt bridge stabilizes both ionized forms when the partner is ionized (PROPKA 3 determinant rule)
        // Note: in PROPKA 3, deeply buried N-termini without explicit H lose their charge unless intrinsic pKa exceeds pH
        const baseIonized = base.kind === 'ARG' || base.kind === 'LYS' || (base.kind === 'N+' ? intrinsic[baseIdx] > ph - 1.5 : effPka[baseIdx] > ph - 1.5);
        const acidIonized = acid.kind === 'COO' || acid.kind === 'C-' || effPka[acidIdx] < ph + 1.5;
        if (baseIonized) { sideHb[acidIdx] -= hShift; coul[acidIdx] -= cShift; }
        if (acidIonized) { sideHb[baseIdx] += base.kind === 'HIS' ? hShift * 0.85 : hShift; coul[baseIdx] += cShift; }
      }
    }
    let maxDelta = 0;
    for (let k = 0; k < groups.length; k++) {
      const next = intrinsic[k] + sideHb[k] + coul[k];
      const damped = 0.5 * effPka[k] + 0.5 * next;
      maxDelta = Math.max(maxDelta, Math.abs(damped - effPka[k]));
      effPka[k] = damped;
    }
    if (maxDelta < 0.01) break;
  }

  const residues: PkaResidue[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.terminal) continue;
    g.dpkaHb += sideHb[i];
    g.dpkaCoulomb = coul[i];
    g.pka = Math.max(-5.0, Math.min(25.0, g.modelPka + g.dpkaDesolv + g.dpkaHb + g.dpkaCoulomb));
    let state = g.resName;
    let shifted = false;
    if (g.resName === 'ASP' && g.pka > ph) { state = 'ASH'; shifted = true; }
    else if (g.resName === 'GLU' && g.pka > ph) { state = 'GLH'; shifted = true; }
    else if (g.resName === 'HIS' && g.pka > ph) { state = 'HIP'; shifted = true; }
    else if (g.resName === 'CYS' && g.pka < ph) { state = 'CYM'; shifted = true; }
    else if (g.resName === 'LYS' && g.pka < ph) { state = 'LYN'; shifted = true; }
    else if (g.resName === 'TYR' && g.pka < ph) { state = 'TYM'; shifted = true; }
    residues.push({
      chain: g.chain, resSeq: g.resSeq, iCode: g.iCode, resName: g.resName,
      modelPka: g.modelPka, pka: Number(g.pka.toFixed(2)), buried: Number(g.buried.toFixed(2)),
      dpkaDesolv: Number(g.dpkaDesolv.toFixed(2)), dpkaHb: Number(g.dpkaHb.toFixed(2)), dpkaCoulomb: Number(g.dpkaCoulomb.toFixed(2)),
      state, shifted,
    });
  }

  return { ph, residues, shifted: residues.filter((r) => r.shifted) };
}

function fmtAtom(serial: number, name: string, resName: string, chain: string, resSeq: number, iCode: string, x: number, y: number, z: number, el: string): string {
  const nm = name.length < 4 ? ' ' + name.padEnd(3) : name.slice(0, 4);
  const s5 = String(((Math.max(1, serial) - 1) % 99999) + 1).padStart(5);
  const r4 = String(resSeq).slice(-4).padStart(4);
  return `ATOM  ${s5} ${nm} ${resName.slice(0, 3).padStart(3)} ${(chain || ' ')[0]}${r4}${(iCode || ' ')[0]}   ${x.toFixed(3).padStart(8)}${y.toFixed(3).padStart(8)}${z.toFixed(3).padStart(8)}  1.00  0.00          ${el.slice(0, 2).padStart(2)}`;
}

function norm3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/**
 * Applies shifted PROPKA states onto a reduce-protonated PDB:
 *   - ASP->ASH / GLU->GLH: renames residue and adds HD2 / HE2 (0.97 A on OD2 / OE2)
 *   - HIS->HIP: renames residue and adds the missing imidazole proton (HD1 or HE2, 1.01 A)
 *   - CYS->CYM / LYS->LYN / TYR->TYM: renames residue and removes HG / HZ3 / HH
 */
export function applyPkaStates(pdbWithH: string, report: PkaReport): string {
  if (!report.shifted.length) return pdbWithH;
  const shiftMap = new Map<string, PkaResidue>();
  for (const r of report.shifted) shiftMap.set(`${r.chain}:${r.resSeq}${r.iCode.trim()}`, r);

  const lines = pdbWithH.split('\n');
  // Collect coordinates of shifted residues, metal ions, and polar acceptors/donors for proton placement
  const coords = new Map<string, Map<string, [number, number, number]>>();
  const metalPts: [number, number, number][] = [];
  const polarPts: { rk: string; x: number; y: number; z: number }[] = [];
  let maxSerial = 0;
  for (const l of lines) {
    if (!l.startsWith('ATOM') && !l.startsWith('HETATM')) continue;
    const s = parseInt(l.slice(6, 11), 10);
    if (s > maxSerial) maxSerial = s;
    const rk = `${l[21] || ' '}:${parseInt(l.slice(22, 26), 10) || 0}${(l[26] || ' ').trim()}`;
    const rawRes = l.slice(17, 20).trim().toUpperCase();
    const el = parseElement(l);
    const x = Number(l.slice(30, 38)), y = Number(l.slice(38, 46)), z = Number(l.slice(46, 54));
    if (![x, y, z].every(Number.isFinite)) continue;
    if (METAL_CHARGE[rawRes] !== undefined) metalPts.push([x, y, z]);
    else if ((el === 'O' || el === 'N') && !IGNORE_HET.has(rawRes)) polarPts.push({ rk, x, y, z });
    if (!shiftMap.has(rk)) continue;
    let m = coords.get(rk);
    if (!m) { m = new Map(); coords.set(rk, m); }
    m.set(l.slice(12, 16).trim().toUpperCase(), [x, y, z]);
  }

  const placeCarboxylH = (
    rk: string, c: [number, number, number], o1: [number, number, number], o2: [number, number, number],
    h1Name: string, h2Name: string, resName: string, r: PkaResidue,
  ) => {
    const nearMetal = (o: [number, number, number]) => metalPts.some((m) => sqDist(o[0], o[1], o[2], m[0], m[1], m[2]) < 2.8 * 2.8);
    const minPolar = (o: [number, number, number]) => {
      let best = Infinity;
      for (const p of polarPts) {
        if (p.rk === rk) continue;
        const d = Math.hypot(o[0] - p.x, o[1] - p.y, o[2] - p.z);
        if (d < best) best = d;
      }
      return best;
    };
    const m1 = nearMetal(o1), m2 = nearMetal(o2);
    const useO1 = (m2 && !m1) || (!m1 && !m2 && minPolar(o1) + 0.15 < Math.min(3.5, minPolar(o2)));
    const oProt = useO1 ? o1 : o2;
    const oOther = useO1 ? o2 : o1;
    const hName = useO1 ? h1Name : h2Name;
    // Exact 112 deg sp2 C-O-H bond angle in the carboxylate plane (cos 68 deg = 0.37461, sin 68 deg = 0.92718)
    const u = norm3(oProt[0] - c[0], oProt[1] - c[1], oProt[2] - c[2]);
    const dx = oOther[0] - c[0], dy = oOther[1] - c[1], dz = oOther[2] - c[2];
    const proj = dx * u[0] + dy * u[1] + dz * u[2];
    const w = norm3(dx - proj * u[0], dy - proj * u[1], dz - proj * u[2]);
    const hSyn: [number, number, number] = [
      oProt[0] + 0.97 * (0.37461 * u[0] + 0.92718 * w[0]),
      oProt[1] + 0.97 * (0.37461 * u[1] + 0.92718 * w[1]),
      oProt[2] + 0.97 * (0.37461 * u[2] + 0.92718 * w[2]),
    ];
    const hAnti: [number, number, number] = [
      oProt[0] + 0.97 * (0.37461 * u[0] - 0.92718 * w[0]),
      oProt[1] + 0.97 * (0.37461 * u[1] - 0.92718 * w[1]),
      oProt[2] + 0.97 * (0.37461 * u[2] - 0.92718 * w[2]),
    ];
    const useAnti = minPolar(oProt) < 3.5 && minPolar(hAnti) < minPolar(hSyn);
    const h = useAnti ? hAnti : hSyn;
    out.push(fmtAtom(++maxSerial, hName, resName, r.chain, r.resSeq, r.iCode, h[0], h[1], h[2], 'H'));
  };

  // Filter out removed protons and rename residues
  const out: string[] = [];
  const added = new Set<string>();
  const flushAdd = (rk: string) => {
    if (added.has(rk)) return;
    added.add(rk);
    const r = shiftMap.get(rk), cm = coords.get(rk);
    if (!r || !cm) return;
    if (r.state === 'ASH' && !cm.has('HD1') && !cm.has('HD2')) {
      const cg = cm.get('CG'), od1 = cm.get('OD1'), od2 = cm.get('OD2');
      if (cg && od1 && od2) placeCarboxylH(rk, cg, od1, od2, 'HD1', 'HD2', 'ASH', r);
    } else if (r.state === 'GLH' && !cm.has('HE1') && !cm.has('HE2')) {
      const cd = cm.get('CD'), oe1 = cm.get('OE1'), oe2 = cm.get('OE2');
      if (cd && oe1 && oe2) placeCarboxylH(rk, cd, oe1, oe2, 'HE1', 'HE2', 'GLH', r);
    } else if (r.state === 'HIP') {
      const cg = cm.get('CG'), nd1 = cm.get('ND1'), ce1 = cm.get('CE1'), ne2 = cm.get('NE2'), cd2 = cm.get('CD2');
      if (nd1 && cg && ce1 && !cm.has('HD1')) {
        const [ux, uy, uz] = norm3((nd1[0] - cg[0]) + (nd1[0] - ce1[0]), (nd1[1] - cg[1]) + (nd1[1] - ce1[1]), (nd1[2] - cg[2]) + (nd1[2] - ce1[2]));
        out.push(fmtAtom(++maxSerial, 'HD1', 'HIP', r.chain, r.resSeq, r.iCode, nd1[0] + 1.01 * ux, nd1[1] + 1.01 * uy, nd1[2] + 1.01 * uz, 'H'));
      }
      if (ne2 && cd2 && ce1 && !cm.has('HE2')) {
        const [ux, uy, uz] = norm3((ne2[0] - cd2[0]) + (ne2[0] - ce1[0]), (ne2[1] - cd2[1]) + (ne2[1] - ce1[1]), (ne2[2] - cd2[2]) + (ne2[2] - ce1[2]));
        out.push(fmtAtom(++maxSerial, 'HE2', 'HIP', r.chain, r.resSeq, r.iCode, ne2[0] + 1.01 * ux, ne2[1] + 1.01 * uy, ne2[2] + 1.01 * uz, 'H'));
      }
    }
  };

  let curRk = '';
  for (let l of lines) {
    if (l.startsWith('ATOM') || l.startsWith('HETATM')) {
      const rk = `${l[21] || ' '}:${parseInt(l.slice(22, 26), 10) || 0}${(l[26] || ' ').trim()}`;
      if (curRk && curRk !== rk && shiftMap.has(curRk)) flushAdd(curRk);
      curRk = rk;
      const r = shiftMap.get(rk);
      if (r) {
        const aname = l.slice(12, 16).trim().toUpperCase();
        if (r.state === 'CYM' && aname === 'HG') continue;
        if (r.state === 'TYM' && aname === 'HH') continue;
        if (r.state === 'LYN' && (aname === 'HZ3' || aname === '3HZ')) continue;
        l = l.slice(0, 17) + r.state.padStart(3) + l.slice(20);
      }
    } else if (curRk && shiftMap.has(curRk)) {
      flushAdd(curRk);
      curRk = '';
    }
    out.push(l);
  }
  if (curRk && shiftMap.has(curRk)) flushAdd(curRk);
  return out.join('\n');
}
