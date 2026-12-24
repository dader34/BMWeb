#!/usr/bin/env python3
"""Fetch and unpack the generated data archive (not in the repo) the tools and build read.

    python3 scripts/setup/fetch_repo_data.py [--force]

The archive is pinned in scripts/setup/repo-data.sha256; after regenerating
data, republish it and commit the new checksum. REPO_DATA overrides the
source with a local file or URL.
"""
import hashlib
import os
import sys
import tarfile
import time
import urllib.error
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PIN = os.path.join(ROOT, "scripts", "setup", "repo-data.sha256")
# the checksum last unpacked; a match skips the run
STAMP = os.path.join(ROOT, "data", ".repo-data")
MIRRORS = ["CraigFf/bmw-files", "HarryG8/bmw-files", "VerilP0/bmw-files"]
# only these are unpacked, whatever the archive holds
ROOTS = (
    "data/",
    "app/renderer/data/",
    "tools/verify/fixtures/",
    "tools/decompile/env_i18n_de.json",
)
# committed by hand; never overwrite from the archive
KEEP = ("data/service-functions.json",)


def download(url, dest, tries=4, wait=3):
    """Download one URL to dest, trying again when the connection fails.

    @param url: the source
    @param dest: file to write
    @param tries: attempts before giving up
    @param wait: seconds before the second attempt; grows with each
    @return: None on success, else why it failed
    """
    last = None
    for attempt in range(tries):
        if attempt:
            time.sleep(wait * attempt)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "fetch_repo_data.py"})
            with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        return None
                    f.write(chunk)
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (401, 403, 404):
                break  # asking again will not help
        except (urllib.error.URLError, OSError) as e:
            last = e
    return str(last)


def fetch_pinned(urls, dest, want, tries=4, wait=3):
    """Download the archive from the first source that has the pinned one.

    @param urls: sources, in order
    @param dest: file to write
    @param want: the pinned SHA-256
    @return: the URL it came from
    """
    problems = []
    for url in urls:
        why = download(url, dest, tries, wait)
        if why is None:
            got = sha256_of(dest)
            if got == want:
                return url
            why = f"its archive is {got[:16]}, not the pinned {want[:16]}"
        problems.append(f"  {url}: {why}")
        print(f"skipping {url}: {why}", file=sys.stderr)
    raise SystemExit(
        "error: no source gave the archive pinned in "
        "scripts/setup/repo-data.sha256\n" + "\n".join(problems)
    )


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def unpack(path):
    n = 0
    with tarfile.open(path, "r") as tar:
        for info in tar:
            if not info.isfile() or info.name in KEEP:
                continue
            dest = os.path.abspath(os.path.join(ROOT, info.name))
            if not info.name.startswith(ROOTS) or not dest.startswith(ROOT + os.sep):
                raise SystemExit(f"error: refusing archive member {info.name!r}")
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            src = tar.extractfile(info)
            with open(dest, "wb") as f:
                while True:
                    chunk = src.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            n += 1
    return n


def main():
    with open(PIN, encoding="utf-8") as f:
        want = f.read().split()[0]
    try:
        with open(STAMP, encoding="utf-8") as f:
            have = f.read().strip()
    except OSError:
        have = ""
    if have == want and "--force" not in sys.argv[1:]:
        print(f"repo data up to date ({want[:16]})")
        return
    src = os.environ.get("REPO_DATA")
    if src and os.path.isfile(src):
        path, temp = src, False
    else:
        os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
        path, temp = os.path.join(ROOT, "data", ".repo-data.tar.part"), True
        urls = [src] if src else [
            f"https://huggingface.co/datasets/{m}/resolve/main/repo-data/repo-data.tar"
            for m in MIRRORS
        ]
        try:
            print(f"fetched {fetch_pinned(urls, path, want)}")
        except BaseException:
            if os.path.exists(path):
                os.remove(path)
            raise
    try:
        got = sha256_of(path)
        if got != want:
            raise SystemExit(
                f"error: the archive is {got[:16]}, this checkout is pinned to "
                f"{want[:16]} (scripts/setup/repo-data.sha256)"
            )
        n = unpack(path)
    finally:
        if temp and os.path.exists(path):
            os.remove(path)
    with open(STAMP, "w", encoding="utf-8") as f:
        f.write(want + "\n")
    print(f"unpacked {n} files ({want[:16]})")


if __name__ == "__main__":
    main()
