"""Websocket commands for a panel, typed for mypy --strict.

    @command({probatio.Required("type"): f"{DOMAIN}/get", probatio.Optional("item"): str})
    async def ws_get(hass, connection, msg):
        connection.send_result(msg["id"], {...})   # msg["id"] is the message's: name no field id

    async_register(hass, ws_get, ...)        # in async_setup

Handlers are async (websocket_api.async_response): an error raised in one is sent to the panel by
Home Assistant (a HomeAssistantError with its translated message). admin=True refuses
non-admin users; access=Need(...) (access.py) refuses anyone without that grant.

A subscription (live updates for a panel) gets `send(data)`, an event to this subscriber, and
returns how to stop; Home Assistant calls that when the panel unsubscribes or disconnects (also
when it disconnected while the handler was setting up). With access=, the grant is checked again
whenever the grants or who they reach change (access.async_listen); when it no longer passes the
subscriber gets the refusal as an error and the subscription stops:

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
    """access.py, there with the grants feature (an access= without it fails here). By its full
    name: Home Assistant reports an import in the event loop as blocking unless that name is
    already in sys.modules, and a relative name never is."""
    return importlib.import_module(f"{__package__}.access")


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
        try:
            await access.async_require(hass, need, access.who_of_connection(connection), msg)
            # the handler's own checks of other resources (access.require) refuse the same way
            await func(hass, connection, msg)
        except access.NotAllowed as err:
            access.send_refusal(connection, msg, err)

    return checked


def subscription(
    schema: Mapping[Any, Any], *, admin: bool = False, access: Need | None = None
) -> Callable[[SubscribeHandler], websocket_api.WebSocketCommandHandler]:
    """A subscription command: the handler sets up what calls `send(data)` and returns how to stop
    it; the result is sent once it is set up. Closed meanwhile: stopped at once. With access=,
    ended (the refusal sent, then stopped) when the grants change and it no longer passes."""

    def wrap(func: SubscribeHandler) -> websocket_api.WebSocketCommandHandler:
        async def subscribe(
            hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
        ) -> None:
            msg_id = msg["id"]

            @callback
            def setting_up() -> None:
                """Taken away (and called) by Home Assistant when the connection closes or the
                panel unsubscribes before the handler is done."""

            # What the handler sends while it sets up (the first snapshot) waits for the result:
            # the frontend's subscribeMessage takes events only after it.
            early: list[Any] | None = []

            @callback
            def send(data: Any) -> None:
                if early is not None:
                    early.append(data)
                    return
                connection.send_message(websocket_api.event_message(msg_id, data))

            connection.subscriptions[msg_id] = setting_up
            try:
                stop = await func(hass, connection, msg, send)
            except BaseException:
                if connection.subscriptions.get(msg_id) is setting_up:
                    del connection.subscriptions[msg_id]
                raise
            if connection.subscriptions.get(msg_id) is not setting_up:  # gone meanwhile
                stop()
                return
            if access is not None:
                stop = _rechecked(hass, connection, msg, access, stop)
            connection.subscriptions[msg_id] = stop
            connection.send_result(msg_id)
            first = early or []
            early = None
            for data in first:
                send(data)

        return command(schema, admin=admin, access=access)(subscribe)

    return wrap


def _rechecked(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
    need: Need,
    stop: CALLBACK_TYPE,
) -> CALLBACK_TYPE:
    """`stop`, and the subscription's grant checked again after every change of the grants or of
    who they reach: refused, the error is sent and the subscription stopped."""
    grants = _grants()
    access = grants.access_of(hass, need.domain)

    @callback
    def changed() -> None:
        try:
            access.require(grants.who_of_connection(connection), need.level, need.resource(msg))
        except grants.NotAllowed as err:
            if (unsubscribe := connection.subscriptions.pop(msg["id"], None)) is not None:
                grants.send_refusal(connection, msg, err)
                unsubscribe()

    unlisten = access.async_listen(changed)

    @callback
    def stop_all() -> None:
        unlisten()
        stop()

    return stop_all


@callback
def async_register(hass: HomeAssistant, *handlers: websocket_api.WebSocketCommandHandler) -> None:
    for handler in handlers:
        websocket_api.async_register_command(hass, handler)
