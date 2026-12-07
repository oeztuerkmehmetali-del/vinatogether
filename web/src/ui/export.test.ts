import { describe, expect, it } from 'vitest';
import { buildPosesPdbqt, buildPosesSdf, buildResultsCsv, type ExportRow } from './export';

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

describe('result & pose exporters (.csv, .sdf, .pdbqt)', () => {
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
});
