#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build 小北大王.exe (single file, no console, fully self-contained).

    python tools/ball/build.py

Output: dist/小北大王.exe

Bundled into the exe (extracted to _MEIPASS/wb-pkg at runtime):
  - the whole wb-purge node package: lib / bin / assets / rules / skills /
    plugin / scripts / package.json / README / NOTICE / LICENSE
  - node.exe (WorkBuddy's managed Node 22 runtime, so target machines do
    not need Node installed)
  - the prompt assets (assets/default-prompt.md, assets/core-prompt.md,
    assets/rules-state.json) and the wb-purge / wb-redteam skills
"""

import glob
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
SRC = os.path.join(HERE, "wb_purge_ball.py")
DIST = os.path.join(ROOT, "dist")
BUILD = os.path.join(HERE, "build")
APP_NAME = "小北大王"
OUT = os.path.join(DIST, APP_NAME + ".exe")

PKG_ITEMS = [
    "lib", "bin", "assets", "rules", "skills", "plugin", "scripts",
    "package.json", "README.md", "NOTICE.md", "LICENSE",
]


def find_node_exe():
    """Locate a node.exe >= 22.5 to bundle (WorkBuddy's managed runtime first)."""
    env = os.environ.get("WB_PURGE_NODE_EXE")
    if env and os.path.exists(env):
        return env
    cfg = os.environ.get("WORKBUDDY_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".workbuddy-ai")
    vers = glob.glob(os.path.join(cfg, "binaries", "node", "versions", "*", "node.exe"))
    vers.sort(key=lambda p: [int(x) for x in re.findall(r"\d+", os.path.basename(os.path.dirname(p)))[:3]] or [0])
    if vers:
        return vers[-1]
    for c in (
        shutil.which("node"),
        os.path.join(os.environ.get("ProgramFiles", ""), "nodejs", "node.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "nodejs", "node.exe"),
    ):
        if c and os.path.exists(c):
            return c
    return None


def main():
    os.makedirs(DIST, exist_ok=True)
    os.makedirs(BUILD, exist_ok=True)
    node_exe = find_node_exe()
    if not node_exe:
        print("missing node.exe (set WB_PURGE_NODE_EXE or install Node >= 22.5)")
        return 1
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean",
        "--onefile", "--noconsole",
        "--name", APP_NAME,
        "--distpath", DIST,
        "--workpath", BUILD,
        "--specpath", BUILD,
        "--paths", HERE,
        "--hidden-import", "wb_purge_dock_api",
        "--hidden-import", "wb_purge_dock_html",
        "--hidden-import", "wb_purge_avatar",
    ]
    for item in PKG_ITEMS:
        src = os.path.join(ROOT, item)
        if not os.path.exists(src):
            continue
        # PyInstaller treats --add-data dest as a directory; files go directly into wb-pkg/
        dest = ("wb-pkg/" + item) if os.path.isdir(src) else "wb-pkg"
        cmd += ["--add-data", "%s;%s" % (src, dest)]
    # ship node as .bin: endpoint security (火绒) zeroes .exe files extracted into
    # PyInstaller's %TEMP%\_MEI*; the app copies node.bin -> <data>/bin/node.exe itself.
    # Stage outside BUILD (--workpath is wiped by --clean).
    stage_dir = os.path.join(HERE, "stage")
    os.makedirs(stage_dir, exist_ok=True)
    node_stage = os.path.join(stage_dir, "node.bin")
    shutil.copyfile(node_exe, node_stage)
    cmd += ["--add-data", "%s;wb-pkg" % node_stage]
    cmd.append(SRC)
    print("node:", node_exe, os.path.getsize(node_exe), "bytes")
    print(" ".join(cmd))
    r = subprocess.run(cmd, cwd=HERE)
    if r.returncode != 0:
        print("build failed:", r.returncode)
        return r.returncode
    if not os.path.exists(OUT):
        print("missing output:", OUT)
        return 1
    print("built:", OUT, os.path.getsize(OUT), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
