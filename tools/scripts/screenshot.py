#!/usr/bin/env python3
"""Screenshot a page of the docker HA (e.g. the Junior panel) in headless Chromium.

    mise run e2e -- --setup-only                         # onboard (user dev / dev)
    python3 tools/scripts/seed.py                        # demo data (optional)
    python3 tools/scripts/screenshot.py /junior out.png [--width 1280] [--height 900] [--full]

Needs Playwright (`pip install playwright`, then `playwright install chromium`,
or set CHROMIUM to a Chromium / headless-shell binary). DEV_PORT as for tools/tasks/e2e.py.
Prints the page's console errors.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tasks"))
import e2e  # tools/tasks/e2e.py


def tokens() -> dict:
    """A full token set (with refresh token) the way the HA frontend stores it."""
    status, flow = e2e.request(
        "POST",
        "/auth/login_flow",
        {
            "client_id": e2e.CLIENT_ID,
            "handler": ["homeassistant", None],
            "redirect_uri": f"{e2e.BASE}/?auth_callback=1",
        },
    )
    assert status == 200, flow
    status, result = e2e.request(
        "POST",
        f"/auth/login_flow/{flow['flow_id']}",
        {"client_id": e2e.CLIENT_ID, "username": e2e.USER, "password": e2e.PASSWORD},
    )
    assert result.get("type") == "create_entry", result
    status, body = e2e.request(
        "POST",
        "/auth/token",
        form={
            "grant_type": "authorization_code",
            "code": result["result"],
            "client_id": e2e.CLIENT_ID,
        },
    )
    assert status == 200, body
    return {
        **body,
        "hassUrl": e2e.BASE,
        "clientId": e2e.CLIENT_ID,
        "expires": int(time.time() * 1000) + body["expires_in"] * 1000,
    }


def main() -> None:
    from playwright.sync_api import sync_playwright

    parser = argparse.ArgumentParser()
    parser.add_argument("path", help="e.g. /junior or /junior/<baby id>/statistics")
    parser.add_argument("out", help="PNG file")
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=900)
    parser.add_argument("--full", action="store_true", help="the whole page, not just the viewport")
    parser.add_argument("--wait", type=float, default=3.0, help="seconds to wait after loading")
    parser.add_argument("--dark", action="store_true", help="dark colour scheme")
    args = parser.parse_args()

    saved = tokens()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
        page = browser.new_page(
            viewport={"width": args.width, "height": args.height},
            color_scheme="dark" if args.dark else "light",
        )
        errors: list[str] = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        # The frontend reads its tokens from localStorage before it would ask to log in.
        page.add_init_script(f"localStorage.setItem('hassTokens', {json.dumps(json.dumps(saved))})")
        page.goto(e2e.BASE + args.path)
        page.wait_for_timeout(args.wait * 1000)
        page.screenshot(path=args.out, full_page=args.full)
        browser.close()
    for e in errors:
        print("console:", e)
    print(args.out)


if __name__ == "__main__":
    main()
