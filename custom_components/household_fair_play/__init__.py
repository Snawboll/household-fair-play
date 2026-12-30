"""Household Fair Play: share household jobs as Fair Play cards.

Each card is one job, owned whole by one person: noticing it needs doing,
planning it, and doing it. The board shows one column per person plus an
unassigned deck. Cards are stored in Home Assistant and edited through the
``fair-play-card`` dashboard card or the Fair Play sidebar panel.
"""

from __future__ import annotations

from collections.abc import Callable
import logging
from pathlib import Path
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
import homeassistant.helpers.config_validation as cv
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import ConfigType

from . import jobs, websocket_api
from .const import (
    CARD_FILENAME,
    CONF_PEOPLE,
    CONF_SHOW_IN_SIDEBAR,
    DOMAIN,
    PANEL_ELEMENT,
    PANEL_ICON,
    PANEL_TITLE,
    PANEL_URL_PATH,
    URL_BASE,
    VERSION,
)
from .store import FairPlayStore

_LOGGER = logging.getLogger(__name__)

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

CARD_URL = f"{URL_BASE}/{CARD_FILENAME}?v={VERSION}"
_STATIC_REGISTERED = f"{DOMAIN}_static_registered"


class FairPlayRuntime:
    """What a running Fair Play entry holds: its cards and its people."""

    def __init__(self, store: FairPlayStore, people: list[str]) -> None:
        """Wrap the store and the people set up in the entry."""
        self.store = store
        self.people = list(people)
        self._listeners: list[Callable[[], None]] = []
        self._remove_store_listener = store.async_add_listener(self.async_notify)

    @callback
    def async_notify(self) -> None:
        """Tell every subscriber that something changed."""
        for listener in list(self._listeners):
            listener()

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` after any change to cards or people."""
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    @callback
    def async_close(self) -> None:
        """Stop listening to the store."""
        self._remove_store_listener()


def _people(entry: ConfigEntry) -> list[str]:
    return list(entry.options.get(CONF_PEOPLE, entry.data.get(CONF_PEOPLE, [])))


def _show_in_sidebar(entry: ConfigEntry) -> bool:
    return bool(entry.options.get(CONF_SHOW_IN_SIDEBAR, True))


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the websocket API once."""
    websocket_api.async_register(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Load the cards and show the board."""
    store = FairPlayStore(hass)
    await store.async_load()
    people = _people(entry)
    moved = store.async_unassign_missing(people)
    if moved:
        _LOGGER.info("Moved %s card(s) of removed people to the unassigned deck", moved)
    hass.data[DOMAIN] = FairPlayRuntime(store, people)

    runtime = hass.data[DOMAIN]

    await _async_register_frontend(hass)
    _async_update_panel(hass, _show_in_sidebar(entry))

    # Once everything has loaded, make linked jobs' owners match their cards,
    # then keep them that way.
    async def _start_jobs_link(_hass: HomeAssistant) -> None:
        if hass.data.get(DOMAIN) is not runtime:
            return
        await jobs.async_reconcile(hass, runtime)
        entry.async_on_unload(jobs.async_watch_owners(hass, runtime))

    entry.async_on_unload(async_at_started(hass, _start_jobs_link))

    entry.async_on_unload(entry.add_update_listener(_async_options_updated))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Save the cards and take the board down."""
    runtime: FairPlayRuntime | None = hass.data.pop(DOMAIN, None)
    if runtime is not None:
        await runtime.store.async_save_now()
        runtime.async_close()
    _async_update_panel(hass, False)
    if "frontend" in hass.config.components:
        from homeassistant.components import frontend  # noqa: PLC0415

        frontend.remove_extra_js_url(hass, CARD_URL)
    return True


async def _async_options_updated(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Apply new people or sidebar settings without a reload."""
    runtime: FairPlayRuntime | None = hass.data.get(DOMAIN)
    if runtime is None:
        return
    runtime.people = _people(entry)
    runtime.store.async_unassign_missing(runtime.people)
    _async_update_panel(hass, _show_in_sidebar(entry))
    runtime.async_notify()


async def _async_register_frontend(hass: HomeAssistant) -> None:
    """Serve the card's JavaScript and load it on every dashboard."""
    if hass.http is not None and not hass.data.get(_STATIC_REGISTERED):
        from homeassistant.components.http import StaticPathConfig  # noqa: PLC0415

        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(
                    URL_BASE, str(Path(__file__).parent / "frontend"), False
                )
            ]
        )
        hass.data[_STATIC_REGISTERED] = True

    if "frontend" in hass.config.components:
        from homeassistant.components import frontend  # noqa: PLC0415

        frontend.add_extra_js_url(hass, CARD_URL)


@callback
def _async_update_panel(hass: HomeAssistant, show: bool) -> None:
    """Add or remove the Fair Play sidebar panel."""
    if "frontend" not in hass.config.components:
        return
    from homeassistant.components import frontend  # noqa: PLC0415

    registered = PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {})
    if show and not registered:
        frontend.async_register_built_in_panel(
            hass,
            component_name="custom",
            sidebar_title=PANEL_TITLE,
            sidebar_icon=PANEL_ICON,
            frontend_url_path=PANEL_URL_PATH,
            config={
                "_panel_custom": {
                    "name": PANEL_ELEMENT,
                    "module_url": CARD_URL,
                    "embed_iframe": False,
                    "trust_external": False,
                }
            },
            require_admin=False,
        )
    elif not show and registered:
        frontend.async_remove_panel(hass, PANEL_URL_PATH)
