// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { autoBox, boxHtml, gridSpacingForBox, mountBox, POCKETS_VISIBLE, parseCoords, PHONE_AUTO_CAP, validateBox, wholeProteinBox, WIDE_MAX_SIZE } from './box';

const b = (size: [number, number, number]) => ({ center: [0, 0, 0] as [number, number, number], size });

describe('validateBox', () => {
  it('accepts a normal box without warnings', () => expect(validateBox(b([20, 18, 20]))).toEqual({ errors: [], warnings: [] }));
  it('rejects size <= 0', () => { expect(validateBox(b([0, 5, 5])).errors).toHaveLength(1); expect(validateBox(b([-1, 5, 5])).errors).toHaveLength(1); });
  it('rejects size > 60', () => expect(validateBox(b([61, 5, 5])).errors).toHaveLength(1));
  it('rejects NaN', () => expect(validateBox({ center: [NaN, 0, 0], size: [5, 5, 5] }).errors).toHaveLength(1));
  it('warns above 30 but allows', () => { const v = validateBox(b([31, 5, 5])); expect(v.errors).toEqual([]); expect(v.warnings).toHaveLength(1); });
  it('60 is allowed, 30 does not warn', () => { expect(validateBox(b([60, 60, 60])).errors).toEqual([]); expect(validateBox(b([30, 30, 30])).warnings).toEqual([]); });
  it('allows up to WIDE_MAX_SIZE (100) in blind mode', () => {
    expect(validateBox(b([95, 80, 70]), WIDE_MAX_SIZE).errors).toEqual([]);
    expect(validateBox(b([101, 80, 70]), WIDE_MAX_SIZE).errors).toHaveLength(1);
  });
});

describe('wholeProteinBox and gridSpacingForBox', () => {
  it('bounds the receptor with +5 A pad per side, clamped to WIDE_MAX_SIZE', () => {
    expect(wholeProteinBox([[0, 0, 0], [40, 30, 20]])).toEqual({ center: [20, 15, 10], size: [50, 40, 30] });
    expect(wholeProteinBox([[0, 0, 0], [120, 10, 10]])!.size).toEqual([100, 25, 25]);
    expect(wholeProteinBox([])).toBeNull();
  });
  it('keeps exact 0.375 A spacing up to 65^3 and gently coarsens above to bound browser memory', () => {
    expect(gridSpacingForBox(b([30, 30, 30]))).toBe(0.375);
    expect(gridSpacingForBox(b([65, 65, 65]))).toBe(0.375);
    const s80 = gridSpacingForBox(b([80, 80, 80]));
    const s100 = gridSpacingForBox(b([100, 100, 100]));
    expect(s80).toBeGreaterThan(0.375);
    expect(s80).toBeLessThan(s100);
    expect(s100).toBeLessThanOrEqual(0.65);
  });
});

describe('autoBox', () => {
  const pdbqt = [
    'ATOM      1  C   LIG A   1       0.000   0.000   0.000  0.00  0.00    +0.000 C',
    'HETATM    2  O   LIG A   1       4.000  -2.000   6.000  0.00  0.00    +0.000 OA',
    'REMARK ignored 1 2 3',
  ].join('\n');
  it('parses fixed-column coords', () => expect(parseCoords(pdbqt)).toEqual([[0, 0, 0], [4, -2, 6]]));
  it('small ligand: cube at the 25 floor, centered on the centroid', () => expect(autoBox(parseCoords(pdbqt))).toEqual({ center: [2, -1, 3], size: [25, 25, 25] }));
  it('large ligand: longest span + 10', () => expect(autoBox([[0, 0, 0], [12, 0, 0], [0, 9, 0]])!.size).toEqual([25, 25, 25]));
  it('span 20 -> 30', () => expect(autoBox([[0, 0, 0], [20, 0, 0]])!.size).toEqual([30, 30, 30]));
  it('phone cap: 40 instead of 60', () => expect(autoBox([[0, 0, 0], [100, 0, 0]], undefined, PHONE_AUTO_CAP)!.size[0]).toBe(40));
  it('clamps to 60', () => expect(autoBox([[0, 0, 0], [100, 0, 0]])!.size[0]).toBe(60));
  it('parses SDF V2000 coords', () => {
    const sdf = ['m', '', '', '  2  1  0  0  0  0  0  0  0  0999 V2000',
      '    1.0000    2.0000    3.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
      '   -1.5000    0.0000    4.0000 O   0  0  0  0  0  0  0  0  0  0  0  0', '  1  2  1  0', 'M  END'].join('\n');
    expect(parseCoords(sdf)).toEqual([[1, 2, 3], [-1.5, 0, 4]]);
  });
  it('parses MOL2 coords', () => {
    const m = ['@<TRIPOS>MOLECULE', 'm', ' 2 1 0 0 0', 'SMALL', 'GASTEIGER', '', '@<TRIPOS>ATOM',
      '      1 C1          1.0000    2.0000    3.0000 C.3     1  LIG  0.0000',
      '      2 O1         -1.5000    0.0000    4.0000 O.3     1  LIG  0.0000', '@<TRIPOS>BOND', '     1     1     2    1'].join('\n');
    expect(parseCoords(m)).toEqual([[1, 2, 3], [-1.5, 0, 4]]);
  });
  it('null on empty', () => expect(autoBox([])).toBeNull());
});

describe('pocket show/hide button', () => {
  it('toggles aria-pressed and announces it; kept across re-detection and list', () => {
    const root = document.createElement('div'); root.innerHTML = boxHtml; document.body.appendChild(root);
    const ctl = mountBox(root, { onChange: () => {}, getReceptor: () => null }), btn = root.querySelector<HTMLButtonElement>('#pockvis')!, seen: boolean[] = [];
    document.addEventListener(POCKETS_VISIBLE, (e) => seen.push((e as CustomEvent<boolean>).detail));
    const p = { rank: 1, score: 1, volume: 1, center: [0, 0, 0], size: [10, 10, 10], residues: ['A1'] } as never;
    ctl.setPockets([p]);
    btn.click(); btn.click(); btn.click();
    expect(seen).toEqual([false, true, false]);
    ctl.setPockets([p, p]); // re-detect: hidden stays hidden
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelectorAll('#pockets li').length).toBe(2);
    root.querySelector<HTMLLIElement>('#pockets li')!.click(); // picking a pocket shows the pockets again
    expect([btn.getAttribute('aria-pressed'), seen.at(-1), seen.length]).toEqual(['true', true, 4]);
    vi.restoreAllMocks();
  });
});
