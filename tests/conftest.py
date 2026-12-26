"""Shared fixtures. Names here are made up."""

from __future__ import annotations

import pytest

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component

from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.household_fair_play.const import (
    CONF_PEOPLE,
    CONF_SHOW_IN_SIDEBAR,
    DOMAIN,
)

ALEX = "person.alex"
SAM = "person.sam"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Let Home Assistant load the integration from custom_components."""
    yield


@pytest.fixture
async def setup_entry(hass: HomeAssistant) -> MockConfigEntry:
    """Set up Fair Play with two made-up people."""
    hass.states.async_set(ALEX, "home", {"friendly_name": "Alex"})
    hass.states.async_set(SAM, "home", {"friendly_name": "Sam"})
    assert await async_setup_component(hass, "websocket_api", {})
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Fair Play",
        data={},
        options={CONF_PEOPLE: [ALEX, SAM], CONF_SHOW_IN_SIDEBAR: True},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry
