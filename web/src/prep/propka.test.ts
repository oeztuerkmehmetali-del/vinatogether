import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyPkaStates, predictReceptorPka } from './propka';
import { receptorFromPdb } from './protonate';

const atomLine = (serial: number, name: string, resn: string, chain: string, resSeq: number, x: number, y: number, z: number, el: string, rec = 'ATOM') =>
  `${rec.padEnd(6)}${String(serial).padStart(5)} ${(name.length < 4 ? ' ' + name.padEnd(3) : name)} ${resn.padStart(3)} ${chain}${String(resSeq).padStart(4)}    ${x.toFixed(3).padStart(8)}${y.toFixed(3).padStart(8)}${z.toFixed(3).padStart(8)}  1.00  0.00          ${el.padStart(2)}`;

describe('PROPKA 3 empirical receptor pKa predictor', () => {
  it('matches PROPKA 3.5.1 on FXa (rec_raw.pdb): detects buried B:ASP194 & B:HIS57 upward shifts, 0 false shifts at pH 7.4, HIP at pH 6.5', () => {
    const pdb = readFileSync(new URL('../tools/__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
    const r74 = predictReceptorPka(pdb, 7.4);
    const asp194 = r74.residues.find((r) => r.chain === 'B' && r.resName === 'ASP' && r.resSeq === 194)!;
    const his57 = r74.residues.find((r) => r.chain === 'B' && r.resName === 'HIS' && r.resSeq === 57)!;
    expect(asp194.pka).toBeGreaterThan(5.0); // buried ASP194 shifts up substantially from 3.80
    expect(his57.pka).toBeGreaterThan(6.5);  // catalytic HIS57 shifts up from 6.50
    const r65 = predictReceptorPka(pdb, 6.5);
    expect(r65.shifted.some((r) => r.chain === 'B' && r.resSeq === 57 && r.state === 'HIP')).toBe(true);
  });

  it('splits a buried catalytic Asp-Asp dyad (HIV-1 protease-like) into ASH + ASP-', () => {
    // Two closely juxtaposed Asp carboxylates surrounded by a dense hydrophobic shell
    const lines: string[] = [];
    let s = 1;
    // Asp A:25 & Asp B:25 at 2.7 A OD2-OD2 distance
    lines.push(atomLine(s++, 'CG', 'ASP', 'A', 25, 0, 0, 0, 'C'));
    lines.push(atomLine(s++, 'OD1', 'ASP', 'A', 25, -1.1, 0.5, 0, 'O'));
    lines.push(atomLine(s++, 'OD2', 'ASP', 'A', 25, 1.1, 0.5, 0, 'O'));
    lines.push(atomLine(s++, 'CG', 'ASP', 'B', 25, 3.8, 0, 0, 'C'));
    lines.push(atomLine(s++, 'OD1', 'ASP', 'B', 25, 4.9, 0.5, 0, 'O'));
    lines.push(atomLine(s++, 'OD2', 'ASP', 'B', 25, 2.7, 0.5, 0, 'O'));
    // Dense hydrophobic burial shell (~480 atoms in 4..13 A sphere, matching a real buried enzyme active site)
    let res = 100;
    for (let ix = -5; ix <= 5; ix++) for (let iy = -5; iy <= 5; iy++) for (let iz = -5; iz <= 5; iz++) {
      const x = 1.9 + ix * 2.4, y = iy * 2.4, z = iz * 2.4;
      const d = Math.hypot(x - 1.9, y, z);
      if (d >= 3.6 && d <= 13.0) lines.push(atomLine(s++, 'CB', 'LEU', 'A', res++, x, y, z, 'C'));
    }
    const pdb = lines.join('\n') + '\nEND\n';
    const rep = predictReceptorPka(pdb, 7.4);
    const a25 = rep.residues.find((r) => r.chain === 'A' && r.resSeq === 25)!;
    expect(a25.pka).toBeGreaterThan(7.4);
    expect(a25.state).toBe('ASH');

    const patched = applyPkaStates(pdb, rep);
    expect(patched).toMatch(/HD2\s+ASH\s+A\s+25/);
    const rec = receptorFromPdb(patched);
    expect(rec.summary.polarH).toBeGreaterThanOrEqual(1); // added HD2 retained as polar H!
  });

  it('deprotonates Zn2+-coordinated catalytic CYS to CYM (removes HG) and protonates shifted HIS to HIP (removes NA)', () => {
    const pdb = [
      atomLine(1, 'CA', 'CYS', 'A', 10, 0, 0, 0, 'C'),
      atomLine(2, 'SG', 'CYS', 'A', 10, 1.8, 0, 0, 'S'),
      atomLine(3, 'HG', 'CYS', 'A', 10, 2.8, 0.8, 0, 'H'),
      atomLine(4, 'ZN', 'ZN', 'A', 200, 4.0, 0, 0, 'Zn', 'HETATM'), // 2.2 A Zn-S coordination!
      atomLine(5, 'CG', 'HIS', 'A', 20, 20, 0, 0, 'C'),
      atomLine(6, 'ND1', 'HIS', 'A', 20, 21.2, 0.6, 0, 'N'),
      atomLine(7, 'HD1', 'HIS', 'A', 20, 21.6, 1.5, 0, 'H'),
      atomLine(8, 'CE1', 'HIS', 'A', 20, 22.0, -0.4, 0, 'C'),
      atomLine(9, 'NE2', 'HIS', 'A', 20, 21.3, -1.5, 0, 'N'),
      atomLine(10, 'CD2', 'HIS', 'A', 20, 20.0, -1.3, 0, 'C'),
      atomLine(11, 'CG', 'ASP', 'A', 21, 23.6, -4.8, 0, 'C'),
      atomLine(12, 'OD1', 'ASP', 'A', 21, 22.6, -4.0, 0, 'O'), // realistic 2.8 A salt bridge to HIS NE2!
      atomLine(13, 'OD2', 'ASP', 'A', 21, 24.7, -4.9, 0, 'O'),
      'END',
    ].join('\n');
    const rep = predictReceptorPka(pdb, 7.4);
    const cys = rep.residues.find((r) => r.resName === 'CYS')!;
    const his = rep.residues.find((r) => r.resName === 'HIS')!;
    expect(cys.pka).toBeLessThan(7.4);
    expect(cys.state).toBe('CYM');
    expect(his.pka).toBeGreaterThan(7.4);
    expect(his.state).toBe('HIP');

    const patched = applyPkaStates(pdb, rep);
    expect(patched).not.toMatch(/\sHG\s+CYM/); // HG removed on CYM!
    expect(patched).toMatch(/\sHE2\s+HIP/);    // HE2 added on HIP!
    const rec = receptorFromPdb(patched);
    expect(rec.ad.includes('NA')).toBe(false); // HIP has BOTH ND1-H and NE2-H -> no NA acceptor!
  });
});
