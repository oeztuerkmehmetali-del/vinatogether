# VinaTogether Benchmarks (`benchmarks/`)

Complete inputs, execution/evaluation scripts, archived raw runs, and post-analysis outputs reproducing all tables and figures in the VinaTogether manuscript.

## Benchmark Suites

| Suite | Role Layout | Scope & Outputs |
| :--- | :--- | :--- |
| **[`casf2016/`](casf2016/README.md)** | `[INPUTS]` `inputs/` · `[SCRIPTS]` `scripts/` · `[RUNS]` `runs/` · `[RESULTS]` `results/` | 6-engine native C++ CASF-2016 benchmark (`285` crystal pocket + blind, `57` 6-core scaling, `57 × 285` cross-docking screening; `101,574` dockings) + 57-complex browser `wd-st.wasm` parity (Tables 1, 2, E1, E2; Figs 2–3) |
| **[`browser_p2p/`](browser_p2p/README.md)** | `[INPUTS]` `inputs/` · `[SCRIPTS]` `scripts/` · `[RESULTS]` `results/` | Live 1-to-5 device heterogeneous WebRTC browser pooling on PDB `3PTB` (`300` ChEMBL + ZINC compounds) + paired current-engine 300-compound Wasm Standard vs Quick affinity check (Fig 4; Extended Methods E4) |

## Quick Offline Verification

```bash
# Recompute exact tie-averaged Table 2, Extended Table E2, paired CIs, and SCREENING_POST_ANALYSIS.md (< 3 s):
python3 benchmarks/casf2016/scripts/eval_tieavg.py

# Smoke-test the paired 300-compound browser Wasm affinity generator (1 ligand):
node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs --limit 1 --out /tmp/smoke_3ptb.tsv
```
