// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Backend, DockResult, Ligand, LigandAtom, Pose } from '../core/types';
import type { DockingClient, DockOutcome } from './client';
import type { OpenRoom, RoomEvents } from '../share/room';
import type * as ResumeModule from './resume';
import { mountPanel } from './panel';
import type { Viewer } from './viewer';

const det = vi.hoisted(() => ({ backend: 'wasm-st', pockets: [] as unknown[], fail: false, none: false, badLig: '', lastPh: undefined as number | undefined }));
vi.mock('../core/capabilities', () => ({ detectBackend: async (_e?: unknown, gpu = true) => ({ backend: !gpu && det.backend !== 'wasm-st' ? (self.crossOriginIsolated ? 'wasm-mt' : 'wasm-st') : det.backend, reason: 'test' }) }));
// the saved run: what autosave wrote, and what the page offers on load
const saves = vi.hoisted(() => ({ list: [] as unknown[], offer: null as unknown }));
vi.mock('./resume', async (orig) => ({ ...(await orig<typeof ResumeModule>()), saveLast: async (s: unknown) => { saves.list.push(s); }, loadLast: async () => saves.offer, clearLast: async () => {} }));

vi.mock('../tools/api', () => ({
  get detectPockets() { return det.none ? undefined : async () => { if (det.fail) throw new Error('fpocket crashed'); return det.pockets; }; },
  prepareAll: async (req: { ligands: { name: string }[]; ph?: number }) => {
    det.lastPh = req.ph;
    return {
      receptor: { text: 'ATOM      1  N   MET A   1       1.000   0.000   0.000  1.00  0.00           N\nEND', format: 'pdb', added: 0 },
      ligands: req.ligands.map((l) => (l.name === det.badLig ? { ok: false, error: 'bad valence' } : { ok: true, mol: 'x', atoms: 2, charge: 0, gen3d: false })),
    };
  },
}));
// Panel UI tests mock prepareAll with dummy 'x' ligand strings; real physics verification is tested in src/share/verify.test.ts
vi.mock('../share/verify', async (orig) => {
  const real = await orig<typeof import('../share/verify')>();
  return {
    ...real,
    createResultVerifier: () => ({
      verify: (_i: number, u: unknown) => !!u && typeof u === 'object' && Array.isArray((u as { poses?: unknown }).poses),
      canonicalLigand: (_i: number, fallback: Ligand) => fallback,
      canonicalPoses: (_i: number, poses: Pose[]) => poses,
    }),
  };
});

const PDB = [
  'ATOM      1  N   MET A   1       1.000   0.000   0.000  1.00  0.00           N',
  'ATOM      2  CA  MET A   1       2.000   1.000   0.000  1.00  0.00           C',
  'END',
].join('\n');
const LIG = [
  'ATOM      1  C   LIG A   1       5.000   5.000   5.000  0.00  0.00    +0.000 C',
  'ATOM      2  O   LIG A   1       7.000   5.000   5.000  0.00  0.00    +0.000 OA',
  'END',
].join('\n');

/** Viewer whose setReceptor throws like a lost WebGL context; every other call is a no-op. */
function brokenViewer(calls: string[]): Viewer {
  return new Proxy({}, { get: (_, k: string) => () => { calls.push(k); if (k === 'setReceptor') throw new Error('WebGL context lost'); return null; } }) as unknown as Viewer;
}

function upload(root: HTMLElement, id: string, file: File | File[]) {
  const input = root.querySelector<HTMLInputElement>('#' + id)!;
  Object.defineProperty(input, 'files', { value: Array.isArray(file) ? file : [file] });
  input.dispatchEvent(new Event('change'));
}

/** Steps unlock in order: detect pockets, then prepare, then run. */
async function readyToRun(root: HTMLElement) {
  const btn = (id: string) => root.querySelector<HTMLButtonElement>('#' + id)!;
  await vi.waitFor(() => expect(btn('fpocket').disabled).toBe(false));
  btn('fpocket').click();
  await vi.waitFor(() => expect(btn('prep').disabled).toBe(false));
  btn('prep').click();
  await vi.waitFor(() => expect(btn('run').disabled).toBe(false));
}

afterEach(() => { Reflect.deleteProperty(self, 'crossOriginIsolated'); document.body.innerHTML = ''; vi.restoreAllMocks(); det.backend = 'wasm-st'; det.pockets = []; det.fail = false; det.none = false; saves.list.length = 0; saves.offer = null; location.hash = ''; }); // a failed shared-run test must not make later ones mount as guests
// The tests below describe a device that docks one ligand at a time on the CPU (1 GB reported); the test that sets 8 GB covers several at once.
const memory = (gb: number) => Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: gb });
memory(1); // one ligand at a time unless a test asks for more
afterEach(() => { memory(1); });

describe('mountPanel', () => {
  it('enables the box tools and keeps working when viewer.setReceptor throws', async () => {
    const calls: string[] = [];
    const root = document.createElement('div');
    document.body.append(root);
    mountPanel(root, brokenViewer(calls), { run: vi.fn(), dispose: () => {} });
    const b = (id: string) => root.querySelector<HTMLButtonElement>('#' + id)!.disabled;
    expect(b('fpocket') && b('run') && b('prep')).toBe(true);

    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    await vi.waitFor(() => {
      expect(b('fpocket')).toBe(false);
      expect(root.querySelector('#log')!.textContent).toBe('3D view error: WebGL context lost');
    });
    expect(calls).toContain('setReceptor');

    upload(root, 'lig', new File([LIG], 'lig.pdbqt'));
    await vi.waitFor(() => expect(root.querySelector<HTMLInputElement>('#cx')!.value).toBe('6.00'));
    expect(b('run')).toBe(true); // Run waits for Prepare
    // auto box from the ligand: centroid (6, 5, 5), cube at the 25 floor
    expect(root.querySelector<HTMLInputElement>('#cx')!.value).toBe('6.00');
    expect(root.querySelector<HTMLInputElement>('#sz')!.value).toBe('25.00');
    expect(b('prep')).toBe(true); // Prepare waits for pocket detection
  });

  it('several ligand files are all listed', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(2));
  });

  it('a multi-record SDF upload becomes one named row per molecule', async () => {
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    const rec = (n: string) => `${n}\n  x\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    1.0000    1.0000    1.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n`;
    upload(root, 'lig', new File([rec('aspirin') + rec('ethanol')], 'lib.sdf'));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(2));
    expect(root.querySelector('#results tbody')!.textContent).toContain('aspirin');
  });

  it('an uploaded SMILES library of 1000 is prepared like typed SMILES, and typed SMILES add to it', async () => {
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    const b = (id: string) => root.querySelector<HTMLButtonElement>('#' + id)!.disabled;
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    await vi.waitFor(() => expect(b('fpocket')).toBe(false));
    root.querySelector<HTMLButtonElement>('#fpocket')!.click();
    upload(root, 'lig', new File([`smiles,name\n${Array.from({ length: 1000 }, (_, i) => `C lig${i}`).join('\n')}\n`], 'lib.csv'));
    root.querySelector('#lig')!.dispatchEvent(new Event('change')); // a second change while the file is still being read must not load the library twice
    await vi.waitFor(() => expect(b('prep')).toBe(false));
    const ta = root.querySelector<HTMLTextAreaElement>('#smiles')!;
    ta.value = 'CCO';
    ta.dispatchEvent(new Event('input'));
    expect(b('prep')).toBe(false); // no size limit: 1001 in total still prepares
    root.querySelector<HTMLButtonElement>('#prep')!.click();
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(1001));
  });

  it('SMILES text enables Prepare once pockets are detected', async () => {
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    const ta = root.querySelector<HTMLTextAreaElement>('#smiles')!;
    const b = (id: string) => root.querySelector<HTMLButtonElement>('#' + id)!.disabled;
    expect(b('prep')).toBe(true);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    await vi.waitFor(() => expect(b('fpocket')).toBe(false));
    ta.value = 'CCO ethanol, c1ccccc1';
    ta.dispatchEvent(new Event('input'));
    expect(b('prep')).toBe(true); // locked until pockets are detected
    root.querySelector<HTMLButtonElement>('#fpocket')!.click();
    await vi.waitFor(() => expect(b('prep')).toBe(false));
    expect(b('run')).toBe(true); // SMILES ligands dock only after Prepare
  });

  it('a failed pocket detection unlocks Prepare', async () => {
    det.fail = true;
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    const b = (id: string) => root.querySelector<HTMLButtonElement>('#' + id)!.disabled;
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'lig.pdbqt'));
    await vi.waitFor(() => expect(b('fpocket')).toBe(false));
    expect(b('prep')).toBe(true);
    root.querySelector<HTMLButtonElement>('#fpocket')!.click();
    await vi.waitFor(() => expect(b('prep')).toBe(false));
    expect(root.querySelector('#toolmsg')!.textContent).toContain('fpocket crashed');
  });

  it('passes custom user-selected pH from Step 3 directly into prepareAll (default 7.4)', async () => {
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    const phInput = root.querySelector<HTMLInputElement>('#ph')!;
    expect(phInput.value).toBe('7.4');
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'lig.sdf'));
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#fpocket')!.disabled).toBe(false));
    root.querySelector<HTMLButtonElement>('#fpocket')!.click();
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#prep')!.disabled).toBe(false));
    phInput.value = '5.5';
    root.querySelector<HTMLButtonElement>('#prep')!.click();
    await vi.waitFor(() => expect(root.querySelector('#prepout')!.textContent).toContain('pH 5.5'));
    expect(det.lastPh).toBe(5.5);

    // SMILES '?' help button toggles explanation note and placeholder shows multi-format ghost examples
    const helpBtn = root.querySelector<HTMLButtonElement>('#smihelp-btn')!;
    const helpNote = root.querySelector<HTMLElement>('#smihelp-note')!;
    expect(helpNote.hidden).toBe(true);
    helpBtn.click();
    expect(helpNote.hidden).toBe(false);
    expect(helpBtn.getAttribute('aria-expanded')).toBe('true');
    expect(helpNote.textContent).toContain('2–4 distinct 3D ring shapes');
    expect(root.querySelector<HTMLTextAreaElement>('#smiles')!.placeholder).toContain('aspirin');
  });

  it('Enter on a detected pocket applies its box', async () => {
    det.pockets = [{ rank: 1, score: 0.5, center: [4, 5, 6], size: [18, 18, 18], volume: 300, residues: ['A:MET1'] }];
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    const fp = root.querySelector<HTMLButtonElement>('#fpocket')!;
    await vi.waitFor(() => expect(fp.disabled).toBe(false));
    fp.click();
    const cx = root.querySelector<HTMLInputElement>('#cx')!;
    await vi.waitFor(() => expect(root.querySelector('#pockets li')).not.toBeNull());
    cx.value = '0'; cx.dispatchEvent(new Event('input'));
    const li = root.querySelector<HTMLElement>('#pockets li')!;
    expect(li.tabIndex).toBe(0);
    li.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(cx.value).toBe('4.00');
  });

  it('books the search itself as docking time and shows preparing and waiting apart', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const client: DockingClient = { // 1.1 s on the clock, 0.1 s of it searching
      run: async () => { await new Promise((r) => setTimeout(r, 1100)); return { ligand, result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 100 } }; },
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'lig.pdbqt'));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(root.querySelector('#results tbody tr td:nth-child(7)')!.textContent).toContain('modes'), { timeout: 4000 });
    expect(root.querySelector('#results tbody tr td:nth-child(5)')!.textContent).toBe('0.1');
    expect(root.querySelector('#runtime')!.textContent).toMatch(/\nTotal compute in 1 device: 0 h 0 min 0 s \(sum of docking times\)\nPreparing and waiting: 0 h 0 min 1 s \(grids, engine start, queue; not docking\)$/);
  });

  it('docks every ligand, sorts rows by best affinity and reports a failed ligand alone', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const calls: Array<[string, Backend, number, number]> = [];
    const outcome = (affinity: number): DockOutcome => {
      const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
      const pose: Pose = { coords: new Float32Array([0, 0, 0]), affinity, rmsdLower: 0, rmsdUpper: 0 };
      return { ligand, result: { backend: 'wasm-st', poses: [pose], elapsedMs: 5 } satisfies DockResult };
    };
    const client: DockingClient = {
      run: async (_rec, lig, _p, backend) => { calls.push([lig.name, backend, _p.exhaustiveness, _p.quickShare ?? 0]); if (lig.name === 'bad') throw new Error('engine exploded'); return outcome(lig.name === 'a' ? -9.5 : -7.25); },
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'lig.pdbqt'));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(1));
    expect(root.querySelector('#results tbody tr td:nth-child(7)')!.textContent).toBe('not prepared (pH 7.4)');
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(root.querySelector('#results tbody tr td:nth-child(7)')!.textContent).toContain('modes'));
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(1)).toEqual(['wasm-st', 8, 0.2]); // default version = quick
    const cells = [...root.querySelectorAll('#results tbody tr td')].map((td) => td.textContent);
    expect(cells).toEqual(['1', 'lig', 'mode 1: -7.25', 'this computer', '0.0', 'CPU', '1 modes', '']); // device and source in words; time after device; SMILES last: the wide column never pushes the others out of view
    expect(root.querySelector('#results tbody .pp button')!.textContent).toBe('mode 1: -7.25');
    expect(root.querySelector<HTMLButtonElement>('#session')!.disabled).toBe(false);
    expect(root.querySelector('#stage')!.textContent).toBe('Done: 1 docked on wasm-st');
    expect(root.querySelector('#runtime')!.textContent).toMatch(/^Started: .+, finished: .+\nDuration: 0 h 0 min \d+ s\nTotal compute in 1 device: 0 h 0 min \d+ s \(sum of docking times\)$/); // the run's own lines close the table
    expect(root.querySelector('#results tfoot #runtime')).not.toBeNull();
    expect(root.querySelectorAll('#corrlist li')).toHaveLength(8); // every offered correction is explained
    // post-analysis: a size correction is a view in the same columns (score and every mode); choosing raw gives the docked table back unchanged
    const corr = root.querySelector<HTMLSelectElement>('#corr')!;
    const row = () => [...root.querySelectorAll('#results tbody tr td')].map((td) => td.textContent);
    expect(root.querySelector<HTMLElement>('#post')!.hidden).toBe(false);
    corr.value = 'N1'; corr.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row()).toEqual(['1', 'lig', 'mode 1: -7.250', 'this computer', '0.0', 'CPU', '1 modes', '']); // the mode shows the corrected value
    expect(root.querySelector('#besth')!.textContent).toBe('best, N1 corrected');
    corr.value = 'N7'; corr.dispatchEvent(new Event('change', { bubbles: true }));
    expect(root.querySelector('#corrmsg')!.textContent).toContain('at least 3');
    expect(row()).toEqual(cells);
    corr.value = 'N0'; corr.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row()).toEqual(cells);
    expect(root.querySelector('#besth')!.textContent).toBe('best kcal/mol');

  });
  it('hiding the page mid-run saves the ligands finished so far (a killed phone tab resumes from them)', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let release!: () => void;
    const outcome = (): DockOutcome => ({
      ligand: { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] },
      result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 5 } satisfies DockResult,
    });
    const client: DockingClient = { run: async (_r, lig) => { if (lig.name === 'b') await new Promise<void>((r) => { release = r; }); return outcome(); }, dispose: () => {} };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(2));
    await readyToRun(root);
    const before = saves.list.length;
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(saves.list.length).toBe(before + 1)); // a is done: written at once, while b is still in flight
    expect(release).toBeTypeOf('function');
    let rows = (saves.list.at(-1) as { rows: Array<{ poses: unknown[] }> }).rows;
    expect(rows.map((r) => r.poses.length)).toEqual([1, 0]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    rows = (saves.list.at(-1) as { rows: Array<{ poses: unknown[] }> }).rows;
    expect(rows.map((r) => r.poses.length)).toEqual([1, 0]); // a hidden page writes what is pending: still a done, b in flight
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    release();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 2 docked'));
    expect((saves.list.at(-1) as { rows: Array<{ poses: unknown[] }> }).rows.map((r) => r.poses.length)).toEqual([1, 1]); // the end of the run is saved too
  });

  it('Save to file is usable during a run and the autosave status follows every saved ligand', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let release!: () => void;
    const outcome = (): DockOutcome => ({
      ligand: { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] },
      result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 5 } satisfies DockResult,
    });
    const client: DockingClient = { run: async (_r, lig) => { if (lig.name === 'b') await new Promise<void>((r) => { release = r; }); return outcome(); }, dispose: () => {} };
    mountPanel(root, brokenViewer([]), client);
    const note = () => root.querySelector('#storenote')!.textContent;
    const session = root.querySelector<HTMLButtonElement>('#session')!;
    expect(session.disabled).toBe(true); // nothing to save yet
    expect(note()).toBe('Not saved yet');
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(2));
    await readyToRun(root);
    expect(session.disabled).toBe(false); // prepared is enough
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(note()).toMatch(/^Autosaved \d\d:\d\d:\d\d, 1 of 2 docked$/)); // a is saved while b is in flight
    expect(root.querySelector<HTMLButtonElement>('#run')!.disabled).toBe(true);
    expect(session.disabled).toBe(false);
    release();
    await vi.waitFor(() => expect(note()).toMatch(/, 2 of 2 docked$/));
  });

  it('ArrowDown / ArrowUp move between ligands by default and step poses only after clicking the pose section', async () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const ligand = (name: string): Ligand => ({ name, atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] });
    const makePoses = (base: number): Pose[] => [base, base + 1, base + 2].map((affinity) => ({ coords: new Float32Array([0, 0, 0]), affinity, rmsdLower: 0, rmsdUpper: 0 }));
    const client: DockingClient = {
      run: async (_r, lig) => ({ ligand: ligand(lig.name), result: { backend: 'wasm-st', poses: makePoses(lig.name.startsWith('a') ? -9 : -8), elapsedMs: 1 } satisfies DockResult }),
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody .pp button')).toHaveLength(2));
    const selName = () => root.querySelector('#results tbody tr.sel td:nth-child(2)')?.textContent;
    const selMode = () => root.querySelector('#results tbody tr.sel .pp button')?.textContent;
    const press = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    // Clicking first ligand row: ArrowDown / ArrowUp move between ligands, keeping mode 1
    root.querySelectorAll<HTMLElement>('#results tbody tr')[0].click();
    expect(selName()).toBe('a');
    expect(selMode()).toBe('mode 1: -9.00');
    press('ArrowDown');
    expect(selName()).toBe('b');
    expect(selMode()).toBe('mode 1: -8.00');
    press('ArrowUp');
    expect(selName()).toBe('a');
    expect(selMode()).toBe('mode 1: -9.00');
    // Clicking the pose section (.pp button): ArrowDown / ArrowUp step through modes of the selected ligand
    root.querySelector<HTMLElement>('#results tbody tr.sel .pp button')!.click();
    expect([...root.querySelectorAll('#results tbody .pp li')].map((l) => l.textContent)).toEqual(['mode 1: -9.00', 'mode 2: -8.00', 'mode 3: -7.00']);
    press('ArrowDown'); expect(selMode()).toBe('mode 2: -8.00'); expect(root.querySelector('#results tbody .pp li.cur')!.textContent).toBe('mode 2: -8.00');
    press('ArrowDown'); press('ArrowDown'); expect(selMode()).toBe('mode 3: -7.00'); // clamped at the last mode
    press('ArrowUp'); expect(selMode()).toBe('mode 2: -8.00');
    // Pressing Escape exits pose mode back to ligand navigation
    press('Escape');
    press('ArrowDown');
    expect(selName()).toBe('b');
    // Re-entering pose mode then clicking a ligand row also returns arrows to ligand navigation
    root.querySelector<HTMLElement>('#results tbody tr.sel .pp button')!.click();
    press('ArrowDown'); expect(selMode()).toBe('mode 2: -7.00');
    root.querySelectorAll<HTMLElement>('#results tbody tr')[0].click();
    expect(selName()).toBe('a');
    press('ArrowDown');
    expect(selName()).toBe('b');
  });

  it('steps down the engine ladder when the chosen engine fails', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const tried: Backend[] = [];
    const ligand: Ligand = { name: 'x', atoms: [], rotatableBonds: [] };
    const result: DockResult = { backend: 'wasm-st', poses: [{ coords: new Float32Array(0), affinity: -1, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 };
    const client: DockingClient = {
      run: async (_rec, _lig, _p, backend) => { tried.push(backend); if (backend === 'webgpu' || backend === 'webgl') throw new Error('device lost'); return { ligand, result }; },
      dispose: () => {},
    };
    Object.defineProperty(self, 'crossOriginIsolated', { configurable: true, value: true }); self.SharedArrayBuffer = SharedArrayBuffer; // a multi-threaded CPU: the rung below the GPU
    det.backend = 'webgpu'; // what the capability probe reports on a machine with a GPU
    mountPanel(root, brokenViewer([]), client);
    await vi.waitFor(() => expect(root.querySelector('#qc')!.textContent).toContain('GPU (WebGPU)'));
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]); // two ligands: one is dealt to the GPU
    await vi.waitFor(() => expect(['rec', 'lig', 'open'].map((id) => root.querySelector('#' + id)!.classList.contains('done'))).toEqual([true, true, false])); // loaded inputs turn green
    await vi.waitFor(() => expect(root.querySelector('#qc')!.textContent).toContain('GPU (WebGPU)'));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect([...root.querySelectorAll('#results tbody tr td:nth-child(6)')].map((td) => td.textContent)).toEqual(['CPU', 'CPU']));
    expect(tried.filter((b) => b !== 'wasm-mt')).toEqual(['webgpu', 'webgl']);
    expect(root.querySelector('#qc')!.textContent).toContain('webgpu failed (device lost); webgl failed (device lost) -> fell back');
  });

  it('between 0 and 100 percent the GPU and the CPU dock at the same time, and each row names its engine', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    det.backend = 'webgl';
    Object.defineProperty(self, 'crossOriginIsolated', { configurable: true, value: true }); self.SharedArrayBuffer = SharedArrayBuffer; // a multi-threaded CPU
    const outcome = (affinity: number): DockOutcome => ({ ligand: { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] }, result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([0, 0, 0]), affinity, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 5 } });
    const gate = new Map<Backend, () => void>();
    const calls: Array<[string, Backend, number | undefined]> = [];
    const started: Array<[string, Backend]> = [];
    const client: DockingClient = {
      run: (_rec, lig, p, backend) => new Promise((resolve) => {
        calls.push([lig.name, backend, p.cpuThreads]);
        started.push([lig.name, backend]);
        gate.set(backend, () => resolve(outcome(-7)));
      }),
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    // both lanes start on, also where the GPU is WebGL2
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('#gpubtn')!.title).toContain('WebGL2'));
    expect(['gpubtn', 'cpubtn'].map((id) => root.querySelector('#' + id)!.getAttribute('aria-pressed'))).toEqual(['true', 'true']);
    expect(root.querySelector('#qc')!.textContent).toBe('Compute: GPU (WebGL2) + CPU, parallel (23 threads)'); // 24 cores, one left to drive the GPU
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [1, 2, 3, 4].map((i) => new File([LIG], `l${i}.pdbqt`)));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(4));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(started).toHaveLength(2)); // 2 of 4 ligands on the GPU lane, 2 on the CPU lane, both lanes in flight
    expect(new Set(started.slice(0, 2).map((x) => x[1]))).toEqual(new Set(['webgl', 'wasm-mt']));
    expect(calls.filter((x) => x[1] === 'wasm-mt').map((x) => x[2])).toEqual([23]); // the CPU lane leaves one core to drive the GPU
    for (const g of gate.values()) g();
    await vi.waitFor(() => expect(started).toHaveLength(4));
    for (const g of gate.values()) g();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toBe('Done: 4 docked on webgl'));
    const st = () => [...root.querySelectorAll('#results tbody tr td:nth-child(6)')].map((td) => td.textContent!), th = root.querySelector<HTMLElement>('#results th[data-k=source]')!;
    const engines = st();
    const byScore = st(); th.click(); expect(st()).toEqual([...byScore].sort()); // a header click sorts by that column
    th.click(); expect(st()).toEqual([...byScore].sort().reverse()); th.click(); expect(st()).toEqual(byScore); // again: descending; again: best score first
    expect(engines.sort()).toEqual(['CPU', 'CPU', 'GPU', 'GPU']); // two ligands on the GPU, two on the CPU, each row names its source
  });

  it('a device with spare cores and memory docks several ligands at once on the CPU, each search on its own worker with its share of the cores', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    memory(8);
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(24);
    det.backend = 'wasm-mt';
    Object.defineProperty(self, 'crossOriginIsolated', { configurable: true, value: true }); self.SharedArrayBuffer = SharedArrayBuffer;
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const calls: Array<[string, number | undefined, number | undefined]> = [], open: Array<() => void> = [];
    const client: DockingClient = {
      run: (_rec, lig, p) => new Promise((resolve) => {
        calls.push([lig.name, p.cpuSlot, p.cpuThreads]);
        open.push(() => resolve({ ligand, result: { backend: 'wasm-mt', poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 } }));
      }),
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    await vi.waitFor(() => expect(root.querySelector('#qc')!.textContent).toBe('Compute: CPU, parallel (24 threads)')); // 3 searches of 8 threads (exhaustiveness 8)
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [1, 2, 3, 4, 5].map((i) => new File([LIG], `l${i}.pdbqt`)));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(5));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([['l1', undefined, 8], ['l2', 1, 8], ['l3', 2, 8]]); // three at once and no fourth until one finishes
    while (open.length || calls.length < 5) { open.shift()?.(); await new Promise((r) => setTimeout(r, 5)); }
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toBe('Done: 5 docked on wasm-mt'));
    expect(calls.map((c) => c[0]).sort()).toEqual(['l1', 'l2', 'l3', 'l4', 'l5']); // every ligand once
  });

  it('Wide mode runs 1 thread per ligand across parallel single-threaded workers instead of splitting one shared octree across threads', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    memory(4);
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8);
    det.backend = 'wasm-mt';
    Object.defineProperty(self, 'crossOriginIsolated', { configurable: true, value: true }); self.SharedArrayBuffer = SharedArrayBuffer;
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const calls: Array<[string, Backend, number | undefined, number | undefined]> = [], open: Array<() => void> = [];
    const client: DockingClient = {
      run: (_rec, lig, p, b) => new Promise((resolve) => {
        calls.push([lig.name, b, p.cpuSlot, p.cpuThreads]);
        open.push(() => resolve({ ligand, result: { backend: b, poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 } }));
      }),
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    await vi.waitFor(() => expect(root.querySelector('#qc')!.textContent).toBe('Compute: CPU, parallel (8 threads)'));
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [1, 2, 3, 4, 5].map((i) => new File([LIG], `l${i}.pdbqt`)));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(5));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#widetog')!.click();
    expect(root.querySelector('#qc')!.textContent).toBe('Compute: CPU, 4 threads'); // 1 thread per ligand across 4 memory-capped parallel workers
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls).toEqual([['l1', 'wasm-st', undefined, 1], ['l2', 'wasm-st', 1, 1], ['l3', 'wasm-st', 2, 1], ['l4', 'wasm-st', 3, 1]]);
    while (open.length || calls.length < 5) { open.shift()?.(); await new Promise((r) => setTimeout(r, 5)); }
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toBe('Done: 5 docked on wasm-st'));
  });

  it('a session file from an interrupted run opens in a fresh page and docks only what is left', async () => {
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const result: DockResult = { backend: 'wasm-st', poses: [{ coords: new Float32Array([1, 2, 3]), affinity: -8.5, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 };
    let failB = true;
    const docked: string[] = [];
    const client: DockingClient = { run: async (_r, lig) => { if (lig.name === 'b' && failB) throw new Error('tab closed'); docked.push(lig.name); return { ligand, result }; }, dispose: () => {} };
    let saved: Blob | undefined;
    URL.createObjectURL = (b: Blob) => { saved = b; return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    det.backend = 'webgpu';
    det.pockets = [{ rank: 1, score: 0.5, center: [4, 5, 6], size: [18, 18, 18], volume: 300, residues: ['A:MET1'] }];
    const set = (root: HTMLElement, id: string, value: string) => { const el = root.querySelector<HTMLInputElement>('#' + id)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
    const tick = (root: HTMLElement, id: string, on: boolean) => { const el = root.querySelector<HTMLInputElement>('#' + id)!; el.checked = on; el.dispatchEvent(new Event('change')); };
    const first = document.createElement('div'); document.body.append(first);
    mountPanel(first, brokenViewer([]), client);
    upload(first, 'rec', new File([PDB], 'rec.pdb'));
    upload(first, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await readyToRun(first);
    first.querySelector<HTMLLIElement>('#pockets li')!.click();
    set(first, 'preset', 'normal'); set(first, 'exh', '3'); set(first, 'seed', '7'); set(first, 'modes', '4'); set(first, 'cx', '1.5');
    tick(first, 'stk', false);
    const run1 = first.querySelector<HTMLButtonElement>('#run')!;
    run1.click();
    await vi.waitFor(() => expect(run1.textContent).toBe('Continue docking (1 left)'));
    first.querySelector<HTMLButtonElement>('#session')!.click();
    first.remove();

    failB = false; docked.length = 0;
    const second = document.createElement('div'); document.body.append(second);
    mountPanel(second, brokenViewer([]), client);
    upload(second, 'open', new File([await saved!.text()], 'webdock-session.json'));
    const run2 = second.querySelector<HTMLButtonElement>('#run')!;
    await vi.waitFor(() => expect(run2.textContent).toBe('Continue docking (1 left)'));
    expect(second.querySelectorAll('#results tbody tr')).toHaveLength(2);
    expect(second.querySelector('#results tbody')!.textContent).toContain('-8.50'); // the finished ligand kept its pose
    // every panel choice of the saved run is back, not only the results
    const val = (id: string) => second.querySelector<HTMLInputElement>('#' + id)!;
    expect(['preset', 'exh', 'seed', 'modes', 'cx', 'cy'].map((id) => val(id).value)).toEqual(['normal', '3', '7', '4', '1.50', '5.00']);
    expect([val('stk').checked, val('gpubtn').getAttribute('aria-pressed'), val('cpubtn').getAttribute('aria-pressed')]).toEqual([false, 'true', 'true']);
    expect(second.querySelector('#pockets li.sel')!.textContent).toContain('#1');
    await vi.waitFor(() => expect(run2.disabled).toBe(false));
    run2.click();
    await vi.waitFor(() => expect(run2.textContent).toBe('Run docking'));
    expect(docked).toEqual(['b']);
  });

  it('a re-run with changed settings drops every old result before its first ligand finishes', async () => {
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const result: DockResult = { backend: 'wasm-st', poses: [{ coords: new Float32Array([1, 2, 3]), affinity: -8.5, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 };
    let gate = false, release: (() => void) | null = null;
    const client: DockingClient = { run: async () => { if (gate) await new Promise<void>((r) => { release = r; }); return { ligand, result }; }, dispose: () => {} };
    const root = document.createElement('div'); document.body.append(root);
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await readyToRun(root);
    const run = root.querySelector<HTMLButtonElement>('#run')!, stage = root.querySelector('#stage')!;
    run.click();
    await vi.waitFor(() => expect(stage.textContent).toBe('Done: 2 docked on wasm-st'));
    const seed = root.querySelector<HTMLInputElement>('#seed')!;
    seed.value = '9'; seed.dispatchEvent(new Event('input', { bubbles: true }));
    gate = true;
    run.click();
    await vi.waitFor(() => expect(release).not.toBeNull());
    // ligand a is still docking: the old pose of ligand b must already be gone, or a save now would file it under the new seed
    expect(root.querySelector('#results tbody')!.textContent).not.toContain('-8.50');
    gate = false; release!();
    await vi.waitFor(() => expect(root.querySelector('#results tbody')!.textContent).toContain('-8.50'));
  });

  it('pocket detection missing at startup unlocks Prepare without a click', async () => {
    det.none = true;
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'lig.pdbqt'));
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#prep')!.disabled).toBe(false));
    expect(root.querySelector('#toolmsg')!.textContent).toContain('does not export detectPockets');
  });

  it('the pose list works from the keyboard and focus survives the table rebuild', async () => {
    const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
    const pose = (affinity: number): Pose => ({ coords: new Float32Array([1, 2, 3]), affinity, rmsdLower: 0, rmsdUpper: 0 });
    const result: DockResult = { backend: 'wasm-st', poses: [pose(-8.5), pose(-7.25)], elapsedMs: 1 };
    const root = document.createElement('div'); document.body.append(root);
    mountPanel(root, brokenViewer([]), { run: async () => ({ ligand, result }), dispose: () => {} });
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'a.pdbqt'));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    const btn = () => root.querySelector<HTMLButtonElement>('#results .pp button')!;
    await vi.waitFor(() => expect(btn()).not.toBeNull());
    btn().focus();
    btn().click(); // opens the list; the table is rebuilt
    expect(document.activeElement).toBe(btn());
    const opts = root.querySelectorAll<HTMLElement>('#results .pp li');
    expect(opts).toHaveLength(2);
    expect(opts[1].tabIndex).toBe(0);
    opts[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(btn().textContent).toBe('mode 2: -7.25');
    expect(root.querySelector('#results .pp li')).toBeNull();
  });

});

describe('phone (coarse pointer)', () => {
  const coarse = (on: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: on }) });
  afterEach(() => { Reflect.deleteProperty(window, 'matchMedia'); Reflect.deleteProperty(navigator, 'storage'); });

  it('starts at GPU 100% on both a touch screen and a desktop, and at CPU 100% without a GPU', async () => {
    det.backend = 'webgpu';
    const gpu = (on: boolean) => { coarse(on); const root = document.createElement('div'); mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} }); return root; };
    const phone = gpu(true), desk = gpu(false);
    await vi.waitFor(() => expect(phone.querySelector('#qc')!.textContent).toContain('GPU (WebGPU)'));
    expect(phone.querySelector('#gpubtn')!.getAttribute('aria-pressed')).toBe('true');
    await vi.waitFor(() => expect(desk.querySelector('#qc')!.textContent).toContain('GPU (WebGPU)'));
    expect(desk.querySelector('#gpubtn')!.getAttribute('aria-pressed')).toBe('true');
    det.backend = 'wasm-st'; // a browser without a GPU
    const root = gpu(false);
    await vi.waitFor(() => expect(root.querySelector('#gpubtn')!.getAttribute('aria-pressed')).toBe('false'));
    expect(root.querySelector('#cpubtn')!.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector<HTMLButtonElement>('#gpubtn')!.disabled).toBe(true);
    expect(root.querySelector('#qc')!.textContent).toContain('CPU');
  });

  it('the GPU button switches the GPU on and off; the CPU always docks (no GPU-only run)', async () => {
    det.backend = 'webgpu';
    const root = document.createElement('div');
    mountPanel(root, brokenViewer([]), { run: vi.fn(), dispose: () => {} });
    await vi.waitFor(() => expect(root.querySelector('#qc')!.textContent).toContain('GPU (WebGPU)'));
    const btn = (k: string) => root.querySelector<HTMLButtonElement>(`#${k}btn`)!, state = () => [btn('gpu'), btn('cpu')].map((b) => b.getAttribute('aria-pressed'));
    expect(state()).toEqual(['true', 'true']); // both at the same time by default
    expect(root.querySelector('#qc')!.textContent).toMatch(/^Compute: GPU \(WebGPU\) \+ CPU/);
    btn('gpu').click(); expect(state()).toEqual(['false', 'true']); // CPU alone
    expect(root.querySelector('#qc')!.textContent).toMatch(/^Compute: CPU/);
    expect(btn('cpu').disabled).toBe(true); btn('cpu').click(); expect(state()).toEqual(['false', 'true']); // the CPU cannot be switched off
    btn('gpu').click(); expect(state()).toEqual(['true', 'true']);
  });

  it('an auto box is capped at 40 A on a touch screen and asks storage.persist() once after the first docked ligand', async () => {
    coarse(true);
    const persist = vi.fn(async () => true);
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist } });
    const root = document.createElement('div');
    document.body.append(root);
    const far = LIG.replace('   5.000   5.000   5.000', ' -20.000   5.000   5.000').replace('   7.000', '  30.000');
    const client: DockingClient = { run: async () => ({ ligand: { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] }, result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([0, 0, 0]), affinity: -7, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 } }), dispose: () => {} };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([far], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await vi.waitFor(() => expect(root.querySelector<HTMLInputElement>('#sz')!.value).toBe('40.00'));
    expect(persist).not.toHaveBeenCalled(); // nothing docked yet
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 2 docked'));
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe('shared run', () => {
  const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
  const outcome = (affinity: number): DockOutcome => ({ ligand, result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([1, 2, 3]), affinity, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 } });
  /** In-memory stand-in for the network: every browser that opens a room sees the others. */
  function network() {
    const peers = new Map<string, RoomEvents>();
    const left = new Set<string>(); // a panel remount calls leave on the previous panel, which stays reachable here like a tab that is still open
    let n = 0;
    const openRoom: OpenRoom = async (_id, _secret, on) => {
      const me = `p${++n}`;
      for (const [p, o] of peers) queueMicrotask(() => { o.joined(me); on.joined(p); });
      peers.set(me, on);
      const others = () => [...peers.keys()].filter((p) => p !== me);
      return { me, peers: others, leave: () => { left.add(me); }, send: (to, m) => { for (const p of to ? [to] : others()) { const copy = JSON.parse(JSON.stringify(m)); queueMicrotask(() => peers.get(p)?.message(me, copy)); } } };
    };
    return { peers, left, openRoom };
  }
  /** Docks every ligand except the one named `cannot`, which throws. */
  const dockOnly = (docked: string[], who: string, cannot: string, score: number): DockingClient => ({ run: async (_r, lig) => { if (lig.name === cannot) throw new Error('engine exploded'); docked.push(`${who}:${lig.name}`); return outcome(score); }, dispose: () => {} });
  const mount = (c: DockingClient, openRoom: OpenRoom, autoConfirmJoin = true) => {
    const root = document.createElement('div');
    document.body.append(root);
    mountPanel(root, brokenViewer([]), c, openRoom);
    if (autoConfirmJoin && !root.querySelector<HTMLElement>('#joinconsent')!.hidden) {
      root.querySelector<HTMLButtonElement>('#join-confirm')!.click();
    }
    return root;
  };
  const text = (root: HTMLElement, sel: string) => root.querySelector(sel)!.textContent ?? '';
  const button = (root: HTMLElement, id: string) => root.querySelector<HTMLButtonElement>('#' + id)!;
  const set = (root: HTMLElement, id: string, value: string) => { const el = root.querySelector<HTMLInputElement>('#' + id)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
  /** Ligands a and b uploaded and prepared in `root`. */
  async function prepared(root: HTMLElement) {
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'a.pdbqt'), new File([LIG], 'b.pdbqt')]);
    await readyToRun(root);
  }
  const share = async (root: HTMLElement) => { button(root, 'share').click(); await vi.waitFor(() => expect(root.querySelector<HTMLInputElement>('#sharelink')!.hidden).toBe(false)); };

  it('requires explicit user consent on #join= links before opening any network room, and cancel clears the hash cleanly', async () => {
    const { peers, openRoom } = network();
    const spyOpen = vi.fn(openRoom);
    const first = mount(dockOnly([], 'first', '', -9), spyOpen);
    await prepared(first);
    await share(first);
    expect(spyOpen).toHaveBeenCalledTimes(1); // host opened the room

    // Guest opens the #join= URL without clicking consent yet: zero network calls may occur
    const guestCancel = mount(dockOnly([], 'guest1', '', -7), spyOpen, false);
    expect(guestCancel.querySelector<HTMLElement>('#joinconsent')!.hidden).toBe(false);
    expect(spyOpen).toHaveBeenCalledTimes(1);
    const savedHash = location.hash;
    guestCancel.querySelector<HTMLButtonElement>('#join-cancel')!.click();
    expect(guestCancel.querySelector<HTMLElement>('#joinconsent')!.hidden).toBe(true);
    expect(location.hash).toBe('');
    expect(spyOpen).toHaveBeenCalledTimes(1);

    // Restore #join= hash and confirm consent: now openRoom is called and inputs arrive
    location.hash = savedHash;
    const guestJoin = mount(dockOnly([], 'guest2', '', -7), spyOpen, false);
    expect(spyOpen).toHaveBeenCalledTimes(1);
    guestJoin.querySelector<HTMLButtonElement>('#join-confirm')!.click();
    await vi.waitFor(() => expect(text(guestJoin, '#run')).toBe('Dock for the shared run (2 left)'));
    expect(spyOpen).toHaveBeenCalledTimes(2);
    expect(peers.size).toBe(2);

    // Clear saved copy button clears local browser storage in one click at any time
    guestJoin.querySelector<HTMLButtonElement>('#clearsaved')!.click();
    await vi.waitFor(() => expect(text(guestJoin, '#storenote')).toBe('Saved browser copy cleared'));
  });

  it('rejects malicious host inputs carrying pre-computed poses or non-null lastRun', async () => {
    let guestHandlers: RoomEvents | null = null;
    const fakeId = 'c'.repeat(64);
    location.hash = `#join=${fakeId}.${'d'.repeat(32)}`;
    const poisonedState = {
      v: 1,
      saved: '',
      raw: { name: 'rec.pdb', format: 'pdb', text: PDB },
      receptor: { name: 'rec.pdb', format: 'pdb', text: PDB },
      smilesText: '',
      prepared: true,
      preset: 'quick',
      exhaustiveness: 8,
      seed: 42,
      numModes: 9,
      box: { center: [5, 5, 5], size: [20, 20, 20] },
      rows: [{
        name: 'a', smiles: '', mol: { name: 'a.pdbqt', format: 'pdbqt', text: LIG, smiles: '' },
        ligand, poses: [{ coords: new Float32Array([1, 2, 3]), affinity: -99.9, rmsdLower: 0, rmsdUpper: 0 }],
        input: LIG, inputFormat: 'pdbqt', secs: 1, status: 'wasm-st, 1 modes',
      }],
      lastRun: null,
    };
    const textPayload = JSON.stringify(poisonedState).replace('"Float32Array"', '"$f32"');
    const rawJson = JSON.stringify({
      ...poisonedState,
      rows: [{
        ...poisonedState.rows[0],
        poses: [{ coords: { $f32: [1, 2, 3] }, affinity: -99.9, rmsdLower: 0, rmsdUpper: 0 }],
      }],
    });
    void textPayload;
    const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawJson));
    const realHash = Array.from(new Uint8Array(digestBuf), (b) => b.toString(16).padStart(2, '0')).join('');
    location.hash = `#join=${realHash}.${'d'.repeat(32)}`;
    const mockOpen: OpenRoom = async (_id, _sec, on) => {
      guestHandlers = on;
      queueMicrotask(() => on.joined('evilHost'));
      return {
        me: 'guest1',
        peers: () => ['evilHost'],
        leave: () => {},
        send: (_to, msg) => {
          if ((msg as { t?: string })?.t === 'want') {
            queueMicrotask(() => guestHandlers?.message('evilHost', { t: 'inputs', id: realHash, text: rawJson }));
          }
        },
      };
    };
    const g = mount(dockOnly([], 'g', '', -7), mockOpen, true);
    await vi.waitFor(() => expect(text(g, '#sharemsg')).toContain('cannot carry pre-computed results'));
    expect(g.querySelectorAll('#results tbody tr')).toHaveLength(0);
  });

  it('with a split share a shared run claims two ligands at once, one on the GPU lane and one on the CPU lane', async () => {
    const { openRoom } = network();
    det.backend = 'webgl';
    const started: Backend[] = [], gates: Array<() => void> = [];
    const client: DockingClient = { run: (_r, _lig, _p, backend) => new Promise((resolve) => { started.push(backend); gates.push(() => resolve(outcome(-7))); }), dispose: () => {} };
    const root = mount(client, openRoom);
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('#gpubtn')!.title).toContain('WebGL2'));
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [1, 2, 3, 4].map((i) => new File([LIG], `l${i}.pdbqt`)));
    await readyToRun(root);
    await share(root);
    button(root, 'run').click();
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started.slice(0, 2).sort()).toEqual(['wasm-st', 'webgl']); // both lanes of this computer search at the same time
    for (const g of gates.splice(0)) g(); // release what is in flight: both lanes take their second ligand
    await vi.waitFor(() => expect(started).toHaveLength(4));
    for (const g of gates.splice(0)) g();
    await vi.waitFor(() => expect(text(root, '#stage')).toContain('shared run finished: 4 ligand(s)'));
    expect(started.filter((b) => b === 'webgl')).toHaveLength(2); // two ligands on the GPU lane
    expect(started.filter((b) => b === 'wasm-st')).toHaveLength(2); // two on the CPU lane
  });

  it('a ligand another computer delivers first stops this computer\'s search of it: the run finishes without waiting for the slower copy', async () => {
    const { openRoom } = network();
    const pending = new Map<number, (e: Error) => void>(), cancelled: number[] = [];
    // like a real engine: a cancelled search rejects, an uncancelled one never ends here
    const hung: DockingClient = { run: (_r, _lig, p) => new Promise((_res, rej) => { pending.set(p.cpuSlot ?? 0, rej); }), cancel: (_b, slot = 0) => { cancelled.push(slot); pending.get(slot)?.(new Error('cancelled')); pending.delete(slot); }, dispose: () => {} };
    const first = mount(hung, openRoom);
    await prepared(first);
    await share(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(pending.size).toBeGreaterThan(0)); // the first computer is on its ligand(s) and stays there
    const second = mount(dockOnly([], 'second', '', -7.25), openRoom);
    await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('shared run finished: 2 ligand(s)'));
    expect(cancelled.length).toBeGreaterThan(0);
    expect(text(first, '#results tbody')).not.toContain('failed'); // a stopped duplicate is no failure
  });

  it('a search stopped because another computer delivered the ligand is not retried on a slower engine', async () => {
    const { openRoom } = network();
    det.backend = 'webgl';
    const started: Backend[] = [], pending = new Map<string, (e: Error) => void>();
    const key = (b: Backend, slot = 0) => (b === 'webgl' ? 'gpu' : `cpu${slot}`);
    const hung: DockingClient = { run: (_r, _lig, p, b) => new Promise((_res, rej) => { started.push(b); pending.set(key(b, p.cpuSlot), rej); }), cancel: (b, slot) => { const k = key(b, slot); pending.get(k)?.(new Error('cancelled')); pending.delete(k); }, dispose: () => {} };
    const first = mount(hung, openRoom);
    await vi.waitFor(() => expect(first.querySelector<HTMLElement>('#gpubtn')!.title).toContain('WebGL2'));
    await prepared(first);
    await share(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(started).toHaveLength(2)); // one ligand on the GPU lane, one on the CPU lane, both stay in flight
    const second = mount(dockOnly([], 'second', '', -7.25), openRoom);
    await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('shared run finished: 2 ligand(s)'));
    expect(started.sort()).toEqual(['wasm-st', 'webgl']); // the stopped GPU search did not start again on the next engine down
  });

  it('Share stays usable while a local run is docking: the run goes on, a second computer that joins gets its finished ligands and docks only the rest', async () => {
    const { openRoom } = network();
    const docked: string[] = [], gates: Array<() => void> = [];
    const slow: DockingClient = { run: (_r, lig) => new Promise((resolve) => { docked.push(`first:${lig.name}`); gates.push(() => resolve(outcome(-8))); }), dispose: () => {} };
    const first = mount(slow, openRoom);
    upload(first, 'rec', new File([PDB], 'rec.pdb'));
    upload(first, 'lig', [1, 2, 3].map((i) => new File([LIG], `l${i}.pdbqt`)));
    await readyToRun(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(gates).toHaveLength(1)); // ligand 1 is docking
    expect(button(first, 'share').disabled).toBe(false);
    await share(first);
    expect(button(first, 'share').disabled).toBe(true); // one room only
    expect(text(first, '#stage')).not.toContain('shared run finished'); // the local run was not stopped
    gates.splice(0).forEach((g) => g()); // ligand 1 done; ligand 2 starts and stays in flight
    await vi.waitFor(() => expect(gates).toHaveLength(1));

    const second = mount(dockOnly(docked, 'second', '', -7.25), openRoom); // opens the link (the page address carries it)
    await vi.waitFor(() => expect(text(second, '#results tbody')).toContain('-8.00')); // ligand 1 reached it
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(second, '#stage')).toContain('shared run finished'));
    gates.splice(0).forEach((g) => g());
    await vi.waitFor(() => expect(text(first, '#results tbody')).toContain('-7.25')); // the second computer's ligand reached the first
    expect(docked.filter((d) => d.endsWith(':l1.pdbqt') || d.endsWith(':l1'))).toHaveLength(1); // no ligand docked twice
    expect(new Set(docked).size).toBe(docked.length);
  });

  it('a double click on Share during a live run opens one room', async () => {
    const { peers, openRoom } = network();
    const gates: Array<() => void> = [];
    const first = mount({ run: () => new Promise((resolve) => { gates.push(() => resolve(outcome(-8))); }), dispose: () => {} }, openRoom);
    await prepared(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const b = button(first, 'share');
    b.click(); b.click();
    await vi.waitFor(() => expect(first.querySelector<HTMLInputElement>('#sharelink')!.hidden).toBe(false));
    expect(peers.size).toBe(1);
    gates.splice(0).forEach((g) => g());
    await vi.waitFor(() => { gates.splice(0).forEach((g) => g()); expect(text(first, '#stage')).toContain('Done'); });
  });

  it('keeps what is already docked: a second browser opens the link, loads the inputs and docks only what the first could not', async () => {
    const { peers, openRoom } = network();
    const docked: string[] = [];
    const ask = vi.spyOn(window, 'confirm');

    // the first browser docks alone (ligand b fails there), then shares the run
    const first = mount(dockOnly(docked, 'first', 'b', -9.5), openRoom);
    await prepared(first);
    const run1 = button(first, 'run');
    run1.click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('Done: 1 docked, 1 failed on wasm-st'));
    const shareBtn = button(first, 'share');
    shareBtn.click(); shareBtn.click(); // a double click while connecting must not open a second room
    const linkBox = first.querySelector<HTMLInputElement>('#sharelink')!;
    await vi.waitFor(() => expect(linkBox.hidden).toBe(false));
    expect(peers.size).toBe(1);
    expect(ask).not.toHaveBeenCalled(); // settings unchanged: nothing is dropped, nothing to confirm
    expect(linkBox.value).toMatch(/#join=[0-9a-f]{64}\.[0-9a-f]{32}$/);
    expect([first.querySelector<HTMLElement>('#qrimg')!.hidden, first.querySelector<HTMLElement>('#qrph')!.style.display, first.querySelector<HTMLImageElement>('#qrimg')!.src.slice(0, 22)]).toEqual([false, 'none', 'data:image/gif;base64,']);
    expect(first.querySelector<HTMLInputElement>('#rec')!.disabled).toBe(true); // inputs are fixed once shared
    expect(run1.textContent).toBe('Dock for the shared run (1 left)'); // ligand a was kept
    run1.click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('shared run finished: 1 ligand(s) docked, 1 failed on every connected computer')); // alone, b failed on every computer there is

    // the second browser opens the link (the page address carries it) with nothing loaded
    const second = mount(dockOnly(docked, 'second', '', -7.25), openRoom);
    const run2 = button(second, 'run');
    await vi.waitFor(() => expect(run2.textContent).toBe('Dock for the shared run (1 left)'));
    expect(text(second, '#results tbody')).toContain('-9.50'); // the ligand finished before it joined
    run2.click();
    await vi.waitFor(() => expect(text(second, '#stage')).toBe('shared run finished: 2 ligand(s)'));
    expect(docked).toEqual(['first:a', 'second:b']); // no ligand docked twice
    await vi.waitFor(() => expect(text(first, '#results tbody')).toContain('-7.25'));
    expect(text(first, '#results tbody')).toMatch(/this computer[\d.]+CPU1 modes/);
    expect(text(first, '#results tbody')).toMatch(/computer 2[\d.]+CPU1 modes/); // the other computer, numbered
    expect(text(second, '#results tbody')).toMatch(/computer 2[\d.]+CPU1 modes/);
    expect(text(second, '#results tbody')).toMatch(/this computer[\d.]+CPU1 modes/);
  });

  it('a share nobody joins says so after 30 s, and the hint goes when someone joins', async () => {
    const { peers, openRoom } = network();
    const timers: Array<() => void> = [];
    const real = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...a: unknown[]) => (ms === 30000 ? (timers.push(fn), 0) : real(fn, ms, ...a))) as typeof window.setTimeout);
    const first = mount(dockOnly([], 'first', '', -9), openRoom);
    await prepared(first);
    await share(first);
    expect(text(first, '#sharemsg')).not.toContain('No other computer');
    expect(timers).toHaveLength(1);
    timers[0]();
    expect(text(first, '#sharemsg')).toContain('No other computer found yet. Mobile networks often block direct links; try Wi-Fi.');
    mount(dockOnly([], 'second', '', -7), openRoom);
    await vi.waitFor(() => expect(text(first, '#sharemsg')).toBe('1 other computer(s) connected'));
    peers.delete('p2'); peers.get('p1')!.left('p2'); // the peer leaves again: the old hint must not come back
    expect(text(first, '#sharemsg')).toBe('0 other computer(s) connected');
  });

  it('a browser whose settings differ from the shared run cannot dock for it', async () => {
    const { openRoom } = network();
    const docked: string[] = [];
    const first = mount(dockOnly(docked, 'first', '', -9), openRoom);
    await prepared(first);
    await share(first);
    const second = mount(dockOnly(docked, 'second', '', -7), openRoom);
    await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
    set(second, 'seed', '9');
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(second, '#log')).toContain('differ from the shared run'));
    expect(docked).toEqual([]);
    set(second, 'seed', '42'); // back to the shared settings
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(second, '#stage')).toBe('shared run finished: 2 ligand(s)'));
    expect([...docked].sort()).toEqual(['second:a', 'second:b']);
  });

  it('sharing after the settings changed asks first; declining shares nothing, accepting starts from the first ligand', async () => {
    const { peers, openRoom } = network();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const first = mount(dockOnly([], 'first', '', -9.5), openRoom);
    await prepared(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('Done: 2 docked on wasm-st'));
    set(first, 'seed', '9'); // the docked results belong to seed 42
    button(first, 'share').click();
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith(expect.stringContaining('starts from the first ligand')));
    expect(peers.size).toBe(0);
    expect(first.querySelector<HTMLInputElement>('#sharelink')!.hidden).toBe(true);
    expect(text(first, '#results tbody')).toContain('-9.50'); // nothing was dropped
    ask.mockReturnValue(true);
    await share(first);
    expect(peers.size).toBe(1);
    expect(text(first, '#results tbody')).not.toContain('-9.50');
    expect(text(first, '#run')).toBe('Dock for the shared run (2 left)');
  });

  describe('joining with a saved run on offer', () => {
    async function offered() {
      const net = network();
      const first = mount(dockOnly([], 'first', '', -9), net.openRoom);
      await prepared(first);
      await share(first);
      saves.offer = saves.list.at(-1); // some other saved run of this browser
      return { ...net, first };
    }
    it('declining the replacement leaves the room and says so', async () => {
      const { peers, left, openRoom } = await offered();
      const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const second = mount(dockOnly([], 'second', '', -7), openRoom);
      await vi.waitFor(() => expect(text(second, '#sharemsg')).toContain('not joined'));
      expect(ask).toHaveBeenCalledWith(expect.stringContaining('saved run is still waiting'));
      expect(second.querySelector<HTMLElement>('#resume')!.hidden).toBe(false); // the offer is untouched
      expect(second.querySelectorAll('#results tbody tr')).toHaveLength(0);
      expect(left.has('p2')).toBe(true);
      expect(location.hash).toBe(''); // a reload must not join and ask again
      peers.get('p2')!.left('p1'); // a late event after leaving
      expect(text(second, '#sharemsg')).toContain('not joined');
    });
    it('accepting the replacement joins', async () => {
      const { openRoom } = await offered();
      const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const second = mount(dockOnly([], 'second', '', -7), openRoom);
      await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
      expect(ask).toHaveBeenCalledTimes(1);
      expect(second.querySelector<HTMLElement>('#resume')!.hidden).toBe(true);
    });
    it('a joined user can leave the chain with the Leave button; nothing is deleted', async () => {
      const { left, openRoom } = await offered();
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const second = mount(dockOnly([], 'second', '', -7), openRoom);
      await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
      const leave = second.querySelector<HTMLButtonElement>('#leave')!;
      expect(leave.hidden).toBe(false);
      const kept = saves.list.length;
      leave.click();
      expect(left.has('p2')).toBe(true);
      expect(location.hash).toBe('');
      expect(saves.list.length).toBe(kept); // the local save is not touched
    });
  });

  describe('the only holder of the inputs reloads its tab', () => {
    async function reloaded() {
      const { peers, openRoom } = network();
      const docked: string[] = [];
      const first = mount(dockOnly(docked, 'first', 'b', -9.5), openRoom);
      await prepared(first);
      button(first, 'run').click();
      await vi.waitFor(() => expect(text(first, '#stage')).toBe('Done: 1 docked, 1 failed on wasm-st'));
      const before = saves.list.length;
      await share(first);
      expect(saves.list.length - before).toBe(1); // the carry-over of ligand a: one save, not one per ligand
      first.remove(); peers.clear(); // the tab is closed: nobody else holds the inputs
      saves.offer = saves.list.at(-1);
      return { openRoom, docked };
    }
    it('restoring the saved run makes it a holder again', async () => {
      const { openRoom, docked } = await reloaded(); // the link is still in the address
      const second = mount(dockOnly(docked, 'second', '', -7.25), openRoom);
      await vi.waitFor(() => expect(second.querySelector<HTMLElement>('#resume')!.hidden).toBe(false));
      button(second, 'resume-go').click();
      await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (1 left)'));
      expect(text(second, '#results tbody')).toContain('-9.50');
      button(second, 'run').click();
      await vi.waitFor(() => expect(text(second, '#stage')).toBe('shared run finished: 2 ligand(s)'));
      expect(docked).toEqual(['first:a', 'second:b']);
    });
    it('a saved run that is not the shared one is refused', async () => {
      const { openRoom } = await reloaded();
      saves.offer = { ...(saves.offer as object), seed: 7 };
      const second = mount(dockOnly([], 'second', '', -7.25), openRoom);
      await vi.waitFor(() => expect(second.querySelector<HTMLElement>('#resume')!.hidden).toBe(false));
      button(second, 'resume-go').click();
      await vi.waitFor(() => expect(text(second, '#sharemsg')).toContain('not the one of the shared link'));
      expect(second.querySelectorAll('#results tbody tr')).toHaveLength(0);
      expect(second.querySelector<HTMLElement>('#resume')!.hidden).toBe(false);
    });
  });

  it('a network error raised while the room is still opening is shown', async () => {
    let release!: () => void;
    const slow: OpenRoom = (_id, _secret, on) => new Promise((res) => { on.error('relay down'); release = () => res({ me: 'p9', peers: () => [], leave: () => {}, send: () => {} }); });
    const { openRoom } = network();
    const first = mount(dockOnly([], 'first', '', -9), openRoom);
    await prepared(first);
    await share(first);
    const second = mount(dockOnly([], 'second', '', -7), slow);
    await vi.waitFor(() => expect(text(second, '#sharemsg')).toBe('network: relay down'));
    release();
  });

  it('a send to a peer that just left is not shown as a network error', async () => {
    let release!: () => void;
    const slow: OpenRoom = (_id, _secret, on) => new Promise((res) => { on.error('relay down'); on.error('Trystero: peer disconnected'); release = () => res({ me: 'p9', peers: () => [], leave: () => {}, send: () => {} }); });
    const { openRoom } = network();
    const first = mount(dockOnly([], 'first', '', -9), openRoom);
    await prepared(first);
    await share(first);
    const second = mount(dockOnly([], 'second', '', -7), slow);
    await vi.waitFor(() => expect(text(second, '#sharemsg')).toBe('network: relay down'));
    release();
  });

  it('a holder that only shared keeps the results that came from peers when it reloads', async () => {
    const { peers, openRoom } = network();
    const first = mount(dockOnly([], 'first', '', -9), openRoom);
    await prepared(first);
    await share(first);
    const second = mount(dockOnly([], 'second', '', -7.25), openRoom);
    await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(second, '#stage')).toBe('shared run finished: 2 ligand(s)'));
    await vi.waitFor(() => expect(text(first, '#results tbody')).toContain('-7.25'));
    await vi.waitFor(() => expect((saves.list.at(-1) as { rows?: Array<{ poses: unknown[] }> } | undefined)?.rows?.filter((r) => r.poses.length > 0).length).toBe(2));
    first.remove(); second.remove(); peers.clear();
    saves.offer = saves.list.at(-1);
    const third = mount(dockOnly([], 'third', '', -1), openRoom); // the link is still in the address
    await vi.waitFor(() => expect(third.querySelector<HTMLElement>('#resume')!.hidden).toBe(false));
    button(third, 'resume-go').click();
    await vi.waitFor(() => expect(text(third, '#run')).toBe('Shared run finished'));
    expect(text(third, '#results tbody')).toContain('-7.25');
    expect(text(third, '#results tbody')).toContain('CPU1 modes'); // the source of the result is kept
    expect(third.querySelector<HTMLInputElement>('#sharelink')!.hidden).toBe(false); // Share is grey in a rejoined room; the link is shown instead
  });

  it('a ligand that fails on every connected computer ends the run and says so', async () => {
    const { openRoom } = network();
    const first = mount(dockOnly([], 'first', 'b', -9), openRoom);
    await prepared(first);
    await share(first);
    const second = mount(dockOnly([], 'second', 'b', -7), openRoom);
    await vi.waitFor(() => expect(text(second, '#run')).toBe('Dock for the shared run (2 left)'));
    button(first, 'run').click();
    await vi.waitFor(() => expect(text(first, '#stage')).toBe('this computer is done; 1 ligand(s) left to the others')); // the second has not failed b yet
    button(second, 'run').click();
    await vi.waitFor(() => expect(text(second, '#stage')).toBe('shared run finished: 1 ligand(s) docked, 1 failed on every connected computer'));
    expect(text(second, '#run')).toBe('Shared run finished (1 failed)');
    expect(second.querySelector<HTMLProgressElement>('#prog')!.value).toBe(1);
    expect(text(second, '#results tbody')).toContain('failed on every connected computer: wasm-st: engine exploded');
  });

  it('Share is enabled again after a saved run is resumed, from the browser store and from the session file', async () => {
    const { openRoom } = network();
    const first = mount(dockOnly([], 'first', '', -9), openRoom);
    await prepared(first);
    button(first, 'run').click();
    await vi.waitFor(() => expect(text(first, '#stage')).toContain('Done: 2 docked'));
    expect(button(first, 'share').disabled).toBe(false);
    let file: Blob | undefined;
    URL.createObjectURL = (b: Blob) => { file = b; return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    button(first, 'session').click();
    saves.offer = saves.list.at(-1);
    first.remove();
    const fromStore = mount(dockOnly([], 'second', '', -7), openRoom);
    await vi.waitFor(() => expect(fromStore.querySelector<HTMLElement>('#resume')!.hidden).toBe(false));
    button(fromStore, 'resume-go').click();
    await vi.waitFor(() => expect(text(fromStore, '#results tbody')).toContain('-9.00'));
    expect(button(fromStore, 'share').disabled).toBe(false);
    saves.offer = null;
    const fromFile = mount(dockOnly([], 'third', '', -7), openRoom);
    upload(fromFile, 'open', new File([await file!.text()], 'webdock-session.json'));
    await vi.waitFor(() => expect(text(fromFile, '#results tbody')).toContain('-9.00'));
    expect(button(fromFile, 'share').disabled).toBe(false);
    const locked = (id: string) => fromFile.querySelector('#' + id)!.matches(':disabled');
    expect(['rec', 'lig', 'smiles', 'open', 'cx', 'fpocket', 'exh', 'prep'].map(locked)).toEqual(Array(8).fill(true)); // a loaded run: inputs, box and settings are fixed
    expect(['run', 'gpubtn', 'session'].map(locked)).toEqual([false, true, false]); // Continue and Save stay; the GPU switch too where the machine has a GPU (none in this test)
    for (const id of ['pockvis2', 'stk2']) { const b = button(fromFile, id), was = b.getAttribute('aria-pressed'); b.click(); expect(b.getAttribute('aria-pressed')).not.toBe(was); } // the view switches beside Show last still work on a loaded run
  });
});

describe('each result as it arrives', () => {
  const ligand: Ligand = { name: 'x', atoms: [{ type: 'C', charge: 0, x: 0, y: 0, z: 0 } as LigandAtom], rotatableBonds: [] };
  const outcome = (affinity: number): DockOutcome => ({ ligand, result: { backend: 'wasm-st', poses: [{ coords: new Float32Array([1, 2, 3]), affinity, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 1 } });
  /** A client whose ligands finish when the test says so. */
  function gated() {
    const pend = new Map<string, { ok: (a: number) => void; bad: () => void }>();
    const docked: string[] = [];
    const client: DockingClient = { run: (_r, lig) => new Promise((res, rej) => { docked.push(lig.name); pend.set(lig.name, { ok: (a) => res(outcome(a)), bad: () => rej(new Error('boom')) }); }), dispose: () => {} };
    return { pend, docked, client };
  }
  const mountWith = (client: DockingClient, viewer: Viewer = brokenViewer([])) => { const root = document.createElement('div'); document.body.append(root); mountPanel(root, viewer, client); return root; };
  const ligs = (n: number) => Array.from({ length: n }, (_, i) => new File([LIG], `l${i + 1}.pdbqt`));
  const run = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('#run')!;
  type Saved = { rows: Array<{ name: string; poses: unknown[]; status: string; t1?: string | null }> };
  const lastSaved = () => (saves.list.at(-1) as Saved).rows;

  it('two lanes finishing together are both saved at once, a failed ligand too, and the counter drops per result', async () => {
    det.backend = 'webgl';
    const { pend, docked, client } = gated();
    const root = mountWith(client);
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('#gpubtn')!.title).toContain('WebGL2'));
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(4));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(4));
    await readyToRun(root);
    run(root).click();
    await vi.waitFor(() => expect(docked.sort()).toEqual(['l1', 'l2'])); // l1 on the CPU lane, l2 on the GPU lane
    expect(run(root).textContent).toBe('Docking (4 left)');
    pend.get('l1')!.bad(); pend.get('l2')!.ok(-9); // both lanes finish in the same instant
    await vi.waitFor(() => expect(docked).toHaveLength(4));
    const rows = lastSaved();
    expect(rows.find((r) => r.name === 'l2')!.poses).toHaveLength(1);
    expect(rows.find((r) => r.name === 'l1')!.status).toMatch(/^failed/); // the failure is in the saved state as well
    expect(rows.find((r) => r.name === 'l1')!.t1).toBeTruthy();
    expect(run(root).textContent).toBe('Docking (2 left)'); // l3 and l4 are next; the failed ligand no longer counts
    pend.get('l3')!.ok(-8); pend.get('l4')!.ok(-7);
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 3 docked, 1 failed'));
    expect(lastSaved().filter((r) => r.poses.length)).toHaveLength(3);
    expect(run(root).textContent).toBe('Continue docking (1 left)'); // the failed one can be tried again
  });

  it('Box and Sticks beside Show last switch the same thing as the pair beside Detect pockets, and both pairs agree', () => {
    const calls: Array<[string, unknown]> = [];
    const viewer = new Proxy({}, { get: (_, k: string) => (...a: unknown[]) => { calls.push([k, a[0]]); return null; } }) as unknown as Viewer;
    const root = mountWith(gated().client, viewer);
    const q = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;
    expect(q('fpocket').parentElement).toBe(q('pockvis').parentElement); // the first pair stays on the Detect pockets line
    expect(q('fpocket').parentElement).toBe(q('stk').closest('label')!.parentElement);
    expect(q('showlast').parentElement).toBe(q('pockvis2').parentElement);
    q('stk2').click();
    expect((q('stk') as HTMLInputElement).checked).toBe(false);
    expect(q('stk2').getAttribute('aria-pressed')).toBe('false');
    expect(calls.at(-1)).toEqual(['setPocketSticks', false]);
    q('stk').click(); // and back from the first pair
    expect(q('stk2').getAttribute('aria-pressed')).toBe('true');
    q('pockvis2').click();
    expect(q('pockvis').getAttribute('aria-pressed')).toBe('false');
    expect(q('pockvis2').getAttribute('aria-pressed')).toBe('false');
    q('pockvis').click();
    expect(q('pockvis2').getAttribute('aria-pressed')).toBe('true');
  });

  it('after a crash mid-run the saved run comes back with the same inputs and results and resumes at the first unfinished ligand', async () => {
    const first = gated();
    const root = mountWith(first.client);
    const val = (r: HTMLElement, id: string) => r.querySelector<HTMLInputElement>('#' + id)!.value;
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(3));
    await readyToRun(root);
    for (const [id, v] of [['exh', '3'], ['seed', '7'], ['cx', '1.5']]) { const el = root.querySelector<HTMLInputElement>('#' + id)!; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
    run(root).click();
    await vi.waitFor(() => expect(first.docked).toEqual(['l1']));
    first.pend.get('l1')!.ok(-9);
    await vi.waitFor(() => expect(first.docked).toEqual(['l1', 'l2'])); // l2 is in flight: the tab dies here
    expect(lastSaved().map((r) => r.poses.length)).toEqual([1, 0, 0]);
    const inputs = ['exh', 'seed', 'modes', 'cx', 'cy', 'cz', 'preset'].map((id) => val(root, id));
    saves.offer = saves.list.at(-1); root.remove();

    const second = gated();
    const back = mountWith(second.client);
    await vi.waitFor(() => expect(back.querySelector<HTMLElement>('#resume')!.hidden).toBe(false)); // one resume prompt, nothing restored silently
    expect(back.querySelectorAll('#results tbody tr')).toHaveLength(0);
    back.querySelector<HTMLButtonElement>('#resume-go')!.click();
    await vi.waitFor(() => expect(back.querySelectorAll('#results tbody tr')).toHaveLength(3));
    expect(['exh', 'seed', 'modes', 'cx', 'cy', 'cz', 'preset'].map((id) => val(back, id))).toEqual(inputs.map((v) => (v === '1.5' ? '1.50' : v))); // the box shows two decimals
    expect(back.querySelector('#results tbody')!.textContent).toContain('-9.00');
    expect(back.querySelector('#results tbody')!.textContent).toContain('queued'); // l2 was only queued when the last save was written
    expect(run(back).textContent).toBe('Continue docking (2 left)');
    run(back).click();
    await vi.waitFor(() => expect(second.docked).toEqual(['l2'])); // the first unfinished ligand, not l1
    second.pend.get('l2')!.ok(-8);
    await vi.waitFor(() => expect(second.docked).toEqual(['l2', 'l3']));
    expect(run(back).textContent).toBe('Continue docking (1 left)'); // the counter is re-derived per result
  });

  it('the newest result is shown as it arrives; a manual pick is not overridden', async () => {
    const shown: string[] = [];
    const viewer = new Proxy({}, { get: (_, k: string) => (...a: unknown[]) => { if (k === 'showPoses') shown.push((a[0] as Array<{ row: { name: string } }>)[a[1] as number].row.name); return null; } }) as unknown as Viewer;
    const { pend, docked, client } = gated();
    const root = mountWith(client, viewer);
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(4));
    await readyToRun(root);
    run(root).click();
    await vi.waitFor(() => expect(docked).toEqual(['l1']));
    pend.get('l1')!.ok(-5);
    await vi.waitFor(() => expect(shown.at(-1)).toBe('l1')); // shown while l2 is already running
    await vi.waitFor(() => expect(docked).toEqual(['l1', 'l2']));
    pend.get('l2')!.ok(-9);
    await vi.waitFor(() => expect(shown.at(-1)).toBe('l2'));
    const rowOf = (name: string) => [...root.querySelectorAll<HTMLElement>('#results tbody tr')].find((tr) => tr.children[1].textContent === name)!;
    rowOf('l1').click(); // the user looks at another result
    expect(shown.at(-1)).toBe('l1');
    await vi.waitFor(() => expect(docked).toHaveLength(3));
    pend.get('l3')!.ok(-7);
    await vi.waitFor(() => expect(docked).toHaveLength(4)); // l3 has landed; the view stays on the user's pick
    expect(shown.at(-1)).toBe('l1');
    rowOf('l3').click(); // picking the newest result follows again
    pend.get('l4')!.bad(); // a failure never replaces the viewed pose
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 3 docked, 1 failed'));
    expect(root.querySelector('#results tbody')!.textContent).toContain('failed: wasm-st: boom');
  });

  it('Show last: only the newest pose is shown; a manual click turns it off, rows multi-select, turning it on clears the selection, a failure never replaces the view', async () => {
    const sets: string[][] = [];
    const viewer = new Proxy({}, { get: (_, k: string) => (...a: unknown[]) => { if (k === 'showPoses') sets.push((a[0] as Array<{ row: { name: string } }>).map((d) => d.row.name)); return null; } }) as unknown as Viewer;
    const { pend, docked, client } = gated();
    const root = mountWith(client, viewer);
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(4));
    await readyToRun(root);
    const pill = root.querySelector<HTMLElement>('#showlast')!;
    const rowOf = (name: string) => [...root.querySelectorAll<HTMLElement>('#results tbody tr')].find((tr) => tr.children[1].textContent === name)!;
    expect(pill.getAttribute('aria-pressed')).toBe('true');
    run(root).click();
    await vi.waitFor(() => expect(docked).toEqual(['l1']));
    pend.get('l1')!.ok(-5);
    await vi.waitFor(() => expect(docked).toEqual(['l1', 'l2']));
    pend.get('l2')!.ok(-9);
    await vi.waitFor(() => expect(sets.at(-1)).toEqual(['l2'])); // only the newest
    expect(rowOf('l2').classList.contains('sel') && rowOf('l2').getAttribute('aria-selected') === 'true').toBe(true);
    expect(rowOf('l1').classList.contains('sel')).toBe(false);
    rowOf('l1').click(); // first manual click: pill off, exactly that row
    expect(pill.getAttribute('aria-pressed')).toBe('false');
    expect(sets.at(-1)).toEqual(['l1']);
    rowOf('l2').click(); // multi-select
    expect(sets.at(-1)).toEqual(['l1', 'l2']);
    await vi.waitFor(() => expect(docked).toHaveLength(3));
    pend.get('l3')!.ok(-7);
    await vi.waitFor(() => expect(docked).toHaveLength(4));
    expect(sets.at(-1)).toEqual(['l1', 'l2']); // later results do not change the view
    pill.click(); // back on: selection cleared, newest shown
    expect(sets.at(-1)).toEqual(['l3']);
    expect(root.querySelectorAll('#results tr.sel')).toHaveLength(1);
    const n = sets.length;
    pend.get('l4')!.bad();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 3 docked, 1 failed'));
    expect(sets.slice(n).every((s) => s.join() === 'l3')).toBe(true); // the failed ligand never replaces it
    // the mode list decides what is shown: it overrides Show last and rows picked by clicking
    const modeOf = (name: string) => rowOf(name).querySelector<HTMLElement>('.pp button')!;
    modeOf('l1').click();
    expect([pill.getAttribute('aria-pressed'), sets.at(-1)]).toEqual(['false', ['l1']]);
    rowOf('l2').click(); expect(sets.at(-1)).toEqual(['l1', 'l2']);
    modeOf('l2').click(); expect(sets.at(-1)).toEqual(['l1', 'l2']); // already on screen: the picked rows stay
    modeOf('l3').click(); expect(sets.at(-1)).toEqual(['l3']);
  });

  /** A client where `bad` rejects on every backend of the ladder; the others dock. */
  const failing = (bad: string, seen: string[]) => ({ run: async (_r, lig, _p, b) => { seen.push(`${lig.name}@${b}`); if (lig.name === bad) throw new Error('no engine'); return outcome(-7); }, dispose: () => {} }) as DockingClient;

  it('a ligand that fails on every backend is marked failed and the run goes on: 2 results, 1 failed, counter at 0, state restores', async () => {
    const seen: string[] = [];
    const root = mountWith(failing('l2', seen));
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(3));
    await readyToRun(root);
    run(root).click();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toBe('Done: 2 docked, 1 failed on wasm-st'));
    expect(seen).toEqual(['l1@wasm-st', 'l2@wasm-st', 'l3@wasm-st']); // l3 was docked after l2 failed, and l2 once
    expect(lastSaved().map((r) => [r.name, r.poses.length, /^failed/.test(r.status)])).toEqual([['l1', 1, false], ['l2', 0, true], ['l3', 1, false]]);
    expect(root.querySelector('#results tbody')!.textContent).toContain('failed: wasm-st: no engine');
    saves.offer = saves.list.at(-1); root.remove();
    const back = mountWith(failing('l2', []));
    await vi.waitFor(() => expect(back.querySelector<HTMLElement>('#resume')!.hidden).toBe(false));
    back.querySelector<HTMLButtonElement>('#resume-go')!.click();
    await vi.waitFor(() => expect(back.querySelectorAll('#results tbody tr')).toHaveLength(3));
    expect(back.querySelector('#results tbody')!.textContent).toContain('failed: wasm-st: no engine'); // still failed after restore, not retried on its own
    saves.offer = null;
  });

  it('with two lanes a ligand failing on the whole ladder does not stop either lane', async () => {
    det.backend = 'webgl';
    const seen: string[] = [];
    const root = mountWith(failing('l2', seen));
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('#gpubtn')!.title).toContain('WebGL2'));
    upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(3));
    await vi.waitFor(() => expect(root.querySelectorAll('#results tbody tr')).toHaveLength(3));
    await readyToRun(root);
    run(root).click();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 2 docked, 1 failed'));
    expect(seen.filter((s) => s.startsWith('l2@')).length).toBeGreaterThan(1); // the ladder was walked once, not retried further
    expect(seen.filter((s) => s.startsWith('l1@') || s.startsWith('l3@'))).toHaveLength(2);
  });

  it('a ligand whose preparation fails is listed as failed, the others dock, and the summary counts it', async () => {
    det.badLig = 'l2';
    try {
      const seen: string[] = [];
      const root = mountWith(failing('none', seen));
      upload(root, 'rec', new File([PDB], 'rec.pdb')); upload(root, 'lig', ligs(3));
      await readyToRun(root);
      expect(root.querySelector('#results tbody')!.textContent).toContain('prepare failed: bad valence');
      run(root).click();
      await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toBe('Done: 2 docked, 1 failed on wasm-st'));
      expect(seen).toEqual(['l1@wasm-st', 'l3@wasm-st']);
    } finally { det.badLig = ''; }
  });

  it('Save to file falls back to download when showSaveFilePicker rejects, and Export PyMOL session exports ligand_affinity objects', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const ligand: Ligand = { name: 'CHEMBL1', atoms: [{ type: 'C_H', ad: 'C', charge: 0, x: 1, y: 2, z: 3 }, { type: 'O_DA', ad: 'OA', charge: 0, x: 2.4, y: 2, z: 3 }], rotatableBonds: [] };
    const result: DockResult = { backend: 'wasm-st', poses: [{ coords: new Float32Array([1, 2, 3, 2.4, 2, 3]), affinity: -8.75, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 12 };
    mountPanel(root, brokenViewer([]), { run: async () => ({ ligand, result }), dispose: () => {} });
    const csvBtn = root.querySelector<HTMLButtonElement>('#expcsv')!;
    const pymolBtn = root.querySelector<HTMLButtonElement>('#exppymol')!;
    expect(root.querySelector('#expsdf')).toBeNull();
    expect(root.querySelector('#exppdbqt')).toBeNull();
    expect(csvBtn.disabled).toBe(true);
    expect(pymolBtn.disabled).toBe(true);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', new File([LIG], 'CHEMBL1.pdbqt'));
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(pymolBtn.disabled).toBe(false));
    expect(csvBtn.disabled).toBe(false);

    const downloads: Array<{ name: string; text: string }> = [];
    let lastBlob: Blob | null = null;
    const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (b: Blob) => { lastBlob = b; return 'blob:dl'; };
    URL.revokeObjectURL = () => {};
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (lastBlob) void lastBlob.text().then((t) => downloads.push({ name: this.download, text: t }));
    });
    const win = window as unknown as { showSaveFilePicker?: () => Promise<never> };
    const origPicker = win.showSaveFilePicker;
    win.showSaveFilePicker = async () => { throw new DOMException('Must be handling a user gesture', 'SecurityError'); };
    try {
      root.querySelector<HTMLButtonElement>('#session')!.click();
      await vi.waitFor(() => expect(downloads.some((d) => d.name.endsWith('.json'))).toBe(true));
      expect(root.querySelector('#storenote')!.textContent).toContain('Downloaded vinatogether-session-');
      const savedJson = JSON.parse(downloads.find((d) => d.name.endsWith('.json'))!.text);
      expect(savedJson.format).toBe('webdock-session/1');

      pymolBtn.click();
      await vi.waitFor(() => expect(downloads.some((d) => d.name.endsWith('.p1m'))).toBe(true));
      const p1m = downloads.find((d) => d.name.endsWith('.p1m'))!.text;
      expect(p1m).toContain('load_embedded receptor');
      expect(p1m).toContain('load_embedded CHEMBL1_-8.75');
    } finally {
      win.showSaveFilePicker = origPicker;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
    }
  });

  it('keeps #stage calm and progress monotonic when multiple lanes report interleaved progress', async () => {
    det.backend = 'webgpu';
    const root = document.createElement('div');
    const ligand: Ligand = { name: 'L', atoms: [{ type: 'C_H', ad: 'C', charge: 0, x: 1, y: 2, z: 3 }], rotatableBonds: [] };
    const doneRes = (backend: Backend): DockResult => ({ backend, poses: [{ coords: new Float32Array([1, 2, 3]), affinity: -7.5, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 10 });
    const cbs: Array<{ onProgress?: (f: number, s: string) => void; resolve: () => void }> = [];
    const client: DockingClient = {
      run: (_rec, _lig, _p, backend, onProgress) => new Promise((res) => {
        cbs.push({ onProgress, resolve: () => res({ ligand, result: doneRes(backend) }) });
      }),
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'ZINC_LONG_ALPHA.pdbqt'), new File([LIG], 'ZINC_LONG_BETA.pdbqt')]);
    await readyToRun(root);
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(cbs).toHaveLength(2));
    const progEl = root.querySelector<HTMLProgressElement>('#prog')!;
    const stageEl = root.querySelector<HTMLElement>('#stage')!;
    cbs[0].onProgress?.(0.8, 'docking');
    const firstVal = progEl.value;
    cbs[1].onProgress?.(0.1, 'docking');
    expect(progEl.value).toBeGreaterThanOrEqual(firstVal);
    expect(stageEl.textContent).toBe('Docking 0 / 2 (2 active)');
    cbs[0].onProgress?.(0.9, 'docking');
    expect(stageEl.textContent).toBe('Docking 0 / 2 (2 active)');
    cbs.forEach((c) => c.resolve());
    await vi.waitFor(() => expect(stageEl.textContent).toContain('Done: 2 docked'));
  });

  it('keeps WebGPU active for subsequent ligands when one ligand hits a per-ligand GPU cap (R6-2)', async () => {
    det.backend = 'webgpu';
    const root = document.createElement('div');
    document.body.append(root);
    const ligand: Ligand = { name: 'L', atoms: [{ type: 'C_H', ad: 'C', charge: 0, x: 1, y: 2, z: 3 }], rotatableBonds: [] };
    const seen: Array<[string, Backend]> = [];
    const client: DockingClient = {
      run: async (_rec, lig, _p, backend) => {
        seen.push([lig.name, backend]);
        if (lig.name === 'big_peptide' && (backend === 'webgpu' || backend === 'webgl')) {
          throw new Error('webgpu: ligand has 36 torsions, max 32');
        }
        return { ligand, result: { backend, poses: [{ coords: new Float32Array([1, 2, 3]), affinity: -7.5, rmsdLower: 0, rmsdUpper: 0 }], elapsedMs: 10 } };
      },
      dispose: () => {},
    };
    mountPanel(root, brokenViewer([]), client);
    upload(root, 'rec', new File([PDB], 'rec.pdb'));
    upload(root, 'lig', [new File([LIG], 'big_peptide.pdbqt'), new File([LIG], 'small_drug.pdbqt')]);
    await readyToRun(root);
    // Turn CPU lane off so both ligands sequentially run through the GPU lane
    root.querySelector<HTMLButtonElement>('#cpubtn')!.click();
    root.querySelector<HTMLButtonElement>('#run')!.click();
    await vi.waitFor(() => expect(root.querySelector('#stage')!.textContent).toContain('Done: 2 docked'));
    // big_peptide fell back to wasm-st, while small_drug STILL ran on webgpu!
    expect(seen.some(([n, b]) => n === 'big_peptide' && b === 'wasm-st')).toBe(true);
    expect(seen.some(([n, b]) => n === 'small_drug' && b === 'webgpu')).toBe(true);
    expect(root.querySelector('#runtime')!.textContent).toContain('Total compute in 1 device:');
  });
});
