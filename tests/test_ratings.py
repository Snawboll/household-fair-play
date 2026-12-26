"""Private light, medium and heavy ratings."""

from __future__ import annotations

from typing import Any

import pytest

from homeassistant.core import HomeAssistant

from custom_components.household_fair_play.const import DOMAIN

from .conftest import ALEX, SAM


async def _ws(client, **msg: Any) -> dict:
    await client.send_json_auto_id(msg)
    return await client.receive_json()


@pytest.fixture
async def clients(
    hass: HomeAssistant,
    setup_entry,
    hass_ws_client,
    hass_admin_user,
    hass_read_only_user,
    hass_read_only_access_token,
):
    """Alex signs in as the admin user, Sam as a non-admin user."""
    hass.states.async_set(ALEX, "home", {"friendly_name": "Alex", "user_id": hass_admin_user.id})
    hass.states.async_set(SAM, "home", {"friendly_name": "Sam", "user_id": hass_read_only_user.id})
    alex = await hass_ws_client(hass)
    sam = await hass_ws_client(hass, hass_read_only_access_token)
    msg = await _ws(alex, type=f"{DOMAIN}/cards/create", title="Laundry")
    return alex, sam, msg["result"]["card"]["id"]


async def _card(client, card_id: str) -> dict:
    msg = await _ws(client, type=f"{DOMAIN}/list")
    return next(c for c in msg["result"]["cards"] if c["id"] == card_id)


async def test_you_are_worked_out_from_your_login(clients) -> None:
    alex, sam, _ = clients
    assert (await _ws(alex, type=f"{DOMAIN}/list"))["result"]["me"] == ALEX
    assert (await _ws(sam, type=f"{DOMAIN}/list"))["result"]["me"] == SAM


async def test_ratings_stay_private_until_revealed(clients) -> None:
    alex, sam, card_id = clients

    msg = await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="heavy")
    assert msg["success"], msg
    assert msg["result"]["card"]["ratings"] == {ALEX: "heavy"}

    msg = await _ws(sam, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="light")
    assert msg["success"], msg
    # Sam's answer doesn't give away Alex's rating.
    assert msg["result"]["card"]["ratings"] == {SAM: "light"}

    alex_view = await _card(alex, card_id)
    sam_view = await _card(sam, card_id)
    assert alex_view["ratings"] == {ALEX: "heavy"}
    assert sam_view["ratings"] == {SAM: "light"}
    # Both can see that two people have rated, but not what.
    assert alex_view["rated_count"] == sam_view["rated_count"] == 2

    msg = await _ws(sam, type=f"{DOMAIN}/board/reveal", reveal=True)
    assert msg["success"], msg
    assert (await _card(alex, card_id))["ratings"] == {ALEX: "heavy", SAM: "light"}
    assert (await _card(sam, card_id))["ratings"] == {ALEX: "heavy", SAM: "light"}

    await _ws(alex, type=f"{DOMAIN}/board/reveal", reveal=False)
    assert (await _card(sam, card_id))["ratings"] == {SAM: "light"}


async def test_other_answers_hide_ratings_too(clients) -> None:
    alex, sam, card_id = clients
    await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="heavy")
    for msg in (
        await _ws(sam, type=f"{DOMAIN}/cards/update", card_id=card_id, notes="x"),
        await _ws(sam, type=f"{DOMAIN}/cards/move", card_id=card_id, owner=SAM),
    ):
        assert msg["success"], msg
        assert msg["result"]["card"]["ratings"] == {}
        assert msg["result"]["card"]["rated_count"] == 1


async def test_live_updates_are_private_per_viewer(hass: HomeAssistant, clients) -> None:
    alex, sam, card_id = clients
    await sam.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await sam.receive_json())["success"]
    await sam.receive_json()  # first snapshot

    await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="medium")
    event = await sam.receive_json()
    [card] = event["event"]["cards"]
    assert card["ratings"] == {}
    assert card["rated_count"] == 1
    assert event["event"]["me"] == SAM


async def test_clearing_and_bad_ratings(clients) -> None:
    alex, _, card_id = clients
    await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="light")
    msg = await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating=None)
    assert msg["result"]["card"]["ratings"] == {}
    assert msg["result"]["card"]["rated_count"] == 0

    msg = await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="huge")
    assert msg["error"]["code"] == "invalid_format"
    msg = await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id="nope", rating="light")
    assert msg["error"]["code"] == "not_found"


async def test_cant_rate_for_someone_else(clients) -> None:
    """A person sent by the client is ignored; only your login counts."""
    alex, _, card_id = clients
    msg = await _ws(
        alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="light", person=SAM
    )
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_format"


async def test_users_not_on_the_board_cant_rate(
    hass: HomeAssistant, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)  # admin user, not linked to a person
    msg = await _ws(client, type=f"{DOMAIN}/cards/create", title="Bins")
    card_id = msg["result"]["card"]["id"]
    msg = await _ws(client, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="light")
    assert msg["error"]["code"] == "not_on_board"


async def test_duplicate_doesnt_copy_ratings(clients) -> None:
    alex, _, card_id = clients
    await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="heavy")
    await _ws(alex, type=f"{DOMAIN}/board/reveal", reveal=True)
    msg = await _ws(alex, type=f"{DOMAIN}/cards/duplicate", card_id=card_id)
    assert msg["result"]["card"]["ratings"] == {}
    assert msg["result"]["card"]["rated_count"] == 0


async def test_reveal_and_ratings_survive_a_reload(
    hass: HomeAssistant, clients, setup_entry
) -> None:
    alex, _, card_id = clients
    await _ws(alex, type=f"{DOMAIN}/cards/rate", card_id=card_id, rating="heavy")
    await _ws(alex, type=f"{DOMAIN}/board/reveal", reveal=True)
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    store = hass.data[DOMAIN].store
    assert store.reveal_ratings is True
    assert store.get(card_id)["ratings"] == {ALEX: "heavy"}
