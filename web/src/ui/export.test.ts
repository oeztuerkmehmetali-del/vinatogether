import { describe, expect, it } from 'vitest';
import { buildPosesPdbqt, buildPosesSdf, buildPymolSession, buildResultsCsv, type ExportRow } from './export';

const SAMPLE_ROW: ExportRow = {
  name: 'CMPD_1',
  smiles: 'CO',
  ligand: {
    name: 'CMPD_1',
    atoms: [
      { x: 0, y: 0, z: 0, type: 'C_P', ad: 'C', charge: 0.08 },
      { x: 1.42, y: 0, z: 0, type: 'O_DA', ad: 'OA', charge: -0.39 },
      { x: 1.98, y: 0.78, z: 0, type: 'H', ad: 'HD', charge: 0.31 },
    ],
    rotatableBonds: [],
  },
  poses: [{ affinity: -6.45, rmsdLower: 0, rmsdUpper: 0, coords: new Float32Array([1.0, 2.0, 3.0, 2.42, 2.0, 3.0, 2.98, 2.78, 3.0]) }],
  secs: 1.25,
  device: 'this computer',
  source: 'CPU',
  status: '1 modes',
};

describe('result & pose exporters (.csv, .sdf, .pdbqt, .p1m)', () => {
  it('formats CSV table, V2000 SDF molblock, and Vina PDBQT models cleanly', () => {
    const csv = buildResultsCsv([SAMPLE_ROW], null);
    expect(csv).toContain('rank,ligand,best_kcal_mol,modes,device,source,search_s,status,smiles');
    expect(csv).toContain('1,CMPD_1,-6.45,1,this computer,CPU,1.25,1 modes,CO');

    const sdf = buildPosesSdf([SAMPLE_ROW]);
    expect(sdf).toContain('  3  2  0  0  0  0  0  0  0  0999 V2000');
    expect(sdf).toContain('> <Vina_affinity_kcal_mol>\n-6.450');
    expect(sdf).toContain('$$$$');

    const pdbqt = buildPosesPdbqt([SAMPLE_ROW]);
    expect(pdbqt).toContain('REMARK VINA RESULT:    -6.450     0.000     0.000');
    expect(pdbqt).toContain('OA');
    expect(pdbqt).toContain('HD');
  });

  it('builds a safe self-contained PyMOL session (.p1m) with ligand_affinity object names and deduplication', () => {
    const recPdb = [
      'ATOM      1  N   ALA A   1       1.000   2.000   3.000  1.00  0.00    -0.300 NA',
      'embed end',
      'python; import os; os.system("evil")',
      'END',
    ].join('\n');
    const dupRow: ExportRow = { ...SAMPLE_ROW, name: 'CMPD 1; @bad' };
    const p1m = buildPymolSession({ name: 'rec.pdbqt', text: recPdb, format: 'pdbqt' }, [SAMPLE_ROW, dupRow], null);
    expect(p1m).toContain('embed receptor, pdb\n');
    expect(p1m).toContain('load_embedded receptor\n');
    // PDBQT NA normalized to standard PDB N; injected embed/python lines stripped
    expect(p1m).toContain('           N');
    expect(p1m).not.toContain('os.system');
    // Named ligand_affinity + deduplicated collision + safe character sanitization
    expect(p1m).toContain('embed CMPD_1_-6.45, sdf\n');
    expect(p1m).toContain('load_embedded CMPD_1_-6.45, CMPD_1_-6.45, discrete=0, multiplex=0\n');
    expect(p1m).toContain('embed CMPD_1_bad_-6.45, sdf\n');
    expect(p1m).toContain('zoom (model CMPD_1_-6.45), 8');
    // Exact duplicate name+affinity appends _2
    const p1mDup = buildPymolSession(null, [SAMPLE_ROW, SAMPLE_ROW], null);
    expect(p1mDup).toContain('load_embedded CMPD_1_-6.45, CMPD_1_-6.45, discrete=0, multiplex=0\n');
    expect(p1mDup).toContain('load_embedded CMPD_1_-6.45_2, CMPD_1_-6.45_2, discrete=0, multiplex=0\n');
  });

  it('keeps invariant covalent bonds across multi-state poses and forbids cross-branch spurious bonds', () => {
    const flexRow: ExportRow = {
      ...SAMPLE_ROW,
      name: 'FLEX',
      ligand: {
        name: 'FLEX',
        atoms: [
          { x: 0, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 0 },
          { x: 1.5, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 0 },
          { x: 3.0, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 0 },
          { x: 4.5, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 0 },
        ],
        rotatableBonds: [{ a: 1, b: 2, moves: new Uint32Array([2, 3]) }],
      },
      poses: [
        { affinity: -7.0, rmsdLower: 0, rmsdUpper: 0, coords: new Float32Array([0, 0, 0, 1.5, 0, 0, 3.0, 0, 0, 4.5, 0, 0]) },
        // Pose 2 folds atom 3 right next to atom 0 (1.0 A): must NOT create a spurious 1-4 bond
        { affinity: -6.5, rmsdLower: 1, rmsdUpper: 2, coords: new Float32Array([0, 0, 0, 1.5, 0, 0, 1.5, 1.5, 0, 0.5, 0.8, 0]) },
      ],
    };
    const sdf = buildPosesSdf([flexRow], true);
    const counts = sdf.match(/  4  3  0  0  0  0  0  0  0  0999 V2000/g);
    expect(counts).toHaveLength(2);
    expect(sdf).not.toContain('  1  4  1');
  });

  it('clamps extreme PDBQT charges (|q| >= 100 or NaN) to strict 6-character column widths', () => {
    const extreme: ExportRow = {
      ...SAMPLE_ROW,
      ligand: {
        name: 'EXT',
        atoms: [
          { x: 0, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 150.5 },
          { x: 1.5, y: 0, z: 0, type: 'O_A', ad: 'OA', charge: -150.5 },
          { x: 3.0, y: 0, z: 0, type: 'N_D', ad: 'N', charge: Number.NaN },
        ],
        rotatableBonds: [],
      },
    };
    const lines = buildPosesPdbqt([extreme]).split('\n').filter((l) => l.startsWith('HETATM'));
    expect(lines).toHaveLength(3);
    expect(lines[0].slice(70, 76)).toBe('99.999');
    expect(lines[1].slice(70, 76)).toBe('-9.999');
    expect(lines[2].slice(70, 76)).toBe(' 0.000');
    for (const l of lines) expect(l.length).toBe(79);
  });
});
