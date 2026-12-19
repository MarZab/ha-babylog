"""HTTP views, for what WebSocket cannot carry: files, pictures for <img>, uploads, and devices
outside Home Assistant. Everything else a panel or card asks for is a WebSocket command.

    class PictureView(View):
        url = f"/api/{DOMAIN}/picture"
        name = f"api:{DOMAIN}:picture"

        @handler({probatio.Required("id"): str}, access=PICTURE_READ)
        async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
            picture = await store.async_picture(data["id"])       # raise NotFound(...) when gone
            headers = cached(request, picture.etag, max_age=3600)   # 304 when the browser has it
            return web.Response(body=picture.data, content_type="image/jpeg", headers=headers)

    async_register_views(hass, PictureView())       # in async_setup

`@handler(schema, admin=, access=)` validates the query (probatio, as `@command`: 400 with the
error), refuses non-admins (admin=True) and askers without a grant (access=Need(...), the grants
feature; the Need's data is the query and the URL's match info) with 403, and answers a
HomeAssistantError as JSON {"message", "code", "placeholders"} (the translation key and its
placeholders, for the frontend's localize): 400 for ServiceValidationError, 403 for a refusal,
404 for NotFound, 500 otherwise. HttpError(status, message) answers anything else (413, 400).

Never let a logged-in user's refusal be a 401: Home Assistant counts a 401 as a failed login
(a "Login attempt failed" notification, and towards an IP ban), and raises it for its own
`require_admin` and `Unauthorized`. The kit answers those with 403.

With requires_auth = False, @handler authenticates instead of Home Assistant: a logged-in or
signed request, as with requires_auth, but an expired signed URL (an <img> in a page left open)
is a 403 too, not a 401 (Home Assistant's own image view does the same). A view for devices
adds `tokens=`, a function that returns the tokens that open this request (None: no such
thing: 404 when logged in, else 403), given as ?token=; not with access= (a token has no user,
so no grant lets it in: ValueError). A kit test fails for a view with requires_auth = False
whose methods do not go through @handler.

Path safety (which files a request may name) stays in the integration.
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Awaitable, Callable, Collection, Mapping
from dataclasses import dataclass
from datetime import timedelta
import functools
import importlib
import os
from pathlib import Path
import tempfile
import time
from typing import Any, BinaryIO, Final
from urllib.parse import quote

from aiohttp import BodyPartReader, hdrs, web
from homeassistant.components import websocket_api
from homeassistant.components.http import (
    KEY_AUTHENTICATED,
    KEY_HASS,
    KEY_HASS_REFRESH_TOKEN_ID,
    KEY_HASS_USER,
    HomeAssistantView,
)
from homeassistant.components.http.auth import SIGN_QUERY_PARAM, async_sign_path
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized
from homeassistant.helpers.http import current_request
from homeassistant.util.hass_dict import HassKey
import probatio

from . import Need  # access= (the grants feature)

_CHUNK: Final = 1024 * 1024


# access.py is present only with the grants feature. Resolve it once, now, at import time — Home
# Assistant loads integration modules in its import executor, off the event loop — so the error
# path never calls import_module in the loop, which Home Assistant flags as a blocking call. Using
# importlib (not `from . import access`) keeps it invisible to mypy in a component without the
# grants feature, where there is no access.py to resolve statically.
try:
    _access: Any = importlib.import_module(f"{__package__}.access")
except ImportError:
    _access = None


def _not_allowed() -> type[Exception] | None:
    """access.py's NotAllowed, when the integration has grants."""
    if _access is None:
        return None
    not_allowed: type[Exception] = _access.NotAllowed  # from Any; a concrete return, no ignore
    return not_allowed


class NotFound(HomeAssistantError):
    """What the request names is not there: 404 (translated like any HomeAssistantError)."""


class HttpError(Exception):
    """An answer with this status and message (not translated: for the request, not a person)."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


class View(HomeAssistantView):
    """A view of the integration: set `url` and `name` (api:<domain>:<what>); methods (get,
    post, ...) with @handler. requires_auth = False: @handler authenticates (signed URLs,
    tokens=...)."""

    requires_auth = True


def status_of(err: HomeAssistantError) -> int:
    """The HTTP status of an error from a handler."""
    not_allowed = _not_allowed()
    if isinstance(err, Unauthorized) or (not_allowed and isinstance(err, not_allowed)):
        return 403
    if isinstance(err, NotFound):
        return 404
    if isinstance(err, ServiceValidationError):
        return 400
    return 500


def error_response(err: HomeAssistantError) -> web.Response:
    """A HomeAssistantError as JSON: its English message, and the translation key and
    placeholders the frontend localizes (component.<domain>.exceptions.<code>.message)."""
    body: dict[str, Any] = {"message": str(err)}
    if err.translation_key:
        body["code"] = err.translation_key
        body["placeholders"] = err.translation_placeholders or {}
    return HomeAssistantView.json(body, status_of(err))


def refuse_unauthenticated(request: web.Request) -> None:
    """For a view with requires_auth = False: refuse a request that is not logged in, as Home
    Assistant's image view does. With an Authorization header it was a login that failed: 401
    (the ban middleware counts it); without one (an expired signed URL or token): 403."""
    if request[KEY_AUTHENTICATED]:
        return
    if hdrs.AUTHORIZATION in request.headers:
        raise web.HTTPUnauthorized
    raise web.HTTPForbidden


def token_auth(request: web.Request, tokens: Collection[str] | None) -> None:
    """A device's request: logged in, or ?token= one of `tokens`. `tokens` None: what the
    request names is not there (404 when logged in, else refused as without a token: 403, 401
    only for a failed login, so a device asking for a removed thing is no failed login)."""
    if tokens is None:
        refuse_unauthenticated(request)  # returns only when logged in
        raise web.HTTPNotFound
    if request[KEY_AUTHENTICATED] or request.query.get("token") in tokens:
        return
    refuse_unauthenticated(request)


type Handler = Callable[..., Awaitable[web.StreamResponse]]
type Tokens = Callable[[web.Request], Collection[str] | None]


def handler(
    schema: Mapping[Any, Any] | probatio.Schema | None = None,
    *,
    admin: bool = False,
    access: Need | None = None,
    tokens: Tokens | None = None,
) -> Callable[[Handler], Handler]:
    """A view method `(self, request, data, **match_info)`: `data` is the query, validated by
    `schema` (unknown keys refused; None: no query). Not tokens= with access=: a device's token
    has no user, so no grant could let it in (ValueError)."""
    if tokens is not None and access is not None:
        raise ValueError(
            "tokens= and access= together: a device's token has no user, so no grant lets it in; "
            "check what the token opens in tokens=, and use access= on views for logged-in users"
        )
    compiled = probatio.Schema(dict(schema)) if isinstance(schema, Mapping) else schema

    def wrap(func: Handler) -> Handler:
        @functools.wraps(func)
        async def wrapped(
            view: HomeAssistantView, request: web.Request, **match: str
        ) -> web.StreamResponse:
            if tokens is not None:
                token_auth(request, tokens(request))
            elif not view.requires_auth:
                refuse_unauthenticated(request)
            user = request.get(KEY_HASS_USER)
            if admin and (user is None or not user.is_admin):
                return view.json_message("only an admin may do this", 403)
            skip = {SIGN_QUERY_PARAM, "token"} if tokens else {SIGN_QUERY_PARAM}
            query = {k: v for k, v in request.query.items() if k not in skip}
            try:
                data: dict[str, Any] = dict(compiled(query)) if compiled else {}
            except probatio.Invalid as err:
                return view.json_message(f"invalid query: {err}", 400)
            if compiled is None and query:
                return view.json_message("this takes no query", 400)
            try:
                if access is not None:
                    # access= implies the grants feature, so access.py is imported (_access set)
                    await _access.async_require(
                        request.app[KEY_HASS],
                        access,
                        _access.who_of_request(request),
                        {**data, **match},
                    )
                return await func(view, request, data, **match)
            except HttpError as err:
                return view.json_message(err.message, err.status)
            except HomeAssistantError as err:
                return error_response(err)

        wrapped._kit_auth = True  # type: ignore[attr-defined]  # authenticates (tests/kit)
        return wrapped

    return wrap


@callback
def async_register_views(hass: HomeAssistant, *views: HomeAssistantView) -> None:
    """Register the views (once, in async_setup: a view cannot be taken away)."""
    for view in views:
        hass.http.register_view(view)


# --- caching and files ----------------------------------------------------------------------


def cached(
    request: web.Request, etag: str, *, max_age: int = 0, private: bool = True
) -> dict[str, str]:
    """The headers of a response that may be cached as `etag` says (a hash or version of the
    content): ETag and Cache-Control (max_age 0: the browser asks each time, and gets a 304
    while it has it). Raises 304 Not Modified when the request's If-None-Match has it."""
    tag = etag if etag.startswith(('"', 'W/"')) else f'"{etag}"'
    scope = "private" if private else "public"
    control = f"{scope}, max-age={max_age}" if max_age else f"{scope}, no-cache"
    headers: dict[str, str] = {hdrs.ETAG: tag, hdrs.CACHE_CONTROL: control}
    wanted = request.if_none_match or ()
    if any(e.value == "*" or e.value == tag.removeprefix("W/").strip('"') for e in wanted):
        raise web.HTTPNotModified(headers=headers)
    return headers


def file_response(
    path: Path,
    *,
    name: str | None = None,
    download: bool = True,
    headers: Mapping[str, str] | None = None,
) -> web.FileResponse:
    """A file as it is (aiohttp: Range requests answered with 206, ETag and Last-Modified),
    saved as `name` (default its own) when `download`, else shown inline."""
    filename = quote(name or path.name)
    disposition = f"{'attachment' if download else 'inline'}; filename*=UTF-8''{filename}"
    return web.FileResponse(
        path, headers={hdrs.CONTENT_DISPOSITION: disposition, **(headers or {})}
    )


# --- signed URLs ----------------------------------------------------------------------------

_SIGNED: Final[HassKey[OrderedDict[tuple[str, str, float], tuple[str, float]]]] = HassKey(
    "kit_signed"
)
_SIGNED_MAX: Final = 20_000


def signed_url(hass: HomeAssistant, path: str, *, lifetime: timedelta = timedelta(hours=1)) -> str:
    """`path` (a view's URL with its query) signed for the asker (the WebSocket connection or
    HTTP request being answered), for an <img> or a download, which cannot send the
    Authorization header. The same URL is given again to the same login until half its
    lifetime is over (for the same `lifetime`), so the browser's cache keeps working. Signed URLs
    work for GET and HEAD."""
    connection = websocket_api.current_connection.get()
    token = connection.refresh_token_id if connection else None
    if token is None and (request := current_request.get()) is not None:
        token = request.get(KEY_HASS_REFRESH_TOKEN_ID)
    if token is None:
        return async_sign_path(hass, path, lifetime)
    signed = hass.data.setdefault(_SIGNED, OrderedDict())
    now = time.monotonic()
    key = (token, path, lifetime.total_seconds())
    hit = signed.get(key)
    if hit and now - hit[1] < lifetime.total_seconds() / 2:
        signed.move_to_end(key)
        return hit[0]
    signed[key] = (async_sign_path(hass, path, lifetime, refresh_token_id=token), now)
    signed.move_to_end(key)
    while len(signed) > _SIGNED_MAX:
        signed.popitem(last=False)
    return signed[key][0]


# --- uploads --------------------------------------------------------------------------------


@dataclass(frozen=True)
class Received:
    """An uploaded file, in a hidden temporary file in the target folder: move it to its name
    (os.replace, the same file system) or delete it."""

    path: Path
    filename: str
    """The name the browser sent: not safe as a path, check it."""
    content_type: str | None
    size: int


async def receive_file(
    request: web.Request, field: str, folder: Path, *, max_bytes: int
) -> Received:
    """The multipart/form-data part named `field`, streamed into a temporary file in `folder`
    (which the integration checked is a folder it may write). Raises HttpError: 413 over
    `max_bytes`, 400 without the part. The temporary file is removed when anything fails."""
    hass = request.app[KEY_HASS]
    too_large = HttpError(413, f"larger than {max_bytes} bytes")
    if request.content_length and request.content_length > max_bytes + _CHUNK:
        raise too_large
    if not request.content_type.startswith("multipart/"):
        raise HttpError(400, f"send multipart/form-data with a part named {field}")
    reader = await request.multipart()
    part = await reader.next()
    while part is not None and not (isinstance(part, BodyPartReader) and part.name == field):
        part = await reader.next()
    if not isinstance(part, BodyPartReader) or part.filename is None:
        raise HttpError(400, f"no file: send a multipart part named {field}")
    fd, tmp = await hass.async_add_executor_job(_temp_file, folder)
    file = await hass.async_add_executor_job(_open, fd)
    size = 0
    try:
        while chunk := await part.read_chunk(_CHUNK):
            size += len(chunk)
            if size > max_bytes:
                raise too_large
            await hass.async_add_executor_job(file.write, chunk)
        await hass.async_add_executor_job(file.close)
    except BaseException:
        await hass.async_add_executor_job(_discard, file, tmp)
        raise
    return Received(tmp, part.filename, part.headers.get(hdrs.CONTENT_TYPE), size)


def _temp_file(folder: Path) -> tuple[int, Path]:
    fd, name = tempfile.mkstemp(prefix=".upload-", suffix=".tmp", dir=folder)
    return fd, Path(name)


def _open(fd: int) -> BinaryIO:
    return os.fdopen(fd, "wb")


def _discard(file: BinaryIO, tmp: Path) -> None:
    file.close()
    tmp.unlink(missing_ok=True)
