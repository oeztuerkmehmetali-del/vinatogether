# CASF-2016 Screening Post-Analysis Report

## Executive Summary

This report provides a rigorous post-analysis of the CASF-2016 virtual screening benchmark (`screening_pocket_e8_t1`), evaluating 6 docking engines across 57 diverse protein targets and 16,245 total ligand-decoy pairs. All docking runs completed successfully with **16,245 / 16,245 valid pairs** (`97,470` total across all engines) and **0 failures**.

---

## Verified Engine Performance Metrics (Screening Pocket Exhaustivity 8)

| Engine | ROC-AUC (95% CI) | adj. logAUC (95% CI) | BEDROC (80.5) | EF 1% | EF 5% | EF 10% | Mean Wall (s) | Median Wall (s) | Speedup vs qv21 | Speedup vs qvw |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **qv21** (Baseline) | 64.19 [59.4, 68.8] | 12.66 [9.0, 16.5] | 16.70 [12.0, 21.7] | 7.89 | 3.81 | 3.03 | 25.31 | 18.11 | 1.00x | 1.61x |
| **qvw** | 63.59 [58.7, 68.4] | 12.36 [8.4, 16.5] | 16.47 [11.5, 21.9] | 8.19 | 3.85 | 2.82 | 40.64 | 21.55 | 0.62x | 1.00x |
| **vt_std_quick** | 61.99 [57.2, 66.6] | 10.16 [6.6, 13.8] | 13.30 [9.0, 18.0] | 6.34 | 3.46 | 2.70 | 5.60 | 3.73 | 4.52x | 7.25x |
| **vt_std** | 63.26 [58.5, 67.9] | 11.73 [8.1, 15.6] | 15.50 [10.8, 20.6] | 7.94 | 3.65 | 2.75 | 14.63 | 9.77 | 1.73x | 2.78x |
| **vt_w_quick** | 62.80 [57.9, 67.5] | 11.18 [7.3, 15.2] | 15.15 [10.2, 20.5] | 7.37 | 3.29 | 2.62 | 6.51 | 4.32 | 3.89x | 6.24x |
| **vt_w** | 63.59 [58.7, 68.4] | 12.36 [8.4, 16.5] | 16.47 [11.5, 21.9] | 8.19 | 3.85 | 2.82 | 18.11 | 11.69 | 1.40x | 2.24x |

---

## Size-Controlled Metrics (Decoy-Only Linear Residual)

To account for ligand molecular weight and property biases in decoy sets, size-controlled metrics were computed via linear residual adjustment:

| Engine | Size-Corr ROC-AUC | Size-Corr adj. logAUC | Size-Corr BEDROC (80.5) | Size-Corr EF 1% |
| :--- | :---: | :---: | :---: | :---: |
| **qv21** | 65.39 | 13.00 | 16.32 | 7.80 |
| **qvw** | 64.71 | 12.87 | 16.46 | 8.13 |
| **vt_std_quick** | 62.21 | 10.82 | 14.55 | 7.13 |
| **vt_std** | 64.01 | 12.19 | 16.15 | 8.13 |
| **vt_w_quick** | 63.24 | 11.78 | 15.95 | 8.23 |
| **vt_w** | 64.71 | 12.87 | 16.46 | 8.13 |

---

## Paired Differences & Statistical Significance (5,000-Resample Cluster Bootstrap)

| Baseline | Arm | Metric | Mean Base | Mean Arm | Mean Diff | 95% CI Lower | 95% CI Upper |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| qv21 | qvw | AUC | 64.19 | 63.59 | -0.60 | -1.35 | +0.10 |
| qv21 | qvw | adjlogAUC | 12.66 | 12.36 | -0.31 | -1.15 | +0.73 |
| qv21 | qvw | EF1 | 7.89 | 8.19 | +0.30 | -0.96 | +1.62 |
| qv21 | vt_std | AUC | 64.19 | 63.26 | -0.93 | -1.96 | -0.06 |
| qv21 | vt_std | adjlogAUC | 12.66 | 11.73 | -0.93 | -1.62 | -0.29 |
| qv21 | vt_std | EF1 | 7.89 | 7.94 | +0.06 | -1.37 | +1.42 |
| qv21 | vt_w | AUC | 64.19 | 63.59 | -0.60 | -1.35 | +0.10 |
| qv21 | vt_w | adjlogAUC | 12.66 | 12.36 | -0.31 | -1.15 | +0.73 |
| qv21 | vt_w | EF1 | 7.89 | 8.19 | +0.30 | -0.96 | +1.62 |
| qv21 | vt_std_quick | AUC | 64.19 | 61.99 | -2.19 | -3.94 | -0.78 |
| qv21 | vt_std_quick | adjlogAUC | 12.66 | 10.16 | -2.50 | -4.28 | -1.15 |
| qv21 | vt_std_quick | EF1 | 7.89 | 6.34 | -1.55 | -4.00 | +0.44 |
| qv21 | vt_w_quick | AUC | 64.19 | 62.80 | -1.39 | -2.79 | -0.26 |
| qv21 | vt_w_quick | adjlogAUC | 12.66 | 11.18 | -1.48 | -3.20 | -0.18 |
| qv21 | vt_w_quick | EF1 | 7.89 | 7.37 | -0.51 | -2.51 | +1.17 |

*Note on `qvw` vs `vt_w`*: Exact numerical identity is observed across all scores, poses, and enrichment metrics (`AUC = 63.59`, `adjlogAUC = 12.36`, `BEDROC = 16.47`, `EF1 = 8.19`), confirming perfect parity in scoring/docking mechanics while `vt_w` provides a **2.24x speedup** in wall clock time over `qvw`.

---

## Key Findings & Conclusions

1. **Robust Execution**: Exactly 16,245 / 16,245 pairs completed successfully across all 6 engines with zero failures.
2. **Exact Engine Parity**: `vt_w` achieves identical enrichment performance to `qvw` while executing in 18.11s mean wall time vs 40.64s for `qvw` (**2.24x speedup**, and 1.40x faster than baseline `qv21`).
3. **High-Speed Variants**: `vt_w_quick` delivers a **3.89x** speedup over `qv21` while keeping `EF1%` intervals spanning zero and achieving the top size-controlled `EF1%` (`8.23`), whereas `vt_std_quick` reaches **4.52x** speed at the cost of a larger drop in `BEDROC` (`16.70 -> 13.30`) and `EF1%` (`7.89 -> 6.34`).
