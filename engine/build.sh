#!/usr/bin/env bash
# Builds EPA SWMM 5.2 into engine/swmm5.wasm (WebAssembly, WASI reactor) so the game can run
# the real engine in the browser. Needs Python 3 (for the ziglang compiler) and git.
#   pip install ziglang        # once
#   bash engine/build.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
COMMIT=07c371f8a0d477da1d9d4e7c0d75719664f62fec   # USEPA/Stormwater-Management-Model, 2025-02-23
WORK="$(mktemp -d)"
git clone -q https://github.com/USEPA/Stormwater-Management-Model "$WORK/swmm"
git -C "$WORK/swmm" checkout -q "$COMMIT"
SRC="$WORK/swmm/src/solver"
# WASI has no mkstemp: name scratch files with a counter instead.
python3 - "$SRC/swmm5.c" <<'PY'
import sys; p = sys.argv[1]; s = open(p).read()
s = s.replace('    sstrncpy(fname, "swmmXXXXXX", MAXFNAME);\n    mkstemp(fname);',
              '    static int n = 0;\n    snprintf(fname, MAXFNAME, "/work/swmmtmp%d", ++n);')
open(p, "w").write(s)
PY
EXPORTS=""
for f in swmm_open swmm_start swmm_step swmm_end swmm_report swmm_close swmm_getError swmm_getCount \
         swmm_getIndex swmm_getValue swmm_setValue swmm_getVersion swmm_getMassBalErr malloc free; do
  EXPORTS="$EXPORTS -Wl,--export=$f"
done
python3 -m ziglang cc -target wasm32-wasi -O2 -s -mexec-model=reactor -w \
  -D_WASI_EMULATED_PROCESS_CLOCKS -lwasi-emulated-process-clocks \
  -D_WASI_EMULATED_SIGNAL -lwasi-emulated-signal \
  $EXPORTS -I"$SRC/include" -o "$HERE/swmm5.wasm" "$SRC"/*.c -lm
cp "$WORK/swmm/LICENSE" "$HERE/SWMM-LICENSE.txt" 2>/dev/null || true
rm -rf "$WORK"
ls -la "$HERE/swmm5.wasm"
