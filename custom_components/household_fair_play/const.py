"""Constants for Household Fair Play."""

from __future__ import annotations

DOMAIN = "household_fair_play"
VERSION = "0.3.0"

STORAGE_KEY = DOMAIN
STORAGE_VERSION = 1
SAVE_DELAY = 1

CONF_PEOPLE = "people"
CONF_SHOW_IN_SIDEBAR = "show_in_sidebar"

# A card is either a regular job (daily or weekly) or a project.
CARD_TYPES = ("regular", "project")
DEFAULT_CARD_TYPE = "regular"

# The three parts of owning a job, in Fair Play terms: conceiving (noticing),
# planning and executing (doing). Each is a short list of steps.
SECTIONS = ("noticing", "planning", "doing")

# Each person's own sense of how heavy a card would be to hold.
RATINGS = ("light", "medium", "heavy")

MAX_TITLE_LENGTH = 120
MAX_STEP_LENGTH = 200
MAX_STEPS = 40
MAX_LINE_LENGTH = 300
MAX_NOTES_LENGTH = 4000

URL_BASE = "/household_fair_play_static"
CARD_FILENAME = "fair-play-card.js"
PANEL_URL_PATH = "fair-play"
PANEL_TITLE = "Fair Play"
PANEL_ICON = "mdi:cards-outline"
PANEL_ELEMENT = "fair-play-panel"
