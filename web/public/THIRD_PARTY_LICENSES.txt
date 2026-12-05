# Third-Party Licenses & Notices

VinaTogether runs third-party scientific tools inside the browser as **separate, standalone WebAssembly CLI modules** communicating exclusively via text files in Emscripten MEMFS (never linked into the Apache-2.0 docking engine binary). Each component retains its upstream license below.

---

## 1. Open Babel (`obabel.wasm`) — GPL-2.0-only

- **Upstream project:** Open Babel (`https://github.com/openbabel/openbabel`, commit `cbd4db43`)
- **License:** GNU General Public License, Version 2.0 (`GPL-2.0-only`, https://www.gnu.org/licenses/old-licenses/gpl-2.0.en.html)
- **Usage in VinaTogether:** Standalone Wasm CLI module invoked for ligand 3D coordinate generation (`--gen3d`) and pH 7.4 protonation (`-p 7.4`).
- **Modifications & Corresponding Source:**
  - Patched pH model rules (restricting pyran/chromene ring oxygen and Cys/Tyr SMARTS patterns to terminal monovalent atoms `[OD1-0]` / `[SD1-0]`): tracked in `web/tools/dict/phmodel.txt`.
  - Complete Emscripten build script: `web/tools/build-obabel.sh`.
  - Corresponding source code for the compiled `obabel.wasm` binary served by the public VinaTogether instance is available via the upstream Open Babel repository (commit `cbd4db43`) combined with `web/tools/dict/phmodel.txt` and `web/tools/build-obabel.sh` in this repository.

## 2. AutoDock Vina / QuickVina 2 / QuickVina-W / scip-qvina (`engine/`, `wd-*.wasm`) — Apache-2.0

- **Upstream projects:** AutoDock Vina (O. Trott & A. J. Olson), QuickVina 2 & QuickVina-W (A. Alhossary, N. M. Hassan et al.), and `quantori/scip-qvina` (`https://github.com/quantori/scip-qvina`).
- **License:** Apache License, Version 2.0 (see `engine/LICENSE`).

## 3. reduce (`reduce.wasm`) — Apache-2.0

- **Upstream project:** Richardson Lab `reduce` (`https://github.com/rlabduke/reduce`)
- **License:** Apache License, Version 2.0.
- **Modifications:** Trimmed and extended wwPDB het dictionary (`web/tools/dict/reduce_het_min.txt`, 59 entries including 35 added ions, cofactors, and PTMs) and Emscripten build script (`web/tools/build-reduce.sh`).

## 4. fpocket & Qhull (`fpocket.wasm`) — MIT / Qhull

- **Upstream project:** Discngine `fpocket` (`https://github.com/Discngine/fpocket`) bundling Qhull (`http://www.qhull.org/`).
- **License:** MIT License (fpocket) and Qhull permissive license.
- **Build script:** `web/tools/build-fpocket.sh`.

## 5. JavaScript / TypeScript Dependencies (`web/package.json`)

- **3Dmol.js** (`3dmol`): BSD-3-Clause (`https://github.com/3dmol/3Dmol.js`)
- **Trystero** (`trystero`): MIT (`https://github.com/dmotz/trystero`)
- **qrcode-generator** (`qrcode-generator`): MIT (`https://github.com/kazuhikoarase/qrcode-generator`)
- **Dimorphite-DL protonation rules** (implemented in `web/tools/dict/phmodel.txt` & `web/src/tools/`): Apache-2.0 (Ropp et al., *J. Cheminform.* 11:14, 2019).

## 6. Benchmark & Example Datasets

- **CASF-2016 Core Set:** Official benchmark archive distributed by PDBbind-CN (Su et al., *J. Chem. Inf. Model.* 59:895–913, 2019); not redistributed in this repository (see `benchmarks/casf2016/EXTERNAL.md`).
- **PDB 3PTB** (bovine trypsin, `benchmarks/browser_p2p/inputs/3PTB.pdb` and `web/samples/3PTB.pdb`): RCSB Protein Data Bank (CC0 1.0 Public Domain).
- **ChEMBL / ZINC 300-compound screening set** (`benchmarks/browser_p2p/inputs/zinc300.{sdf,smi}`): Derived from public ChEMBL (CC BY-SA 3.0) and ZINC catalogs.
