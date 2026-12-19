"""Tests of the HTTP view kit, from ha-integration-kit; and that the integration's own views with
requires_auth = False authenticate through the kit's @handler.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

from datetime import timedelta
import importlib
import inspect
from pathlib import Path
import pkgutil
from typing import Any

from aiohttp import FormData, web
from freezegun.api import FrozenDateTimeFactory
from homeassistant.components import persistent_notification, websocket_api
from homeassistant.components.http import KEY_HASS_REFRESH_TOKEN_ID, HomeAssistantView
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.http import current_request
from homeassistant.setup import async_setup_component
import probatio
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator, WebSocketGenerator

from .plugin import component_domain


def _kit():  # type: ignore[no-untyped-def]
    return importlib.import_module(f"custom_components.{component_domain()}._kit.http")


def _login_failures(hass: HomeAssistant) -> list[str]:
    """The "Login attempt failed" notifications (a 401's, counted towards an IP ban)."""
    found = persistent_notification._async_get_or_create_notifications(hass)
    return [n for n in found if n.startswith("http-login")]


@pytest.fixture
async def views(hass: HomeAssistant, tmp_path: Path) -> Any:
    """Views of every kind under /api/kit_test/..."""
    kit = _kit()
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "report.txt").write_text("0123456789")

    class Echo(kit.View):
        url = "/api/kit_test/echo"
        name = "api:kit_test:echo"

        @kit.handler({probatio.Required("n"): probatio.Coerce(int)})
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            return self.json({"n": data["n"]})

    class Admin(kit.View):
        url = "/api/kit_test/admin"
        name = "api:kit_test:admin"

        @kit.handler(admin=True)
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            return self.json({})

    class Fail(kit.View):
        url = "/api/kit_test/fail/{kind}"
        name = "api:kit_test:fail"

        @kit.handler()
        async def get(
            self, request: web.Request, data: dict[str, Any], kind: str
        ) -> web.StreamResponse:
            raise {
                "invalid": ServiceValidationError("bad"),
                "gone": kit.NotFound(
                    translation_domain="kit_test",
                    translation_key="gone",
                    translation_placeholders={"id": "7"},
                ),
                "broken": HomeAssistantError("broken"),
            }[kind]

    class Picture(kit.View):
        url = "/api/kit_test/picture"
        name = "api:kit_test:picture"

        @kit.handler({probatio.Optional("v"): str})
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            headers = kit.cached(request, "abc", max_age=60)
            return web.Response(body=b"picture", content_type="image/jpeg", headers=headers)

    class Download(kit.View):
        url = "/api/kit_test/download"
        name = "api:kit_test:download"

        @kit.handler()
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            return kit.file_response(tmp_path / "report.txt", name="rapport été.txt")

    class Upload(kit.View):
        url = "/api/kit_test/upload"
        name = "api:kit_test:upload"

        @kit.handler()
        async def post(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            folder = tmp_path / "uploads"
            folder.mkdir(exist_ok=True)
            got = await kit.receive_file(request, "file", folder, max_bytes=100)
            target = folder / "kept.bin"
            got.path.replace(target)
            return self.json({"name": got.filename, "size": got.size})

    class Device(kit.View):
        url = "/api/kit_test/device/{thing}"
        name = "api:kit_test:device"
        requires_auth = False

        @kit.handler(tokens=lambda request: {"t1"} if request.match_info["thing"] == "a" else None)
        async def get(
            self, request: web.Request, data: dict[str, Any], thing: str
        ) -> web.StreamResponse:
            return self.json({"thing": thing})

    class Signed(kit.View):
        url = "/api/kit_test/signed"
        name = "api:kit_test:signed"
        requires_auth = False  # an <img>'s: an expired signed URL is a 403, not a failed login

        @kit.handler()
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            return self.json({})

    kit.async_register_views(
        hass, Echo(), Admin(), Fail(), Picture(), Download(), Upload(), Device(), Signed()
    )
    return kit


async def test_handlers_validate_check_admins_and_refuse_with_403(
    hass: HomeAssistant,
    views: Any,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    client = await hass_client()
    assert await (await client.get("/api/kit_test/echo?n=3")).json() == {"n": 3}
    assert (await client.get("/api/kit_test/echo?n=x")).status == 400
    assert (await client.get("/api/kit_test/echo?n=1&other=2")).status == 400
    assert (await client.get("/api/kit_test/admin")).status == 200
    assert (await client.get("/api/kit_test/admin?x=1")).status == 400  # takes no query

    user = await hass_client(hass_read_only_access_token)
    refused = await user.get("/api/kit_test/admin")
    assert refused.status == 403
    assert not _login_failures(hass)  # a logged-in user's refusal is no failed login

    anonymous = await hass_client_no_auth()
    assert (await anonymous.get("/api/kit_test/echo?n=1")).status == 401


@pytest.mark.parametrize(
    ("kind", "status", "body"),
    [
        ("invalid", 400, {"message": "bad"}),
        ("gone", 404, {"message": "gone", "code": "gone", "placeholders": {"id": "7"}}),
        ("broken", 500, {"message": "broken"}),
    ],
)
async def test_errors_are_json_with_their_translation(
    views: Any, hass_client: ClientSessionGenerator, kind: str, status: int, body: dict[str, Any]
) -> None:
    client = await hass_client()
    response = await client.get(f"/api/kit_test/fail/{kind}")
    assert response.status == status
    assert await response.json() == body


async def test_cached_answers_304_and_files_take_ranges(
    views: Any, hass_client: ClientSessionGenerator
) -> None:
    client = await hass_client()
    first = await client.get("/api/kit_test/picture")
    assert first.headers["ETag"] == '"abc"'
    assert first.headers["Cache-Control"] == "private, max-age=60"
    again = await client.get("/api/kit_test/picture", headers={"If-None-Match": '"abc"'})
    assert again.status == 304

    whole = await client.get("/api/kit_test/download")
    assert await whole.read() == b"0123456789"
    assert whole.headers["Content-Disposition"] == (
        "attachment; filename*=UTF-8''rapport%20%C3%A9t%C3%A9.txt"
    )
    part = await client.get("/api/kit_test/download", headers={"Range": "bytes=2-4"})
    assert part.status == 206
    assert await part.read() == b"234"


async def test_uploads_are_streamed_and_capped(
    views: Any, hass_client: ClientSessionGenerator, tmp_path: Path
) -> None:
    client = await hass_client()
    form = FormData()
    form.add_field("file", b"x" * 50, filename="a.bin", content_type="application/octet-stream")
    done = await client.post("/api/kit_test/upload", data=form)
    assert await done.json() == {"name": "a.bin", "size": 50}
    assert (tmp_path / "uploads" / "kept.bin").read_bytes() == b"x" * 50

    form = FormData()
    form.add_field("file", b"x" * 500, filename="big.bin")
    too_large = await client.post("/api/kit_test/upload", data=form)
    assert too_large.status == 413
    assert sorted(p.name for p in (tmp_path / "uploads").iterdir()) == ["kept.bin"]

    form = FormData()
    form.add_field("other", "x")
    assert (await client.post("/api/kit_test/upload", data=form)).status == 400


async def test_devices_open_a_view_with_its_token_only(
    hass: HomeAssistant,
    views: Any,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    device = await hass_client_no_auth()
    assert await (await device.get("/api/kit_test/device/a?token=t1")).json() == {"thing": "a"}
    assert (await device.get("/api/kit_test/device/a?token=old")).status == 403
    assert (await device.get("/api/kit_test/device/a")).status == 403
    assert (await device.get("/api/kit_test/device/b?token=t1")).status == 403  # not there
    assert not _login_failures(hass)  # an expired token, or a thing not there: no failed login
    wrong = await device.get("/api/kit_test/device/a", headers={"Authorization": "Bearer no"})
    assert wrong.status == 401  # a login that failed: counted

    logged_in = await hass_client()
    assert (await logged_in.get("/api/kit_test/device/a")).status == 200
    assert (await logged_in.get("/api/kit_test/device/b")).status == 404


async def test_signed_urls_are_reused_and_expire(
    hass: HomeAssistant,
    views: Any,
    hass_ws_client: WebSocketGenerator,
    hass_client_no_auth: ClientSessionGenerator,
    freezer: FrozenDateTimeFactory,
) -> None:
    kit = views

    @websocket_api.websocket_command(
        {probatio.Required("type"): "kit_test/sign", probatio.Required("minutes"): int}
    )
    @websocket_api.async_response
    async def sign(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> None:
        lifetime = timedelta(minutes=msg["minutes"])
        url = kit.signed_url(hass, "/api/kit_test/signed", lifetime=lifetime)
        connection.send_result(msg["id"], {"url": url})

    websocket_api.async_register_command(hass, sign)
    ws = await hass_ws_client(hass)

    async def signed(minutes: int = 10) -> str:
        await ws.send_json_auto_id({"type": "kit_test/sign", "minutes": minutes})
        return str((await ws.receive_json())["result"]["url"])

    url = await signed()
    assert await signed(24 * 60) != url  # a day: not the URL that expires in ten minutes
    browser = await hass_client_no_auth()  # an <img>: no Authorization header
    assert (await browser.get(url)).status == 200
    freezer.tick(timedelta(minutes=4))
    assert await signed() == url  # the same URL: the browser's cache holds
    freezer.tick(timedelta(minutes=2))
    newer = await signed()
    assert newer != url
    freezer.tick(timedelta(minutes=5))
    assert (await browser.get(url)).status == 403  # expired: not a failed login
    assert (await browser.get(newer)).status == 200
    assert not _login_failures(hass)


async def test_signed_urls_remember_at_most_signed_max_and_the_oldest_goes(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The signed URLs kept for reuse are capped (_SIGNED_MAX): past it the least recently given
    one is forgotten; one given again counts as new."""
    kit = _kit()
    monkeypatch.setattr(kit, "_SIGNED_MAX", 3)
    asker = current_request.set({KEY_HASS_REFRESH_TOKEN_ID: "token-1"})  # type: ignore[arg-type]
    try:
        for name in ("a", "b", "c", "a", "d"):  # "a" again: now "b" is the oldest
            kit.signed_url(hass, f"/api/kit_test/{name}")
    finally:
        current_request.reset(asker)
    kept = [path for _token, path, _lifetime in hass.data[kit._SIGNED]]
    assert kept == ["/api/kit_test/c", "/api/kit_test/a", "/api/kit_test/d"]


def test_tokens_and_access_together_are_refused() -> None:
    """A device's token has no user, so no grant can let it in: the two do not go together."""
    kit = _kit()
    need = importlib.import_module(f"custom_components.{component_domain()}._kit").Need(
        "kit_test", "read", lambda data: "thing:x"
    )
    with pytest.raises(ValueError, match="tokens= and access="):
        kit.handler(tokens=lambda request: set(), access=need)


def test_the_access_check_never_imports_at_request_time(monkeypatch: pytest.MonkeyPatch) -> None:
    """access.py is resolved once at import time, not per request: Home Assistant loads modules off
    the event loop but flags an import_module call in the loop as a blocking call, and the error
    path (status_of -> _not_allowed) runs on every 4xx. import_module must not be called now."""
    kit = _kit()

    def boom(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("import_module called at request time (should be resolved at import)")

    monkeypatch.setattr(importlib, "import_module", boom)
    kit._not_allowed()  # the error path; must read the module resolved at import, not import now


def _integration_views() -> list[type[HomeAssistantView]]:
    """The view classes of the integration's own modules (not the kit's)."""
    package = importlib.import_module(f"custom_components.{component_domain()}")
    found = []
    for module in pkgutil.walk_packages(package.__path__, f"{package.__name__}."):
        if "._kit" in module.name:
            continue
        loaded = importlib.import_module(module.name)
        found += [
            cls
            for _, cls in inspect.getmembers(loaded, inspect.isclass)
            if issubclass(cls, HomeAssistantView) and cls.__module__ == module.name
        ]
    return found


def test_views_without_home_assistant_auth_use_the_kit_handler() -> None:
    """A view with requires_auth = False is open to anyone: each of its methods goes through the
    kit's @handler, which authenticates (tokens=... for devices; otherwise a logged-in or signed
    request, 403 for an expired one)."""
    methods = ("get", "post", "put", "patch", "delete", "head")
    open_ = [
        f"{cls.__module__}.{cls.__name__}.{name}"
        for cls in _integration_views()
        if not cls.requires_auth
        for name in methods
        if (method := getattr(cls, name, None)) and not getattr(method, "_kit_auth", False)
    ]
    assert not open_, f"requires_auth = False without @handler (_kit/http.py): {open_}"
