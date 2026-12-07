import { describe, expect, it } from 'vitest';
import { decodeState, encodeState, okPoses, pendingRows, sharedInputs, type RunState } from './resume';
import type { RunSettings } from './session';

const box = { center: [1, 2, 3] as [number, number, number], size: [25, 25, 25] as [number, number, number] };
const run: RunSettings = { engine: 'wasm-mt', version: 'quick', quickShare: 0.2, exhaustiveness: 8, seed: 42, numModes: 9, box, prepared: true, environment: '', startedAt: '2026-01-01T00:00:00Z' };
const recMol = { name: 'rec', format: 'pdb', text: 'x', smiles: '' };
const mol = { name: 'a', format: 'sdf', text: 'x', smiles: '' };
const ligand = { name: 'a', atoms: [{ x: 0, y: 0, z: 0, type: 'C_H', ad: 'C', charge: 0 }], rotatableBonds: [{ a: 0, b: 0, moves: Uint32Array.of(0) }] };
const pose = { coords: Float32Array.of(0.1, -7.123456, 3e-7), affinity: -5.9, rmsdLower: 0, rmsdUpper: 0 };
const row = (done: boolean) => ({ name: 'a', smiles: '', mol, ligand: done ? ligand : null, poses: done ? [pose] : [], input: 'x', inputFormat: 'sdf', secs: done ? 1 : null, status: '' });
const state = (): RunState => ({ v: 1, saved: '', raw: recMol, receptor: recMol, smilesText: '', prepared: true, preset: 'quick', exhaustiveness: 8, seed: 42, numModes: 9, box, rows: [row(true), row(false)], lastRun: run });

describe('session resume', () => {
  it('round-trips through the session file with exact pose coordinates and typed arrays', () => {
    const back = decodeState(JSON.parse(JSON.stringify({ resume: encodeState(state()) })));
    expect(back.rows[0].poses[0].coords).toEqual(pose.coords);
    expect(back.rows[0].ligand!.rotatableBonds[0].moves).toEqual(Uint32Array.of(0));
    expect(back.lastRun).toEqual(run);
  });

  it('keeps each ligand\'s start and finish time through the session file without changing the shared-run link', () => {
    const t = { t0: '2026-01-01T10:00:00.000Z', t1: '2026-01-01T10:00:05.000Z' };
    const timed = { ...state(), rows: [{ ...row(true), ...t }, row(false)] };
    const back = decodeState(JSON.parse(JSON.stringify({ resume: encodeState(timed) })));
    expect([back.rows[0].t0, back.rows[0].t1]).toEqual([t.t0, t.t1]);
    expect(sharedInputs(timed)).toBe(sharedInputs(state()));
    // a run shared before any docking: its rows get t1 before t0 afterwards, or have neither; the link must stay the same
    const { t0: _a, t1: _b, ...bare } = row(true) as ReturnType<typeof row> & { t0?: unknown; t1?: unknown };
    const swapped = { ...state(), rows: [{ ...bare, t1: null, t0: null }, row(false)] }, none = { ...state(), rows: [bare, row(false)] };
    expect([sharedInputs(swapped), sharedInputs(none as unknown as RunState)]).toEqual([sharedInputs(state()), sharedInputs(state())]);
  });

  it('rejects files that cannot be continued', () => {
    expect(() => decodeState({ format: 'webdock-session/1' })).toThrow(/no resume data/);
    expect(() => decodeState(null)).toThrow(/no resume data/);
    const bad = encodeState(state()) as { rows: { poses: { coords: unknown }[] }[] };
    bad.rows[0].poses[0].coords = { $f32: [1, 2] }; // pose shorter than the ligand
    expect(() => decodeState({ resume: bad })).toThrow(/damaged/);
    expect(() => decodeState({ resume: { ...(encodeState(state()) as object), box: { center: [0, 0], size: [1, 1, 1] } } })).toThrow(/damaged/);
  });

  it('continues only an unfinished run with unchanged settings', () => {
    const rows = [row(true), row(false), { ...row(false), mol: null }]; // docked, waiting, failed to prepare
    expect(pendingRows(rows, run, run)).toEqual([rows[1]]);
    const elsewhere: RunSettings = { ...run, engine: 'webgl', startedAt: 'later' }; // another machine or engine still continues
    expect(pendingRows(rows, run, elsewhere)).toEqual([rows[1]]);
    expect(pendingRows(rows, run, { ...run, seed: 7 })).toEqual([]);
    expect(pendingRows(rows, run, { ...run, wideMode: true })).toEqual([]);
    expect(pendingRows(rows, run, { ...run, box: { ...box, size: [30, 25, 25] } })).toEqual([]);
    expect(pendingRows(rows, null, run)).toEqual([]);
    expect(pendingRows([row(true)], run, run)).toEqual([]); // finished run: Run docks everything again
    expect(pendingRows([row(false)], run, run)).toEqual([]); // nothing docked yet
  });

  it('refuses poses the viewer or the table could not show: untyped atoms, non-finite coordinates', () => {
    expect(okPoses(ligand, [pose])).toBe(true);
    expect(okPoses({ ...ligand, atoms: [{ x: 0, y: 0, z: 0 }] } as never, [pose])).toBe(false);
    expect(okPoses(ligand, [{ ...pose, coords: Float32Array.of(0, 1e39, 0) }])).toBe(false); // 1e39 is Infinity as f32
    expect(okPoses(ligand, [{ ...pose, coords: Float32Array.of(0, 0) }])).toBe(false);
  });

  it('the shared inputs text ignores results, save time and GPU choice, but not settings', () => {
    const later = { ...state(), saved: '2026-02-02', gpu: true, lastRun: null, rows: [row(false), row(false)] };
    expect(sharedInputs(later)).toBe(sharedInputs(state()));
    expect(sharedInputs({ ...state(), seed: 7 })).not.toBe(sharedInputs(state()));
    expect(sharedInputs({ ...state(), sticks: false, pocket: 2, pockets: [] })).toBe(sharedInputs(state())); // display state only
    const typed = { ...state(), box: { center: [1.004, 2, 3] as [number, number, number], size: [25, 25, 25] as [number, number, number] } };
    expect(sharedInputs(typed)).toBe(sharedInputs({ ...state(), box: { ...box, center: [1, 2, 3] } })); // typed at 3 decimals, restored at 2
  });
});
