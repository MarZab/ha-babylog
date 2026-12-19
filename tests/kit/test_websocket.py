"""Tests of the websocket kit, from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import asyncio
import importlib
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
import probatio
from pytest_homeassistant.typing import WebSocketGenerator

from .plugin import component_domain


def _kit():  # type: ignore[no-untyped-def]
    return importlib.import_module(f"custom_components.{component_domain()}._kit.websocket")


async def test_commands_answer_validate_and_check_admin(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    kit = _kit()
    assert await async_setup_component(hass, "websocket_api", {})

    @kit.command({probatio.Required("type"): "kit_test/echo", probatio.Required("n"): int})
    async def echo(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> None:
        connection.send_result(msg["id"], {"n": msg["n"]})

    @kit.command({probatio.Required("type"): "kit_test/admin"}, admin=True)
    async def admin(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> None:
        connection.send_result(msg["id"])

    @kit.command({probatio.Required("type"): "kit_test/fail"})
    async def fail(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
    ) -> None:
        raise HomeAssistantError("it failed")

    kit.async_register(hass, echo, admin, fail)
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": "kit_test/echo", "n": 3})
    assert (await client.receive_json())["result"] == {"n": 3}
    await client.send_json_auto_id({"type": "kit_test/echo", "n": "x"})
    assert (await client.receive_json())["error"]["code"] == "invalid_format"
    await client.send_json_auto_id({"type": "kit_test/fail"})
    assert (await client.receive_json())["error"]["message"] == "it failed"
    await client.send_json_auto_id({"type": "kit_test/admin"})
    assert (await client.receive_json())["success"]

    read_only = await hass_ws_client(hass, hass_read_only_access_token)
    await read_only.send_json_auto_id({"type": "kit_test/admin"})
    assert (await read_only.receive_json())["error"]["code"] == "unauthorized"


async def test_a_subscription_sends_events_until_unsubscribed(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    kit = _kit()
    assert await async_setup_component(hass, "websocket_api", {})
    listeners: list[Any] = []

    @kit.subscription({probatio.Required("type"): "kit_test/subscribe"})
    async def subscribe(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
        send: Any,
    ) -> Any:
        listeners.append(send)
        send({"n": 1})  # the first snapshot
        send({"n": 2})
        return lambda: listeners.remove(send)

    kit.async_register(hass, subscribe)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "kit_test/subscribe"})
    subscribed = await client.receive_json()
    assert subscribed["success"]
    # what the handler sent while setting up comes after the result, in order: the frontend's
    # subscribeMessage takes events only once it has the result
    first = await client.receive_json()
    assert (first["id"], first["type"], first["event"]) == (subscribed["id"], "event", {"n": 1})
    assert (await client.receive_json())["event"] == {"n": 2}
    listeners[0]({"changed": True})
    event = await client.receive_json()
    assert (event["id"], event["type"], event["event"]) == (
        subscribed["id"],
        "event",
        {"changed": True},
    )

    await client.send_json_auto_id({"type": "unsubscribe_events", "subscription": subscribed["id"]})
    assert (await client.receive_json())["success"]
    assert listeners == []


async def test_a_subscription_set_up_after_the_connection_closed_is_stopped(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The panel went away while the handler set up: what it set up is stopped at once (Home
    Assistant unsubscribed the connection's subscriptions before this one was there)."""
    kit = _kit()
    assert await async_setup_component(hass, "websocket_api", {})
    started, go = asyncio.Event(), asyncio.Event()
    connections: list[websocket_api.ActiveConnection] = []
    stopped: list[bool] = []

    @kit.subscription({probatio.Required("type"): "kit_test/slow"})
    async def subscribe(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
        send: Any,
    ) -> Any:
        connections.append(connection)
        started.set()
        await go.wait()
        return lambda: stopped.append(True)

    kit.async_register(hass, subscribe)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "kit_test/slow"})
    await started.wait()
    connections[0].async_handle_close()  # the panel disconnected
    go.set()
    await hass.async_block_till_done(wait_background_tasks=True)
    assert stopped == [True]
    assert not connections[0].subscriptions
