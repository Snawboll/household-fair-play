"""The link to the Jobs integration (household_management).

Fair Play only stores job ids on its cards. Everything about a job is read
from the Jobs integration's documented API (version 1): its job sensors,
found in the entity registry by platform, and its ``update_job`` action.
The Jobs integration knows nothing about Fair Play.

The holder of a card owns every job linked to it. When a card is dealt to a
person, or a job is linked to a dealt card, or someone changes a linked job's
owner in Jobs, Fair Play sets the job's owner back to the card's holder. A
card in the unassigned deck leaves its jobs' owners alone.
"""

from __future__ import annotations

from collections.abc import Iterable
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

if TYPE_CHECKING:
    from . import FairPlayRuntime

_LOGGER = logging.getLogger(__name__)

JOBS_DOMAIN = "household_management"
UPDATE_JOB = "update_job"


def _is_job_sensor(entry: er.RegistryEntry) -> bool:
    unique_id = entry.unique_id or ""
    return (
        entry.platform == JOBS_DOMAIN
        and entry.domain == "sensor"
        and "_job_" in unique_id
        and unique_id.endswith("_status")
    )


@callback
def async_jobs(hass: HomeAssistant) -> dict[str, dict[str, Any]]:
    """Return every job the Jobs integration has, by job id."""
    registry = er.async_get(hass)
    jobs: dict[str, dict[str, Any]] = {}
    for entry in registry.entities.values():
        if not _is_job_sensor(entry):
            continue
        state = hass.states.get(entry.entity_id)
        if state is None:
            continue
        job_id = state.attributes.get("job_id")
        if not job_id:
            continue
        jobs[str(job_id)] = {
            "job_id": str(job_id),
            "entity_id": entry.entity_id,
            "name": state.name,
            "owner": state.attributes.get("owner"),
        }
    return jobs


def jobs_available(hass: HomeAssistant) -> bool:
    """True when the Jobs integration and its update action are there."""
    return hass.services.has_service(JOBS_DOMAIN, UPDATE_JOB)


async def async_push_owner(
    hass: HomeAssistant, owner: str | None, job_ids: Iterable[str]
) -> list[str]:
    """Make ``owner`` the owner of each job that has someone else.

    Nothing happens for a card in the unassigned deck (owner None). Returns
    the ids of the jobs that were changed.
    """
    if owner is None or not jobs_available(hass):
        return []
    jobs = async_jobs(hass)
    changed: list[str] = []
    for job_id in job_ids:
        job = jobs.get(job_id)
        if job is None or job["owner"] == owner:
            continue
        try:
            await hass.services.async_call(
                JOBS_DOMAIN,
                UPDATE_JOB,
                {"job": job_id, "owner": owner},
                blocking=True,
            )
        except Exception:  # noqa: BLE001 - one bad job mustn't stop the rest
            _LOGGER.warning("Couldn't set the owner of job %s to %s", job_id, owner)
            continue
        changed.append(job_id)
    return changed


async def async_reconcile(hass: HomeAssistant, runtime: FairPlayRuntime) -> None:
    """Set every linked job's owner to its card's holder."""
    for card in runtime.store.cards():
        if card["owner"] and card["linked_jobs"]:
            await async_push_owner(hass, card["owner"], card["linked_jobs"])


@callback
def async_watch_owners(hass: HomeAssistant, runtime: FairPlayRuntime) -> CALLBACK_TYPE:
    """Put a linked job's owner back when it's changed in Jobs."""

    @callback
    def on_change(event: Event) -> None:
        new_state = event.data.get("new_state")
        if new_state is None:
            return
        job_id = new_state.attributes.get("job_id")
        if not job_id or not event.data.get("entity_id", "").startswith("sensor."):
            return
        card = runtime.store.card_for_job(str(job_id))
        if card is None or not card["owner"]:
            return
        if new_state.attributes.get("owner") == card["owner"]:
            return
        hass.async_create_task(
            async_push_owner(hass, card["owner"], [str(job_id)]),
            "household_fair_play_owner",
        )

    return hass.bus.async_listen(EVENT_STATE_CHANGED, on_change)
