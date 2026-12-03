"""Assist tools (llm.py) through Home Assistant's Assist API, as a conversation agent calls them."""

from __future__ import annotations

from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.core import Context, HomeAssistant
from homeassistant.helpers import llm
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from .conftest import BABY, record


def _context() -> llm.LLMContext:
    return llm.LLMContext(
        platform="test", context=Context(), language="en", assistant="conversation", device_id=None
    )


async def _tools(hass: HomeAssistant) -> dict[str, llm.Tool]:
    api = await llm.async_get_api(hass, llm.LLM_API_ASSIST, _context())
    return {t.name: t for t in api.tools}


async def _status(hass: HomeAssistant, **args: object) -> llm.ToolResult:
    tool = (await _tools(hass))["babylog__status"]
    result = await tool.async_call(hass, llm.ToolInput("babylog__status", args), _context())
    assert isinstance(result, llm.ToolResult)
    return result


async def test_status_when_exposed(hass: HomeAssistant, entry: MockConfigEntry, freezer) -> None:
    from .test_predict import NOW, days

    await hass.config.async_set_time_zone("Europe/Ljubljana")
    freezer.move_to(NOW)
    for component in ("homeassistant", "intent", "llm"):
        assert await async_setup_component(hass, component, {})
    records = [
        record(
            r.id,
            r.kind,
            started=r.started_at,
            ended_at=r.ended_at,
            left_breast=r.left_breast,
            right_breast=r.right_breast,
            amount_ml=r.amount_ml,
            wet=r.wet,
            pooped=r.pooped,
        )
        for r in days()
    ]
    await entry.runtime_data.async_upsert(records, [{"id": BABY, "name": "Ana"}])
    await hass.async_block_till_done()

    for entity_id in hass.states.async_entity_ids():
        if entity_id.startswith(("sensor.ana_", "binary_sensor.ana_")):
            async_expose_entity(hass, "conversation", entity_id, False)
    assert "babylog__status" not in await _tools(hass)
    async_expose_entity(hass, "conversation", "sensor.ana_next_event", True)
    assert (await _tools(hass))["babylog__status"].annotations.read_only

    result = await _status(hass)
    assert not result.error, result.data
    (ana,) = result.data["babies"]
    assert ana["baby"] == "Ana"
    # the sensors' facts, in local time (Ljubljana, UTC+1 in November)
    assert ana["next"]["last_feed_at"] == "2026-11-07T16:00+01:00"
    assert ana["next"]["event"] in ("feed", "nap", "bedtime", "wake", "back_to_sleep", "sleep")
    assert set(ana) >= {"feeding", "sleep", "diaper", "next"}
    assert result.data["now"].endswith("+01:00")

    assert (await _status(hass, baby="ana")).data["babies"][0]["baby"] == "Ana"
    unknown = await _status(hass, baby="Bor")
    assert unknown.error
    assert "Ana" in unknown.data["error"]
