// WebGL2 docking engine: same Vina Monte-Carlo/BFGS search as the WebGPU engine, one chain per vertex invocation (f32).
// WebGL2 is on by default in every current browser on every OS/GPU, so this is the GPU path that needs no flags or install.
// Parity with the Wasm engine is a tolerance (CONTRACT.md section 0), never identity.
import type { DockRequest, DockResult, DockingEngine, GridSet, Ligand, ReceptorAtoms } from '../../core/types';
import vertSource from './search.vert?raw';
import { directInter } from '../webgpu/directScore';
import { buildLigandTables, torsionDivisor, type LigandTables } from '../webgpu/ligandModel';
import { clusterPosesLazy, gpuChainsPerExh, gridCacheKey, ligandXs, normaliseReceptor, stepsPerChain } from '../shared';

export interface WebGLEngineOptions {
  /** Vertex shader source; default `search.vert` through Vite (`?raw`). */
  shaderSource?: string;
  /** Injected WebGL2 context (tests); default: a new OffscreenCanvas / canvas context. */
  gl?: WebGL2RenderingContext;
  chainsPerExhaustiveness?: number;
  stepsPerChain?: number;
  /** Target wall time of one draw (ms); keeps the GPU watchdog and the tab happy. */
  dispatchMs?: number;
  /** Optional ceiling on chains x steps in one draw (default none: the measured draw time sets the size). */
  maxWorkPerDraw?: number;
  /** Rescore with qvina's r^2 step table (default true) instead of the exact pair energy. */
  qvinaTable?: boolean;
  /** Allow a software renderer (tests only); default refuses it. */
  allowSoftware?: boolean;
}

export const SOFTWARE_GL = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|microsoft.*basic|microsoft.*warp/i;
const SMALL_W = 1024;  // data-texture width (matches `at1k` in the shader)
const GRID_W = 4096;   // grid-texture width (matches GW in the shader)
const UNIT = { grid: 0, atomF: 1, atomI: 2, frame: 3, pairs: 4, state: 5, coords: 6 } as const;

/** Floats per chain in the captured state: 2 confs + energies + rng halves, padded to whole vec4 varyings. */
const padState = (cs: number) => Math.ceil((2 * cs + 4) / 4) * 4;
interface Prog { prog: WebGLProgram; loc: Map<string, WebGLUniformLocation | null> }
interface Programs { mc: Prog; fin: Prog; score?: Prog; ss: number; consts: string }
type Gl = WebGL2RenderingContext;

/** Open a WebGL2 context; null when the browser/GPU does not offer a hardware one.
 *  `workerOnly`: require OffscreenCanvas (what dock.worker.ts actually uses; avoids false positives on Safari/old Firefox). */
export function openGl(allowSoftware = false, workerOnly = false): { gl: Gl; renderer: string } | { error: string } {
  const attrs: WebGLContextAttributes = { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: !allowSoftware };
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : !workerOnly && typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (!canvas) return { error: workerOnly ? 'OffscreenCanvas not available for worker WebGL2' : 'no canvas available' };
  const gl = canvas.getContext('webgl2', attrs) as Gl | null;
  if (!gl) return { error: 'WebGL2 not available (or only a software renderer)' };
  const d = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  if (!allowSoftware && SOFTWARE_GL.test(renderer)) return { error: `software renderer (${renderer})` };
  if (gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) < 7) return { error: 'too few vertex texture units' };
  return { gl, renderer };
}

export class WebGLEngine implements DockingEngine {
  readonly backend = 'webgl' as const;
  private gl?: Gl;
  private rendererName = 'unknown';
  private lost = false;
  private readonly opts: WebGLEngineOptions;
  private programs = new Map<string, Promise<Programs>>();
  private cachedGrid?: { key: string; tex: WebGLTexture };
  private receptor?: ReceptorAtoms;
  private lastWork = 64;

  constructor(opts: WebGLEngineOptions = {}) { this.opts = opts; }

  get adapter(): string { return this.rendererName; }

  async init(receptor?: ReceptorAtoms): Promise<void> {
    this.receptor = receptor && normaliseReceptor(receptor);
    if (this.opts.gl) { this.gl = this.opts.gl; this.rendererName = 'injected'; return; }
    const r = openGl(this.opts.allowSoftware);
    if ('error' in r) throw new Error(`WebGL init failed: ${r.error}`);
    this.gl = r.gl;
    this.rendererName = r.renderer;
    (r.gl.canvas as EventTarget).addEventListener('webglcontextlost', () => { this.lost = true; });
  }

  dispose(): void {
    const gl = this.gl;
    if (this.cachedGrid) { gl?.deleteTexture(this.cachedGrid.tex); this.cachedGrid = undefined; }
    for (const p of this.programs.values()) void p.then((x) => { for (const y of [x.mc, x.fin, ...(x.score ? [x.score] : [])]) gl?.deleteProgram(y.prog); }, () => {});
    this.programs.clear();
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = undefined;
  }

  private ctx(): Gl {
    if (!this.gl) throw new Error('WebGL engine not initialised (call init())');
    if (this.lost || this.gl.isContextLost()) throw new Error('WebGL context lost; create a new engine');
    return this.gl;
  }

  /** Sends one program to the driver without asking for the result: asking makes the browser's GPU process wait for the compiler. */
  private compile(gl: Gl, consts: string, mode: number, nOut: number): { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader } {
    const nv = Math.ceil(nOut / 4), rn = nv * 4;
    const names = Array.from({ length: nv }, (_, i) => `vo${i}`);
    const emit = names.map((n, i) => `${n} = vec4(res[${4 * i}], res[${4 * i + 1}], res[${4 * i + 2}], res[${4 * i + 3}]);`).join(' ');
    consts += `${names.map((n) => `out vec4 ${n};`).join('\n')}\n#define RN ${rn}\n#define EMIT ${emit}\n`;
    const head = `#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp usampler2D;\n#define MODE ${mode}\n${consts}`;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = sh(gl.VERTEX_SHADER, head + (this.opts.shaderSource ?? vertSource));
    const fs = sh(gl.FRAGMENT_SHADER, '#version 300 es\nprecision lowp float;\nout vec4 o;\nvoid main() { o = vec4(0.0); }\n');
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.transformFeedbackVaryings(prog, names, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(prog);
    return { prog, vs, fs };
  }

  private async getPrograms(t: LigandTables, needScore = false): Promise<Programs> {
    const gl = this.ctx();
    const naCap = Math.max(16, Math.ceil(t.natoms / 16) * 16);
    const ntCap = t.ntors <= 4 ? 4 : t.ntors <= 8 ? 8 : t.ntors <= 16 ? 16 : 32;
    const ss = padState(7 + ntCap);
    const limit = gl.getParameter(gl.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS) as number;
    if (ss > limit) throw new Error(`WebGL: ${t.ntors} torsions need ${ss} state floats per chain but this GPU captures ${limit}`);
    const consts = `const int NA_CAP = ${naCap};\nconst int NT_CAP = ${ntCap};\n` +
      `const int DOF_CAP = ${6 + ntCap};\nconst int CS_CAP = ${7 + ntCap};\nconst int SS = ${ss};\n`;
    let p = this.programs.get(consts);
    if (!p) {
      if (this.programs.size >= 32) {
        const first = this.programs.keys().next().value;
        if (first) {
          const old = this.programs.get(first);
          this.programs.delete(first);
          void old?.then((x) => { for (const y of [x.mc, x.fin, ...(x.score ? [x.score] : [])]) gl.deleteProgram(y.prog); }, () => {});
        }
      }
      p = this.build(gl, consts, ss);
      this.programs.set(consts, p);
    }
    const progs = await p;
    if (needScore && !progs.score) {
      progs.score = (await this.finishCompile(gl, [this.compile(gl, consts, 2, 2)]))[0];
    }
    return progs;
  }

  private async finishCompile(gl: Gl, made: Array<{ prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader }>): Promise<Prog[]> {
    const ext = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    const out: Prog[] = [];
    for (const m of made) {
      // bounded (2 min): a lost context answers null for ever; without the extension the status query below simply blocks as before
      if (ext) for (let i = 0; i < 30000 && !gl.getProgramParameter(m.prog, ext.COMPLETION_STATUS_KHR) && !gl.isContextLost(); i++) await new Promise(r => setTimeout(r, 4));
      if (!gl.getProgramParameter(m.prog, gl.LINK_STATUS)) {
        if (gl.isContextLost()) throw new Error('WebGL context lost during shader compile');
        throw new Error(gl.getShaderParameter(m.vs, gl.COMPILE_STATUS) ? `GLSL link failed: ${gl.getProgramInfoLog(m.prog)}` : `GLSL compile failed: ${gl.getShaderInfoLog(m.vs)}`);
      }
      gl.deleteShader(m.vs); gl.deleteShader(m.fs);
      gl.useProgram(m.prog);
      for (const [n, u] of Object.entries({ u_grid: UNIT.grid, u_atomF: UNIT.atomF, u_atomI: UNIT.atomI, u_frame: UNIT.frame, u_pairs: UNIT.pairs, u_state: UNIT.state, u_coords: UNIT.coords }))
        gl.uniform1i(gl.getUniformLocation(m.prog, n), u);
      out.push({ prog: m.prog, loc: new Map() });
    }
    return out;
  }

  /**
   * The search + finalize programs of one bucketed ligand shape (score program compiled lazily only if needed).
   */
  private async build(gl: Gl, consts: string, ss: number): Promise<Programs> {
    const out = await this.finishCompile(gl, [this.compile(gl, consts, 0, ss), this.compile(gl, consts, 1, 2)]);
    return { mc: out[0], fin: out[1], ss, consts };
  }

  private uni(gl: Gl, p: Prog, name: string): WebGLUniformLocation | null {
    let l = p.loc.get(name);
    if (l === undefined) { l = gl.getUniformLocation(p.prog, name); p.loc.set(name, l); }
    return l;
  }

  private tex(gl: Gl, unit: number, internal: number, format: number, type: number, w: number, h: number, data: ArrayBufferView | null): WebGLTexture {
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (w > max || h > max) throw new Error(`WebGL: texture ${w}x${h} exceeds MAX_TEXTURE_SIZE ${max}; use a smaller box or fewer chains`);
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    return t;
  }

  /** Persistent RGBA32F grid texture (4x larger blind-box capacity than R32F), cached across ligands. */
  private bindGridTex(gl: Gl, grids: GridSet): void {
    if (grids.dims.some((d) => !Number.isInteger(d) || d < 2) || !(grids.spacing > 0) || !grids.origin.every(Number.isFinite))
      throw new Error('WebGL2: grid needs >= 2 points per axis, finite origin, and spacing > 0');
    const npts = grids.dims[0] * grids.dims[1] * grids.dims[2];
    const key = gridCacheKey(grids, this.receptor);
    if (this.cachedGrid?.key === key) {
      gl.activeTexture(gl.TEXTURE0 + UNIT.grid);
      gl.bindTexture(gl.TEXTURE_2D, this.cachedGrid.tex);
      return;
    }
    const total = grids.maps.length * npts;
    const gh = Math.max(1, Math.ceil(total / (4 * GRID_W)));
    const gdata = new Float32Array(4 * GRID_W * gh);
    grids.maps.forEach((m, i) => { if (m.length !== npts) throw new Error(`grid map ${i} has ${m.length} values, expected ${npts}`); gdata.set(m, i * npts); });
    if (this.cachedGrid) gl.deleteTexture(this.cachedGrid.tex);
    const tex = this.tex(gl, UNIT.grid, gl.RGBA32F, gl.RGBA, gl.FLOAT, GRID_W, gh, gdata);
    this.cachedGrid = { key, tex };
  }

  /** Static data textures for one (grid, ligand) pair, bound to their units; receptor grid texture is cached persistently. */
  private upload(gl: Gl, grids: GridSet, t: LigandTables) {
    this.bindGridTex(gl, grids);
    const rows = (n: number) => Math.max(1, Math.ceil(n / SMALL_W));
    const n = t.natoms;
    const af = new Float32Array(4 * SMALL_W * rows(n)), ai = new Uint32Array(4 * SMALL_W * rows(n));
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < 3; d++) af[4 * i + d] = t.local[3 * i + d];
      af[4 * i + 3] = t.radius[i];
      ai[4 * i] = t.owner[i]; ai[4 * i + 1] = t.gtype[i] + 1; ai[4 * i + 2] = t.flags[i]; ai[4 * i + 3] = t.mask[i];
    }
    const fr = new Float32Array(4 * SMALL_W * rows(2 * t.ntors));
    for (let k = 0; k < t.ntors; k++) {
      for (let d = 0; d < 3; d++) { fr[8 * k + d] = t.relOrigin[3 * k + d]; fr[8 * k + 4 + d] = t.relAxis[3 * k + d]; }
      fr[8 * k + 3] = t.parent[k];
    }
    const np = t.pairs.length / 2;
    const pr = new Uint32Array(4 * SMALL_W * rows(np));
    for (let p = 0; p < np; p++) { pr[4 * p] = t.pairs[2 * p]; pr[4 * p + 1] = t.pairs[2 * p + 1]; }
    return [
      this.tex(gl, UNIT.atomF, gl.RGBA32F, gl.RGBA, gl.FLOAT, SMALL_W, rows(n), af),
      this.tex(gl, UNIT.atomI, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, SMALL_W, rows(n), ai),
      this.tex(gl, UNIT.frame, gl.RGBA32F, gl.RGBA, gl.FLOAT, SMALL_W, rows(2 * t.ntors), fr),
      this.tex(gl, UNIT.pairs, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, SMALL_W, rows(np), pr),
    ];
  }

  private setCommon(gl: Gl, p: Prog, req: { grids: GridSet; box?: DockRequest['box'] }, t: LigandTables, o: { seed: number; offset: number; steps: number; bfgs: number }) {
    const g = req.grids;
    const gs: [number, number, number] = [g.spacing * (g.dims[0] - 1), g.spacing * (g.dims[1] - 1), g.spacing * (g.dims[2] - 1)];
    const gc: [number, number, number] = [g.origin[0] + gs[0] / 2, g.origin[1] + gs[1] / 2, g.origin[2] + gs[2] / 2];
    const c = req.box?.center ?? gc, s = req.box?.size ?? gs;
    const u = (n: string) => this.uni(gl, p, n);
    gl.uniform1ui(u('u_seed'), o.seed >>> 0); gl.uniform1ui(u('u_offset'), o.offset);
    gl.uniform1i(u('u_steps'), o.steps); gl.uniform1i(u('u_npts'), g.dims[0] * g.dims[1] * g.dims[2]); gl.uniform1i(u('u_bfgs'), o.bfgs);
    gl.uniform1i(u('u_na'), t.natoms); gl.uniform1i(u('u_nt'), t.ntors); gl.uniform1i(u('u_np'), t.pairs.length / 2);
    gl.uniform3f(u('u_lo'), c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2);
    gl.uniform3f(u('u_hi'), c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2);
    gl.uniform3f(u('u_origin'), g.origin[0], g.origin[1], g.origin[2]);
    gl.uniform3f(u('u_dims'), g.dims[0], g.dims[1], g.dims[2]);
    gl.uniform1f(u('u_temp'), 1.2); gl.uniform1f(u('u_amp'), 2.0);   // temperature, mutation amplitude (monte_carlo.h)
    gl.uniform1f(u('u_slope'), 1e6); gl.uniform1f(u('u_cap'), 10);   // out-of-grid slope (main.cpp), hunt_cap
    gl.uniform1f(u('u_inv'), 1 / g.spacing); gl.uniform1f(u('u_spacing'), g.spacing); gl.uniform1f(u('u_gyr'), t.gyration);
  }

  private feedbackBuffer(gl: Gl, floats: number): WebGLBuffer {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, b);
    gl.bufferData(gl.COPY_WRITE_BUFFER, Math.max(16, floats * 4), gl.DYNAMIC_COPY);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); // a buffer bound to any other target makes every transform-feedback draw fail (INVALID_OPERATION)
    return b;
  }

  /** One draw of vertices `first .. first+n` captured into `buf` at the same offset (`stride` floats per vertex). */
  private draw(gl: Gl, p: Prog, buf: WebGLBuffer, n: number, first = 0, stride = 0) {
    gl.useProgram(p.prog);
    gl.enable(gl.RASTERIZER_DISCARD);
    if (first) gl.bindBufferRange(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buf, first * stride * 4, n * stride * 4);
    else gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buf);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, first, n);
    gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.disable(gl.RASTERIZER_DISCARD);
  }

  private read(gl: Gl, buf: WebGLBuffer, floats: number): Float32Array {
    const out = new Float32Array(floats);
    gl.bindBuffer(gl.COPY_READ_BUFFER, buf);
    gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, out);
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    return out;
  }

  /** Longest fence wait this browser allows inside the driver, capped at 2 ms; 0 where only polling is allowed. */
  private maxWaitNs(gl: Gl): number {
    return this.waitNs ??= Math.min(2e6, Number(gl.getParameter(gl.MAX_CLIENT_WAIT_TIMEOUT_WEBGL)) || 0);
  }
  private waitNs?: number;

  private check(gl: Gl, what: string) {
    if (this.lost || gl.isContextLost()) throw new Error(`WebGL context lost during ${what}`);
    const e = gl.getError();
    if (e !== gl.NO_ERROR) throw new Error(`WebGL error 0x${e.toString(16)} during ${what}`);
  }

  /** [E_inter + E_intra, E_intra] of fixed lab coordinates, scored on the grid maps. */
  private async rawScore(grids: GridSet, t: LigandTables, coords: Float32Array): Promise<[number, number]> {
    const gl = this.ctx();
    if (coords.length !== 3 * t.natoms) throw new Error(`scorePose: expected ${3 * t.natoms} coords, got ${coords.length}`);
    const progs = await this.getPrograms(t, true);
    const texs = this.upload(gl, grids, t);
    const rows = Math.max(1, Math.ceil(t.natoms / SMALL_W));
    const cd = new Float32Array(4 * SMALL_W * rows);
    for (let i = 0; i < t.natoms; i++) for (let d = 0; d < 3; d++) cd[4 * i + d] = coords[3 * i + d];
    texs.push(this.tex(gl, UNIT.coords, gl.RGBA32F, gl.RGBA, gl.FLOAT, SMALL_W, rows, cd));
    // sampler units 5 (state) needs a texture bound even though MODE 2 does not read it
    texs.push(this.tex(gl, UNIT.state, gl.R32F, gl.RED, gl.FLOAT, 1, 1, new Float32Array(1)));
    gl.useProgram(progs.score!.prog);
    this.setCommon(gl, progs.score!, { grids }, t, { seed: 0, offset: 0, steps: 0, bfgs: 0 });
    const buf = this.feedbackBuffer(gl, 2);
    this.draw(gl, progs.score!, buf, 1);
    const r = this.read(gl, buf, 2);
    this.check(gl, 'scorePose');
    gl.deleteBuffer(buf); for (const x of texs) gl.deleteTexture(x);
    return [r[0], r[1]];
  }

  /** Vina score_only: (E_inter + E_intra - E_intra) / (1 + w * num_tors / 5) of the given pose, i.e. grid (inter) energy only. */
  async scorePose(grids: GridSet, ligand: Ligand, coords: Float32Array): Promise<number> {
    const t = buildLigandTables(ligand, grids);
    if (this.receptor) return directInter(this.receptor, ligandXs(t), coords, this.opts.qvinaTable ?? true) / torsionDivisor(t.numTors);
    const [total, intra] = await this.rawScore(grids, t, coords);
    return (total - intra) / torsionDivisor(t.numTors);
  }

  async dock(req: DockRequest, onProgress?: (frac: number) => void): Promise<DockResult> {
    const gl = this.ctx();
    const t0 = performance.now();
    const t = buildLigandTables(req.ligand, req.grids);
    const baseChainsPerExh = this.opts.chainsPerExhaustiveness ?? 512;
    const chainsPerExh = this.opts.stepsPerChain !== undefined ? baseChainsPerExh : gpuChainsPerExh(baseChainsPerExh, req.quickShare);
    const chains = Math.max(1, req.exhaustiveness) * chainsPerExh;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (chains > maxTex) throw new Error(`WebGL: ${chains} chains exceed MAX_TEXTURE_SIZE ${maxTex}; lower exhaustiveness`);
    const progs = await this.getPrograms(t);
    const cs = 7 + t.ntors, ss = progs.ss;
    if (req.receptor) this.receptor = normaliseReceptor(req.receptor);
    const texs = this.upload(gl, req.grids, t);
    const state = this.tex(gl, UNIT.state, gl.R32F, gl.RED, gl.FLOAT, ss, chains, null);
    // coords sampler must have a texture bound in every program even when unused
    texs.push(this.tex(gl, UNIT.coords, gl.RGBA32F, gl.RGBA, gl.FLOAT, 1, 1, new Float32Array(4)));
    texs.push(state);
    const stateBuf = this.feedbackBuffer(gl, chains * ss), resBuf = this.feedbackBuffer(gl, chains * 4);
    const total = this.opts.stepsPerChain ?? stepsPerChain(t, baseChainsPerExh, req.quickShare);
    const bfgs = Math.floor((25 + t.natoms) / 3);
    const target = this.opts.dispatchMs ?? 12; // under one 60 Hz frame, so the browser can draw its own windows between our draws
    const maxWork = this.opts.maxWorkPerDraw ?? Infinity;

    // A draw cannot be pre-empted and on integrated graphics the display shares the GPU: an over-long draw
    // freezes the screen and makes the driver reset the GPU. So work (chains x steps) per draw starts small and
    // grows at most x2 from measured time towards `target`. The next draw is sent only after the GPU
    // reports this one done (fence): gl.finish() may return early in Chrome, which queued draws back to back.
    // No fixed ceiling: a cap of 1024 made thousands of tiny draws, each paying the worker's timer delay,
    // which left the GPU idle and took 13-108 s per ligand (Radeon 890M, Chrome 155).
    let done = 0, work = Math.min(this.lastWork, maxWork), st: Float32Array, res: Float32Array;
    try { // GPU buffers and textures are freed on every exit, also when a draw fails and the caller falls back to another engine
    while (done < total) {
      const steps = Math.max(1, Math.min(total - done, Math.floor(work / chains)));
      gl.useProgram(progs.mc.prog);
      this.setCommon(gl, progs.mc, req, t, { seed: req.seed, offset: done, steps, bfgs });
      // chains are independent and each reads only its own state row, so a slice can be drawn in batches
      for (let first = 0; first < chains;) {
        const n = Math.min(chains - first, Math.max(1, Math.floor(work / steps)));
        const ts = performance.now();
        this.draw(gl, progs.mc, stateBuf, n, first, ss);
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        if (!sync) gl.finish();
        else {
          // bounded (~5 s): a lost context or a driver that never signals must not hang the run; check() below reports the error.
          // Blocks inside the driver wait where the browser allows it; never a timer, whose 4 ms clamp left the GPU idle.
          while (gl.clientWaitSync(sync, 0, this.maxWaitNs(gl)) === gl.TIMEOUT_EXPIRED && performance.now() - ts < 5000) await yieldTask();
          gl.deleteSync(sync);
        }
        const ms = Math.max(performance.now() - ts, 0.5);
        if (this.lost || gl.isContextLost()) throw new Error('WebGL context lost during dock');
        work = Math.max(1, Math.min(maxWork, work * 2, Math.round((n * steps * target) / ms)));
        this.lastWork = work;
        first += n;
        // a real task boundary: gives the GPU process and worker messages a turn
        await yieldTask();
      }
      // captured state -> sampler texture for the next slice (GPU-side copy)
      gl.activeTexture(gl.TEXTURE0 + UNIT.state);
      gl.bindTexture(gl.TEXTURE_2D, state);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, stateBuf);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ss, chains, gl.RED, gl.FLOAT, 0);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      done += steps;
      onProgress?.(done / total);
    }
    gl.useProgram(progs.fin.prog);
    this.setCommon(gl, progs.fin, req, t, { seed: req.seed, offset: 0, steps: 0, bfgs: 0 });
    this.draw(gl, progs.fin, resBuf, chains);
    st = this.read(gl, stateBuf, chains * ss);
    res = this.read(gl, resBuf, chains * 4);
    this.check(gl, 'dock finalize');
    } finally { gl.deleteBuffer(stateBuf); gl.deleteBuffer(resBuf); for (const x of texs) gl.deleteTexture(x); }

    const poses = clusterPosesLazy(
      chains, t, req.numModes,
      (c) => res[4 * c],
      (c) => res[4 * c + 1],
      (c, out) => forwardKinematics(t, st, out, 0, c * ss + cs + 1),
      this.receptor, this.opts.qvinaTable ?? true, 'WebGL', req.grids,
    );
    return { backend: 'webgl', poses, elapsedMs: performance.now() - t0 };
  }
}

/** Next task without the 4 ms clamp browsers put on nested timers (reuses one MessageChannel). */
let yieldCh: MessageChannel | null = null;
const yieldQ: Array<() => void> = [];
function yieldTask(): Promise<void> {
  if (!yieldCh) {
    yieldCh = new MessageChannel();
    yieldCh.port1.onmessage = () => { const fn = yieldQ.shift(); fn?.(); };
  }
  return new Promise((r) => { yieldQ.push(r); yieldCh!.port2.postMessage(0); });
}

// ---------------------------------------------------------------- host-side forward kinematics (zero-alloc mirror of set_conf in search.vert)
let fkOrg = new Float64Array(99);
let fkRot = new Float64Array(297);

/** Lab coordinates of conf [pos(3), quat w,x,y,z, torsions] starting at `confOff` written to out[off .. off + 3*natoms). */
export function forwardKinematics(t: LigandTables, conf: ArrayLike<number>, out: Float32Array, off: number, confOff = 0): void {
  const T = t.ntors;
  if (fkOrg.length < 3 * (T + 1)) {
    fkOrg = new Float64Array(3 * (T + 1));
    fkRot = new Float64Array(9 * (T + 1));
  }
  const oT = 3 * T, rT = 9 * T;
  fkOrg[oT] = conf[confOff]; fkOrg[oT + 1] = conf[confOff + 1]; fkOrg[oT + 2] = conf[confOff + 2];
  const qa = conf[confOff + 3], qb = conf[confOff + 4], qc = conf[confOff + 5], qd = conf[confOff + 6];
  fkRot[rT] = qa * qa + qb * qb - qc * qc - qd * qd; fkRot[rT + 1] = 2 * (qa * qd + qb * qc); fkRot[rT + 2] = 2 * (qb * qd - qa * qc);
  fkRot[rT + 3] = 2 * (qb * qc - qa * qd); fkRot[rT + 4] = qa * qa - qb * qb + qc * qc - qd * qd; fkRot[rT + 5] = 2 * (qa * qb + qc * qd);
  fkRot[rT + 6] = 2 * (qa * qc + qb * qd); fkRot[rT + 7] = 2 * (qc * qd - qa * qb); fkRot[rT + 8] = qa * qa - qb * qb - qc * qc + qd * qd;

  for (let k = 0; k < T; k++) {
    const p = t.parent[k] < 0 ? T : t.parent[k];
    const po = 3 * p, pr = 9 * p, ko = 3 * k, kr = 9 * k;
    const p0 = fkRot[pr], p1 = fkRot[pr + 1], p2 = fkRot[pr + 2];
    const p3 = fkRot[pr + 3], p4 = fkRot[pr + 4], p5 = fkRot[pr + 5];
    const p6 = fkRot[pr + 6], p7 = fkRot[pr + 7], p8 = fkRot[pr + 8];
    const rx = t.relOrigin[ko], ry = t.relOrigin[ko + 1], rz = t.relOrigin[ko + 2];
    fkOrg[ko] = fkOrg[po] + p0 * rx + p3 * ry + p6 * rz;
    fkOrg[ko + 1] = fkOrg[po + 1] + p1 * rx + p4 * ry + p7 * rz;
    fkOrg[ko + 2] = fkOrg[po + 2] + p2 * rx + p5 * ry + p8 * rz;

    const lax = t.relAxis[ko], lay = t.relAxis[ko + 1], laz = t.relAxis[ko + 2];
    const ax = p0 * lax + p3 * lay + p6 * laz;
    const ay = p1 * lax + p4 * lay + p7 * laz;
    const az = p2 * lax + p5 * lay + p8 * laz;
    const ang = conf[confOff + 7 + k];
    const c = Math.cos(ang), s = Math.sin(ang), u = 1 - c;
    const a0 = u * ax * ax + c, a1 = u * ax * ay + s * az, a2 = u * ax * az - s * ay;
    const a3 = u * ax * ay - s * az, a4 = u * ay * ay + c, a5 = u * ay * az + s * ax;
    const a6 = u * ax * az + s * ay, a7 = u * ay * az - s * ax, a8 = u * az * az + c;

    fkRot[kr] = a0 * p0 + a3 * p1 + a6 * p2; fkRot[kr + 1] = a1 * p0 + a4 * p1 + a7 * p2; fkRot[kr + 2] = a2 * p0 + a5 * p1 + a8 * p2;
    fkRot[kr + 3] = a0 * p3 + a3 * p4 + a6 * p5; fkRot[kr + 4] = a1 * p3 + a4 * p4 + a7 * p5; fkRot[kr + 5] = a2 * p3 + a5 * p4 + a8 * p5;
    fkRot[kr + 6] = a0 * p6 + a3 * p7 + a6 * p8; fkRot[kr + 7] = a1 * p6 + a4 * p7 + a7 * p8; fkRot[kr + 8] = a2 * p6 + a5 * p7 + a8 * p8;
  }

  for (let i = 0; i < t.natoms; i++) {
    const o = t.owner[i], oo = 3 * o, or = 9 * o, ii = 3 * i;
    const lx = t.local[ii], ly = t.local[ii + 1], lz = t.local[ii + 2];
    out[off + ii] = fkOrg[oo] + fkRot[or] * lx + fkRot[or + 3] * ly + fkRot[or + 6] * lz;
    out[off + ii + 1] = fkOrg[oo + 1] + fkRot[or + 1] * lx + fkRot[or + 4] * ly + fkRot[or + 7] * lz;
    out[off + ii + 2] = fkOrg[oo + 2] + fkRot[or + 2] * lx + fkRot[or + 5] * ly + fkRot[or + 8] * lz;
  }
}
