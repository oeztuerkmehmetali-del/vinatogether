# wasm/ - Browser WebAssembly docking core

C++ port of the VinaTogether search + scoring core, exported through `src/webdock_api.cpp` (`wd_*` C API) and shipped as `dist/wd-{st,mt}.wasm`.

## Desktop (`engine/`) vs Browser (`web/wasm/vendor/lib/`)

The two C++ directories are intentionally separate builds of the same docking algorithm — **not** accidentally out-of-sync duplicates:

- **`engine/src/lib/` (Desktop CLI):** Full native C++ engine (`AVX2` SIMD grid interpolation, `Boost.Thread` row-parallel grid setup, filesystem I/O, and CLI `--batch --wide` scheduling).
- **`web/wasm/vendor/lib/` (Browser Wasm):** Emscripten-trimmed snapshot omitting native-only code (`grid_avx2.cpp`, `my_pid.*`, `parallel_progress.*`, `non_cache.*`, `pdb.*`, `tee.h`) and adapted for browser memory limits (single-precision `f32` grids for search and post-search BFGS refinement, `f64` bookkeeping, and exact direct-sum final rescoring; only native C++ refines on `non_cache`).

Both share the same Vina torsional-entropy scoring formula, Quick early-stopping rule (`0.20 * N_steps`), and Wide spatial octree algorithm.

Build: `wasm/build.sh native|st|mt` (Emscripten 3.1.74 pinned in `~/software/emsdk`; header-only Boost from the system).
- `native`: `build/native/wdtest`, reference for parity.
- `st`: single-thread wasm. `mt`: pthread wasm (needs COOP/COEP, `crossOriginIsolated`).
- Outputs in `build/<target>/`; the app ships the copies under `dist/`.

Parity (seed 42, exhaustiveness 4, FXa): native -10.3328, wasm-st and wasm-mt -10.3411 (byte-identical poses), qvina 2.1 -10.4.
Browser grids are `f32` with `f64` bookkeeping and exact direct-sum rescoring; the WebGPU engine is `f32` and is held to a tolerance, not identity.

Tests: `wasm/test/` (native driver and `intra_ref.json`, the intramolecular energy reference for `src/prep/intra.ts`).
Licence: vendored qvina/Vina sources keep their Apache-2.0 headers.
