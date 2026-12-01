#!/usr/bin/env python3
"""Write a one-file copy of the Zone page, with every ./css/*.css link put back inline as a <style> block.

The live app (GitHub Pages) loads the stylesheets as separate files. A Claude artifact must be a single
HTML file, so use this to make the artifact copy.

    python3 tools/inline.py                  # writes zone-onefile.html next to index.html
    python3 tools/inline.py page.html out.html
"""
import re, sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "index.html"
out = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "zone-onefile.html"
html = src.read_text(encoding="utf-8")
LINK = re.compile(r'<link rel="stylesheet" href="\./(css/[\w.-]+\.css)(?:\?[^"]*)?">')

def inline(m):
    css = (src.parent / m.group(1)).read_text(encoding="utf-8")
    return "<style>\n" + css + "</style>"

html, n = LINK.subn(inline, html)
out.write_text(html, encoding="utf-8")
print(f"inlined {n} stylesheet(s) -> {out}")
