#!/usr/bin/env python3
"""Compares the check renders of main (base) and the change (head).

usage: compare.py <base dir> <head dir> <views.json> <report dir>
Writes report.md (summary for the pull request) and index.html (pictures side by side).
Exits 1 when the change adds page errors, console errors, failed clicks or blank views.
Visual differences alone never fail; they are listed so they can be matched to the impact list.
"""
import html, json, os, re, shutil, sys
from PIL import Image, ImageChops
import numpy as np

base, head, views_f, rep = sys.argv[1:5]
views = json.load(open(views_f)); os.makedirs(os.path.join(rep, "img"), exist_ok=True)
rb = json.load(open(os.path.join(base, "results.json"))); rh = json.load(open(os.path.join(head, "results.json")))
norm = lambda s: re.sub(r"\d+", "#", s)
rows, problems, changed = [], [], []
for v in views:
    i = v["id"]; b, h = rb.get(i, {}), rh.get(i, {})
    new = {}
    for kind in ("page", "console", "click"):
        have = {norm(x) for x in b.get(kind, [])}
        n = [x for x in h.get(kind, []) if norm(x) not in have]
        if n: new[kind] = n
    pb, ph = os.path.join(base, i + ".png"), os.path.join(head, i + ".png")
    pct, blank = None, False
    if os.path.exists(ph):
        A = np.asarray(Image.open(ph).convert("RGB")).astype(int)
        blank = A.std() < 3
        if os.path.exists(pb):
            B = np.asarray(Image.open(pb).convert("RGB")).astype(int)
            if A.shape == B.shape:
                d = np.abs(A - B).max(axis=2) > 24
                pct = 100.0 * d.mean()
                if pct > 0.05:
                    m = Image.fromarray(np.where(d[..., None], [255, 0, 80], (B * 0.35 + 165).astype(int)).astype("uint8"))
                    m.save(os.path.join(rep, "img", i + "-diff.png"))
            else:
                pct = 100.0
            shutil.copy(pb, os.path.join(rep, "img", i + "-main.png"))
        shutil.copy(ph, os.path.join(rep, "img", i + "-new.png"))
    else:
        new.setdefault("page", []).append("no picture")
    if blank: new.setdefault("page", []).append("blank view")
    if new: problems.append((i, new))
    if pct is not None and pct > 0.05: changed.append((i, pct))
    rows.append((i, pct, new))

ok = not problems
md = [f"## Zone checks: {'passed' if ok else 'FAILED'}", "",
      f"{len(views)} views rendered with made-up data. **{len(changed)} changed** compared with main, "
      f"**{len(problems)} with new problems**.", ""]
if problems:
    md += ["### New problems (these fail the check)", ""]
    for i, n in problems:
        for k, xs in n.items():
            for x in xs[:3]: md.append(f"- `{i}` {k}: {x}")
    md.append("")
if changed:
    md += ["### Views that changed (match these to the impact list)", ""]
    md += [f"- `{i}`: {p:.1f}% of pixels" for i, p in sorted(changed, key=lambda x: -x[1])]
    md.append("")
md += ["Pictures: download the **zone-check-report** artifact from this run and open index.html.", ""]
open(os.path.join(rep, "report.md"), "w").write("\n".join(md))

cards = []
for i, pct, new in rows:
    if pct is None or pct <= 0.05:
        if not new: continue
    imgs = "".join(f'<figure><img loading="lazy" src="img/{i}-{k}.png"><figcaption>{k}</figcaption></figure>'
                   for k in ("main", "new", "diff") if os.path.exists(os.path.join(rep, "img", f"{i}-{k}.png")))
    probs = "".join(f"<li>{html.escape(k)}: {html.escape(x)}</li>" for k, xs in new.items() for x in xs)
    cards.append(f'<section><h2>{i} <small>{"" if pct is None else f"{pct:.1f}% changed"}</small></h2><ul>{probs}</ul><div class="row">{imgs}</div></section>')
same = [i for i, pct, new in rows if (pct is not None and pct <= 0.05) and not new]
page = f"""<!doctype html><meta charset="utf-8"><title>Zone checks</title><style>
body{{font:15px system-ui;margin:24px;background:#faf7f0;color:#222}} .row{{display:flex;gap:12px;overflow-x:auto}}
figure{{margin:0}} img{{max-height:520px;border:1px solid #ccc}} section{{margin:0 0 32px}} small{{color:#888;font-weight:400}}
li{{color:#b00}}</style><h1>Zone checks: {'passed' if ok else 'FAILED'}</h1>
<p>{len(changed)} views changed, {len(problems)} with new problems, {len(same)} unchanged.</p>{''.join(cards)}
<h2>Unchanged</h2><p>{', '.join(same)}</p>"""
open(os.path.join(rep, "index.html"), "w").write(page)
print("\n".join(md)); sys.exit(0 if ok else 1)
