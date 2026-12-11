#!/usr/bin/env python3
"""Build number for the Zone, set right before a pull request merges.

usage: stamp.py write <main build.txt> [YYYY-MM-DD]   writes the next number into build.txt, the
                                                     zone-build meta tag and sw.js SHELL_CACHE
       stamp.py check <main build.txt>               exit 1 if the stamp is wrong (unstamped is fine)
Next number: today's date in Central time, .1 for the first build of the day, else main's N + 1.
"""
import datetime as dt, re, sys, zoneinfo
mode, main_file = sys.argv[1], sys.argv[2]
main = open(main_file).read().strip()
today = sys.argv[3] if len(sys.argv) > 3 else dt.datetime.now(zoneinfo.ZoneInfo("America/Chicago")).date().isoformat()
md, mn = main.rsplit(".", 1)

def next_num():
    return f"{today}.{int(mn) + 1}" if md == today else f"{today}.1"

def current():
    b = open("build.txt").read().strip()
    meta = re.search(r'<meta name="zone-build" content="([^"]+)"', open("index.html").read())
    sw = re.search(r'SHELL_CACHE = "zone-shell-([^"]+)"', open("sw.js").read())
    return b, meta and meta.group(1), sw and sw.group(1)

if mode == "write":
    n = next_num()
    open("build.txt", "w").write(n + "\n")
    for f, pat, rep in (("index.html", r'(<meta name="zone-build" content=")[^"]+(")', rf"\g<1>{n}\g<2>"),
                        ("sw.js", r'(SHELL_CACHE = "zone-shell-)[^"]+(")', rf"\g<1>{n}\g<2>")):
        s = open(f).read(); s2, k = re.subn(pat, rep, s)
        if k != 1: sys.exit(f"{f}: expected one build marker, found {k}")
        open(f, "w").write(s2)
    print(n)
elif mode == "check":
    b, meta, sw = current()
    if b == main:
        print(f"not stamped yet (still {main}); the chat stamps right before merging"); sys.exit(0)
    msgs = []
    if not (meta == b == sw): msgs.append(f"build.txt {b}, meta tag {meta}, sw.js {sw} disagree")
    bd, bn = b.rsplit(".", 1)
    ok = (bd == md and int(bn) == int(mn) + 1) or (bd > md and bn == "1")
    if not ok: msgs.append(f"{b} does not follow main's {main}; update from main and stamp again")
    print("\n".join(msgs) or f"stamp {b} follows main's {main}"); sys.exit(1 if msgs else 0)
