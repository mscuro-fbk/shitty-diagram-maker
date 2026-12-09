#!/usr/bin/env python3
"""The editor's copies of the docs site's Inter files, as TTF (the subsetter,
HarfBuzz in WebAssembly, cannot read woff2), and the characters each covers.

    python3 tools/make_fonts.py <docs folder>

Writes public/subset-fonts/<name>.ttf and cmaps.json. Rerun only if the
site's fonts change.
"""
import json, os, shutil, sys
from fontTools.ttLib import TTFont

DOCS = sys.argv[1]
SRC = os.path.join(DOCS, "static", "fonts", "inter")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "subset-fonts")
NAMES = ["inter-latin-wght-normal", "inter-latin-ext-wght-normal", "inter-greek-wght-normal", "inter-symbols"]

cmaps = {}
for n in NAMES:
    f = TTFont(os.path.join(SRC, n + ".woff2"))
    cmaps[n] = sorted(f.getBestCmap())
    f.flavor = None
    f.save(os.path.join(OUT, n + ".ttf"))
with open(os.path.join(OUT, "cmaps.json"), "w") as fh:
    json.dump({"order": NAMES, "cmaps": cmaps}, fh)
shutil.copy(os.path.join(SRC, "LICENSE"), os.path.join(OUT, "LICENSE-Inter.txt"))
