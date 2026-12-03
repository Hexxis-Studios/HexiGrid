#!/usr/bin/env python3
"""Stage the shared HexOS Browser chrome for the standalone Linux packages."""
from pathlib import Path
import shutil
import sys

source = Path(sys.argv[1])
target = Path(sys.argv[2])
target.mkdir(parents=True, exist_ok=True)
for filename in ("browser.html", "browser.css", "browser.js", "main.cjs", "preload.cjs", "sync.cjs", "launch"):
    shutil.copyfile(source / filename, target / filename)
