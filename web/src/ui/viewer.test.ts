// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

// 3Dmol needs WebGL: a stub viewer that accepts every call and keeps the context-menu handler the Viewer installs
const stub = vi.hoisted(() => ({ v: null as unknown as Record<string, unknown>, calls: [] as string[], styles: [] as unknown[][], atoms: [] as unknown[] }));
vi.mock('3dmol', () => ({
  createViewer: () => {
    const canvas = document.createElement('canvas');
    const v: Record<string, unknown> = new Proxy({ userContextMenuHandler: null, getCanvas: () => canvas }, { get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : (...a: unknown[]) => { stub.calls.push(k); return { setStyle: (...x: unknown[]) => { stub.styles.push(x); }, selectedAtoms: () => stub.atoms, _a: a }; }), set: (t, k: string, x) => { (t as Record<string, unknown>)[k] = x; return true; } });
    stub.v = v;
    return v;
  },
}));
import { Viewer } from './viewer';

describe('Viewer long press (touch right click)', () => {
  const atom = { chain: 'A', resi: 12, resn: 'LEU', x: 1, y: 2, z: 3 };
  const press = (ev: Event) => (stub.v.userContextMenuHandler as (...a: unknown[]) => void)(atom, 0, 0, [], ev);
  const setup = () => { const v = new Viewer(document.createElement('div')), picks: unknown[][] = []; v.enableResidueClicks((c, n) => picks.push([c, n])); v.setReceptor('x', 'pdb'); return picks; };

  it('3Dmol long-touch event (a PointerEvent without mouse type) sets the box on that residue', () => {
    const picks = setup();
    press(new PointerEvent('contextmenu'));
    expect(picks).toEqual([[[1, 2, 3], 'L12']]);
  });
  it('a real mouse right click is left to the mouseup path; a plain MouseEvent (Safari) is ignored too', () => {
    const picks = setup();
    press(new PointerEvent('contextmenu', { pointerType: 'mouse' }));
    press(new MouseEvent('contextmenu'));
    expect(picks).toEqual([]);
  });
});

describe('Viewer pockets', () => {
  const at = (resi: number, x: number) => ({ chain: 'A', resi, resn: 'LEU', atom: 'CA', index: resi, x, y: 0, z: 0 });
  const pocket = { rank: 1, score: 1, volume: 1, center: [0, 0, 0], size: [10, 10, 10], residues: [] } as never;
  const setup = () => {
    stub.calls.length = 0; stub.styles.length = 0; stub.atoms = [at(1, 0), at(2, 50)];
    const v = new Viewer(document.createElement('div'));
    v.setReceptor('x', 'pdb'); v.setPockets([pocket], () => {}); v.pocketSticks([0, 0, 0], 5);
    return v;
  };
  const count = (k: string) => stub.calls.filter((c) => c === k).length;

  it('only the current pocket residues get sticks; the cartoon stays opaque', () => {
    setup();
    const last = stub.styles.at(-1)!, all = stub.styles.at(-2)!;
    expect(last[0]).toEqual({ index: [1] });
    expect((all[1] as { cartoon: { opacity?: number } }).cartoon.opacity).toBeUndefined();
  });
  it('the emphasis moves with the pocket', () => {
    const v = setup();
    v.pocketSticks([50, 0, 0], 5);
    expect(stub.styles.at(-1)![0]).toEqual({ index: [2] });
  });
  it('hide removes the pocket markers only, the residue sticks stay; show redraws the markers', () => {
    const v = setup(), shapes = count('addSphere');
    v.setPocketsVisible(false);
    expect(count('removeShape')).toBe(1);
    expect(stub.styles.at(-1)![0]).toEqual({ index: [1] });
    v.setPockets([pocket], () => {}, 1);
    expect(count('addSphere')).toBe(shapes);
    v.setPocketsVisible(true);
    expect(count('addSphere')).toBe(shapes + 1);
    v.setPocketSticks(false);
    expect(stub.styles.at(-1)![0]).toEqual({}); // sticks off: plain cartoon
  });
  it('visibility calls before any pocket or receptor do not throw', () => {
    const v = new Viewer(document.createElement('div'));
    expect(() => { v.setPocketsVisible(false); v.setPocketsVisible(true); }).not.toThrow();
  });
  it('showPoses and showPrepared preserve camera view when switching ligands on an already shown receptor', () => {
    const v = setup();
    const rec = { name: 'r.pdb', format: 'pdb', text: 'x' };
    const lig = { name: 'l1.sdf', format: 'sdf', text: 'x' };
    const entry = { ligand: { name: 'l1', atoms: [{ type: 'C', ad: 'C', charge: 0, x: 0, y: 0, z: 0 }], rotatableBonds: [] }, pose: { coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 } };
    const rmBefore = count('removeAllModels'), zoomBefore = count('zoomTo');
    expect(v.showPoses([entry], 0, rec)).toBe(false);
    expect(count('removeAllModels')).toBe(rmBefore);
    expect(count('zoomTo')).toBe(zoomBefore);
    expect(v.showPrepared(rec, [lig], 0)).toBe(false);
    expect(count('removeAllModels')).toBe(rmBefore);
    expect(count('zoomTo')).toBe(zoomBefore);
    expect(v.showPoses([entry], 0, { name: 'r2.pdb', format: 'pdb', text: 'y' })).toBe(true);
    expect(count('removeAllModels')).toBe(rmBefore + 1);
    expect(count('zoomTo')).toBe(zoomBefore); // receptor already shown: camera stays untouched
  });
});
