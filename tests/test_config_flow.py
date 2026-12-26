"""Tests for setting up Fair Play."""

from __future__ import annotations

from homeassistant import config_entries
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType

from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.household_fair_play.const import (
    CONF_PEOPLE,
    CONF_SHOW_IN_SIDEBAR,
    DOMAIN,
)

from .conftest import ALEX, SAM


async def test_user_flow(hass: HomeAssistant) -> None:
    hass.states.async_set(ALEX, "home")
    hass.states.async_set(SAM, "home")
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PEOPLE: []}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {CONF_PEOPLE: "no_people"}

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PEOPLE: [ALEX, SAM, ALEX], CONF_SHOW_IN_SIDEBAR: False}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["options"] == {CONF_PEOPLE: [ALEX, SAM], CONF_SHOW_IN_SIDEBAR: False}
    await hass.async_block_till_done()


async def test_only_one_entry(hass: HomeAssistant) -> None:
    MockConfigEntry(domain=DOMAIN, options={CONF_PEOPLE: [ALEX]}).add_to_hass(hass)
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "single_instance_allowed"


async def test_options_flow_changes_people(hass: HomeAssistant, setup_entry) -> None:
    runtime = hass.data[DOMAIN]
    card = runtime.store.async_create({"title": "Sam's card"}, owner=SAM)

    result = await hass.config_entries.options.async_init(setup_entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_PEOPLE: [ALEX], CONF_SHOW_IN_SIDEBAR: True}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()

    # Applied in place, without a reload.
    assert hass.data[DOMAIN] is runtime
    assert runtime.people == [ALEX]
    assert runtime.store.get(card["id"])["owner"] is None
