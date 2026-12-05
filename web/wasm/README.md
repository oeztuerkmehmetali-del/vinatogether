# wasm/ - Vina-faithful docking core (CPU fallback engine)

C++ port of the qvina 2.1 search + scoring, exported through `src/webdock_api.cpp` (`wd_*` C API).

Build: `wasm/build.sh native|st|mt` (Emscripten 3.1.74 pinned in `~/software/emsdk`; header-only Boost from the system).
- `native`: `build/native/wdtest`, reference for parity.
- `st`: single-thread wasm. `mt`: pthread wasm (needs COOP/COEP, `crossOriginIsolated`).
- Outputs in `build/<target>/`; the app ships the copies under `dist/`.

Parity (seed 42, exhaustiveness 4, FXa): native -10.3328, wasm-st and wasm-mt -10.3411 (byte-identical poses), qvina 2.1 -10.4.
Float64 throughout, so the CPU path tracks Vina; the WebGPU engine is f32 and is held to a tolerance, not identity.

Tests: `wasm/test/` (native driver and `intra_ref.json`, the intramolecular energy reference for `src/prep/intra.ts`).
Licence: vendored qvina/Vina sources keep their Apache-2.0 headers.
