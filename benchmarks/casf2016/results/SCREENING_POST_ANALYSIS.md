# CASF-2016 Screening Post-Analysis Report (Exact Tie-Averaged)

Generated automatically by `benchmarks/casf2016/scripts/eval_tieavg.py` from `runs/screening_pocket_e8_t1/*/scores.tsv` (57 targets × 285 ligands = 16,245 pairs per engine; 97,470 total, 0 failures; 5,000-resample 57-target bootstrap, seed `20260101`, single-seed unadjusted).

## Primary & Size-Controlled Enrichment (Exact Tie-Averaged)

| Engine | ROC-AUC (%) | BEDROC (80.5) | EF1% | EF5% | Hit Rate 1% / 5% | AUC_SC | BEDROC_SC | EF1%_SC | Mean Wall (s) | Speed vs QV2.1 | Speed vs QVW |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **qv21** | 64.19 | 16.69 | 8.05 | 3.81 | 24.6% / 44.0% | 65.40 | 16.32 | 7.80 | 25.31 | 1.00x | 1.61x |
| **qvw** | 63.59 | 16.01 | 7.69 | 3.90 | 24.6% / 40.6% | 64.71 | 16.41 | 8.13 | 40.64 | 0.62x | 1.00x |
| **vt_std** | 63.24 | 15.31 | 7.82 | 3.71 | 25.7% / 45.7% | 64.01 | 16.07 | 8.13 | 14.63 | 1.73x | 2.78x |
| **vt_w** | 63.59 | 16.01 | 7.69 | 3.90 | 24.6% / 40.6% | 64.71 | 16.41 | 8.13 | 18.11 | 1.40x | 2.24x |
| **vt_std_quick** | 61.98 | 13.20 | 5.83 | 3.59 | 22.3% / 41.4% | 62.22 | 14.49 | 7.13 | 5.60 | 4.52x | 7.25x |
| **vt_w_quick** | 62.80 | 15.01 | 7.10 | 3.42 | 22.8% / 39.0% | 63.25 | 15.95 | 8.23 | 6.51 | 3.89x | 6.24x |

## Paired Differences vs QuickVina 2.1 (5,000-Resample 57-Target Bootstrap 95% CI)

| Arm | Metric | Mean Base | Mean Arm | Mean Diff | 95% CI Lower | 95% CI Upper |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `qvw` | AUC | 64.19 | 63.59 | -0.61 | -1.35 | +0.10 |
| `qvw` | BEDROC | 16.69 | 16.01 | -0.67 | -1.89 | +0.59 |
| `qvw` | EF1 | 8.05 | 7.69 | -0.36 | -1.59 | +0.79 |
| `qvw` | EF5 | 3.81 | 3.90 | +0.09 | -0.21 | +0.48 |
| `vt_std` | AUC | 64.19 | 63.24 | -0.95 | -1.96 | -0.08 |
| `vt_std` | BEDROC | 16.69 | 15.31 | -1.37 | -2.82 | -0.25 |
| `vt_std` | EF1 | 8.05 | 7.82 | -0.23 | -1.41 | +0.91 |
| `vt_std` | EF5 | 3.81 | 3.71 | -0.10 | -0.32 | +0.11 |
| `vt_w` | AUC | 64.19 | 63.59 | -0.61 | -1.35 | +0.10 |
| `vt_w` | BEDROC | 16.69 | 16.01 | -0.67 | -1.89 | +0.59 |
| `vt_w` | EF1 | 8.05 | 7.69 | -0.36 | -1.59 | +0.79 |
| `vt_w` | EF5 | 3.81 | 3.90 | +0.09 | -0.21 | +0.48 |
| `vt_std_quick` | AUC | 64.19 | 61.98 | -2.21 | -3.94 | -0.81 |
| `vt_std_quick` | BEDROC | 16.69 | 13.20 | -3.48 | -6.62 | -0.88 |
| `vt_std_quick` | EF1 | 8.05 | 5.83 | -2.22 | -4.63 | -0.35 |
| `vt_std_quick` | EF5 | 3.81 | 3.59 | -0.22 | -0.75 | +0.27 |
| `vt_w_quick` | AUC | 64.19 | 62.80 | -1.39 | -2.77 | -0.25 |
| `vt_w_quick` | BEDROC | 16.69 | 15.01 | -1.67 | -4.39 | +0.39 |
| `vt_w_quick` | EF1 | 8.05 | 7.10 | -0.96 | -2.83 | +0.42 |
| `vt_w_quick` | EF5 | 3.81 | 3.42 | -0.39 | -0.83 | -0.05 |
