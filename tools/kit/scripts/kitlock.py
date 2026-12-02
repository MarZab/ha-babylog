"""The kit's lock, .kit-lock.json (the template writes it; standard library only):

    {
      "files": {"custom_components/{domain}/_kit/access.py": "<sha256, first 16 hex>", ...},
      "needs": {"grants": ["custom_components/{domain}/_kit/access.py", ...], "panel": [...]}
    }

`files` are the template's files a component may not edit; a file listed under `needs` is there
only with that feature (under two: with both). The kit's folders are the `kit` and `_kit` folders
of those files: a component adds no files of its own there. Used by tests/kit/test_kit.py,
`mise run kit:status` and `mise run kit:update`.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re

LOCK = ".kit-lock.json"
IGNORED = {
    "__pycache__",
    ".DS_Store",
    ".ruff_cache",
    ".mypy_cache",
    ".pytest_cache",
    "node_modules",
}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


def answers(root: Path) -> dict[str, str]:
    """The top-level `key: value` lines of .copier-answers.yml (all this needs of YAML), and each
    item of its features list as `<feature>: true`."""
    out: dict[str, str] = {}
    in_list = False
    for line in (root / ".copier-answers.yml").read_text(encoding="utf-8").splitlines():
        if in_list and line.startswith("- "):
            out[line[2:].strip().strip("'\"")] = "true"
            continue
        in_list = False
        if m := re.match(r"^([\w-]+):\s*(.*?)\s*$", line):
            out[m.group(1)] = m.group(2).strip("'\"")
            in_list = m.group(1) == "features"
    return out


def features(root: Path) -> set[str]:
    """The features the component's kit was written for (the panel answer is one of them)."""
    return {name for name, value in answers(root).items() if value.lower() == "true"}


@dataclass(frozen=True)
class Lock:
    files: dict[str, str]
    needs: dict[str, list[str]]
    domain: str

    @classmethod
    def load(cls, root: Path, domain: str) -> Lock:
        data = json.loads((root / LOCK).read_text(encoding="utf-8"))
        return cls(data.get("files", {}), data.get("needs", {}), domain)

    def path(self, entry: str) -> str:
        return entry.replace("{domain}", self.domain)

    def wanted(self, entry: str, have: set[str]) -> bool:
        return all(feature in have for feature, paths in self.needs.items() if entry in paths)

    def kit_files(self, have: set[str], *, on: bool = True) -> dict[str, str]:
        """The component's paths of the kit files it has (on=False: the ones it has not), with
        their digests."""
        return {
            self.path(entry): sha
            for entry, sha in self.files.items()
            if self.wanted(entry, have) is on
        }

    def folders(self, have: set[str]) -> set[str]:
        """The kit's folders the component has: the first `kit` or `_kit` folder of each file."""
        found = set()
        for path in self.kit_files(have):
            parts = path.split("/")
            for i, part in enumerate(parts[:-1]):
                if part in ("kit", "_kit"):
                    found.add("/".join(parts[: i + 1]))
                    break
        return found

    def by_feature(self) -> dict[str, list[str]]:
        return {f: [self.path(p) for p in paths] for f, paths in self.needs.items()}


def edited(root: Path, lock: Lock, have: set[str]) -> list[str]:
    """Kit files that differ here, or are missing."""
    out = []
    for path, sha in sorted(lock.kit_files(have).items()):
        file = root / path
        if not file.is_file():
            out.append(f"{path} (missing)")
        elif digest(file) != sha:
            out.append(path)
    return out


def added(root: Path, lock: Lock, have: set[str]) -> list[str]:
    """Files in the kit's folders that are not the template's."""
    known = {lock.path(entry) for entry in lock.files}
    out = []
    for folder in sorted(lock.folders(have)):
        for file in sorted((root / folder).rglob("*")):
            rel = file.relative_to(root).as_posix()
            if file.is_file() and not set(file.parts) & IGNORED and rel not in known:
                out.append(rel)
    return out
