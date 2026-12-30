"""Websocket API used by the Fair Play card.

Every command is open to any signed-in Home Assistant user, so a partner with
a non-admin login can use the board from the Companion app.

Ratings are private: everything sent to a user carries only their own rating
of each card, unless the board's "reveal weights" switch is on. Who "you" are
comes from the Home Assistant user making the call, matched to a person on
the board, never from anything the client sends.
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
    RATINGS,
    SECTIONS,
)
from . import jobs
from .store import CardNotFound, FairPlayStore, JobTaken

ERR_NOT_LOADED = "not_loaded"
ERR_NOT_FOUND = "not_found"
ERR_UNKNOWN_PERSON = "unknown_person"
ERR_NOT_ON_BOARD = "not_on_board"
ERR_JOB_TAKEN = "job_taken"
ERR_UNKNOWN_JOB = "unknown_job"
ERR_JOBS_UNAVAILABLE = "jobs_unavailable"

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
    websocket_api.async_register_command(hass, ws_rate)
    websocket_api.async_register_command(hass, ws_reveal)
    websocket_api.async_register_command(hass, ws_link_jobs)


def _runtime(hass: HomeAssistant) -> Any:
    return hass.data.get(DOMAIN)


def person_for_user(
    hass: HomeAssistant, people: list[str], user_id: str | None
) -> str | None:
    """Return the board person linked to a Home Assistant user, if any."""
    if not user_id:
        return None
    for person in people:
        state = hass.states.get(person)
        if state is not None and state.attributes.get("user_id") == user_id:
            return person
    return None


def _me(hass: HomeAssistant, runtime: Any, connection: Any) -> str | None:
    user = getattr(connection, "user", None)
    return person_for_user(hass, runtime.people, user.id if user else None)


def card_for(
    card: dict[str, Any], people: list[str], me: str | None, reveal: bool
) -> dict[str, Any]:
    """Shape a card for one viewer, hiding other people's ratings."""
    ratings = {
        person: rating
        for person, rating in card.get("ratings", {}).items()
        if person in people
    }
    shaped = {k: v for k, v in card.items() if k != "ratings"}
    shaped["rated_count"] = len(ratings)
    if reveal:
        shaped["ratings"] = ratings
    else:
        shaped["ratings"] = {me: ratings[me]} if me and me in ratings else {}
    return shaped


def _snapshot(hass: HomeAssistant, runtime: Any, connection: Any) -> dict[str, Any]:
    me = _me(hass, runtime, connection)
    reveal = runtime.store.reveal_ratings
    return {
        "people": list(runtime.people),
        "me": me,
        "reveal_ratings": reveal,
        "cards": [
            card_for(card, runtime.people, me, reveal)
            for card in runtime.store.cards()
        ],
    }


def _result_card(
    hass: HomeAssistant, runtime: Any, connection: Any, card: dict[str, Any]
) -> dict[str, Any]:
    return {
        "card": card_for(
            card,
            runtime.people,
            _me(hass, runtime, connection),
            runtime.store.reveal_ratings,
        )
    }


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
            websocket_api.event_message(
                msg["id"], _snapshot(hass, current, connection)
            )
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
    connection.send_result(msg["id"], _snapshot(hass, runtime, connection))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/create",
        vol.Optional("owner"): _OWNER,
        # Put the new card just after this one, if it's in the same column.
        vol.Optional("after"): cv.string,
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
    fields = _fields_from(msg, ("id", "type", "owner", "after"))
    card = _store(runtime).async_create(
        fields, owner=msg.get("owner"), after=msg.get("after")
    )
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))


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
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))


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
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))
    # The card's holder owns its jobs, so dealing a card hands its jobs over.
    _push_owner(hass, card)


def _push_owner(hass: HomeAssistant, card: dict[str, Any]) -> None:
    if card["owner"] and card["linked_jobs"]:
        hass.async_create_task(
            jobs.async_push_owner(hass, card["owner"], card["linked_jobs"]),
            f"{DOMAIN}_owner",
        )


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
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))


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


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/rate",
        vol.Required("card_id"): cv.string,
        vol.Required("rating"): vol.Any(None, vol.In(RATINGS)),
    }
)
@callback
def ws_rate(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Set or clear your own rating of a card: light, medium or heavy."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    me = _me(hass, runtime, connection)
    if me is None:
        connection.send_error(
            msg["id"],
            ERR_NOT_ON_BOARD,
            "Only people on the Fair Play board can rate cards",
        )
        return
    try:
        card = _store(runtime).async_rate(msg["card_id"], me, msg["rating"])
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/board/reveal",
        vol.Required("reveal"): cv.boolean,
    }
)
@callback
def ws_reveal(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Show or hide everyone's ratings. Shared: everyone sees the same."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    _store(runtime).async_set_reveal(msg["reveal"])
    connection.send_result(msg["id"], {"reveal_ratings": runtime.store.reveal_ratings})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/cards/link_jobs",
        vol.Required("card_id"): cv.string,
        vol.Required("job_ids"): vol.All([cv.string], vol.Length(max=200)),
    }
)
@websocket_api.async_response
async def ws_link_jobs(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Set the jobs a card holds, then hand them to the card's holder."""
    if (runtime := _check_loaded(hass, connection, msg)) is None:
        return
    job_ids = list(dict.fromkeys(msg["job_ids"]))
    if job_ids:
        if not jobs.jobs_available(hass):
            connection.send_error(
                msg["id"], ERR_JOBS_UNAVAILABLE, "The Jobs integration isn't loaded"
            )
            return
        known = jobs.async_jobs(hass)
        # Jobs already on this card stay linkable even if Jobs can't see
        # them right now, so a hiccup in Jobs never drops a link.
        try:
            current = set(_store(runtime).get(msg["card_id"])["linked_jobs"])
        except CardNotFound:
            connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
            return
        unknown = [job for job in job_ids if job not in known and job not in current]
        if unknown:
            connection.send_error(
                msg["id"], ERR_UNKNOWN_JOB, f"No such job: {', '.join(unknown)}"
            )
            return
    try:
        card = _store(runtime).async_link_jobs(msg["card_id"], job_ids)
    except CardNotFound:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Card not found")
        return
    except JobTaken as err:
        title = err.card.get("title") or "another card"
        connection.send_error(
            msg["id"], ERR_JOB_TAKEN, f"That job is already on {title}"
        )
        return
    connection.send_result(msg["id"], _result_card(hass, runtime, connection, card))
    if card["owner"]:
        await jobs.async_push_owner(hass, card["owner"], card["linked_jobs"])
