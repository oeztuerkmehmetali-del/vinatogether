# Browser Peer-to-Peer Multi-Device Scaling Benchmark (`benchmarks/browser_p2p/`)

Live 1-to-5 device heterogeneous WebRTC browser pooling benchmark on **PDB 3PTB** (bovine $\beta$-trypsin, `fpocket`-detected catalytic pocket, exhaustiveness 8, pH 7.4 in-browser preparation).

## Contents

- **`inputs/3PTB.pdb`**: Raw RCSB PDB 3PTB crystal structure prepared automatically in-browser (`reduce.wasm` + empirical pKa rules + `fpocket.wasm`).
- **`inputs/zinc300.{sdf,smi}`**: 300 drug-like small molecules combining 24 ChEMBL and 276 ZINC compounds (note: `active_` / `decoy_` identifier prefixes in the historical `2026-12-05` input files reflect their source ChEMBL/ZINC catalog subsets rather than trypsin-specific bioactivity; target-specific binder enrichment is evaluated separately across all 57 CASF-2016 targets in `benchmarks/casf2016/`).
- **`scripts/run_phone5.mjs`**: Multi-device WebRTC harness coordinating the host laptop, Windows desktop PC (launched via headless Chrome over SSH without discrete-GPU hardware acceleration flags, explaining its CPU-throttled `20.5 s/lig` rate), Linux workstation, bwCloud Ubuntu VM, and mobile smartphone over one shared `#join=` room link.
- **`results/sweep300_20261205_*.log`**: Raw single-trial ($n = 1$ per point) 1-to-5 device Quick (`100 s → 34 s`, `2.9×`) and Standard (`336 s → 78 s`, `4.3×`) scaling logs (`300/300` settled, `0` zero-trust pose verification rejections).
- **`results/scores300_20261205_{quick,normal}_5.json`**: Rank-ordered 5-device output tables from the `2026-12-05` live run (Spearman rank correlation $\rho = 0.951$, identical top-5 candidate set `{CHEMBL354419, ZINC000000727968, ZINC000000052495, ZINC000000158210, CHEMBL256382}` with ranks #3/#4 swapped between Quick and Standard; note that the historical `2026-12-05` DOM scraper parsed Unicode-minus `"mode 1: −..."` cell text as `null` before the regex fix in `scripts/run_phone5.mjs`, whereas `web/public/example-session.json` archives a standalone single-device Standard reference session from `2026-12-06` [`seed = 42`] with full 9-mode 3D coordinates and `kcal/mol` Vina affinities for all 300 compounds).
