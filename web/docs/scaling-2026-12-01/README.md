# Browser P2P Multi-Device Scaling Benchmark (`benchmarks/browser_p2p_scaling/`)

Automated and heterogeneous multi-device WebRTC screening benchmark measuring real wall-clock scaling across laptop, desktop PC, workstation, cloud VM, and mobile phone peers.

## Labeled Files

| Role | File | Description |
|---|---|---|
| **[SCRIPT — HARNESS]** | `series_win.mjs` | Launches real Chrome instances locally and over SSH (`home`, `nikon`, `bwcloud-tools`), shares one room link, and logs per-peer ligand throughput and wall time |
| **[SCRIPT — PLOT]** | `fig_scaling.py` | Parses `<tag>_<preset>_<n>.log` files into per-device throughput summaries |
| **[OUTPUT — LOGS]** | `clean_quick_{1..4}.log`, `clean_quick_1_busy20.log`, `clean_normal_{1..4}.log`, `clean_all.log` | Clean post-fix multi-device run logs (Quick and Standard presets, 1 to 4 automated computers; 5-device 300-molecule summary plotted in `manuscript/fig_sessionmerged.py`) |
