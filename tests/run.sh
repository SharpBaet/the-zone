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
# Switches under test (rule 18): names in tests/switches.txt are forced on with ?on= and compared again.
SW=$(grep -v '^#' "$T/switches.txt" 2>/dev/null | tr -s ' \n' ',' | sed 's/^,//;s/,$//')
if [ -n "$SW" ]; then
  QUERY="?on=$SW" node "$T/render.js" "$HEAD" "$W/head-on" "$W/views.json" "$W/fix" "${CONC:-6}"
  python3 -I "$T/compare.py" "$W/base" "$W/head-on" "$W/views.json" "$W/report/on" > /dev/null; CMP2=$?
  { printf '\n---\n### With switches on: %s\n\n' "$SW"; sed '1,2d' "$W/report/on/report.md"; } >> "$W/report/report.md"
  [ $CMP2 = 0 ] || CMP=1
fi
# Layout after a change (Dec 31): resizes, presses and late switches must leave the page as if it had just been opened.
node "$T/layout.js" "$HEAD" "$W/fix" "$SW" "$W/report/report.md" "${CONC:-6}" || CMP=1
if [ $SYN = 1 ]; then printf '\n**Syntax error in a page script (see the log). This fails the check.**\n' >> "$W/report/report.md"; fi
[ $SYN = 0 ] && [ $CMP = 0 ]
