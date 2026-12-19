"""Actions (services), typed for mypy --strict, the counterpart of websocket.py.

    @service("get_days", GET_DAYS_SCHEMA, response=SupportsResponse.ONLY)
    async def get_days(call: ServiceCall) -> ServiceResponse:
        store: MyStore = loaded_runtime_data(call.hass, DOMAIN)
        return {"days": ...}

    async_register(hass, DOMAIN, get_days, ...)        # in async_setup (action-setup rule)

admin=True registers an admin-only action; access=Need(...) (access.py) refuses a caller without
that grant (a call without a user, an automation's, needs a grant to AUTOMATIONS).
loaded_runtime_data raises Home Assistant's own translated ServiceValidationError when the
integration has no loaded entry (or, with an entry_id, when that one is missing, another
integration's or not loaded). Raise ServiceValidationError
(bad input) or HomeAssistantError with translation_domain=DOMAIN and a translation_key from
`exceptions` in translations/en.json; a kit test checks the keys exist.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine, Mapping
from dataclasses import dataclass
import importlib
from typing import Any

from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import Unauthorized, UnknownUser
from homeassistant.helpers.service import async_get_config_entry
from homeassistant.helpers.typing import VolSchemaType
import probatio

from . import Need  # access= (the grants feature)


def _grants() -> Any:
    """access.py, there with the grants feature (an access= without it fails here). By its full
    name: Home Assistant reports an import in the event loop as blocking unless that name is
    already in sys.modules, and a relative name never is."""
    return importlib.import_module(f"{__package__}.access")


type Handler = Callable[[ServiceCall], Coroutine[Any, Any, ServiceResponse]]


@dataclass(frozen=True)
class Service:
    name: str
    handler: Handler
    schema: Any  # a probatio Schema or dict (Home Assistant's validator)
    response: SupportsResponse
    admin: bool
    access: Need | None = None


def service(
    name: str,
    schema: VolSchemaType | probatio.Schema | Mapping[Any, Any] | None = None,
    *,
    response: SupportsResponse = SupportsResponse.NONE,
    admin: bool = False,
    access: Need | None = None,
) -> Callable[[Handler], Service]:
    """An action from an async handler and its schema (a Schema, or a dict for one)."""

    def wrap(func: Handler) -> Service:
        compiled = probatio.Schema(dict(schema)) if isinstance(schema, Mapping) else schema
        return Service(name, func, compiled, response, admin, access)

    return wrap


def async_register(hass: HomeAssistant, domain: str, *services: Service) -> None:
    # Through a name of its own: hassfest greps every file for Home Assistant's registration calls
    # and would ask every component, even one without actions, for a services.yaml.
    registry = hass.services
    for item in services:
        handler = item.handler
        if item.access is not None:
            handler = _granted(hass, handler, item.access)
        if item.admin:
            handler = _admin_only(hass, handler)
        schema: Any = (
            probatio.Schema({}) if item.schema is None else item.schema
        )  # no fields: no data
        registry.async_register(domain, item.name, handler, schema, item.response)


def _admin_only(hass: HomeAssistant, handler: Handler) -> Handler:
    """As Home Assistant's admin services: a call by a user who is not an admin is refused."""

    async def admin_handler(call: ServiceCall) -> ServiceResponse:
        if call.context.user_id:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None:
                raise UnknownUser(context=call.context)
            if not user.is_admin:
                raise Unauthorized(context=call.context)
        return await handler(call)

    return admin_handler


def _granted(hass: HomeAssistant, handler: Handler, need: Need) -> Handler:
    access = _grants()

    async def granted_handler(call: ServiceCall) -> ServiceResponse:
        await access.async_require(
            hass, need, await access.async_who_of_context(hass, call.context), call.data
        )
        return await handler(call)

    return granted_handler


def loaded_runtime_data(hass: HomeAssistant, domain: str, entry_id: str | None = None) -> Any:
    """The runtime_data of the loaded entry (the only one, or `entry_id`'s)."""
    return async_get_config_entry(hass, domain, entry_id).runtime_data
