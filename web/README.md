# VinaTogether Browser Application (`web_app/`)

Zero-install browser molecular docking and WebRTC peer-to-peer screening application supporting **WebGPU**, **WebGL2**, **multi-threaded WebAssembly (`wasm-mt`)**, and **single-threaded WebAssembly (`wasm-st`)**, with end-to-end client-side preparation (PROPKA 3 receptor pKa, Reduce H-bond optimization, OpenBabel/SMARTS ligand 3D + pH protomer enumeration, fpocket cavity detection) and zero-trust P2P pose verification.

## Labeled Directory Layout

| Role | Path | Description |
|---|---|---|
| **[INPUTS]** | `samples/` | Bundled test complexes (`3PTB.pdb`, `BEN.sdf`, factor Xa, etc.) for instant browser & CI runs |
| **[SOURCE — UI & P2P]** | `src/ui/`, `src/share/` | Application UI, IndexedDB campaign state (`resume.ts`), WebRTC mesh (`room.ts`, `campaign.ts`), and zero-trust physical pose verifier (`verify.ts`) |
| **[SOURCE — PREP]** | `src/prep/` | Client-side receptor & ligand preparation (PROPKA 3, 35-CCD cofactors/PTMs, SMILES/SDF/MOL2 -> PDBQT) |
| **[SOURCE — ENGINES]** | `src/engines/` | Browser compute backends (`webgpu/`, `webgl/`, `wasm/`) + atom-centric grid builder |
| **[SOURCE — WASM CORE]** | `wasm/src/`, `wasm/vendor/` | C++17 `wd_*` API wrapping the VinaTogether search & exact rescoring core for Emscripten |
| **[SOURCE — WASM TOOLS]** | `tools/src/`, `tools/vendor/`, `tools/dict/` | Source & dictionaries for in-browser OpenBabel, Reduce, and fpocket Wasm modules |
| **[SCRIPTS — BUILD]** | `wasm/build.sh`, `tools/build-*.sh` | Emscripten (`3.1.74`) build scripts producing `wasm/dist/` and `public/tools/` |
| **[SCRIPTS — QA & SYNC]** | `scripts/check-isolation.mjs`, `scripts/check-compat.mjs`, `scripts/sync-home.sh`, `scripts/sync-all.sh` | COOP/COEP check, multi-browser engine harness, live file-watcher sync (`home`), and multi-host deploy (`home`, `nikon`, `bwcloud-tools`) |
| **[BENCHMARK]** | `docs/scaling-2026-12-01/` | 1-to-5 device heterogeneous WebRTC P2P session scaling harness (`series_win.mjs`) and clean run logs (`clean_*.log`) |
| **[DEPLOY CONFIG]** | `deploy/bwcloud-user-data.yaml`, `public/_headers`, `DEPLOY.md` | Production nginx / cloud-init config, strict CSP + COOP/COEP headers, and TURN setup |
| **[OUTPUT]** | `dist/` | Production static bundle served at `https://vinatogether.192-52-42-129.sslip.io/vinatogether/` (`vinatogether.biologie.uni-freiburg.de` pending campus DNS) |
