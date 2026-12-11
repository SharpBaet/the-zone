#!/usr/bin/env python3
"""Fails if made-up fixture data looks like it holds something private (the repo is public)."""
import pathlib, re, sys
PATTERNS = {
    "email address": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    "phone number": r"\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b",
    "street address": r"\b\d{2,5} [A-Z][a-z]+ (St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd)\b",
    "key or token": r"(eyJ[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{20,})",
}
bad = 0
for f in list(pathlib.Path(sys.argv[1]).glob("*.json")) + [pathlib.Path(__file__).with_name("make_fixtures.py")]:
    t = f.read_text()
    for name, p in PATTERNS.items():
        for m in re.finditer(p, t):
            bad += 1; print(f"{f.name}: looks like a {name}: {m.group(0)[:12]}...")
print(f"fixture scan: {bad} findings"); sys.exit(1 if bad else 0)
