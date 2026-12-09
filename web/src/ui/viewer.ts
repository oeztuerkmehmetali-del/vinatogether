// 3Dmol.js over Mol*: ~0.5 MB min vs several MB, plain addModel/addBox API, reads pdbqt/sdf/mol2 natively.
import * as $3Dmol from '3dmol';
import type { Ligand, Pose } from '../core/types';
import type { Pocket } from './box';
import type { Box, MolInput } from './client';
import { sanitizeMolText } from './molSanitize';

export { sanitizeMolText };

type V = ReturnType<typeof $3Dmol.createViewer>;
type Model = ReturnType<V['addModel']>;
type Shape = ReturnType<V['addSphere']>;
type Label = ReturnType<V['addLabel']>;

const CARTOON_BLUE = '#344a9a'; // Uni Freiburg blue, as in the header
const STICK_BLUE = '#8fa2dc'; // lighter tint of the same blue
const dark = (c: number) => ((((c >> 16) & 255) * 0.65) << 16) | ((((c >> 8) & 255) * 0.65) << 8) | ((c & 255) * 0.65);
const LIG_COLORS = ['magentaCarbon', 'cyanCarbon', 'yellowCarbon', 'orangeCarbon', 'whiteCarbon', 'greenCarbon'];
const POCKET_COLORS = [0xffd400, 0xffb000, 0xffe066, 0xe6a800, 0xfff08a, 0xf2c200, 0xffc94d, 0xd99a00, 0xffe9a8, 0xccaa00]; // yellow/amber tones, contrast with the blue protein

interface PickedAtom { chain: string; resi: number; resn: string; x: number; y: number; z: number }
const ONE: Record<string, string> = { ALA: 'A', ARG: 'R', ASN: 'N', ASP: 'D', CYS: 'C', GLN: 'Q', GLU: 'E', GLY: 'G', HIS: 'H', ILE: 'I', LEU: 'L', LYS: 'K', MET: 'M', PHE: 'F', PRO: 'P', SER: 'S', THR: 'T', TRP: 'W', TYR: 'Y', VAL: 'V' };
const oneLetter = (resn: string) => (Object.hasOwn(ONE, resn) ? ONE[resn] : resn);

export class Viewer {
  private v: V;
  private box: Shape[] = [];
  private recModel: Model | null = null;
  private poseModels: Model[] = [];
  private ligandModel: Model | null = null;
  private pocketShapes: Shape[] = [];
  private pocketLabels: Label[] = [];
  private onPick: (rank: number) => void = () => {};
  private onBox: (center: [number, number, number], name: string) => void = () => {};
  private pocketKeys = new Set<string>();
  private clicked = new Set<string>();
  private resLabels: Label[] = [];
  private rightBound = false;
  private hover: PickedAtom | null = null;
  private shownText = '';
  private sticksOn = true;
  private pocketsOn = true;
  private pockets: { ps: Pocket[]; selected: number } | null = null;
  private lastBox: Box | null = null;

  /** Pocket residues as sticks (default) or plain cartoon; residues the user clicked stay sticks either way. */
  setPocketSticks(on: boolean) { this.sticksOn = on; this.restyle(); }

  /** Whole target centred and fitted in view. */
  centre() { if (this.recModel) { this.v.zoomTo({ model: this.recModel }); this.v.render(); } }

  constructor(el: HTMLElement) {
    this.v = $3Dmol.createViewer(el, { backgroundColor: 'white' });
  }

  setReceptor(text: string, format: string) {
    const clean = sanitizeMolText(text, format);
    this.v.removeAllModels(); this.hover = null; this.shownText = clean;
    this.resLabels.forEach((l) => this.v.removeLabel(l));
    this.resLabels = []; this.pocketKeys.clear(); this.clicked.clear();
    this.ligandModel = null; this.poseModels = [];
    const m = this.v.addModel(clean, format);
    this.recModel = m;
    m.setStyle({}, { cartoon: { color: CARTOON_BLUE } }); // no lines: sticks appear only around a picked pocket
    this.bindReceptorClicks();
    this.v.zoomTo({ model: m }); // target centred on screen
    this.v.render();
  }

  /**
   * Ligand preview as sticks. Returns its centroid in the file's own coordinates (the box uses it). When the file is
   * not in the receptor's frame (centroid outside the receptor) the preview is moved next to the target, not onto it.
   */
  setLigand(text: string, format: string): [number, number, number] | null {
    if (this.ligandModel) this.v.removeModel(this.ligandModel);
    const m = this.v.addModel(sanitizeMolText(text, format), format);
    m.setStyle({}, { stick: { colorscheme: 'greenCarbon' } });
    this.ligandModel = m;
    const a = m.selectedAtoms({}) as Array<{ x: number; y: number; z: number }>;
    if (!a.length) { this.v.render(); return null; }
    const mean = (pts: Array<{ x: number; y: number; z: number }>): [number, number, number] => {
      const s = pts.reduce((t, p) => [t[0] + p.x, t[1] + p.y, t[2] + p.z], [0, 0, 0]);
      return [s[0] / pts.length, s[1] / pts.length, s[2] / pts.length];
    };
    const g = mean(a);
    const rec = this.recModel ? (this.recModel.selectedAtoms({}) as Array<{ x: number; y: number; z: number }>) : [];
    if (rec.length) {
      const c = mean(rec), dist = (p: { x: number; y: number; z: number }, q: [number, number, number]) => Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2]);
      const maxDist = (pts: Array<{ x: number; y: number; z: number }>, q: [number, number, number]) => pts.reduce((t, p) => Math.max(t, dist(p, q)), 0); // no spread: large structures
      const R = maxDist(rec, c), L = maxDist(a, g);
      if (Math.hypot(g[0] - c[0], g[1] - c[1], g[2] - c[2]) > R) {
        const to = [c[0] + R + L + 4, c[1], c[2]]; // beside the target along x, 4 A clear of it
        for (const p of a) { p.x += to[0] - g[0]; p.y += to[1] - g[1]; p.z += to[2] - g[2]; } // display only: the file's own coordinates are untouched
      }
      this.v.zoomTo({ model: this.recModel! }); // the target stays centred; back off so the neighbour fits
      this.v.zoom(0.75);
    }
    this.v.render();
    return g;
  }

  /** Box as 12 thick orange edges (3Dmol wireframe boxes are 1 px and vanish on a white background). */
  setBox(b: Box) {
    this.lastBox = b;
    this.box.forEach((e) => this.v.removeShape(e));
    if (!this.pocketsOn) { this.box = []; this.v.render(); return; } // kept, drawn again by setPocketsVisible
    const [cx, cy, cz] = b.center, [hx, hy, hz] = b.size.map((x) => x / 2);
    const c = (sx: number, sy: number, sz: number) => ({ x: cx + sx * hx, y: cy + sy * hy, z: cz + sz * hz });
    const S = [-1, 1];
    this.box = [];
    for (const a of S) for (const d of S) {
      for (const [p, q] of [[c(-1, a, d), c(1, a, d)], [c(a, -1, d), c(a, 1, d)], [c(a, d, -1), c(a, d, 1)]])
        this.box.push(this.v.addCylinder({ start: p, end: q, radius: 0.18, color: 'orange', fromCap: 1, toCap: 1 }));
    }
    this.v.render();
  }

  /** Prepared protein as cartoon (hydrogens kept for the pocket sticks) + every prepared ligand as thick sticks.
   *  `box`: a ligand whose centre lies outside it (a generated 3D structure sits at the origin) is drawn at the box centre in this preview only.
   *  Returns true if the receptor model was rebuilt (so callers know whether pocket sticks need re-applying); camera stays untouched if a receptor was already shown. */
  showPrepared(protein: MolInput, ligands: MolInput[], selected = 0, box?: Box): boolean {
    const cleanProt = sanitizeMolText(protein.text, protein.format);
    const hadRec = !!this.recModel;
    const rebuilt = !this.recModel || this.shownText !== cleanProt;
    if (rebuilt) {
      this.v.removeAllModels();
      this.resLabels.forEach((l) => this.v.removeLabel(l));
      this.resLabels = []; this.hover = null;
      this.pocketKeys.clear(); this.clicked.clear(); this.shownText = cleanProt;
      this.ligandModel = null; this.poseModels = [];
      this.recModel = this.v.addModel(cleanProt, protein.format, { keepH: true });
      this.recModel.setStyle({}, { cartoon: { color: CARTOON_BLUE } });
      this.bindReceptorClicks();
    } else {
      if (this.ligandModel) { this.v.removeModel(this.ligandModel); this.ligandModel = null; }
      for (const m of this.poseModels) this.v.removeModel(m);
      this.poseModels = [];
    }
    const l = ligands[selected]; // one ligand at a time: a whole library drawn together hides the pocket
    if (l) {
      const m = this.v.addModel(sanitizeMolText(l.text, l.format), l.format, { keepH: true });
      if (box) this.centreInBox(m, box);
      m.setStyle({}, { stick: { radius: 0.3, colorscheme: LIG_COLORS[selected % LIG_COLORS.length] } });
      this.poseModels.push(m);
    }
    if (!hadRec) this.v.zoomTo();
    this.v.render();
    return rebuilt;
  }

  private centreInBox(m: Model, box: Box) {
    const at = this.atoms(m);
    if (!at.length) return;
    const c = [0, 1, 2].map((k) => at.reduce((s, a) => s + [a.x, a.y, a.z][k], 0) / at.length);
    if (c.every((v, k) => Math.abs(v - box.center[k]) <= box.size[k] / 2)) return; // already in the pocket: keep its own coordinates
    for (const a of at) { a.x += box.center[0] - c[0]; a.y += box.center[1] - c[1]; a.z += box.center[2] - c[2]; }
  }

  /** Receptor residues with any atom within `radius` of `center` as sticks (H visible) and labelled L121, K45 …; the rest cartoon only. */
  pocketSticks(center: [number, number, number], radius: number) {
    const m = this.recModel;
    if (!m) return;
    const r2 = radius * radius;
    this.pocketKeys.clear();
    for (const a of this.atoms(m)) if ((a.x - center[0]) ** 2 + (a.y - center[1]) ** 2 + (a.z - center[2]) ** 2 <= r2) this.pocketKeys.add(`${a.chain}:${a.resi}`);
    this.restyle();
  }

  private atoms(m: Model) { return m.selectedAtoms({}) as Array<{ x: number; y: number; z: number; chain: string; resi: number; resn: string; atom: string; index: number }>; }

  /** Cartoon everywhere; sticks + one-letter labels on pocket residues and on residues the user clicked. */
  private restyle() {
    const m = this.recModel;
    if (!m) return;
    this.resLabels.forEach((l) => this.v.removeLabel(l));
    this.resLabels = [];
    const shown = new Set<string>(this.clicked);
    if (this.sticksOn) for (const k of this.pocketKeys) shown.add(k);
    const cart = { color: CARTOON_BLUE };
    m.setStyle({}, { cartoon: cart });
    const all = this.atoms(m), chains = new Set<string>(), hasCA = new Set<string>();
    for (const a of all) { chains.add(a.chain); if (a.atom === 'CA') hasCA.add(`${a.chain}:${a.resi}`); }
    const multi = chains.size > 1;
    const idx: number[] = [], seen = new Set<string>();
    for (const a of all) {
      const k = `${a.chain}:${a.resi}`;
      if (!shown.has(k)) continue;
      idx.push(a.index);
      if (seen.has(k) || (a.atom !== 'CA' && hasCA.has(k))) continue;
      seen.add(k);
      const one = oneLetter(a.resn);
      this.resLabels.push(this.v.addLabel(`${one}${a.resi}${multi ? '.' + a.chain : ''}`, { position: { x: a.x, y: a.y, z: a.z }, fontSize: 12, fontColor: '#111', backgroundColor: 'white', backgroundOpacity: 0.75, inFront: true }));
    }
    if (idx.length) m.setStyle({ index: idx }, { cartoon: cart, stick: { radius: 0.14, color: STICK_BLUE } });
    this.v.render();
  }

  /**
   * Left click on a residue toggles its sticks + label; right click sets the search box centre on it (onBox).
   * Right button also pans in 3Dmol, so only a click without movement counts.
   */
  enableResidueClicks(onBox: (center: [number, number, number], name: string) => void) {
    this.onBox = onBox;
    const el = this.v.getCanvas() as HTMLCanvasElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private bindReceptorClicks() {
    const m = this.recModel;
    if (!m) return;
    this.v.setHoverable({ model: m }, true, (a: PickedAtom) => { this.hover = a; }, () => { this.hover = null; });
    this.v.setClickable({ model: m }, true, (a: PickedAtom, _v: unknown, ev: MouseEvent) => {
      if (ev?.button === 2) return; // right click is handled on mouseup below
      const k = `${a.chain}:${a.resi}`;
      if (this.clicked.has(k)) this.clicked.delete(k); else this.clicked.add(k);
      this.restyle();
    });
    // touch has no right button: 3Dmol turns a long press into a contextmenu event that names the pressed atom (a real mouse right click is handled below)
    this.v.enableContextMenu({ model: m }, true);
    this.v.userContextMenuHandler = (a: PickedAtom | null, _x: number, _y: number, _hits: unknown, ev?: Event) => { if (a?.resn && ev instanceof PointerEvent && ev.pointerType !== 'mouse') this.onBox([a.x, a.y, a.z], `${oneLetter(a.resn)}${a.resi}`); };
    if (this.rightBound) return;
    this.rightBound = true;
    const el = this.v.getCanvas() as HTMLCanvasElement;
    let down: [number, number] | null = null;
    el.addEventListener('mousedown', (e) => { if (e.button === 2) down = [e.clientX, e.clientY]; });
    el.addEventListener('mouseup', (e) => {
      if (e.button !== 2 || !down) return;
      const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4;
      down = null;
      const h = this.hover;
      if (!moved && h) this.onBox([h.x, h.y, h.z], `${oneLetter(h.resn)}${h.resi}`);
    });
  }

  /**
   * One translucent sphere + rank label per pocket, at the centre of the alpha spheres, radius = half the pocket
   * extent without the 4 Å box padding (tools/api.ts detectPockets). Clicking a sphere reports its rank.
   */
  setPockets(ps: Pocket[], onPick: (rank: number) => void, selected = 0) {
    this.pocketShapes.forEach((s) => this.v.removeShape(s));
    this.pocketLabels.forEach((l) => this.v.removeLabel(l));
    this.pocketShapes = []; this.pocketLabels = [];
    this.onPick = onPick; this.pockets = { ps, selected };
    if (!this.pocketsOn) { this.v.render(); return; } // kept, drawn again by setPocketsVisible
    ps.forEach((p, i) => {
      const center = { x: p.center[0], y: p.center[1], z: p.center[2] };
      const on = p.rank === selected;
      this.pocketShapes.push(this.v.addSphere({ center, radius: Math.max(2, Math.max(...p.size) / 2 - 4), color: POCKET_COLORS[i % POCKET_COLORS.length], opacity: on ? 0.75 : 0.4, clickable: true, callback: () => this.onPick(p.rank) }));
      // label takes its sphere's colour so pockets (P1, P2 ...) never read as residue labels (white, L121)
      this.pocketLabels.push(this.v.addLabel(`P${p.rank} ${p.score.toFixed(2)}`, { position: center, fontSize: 14, fontColor: '#fff', backgroundColor: dark(POCKET_COLORS[i % POCKET_COLORS.length]), backgroundOpacity: on ? 0.95 : 0.7 }));
    });
    this.v.render();
  }

  /** Shows or hides the search box and every pocket marker (spheres, labels); pocket residue sticks (setPocketSticks) and selection are untouched. */
  setPocketsVisible(on: boolean) {
    this.pocketsOn = on;
    if (this.lastBox) this.setBox(this.lastBox);
    if (this.pockets) this.setPockets(this.pockets.ps, this.onPick, this.pockets.selected);
  }

  /** Camera on a point (a chosen pocket): every atom within `radius` of it fills the view. */
  focus(center: [number, number, number], radius: number) {
    // 3Dmol only zooms to atoms: a style-less two-atom model spanning the pocket does it without drawing anything
    const [x, y, z] = center;
    const m = this.v.addModel(`2\nfocus\nC ${x - radius} ${y} ${z}\nC ${x + radius} ${y} ${z}\n`, 'xyz');
    this.v.zoomTo({ model: m });
    this.v.removeModel(m);
    this.v.render();
  }

  /** Vina atom types -> element for the xyz block. */
  private static element(t: string): string {
    const e: Record<string, string> = {
      A: 'C', OA: 'O', NA: 'N', SA: 'S', HD: 'H', HS: 'H',
      Cl: 'Cl', Br: 'Br', Mg: 'Mg', Zn: 'Zn', Fe: 'Fe', Mn: 'Mn', Ca: 'Ca',
      Cl_H: 'Cl', Br_H: 'Br', I_H: 'I', F_H: 'F', S_P: 'S', P_P: 'P', Met_D: 'Zn',
    };
    return (Object.hasOwn(e, t) ? e[t] : t[0]) || 'C';
  }

  /** Best pose of every docked ligand, each in its own colour; the selected one is thick. Receptor: cartoon, pocket sticks kept; camera untouched.
   *  Returns true if the receptor model was rebuilt (so callers know whether pocket sticks need re-applying). */
  showPoses(entries: { ligand: Ligand; pose: Pose }[], selected: number, protein?: MolInput): boolean {
    const cleanProt = protein ? sanitizeMolText(protein.text, protein.format) : '';
    const rebuilt = !!protein && (!this.recModel || this.shownText !== cleanProt);
    if (rebuilt) this.showPrepared(protein!, []);
    if (this.ligandModel) { this.v.removeModel(this.ligandModel); this.ligandModel = null; }
    for (const m of this.poseModels) this.v.removeModel(m);
    this.poseModels = [];
    entries.forEach((e, i) => {
      const n = e.ligand.atoms.length;
      const safeName = e.ligand.name.replace(/[\r\n\x00-\x1f]+/g, ' ').slice(0, 120);
      let xyz = `${n}\n${safeName}\n`;
      for (let k = 0; k < n; k++) xyz += `${Viewer.element(e.ligand.atoms[k].ad ?? e.ligand.atoms[k].type)} ${e.pose.coords[3 * k]} ${e.pose.coords[3 * k + 1]} ${e.pose.coords[3 * k + 2]}\n`;
      const m = this.v.addModel(xyz, 'xyz');
      m.setStyle({}, { stick: { radius: i === selected ? 0.3 : 0.15, colorscheme: LIG_COLORS[i % LIG_COLORS.length] } });
      this.poseModels.push(m);
    });
    this.v.render();
    return rebuilt;
  }
}
