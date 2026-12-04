"""Tests of the Assist tools kit (_kit/llm.py), from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import importlib
from types import ModuleType
from typing import Any

from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
import probatio
import pytest

from .plugin import component_domain


def _kit() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.llm")


def _context() -> LLMContext:
    return LLMContext(
        platform="test", context=Context(), language="en", assistant="conversation", device_id=None
    )


async def test_a_tool_validates_and_answers(hass: HomeAssistant) -> None:
    kit = _kit()

    @kit.tool("kit_test", "count", "How many there are.", {probatio.Required("of"): str})
    async def count(hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext) -> Any:
        if args["of"] == "nothing":
            raise HomeAssistantError("nothing to count")
        return {"of": args["of"], "count": 3}

    assert count.name == "kit_test__count"
    assert count.integration == "kit_test"
    assert count.annotations.read_only
    result = await count.async_call(hass, ToolInput("kit_test__count", {"of": "feeds"}), _context())
    assert (result.data, result.error) == ({"of": "feeds", "count": 3}, False)
    failed = await count.async_call(
        hass, ToolInput("kit_test__count", {"of": "nothing"}), _context()
    )
    assert (failed.data, failed.error) == ({"error": "nothing to count"}, True)
    with pytest.raises(probatio.Invalid):
        await count.async_call(hass, ToolInput("kit_test__count", {}), _context())


async def test_tools_only_for_an_assistant_that_sees_the_integration(
    hass: HomeAssistant,
) -> None:
    kit = _kit()
    assert await async_setup_component(hass, "homeassistant", {})
    registry = er.async_get(hass)
    sensor = registry.async_get_or_create("sensor", "kit_test", "count")
    assert not kit.exposed(hass, "other", _context())
    async_expose_entity(hass, "conversation", sensor.entity_id, False)
    assert not kit.exposed(hass, "kit_test", _context())
    async_expose_entity(hass, "conversation", sensor.entity_id, True)
    assert kit.exposed(hass, "kit_test", _context())
