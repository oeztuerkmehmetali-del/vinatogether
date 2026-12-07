// Docking-box selection: pure logic (validate, auto box) + a small DOM block mounted by panel.ts.
import type { Box } from './client';

export const MAX_SIZE = 60;
export const WIDE_MAX_SIZE = 100;
export const WARN_SIZE = 30;
/** Auto box cap on a phone: a big search space is too slow there. */
export const PHONE_AUTO_CAP = 40;
export const AUTO_PAD = 10;
export const AUTO_MIN = 25;
/** Box volume above which grid spacing steps up from 0.375 A to keep GridSet memory safe in browser tabs (~220 MB cap). */
export const GRID_VOL_CAP = 65 * 65 * 65;

/** Grid spacing for a box: exact Vina 0.375 A up to ~65^3 A^3, gently coarsened up to 0.65 A on huge blind boxes to avoid OOM. */
export function gridSpacingForBox(b: Box): number {
  const vol = Math.max(1, b.size[0] * b.size[1] * b.size[2]);
  if (vol <= GRID_VOL_CAP) return 0.375;
  return Math.min(0.65, Math.round(Math.cbrt(vol / GRID_VOL_CAP) * 0.375 * 1000) / 1000);
}
/** A picked pocket's box: the pocket extent is too tight for poses (they reach beyond the alpha spheres), so each side is
 *  widened by 10 Å and kept within [24, WARN_SIZE] Å. */
export const pocketBox = (p: { center: [number, number, number]; size: [number, number, number] }): { center: [number, number, number]; size: [number, number, number] } =>
  ({ center: p.center, size: p.size.map((x) => Math.min(WARN_SIZE, Math.max(24, x + 10))) as [number, number, number] });

/** Matches src/tools/api.ts Pocket (WebTools). Local copy: that module may not exist yet. */
export interface Pocket {
  rank: number; score: number;
  center: [number, number, number]; size: [number, number, number];
  volume: number; residues: string[];
}

/** Returns blocking errors and non-blocking warnings for a box. */
export function validateBox(b: Box, maxSize = MAX_SIZE): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  if (![...b.center, ...b.size].every(Number.isFinite)) errors.push('center and size must be numbers');
  else {
    if (b.size.some((s) => s <= 0)) errors.push('size must be > 0 on every axis');
    if (b.size.some((s) => s > maxSize)) errors.push(`size must be <= ${maxSize} Å on every axis`);
    if (!errors.length && b.size.some((s) => s > WARN_SIZE))
      warnings.push(`box > ${WARN_SIZE} Å on an axis: search space grows, use higher exhaustiveness (slower)`);
  }
  return { errors, warnings };
}

/** Atom coordinates from PDB/PDBQT ATOM/HETATM fixed columns, else from an SDF/MOL V2000 block. Other formats: empty. */
export function parseCoords(text: string): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (const l of lines) {
    if (!l.startsWith('ATOM') && !l.startsWith('HETATM')) continue;
    const p: [number, number, number] = [+l.slice(30, 38), +l.slice(38, 46), +l.slice(46, 54)];
    if (p.every(Number.isFinite)) out.push(p);
  }
  if (out.length) return out;
  const t = lines.findIndex((l) => l.startsWith('@<TRIPOS>ATOM'));
  if (t >= 0) {
    for (let i = t + 1; i < lines.length && !lines[i].startsWith('@'); i++) {
      const f = lines[i].trim().split(/\s+/);
      const p: [number, number, number] = [+f[2], +f[3], +f[4]];
      if (f.length >= 6 && p.every(Number.isFinite)) out.push(p);
    }
    return out;
  }
  if (!/V2000/.test(lines[3] ?? '')) return out;
  const n = parseInt((lines[3] ?? '').slice(0, 3), 10);
  for (let i = 4; i < 4 + n && i < lines.length; i++) {
    const p: [number, number, number] = [+lines[i].slice(0, 10), +lines[i].slice(10, 20), +lines[i].slice(20, 30)];
    if (p.every(Number.isFinite)) out.push(p);
  }
  return out;
}

/** Cube centered on the ligand centroid. Side = longest atom-atom span + 10 Å, never below 25 Å (clamped to MAX_SIZE):
 *  poses reach beyond the starting ligand, and a tight box starves the search. Null when no atoms. */
export function autoBox(coords: Array<[number, number, number]>, pad = AUTO_PAD, cap = MAX_SIZE): Box | null {
  if (!coords.length) return null;
  const c: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) c[k] = coords.reduce((s, p) => s + p[k], 0) / coords.length;
  let span = 0;
  if (coords.length <= 256) {
    for (let i = 0; i < coords.length; i++) for (let j = i + 1; j < coords.length; j++) span = Math.max(span, Math.hypot(coords[i][0] - coords[j][0], coords[i][1] - coords[j][1], coords[i][2] - coords[j][2]));
  } else {
    // O(N) bounding-box diagonal avoids O(N^2) main-thread stalls if a macromolecule is dropped into the ligand field
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of coords) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; }
    span = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  }
  const s = Math.min(Math.max(span + pad, AUTO_MIN), cap);
  return { center: c, size: [s, s, s] };
}

/** Whole-protein blind docking box: receptor heavy-atom bounding box + `pad` Å on every side (clamped to `cap`). */
export function wholeProteinBox(coords: Array<[number, number, number]>, pad = 5, cap = WIDE_MAX_SIZE): Box | null {
  if (!coords.length) return null;
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of coords) {
    for (let k = 0; k < 3; k++) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  const center: [number, number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const size: [number, number, number] = [
    Math.min(cap, Math.max(AUTO_MIN, hi[0] - lo[0] + 2 * pad)),
    Math.min(cap, Math.max(AUTO_MIN, hi[1] - lo[1] + 2 * pad)),
    Math.min(cap, Math.max(AUTO_MIN, hi[2] - lo[2] + 2 * pad)),
  ];
  return { center, size };
}

export interface ToolsApi {
  detectPockets?: (receptorText: string, format: string) => Promise<Pocket[]>;
}
export interface BoxHooks {
  onChange: (b: Box, valid: boolean) => void;
  getReceptor: () => { text: string; format: string } | null;
  /** Called with the detected pockets (best first) after each fpocket run. */
  onPockets?: (ps: Pocket[]) => void;
  /** Called when the user toggles "Whole protein" blind docking on or off. */
  onWholeProtein?: (on: boolean, b?: Box) => void;
}

/** Bubbling DOM event (detail: boolean) fired by the pocket show/hide button. */
export const POCKETS_VISIBLE = 'pockets-visible';
const f = (n: number) => n.toFixed(2);
/** Makes a click-only list item reachable by Tab and operable with Enter or Space. */
export const keyClick = (el: HTMLElement) => {
  el.tabIndex = 0;
  el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } };
};
const IDS = ['cx', 'cy', 'cz', 'sx', 'sy', 'sz'];

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const boxHtml = `
<div class="row"><label>center <input id="cx" type="number" step="0.1" value="0"> <input id="cy" type="number" step="0.1" value="0"> <input id="cz" type="number" step="0.1" value="0"></label>
<label>size <input id="sx" type="number" min="1" max="100" step="1" value="20"> <input id="sy" type="number" min="1" max="100" step="1" value="20"> <input id="sz" type="number" min="1" max="100" step="1" value="20"></label></div>
<div id="boxmsg"></div>
<div class="row"><button id="fpocket" class="primary" disabled title="Find pockets with fpocket (runs in this browser)">Detect pockets</button><button id="wholeprot" class="tog" type="button" aria-pressed="false" disabled title="Cover the entire receptor (+5 Å pad) and use QuickVina-W blind docking on CPU">Whole protein</button></div>
<div class="row"><button id="pockvis" class="tog" type="button" aria-pressed="true" title="Show or hide the search box and all pockets in the 3D view">Box + pockets</button></div>
<div id="toolmsg"></div>
<ol id="pockets"></ol>`;

export function mountBox(root: HTMLElement, hooks: BoxHooks) {
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>('#' + id)!;
  const inp = (id: string) => $<HTMLInputElement>(id);
  let tools: ToolsApi | null = null;
  let failed = false; // pocket detection unavailable or errored: Prepare must not wait for it
  let maxSize = MAX_SIZE;

  const get = (): Box => ({ center: [+inp('cx').value, +inp('cy').value, +inp('cz').value], size: [+inp('sx').value, +inp('sy').value, +inp('sz').value] });
  const set = (b: Box) => { IDS.forEach((id, i) => { inp(id).value = f(i < 3 ? b.center[i] : b.size[i - 3]); }); changed(); };
  function changed() {
    const b = get(), v = validateBox(b, maxSize);
    $('boxmsg').innerHTML = v.errors.map((m) => `<div class="boxerr">${escHtml(m)}</div>`).join('') + v.warnings.map((m) => `<div class="boxwarn">${escHtml(m)}</div>`).join('');
    IDS.forEach((id) => { inp(id).style.outline = v.errors.length ? '1px solid #a00' : ''; });
    hooks.onChange(b, !v.errors.length);
  }
  const setMaxSize = (m: number) => {
    maxSize = m;
    for (const id of ['sx', 'sy', 'sz']) inp(id).max = String(m);
    changed();
  };
  IDS.forEach((id) => inp(id).addEventListener('input', changed));

  function setPockets(ps: Pocket[]) {
    const ol = $('pockets');
    ol.innerHTML = '';
    for (const p of ps) {
      const li = document.createElement('li');
      li.dataset.rank = String(p.rank);
      li.textContent = `#${p.rank} score ${f(p.score)} vol ${p.volume.toFixed(0)} Å³ (${p.residues.length} res)`;
      li.title = p.residues.join(' ');
      li.onclick = () => { showPockets(true); set(pocketBox(p)); }; // picking a pocket brings hidden pockets back
      keyClick(li);
      ol.appendChild(li);
    }
    if (!ps.length) $('toolmsg').textContent = 'no pockets found';
  }

  // Optional module: resolved at build time only if src/tools/api.ts exists.
  const mods = import.meta.glob<ToolsApi>('../tools/api.ts');
  const loader = Object.values(mods)[0];
  const msg = (m: string) => { $('toolmsg').textContent = m; };
  const fail = (m: string) => { failed = true; msg(`${m}. Set the box by hand to go on.`); changed(); };
  async function init() {
    if (!loader) return fail('Tools unavailable: src/tools/api.ts not built yet (pocket detection disabled)');
    try { tools = await loader(); } catch (e) { return fail(`Tools failed to load: ${e instanceof Error ? e.message : e}`); }
    if (!tools.detectPockets) return fail('Tools module does not export detectPockets');
    refreshTools();
  }
  const refreshTools = () => {
    const has = !!hooks.getReceptor();
    $<HTMLButtonElement>('fpocket').disabled = !(has && tools?.detectPockets);
    $<HTMLButtonElement>('wholeprot').disabled = !has;
  };
  async function run(btn: string, fn: () => Promise<void>) {
    $<HTMLButtonElement>(btn).disabled = true;
    try { await fn(); failed = false; } catch (e) { fail((e instanceof Error ? e.message : String(e)) || 'tool failed'); } finally { refreshTools(); }
  }
  $('fpocket').addEventListener('click', () => run('fpocket', async () => {
    const r = hooks.getReceptor()!; msg('running fpocket (Wasm worker)…');
    const ps = await tools!.detectPockets!(r.text, r.format); setPockets(ps); if (ps.length) msg(`${ps.length} pockets; click one to apply`);
    hooks.onPockets?.(ps);
  }));
  const wholeBtn = () => $<HTMLButtonElement>('wholeprot');
  const setWhole = (on: boolean) => {
    wholeBtn().setAttribute('aria-pressed', String(on));
    setMaxSize(on ? WIDE_MAX_SIZE : MAX_SIZE);
  };
  wholeBtn().addEventListener('click', () => {
    const r = hooks.getReceptor();
    if (!r) return;
    const on = wholeBtn().getAttribute('aria-pressed') !== 'true';
    if (!on) {
      setWhole(false);
      msg('Pocket box mode');
      hooks.onWholeProtein?.(false);
      return;
    }
    const wb = wholeProteinBox(parseCoords(r.text), 5, WIDE_MAX_SIZE);
    if (!wb) return;
    setWhole(true);
    showPockets(true);
    set(wb);
    msg('Whole-protein blind box applied (+5 Å pad; QuickVina-W)');
    hooks.onWholeProtein?.(true, wb);
  });
  // pressed = search box and pocket markers drawn; the viewer listens (main.ts), so hidden pockets stay hidden across re-detection
  const b = $('pockvis'); // held: the panel moves the button out of this root
  function showPockets(on: boolean) {
    if (b.getAttribute('aria-pressed') === String(on)) return;
    b.setAttribute('aria-pressed', String(on));
    root.dispatchEvent(new CustomEvent<boolean>(POCKETS_VISIBLE, { bubbles: true, detail: on }));
  }
  b.addEventListener('click', () => showPockets(b.getAttribute('aria-pressed') !== 'true'));
  void Promise.resolve().then(init); // after mount: a failure reported here reaches hooks that use the returned control

  return {
    get, set, setMaxSize, setWhole, valid: () => !validateBox(get(), maxSize).errors.length, detectFailed: () => failed,
    receptorChanged() { $('pockets').innerHTML = ''; setWhole(false); refreshTools(); },
    setPockets, togglePockets: () => showPockets(b.getAttribute('aria-pressed') !== 'true'),
  };
}
