"""Config flow for Household Fair Play: pick the people who hold cards."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.selector import (
    BooleanSelector,
    EntitySelector,
    EntitySelectorConfig,
)

from .const import CONF_PEOPLE, CONF_SHOW_IN_SIDEBAR, DOMAIN, PANEL_TITLE


def _schema(people: list[str], show_in_sidebar: bool) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(CONF_PEOPLE, default=people): EntitySelector(
                EntitySelectorConfig(domain="person", multiple=True)
            ),
            vol.Optional(
                CONF_SHOW_IN_SIDEBAR, default=show_in_sidebar
            ): BooleanSelector(),
        }
    )


def _validate(user_input: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    people = list(dict.fromkeys(user_input.get(CONF_PEOPLE) or []))
    if not people:
        return {}, {CONF_PEOPLE: "no_people"}
    return {
        CONF_PEOPLE: people,
        CONF_SHOW_IN_SIDEBAR: bool(user_input.get(CONF_SHOW_IN_SIDEBAR, True)),
    }, {}


class FairPlayConfigFlow(ConfigFlow, domain=DOMAIN):
    """Set up Fair Play once, with the people who share the cards."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask which people hold cards."""
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        errors: dict[str, str] = {}
        if user_input is not None:
            options, errors = _validate(user_input)
            if not errors:
                return self.async_create_entry(
                    title=PANEL_TITLE, data={}, options=options
                )
        return self.async_show_form(
            step_id="user", data_schema=_schema([], True), errors=errors
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: Any) -> OptionsFlow:
        """Let people be changed later."""
        return FairPlayOptionsFlow()


class FairPlayOptionsFlow(OptionsFlow):
    """Change who holds cards, or hide the sidebar panel."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Show the same form as setup, filled in."""
        errors: dict[str, str] = {}
        if user_input is not None:
            options, errors = _validate(user_input)
            if not errors:
                return self.async_create_entry(data=options)
        current = self.config_entry.options
        return self.async_show_form(
            step_id="init",
            data_schema=_schema(
                list(current.get(CONF_PEOPLE, [])),
                bool(current.get(CONF_SHOW_IN_SIDEBAR, True)),
            ),
            errors=errors,
        )
