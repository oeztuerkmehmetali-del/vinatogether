// Reproducible reference set: poses of lig.pdbqt vs rec.pdbqt scored by `qvina2.1 --score_only`.
// Usage: node generate.mjs   (needs ~/software/qvina/bin/qvina2.1; override with QVINA=...)
// Pose construction is deliberately independent of the TS prep code (own BRANCH parser).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fx = join(here, '..');
const QVINA = process.env.QVINA ?? join(homedir(), 'software/qvina/bin/qvina2.1');
const BOX = ['--center_x', '7.46', '--center_y', '5.38', '--center_z', '21.97', '--size_x', '20', '--size_y', '18', '--size_z', '20'];
const ligLines = readFileSync(join(fx, 'lig.pdbqt'), 'utf8').split(/\r?\n/);

// atom lines + torsion tree
const atomLineIdx = [], serialToIdx = new Map(), stack = [], branches = [];
ligLines.forEach((l, li) => {
  if (/^(ATOM|HETATM)/.test(l)) { serialToIdx.set(+l.slice(6, 11), atomLineIdx.length); atomLineIdx.push(li); }
  else if (l.startsWith('BRANCH')) { const [, a, b] = l.trim().split(/\s+/).map(Number); stack.push({ a: serialToIdx.get(a), b, start: atomLineIdx.length }); }
  else if (l.startsWith('ENDBRANCH')) { const s = stack.pop(); branches.push({ a: s.a, b: serialToIdx.get(s.b), moves: range(s.start, atomLineIdx.length) }); }
});
function range(a, b) { return Array.from({ length: b - a }, (_, i) => a + i); }
const base = atomLineIdx.map((li) => { const l = ligLines[li]; return [+l.slice(30, 38), +l.slice(38, 46), +l.slice(46, 54)]; });
const r3 = (p) => p.map((v) => Math.round(v * 1000) / 1000);

function rotate(xyz, br, deg) {
  const o = xyz[br.a], ax = xyz[br.b].map((v, k) => v - o[k]); const n = Math.hypot(...ax); const u = ax.map((v) => v / n);
  const th = (deg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const out = xyz.map((p) => p.slice());
  for (const i of br.moves) {
    const v = xyz[i].map((x, k) => x - o[k]);
    const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    out[i] = v.map((x, k) => x * c + cr[k] * s + u[k] * d * (1 - c) + o[k]);
  }
  return out;
}
const shift = (xyz, d) => xyz.map((p) => p.map((x, k) => x + d[k]));

function goldenModel(k) {
  const txt = readFileSync(join(fx, 'golden_seed42.pdbqt'), 'utf8').split('ENDMDL')[k];
  return txt.split('\n').filter((l) => /^ATOM/.test(l)).map((l) => [+l.slice(30, 38), +l.slice(38, 46), +l.slice(46, 54)]);
}
const g0 = goldenModel(0);
const longest = branches.map((b, i) => [i, b.moves.length]).sort((p, q) => q[1] - p[1]);
const poses = [
  ['golden_1', goldenModel(0), 'qvina golden seed42 model 1'],
  ['golden_2', goldenModel(1), 'qvina golden seed42 model 2'],
  ['golden_3', goldenModel(2), 'qvina golden seed42 model 3'],
  ['golden1_tors60', rotate(g0, branches[longest[0][0]], 60), `golden 1, torsion ${longest[0][0]} (${longest[0][1]} moving atoms) +60 deg`],
  ['golden1_tors120', rotate(g0, branches[longest[1][0]], 120), `golden 1, torsion ${longest[1][0]} (${longest[1][1]} moving atoms) +120 deg`],
  ['golden1_tors180', rotate(g0, branches[longest[2][0]], 180), `golden 1, torsion ${longest[2][0]} (${longest[2][1]} moving atoms) +180 deg`],
  ['golden1_multitors', branches.reduce((x, b, i) => rotate(x, b, 60 + 40 * i), g0), 'golden 1, every torsion rotated by 60+40*i deg (strained)'],
  ['golden1_shift15', shift(g0, [1.5, 0, 0]), 'golden 1 rigidly shifted +1.5 A in x'],
  ['golden1_shift15_diag', shift(g0, [0.9, -0.9, 0.9]), 'golden 1 rigidly shifted (0.9,-0.9,0.9) A'],
  ['golden1_clash', shift(g0, [0.5, 0.3, -0.4]), 'golden 1 shifted (0.5,0.3,-0.4) A (mild clash)'],
].map(([name, xyz, desc]) => ({ name, desc, xyz: xyz.map(r3) }));

const tmp = join(here, 'poses'); mkdirSync(tmp, { recursive: true });
const out = [];
for (const p of poses) {
  const lines = ligLines.slice();
  atomLineIdx.forEach((li, i) => {
    const l = lines[li], f = (v) => v.toFixed(3).padStart(8);
    lines[li] = l.slice(0, 30) + f(p.xyz[i][0]) + f(p.xyz[i][1]) + f(p.xyz[i][2]) + l.slice(54);
  });
  const file = join(tmp, `${p.name}.pdbqt`);
  writeFileSync(file, lines.join('\n'));
  const txt = execFileSync(QVINA, ['--receptor', join(fx, 'rec.pdbqt'), '--ligand', file, '--score_only', ...BOX], { encoding: 'utf8' });
  const num = (re) => { const m = re.exec(txt); if (!m) throw new Error(`${p.name}: missing ${re}\n${txt}`); return +m[1]; };
  const terms = { gauss1: num(/gauss 1\s*:\s*(\S+)/), gauss2: num(/gauss 2\s*:\s*(\S+)/), repulsion: num(/repulsion\s*:\s*(\S+)/), hydrophobic: num(/hydrophobic\s*:\s*(\S+)/), hbond: num(/Hydrogen\s*:\s*(\S+)/) };
  out.push({ ...p, qvina: { affinity: num(/Affinity:\s*(\S+)/), terms, warnings: /WARNING/.test(txt) } });
}
writeFileSync(join(here, 'refscore.json'), JSON.stringify({
  generated: new Date().toISOString(), qvina: QVINA, command: 'qvina2.1 --receptor rec.pdbqt --ligand <pose> --score_only ' + BOX.join(' '),
  note: 'qvina --score_only prints only Affinity (= (inter - intra_cancelled)/(1+0.0585*numTors), i.e. inter/(1+0.0585*numTors)) and the five RAW inter-molecular terms. It does NOT print the intramolecular energy; model::eval_adjusted subtracts it before the torsion correction.',
  poses: out,
}, null, 1));
console.log(out.map((o) => `${o.name} ${o.qvina.affinity}`).join('\n'));
