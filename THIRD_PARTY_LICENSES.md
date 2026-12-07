# Third-Party Licenses & Notices

VinaTogether runs third-party scientific tools inside the browser as **separate, standalone WebAssembly CLI modules** communicating exclusively via text files in Emscripten MEMFS (never linked into the Apache-2.0 docking engine binary). Each component retains its upstream license below.

---

## 1. Open Babel (`obabel.wasm`) — GPL-2.0-only

- **Upstream project:** Open Babel (`https://github.com/openbabel/openbabel`, release `openbabel-3-1-1`, commit `cbd4db43`)
- **License:** GNU General Public License, Version 2.0 (`GPL-2.0-only`, full text at `https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt`)
- **Usage in VinaTogether:** Standalone Emscripten CLI Wasm module invoked on isolated MEMFS inputs/outputs for ligand 3D coordinate generation (`--gen3d`) and pH 7.4 protonation (`-p 7.4`).
- **Modifications & Corresponding Source Offer (GPL-2.0 §3):**
  - Patched pH model rules (restricting pyran/chromene ring oxygen and Cys/Tyr SMARTS patterns to terminal monovalent atoms `[OD1-0]` / `[SD1-0]` and adding Dimorphite-DL medicinal-chemistry ionization patterns): tracked in `web/tools/dict/phmodel.txt`.
  - Complete Emscripten compilation flags and file list: `web/tools/build-obabel.sh`.
  - Complete corresponding source code for `obabel.wasm` consists of Open Babel commit `cbd4db43` (`https://github.com/openbabel/openbabel/archive/cbd4db43f0bf42e57452f21fb9f0cd9f93e696dd.tar.gz`) combined with `web/tools/dict/phmodel.txt` and `web/tools/build-obabel.sh` in the public VinaTogether repository (`https://github.com/oeztuerkmehmetali-del/vinatogether`), and is also provided directly on request to `mehmet.oeztuerk@biologie.uni-freiburg.de` for at least three years from distribution.

## 2. AutoDock Vina / QuickVina 2 / QuickVina-W / scip-qvina (`engine/`, `wd-*.wasm`) — Apache-2.0

- **Upstream projects:** AutoDock Vina (O. Trott & A. J. Olson, The Scripps Research Institute), QuickVina 2 & QuickVina-W (A. Alhossary, N. M. Hassan et al.), and `quantori/scip-qvina` (`https://github.com/quantori/scip-qvina`).
- **License:** Apache License, Version 2.0 (see `engine/LICENSE`).

## 3. Boost C++ Libraries (`engine/`, `wd-*.wasm`) — BSL-1.0

- **Upstream project:** Boost C++ Libraries (`https://www.boost.org/`)
- **License:** Boost Software License, Version 1.0 (`BSL-1.0`, `https://www.boost.org/LICENSE_1_0.txt`).

## 4. reduce (`reduce.wasm`) & UCSF `libpdb` — Apache-2.0 & UC Regents BSD Notice

- **Upstream project:** Richardson Lab `reduce` (`https://github.com/rlabduke/reduce`, commit `6749e64d`, J. M. Word et al., Duke University)
- **License:** Apache License, Version 2.0, incorporating `libpdb` developed by the University of California, San Francisco:
  > Copyright (c) 1992 The Regents of the University of California. All rights reserved.  
  > Redistribution and use in source and binary forms are permitted provided that the above copyright notice and this paragraph are duplicated in all such forms and that any documentation, advertising materials, and other materials related to such distribution and use acknowledge that the software was developed by the University of California, San Francisco. The name of the University may not be used to endorse or promote products derived from this software without specific prior written permission. THIS SOFTWARE IS PROVIDED ``AS IS'' AND WITHOUT ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, WITHOUT LIMITATION, THE IMPLIED WARRANTIES OF MERCHANTIBILITY AND FITNESS FOR A PARTICULAR PURPOSE. (With modifications by J. Michael Word, Duke University.)
- **Modifications:** Trimmed and extended wwPDB het dictionary (`web/tools/dict/reduce_het_min.txt`, 59 entries including 35 added ions, cofactors, and PTMs) and Emscripten build script (`web/tools/build-reduce.sh`).

## 5. fpocket & Qhull (`fpocket.wasm`) — MIT / Qhull

- **Upstream project:** Discngine `fpocket` (`https://github.com/Discngine/fpocket`, commit `4bb0d844`, P. Schmidtke & V. Le Guilloux) bundling Qhull (`http://www.qhull.org/`, C. B. Barber / The Geometry Center).
- **License:** MIT License (`fpocket`) and Qhull permissive license.
- **Build script:** `web/tools/build-fpocket.sh` (with stubbed non-PDB VMD molfile entry points).

## 6. JavaScript / TypeScript Dependencies (`web/package.json`)

- **3Dmol.js** (`3dmol`): BSD-3-Clause (`https://github.com/3dmol/3Dmol.js`)
- **Trystero** (`trystero`): MIT (`https://github.com/dmotz/trystero`)
- **qrcode-generator** (`qrcode-generator`): MIT (`https://github.com/kazuhikoarase/qrcode-generator`)
- **Dimorphite-DL protonation rules** (implemented in `web/tools/dict/phmodel.txt` & `web/src/tools/`): Apache-2.0 (Ropp et al., *J. Cheminform.* 11:14, 2019).

## 7. Benchmark & Example Datasets

- **CASF-2016 Core Set:** Official benchmark archive distributed by PDBbind-CN (Su et al., *J. Chem. Inf. Model.* 59:895–913, 2019); not redistributed in this repository (see `benchmarks/casf2016/EXTERNAL.md`).
- **PDB 3PTB** (bovine trypsin, `benchmarks/browser_p2p/inputs/3PTB.pdb` and `web/samples/3PTB.pdb`): RCSB Protein Data Bank (CC0 1.0 Public Domain).
- **ChEMBL / ZINC 300-compound screening set** (`benchmarks/browser_p2p/inputs/zinc300.{sdf,smi}` and `web/public/example-session.json`): 300 public drug-like small molecules derived from ChEMBL (CC BY-SA 3.0) and ZINC catalogs.
