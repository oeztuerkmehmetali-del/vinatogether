# Third-party licences (tools/)

Verified by reading the vendored files. Redistribution of the Wasm binaries in a static web app / hosted public web service is permitted by all upstream licences under the conditions below:
- `reduce` (`Apache-2.0` + UCSF `libpdb` BSD notice) and `fpocket` (`MIT` + `Qhull` + `UIUC Open Source License` for header-only VMD molfile types) run in `tools.worker.ts` (`src/tools/receptor.ts`) with zero GPL-2.0 imports.
- `Open Babel` (`GPL-2.0-only`) runs as a separate standalone CLI Wasm binary in its own isolated OS-thread Web Worker (`obabel.worker.ts` / `src/tools/obabel.ts`) communicating strictly via plain-text `postMessage` IPC ("mere aggregation" under GPL-2.0 § 2, keeping `GPL-2.0-only` completely separate from `Apache-2.0` workers), with complete corresponding source served from the same server (`./source/obabel-3.1.1-vinatogether-src.tar.gz`, GPL-2.0 § 3(a)).

| Component | Upstream (commit) | Licence | Evidence | Obligations for the web app |
|---|---|---|---|---|
| reduce | rlabduke/reduce `6749e64d` | Apache-2.0 | `vendor/reduce/LICENSE`, `NOTICE` | Ship LICENSE + NOTICE text (attribution to Richardson lab / J. M. Word); state changes (we only trim the het dictionary and add build scripts) |
| reduce `libpdb/` | same | UC Regents (UCSF) BSD-style: redistribution allowed if copyright paragraph is duplicated and docs acknowledge "developed by the University of California, San Francisco"; no endorsement | `vendor/reduce/libpdb/LICENSE.txt` | Reproduce that paragraph + acknowledgement in the app's credits |
| reduce per-file "free software" header (J. M. Word 1999) | same | superseded by Apache-2.0 per `NOTICE` ("with the authors' agreement") | `vendor/reduce/NOTICE` | none beyond Apache-2.0 |
| Open Babel | openbabel/openbabel `openbabel-3-1-1` (`cbd4db43`) | GPL-2.0 | `vendor/openbabel/COPYING` | Copyleft: `tools/build/obabel.{js,wasm}` is a modified build (subset of sources, embedded data files, Wasm). Ship the GPL-2.0 text and this source offer; the complete corresponding source = this repository plus `tools/build-obabel.sh` (pinned commit, exact flags). Changes: restricted source list (no other formats, descriptors, fingerprints, charge models, Eigen/RDKit/InChI code), data embedded at `/babel/3.1.0` |
| fpocket | Discngine/fpocket `4bb0d844` | MIT (c) 2020 Schmidtke & Le Guilloux | `vendor/fpocket/LICENSE` | Keep copyright + permission notice |
| Qhull (bundled in fpocket) | `fpocket/src/qhull`, (c) 1993-2015 C.B. Barber / Geometry Center | Qhull licence: free to copy, modify, redistribute with notice | `vendor/fpocket/QHULL_COPYING.txt`, `src/qhull/COPYING.txt` | Keep notice |
| VMD molfile plugin headers (`fpocket/plugins/include`, `.../libmolfile_plugin.h`) | bundled | UIUC VMD plugin licence (header-only use here) | headers only | The molfile plugin library is NOT linked: `src/molfile_stub.c` stubs the parm7/pdbx entry points; only PDB input is supported |

Het dictionary: `dict/reduce_het_min.txt` (7.9 kB, 24 residues: ACE NME NH2 HOH SO4 GOL EDO PO4 NAG ACT PEG DMS FMT TRS MPD, ions CL NA ZN MG CA K MN FE CU) is cut from upstream `reduce_wwPDB_het_dict.txt` (63 MB, not shipped). HETATM groups outside this list are built without a dictionary entry (reduce warns and skips them); standard amino acids/nucleotides are built into reduce (`StdResH.cpp`).

## Prebuilt alternative evaluated, not used: durrantlab/molmoda
Repo `LICENSE.md` is the GNU GPL v2 (read from the sparse checkout). Its prebuilt `public/js/{reduce,fpocketweb,obabel-wasm}` were NOT vendored and their per-component licences were not individually audited. Compiling from the permissive upstreams above avoids GPL-2.0 for reduce and fpocket. Open Babel itself is GPL-2.0 (upstream) and is now built from source here (owner decision, 2026-11-24); molmoda binaries remain unused.
