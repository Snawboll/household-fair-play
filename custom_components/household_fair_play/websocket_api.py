"""Websocket API used by the Fair Play card.

Every command is open to any signed-in Home Assistant user, so a partner with
a non-admin login can use the board from the Companion app.
"""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
import homeassistant.helpers.config_validation as cv

from .const import (
    CARD_TYPES,
    DOMAIN,
    MAX_LINE_LENGTH,
    MAX_NOTES_LENGTH,
    MAX_STEP_LENGTH,
    MAX_STEPS,
    MAX_TITLE_LENGTH,
    SECTIONS,
)
from .store import CardNotFound, FairPlayStore

ERR_NOT_LOADED = "not_loaded"
ERR_NOT_FOUND = "not_found"
ERR_UNKNOWN_PERSON = "unknown_person"

_STEPS = vol.All(
    [vol.All(cv.string, vol.Length(max=MAX_STEP_LENGTH))],
    vol.Length(max=MAX_STEPS),
)

CARD_FIELDS: dict[Any, Any] = {
    vol.Optional("title"): vol.All(cv.string, vol.Length(max=MAX_TITLE_LENGTH)),
    # "type" is the websocket command name, so a card's kind is "card_type".
    vol.Optional("card_type"): vol.In(CARD_TYPES),
    vol.Optional("minimum_standard"): vol.All(
        cv.string, vol.Length(max=MAX_LINE_LENGTH)
    ),
    vol.Optional("notes"): vol.All(cv.string, vol.Length(max=MAX_NOTES_LENGTH)),
    **{vol.Optional(section): _STEPS for section in SECTIONS},
}

_OWNER = vol.Any(None, cv.entity_id)


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the websocket commands."""
    websocket_api.async_register_command(hass, ws_subscribe)
    websocket_api.async_register_command(hass, ws_list)
    websocket_api.async_register_command(hass, ws_create)
    websocket_api.async_register_command(hass, ws_update)
    websocket_api.async_register_command(hass, ws_move)
    websocket_api.async_register_command(hass, ws_duplicate)
    websocket_api.async_register_command(hass, ws_delete)


def _runtime(hass: HomeAssistant) -> Any:
    return hass.data.get(DOMAIN)


def _snapshot(runtime: Any) -> dict[str, Any]:
    return {"people": list(runtime.people), "cards": runtime.store.cards()}


def _check_loaded(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> Any:
    runtime = _runtime(hass)
    if runtime is None:
        connection.send_error(
            msg["id"], ERR_NOT_LOADED, "Household Fair Play is not set up"
        )
    return runtime


def _check_owner(
    runtime: Any, connection: websocket_api.ActiveConnection, msg: dict
) -> bool:
    owner = msg.get("owner")
    if owner is not None and owner not in runtime.people:
        connection.send_error(
            msg["id"], ERR_UNKNOWN_PERSON, f"{owner} is not set up in Fair Play"
        )
        return False
    return True


def _fields_from(msg: dict, skip: tuple[str, ...]) -> dict[str, Any]:
    return {k: v for k, v in msg.items() if k not in skip}


def _store(runtime: Any) -> FairPlayStore:
    return runtime.store


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Send the people and cards now, then again after every change."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return

    @callback
    def send_update() -> None:
        current = _runtime(hass)
        if current is None:
            return
        connection.send_message(
            websocket_api.event_message(msg["id"], _snapshot(current))
        )

    remove = runtime.async_add_listener(send_update)
    connection.subscriptions[msg["id"]] = remove
    connection.send_result(msg["id"])
    send_update()


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/list"})
@callback
def ws_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Return the people and cards."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    connection.send_result(msg["id"], _snapshot(runtime))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/create",
        vol.Optional("owner"): _OWNER,
        **CARD_FIELDS,
    }
)
@callback
def ws_create(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Make a new card at the end of a column."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    if not _check_owner(runtime, connection, msg):
        return
    fields = _fields_from(msg, ("id", "type", "owner"))
    card = _store(runtime).async_create(fields, owner=msg.get("owner"))
    connection.send_result(msg["id"], {"card": card})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/update",
        vol.Required("card_id"): cv.string,
        **CARD_FIELDS,
    }
)
@callback
def ws_update(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Change some fields of a card."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    changes = _fields_from(msg, ("id", "type", "card_id"))
    try:
        card = _store(runtime).async_update(msg["card_id"], changes)
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    connection.send_result(msg["id"], {"card": card})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/move",
        vol.Required("card_id"): cv.string,
        vol.Required("owner"): _OWNER,
        vol.Optional("index"): vol.All(vol.Coerce(int), vol.Range(min=0)),
    }
)
@callback
def ws_move(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Move a card to a person's column, or back to the unassigned deck."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    if not _check_owner(runtime, connection, msg):
        return
    try:
        card = _store(runtime).async_move(
            msg["card_id"], msg["owner"], msg.get("index")
        )
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    connection.send_result(msg["id"], {"card": card})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/duplicate",
        vol.Required("card_id"): cv.string,
    }
)
@callback
def ws_duplicate(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Copy a card, placing the copy just after the original."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    try:
        card = _store(runtime).async_duplicate(msg["card_id"])
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    connection.send_result(msg["id"], {"card": card})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/delete",
        vol.Required("card_id"): cv.string,
    }
)
@callback
def ws_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Delete a card."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    try:
        _store(runtime).async_delete(msg["card_id"])
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    connection.send_result(msg["id"])
