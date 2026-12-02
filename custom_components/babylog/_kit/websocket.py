"""Websocket commands for a panel, typed for mypy --strict.

    @command({probatio.Required("type"): f"{DOMAIN}/get", probatio.Optional("id"): str})
    async def ws_get(hass, connection, msg):
        connection.send_result(msg["id"], {...})

    async_register(hass, ws_get, ...)        # in async_setup

Handlers are async (websocket_api.async_response): an error raised in one is sent to the panel by
Home Assistant (a HomeAssistantError with its translated message). admin=True refuses
non-admin users; access=Need(...) (access.py) refuses anyone without that grant.

A subscription (live updates for a panel) gets `send(data)`, an event to this subscriber, and
returns how to stop; Home Assistant calls that when the panel unsubscribes or disconnects:

    @subscription({probatio.Required("type"): f"{DOMAIN}/subscribe"})
    async def ws_subscribe(hass, connection, msg, send):
        return store.async_add_listener(lambda: send({"changed": True}))
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
import importlib
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback

from . import Need  # access= (the grants feature)


def _grants() -> Any:
    """access.py, there with the grants feature (an access= without it fails here)."""
    return importlib.import_module(".access", __package__)


type Handler = Callable[
    [HomeAssistant, websocket_api.ActiveConnection, dict[str, Any]], Awaitable[None]
]
type Send = Callable[[Any], None]
type SubscribeHandler = Callable[
    [HomeAssistant, websocket_api.ActiveConnection, dict[str, Any], Send],
    Awaitable[CALLBACK_TYPE],
]


def command(
    schema: Mapping[Any, Any], *, admin: bool = False, access: Need | None = None
) -> Callable[[Handler], websocket_api.WebSocketCommandHandler]:
    """A websocket command from an async handler and its probatio schema (with "type")."""

    def wrap(func: Handler) -> websocket_api.WebSocketCommandHandler:
        if access is not None:
            func = _checked(func, access)
        handler = websocket_api.async_response(func)
        if admin:
            handler = websocket_api.require_admin(handler)
        return websocket_api.websocket_command(dict(schema))(handler)

    return wrap


def _checked(func: Handler, need: Need) -> Handler:
    access = _grants()

    async def checked(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> None:
        await access.async_require(hass, need, access.who_of_connection(connection), msg)
        await func(hass, connection, msg)

    return checked


def subscription(
    schema: Mapping[Any, Any], *, admin: bool = False, access: Need | None = None
) -> Callable[[SubscribeHandler], websocket_api.WebSocketCommandHandler]:
    """A subscription command: the handler sets up what calls `send(data)` and returns how to stop
    it; the result is sent once it is set up."""

    def wrap(func: SubscribeHandler) -> websocket_api.WebSocketCommandHandler:
        async def subscribe(
            hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
        ) -> None:
            msg_id = msg["id"]

            @callback
            def send(data: Any) -> None:
                connection.send_message(websocket_api.event_message(msg_id, data))

            connection.subscriptions[msg_id] = await func(hass, connection, msg, send)
            connection.send_result(msg_id)

        return command(schema, admin=admin, access=access)(subscribe)

    return wrap


@callback
def async_register(hass: HomeAssistant, *handlers: websocket_api.WebSocketCommandHandler) -> None:
    for handler in handlers:
        websocket_api.async_register_command(hass, handler)
