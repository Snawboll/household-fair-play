"""Linking Jobs integration jobs to cards. The Jobs integration is faked here."""

from __future__ import annotations

from typing import Any

import pytest

from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import entity_registry as er

from custom_components.household_fair_play.const import DOMAIN

from .conftest import ALEX, SAM


async def _ws(client, **msg: Any) -> dict:
    await client.send_json_auto_id(msg)
    return await client.receive_json()


class FakeJobs:
    """Job sensors and update_job, the way the Jobs integration offers them."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.calls: list[dict] = []
        self.entities: dict[str, str] = {}
        hass.services.async_register("household_management", "update_job", self._update)

    def add(self, job_id: str, name: str, owner: str | None = None, room: str = "Kitchen") -> None:
        entry = er.async_get(self.hass).async_get_or_create(
            "sensor",
            "household_management",
            f"entry1_job_{job_id}_status",
            suggested_object_id=name.lower().replace(" ", "_"),
        )
        self.entities[job_id] = entry.entity_id
        self.hass.states.async_set(
            entry.entity_id,
            "due",
            {"job_id": job_id, "friendly_name": name, "owner": owner, "room": room},
        )

    def owner(self, job_id: str) -> str | None:
        return self.hass.states.get(self.entities[job_id]).attributes.get("owner")

    def set_owner(self, job_id: str, owner: str | None) -> None:
        state = self.hass.states.get(self.entities[job_id])
        self.hass.states.async_set(state.entity_id, state.state, {**state.attributes, "owner": owner})

    async def _update(self, call: ServiceCall) -> None:
        self.calls.append(dict(call.data))
        self.set_owner(call.data["job"], call.data.get("owner"))


@pytest.fixture
async def fake_jobs(hass: HomeAssistant) -> FakeJobs:
    jobs = FakeJobs(hass)
    jobs.add("oven", "Clean the oven", owner=SAM)
    jobs.add("hood", "Clean the rangehood")
    jobs.add("mow", "Mow lawn", owner=SAM, room="Outside")
    return jobs


async def _card(client, **fields) -> dict:
    msg = await _ws(client, type=f"{DOMAIN}/cards/create", **fields)
    assert msg["success"], msg
    return msg["result"]["card"]


async def test_link_to_a_dealt_card_hands_jobs_over(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Kitchen deep clean", owner=ALEX)
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["oven", "hood"])
    assert msg["success"], msg
    assert msg["result"]["card"]["linked_jobs"] == ["oven", "hood"]
    await hass.async_block_till_done()
    assert fake_jobs.owner("oven") == ALEX
    assert fake_jobs.owner("hood") == ALEX


async def test_unassigned_card_leaves_owners_alone(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Garden and lawn")
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["mow"])
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert fake_jobs.owner("mow") == SAM
    assert fake_jobs.calls == []


async def test_moving_a_card_moves_its_jobs(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Garden and lawn")
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["mow"])
    msg = await _ws(client, type=f"{DOMAIN}/cards/move", card_id=card["id"], owner=ALEX)
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert fake_jobs.owner("mow") == ALEX

    # Back to the deck: the job keeps its last owner.
    await _ws(client, type=f"{DOMAIN}/cards/move", card_id=card["id"], owner=None)
    await hass.async_block_till_done()
    assert fake_jobs.owner("mow") == ALEX


async def test_owner_changed_in_jobs_is_put_back(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Kitchen deep clean", owner=ALEX)
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["oven"])
    await hass.async_block_till_done()
    fake_jobs.set_owner("oven", SAM)
    await hass.async_block_till_done()
    assert fake_jobs.owner("oven") == ALEX


async def test_a_job_can_only_be_on_one_card(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    first = await _card(client, title="Kitchen deep clean")
    second = await _card(client, title="Other")
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=first["id"], job_ids=["oven"])
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=second["id"], job_ids=["oven"])
    assert msg["error"]["code"] == "job_taken"
    assert "Kitchen deep clean" in msg["error"]["message"]

    # Unlinking frees it.
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=first["id"], job_ids=[])
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=second["id"], job_ids=["oven"])
    assert msg["success"], msg


async def test_unknown_jobs_and_no_jobs_integration(
    hass: HomeAssistant, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Laundry")
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["x"])
    assert msg["error"]["code"] == "jobs_unavailable"

    jobs = FakeJobs(hass)
    jobs.add("wash", "Laundry")
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["nope"])
    assert msg["error"]["code"] == "unknown_job"
    msg = await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id="nope", job_ids=["wash"])
    assert msg["error"]["code"] == "not_found"


async def test_duplicate_doesnt_copy_links(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Kitchen deep clean")
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["oven"])
    msg = await _ws(client, type=f"{DOMAIN}/cards/duplicate", card_id=card["id"])
    assert msg["result"]["card"]["linked_jobs"] == []


async def test_startup_puts_owners_right(
    hass: HomeAssistant, fake_jobs: FakeJobs, setup_entry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    card = await _card(client, title="Kitchen deep clean", owner=ALEX)
    await _ws(client, type=f"{DOMAIN}/cards/link_jobs", card_id=card["id"], job_ids=["oven"])
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    fake_jobs.set_owner("oven", SAM)  # changed while Fair Play was off
    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert fake_jobs.owner("oven") == ALEX
