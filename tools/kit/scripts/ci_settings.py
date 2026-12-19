"""What this component's GitHub CI runs: its ci:* tasks (each a job of ci.yaml) and weekly:*
tasks (each a job of weekly.yaml), the kit's and its own, as mise lists them,
and the steps the last `mise run kit:update` wrote from kit.toml's [ci.github] steps
(.copier-answers.yml; a job whose step is not listed is skipped, which counts as passed).

Usage: ci_settings.py   prints `run=`, `weekly=` and `steps=`, JSON lists, for $GITHUB_OUTPUT

Standard library only: CI runs it with mise but nothing else installed.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys

ANSWERS = Path(".copier-answers.yml")
# the task folders, by their prefix: tools/tasks/ci/ (ci:*) and tools/tasks/weekly/ (weekly:*)
FOLDERS = {"run": "ci", "weekly": "weekly"}
# answers from before the settings: always with HACS
STEPS_BEFORE = ["hacs"]


def _scalar(value: str) -> str:
    """A YAML scalar as copier writes it: plain, 'single' ('' for ') or "double" (JSON-like)."""
    value = value.strip()
    if value.startswith("'") and value.endswith("'") and len(value) > 1:
        return value[1:-1].replace("''", "'")
    if value.startswith('"') and value.endswith('"') and len(value) > 1:
        return str(json.loads(value))
    return value


def answer_list(text: str, key: str) -> list[str] | None:
    """The list `key` holds in the answers' text (a block list, or `[]`); None without it."""
    found = re.search(rf"^{key}:[ \t]*(\[\])?[ \t]*\n((?:-[ \t]+.*\n)*)", text, re.M)
    if found is None:
        return None
    return [_scalar(line[1:]) for line in found.group(2).splitlines()]


def tasks(names: list[str], prefix: str) -> list[str]:
    """The tasks of one folder: `<prefix>:<name>`, in order (not deeper ones)."""
    return sorted(n for n in names if n.startswith(f"{prefix}:") and n.count(":") == 1)


def task_names() -> list[str]:
    """Every task mise knows here."""
    listed = subprocess.run(
        ["mise", "tasks", "ls", "--json"], check=True, capture_output=True, text=True
    ).stdout
    return [task["name"] for task in json.loads(listed)]


def settings(text: str, names: list[str]) -> dict[str, list[str]]:
    steps = answer_list(text, "ci_github_steps")
    return {
        **{key: tasks(names, prefix) for key, prefix in FOLDERS.items()},
        "steps": STEPS_BEFORE if steps is None else steps,
    }


def main() -> int:
    text = ANSWERS.read_text(encoding="utf-8") if ANSWERS.is_file() else ""
    for name, values in settings(text, task_names()).items():
        print(f"{name}={json.dumps(values)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
