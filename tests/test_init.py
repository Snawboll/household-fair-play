"""Tests for setup, unload and the websocket API."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant

from custom_components.household_fair_play.const import DOMAIN

from .conftest import ALEX, SAM


async def _ws(client, **msg: Any) -> dict:
    await client.send_json_auto_id(msg)
    return await client.receive_json()


async def test_setup_and_unload(hass: HomeAssistant, setup_entry, hass_storage) -> None:
    runtime = hass.data[DOMAIN]
    runtime.store.async_create({"title": "Bins"}, owner=ALEX)
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert DOMAIN not in hass.data
    # Pending changes are written on unload.
    assert hass_storage[DOMAIN]["data"]["cards"][0]["title"] == "Bins"

    # And come back on the next setup.
    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert [c["title"] for c in hass.data[DOMAIN].store.cards()] == ["Bins"]


async def test_setup_unassigns_removed_people(hass: HomeAssistant, hass_storage, setup_entry) -> None:
    runtime = hass.data[DOMAIN]
    runtime.store.async_create({"title": "Old"}, owner="person.someone_else")
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    [card] = hass.data[DOMAIN].store.cards()
    assert card["owner"] is None


async def test_websocket_crud(hass: HomeAssistant, setup_entry, hass_ws_client) -> None:
    client = await hass_ws_client(hass)

    msg = await _ws(client, type=f"{DOMAIN}/list")
    assert msg["success"]
    assert msg["result"] == {
        "people": [ALEX, SAM],
        "me": None,
        "reveal_ratings": False,
        "cards": [],
    }

    msg = await _ws(
        client,
        type=f"{DOMAIN}/cards/create",
        owner=ALEX,
        title="Bins",
        card_type="regular",
        noticing=["Bin night reminder"],
    )
    assert msg["success"], msg
    card = msg["result"]["card"]
    assert card["owner"] == ALEX
    assert card["noticing"] == ["Bin night reminder"]

    msg = await _ws(
        client,
        type=f"{DOMAIN}/cards/update",
        card_id=card["id"],
        doing=["Wheel out", "Bring back"],
        minimum_standard="Out by 7 pm, back the next day",
        card_type="project",
    )
    assert msg["success"], msg
    assert msg["result"]["card"]["doing"] == ["Wheel out", "Bring back"]
    assert msg["result"]["card"]["card_type"] == "project"

    msg = await _ws(client, type=f"{DOMAIN}/cards/move", card_id=card["id"], owner=SAM, index=0)
    assert msg["success"], msg
    assert msg["result"]["card"]["owner"] == SAM

    msg = await _ws(client, type=f"{DOMAIN}/cards/move", card_id=card["id"], owner=None)
    assert msg["success"], msg
    assert msg["result"]["card"]["owner"] is None

    msg = await _ws(client, type=f"{DOMAIN}/cards/duplicate", card_id=card["id"])
    assert msg["success"], msg
    copy = msg["result"]["card"]
    assert copy["title"] == "Bins (copy)"
    assert copy["doing"] == ["Wheel out", "Bring back"]

    msg = await _ws(client, type=f"{DOMAIN}/cards/delete", card_id=card["id"])
    assert msg["success"], msg

    msg = await _ws(client, type=f"{DOMAIN}/list")
    assert [c["id"] for c in msg["result"]["cards"]] == [copy["id"]]


async def test_websocket_errors(hass: HomeAssistant, setup_entry, hass_ws_client) -> None:
    client = await hass_ws_client(hass)

    msg = await _ws(client, type=f"{DOMAIN}/cards/create", owner="person.stranger")
    assert not msg["success"]
    assert msg["error"]["code"] == "unknown_person"

    msg = await _ws(client, type=f"{DOMAIN}/cards/update", card_id="nope", title="x")
    assert msg["error"]["code"] == "not_found"

    msg = await _ws(client, type=f"{DOMAIN}/cards/move", card_id="nope", owner=ALEX)
    assert msg["error"]["code"] == "not_found"

    msg = await _ws(client, type=f"{DOMAIN}/cards/duplicate", card_id="nope")
    assert msg["error"]["code"] == "not_found"

    msg = await _ws(client, type=f"{DOMAIN}/cards/delete", card_id="nope")
    assert msg["error"]["code"] == "not_found"

    msg = await _ws(client, type=f"{DOMAIN}/cards/create", card_type="weekly-ish")
    assert msg["error"]["code"] == "invalid_format"

    msg = await _ws(client, type=f"{DOMAIN}/cards/create", title="x" * 500)
    assert msg["error"]["code"] == "invalid_format"


async def test_not_loaded(hass: HomeAssistant, setup_entry, hass_ws_client) -> None:
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    client = await hass_ws_client(hass)
    msg = await _ws(client, type=f"{DOMAIN}/list")
    assert msg["error"]["code"] == "not_loaded"


async def test_subscribe_gets_live_updates(
    hass: HomeAssistant, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    other = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    result = await client.receive_json()
    assert result["success"]
    first = await client.receive_json()
    assert first["type"] == "event"
    assert first["event"]["people"] == [ALEX, SAM]
    assert first["event"]["cards"] == []

    # A change on another screen reaches this one.
    msg = await _ws(other, type=f"{DOMAIN}/cards/create", title="Lunches")
    assert msg["success"]
    event = await client.receive_json()
    assert [c["title"] for c in event["event"]["cards"]] == ["Lunches"]


async def test_non_admin_can_use_it(
    hass: HomeAssistant, setup_entry, hass_ws_client, hass_read_only_access_token
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg = await _ws(client, type=f"{DOMAIN}/cards/create", owner=SAM, title="Mine")
    assert msg["success"], msg


async def test_frontend_and_sidebar_panel(hass: HomeAssistant) -> None:
    """With the frontend loaded, the card is served and the panel added."""
    from unittest.mock import patch

    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.household_fair_play.const import (
        CONF_PEOPLE,
        CONF_SHOW_IN_SIDEBAR,
        PANEL_URL_PATH,
    )

    hass.config.components.add("frontend")
    entry = MockConfigEntry(
        domain=DOMAIN, options={CONF_PEOPLE: [ALEX], CONF_SHOW_IN_SIDEBAR: True}
    )
    entry.add_to_hass(hass)
    base = "homeassistant.components.frontend"
    with (
        patch(f"{base}.add_extra_js_url") as add_js,
        patch(f"{base}.remove_extra_js_url") as remove_js,
        patch(f"{base}.async_register_built_in_panel") as add_panel,
        patch(f"{base}.async_remove_panel") as remove_panel,
    ):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        assert add_js.call_args.args[1].startswith("/household_fair_play_static/fair-play-card.js")
        assert add_panel.call_args.kwargs["frontend_url_path"] == PANEL_URL_PATH
        assert add_panel.call_args.kwargs["require_admin"] is False
        panel = add_panel.call_args.kwargs["config"]["_panel_custom"]
        assert panel["name"] == "fair-play-panel"

        # Pretend the panel is registered, then turn the sidebar off.
        hass.data.setdefault("frontend_panels", {})[PANEL_URL_PATH] = object()
        hass.config_entries.async_update_entry(
            entry, options={CONF_PEOPLE: [ALEX], CONF_SHOW_IN_SIDEBAR: False}
        )
        await hass.async_block_till_done()
        remove_panel.assert_called_once_with(hass, PANEL_URL_PATH)

        assert await hass.config_entries.async_unload(entry.entry_id)
        remove_js.assert_called_once()


async def test_create_after_a_card(hass: HomeAssistant, setup_entry, hass_ws_client) -> None:
    """The copy form saves the new card just below the one it copied."""
    client = await hass_ws_client(hass)
    first = (await _ws(client, type=f"{DOMAIN}/cards/create", owner=ALEX, title="A"))["result"]["card"]
    await _ws(client, type=f"{DOMAIN}/cards/create", owner=ALEX, title="B")
    msg = await _ws(
        client, type=f"{DOMAIN}/cards/create", owner=ALEX, title="A (copy)", after=first["id"]
    )
    assert msg["success"], msg
    titles = [c["title"] for c in (await _ws(client, type=f"{DOMAIN}/list"))["result"]["cards"]]
    assert titles == ["A", "A (copy)", "B"]

    # An unknown "after" just puts the card at the end.
    msg = await _ws(client, type=f"{DOMAIN}/cards/create", owner=ALEX, title="C", after="nope")
    assert msg["success"], msg
    assert msg["result"]["card"]["position"] == 3
