# Browser Peer-to-Peer Multi-Device Scaling Benchmark (`benchmarks/browser_p2p/`)

Live 1-to-5 device heterogeneous WebRTC browser pooling benchmark on **PDB 3PTB** (bovine $\beta$-trypsin, `fpocket`-detected catalytic pocket, exhaustiveness 8, pH 7.4 in-browser preparation) and paired current-engine single-thread WebAssembly affinity verification, reproducing **Figure 4**, **Section 2.6**, and **Supplementary Table S2 (Supplementary Note S4)**. See [`../README.md`](../README.md) for the complete paper-to-codebase index.

## Hardware Inventory (Live 5-Device Sweep, `2026-12-05`)

| Order | Role | Hardware | Browser Lanes |
| :---: | :--- | :--- | :--- |
| 1 | Host laptop | AMD Ryzen AI 9 HX PRO 370 | 21 Wasm threads + Radeon 890M WebGPU |
| 2 | Home desktop PC | Windows PC (headless Chrome over SSH, software-throttled) | 5 Wasm threads + throttled WebGPU |
| 3 | Workstation | Intel Core i7-14700K Linux host | 16 Wasm threads |
| 4 | Cloud VM | bwCloud Ubuntu instance (Freiburg) | 16 Wasm threads |
| 5 | Smartphone | Honor Magic V2 (Snapdragon 8 Gen 2, 8 ARM cores) | Mobile Chrome (Wasm) |

## Labeled Directory Layout & Paper Linkage

| Role | Path | Paper Target(s) | Description |
| :--- | :--- | :--- | :--- |
| **[INPUTS]** | `inputs/3PTB.pdb`, `inputs/zinc300.{sdf,smi}` | **Figure 4**, **Section 2.6**, **Note S4** | Raw RCSB PDB `3PTB` crystal structure and 300 drug-like compounds (24 ChEMBL + 276 ZINC; historical `active_`/`decoy_` prefixes denote catalog subsets rather than trypsin bioactivity) |
| **[SCRIPTS]** | `scripts/run_phone5.mjs` | **Figure 4A–B**, **Section 2.6**, **Note S4** | Live 1-to-5 device WebRTC scaling harness (`REMOTE=""` → 1 device up to 4 SSH hosts + interactive smartphone peer; `PRESET=normal\|quick`) |
| **[SCRIPTS]** | `scripts/run_3ptb_wasm_affinities.mjs` | **Supplementary Note S4** | Reproduces `results/scores300_3ptb_std_vs_quick_affinities.tsv` via production `wd-st.wasm` across all 300 prepared ligands (`--limit N` supported for smoke checks) |
| **[RESULTS]** | `results/sweep300_20261205_*.log` | **Figure 4A–B**, **Section 2.6**, **Supp. Table S2** | Raw single-trial ($n = 1$) 1-to-5 device Quick (`100 s → 34 s`, `2.9×`) and Standard (`336 s → 78 s`, `4.3×`) sweep logs (`300/300` settled, `0` rejections; ephemeral room secrets redacted) |
| **[RESULTS]** | `results/scores300_20261205_{quick,normal}_5.json` | **Figure 4**, **Section 2.6**, **Supplementary Note S4** | Score-sorted 5-device output tables (`table` key: 300 rows each) from the `2026-12-05` live run (Spearman $\rho = 0.951$ Quick vs Standard, identical top-5 set `{CHEMBL354419, ZINC000000727968, ZINC000000052495, ZINC000000158210, CHEMBL256382}`; $\rho = 0.939$ Standard [4/5 top-5, 9/10 top-10] and $\rho = 0.923$ Quick [4/5, 8/10] vs native QuickVina 2.1, tie-aware) |
| **[RESULTS]** | `results/scores300_3ptb_std_vs_quick_affinities.tsv` | **Supplementary Note S4** | Paired 300-compound numeric affinity table (`exhaustiveness = 8`, `seed = 42`, properly typed PDB receptor, 0 nulls) comparing `wd-st.wasm` Standard vs Quick ($\rho = 0.972$, $R = 0.970$, $\text{MAE} = 0.104~\text{kcal/mol}$, 5/5 top-5, 9/10 top-10, `2.91×` Quick speed-up) and native QuickVina 2.1 (`qv21_kcal_mol`, tie-aware: Standard $\text{MAE} = 0.163~\text{kcal/mol}$, bias $-0.013$, $\rho = 0.952$, $R = 0.950$, 4/5 top-5, 9/10 top-10; Quick $\rho = 0.927$, $R = 0.935$, 4/5 top-5, 8/10 top-10) |

## Reproducing the Benchmark

```bash
# 0. Verify Spearman rho = 0.951 and identical top-5 directly from the archived 5-device JSON `table` arrays (< 1 s):
python3 -c "import json; from scipy.stats import spearmanr; n=json.load(open('benchmarks/browser_p2p/results/scores300_20261205_normal_5.json'))['table']; q=json.load(open('benchmarks/browser_p2p/results/scores300_20261205_quick_5.json'))['table']; rn={r[0]:i for i,r in enumerate(n)}; rq={r[0]:i for i,r in enumerate(q)}; ks=sorted(rn); print('n=',len(ks),'rho=',round(spearmanr([rn[k] for k in ks],[rq[k] for k in ks]).statistic,4),'same_top5=',set(r[0] for r in n[:5])==set(r[0] for r in q[:5]))"

# 1. Paired 300-compound current-engine Wasm Standard vs Quick affinity table (Supplementary Note S4; use --limit 3 for a ~70 s smoke check):
node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs

# 2. Live 1-to-5 device WebRTC scaling run (Figure 4; requires SSH hosts + mobile peer for 5 devices):
PRESET=normal REMOTE="desktop,workstation,cloud" WIN_REMOTE="desktop" \
  node benchmarks/browser_p2p/scripts/run_phone5.mjs https://vinatogether.192-52-42-129.sslip.io/
```
