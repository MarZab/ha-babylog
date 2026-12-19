"""Assist tools: what the integration knows, for Home Assistant's voice assistant and any
conversation agent using the Assist API, through Home Assistant's `llm` platform.

In the integration's own llm.py (Home Assistant loads it; no manifest dependency):

    from homeassistant.components.llm import LLMTools
    from homeassistant.core import callback
    from homeassistant.helpers.llm import LLM_API_ASSIST
    import probatio                         # Home Assistant's validator

    from ._kit.llm import exposed, tool

    @tool(DOMAIN, "jars", "The jars on the shelves, by kind.", {probatio.Optional("kind"): str})
    async def jars(hass, args, llm_context):
        return {"jars": [...]}               # JSON; a HomeAssistantError becomes the tool's error

    @callback
    def async_get_tools(hass, llm_context, api_id):
        if api_id != LLM_API_ASSIST or not exposed(hass, DOMAIN, llm_context):
            return None
        return LLMTools(tools=[jars], prompt="...")    # prompt: optional, short

Tools are named `<domain>__<name>` (as Home Assistant asks) and read-only unless writes=True.
`exposed` offers them only when the user exposed one of the integration's entities to that
assistant (Settings > Voice assistants > Expose), so the integration's data stays out of an
assistant the user kept it from. access=Need(...) (access.py) answers only someone with that grant:
the asking user, or without one the voice satellite asked on; nobody else.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine, Mapping
import importlib
from typing import Any, override

from homeassistant.components.homeassistant import async_should_expose
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import LLMContext, Tool, ToolAnnotations, ToolInput, ToolResult
import probatio

from . import Need  # access= (the grants feature)


def _grants() -> Any:
    """access.py, there with the grants feature (an access= without it fails here). By its full
    name: Home Assistant reports an import in the event loop as blocking unless that name is
    already in sys.modules, and a relative name never is."""
    return importlib.import_module(f"{__package__}.access")


type ToolFunc = Callable[
    [HomeAssistant, dict[str, Any], LLMContext], Coroutine[Any, Any, dict[str, Any]]
]

READS = ToolAnnotations(read_only=True, destructive=False, idempotent=True, open_world=False)
WRITES = ToolAnnotations(read_only=False, destructive=False, idempotent=False, open_world=False)


class KitTool(Tool):
    """A tool from an async function of (hass, validated arguments, llm_context)."""

    def __init__(
        self,
        domain: str,
        name: str,
        description: str,
        parameters: Mapping[Any, Any],
        func: ToolFunc,
        *,
        title: str | None,
        writes: bool,
        access: Need | None = None,
    ) -> None:
        self.name = f"{domain}__{name}"
        self.title = title or name.replace("_", " ").capitalize()
        self.description = description
        self.parameters = probatio.Schema(dict(parameters))
        self.annotations = WRITES if writes else READS
        self.integration = domain
        self._func = func
        self._access = access

    @override
    async def async_call(
        self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext
    ) -> ToolResult:
        args: dict[str, Any] = self.parameters(tool_input.tool_args)
        try:
            if self._access is not None:
                access = _grants()

                who = await access.async_who_of_llm(hass, llm_context)
                await access.async_require(hass, self._access, who, args)
            return ToolResult(data=await self._func(hass, args, llm_context))
        except HomeAssistantError as err:
            return ToolResult(data={"error": str(err)}, error=True)


def tool(
    domain: str,
    name: str,
    description: str,
    parameters: Mapping[Any, Any] | None = None,
    *,
    title: str | None = None,
    writes: bool = False,
    access: Need | None = None,
) -> Callable[[ToolFunc], KitTool]:
    """An Assist tool `<domain>__<name>`; `description` tells the model when to use it."""

    def wrap(func: ToolFunc) -> KitTool:
        return KitTool(
            domain,
            name,
            description,
            parameters or {},
            func,
            title=title,
            writes=writes,
            access=access,
        )

    return wrap


@callback
def exposed(hass: HomeAssistant, domain: str, llm_context: LLMContext) -> bool:
    """One of the integration's entities is exposed to the assistant asking."""
    registry = er.async_get(hass)
    return any(
        item.platform == domain
        and not item.disabled
        and async_should_expose(hass, llm_context.assistant, item.entity_id)
        for item in registry.entities.values()
    )
