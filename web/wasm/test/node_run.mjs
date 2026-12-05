// node wasm/test/node_run.mjs <st|mt> case.bin exhaustiveness seed threads -> prints modes + sha of coords (determinism check)
import fs from 'node:fs'; import crypto from 'node:crypto'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const [, , kind, casef, exhS, seedS, thrS] = process.argv;
const mod = await (await import(path.join(here, `../build/${kind}/wd-${kind}.js`))).default();
const b = fs.readFileSync(casef); const dv = new DataView(b.buffer, b.byteOffset, b.byteLength); let p = 0;
const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; }, f64 = () => { const v = dv.getFloat64(p, true); p += 8; return v; };
const take = (n) => { const s = b.subarray(p, p + n); p += n; return s; };
i32(); const origin = [f64(), f64(), f64()], sp = f64(), dims = [i32(), i32(), i32()]; const nt = i32(), nl = i32(); const names = take(nl);
const maps = take(nt * dims[0] * dims[1] * dims[2] * 4); const na = i32(); const xyzq = take(na * 32); const al = i32(); const ad = take(al);
const nb = i32(); const bonds = take(nb * 8); const off = take((nb + 1) * 4); const offAt = p - (nb + 1) * 4; const mv = take(dv.getInt32(offAt + nb * 4, true) * 4);
const nr = i32(); const rxyz = take(nr * 12); const rty = take(nr);
const allocs = []; const put = (a) => { const q = mod._malloc(a.byteLength + 1); new Uint8Array(mod.HEAPU8.buffer).set(a, q); allocs.push(q); return q; };
const cs = (a) => { const t = new Uint8Array(a.length + 1); t.set(a); return put(t); };
const XSN = new TextEncoder().encode('C_H\nC_P\nN_P\nN_D\nN_A\nN_DA\nO_P\nO_D\nO_A\nO_DA\nS_P\nP_P\nF_H\nCl_H\nBr_H\nI_H\nMet_D\0');
const exh = +exhS, seed = +seedS, thr = +thrS;
const t0 = performance.now();
const o = put(new Uint8Array(new Float64Array(origin).buffer)); const d = put(new Uint8Array(new Int32Array(dims).buffer));
// copy to aligned arrays (subarrays of a Buffer are not necessarily aligned)
const copy = (u) => new Uint8Array(u);
const rc = mod._wd_begin(o, sp, d, nt, cs(names), put(copy(maps)), na, put(copy(xyzq)), cs(ad), nb, put(copy(bonds)), put(copy(off)), put(copy(mv)), exh, seed, 9, +(process.env.WD_EARLY ?? 0), +(process.env.WD_WIDE ?? 0));
if (rc) { console.log('ERR', mod.UTF8ToString(mod._wd_error())); process.exit(1); }
if (mod._wd_set_receptor(put(copy(rxyz)), put(copy(rty)), nr, put(XSN))) { console.log('ERR', mod.UTF8ToString(mod._wd_error())); process.exit(1); }
mod._wd_start(thr); while (mod._wd_pump() < exh) { if (kind === 'mt') await new Promise(r => setTimeout(r, 20)); }
const co = mod._malloc(9 * 3 * na * 4), st = mod._malloc(27 * 8);
const n = mod._wd_finish(co, st); if (n < 0) { console.log('ERR', mod.UTF8ToString(mod._wd_error())); process.exit(1); }
const S = new Float64Array(mod.HEAPU8.buffer.slice(st, st + 27 * 8)); const C = new Uint8Array(mod.HEAPU8.buffer.slice(co, co + n * 3 * na * 4));
for (let i = 0; i < n; i++) console.log(i + 1, S[3 * i].toFixed(4), S[3 * i + 1].toFixed(3), S[3 * i + 2].toFixed(3));
console.log('sha256', crypto.createHash('sha256').update(C).update(new Uint8Array(S.buffer, 0, n * 24)).digest('hex'));
console.log('elapsed_ms', Math.round(performance.now() - t0));
