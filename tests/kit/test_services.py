"""Tests of the actions kit (_kit/services.py), from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import importlib
from types import ModuleType
from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import (
    Context,
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
)
from homeassistant.exceptions import ServiceValidationError, Unauthorized
import probatio
import pytest
from pytest_homeassistant.common import MockConfigEntry, MockUser

from .plugin import component_domain


def _kit() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.services")


async def test_actions_with_a_response_and_admin_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    kit = _kit()
    entry = MockConfigEntry(domain="kit_test")
    entry.add_to_hass(hass)

    @kit.service("echo", {probatio.Required("text"): str}, response=SupportsResponse.ONLY)
    async def echo(call: ServiceCall) -> ServiceResponse:
        data: dict[str, Any] = kit.loaded_runtime_data(call.hass, "kit_test")
        return {"text": call.data["text"], **data}

    @kit.service("wipe", admin=True)
    async def wipe(call: ServiceCall) -> ServiceResponse:
        return None

    kit.async_register(hass, "kit_test", echo, wipe)
    with pytest.raises(ServiceValidationError) as err:  # Home Assistant's own, translated
        await hass.services.async_call(
            "kit_test", "echo", {"text": "hi"}, blocking=True, return_response=True
        )
    assert err.value.translation_domain == "homeassistant"

    entry.mock_state(hass, ConfigEntryState.LOADED)
    entry.runtime_data = {"store": "ok"}
    assert await hass.services.async_call(
        "kit_test", "echo", {"text": "hi"}, blocking=True, return_response=True
    ) == {"text": "hi", "store": "ok"}
    with pytest.raises(probatio.Invalid):
        await hass.services.async_call("kit_test", "echo", {}, blocking=True, return_response=True)

    await hass.services.async_call("kit_test", "wipe", {}, blocking=True)
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "kit_test",
            "wipe",
            {},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )
