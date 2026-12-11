#!/bin/bash
# Zone checks: render main and the change with made-up data, then compare.
# usage: tests/run.sh <main index.html> <changed index.html> <work dir>
# Both pages must sit in folders that also hold art/ (a checkout of the repo).
set -u
BASE=$1; HEAD=$2; W=$3; T=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$W/fix" "$W/base" "$W/head" "$W/report"
python3 -I "$T/views.py" > "$W/views.json"
for d in $(python3 -I -c "import json,sys;print(' '.join(sorted({v['data'] for v in json.load(open(sys.argv[1]))})))" "$W/views.json"); do
  python3 -I "$T/make_fixtures.py" "$d" "$W/fix/cache-$d.json" >/dev/null
done
python3 -I "$T/scan_fixtures.py" "$W/fix" || exit 1
SYN=0; node "$T/check_syntax.js" "$HEAD" || SYN=1
node "$T/render.js" "$BASE" "$W/base" "$W/views.json" "$W/fix" "${CONC:-6}" &
node "$T/render.js" "$HEAD" "$W/head" "$W/views.json" "$W/fix" "${CONC:-6}" &
wait
python3 -I "$T/compare.py" "$W/base" "$W/head" "$W/views.json" "$W/report"; CMP=$?
if [ $SYN = 1 ]; then printf '\n**Syntax error in a page script (see the log). This fails the check.**\n' >> "$W/report/report.md"; fi
[ $SYN = 0 ] && [ $CMP = 0 ]
