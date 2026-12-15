# VinaTogether Browser Application (`web/`)

Zero-install browser molecular docking and WebRTC peer-to-peer screening application supporting **WebGPU**, **WebGL2**, **multi-threaded WebAssembly (`wasm-mt`)**, and **single-threaded WebAssembly (`wasm-st`)**, with end-to-end client-side preparation (PROPKA 3-inspired empirical pKa rules, Reduce H-bond optimization, Open Babel pH 7.4 protonation + lazy-loaded RDKit ETKDGv3/MMFF94s multi-pucker 3D embedding, fpocket cavity detection) and zero-trust P2P pose verification.

## Labeled Directory Layout

| Role | Path | Description |
|---|---|---|
| **[INPUTS]** | `samples/` | Bundled test complex (`3PTB.pdb`, `BEN.sdf`) for browser & compatibility checks |
| **[SOURCE — UI & P2P]** | `src/ui/`, `src/share/`, `src/workers/` | Application UI, IndexedDB campaign state (`resume.ts`), Web Workers, WebRTC mesh (`room.ts`, `campaign.ts`), and zero-trust physical pose verifier (`verify.ts`) |
| **[SOURCE — PREP]** | `src/prep/` | Client-side receptor & ligand preparation (PROPKA 3, 60-entry het dictionary incl. 36 added ions/cofactors/PTMs, SMILES/SDF/MOL2 -> PDBQT) |
| **[SOURCE — ENGINES]** | `src/engines/` | Browser compute backends (`webgpu/`, `webgl/`, `wasm/`) + atom-centric grid builder |
| **[SOURCE — WASM CORE]** | `wasm/src/`, `wasm/vendor/` | C++17 `wd_*` API wrapping the VinaTogether search & exact rescoring core for Emscripten |
| **[SOURCE — WASM TOOLS]** | `tools/src/`, `tools/vendor/`, `tools/dict/` | Source & dictionaries for in-browser Open Babel (with Eigen 3.4.0), lazy RDKit ETKDGv3, Reduce, and fpocket Wasm modules (`bash tools/fetch-vendor.sh` fetches pinned upstream commits) |
| **[STATIC ASSETS]** | `public/` | Hosted manuscript PDF, `example-session.json`, `security.html`, `licenses.html`, `SECURITY.md`, and `_headers` |
| **[SCRIPTS — BUILD]** | `wasm/build.sh`, `tools/build-*.sh`, `tools/pack-obabel-source.sh` | Emscripten (`3.1.74`) build scripts producing `wasm/dist/` and `tools/build/` (SHA-256 checksums recorded in `wasm/dist/SHA256SUMS` and `tools/build/SHA256SUMS`), plus GPL-2.0 source archiver |
| **[SCRIPTS — QA & DEPLOY]** | `scripts/check-isolation.mjs`, `scripts/check-compat.mjs`, `scripts/sync-all.sh` | COOP/COEP check, multi-browser engine harness, and atomic production bundle deploy |
| **[BENCHMARK]** | `../benchmarks/browser_p2p/` | 1-to-5 device heterogeneous WebRTC P2P session scaling harness (`scripts/run_phone5.mjs`), 300-ligand Wasm affinity script, and recorded results |
| **[DEPLOY CONFIG]** | `deploy/bwcloud-user-data.yaml`, `deploy/nostr-relay.py`, `DEPLOY.md` | Production nginx / cloud-init config, hardened BIP-340 signaling + `/turn` service, strict CSP + COOP/COEP headers, and TLS-443 TURN setup |
| **[OUTPUT]** | `dist/` (gitignored) | Production static bundle served at `https://vinatogether.192-52-42-129.sslip.io/` (`vinatogether.biologie.uni-freiburg.de` pending campus DNS) |
