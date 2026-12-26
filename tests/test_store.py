"""Tests for the card store."""

from __future__ import annotations

from homeassistant.core import HomeAssistant

from custom_components.household_fair_play.const import MAX_STEPS, MAX_TITLE_LENGTH
from custom_components.household_fair_play.store import (
    CardNotFound,
    FairPlayStore,
    normalise_card,
)

import pytest

ALEX = "person.alex"
SAM = "person.sam"


def _column(store: FairPlayStore, owner: str | None) -> list[str]:
    return [c["title"] for c in store.cards() if c["owner"] == owner]


async def test_new_card_has_every_field(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    await store.async_load()
    card = store.async_create()
    assert card["title"] == ""
    assert card["card_type"] == "regular"
    assert card["owner"] is None
    assert card["noticing"] == card["planning"] == card["doing"] == []
    assert card["minimum_standard"] == ""
    assert card["notes"] == ""
    assert card["linked_jobs"] == []
    assert card["position"] == 0


async def test_cleaning(hass: HomeAssistant) -> None:
    card = normalise_card(
        {
            "title": "  Bins  " + "x" * 500,
            "card_type": "nonsense",
            "doing": ["  Wheel out  ", "", "   "] + ["step"] * 100,
            "planning": "Check day\n\nCheck which bin",
        }
    )
    assert card["title"].startswith("Bins")
    assert len(card["title"]) == MAX_TITLE_LENGTH
    assert card["card_type"] == "regular"
    assert card["doing"][0] == "Wheel out"
    assert len(card["doing"]) == MAX_STEPS
    assert card["planning"] == ["Check day", "Check which bin"]


async def test_create_appends_to_column(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    for title in ("One", "Two", "Three"):
        store.async_create({"title": title}, owner=ALEX)
    store.async_create({"title": "Deck"})
    assert _column(store, ALEX) == ["One", "Two", "Three"]
    assert _column(store, None) == ["Deck"]


async def test_update_only_editable_fields(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    card = store.async_create({"title": "Laundry"})
    updated = store.async_update(
        card["id"],
        {
            "title": "Laundry, start to finish",
            "doing": ["Wash", "Hang", "Fold", "Put away"],
            "owner": SAM,
            "position": 99,
            "linked_jobs": ["something"],
        },
    )
    assert updated["title"] == "Laundry, start to finish"
    assert updated["doing"] == ["Wash", "Hang", "Fold", "Put away"]
    # Owner, position and links can't be set through update.
    assert updated["owner"] is None
    assert updated["position"] == 0
    assert updated["linked_jobs"] == []


async def test_update_unknown_card(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    with pytest.raises(CardNotFound):
        store.async_update("nope", {"title": "x"})


async def test_move_between_columns_and_reorder(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    a = store.async_create({"title": "A"}, owner=ALEX)
    store.async_create({"title": "B"}, owner=ALEX)
    store.async_create({"title": "C"}, owner=SAM)

    store.async_move(a["id"], SAM, 0)
    assert _column(store, ALEX) == ["B"]
    assert _column(store, SAM) == ["A", "C"]

    store.async_move(a["id"], SAM, 5)
    assert _column(store, SAM) == ["C", "A"]

    store.async_move(a["id"], None)
    assert _column(store, None) == ["A"]
    assert [c["position"] for c in store.cards() if c["owner"] == SAM] == [0]


async def test_duplicate_goes_after_original(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    a = store.async_create(
        {"title": "Lunches", "noticing": ["Check the fridge"], "card_type": "project"},
        owner=ALEX,
    )
    store.async_create({"title": "Bags"}, owner=ALEX)
    copy = store.async_duplicate(a["id"])
    assert copy["id"] != a["id"]
    assert copy["title"] == "Lunches (copy)"
    assert copy["noticing"] == ["Check the fridge"]
    assert copy["card_type"] == "project"
    assert copy["owner"] == ALEX
    assert _column(store, ALEX) == ["Lunches", "Lunches (copy)", "Bags"]


async def test_delete_renumbers(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    a = store.async_create({"title": "A"})
    store.async_create({"title": "B"})
    store.async_delete(a["id"])
    assert [(c["title"], c["position"]) for c in store.cards()] == [("B", 0)]
    with pytest.raises(CardNotFound):
        store.async_delete(a["id"])


async def test_unassign_missing(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    store.async_create({"title": "Deck card"})
    store.async_create({"title": "Kept"}, owner=ALEX)
    store.async_create({"title": "Orphan"}, owner=SAM)
    assert store.async_unassign_missing([ALEX]) == 1
    assert _column(store, None) == ["Deck card", "Orphan"]
    assert store.async_unassign_missing([ALEX]) == 0


async def test_listeners(hass: HomeAssistant) -> None:
    store = FairPlayStore(hass)
    calls = []
    remove = store.async_add_listener(lambda: calls.append(1))
    card = store.async_create()
    store.async_update(card["id"], {"title": "Same"})
    store.async_update(card["id"], {"title": "Same"})  # no change, no call
    assert len(calls) == 2
    remove()
    store.async_delete(card["id"])
    assert len(calls) == 2


async def test_saves_and_loads(hass: HomeAssistant, hass_storage) -> None:
    store = FairPlayStore(hass)
    store.async_create({"title": "Bins", "doing": ["Wheel out"]}, owner=ALEX)
    await store.async_save_now()
    assert hass_storage["household_fair_play"]["data"]["cards"][0]["title"] == "Bins"

    again = FairPlayStore(hass)
    await again.async_load()
    [card] = again.cards()
    assert card["title"] == "Bins"
    assert card["doing"] == ["Wheel out"]
    assert card["owner"] == ALEX


async def test_loads_messy_storage(hass: HomeAssistant, hass_storage) -> None:
    hass_storage["household_fair_play"] = {
        "version": 1,
        "key": "household_fair_play",
        "data": {
            "cards": [
                {"id": "x", "title": "Old", "position": 7},
                {"id": "y", "title": "Older", "position": 3},
                "not a card",
            ]
        },
    }
    store = FairPlayStore(hass)
    await store.async_load()
    assert [(c["title"], c["position"]) for c in store.cards()] == [
        ("Older", 0),
        ("Old", 1),
    ]
