// dock.worker: kinds `init` {backend}, `dock` DockRequest, `scorePose` {grids, ligand, coords}. CONTRACT.md section 2.
import type { DockRequest, DockingEngine, GridSet, Ligand, ReceptorAtoms, WorkerReply, WorkerRequest } from '../core/types';

let engine: DockingEngine | null = null;

// Dynamic imports: backend is chosen at runtime; load only that engine (Wasm glue / WebGPU code).
async function makeEngine(backend: string, maxThreads?: number): Promise<DockingEngine> {
  if (backend === 'webgpu') {
    const { WebGPUEngine } = await import('../engines/webgpu/engine');
    return new WebGPUEngine();
  }
  if (backend === 'webgl') {
    const { WebGLEngine } = await import('../engines/webgl/engine');
    return new WebGLEngine();
  }
  if (backend === 'wasm-st' || backend === 'wasm-mt') {
    const { WasmEngine } = await import('../engines/wasm/engine');
    return new WasmEngine(backend, undefined, maxThreads);
  }
  throw new Error(`unknown backend ${backend}`);
}

async function handle(req: WorkerRequest, reply: (r: WorkerReply, transfer?: Transferable[]) => void) {
  switch (req.kind) {
    case 'init': {
      const p = req.payload as { backend: string; receptor?: ReceptorAtoms; maxThreads?: number };
      engine?.dispose();
      engine = await makeEngine(p.backend, p.maxThreads);
      await engine.init(p.receptor);
      return {};
    }
    case 'dock': {
      if (!engine) throw new Error('dock before init');
      return engine.dock(req.payload as DockRequest, (progress) => reply({ id: req.id, ok: true, payload: { progress } }));
    }
    case 'scorePose': {
      if (!engine) throw new Error('scorePose before init');
      const p = req.payload as { grids: GridSet; ligand: Ligand; coords: Float32Array };
      return { score: await engine.scorePose(p.grids, p.ligand, p.coords) };
    }
    default:
      throw new Error(`unknown kind ${req.kind}`);
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const post = (r: WorkerReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);
  try {
    const payload = await handle(req, post);
    post({ id: req.id, ok: true, payload });
  } catch (e) {
    post({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
