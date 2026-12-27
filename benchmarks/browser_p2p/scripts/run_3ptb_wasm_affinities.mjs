#!/usr/bin/env node
/**
 * Paper target: Extended Methods E4 (paired 300-compound browser wd-st.wasm Standard vs Quick affinity parity).
 * Reproduces benchmarks/browser_p2p/results/scores300_3ptb_std_vs_quick_affinities.tsv
 * using the exact production browser WebAssembly engine (wd-st.wasm) on single-precision
 * (f32) grids across all 300 prepared ChEMBL/ZINC ligands in web/public/example-session.json.
 *
 * Usage:
 *   node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs [--limit N] [--out PATH]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const WEB = path.join(REPO, 'web');

const args = process.argv.slice(2);
const argVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const LIMIT = Number(argVal('--limit', '0')) || 0;
const OUT = path.resolve(argVal('--out', path.join(HERE, '../results/scores300_3ptb_std_vs_quick_affinities.tsv')));
const SESSION = path.resolve(argVal('--session', path.join(WEB, 'public/example-session.json')));

const { createServer } = await import(pathToFileURL(path.join(WEB, 'node_modules/vite/dist/node/index.js')).href);
const vite = await createServer({
  root: WEB,
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: { ignored: () => true } },
  optimizeDeps: { noDiscovery: true },
  appType: 'custom',
  logLevel: 'error',
});

try {
  const { WasmEngine } = await vite.ssrLoadModule('/src/engines/wasm/engine.ts');
  const { parseReceptor, parseLigand, buildGridsReply, gridTypesFor } = await vite.ssrLoadModule('/src/prep/api.ts');

  const session = JSON.parse(fs.readFileSync(SESSION, 'utf8')).resume;
  const rec = parseReceptor(session.receptor.text, session.receptor.format);
  const box = session.box;
  const rows = LIMIT > 0 ? session.rows.slice(0, LIMIT) : session.rows;
  const allLigands = rows.map((r) => ({ name: r.name, lig: parseLigand(r.mol).ligand }));
  const allTypes = [...new Set(allLigands.flatMap((x) => gridTypesFor(x.lig)))];
  const grids = buildGridsReply(rec, { box, types: allTypes });

  const eng = new WasmEngine('wasm-st');
  await eng.init(grids.receptor);
  const results = [];
  try {
    for (let i = 0; i < allLigands.length; i++) {
      const { name, lig } = allLigands[i];
      const t0 = performance.now();
      const std = await eng.dock({ grids, ligand: lig, box, exhaustiveness: 8, seed: 42, numModes: 9, wideMode: false });
      const stdMs = Math.round(performance.now() - t0);
      const t1 = performance.now();
      const qck = await eng.dock({ grids, ligand: lig, box, exhaustiveness: 8, seed: 42, numModes: 9, quickShare: 0.2, wideMode: false });
      const qckMs = Math.round(performance.now() - t1);
      const sAff = std.poses[0].affinity;
      const qAff = qck.poses[0].affinity;
      results.push({ name, sAff, qAff, diff: qAff - sAff, stdMs, qckMs });
      if ((i + 1) % 25 === 0 || i + 1 === allLigands.length) {
        console.error(`[${i + 1}/${allLigands.length}] ${name}: std=${sAff.toFixed(3)} quick=${qAff.toFixed(3)} (${stdMs}/${qckMs} ms)`);
      }
    }
  } finally {
    eng.dispose();
  }

  const sOrder = [...results].sort((a, b) => a.sAff - b.sAff || a.name.localeCompare(b.name));
  const qOrder = [...results].sort((a, b) => a.qAff - b.qAff || a.name.localeCompare(b.name));
  const sRank = new Map(sOrder.map((r, i) => [r.name, i + 1]));
  const qRank = new Map(qOrder.map((r, i) => [r.name, i + 1]));

  // Preserve existing native QuickVina 2.1 reference columns when overwriting the archived TSV
  const qvMap = new Map();
  if (fs.existsSync(OUT)) {
    const prev = fs.readFileSync(OUT, 'utf8').trim().split(/\r?\n/);
    const hdr = prev[0]?.split('\t') ?? [];
    const ni = hdr.indexOf('name'), qi = hdr.indexOf('qv21_kcal_mol'), ri = hdr.indexOf('qv21_rank');
    if (ni >= 0 && qi >= 0 && ri >= 0) {
      for (const ln of prev.slice(1)) {
        const cols = ln.split('\t');
        if (cols[ni] && cols[qi] && cols[ri]) qvMap.set(cols[ni], [cols[qi], cols[ri]]);
      }
    }
  }
  const hasQv = qvMap.size === sOrder.length && sOrder.every((r) => qvMap.has(r.name));
  const outLines = [
    'name\tstd_kcal_mol\tquick_kcal_mol\tdiff_kcal_mol\tstd_rank\tquick_rank\tstd_wall_ms\tquick_wall_ms' +
    (hasQv ? '\tqv21_kcal_mol\tqv21_rank' : ''),
  ];
  for (const r of sOrder) {
    const cols = [
      r.name,
      r.sAff.toFixed(3),
      r.qAff.toFixed(3),
      r.diff.toFixed(3),
      sRank.get(r.name),
      qRank.get(r.name),
      r.stdMs,
      r.qckMs,
    ];
    if (hasQv) cols.push(...qvMap.get(r.name));
    outLines.push(cols.join('\t'));
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, outLines.join('\n') + '\n');
  console.log(`Wrote ${OUT} (${results.length} ligands).`);
} finally {
  await vite.close();
}
