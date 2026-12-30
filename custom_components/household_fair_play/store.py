"""Card storage for Household Fair Play.

Cards live in Home Assistant's own storage (``.storage/household_fair_play``),
so they are backed up with the rest of Home Assistant.

Each card is one job, owned whole by one person (or sitting in the unassigned
deck). A card holds three short lists of steps, one for each part of owning a
job: noticing, planning and doing.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
import copy
from typing import Any
import uuid

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import (
    CARD_TYPES,
    DEFAULT_CARD_TYPE,
    MAX_LINE_LENGTH,
    MAX_NOTES_LENGTH,
    MAX_STEP_LENGTH,
    MAX_STEPS,
    MAX_TITLE_LENGTH,
    RATINGS,
    SAVE_DELAY,
    SECTIONS,
    STORAGE_KEY,
    STORAGE_VERSION,
)

# Fields a caller may set when creating or updating a card.
EDITABLE_FIELDS = ("title", "card_type", *SECTIONS, "minimum_standard", "notes")


class CardNotFound(KeyError):
    """Raised when a card id is not in the store."""


class JobTaken(ValueError):
    """Raised when a job is already linked to another card."""

    def __init__(self, job_id: str, card: dict[str, Any]) -> None:
        """Name the job and the card that holds it."""
        super().__init__(job_id)
        self.job_id = job_id
        self.card = card


def _clean_text(value: Any, limit: int) -> str:
    if value is None:
        return ""
    return str(value).strip()[:limit]


def _clean_steps(value: Any) -> list[str]:
    """Return a tidy list of steps: stripped, no blanks, capped."""
    if value is None:
        return []
    if isinstance(value, str):
        value = value.splitlines()
    steps: list[str] = []
    for item in value:
        text = _clean_text(item, MAX_STEP_LENGTH)
        if text:
            steps.append(text)
    return steps[:MAX_STEPS]


def _clean_field(field: str, value: Any) -> Any:
    if field == "title":
        return _clean_text(value, MAX_TITLE_LENGTH)
    if field == "card_type":
        return value if value in CARD_TYPES else DEFAULT_CARD_TYPE
    if field in SECTIONS:
        return _clean_steps(value)
    if field == "minimum_standard":
        return _clean_text(value, MAX_LINE_LENGTH)
    if field == "notes":
        return _clean_text(value, MAX_NOTES_LENGTH)
    raise ValueError(f"Unknown card field: {field}")


def normalise_card(raw: dict[str, Any]) -> dict[str, Any]:
    """Return a complete, clean card from stored or partial data."""
    now = dt_util.utcnow().isoformat()
    card: dict[str, Any] = {
        "id": str(raw.get("id") or uuid.uuid4().hex),
        "owner": raw.get("owner") or None,
        "position": int(raw.get("position") or 0),
    }
    for field in EDITABLE_FIELDS:
        card[field] = _clean_field(field, raw.get(field))
    # Ids of the jobs (from the Jobs integration) that this card holds.
    linked = raw.get("linked_jobs")
    card["linked_jobs"] = (
        list(dict.fromkeys(str(job) for job in linked if job))
        if isinstance(linked, list)
        else []
    )
    # Each person's private rating of how heavy the card is, keyed by person.
    ratings = raw.get("ratings")
    card["ratings"] = (
        {
            str(person): rating
            for person, rating in ratings.items()
            if rating in RATINGS
        }
        if isinstance(ratings, dict)
        else {}
    )
    card["created_at"] = raw.get("created_at") or now
    card["updated_at"] = raw.get("updated_at") or now
    return card


class FairPlayStore:
    """Holds the cards in memory and saves them to Home Assistant storage."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Set up an empty store."""
        self.hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self._cards: dict[str, dict[str, Any]] = {}
        self.reveal_ratings = False
        self._listeners: list[Callable[[], None]] = []

    # ----- loading and saving -------------------------------------------

    async def async_load(self) -> None:
        """Load cards from storage."""
        data = await self._store.async_load() or {}
        self.reveal_ratings = bool(data.get("reveal_ratings", False))
        self._cards = {}
        for raw in data.get("cards", []):
            if isinstance(raw, dict):
                card = normalise_card(raw)
                self._cards[card["id"]] = card
        for owner in {card["owner"] for card in self._cards.values()}:
            self._renumber(owner)

    def _data_to_save(self) -> dict[str, Any]:
        return {"reveal_ratings": self.reveal_ratings, "cards": self.cards()}

    async def async_save_now(self) -> None:
        """Write any pending changes straight away."""
        await self._store.async_save(self._data_to_save())

    @callback
    def _changed(self) -> None:
        self._store.async_delay_save(self._data_to_save, SAVE_DELAY)
        for listener in list(self._listeners):
            listener()

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` after every change. Returns a remover."""
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    # ----- reading -------------------------------------------------------

    def cards(self) -> list[dict[str, Any]]:
        """Return copies of all cards, grouped by owner then position."""
        ordered = sorted(
            self._cards.values(),
            key=lambda card: (card["owner"] or "", card["position"]),
        )
        return [copy.deepcopy(card) for card in ordered]

    def get(self, card_id: str) -> dict[str, Any]:
        """Return a copy of one card."""
        return copy.deepcopy(self._get(card_id))

    def _get(self, card_id: str) -> dict[str, Any]:
        try:
            return self._cards[card_id]
        except KeyError as err:
            raise CardNotFound(card_id) from err

    def _column(self, owner: str | None) -> list[dict[str, Any]]:
        return sorted(
            (card for card in self._cards.values() if card["owner"] == owner),
            key=lambda card: card["position"],
        )

    def _renumber(self, owner: str | None) -> None:
        for index, card in enumerate(self._column(owner)):
            card["position"] = index

    # ----- changing ------------------------------------------------------

    @callback
    def async_create(
        self,
        fields: dict[str, Any] | None = None,
        owner: str | None = None,
        after: str | None = None,
    ) -> dict[str, Any]:
        """Add a card at the end of ``owner``'s column, or just after ``after``."""
        fields = {k: v for k, v in (fields or {}).items() if k in EDITABLE_FIELDS}
        card = normalise_card({**fields, "owner": owner})
        card["id"] = uuid.uuid4().hex
        column = self._column(owner)
        index = len(column)
        if after is not None:
            for i, other in enumerate(column):
                if other["id"] == after:
                    index = i + 1
                    break
        column.insert(index, card)
        self._cards[card["id"]] = card
        for i, other in enumerate(column):
            other["position"] = i
        self._changed()
        return copy.deepcopy(card)

    @callback
    def async_update(self, card_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        """Change some fields of a card."""
        card = self._get(card_id)
        changed = False
        for field, value in changes.items():
            if field not in EDITABLE_FIELDS:
                continue
            clean = _clean_field(field, value)
            if card[field] != clean:
                card[field] = clean
                changed = True
        if changed:
            card["updated_at"] = dt_util.utcnow().isoformat()
            self._changed()
        return copy.deepcopy(card)

    @callback
    def async_move(
        self, card_id: str, owner: str | None, index: int | None = None
    ) -> dict[str, Any]:
        """Move a card to ``owner``'s column at ``index`` (end if None)."""
        card = self._get(card_id)
        old_owner = card["owner"]
        column = [c for c in self._column(owner) if c["id"] != card_id]
        if index is None or index > len(column):
            index = len(column)
        index = max(index, 0)
        column.insert(index, card)
        card["owner"] = owner
        for i, other in enumerate(column):
            other["position"] = i
        if old_owner != owner:
            self._renumber(old_owner)
        card["updated_at"] = dt_util.utcnow().isoformat()
        self._changed()
        return copy.deepcopy(card)

    @callback
    def async_duplicate(self, card_id: str) -> dict[str, Any]:
        """Copy a card into the same column, just after the original."""
        original = self._get(card_id)
        fields = {field: copy.deepcopy(original[field]) for field in EDITABLE_FIELDS}
        title = fields["title"] or "Untitled"
        fields["title"] = f"{title} (copy)"[:MAX_TITLE_LENGTH]
        return self.async_create(fields, owner=original["owner"], after=card_id)

    @callback
    def async_delete(self, card_id: str) -> None:
        """Remove a card."""
        card = self._get(card_id)
        del self._cards[card_id]
        self._renumber(card["owner"])
        self._changed()

    @callback
    def async_rate(self, card_id: str, person: str, rating: str | None) -> dict[str, Any]:
        """Set or clear ``person``'s own rating of a card."""
        card = self._get(card_id)
        if rating is not None and rating not in RATINGS:
            raise ValueError(f"Unknown rating: {rating}")
        current = card["ratings"].get(person)
        if current != rating:
            if rating is None:
                card["ratings"].pop(person, None)
            else:
                card["ratings"][person] = rating
            self._changed()
        return copy.deepcopy(card)

    def card_for_job(self, job_id: str) -> dict[str, Any] | None:
        """Return the card a job is linked to, if any."""
        for card in self._cards.values():
            if job_id in card["linked_jobs"]:
                return card
        return None

    def linked_job_ids(self) -> dict[str, str]:
        """Map every linked job id to its card's id."""
        return {
            job_id: card["id"]
            for card in self._cards.values()
            for job_id in card["linked_jobs"]
        }

    @callback
    def async_link_jobs(self, card_id: str, job_ids: list[str]) -> dict[str, Any]:
        """Set the jobs a card holds. A job can only be on one card."""
        card = self._get(card_id)
        wanted = list(dict.fromkeys(str(job) for job in job_ids if job))
        for job_id in wanted:
            other = self.card_for_job(job_id)
            if other is not None and other["id"] != card_id:
                raise JobTaken(job_id, copy.deepcopy(other))
        if card["linked_jobs"] != wanted:
            card["linked_jobs"] = wanted
            card["updated_at"] = dt_util.utcnow().isoformat()
            self._changed()
        return copy.deepcopy(card)

    @callback
    def async_set_reveal(self, reveal: bool) -> None:
        """Show or hide everyone's ratings on the board."""
        if self.reveal_ratings != reveal:
            self.reveal_ratings = reveal
            self._changed()

    @callback
    def async_unassign_missing(self, people: Iterable[str]) -> int:
        """Move cards whose owner is no longer set up to the unassigned deck.

        Returns how many cards moved.
        """
        people = set(people)
        orphans = [
            card
            for card in self._column_order()
            if card["owner"] is not None and card["owner"] not in people
        ]
        if not orphans:
            return 0
        start = len(self._column(None))
        for offset, card in enumerate(orphans):
            card["owner"] = None
            card["position"] = start + offset
        self._changed()
        return len(orphans)

    def _column_order(self) -> list[dict[str, Any]]:
        return sorted(
            self._cards.values(),
            key=lambda card: (card["owner"] or "", card["position"]),
        )
