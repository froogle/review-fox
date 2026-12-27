#!/usr/bin/env bash
set -euo pipefail

base="${1:?usage: scripts/repeatChangedTests.sh <base> [runs]}"
runs="${2:-3}"
read -ra vitest <<< "${VITEST:-npx vitest}"

listed="$("${vitest[@]}" list --changed "$base" --filesOnly)"
mapfile -t files < <(sed -n 's/^\[[^]]*\] //p' <<< "$listed")

if [ "${#files[@]}" -eq 0 ]; then
  echo "No affected test files since $base."
  exit 0
fi

echo "Running ${#files[@]} affected test files $runs times, each pass a separate run."
for pass in $(seq 1 "$runs"); do
  echo "Pass $pass of $runs"
  if ! "${vitest[@]}" run --coverage \
    --coverage.thresholds.lines=0 --coverage.thresholds.statements=0 \
    --coverage.thresholds.functions=0 --coverage.thresholds.branches=0 \
    "${files[@]}"; then
    echo "error: the affected tests failed on pass $pass of $runs" >&2
    exit 1
  fi
done
echo "The affected tests passed all $runs passes."
