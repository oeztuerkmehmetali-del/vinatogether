import { describe, expect, it } from 'vitest';
import { createResultVerifier } from './verify';
import { directInter, UNSCORED } from '../engines/webgpu/directScore';
import { parseReceptor, receptorAtomsNear } from '../prep/api';
import { XS_NAMES } from '../prep/atomTypes';
import { buildIntraPairs, intraEnergy } from '../prep/intra';
import { parseLigandPdbqt } from '../prep/pdbqt';
import { peerLimiter } from './room';
import { unpack } from '../ui/resume';

// Minimal valid receptor (with polar H so parseReceptor succeeds) and 3-atom bent ligand (C-O-C, 120 deg)
const REC_PDBQT = [
  'ATOM      1  C   ALA A   1       0.000   0.000   0.000  1.00  0.00    +0.000 C',
  'ATOM      2  O   ALA A   1       0.000   0.000   4.000  1.00  0.00    +0.000 OA',
  'ATOM      3  HN  ALA A   1       0.000   1.000   0.000  1.00  0.00    +0.000 HD',
  'END',
].join('\n');

const LIG_PDBQT = [
  'ROOT',
  'ATOM      1  C1  LIG A   1       4.000   0.000   0.000  0.00  0.00    +0.000 C',
  'ATOM      2  O1  LIG A   1       5.400   0.000   0.000  0.00  0.00    +0.000 OA',
  'ATOM      3  C2  LIG A   1       6.100   1.212   0.000  0.00  0.00    +0.000 C',
  'ENDROOT',
  'TORSDOF 0',
].join('\n');

const BOX = { center: [4, 0, 0] as [number, number, number], size: [20, 20, 20] as [number, number, number] };

function validPayload() {
  const rec = receptorAtomsNear(parseReceptor(REC_PDBQT, 'pdbqt'), BOX);
  const parsed = parseLigandPdbqt(LIG_PDBQT, 'lig');
  const xs = Uint8Array.from(parsed.ligand.atoms, (a) => {
    const idx = XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number]);
    return idx < 0 ? UNSCORED : idx;
  });
  const coords = new Float32Array([4.0, 0.0, 0.0, 5.4, 0.0, 0.0, 6.1, 1.212, 0.0]);
  const intra = buildIntraPairs(parsed.ligand, parsed.neighbors);
  const inter = directInter(rec, xs, coords, true);
  const eIntra = intraEnergy(intra, coords, 1000, true);
  const aff = (inter + eIntra - eIntra) / (1 + 0.05846 * parsed.numTors);
  return {
    engine: 'wasm-st' as const,
    secs: 0.2,
    ligand: parsed.ligand,
    poses: [{ affinity: aff, rmsdLower: 0, rmsdUpper: 0, coords }],
  };
}

describe('zero-trust pose verification & transport hardening', () => {
  it('accepts a physically valid pose and rejects forged scores, collapsed 1-3 angles, and unparseable inputs', () => {
    const v = createResultVerifier(
      { name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT },
      [{ name: 'lig.pdbqt', format: 'pdbqt', text: LIG_PDBQT }],
      BOX,
      9,
    );
    const good = validPayload();
    expect(v.verify(0, good)).toBe(true);

    // Forged affinity must fail
    const badScore = { ...good, poses: [{ ...good.poses[0], affinity: -15.0 }] };
    expect(v.verify(0, badScore)).toBe(false);

    // 1-3 bond-angle collapse (C1-O1 = 1.40 A, O1-C2 = 1.40 A preserved, but C2 folded back onto C1) must fail
    const collapsed = new Float32Array([4.0, 0.0, 0.0, 5.4, 0.0, 0.0, 4.0, 0.0, 0.0]);
    expect(v.verify(0, { ...good, poses: [{ ...good.poses[0], coords: collapsed }] })).toBe(false);

    // Non-monotonic affinities must fail
    expect(v.verify(0, { ...good, poses: [good.poses[0], { ...good.poses[0], affinity: good.poses[0].affinity - 1.0 }] })).toBe(false);

    // Fail closed when receptor or ligand is missing / unparseable
    const vNull = createResultVerifier(null, [{ name: 'lig.pdbqt', format: 'pdbqt', text: LIG_PDBQT }], BOX, 9);
    expect(vNull.verify(0, good)).toBe(false);
    const vBadLig = createResultVerifier({ name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT }, [{ name: 'bad.sdf', format: 'sdf', text: 'invalid' }], BOX, 9);
    expect(vBadLig.verify(0, good)).toBe(false);

    // Canonical rescoring overwrites peer-biased affinity (+0.45 kcal/mol within tolerance) with exact local Vina score
    const biased = [{ ...good.poses[0], affinity: good.poses[0].affinity - 0.45 }];
    expect(v.verify(0, { ...good, poses: biased })).toBe(true);
    expect(v.canonicalPoses(0, biased, 'wasm-st')[0].affinity).toBeCloseTo(good.poses[0].affinity, 3);

    // Chiral / pyramidal reflection (R <-> S mirror inversion preserving all 1-2 and 1-3 distances) must fail
    const CHIRAL_PDBQT = [
      'ROOT',
      'ATOM      1  C0  LIG A   1       4.000   0.000   0.000  0.00  0.00    +0.000 C',
      'ATOM      2  O1  LIG A   1       5.200   0.700   0.400  0.00  0.00    +0.000 OA',
      'ATOM      3  N1  LIG A   1       3.100   0.950  -0.450  0.00  0.00    +0.000 NA',
      'ATOM      4  C1  LIG A   1       3.700  -1.100  -0.950  0.00  0.00    +0.000 C',
      'ENDROOT',
      'TORSDOF 0',
    ].join('\n');
    const vc = createResultVerifier({ name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT }, [{ name: 'chiral.pdbqt', format: 'pdbqt', text: CHIRAL_PDBQT }], BOX, 9);
    const cp = parseLigandPdbqt(CHIRAL_PDBQT, 'chiral');
    const cxs = Uint8Array.from(cp.ligand.atoms, (a) => Math.max(0, XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number])));
    const rec = receptorAtomsNear(parseReceptor(REC_PDBQT, 'pdbqt'), BOX);
    const cintra = buildIntraPairs(cp.ligand, cp.neighbors);
    const origC = new Float32Array([4.0, 0.0, 0.0, 5.2, 0.7, 0.4, 3.1, 0.95, -0.45, 3.7, -1.1, -0.95]);
    // Mirror across z = 0 plane (negating z preserves all pairwise 1-2 and 1-3 distances but inverts stereocenter C0)
    const mirrorC = new Float32Array([4.0, 0.0, -0.0, 5.2, 0.7, -0.4, 3.1, 0.95, 0.45, 3.7, -1.1, 0.95]);
    const origAff = directInter(rec, cxs, origC, true);
    const mirAff = directInter(rec, cxs, mirrorC, true) + intraEnergy(cintra, mirrorC, 1000, true) - intraEnergy(cintra, mirrorC, 1000, true);
    expect(vc.verify(0, { engine: 'wasm-st', secs: 0.1, ligand: cp.ligand, poses: [{ affinity: origAff, rmsdLower: 0, rmsdUpper: 0, coords: origC }] })).toBe(true);
    expect(vc.verify(0, { engine: 'wasm-st', secs: 0.1, ligand: cp.ligand, poses: [{ affinity: mirAff, rmsdLower: 0, rmsdUpper: 0, coords: mirrorC }] })).toBe(false);
  });

  it('accepts valid poses from any listed ring pucker while still rejecting distorted or forged poses', () => {
    // Second pucker shifts the C-O-C bend by 0.44 A on 1-3 distance (> RIGID_SEGMENT_TOLERANCE 0.15 A) while keeping exact 1.40 A bonds
    const PUCKER_2 = [
      'ROOT',
      'ATOM      1  C1  LIG A   1       4.000   0.000   0.000  0.00  0.00    +0.000 C',
      'ATOM      2  O1  LIG A   1       5.400   0.000   0.000  0.00  0.00    +0.000 OA',
      'ATOM      3  C2  LIG A   1       5.400   1.400   0.000  0.00  0.00    +0.000 C',
      'ENDROOT',
      'TORSDOF 0',
    ].join('\n');
    const rec = receptorAtomsNear(parseReceptor(REC_PDBQT, 'pdbqt'), BOX);
    const p2 = parseLigandPdbqt(PUCKER_2, 'lig');
    const xs = Uint8Array.from(p2.ligand.atoms, (a) => Math.max(0, XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number])));
    const c2 = new Float32Array([4.0, 0.0, 0.0, 5.4, 0.0, 0.0, 5.4, 1.4, 0.0]);
    const aff2 = directInter(rec, xs, c2, true);
    const vMulti = createResultVerifier(
      { name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT },
      [{ name: 'lig.pdbqt', format: 'pdbqt', text: LIG_PDBQT, puckers: [LIG_PDBQT, PUCKER_2] }],
      BOX,
      9,
    );
    const payload2 = { engine: 'wasm-st' as const, secs: 0.2, ligand: p2.ligand, poses: [{ affinity: aff2, rmsdLower: 0, rmsdUpper: 0, coords: c2 }] };
    expect(vMulti.verify(0, payload2)).toBe(true);
    expect(vMulti.canonicalLigand(0, p2.ligand, payload2.poses).atoms[2].x).toBeCloseTo(5.4, 3);
    expect(vMulti.canonicalPoses(0, [{ ...payload2.poses[0], affinity: aff2 - 0.3 }])[0].affinity).toBeCloseTo(aff2, 3);
    // Single-pucker verifier must still reject pucker #2 because its 1-3 angle exceeds RIGID_SEGMENT_TOLERANCE
    const vSingle = createResultVerifier(
      { name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT },
      [{ name: 'lig.pdbqt', format: 'pdbqt', text: LIG_PDBQT }],
      BOX,
      9,
    );
    expect(vSingle.verify(0, payload2)).toBe(false);
    // Forged affinity on pucker #2 must still fail
    expect(vMulti.verify(0, { ...payload2, poses: [{ ...payload2.poses[0], affinity: -12.0 }] })).toBe(false);
  });

  it('sliding-window peerLimiter blocks boundary bursts and unpack() enforces total typed-array element cap', () => {
    let t = 1000;
    const lim = peerLimiter(2, 1000, () => t);
    expect(lim.allow('p')).toBe(true);
    t = 1900;
    expect(lim.allow('p')).toBe(true);
    t = 2100; // within 1000 ms of t=1900 (sliding window still has 1 hit at 1900)
    expect(lim.allow('p')).toBe(true);
    expect(lim.allow('p')).toBe(false); // 2 hits in [1100, 2100] -> blocked

    expect(() => unpack({ a: { $f32: [1, 2, 3] }, b: { $f32: [4, 5, 6] } }, 5)).toThrow();
    expect(unpack({ a: { $f32: [1, 2, 3] }, b: { $f32: [4, 5, 6] } }, 6)).toBeTruthy();
  });

  it('rejects intramolecular clash-cancellation poses where severe internal steric clash inflates Mode 0 affinity', () => {
    // 7-atom chain with one rotatable bond (C3-C4); extended in PDBQT (all non-bonded d >= 2.6 A),
    // but rotating {C5,C6,C7} 180 deg around C3-C4 closes a regular hexagon landing C7 directly onto C1 (d = 0 A -> eIntra >> 5 kcal/mol)
    const FLEX_PDBQT = [
      'ROOT',
      'ATOM      1  C1  LIG A   1       4.000   0.000   0.000  0.00  0.00    +0.000 C',
      'ATOM      2  C2  LIG A   1       5.500   0.000   0.000  0.00  0.00    +0.000 C',
      'ATOM      3  C3  LIG A   1       6.250   1.299   0.000  0.00  0.00    +0.000 C',
      'ENDROOT',
      'BRANCH   3   4',
      'ATOM      4  C4  LIG A   1       5.500   2.598   0.000  0.00  0.00    +0.000 C',
      'ATOM      5  C5  LIG A   1       6.250   3.897   0.000  0.00  0.00    +0.000 C',
      'ATOM      6  C6  LIG A   1       7.750   3.897   0.000  0.00  0.00    +0.000 C',
      'ATOM      7  C7  LIG A   1       8.500   2.598   0.000  0.00  0.00    +0.000 C',
      'ENDBRANCH   3   4',
      'TORSDOF 1',
    ].join('\n');
    const v = createResultVerifier(
      { name: 'rec.pdbqt', format: 'pdbqt', text: REC_PDBQT },
      [{ name: 'flex.pdbqt', format: 'pdbqt', text: FLEX_PDBQT }],
      BOX,
      9,
    );
    const parsed = parseLigandPdbqt(FLEX_PDBQT, 'flex');
    const xs = Uint8Array.from(parsed.ligand.atoms, (a) => Math.max(0, XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number])));
    const rec = receptorAtomsNear(parseReceptor(REC_PDBQT, 'pdbqt'), BOX);
    const intra = buildIntraPairs(parsed.ligand, parsed.neighbors);
    const torsDiv = 1 + 0.05846 * parsed.numTors;
    // Closed hexagon: exact 180 deg rotation of {C5,C6,C7} around C3-C4 lands C7 onto C1 (0.0 A clash, preserves all rigid distances)
    const clashCoords = new Float32Array([
      4.0, 0.0, 0.0,
      5.5, 0.0, 0.0,
      6.25, 1.299, 0.0,
      5.5, 2.598, 0.0,
      4.0, 2.598, 0.0,
      3.25, 1.299, 0.0,
      4.0, 0.0, 0.0,
    ]);
    const eIntra = intraEnergy(intra, clashCoords, 1000, true);
    const eInter = directInter(rec, xs, clashCoords, true);
    expect(eIntra).toBeGreaterThan(5.0);
    const forgedAff = eInter / torsDiv;
    expect(v.verify(0, { engine: 'wasm-st', secs: 0.1, ligand: parsed.ligand, poses: [{ affinity: forgedAff, rmsdLower: 0, rmsdUpper: 0, coords: clashCoords }] })).toBe(false);
  });
});
