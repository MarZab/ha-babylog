"""The kit version this component follows: its version, the newest release, the
template files edited here, and files added to the template's folders.

Usage: kit_status.py   (through `mise run kit:status`; standard library only)
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).parent))
import kitlock  # next to this file

# The kit's releases: the Home Assistant release they are for (v2026.12.0), and a fourth number
# for kit changes before the next one (v2026.12.0.1).
TAG = re.compile(r"^v(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$")


def remote(src: str) -> str:
    """copier's gh:owner/repo as a git URL; paths and URLs as they are."""
    return f"https://github.com/{src[3:]}.git" if src.startswith("gh:") else src


def newest_tag(src: str) -> str | None:
    r = subprocess.run(
        ["git", "ls-remote", "--tags", "--refs", remote(src)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if r.returncode != 0:
        return None
    tags = [line.rsplit("/", 1)[-1] for line in r.stdout.splitlines()]
    released = [t for t in tags if TAG.match(t)]

    def version(tag: str) -> tuple[int, ...]:
        found = TAG.match(tag)
        assert found
        return tuple(int(n or 0) for n in found.groups())

    return max(released, key=version, default=None)


def main() -> int:
    root = Path.cwd()
    values = kitlock.answers(root)
    domain = os.environ.get("DOMAIN") or values.get("domain", "")
    lock, have = kitlock.Lock.load(root, domain), kitlock.features(root)
    current, src = values.get("_commit", "?"), values.get("_src_path", "?")
    print(f"template   {src}")
    print(f"version    {current}")
    newest = newest_tag(src)
    if newest is None:
        print("newest     unknown (no release tags, or the template cannot be reached)")
    elif newest == current:
        print(f"newest     {newest} (up to date)")
    else:
        print(f"newest     {newest}: mise run kit:update")
    changed = kitlock.edited(root, lock, have)
    if changed:
        print("edited here (change them in the template instead):")
        print("\n".join(f"  {name}" for name in changed))
    else:
        print("template files unchanged")
    extra = kitlock.added(root, lock, have)
    if extra:
        print("added to the template's folders (move them out, e.g. to tools/):")
        print("\n".join(f"  {name}" for name in extra))
    return 1 if changed or extra else 0


if __name__ == "__main__":
    sys.exit(main())
