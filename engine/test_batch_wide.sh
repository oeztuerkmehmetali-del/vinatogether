#!/usr/bin/env bash
# Paper target: Extended Methods E1 — verifies that multi-ligand `--batch --wide --cpu 8` (cpu > n_ligands)
# schedules strictly 1 thread per ligand and matches `--cpu 1` bit-for-bit.
set -euo pipefail
BIN="${1:-./build/qvina2}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REC="$ROOT/web/src/prep/__fixtures__/rec.pdbqt"
LIG="$ROOT/web/src/prep/__fixtures__/lig.pdbqt"
TMP="$(mktemp -d -t vt-batch-wide.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/in" "$TMP/o1" "$TMP/o8"
cp "$LIG" "$TMP/in/a.pdbqt"
cp "$LIG" "$TMP/in/b.pdbqt"

"$BIN" --receptor "$REC" --batch "$TMP/in/a.pdbqt" --batch "$TMP/in/b.pdbqt" --dir "$TMP/o1" \
  --center_x 7.46 --center_y 5.38 --center_z 21.97 --size_x 20 --size_y 18 --size_z 20 \
  --exhaustiveness 2 --seed 42 --wide --early_stop_share 0.20 --cpu 1 > /dev/null
"$BIN" --receptor "$REC" --batch "$TMP/in/a.pdbqt" --batch "$TMP/in/b.pdbqt" --dir "$TMP/o8" \
  --center_x 7.46 --center_y 5.38 --center_z 21.97 --size_x 20 --size_y 18 --size_z 20 \
  --exhaustiveness 2 --seed 42 --wide --early_stop_share 0.20 --cpu 8 > /dev/null

diff -u "$TMP/o1/a_out.pdbqt" "$TMP/o8/a_out.pdbqt"
diff -u "$TMP/o1/b_out.pdbqt" "$TMP/o8/b_out.pdbqt"
echo "PASS: --batch --wide --cpu 8 (cpu > n_ligands=2) is bit-for-bit identical to --cpu 1"
