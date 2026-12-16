#!/usr/bin/env python3
"""Packs BMW's PSdZ web service for the mirrors, in the form the gateway's
first-time setup fetches: one pack of zstd frames and a manifest.

- BMW's files go only to OUT_DIR; it refuses a folder git would track.
- Upload OUT_DIR's psdz/ folder to each mirror, then set ENGINE_VERSION and
  ENGINE_MANIFEST_SHA256 in src/setup.rs to what this prints.

  scripts/pack-engine.py WEBSERVICE_DIR OUT_DIR

WEBSERVICE_DIR holds Psdz-Webservice-*.jar and prodias/. Needs the zstd program.
"""
import hashlib
import json
import pathlib
import re
import subprocess
import sys


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    jars = sorted(ws.glob("Psdz-Webservice-*.jar"))
    if not jars or not (ws / "prodias").is_dir():
        sys.exit(f"{ws} holds no Psdz-Webservice-*.jar with a prodias folder")
    out.mkdir(parents=True, exist_ok=True)
    inside = subprocess.run(["git", "-C", out, "rev-parse", "--is-inside-work-tree"], capture_output=True)
    ignored = subprocess.run(["git", "-C", out, "check-ignore", "-q", out.resolve()], capture_output=True)
    if inside.returncode == 0 and ignored.returncode != 0:
        sys.exit(f"{out} would be tracked by git; choose an ignored or outside folder")

    jar = jars[-1]
    version = re.fullmatch(r"Psdz-Webservice-(.+)\.jar", jar.name).group(1)
    files = [jar, *sorted(ws.glob("*.xml")), *sorted(p for p in (ws / "prodias").rglob("*") if p.is_file())]
    engine = out / "psdz" / "engine"
    engine.mkdir(parents=True, exist_ok=True)
    pack_path = f"psdz/engine/{version}.pack"
    table = {}
    with open(out / pack_path, "wb") as pack:
        for f in files:
            raw = f.read_bytes()
            packed = subprocess.run(["zstd", "-19", "-q", "-c"], input=raw, capture_output=True, check=True).stdout
            table[f.relative_to(ws).as_posix()] = [
                hashlib.sha256(raw).hexdigest(), len(raw), pack_path, pack.tell(), len(packed),
            ]
            pack.write(packed)
    manifest = json.dumps({"version": version, "files": table}, indent=1).encode()
    (engine / f"{version}.json").write_bytes(manifest)
    print(f"{len(files)} files, pack {(out / pack_path).stat().st_size >> 20} MB, in {out}/psdz/engine")
    print(f'ENGINE_VERSION = "{version}"')
    print(f'ENGINE_MANIFEST_SHA256 = "{hashlib.sha256(manifest).hexdigest()}"')


main()
