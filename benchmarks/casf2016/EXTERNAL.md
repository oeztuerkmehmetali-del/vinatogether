# External Input Data: CASF-2016 Core Set

The official **CASF-2016** Core Set archive (`CASF-2016.tar.gz`, 285 protein–ligand complexes across 57 target clusters; Su et al., *J. Chem. Inf. Model.* 59:895–913, 2019, doi:10.1021/acs.jcim.8b00545) is distributed by PDBbind-CN and is not redistributed in this repository.

## Obtaining and preparing the inputs

1. Download `CASF-2016.tar.gz` from [PDBbind-CN](http://www.pdbbind.org.cn/casf.php) and extract it under `benchmarks/casf2016/inputs/raw/CASF2016/`.
2. Prepare all 285 receptors (Open Babel 3.1.0, polar hydrogens retained) and 285 crystal ligands (RDKit 2026.03.3 + Meeko 0.8.0, `rigid_macrocycles=True`, pocket pad `8.0 Å` per side / min `22.5 Å`, blind pad `6.0 Å` per side):

```bash
cd benchmarks/casf2016
python3 scripts/prep_casf2016.py --casf-dir inputs/raw/CASF2016 --out-dir inputs/prep --screening
# Quick end-to-end harness smoke test without CASF-2016.tar.gz:
# python3 scripts/prep_casf2016.py --make-smoke --out-dir /tmp/vt_casf_smoke
```

3. Build the VinaTogether native engine (`cmake -S engine -B engine/build && cmake --build engine/build -j`, producing `engine/build/qvina2`). To also run the external baselines (`qv21` and `qvw`), install upstream [`QVina/qvina`](https://github.com/QVina/qvina) binaries (`qvina2.1` and `qvina-w`) on `PATH` (or `~/.local/bin/`) or pass `--bin-dir <dir>` to `run_casf2016.py` / `--engines vt_std vt_w vt_std_quick vt_w_quick` to `run_campaign.py`.

All summary evaluation tables, per-complex timings, and 5,000-resample paired bootstrap confidence intervals used to generate the manuscript figures and tables are already stored in `benchmarks/casf2016/results/`, allowing offline reproduction of all figures and the manuscript PDF without downloading the raw archive.
