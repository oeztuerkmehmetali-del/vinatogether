// Resumable run state: autosaved in the browser (IndexedDB) and carried in the session file, so a run survives a
// reload, a closed browser or a move to another machine. Granularity is one ligand: a finished ligand is kept,
// the one in flight is docked again.
import type { Ligand, Pose } from '../core/types';
import type { Box, MolInput } from './client';
import { MAX_SIZE, WIDE_MAX_SIZE, type Pocket } from './box';
import type { RunSettings } from './session';

export interface SavedRow {
  name: string;
  smiles: string;
  mol: (MolInput & { smiles: string }) | null;
  ligand: Ligand | null;
  poses: Pose[];
  input: string;
  inputFormat: string;
  secs: number | null;
  lag?: number | null;
  t0?: string | null;
  t1?: string | null;
  status: string;
}

export interface RunState {
  v: 1;
  saved: string;
  raw: MolInput;
  receptor: MolInput;
  smilesText: string;
  prepared: boolean;
  preset: string;
  wideMode?: boolean;
  exhaustiveness: number;
  seed: number;
  numModes: number;
  box: Box;
  rows: SavedRow[];
  lastRun: RunSettings | null;
  // panel choices; optional so runs saved before they existed still open
  gpu?: boolean;
  /** Percent of the ligands that start on the GPU (0..100); replaces `gpu`. */
  gpuShare?: number;
  sticks?: boolean;
  pockets?: Pocket[];
  pocket?: number | null;
}

/** The settings that decide a docking result; engine, environment and start time are left out on purpose. */
// box at 2 decimals: that is what the panel shows and writes back on restore
export const settingsKey = (s: Pick<RunSettings, 'quickShare' | 'wideMode' | 'exhaustiveness' | 'seed' | 'numModes' | 'box'>) =>
  JSON.stringify([s.quickShare, Boolean(s.wideMode), s.exhaustiveness, s.seed, s.numModes, [...s.box.center, ...s.box.size].map((x) => x.toFixed(2))]);

/** Rows still to dock when continuing `state.lastRun` with settings `now`; empty when there is nothing to continue. */
export function pendingRows<R extends { mol: unknown; poses: unknown[] }>(rows: R[], lastRun: RunSettings | null, now: Parameters<typeof settingsKey>[0]): R[] {
  if (!lastRun || settingsKey(lastRun) !== settingsKey(now)) return [];
  const dockable = rows.filter((r) => r.mol);
  const left = dockable.filter((r) => !r.poses.length);
  return left.length < dockable.length ? left : []; // nothing docked yet = a fresh run, not a continuation
}

// JSON cannot hold typed arrays: they travel as tagged plain arrays (f32 values survive the round trip exactly).
const TAGS = { $f32: Float32Array, $u32: Uint32Array } as const;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MAX_TYPED_ARRAY_LEN = 2_000_000;
export const MAX_ROWS_CAP = 50_000;
export const MAX_UNPACK_DEPTH = 32;
const ALLOWED_FORMATS = new Set(['pdb', 'pdbqt', 'sdf', 'mol', 'mol2', 'smi']);
const ALLOWED_RECEPTOR_FORMATS = new Set(['pdb', 'pdbqt']);
const ALLOWED_PRESETS = new Set(['quick', 'normal', 'blind']);
const ALLOWED_ENGINES = new Set(['webgpu', 'webgl', 'wasm-mt', 'wasm-st']);
const VALID_XS_TYPE_RE = /^[A-Za-z_]{1,8}$/;
const VALID_AD_TYPE_RE = /^[A-Za-z]{1,4}$/;

/** Also used for results sent between browsers in a shared campaign. */
export const pack = (v: unknown): unknown =>
  JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Float32Array ? { $f32: Array.from(x) } : x instanceof Uint32Array ? { $u32: Array.from(x) } : x)));

/** Single-pass structural unpack without JSON re-serialization heap doubling; strips prototype-polluting keys and enforces depth/element caps. */
export const unpack = (raw: unknown, maxTotalElems = MAX_TYPED_ARRAY_LEN): unknown => {
  let totalElems = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > MAX_UNPACK_DEPTH) throw new Error('session file or message exceeds maximum nesting depth');
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Float32Array || v instanceof Uint32Array) {
      totalElems += v.length;
      if (v.length > MAX_TYPED_ARRAY_LEN || totalElems > maxTotalElems || !v.every(Number.isFinite)) {
        throw new Error('session file or message contains oversized or non-finite array');
      }
      return v.slice();
    }
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 1) {
      const onlyKey = keys[0];
      if (Object.hasOwn(TAGS, onlyKey)) {
        const T = TAGS[onlyKey as keyof typeof TAGS];
        const rawArr = rec[onlyKey];
        if (Array.isArray(rawArr)) {
          totalElems += rawArr.length;
          if (rawArr.length > MAX_TYPED_ARRAY_LEN || totalElems > maxTotalElems || !rawArr.every((n) => typeof n === 'number' && Number.isFinite(n))) {
            throw new Error('session file or message contains oversized or non-finite array');
          }
          return T.from(rawArr as number[]);
        }
      }
    }
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      if (BAD_KEYS.has(k)) continue;
      const child = walk(rec[k], depth + 1);
      if (child !== undefined) {
        Object.defineProperty(out, k, { value: child, enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  };
  return walk(raw, 0);
};
export const encodeState = (s: RunState): unknown => pack(s);
/** The inputs text of a shared run; its SHA-256 is the link id. Hashed: receptors, SMILES text, prepared flag, preset, exhaustiveness, seed, modes, box (2 decimals, as the panel shows it) and each row's inputs.
 *  Left out: results, save time, GPU choice (each computer's own) and pure display state (sticks, pocket list and choice; the box is what docking uses), so the same run hashes the same after a reload. */
export const sharedInputs = (s: RunState): string => {
  const { sticks: _s, pocket: _p, pockets: _ps, ...rest } = s, two = (v: number[]) => v.map((x) => Number(x.toFixed(2)));
  return JSON.stringify(pack({ ...rest, saved: '', gpu: undefined, gpuShare: undefined, lastRun: null, box: { center: two(s.box.center), size: two(s.box.size) },
    // t0/t1 are taken out and put back last: a row gets them in a different order (or not at all) depending on its history, and the hash reads key order
    rows: s.rows.map(({ t0: _t0, t1: _t1, lag: _lag, ...r }) => ({ ...r, poses: [], ligand: null, secs: null, t0: null, t1: null, status: r.mol ? 'queued' : r.status })) })); // lag is a result like secs: never part of the id
};
/** Poses are usable only with the ligand they were docked from: finite scores and coordinates, one xyz per ligand atom, typed atoms (the viewer reads them). */
export const okPoses = (ligand: Ligand | null, poses: Pose[]): boolean => Array.isArray(poses)
  && poses.every((p) => !!p && p.coords instanceof Float32Array && Number.isFinite(p.affinity)
    && typeof p.rmsdLower === 'number' && Number.isFinite(p.rmsdLower)
    && typeof p.rmsdUpper === 'number' && Number.isFinite(p.rmsdUpper)
    && p.coords.every((c) => Number.isFinite(c) && Math.abs(c) <= 100_000))
  && (!poses.length || (!!ligand && typeof ligand.name === 'string' && ligand.name.length <= 512
    && Array.isArray(ligand.atoms) && ligand.atoms.length >= 1 && ligand.atoms.length <= 2000
    && ligand.atoms.every((a) => !!a && typeof a.type === 'string' && VALID_XS_TYPE_RE.test(a.type)
      && (a.ad === undefined || (typeof a.ad === 'string' && VALID_AD_TYPE_RE.test(a.ad)))
      && [a.x, a.y, a.z].every((c) => typeof c === 'number' && Number.isFinite(c) && Math.abs(c) <= 100_000)
      && typeof a.charge === 'number' && Number.isFinite(a.charge) && a.charge >= -9.999 && a.charge <= 99.999)
    && poses.every((p) => p.coords.length === 3 * ligand.atoms.length)));

const isMol = (m: unknown): m is MolInput =>
  !!m && typeof m === 'object'
  && ['name', 'format', 'text'].every((k) => typeof (m as Record<string, unknown>)[k] === 'string')
  && ALLOWED_FORMATS.has((m as MolInput).format)
  && (m as MolInput).name.length <= 512
  && ((m as MolInput).puckers === undefined
    || (Array.isArray((m as MolInput).puckers) && (m as MolInput).puckers!.length >= 1 && (m as MolInput).puckers!.length <= 8
      && (m as MolInput).puckers!.every((s) => typeof s === 'string' && s.length <= 2_000_000)));
const isReceptorMol = (m: unknown): m is MolInput => isMol(m) && ALLOWED_RECEPTOR_FORMATS.has(m.format);
const isBox = (b: unknown, maxSize = MAX_SIZE): b is Box => !!b && typeof b === 'object' && (() => {
  const c = (b as Record<string, unknown>).center, sz = (b as Record<string, unknown>).size;
  return Array.isArray(c) && c.length === 3 && c.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 100_000)
    && Array.isArray(sz) && sz.length === 3 && sz.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= maxSize);
})();

/** Reads the resume block of a session file (untrusted input): throws a readable error when it cannot be continued. */
export function decodeState(session: unknown): RunState {
  const raw = (session as { resume?: unknown } | null)?.resume;
  if (!raw) throw new Error('this file has no resume data (not a VinaTogether session, or saved by an older version)');
  let s: RunState;
  try { s = unpack(raw) as RunState; } catch { throw new Error('session file is damaged or from an incompatible version'); }
  const okRow = (r: SavedRow) => !!r && [r.name, r.status, r.input, r.smiles, r.inputFormat].every((x) => typeof x === 'string')
    && r.name.length <= 512 && r.status.length <= 512 && r.smiles.length <= 4096 && ALLOWED_FORMATS.has(r.inputFormat)
    && (r.secs === null || (typeof r.secs === 'number' && Number.isFinite(r.secs) && r.secs >= 0 && r.secs <= 86_400))
    && (r.lag == null || (typeof r.lag === 'number' && Number.isFinite(r.lag) && r.lag >= 0 && r.lag <= 86_400))
    && [r.t0, r.t1].every((t) => t == null || (typeof t === 'string' && t.length <= 64))
    && (r.mol === null || isMol(r.mol)) && okPoses(r.ligand, r.poses);
  if (!s || typeof s !== 'object' || typeof s.saved !== 'string' || s.saved.length > 64 || typeof s.smilesText !== 'string' || s.smilesText.length > 10_000_000 || typeof s.preset !== 'string' || !ALLOWED_PRESETS.has(s.preset) || typeof s.prepared !== 'boolean')
    throw new Error('session file is damaged or from an incompatible version');
  const okInt = (n: unknown, lo: number, hi: number) => typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
  const okLastRun = (lr: RunSettings) => !!lr && typeof lr === 'object' && isBox(lr.box, lr.wideMode ? WIDE_MAX_SIZE : MAX_SIZE)
    && okInt(lr.exhaustiveness, 1, 128) && okInt(lr.seed, 0, 2147483647) && okInt(lr.numModes, 1, 20)
    && typeof lr.version === 'string' && lr.version.length <= 64 && !/[\r\n\x00-\x1f]/.test(lr.version)
    && typeof lr.startedAt === 'string' && lr.startedAt.length <= 64
    && typeof lr.engine === 'string' && ALLOWED_ENGINES.has(lr.engine)
    && typeof lr.quickShare === 'number' && Number.isFinite(lr.quickShare) && lr.quickShare >= 0 && lr.quickShare <= 1
    && (lr.spacing === undefined || (typeof lr.spacing === 'number' && Number.isFinite(lr.spacing) && lr.spacing >= 0.05 && lr.spacing <= 5));
  if (s.v !== 1 || !isReceptorMol(s.raw) || !isReceptorMol(s.receptor) || !isBox(s.box, (s.wideMode || s.preset === 'blind') ? WIDE_MAX_SIZE : MAX_SIZE)
    || !Array.isArray(s.rows) || s.rows.length > MAX_ROWS_CAP || !s.rows.every(okRow)
    || !okInt(s.exhaustiveness, 1, 128) || !okInt(s.seed, 0, 2147483647) || !okInt(s.numModes, 1, 20)
    || (s.gpuShare !== undefined && !(typeof s.gpuShare === 'number' && Number.isFinite(s.gpuShare) && s.gpuShare >= 0 && s.gpuShare <= 100))
    || (s.lastRun !== null && !okLastRun(s.lastRun))
    || (s.pockets !== undefined && !(Array.isArray(s.pockets) && s.pockets.length <= 500 && s.pockets.every((p) => isBox(p, WIDE_MAX_SIZE) && Number.isFinite(p.rank) && Number.isFinite(p.score) && Number.isFinite(p.volume) && Array.isArray(p.residues) && p.residues.length <= 2000 && p.residues.every((res) => typeof res === 'string' && res.length <= 32)))))
    throw new Error('session file is damaged or from an incompatible version');
  return s;
}

// --- browser autosave (IndexedDB v2): metadata in `run` + per-ligand results in `results` (O(changed) writes, not O(N^2)) ---
const DB = 'webdock', STORE = 'run', RESULTS = 'results', KEY = 'last', META_KEY = 'meta';
interface RowResult { ligand: Ligand | null; poses: Pose[]; secs: number | null; lag?: number | null; t0?: string | null; t1?: string | null; status: string }
type SlimRow = Omit<SavedRow, keyof RowResult> & { status: string };
interface StoredMeta extends Omit<RunState, 'rows'> { rows: SlimRow[]; _v2: true }

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 2);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(RESULTS)) db.createObjectStore(RESULTS);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
}

// writes run one after another, so an older snapshot can never land after a newer one
let writes: Promise<unknown> = Promise.resolve();
let lastRunSig = '';
let lastRowSigs: string[] = [];

const rowSig = (r: SavedRow) => `${r.status}|${r.poses.length}|${r.secs}|${r.t0 ?? ''}|${r.t1 ?? ''}`;
const runSig = (s: RunState) => `${s.raw.name}:${s.raw.text.length}|${s.receptor.text.length}|${s.rows.length}|${s.prepared}|${s.preset}|${s.wideMode ?? false}|${s.exhaustiveness}|${s.seed}|${s.numModes}|${s.box.center.join(',')}|${s.box.size.join(',')}`;

export const saveLast = (s: RunState): Promise<void> => {
  const p = writes.then(async () => {
    const db = await openDb();
    if (!db) return;
    const sig = runSig(s);
    const full = sig !== lastRunSig || lastRowSigs.length !== s.rows.length;
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([STORE, RESULTS], 'readwrite');
      const stRun = t.objectStore(STORE), stRes = t.objectStore(RESULTS);
      const slimRows: SlimRow[] = s.rows.map(({ ligand: _l, poses: _p, secs: _sc, lag: _lg, t0: _t0, t1: _t1, ...rest }) => rest);
      const meta: StoredMeta = { ...s, rows: slimRows, _v2: true };
      stRun.put(meta, META_KEY);
      const nextSigs = full ? new Array<string>(s.rows.length).fill('') : [...lastRowSigs];
      if (full) {
        stRun.delete(KEY);
        stRes.clear();
      }
      for (let i = 0; i < s.rows.length; i++) {
        const r = s.rows[i], rs = rowSig(r);
        if (full || lastRowSigs[i] !== rs) {
          const rr: RowResult = { ligand: r.ligand, poses: r.poses, secs: r.secs, lag: r.lag, t0: r.t0, t1: r.t1, status: r.status };
          stRes.put(rr, i);
          nextSigs[i] = rs;
        }
      }
      t.oncomplete = () => { lastRowSigs = nextSigs; lastRunSig = sig; db.close(); resolve(); };
      t.onabort = () => { db.close(); reject(t.error); };
    });
  });
  writes = p.catch(() => undefined);
  return p;
};

export const loadLast = async (): Promise<RunState | null> => {
  if (typeof indexedDB === 'undefined') return null;
  if (typeof indexedDB.databases === 'function') {
    const dbs = await indexedDB.databases().catch(() => null);
    if (dbs && !dbs.some((d) => d.name === DB)) return null;
  }
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE, RESULTS], 'readonly');
    const stRun = t.objectStore(STORE), stRes = t.objectStore(RESULTS);
    const reqMeta = stRun.get(META_KEY);
    const reqLegacy = stRun.get(KEY);
    const reqAllRes = stRes.getAll();
    const reqAllKeys = stRes.getAllKeys();
    t.oncomplete = () => {
      db.close();
      const meta = reqMeta.result as StoredMeta | undefined;
      if (meta && meta._v2) {
        const byIdx = new Map<number, RowResult>();
        const keys = reqAllKeys.result as number[], vals = reqAllRes.result as RowResult[];
        for (let k = 0; k < keys.length; k++) byIdx.set(keys[k], vals[k]);
        const rows: SavedRow[] = meta.rows.map((sr, i) => {
          const rr = byIdx.get(i);
          return rr ? { ...sr, ...rr } : { ...sr, ligand: null, poses: [], secs: null, status: sr.mol ? 'interrupted, will be docked again' : sr.status };
        });
        const { _v2: _, ...rest } = meta;
        resolve({ ...rest, rows });
        return;
      }
      resolve((reqLegacy.result as RunState | undefined) ?? null);
    };
    t.onabort = () => { db.close(); reject(t.error); };
  });
};

export const clearLast = (): Promise<void> => {
  const p = writes.then(async () => {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([STORE, RESULTS], 'readwrite');
      t.objectStore(STORE).delete(KEY);
      t.objectStore(STORE).delete(META_KEY);
      t.objectStore(RESULTS).clear();
      t.oncomplete = () => { lastRunSig = ''; lastRowSigs = []; db.close(); resolve(); };
      t.onabort = () => { db.close(); reject(t.error); };
    });
  });
  writes = p.catch(() => undefined);
  return p;
};
