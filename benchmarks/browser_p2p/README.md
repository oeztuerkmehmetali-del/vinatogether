# Browser Peer-to-Peer Multi-Device Scaling Benchmark (`benchmarks/browser_p2p/`)

Live 1-to-5 device heterogeneous WebRTC browser pooling benchmark on **PDB 3PTB** (bovine $\beta$-trypsin, `fpocket`-detected catalytic pocket, exhaustiveness 8, pH 7.4 in-browser preparation) and paired current-engine single-thread WebAssembly affinity verification.

## Hardware Inventory (Live 5-Device Sweep, `2026-12-05`)

| Order | Role | Hardware | Browser Lanes |
| :---: | :--- | :--- | :--- |
| 1 | Host laptop | AMD Ryzen AI 9 HX PRO 370 | 21 Wasm threads + Radeon 890M WebGPU |
| 2 | Home desktop PC | Windows PC (headless Chrome over SSH, software-throttled) | 5 Wasm threads + throttled WebGPU |
| 3 | Workstation | Intel Core i7-14700K Linux host | 16 Wasm threads |
| 4 | Cloud VM | bwCloud Ubuntu instance (Freiburg) | 16 Wasm threads |
| 5 | Smartphone | Honor Magic V2 (Snapdragon 8 Gen 2, 8 ARM cores) | Mobile Chrome (Wasm) |

## Contents

- **`inputs/3PTB.pdb`**: Raw RCSB PDB 3PTB crystal structure prepared automatically in-browser (`reduce.wasm` + empirical pKa rules + `fpocket.wasm`).
- **`inputs/zinc300.{sdf,smi}`**: 300 drug-like small molecules combining 24 ChEMBL and 276 ZINC compounds (`active_` / `decoy_` identifier prefixes in the historical `2026-12-05` input files reflect their source ChEMBL/ZINC catalog subsets rather than trypsin-specific bioactivity; target-specific binder enrichment is evaluated across all 57 CASF-2016 targets in `benchmarks/casf2016/`).
- **`scripts/run_phone5.mjs`**: Live multi-device WebRTC scaling harness reproducing the 1-to-5 device series by setting `REMOTE` (`""` for 1 device, `"desktop"` for 2, `"desktop,workstation"` for 3, `"desktop,workstation,cloud"` for 4, plus interactive smartphone peer for 5) and `PRESET=normal|quick`.
- **`scripts/run_3ptb_wasm_affinities.mjs`**: Reproduces `results/scores300_3ptb_std_vs_quick_affinities.tsv` using the exact production browser WebAssembly engine (`wd-st.wasm`) across all 300 prepared compounds in `web/public/example-session.json` (`--limit N` supported for fast smoke verification).
- **`results/sweep300_20261205_*.log`**: Raw single-trial ($n = 1$ per point) 1-to-5 device Quick (`100 s → 34 s`, `2.9×`) and Standard (`336 s → 78 s`, `4.3×`) scaling logs (`300/300` settled, `0` pose rejections; ephemeral `#join=` room secrets redacted).
- **`results/scores300_20261205_{quick,normal}_5.json`**: Rank-ordered 5-device output tables from the `2026-12-05` live run (Spearman $\rho = 0.951$, identical top-5 set `{CHEMBL354419, ZINC000000727968, ZINC000000052495, ZINC000000158210, CHEMBL256382}`; the historical DOM scraper left the parsed affinity text column `null` while preserving score-sorted row order).
- **`results/scores300_3ptb_std_vs_quick_affinities.tsv`**: Complete paired 300-compound current-engine `wd-st.wasm` Standard vs Quick numeric affinity table (`exhaustiveness = 8`, `seed = 42`, 0 nulls): Spearman $\rho = 0.981$ ($p = 9.4 \times 10^{-215}$), Pearson $R = 0.981$, $\text{MAE} = 0.084~\text{kcal/mol}$, identical top-3 hits, 4/5 top-5 overlap, and 9/10 top-10 overlap (`2.89×` single-thread Quick speed-up).

## Reproducing the Benchmark

```bash
# 1. Paired 300-compound current-engine Wasm Standard vs Quick affinity table (use --limit 3 for a quick smoke check):
node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs

# 2. Live 1-to-5 device WebRTC scaling run (requires SSH hosts + mobile peer for 5 devices):
PRESET=normal REMOTE="desktop,workstation,cloud" WIN_REMOTE="desktop" \
  node benchmarks/browser_p2p/scripts/run_phone5.mjs https://vinatogether.192-52-42-129.sslip.io/
```
