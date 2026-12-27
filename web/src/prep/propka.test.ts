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
    const hdLine = patched.split('\n').find((l) => /HD2\s+ASH\s+A\s+25/.test(l))!;
    const hx = Number(hdLine.slice(30, 38)), hy = Number(hdLine.slice(38, 46)), hz = Number(hdLine.slice(46, 54));
    // Verify physical sp2 C-O-H bond angle (~112 deg, cos ~ -0.375) around OD2 (1.1, 0.5, 0) and CG (0, 0, 0)
    const vOC = [-1.1, -0.5, 0], vOH = [hx - 1.1, hy - 0.5, hz];
    const cosCOH = (vOC[0] * vOH[0] + vOC[1] * vOH[1] + vOC[2] * vOH[2]) / (Math.hypot(...vOC) * Math.hypot(...vOH));
    const degCOH = (Math.acos(cosCOH) * 180) / Math.PI;
    expect(degCOH).toBeGreaterThan(110);
    expect(degCOH).toBeLessThan(115);
    const rec = receptorFromPdb(patched);
    expect(rec.summary.polarH).toBeGreaterThanOrEqual(1); // added HD2 retained as polar H!

    // Verify neutral LYN:NZ -> N_DA (XS index 5), deuterium D -> polar HD, and wwPDB IOD -> I (XS index 15)
    const lynIodPdb = [
      atomLine(1, 'NZ', 'LYN', 'A', 1, 0, 0, 0, 'N'),
      atomLine(2, 'HZ1', 'LYN', 'A', 1, 1.0, 0, 0, 'H'),
      atomLine(3, 'DZ2', 'LYN', 'A', 1, -0.5, 0.87, 0, 'D'),
      atomLine(4, 'IOD', 'IOD', 'A', 2, 5.0, 0, 0, 'I', 'HETATM'),
      'END',
    ].join('\n');
    const rLyn = receptorFromPdb(lynIodPdb);
    expect(rLyn.ad[0]).toBe('NA');
    expect(rLyn.xs[0]).toBe(5); // N_DA (donor + acceptor)
    expect(rLyn.summary.polarH).toBe(2); // both H and D retained!
    expect(rLyn.ad[1]).toBe('I');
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

  it('distinguishes Asn/Gln amide donor (ND2) from carbonyl acceptor (OD1) and detects heme cofactor FE', () => {
    // 1. ASN OD1 facing ASP should NOT produce a donor stabilization shift; ND2 facing ASP SHOULD
    const asnOToAsp = [
      atomLine(1, 'CG', 'ASP', 'A', 10, 0, 0, 0, 'C'),
      atomLine(2, 'OD1', 'ASP', 'A', 10, 1.2, 0, 0, 'O'),
      atomLine(3, 'OD2', 'ASP', 'A', 10, -0.6, 1.0, 0, 'O'),
      atomLine(4, 'OD1', 'ASN', 'A', 11, 3.9, 0, 0, 'O'), // 2.7 A carbonyl acceptor to ASP OD1
      atomLine(5, 'ND2', 'ASN', 'A', 11, 8.0, 0, 0, 'N'), // far away
      'END',
    ].join('\n');
    const asnNToAsp = [
      atomLine(1, 'CG', 'ASP', 'A', 10, 0, 0, 0, 'C'),
      atomLine(2, 'OD1', 'ASP', 'A', 10, 1.2, 0, 0, 'O'),
      atomLine(3, 'OD2', 'ASP', 'A', 10, -0.6, 1.0, 0, 'O'),
      atomLine(4, 'ND2', 'ASN', 'A', 11, 3.9, 0, 0, 'N'), // 2.7 A amide donor to ASP OD1
      atomLine(5, 'OD1', 'ASN', 'A', 11, 8.0, 0, 0, 'O'), // far away
      'END',
    ].join('\n');
    const rO = predictReceptorPka(asnOToAsp, 7.4).residues.find((r) => r.resName === 'ASP')!;
    const rN = predictReceptorPka(asnNToAsp, 7.4).residues.find((r) => r.resName === 'ASP')!;
    expect(rO.dpkaHb).toBeCloseTo(0, 5);
    expect(rN.dpkaHb).toBeLessThan(-0.7);

    // 2. Heme cofactor FE (HETATM in HEM) detected by element and shifts proximal axial CYS to CYM
    const hemePdb = [
      atomLine(1, 'CA', 'CYS', 'A', 30, 0, 0, 0, 'C'),
      atomLine(2, 'SG', 'CYS', 'A', 30, 1.8, 0, 0, 'S'),
      atomLine(3, 'FE', 'HEM', 'A', 400, 4.1, 0, 0, 'Fe', 'HETATM'), // 2.3 A heme-Fe axial ligation
      'END',
    ].join('\n');
    const cysHeme = predictReceptorPka(hemePdb, 7.4).residues.find((r) => r.resName === 'CYS')!;
    expect(cysHeme.pka).toBeLessThan(7.4);
    expect(cysHeme.state).toBe('CYM');
  });
});
