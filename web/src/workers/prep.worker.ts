/// <reference lib="webworker" />
// Prep worker (CONTRACT.md section 2). kinds:
//   parseLigand    {format:'pdbqt'|'sdf'|'mol2'|'pdb', text, name?}      -> LigandResult
//   parseReceptor  {text}  (pdbqt; stored in this worker)                -> ReceptorSummary
//   buildGrids     {box:{center,size}, types?, spacing?} (uses stored receptor) -> GridSet & {receptor:{xyz:Float32Array(3n), types:Uint8Array(n), typeNames:string[]}}
//   prepare        {receptor:{text, format?}, ligand:LigandInput, box}  -> {grids, receptor:{xyz,types,typeNames}, ligand, numTors, warnings}
// Large arrays are moved as Transferables.
//
// Format decision: RDKit.js (@rdkit/rdkit 2026.9.2, BSD-3, 7.4 MB wasm / 2.4 MB gzip) reads only molblock/SMILES/JSON
// (not mol2, not pdb) and ships no Gasteiger charges or AutoDock typing. So .sdf/.mol2/.pdb are parsed natively
// (src/prep/molecule.ts); SMILES, protonation at pH 7.4 and 3D generation go through Open Babel Wasm in the tools
// worker (tools/build-obabel.sh) and arrive here as a molfile. A receptor PDB (format 'pdb') must carry hydrogens
// (Prepare button output) and is typed by src/prep/protonate.ts.
import type { WorkerReply, WorkerRequest } from '../core/types';
import { buildGridsReply, gridTypesFor, parseLigand, parseReceptorPdbqt, prepareGrids, summarizeReceptor, transferablesOf, type BuildGridsInput, type LigandInput } from '../prep/api';
import type { Receptor } from '../prep/pdbqt';

let receptor: Receptor | null = null;

const ligandBuffers = (r: ReturnType<typeof parseLigand>) => r.ligand.rotatableBonds.map((b) => b.moves.buffer as ArrayBuffer);

function handle(req: WorkerRequest): { payload: unknown; transfer: ArrayBuffer[] } {
  switch (req.kind) {
    case 'parseLigand': {
      const r = parseLigand(req.payload as LigandInput);
      return { payload: r, transfer: ligandBuffers(r) };
    }
    case 'parseReceptor': {
      receptor = parseReceptorPdbqt((req.payload as { text: string }).text);
      return { payload: summarizeReceptor(receptor), transfer: [] };
    }
    case 'buildGrids': {
      if (!receptor) throw new Error('buildGrids before parseReceptor');
      const p = req.payload as BuildGridsInput;
      const g = buildGridsReply(receptor, p);
      return { payload: g, transfer: transferablesOf(g) };
    }
    case 'prepare': {
      const p = req.payload as { receptor: { text: string; format?: string }; ligand: LigandInput; box: BuildGridsInput['box']; spacing?: number };
      const r = parseLigand(p.ligand);
      const { receptor: atoms, ...grids } = prepareGrids(p.receptor, p.box, gridTypesFor(r.ligand), p.spacing);
      return { payload: { grids, receptor: atoms, ...r }, transfer: [...transferablesOf({ ...grids, receptor: atoms }), ...ligandBuffers(r)] };
    }
    default:
      throw new Error(`unknown kind ${req.kind}`);
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { id } = e.data;
  try {
    const { payload, transfer } = handle(e.data);
    (self as DedicatedWorkerGlobalScope).postMessage({ id, ok: true, payload } satisfies WorkerReply, transfer);
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies WorkerReply);
  }
};
