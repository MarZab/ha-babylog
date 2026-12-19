"""Open the panel of the dev Home Assistant in Chromium and save screenshots.

Usage: panel_check.py <base URL> <panel path> <element> <screenshot folder> [built panel folder]
                      [--user dev|user]
(through `mise run dev:panel`, which runs it with Playwright in a throwaway environment)

Logged in as dev/dev, or with --user user as the non-admin user/user (screenshots then in a
`user` folder under the screenshot folder).

Light, dark and phone width. Fails when the element does not appear, the page logs an error, or
a Home Assistant element the built panel uses (<ha-...> or "ha-...") is not loaded: Home Assistant
loads many of its elements only where its own pages need them.
"""

from __future__ import annotations

from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.request import urlopen

from devha import USERS
from playwright.sync_api import sync_playwright

RUNS = [
    ("light", {"width": 1280, "height": 800}, "light"),
    ("dark", {"width": 1280, "height": 800}, "dark"),
    ("phone", {"width": 390, "height": 844}, "light"),
]


# <ha-name ...> in a template, or a quoted "ha-name" given to createElement or
# customElements.get/whenDefined; not every "ha-..." string (Home Assistant's own code, which the
# kit's elements copy, names its main window "ha-main-window")
NAME = r"ha-[a-z0-9]+(?:-[a-z0-9]+)*"
HA_ELEMENT = re.compile(
    rf"""<({NAME})[\s>/]"""
    rf"""|(?:createElement|customElements\.(?:get|whenDefined))\(\s*(["'`])({NAME})\2"""
)


# Home Assistant's own pages ask for integrations the dev Home Assistant leaves out
# (recorder/info: no recorder) and leave the refusal unhandled: not the panel's error (KitPanel
# shows its own WebSocket errors on the page).
QUIET = """
window.addEventListener("unhandledrejection", (e) => {
  if (e.reason && e.reason.code === "unknown_command") e.preventDefault();
});
"""


def ha_elements(folder: Path | None) -> list[str]:
    """Home Assistant elements the built panel files name."""
    if folder is None or not folder.is_dir():
        return []
    found = set()
    for file in folder.rglob("*.js"):
        for tag, _quote, quoted in HA_ELEMENT.findall(file.read_text(errors="replace")):
            found.add(tag or quoted)
    return sorted(found)


def main(
    base: str, path: str, element: str, out: Path, built: Path | None = None, user: str = "dev"
) -> int:
    login = USERS[user]
    if user != "dev":
        out = out / user
    out.mkdir(parents=True, exist_ok=True)
    wanted = ha_elements(built)
    try:
        urlopen(f"{base}/{path}")
    except HTTPError as err:
        if err.code == 404:  # Home Assistant serves only registered panel paths
            print(f"no panel at /{path}: is the integration set up? (mise run dev:install)")
            return 1
    failed = False
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for name, viewport, scheme in RUNS:
            page = browser.new_page(viewport=viewport, color_scheme=scheme)
            page.add_init_script(QUIET)
            errors: list[str] = []
            page.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
            page.on(
                "console",
                lambda m, errors=errors: m.type == "error" and errors.append(m.text),
            )
            page.goto(f"{base}/{path}")
            page.fill('input[name="username"]', login["username"])
            page.fill('input[name="password"]', login["password"])
            page.keyboard.press("Enter")
            try:
                page.locator(element).wait_for(timeout=20000)
            except Exception:  # reported like any other failure
                errors.append(f"<{element}> did not appear at /{path}")
            try:  # Home Assistant's "Loading..." screen covers the page until it is ready
                page.locator("#ha-launch-screen").wait_for(state="detached", timeout=20000)
            except Exception:  # still there: the screenshot shows it
                errors.append("Home Assistant's launch screen did not go away")
            page.wait_for_timeout(1500)  # the panel's first data
            missing = page.evaluate("n => n.filter(e => !customElements.get(e))", wanted)
            if missing:
                errors.append("Home Assistant elements not loaded: " + ", ".join(missing))
            shot = out / f"{name}.png"
            page.screenshot(path=str(shot))
            # Home Assistant's own messages about the dev setup are not the panel's errors
            errors = [e for e in errors if "alerts.home-assistant.io" not in e]
            print(f"{name}: {shot}" + ("".join(f"\n  error: {e}" for e in errors)))
            failed = failed or bool(errors)
            page.close()
        browser.close()
    return 1 if failed else 0


if __name__ == "__main__":
    args = sys.argv[1:]
    who = "dev"
    if "--user" in args:
        at = args.index("--user")
        who = args[at + 1]
        del args[at : at + 2]
    built = Path(args[4]) if len(args) > 4 else None
    sys.exit(main(args[0], args[1], args[2], Path(args[3]), built, who))
