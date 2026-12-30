/*
 * Fair Play card for Home Assistant.
 *
 * Shows one column of cards per person plus an unassigned deck. Cards can be
 * dragged between columns (mouse anywhere on the card, touch on the grip),
 * moved with the card's menu, edited in a sheet that saves as you type, and
 * created or duplicated in one tap. Every open board updates live.
 *
 * Provides:
 *   <fair-play-card>   the dashboard card (type: custom:fair-play-card)
 *   <fair-play-panel>  the Fair Play sidebar page
 */

const DOMAIN = "household_fair_play";
const VERSION = "0.4.0";

export const UNASSIGNED = "__unassigned__";

export const SECTIONS = [
  { key: "noticing", label: "Noticing", hint: "How you know it needs doing, one per line" },
  { key: "planning", label: "Planning", hint: "What to sort out before doing it, one per line" },
  { key: "doing", label: "Doing", hint: "The steps to get it done, one per line" },
];

export const CARD_TYPES = [
  { key: "regular", label: "Daily or weekly" },
  { key: "project", label: "Project" },
];

export const RATINGS = [
  { key: "light", label: "Light" },
  { key: "medium", label: "Medium" },
  { key: "heavy", label: "Heavy" },
];

/* ------------------------------------------------------------------ */
/* Pure helpers (tested in tests/js)                                   */
/* ------------------------------------------------------------------ */

/** Group cards into one column per person, plus the unassigned deck. */
export function buildColumns(people, cards, { showUnassigned = true } = {}) {
  const known = new Set(people);
  const columns = people.map((person) => ({ key: person, owner: person, cards: [] }));
  const byOwner = new Map(columns.map((column) => [column.owner, column]));
  const unassigned = { key: UNASSIGNED, owner: null, cards: [] };
  for (const card of cards) {
    const column = card.owner && known.has(card.owner) ? byOwner.get(card.owner) : unassigned;
    column.cards.push(card);
  }
  for (const column of [...columns, unassigned]) {
    column.cards.sort((a, b) => a.position - b.position);
  }
  if (showUnassigned) columns.push(unassigned);
  return columns;
}

/** Move a card locally, the same way the server does, so the board doesn't flicker. */
export function applyMove(cards, people, cardId, owner, index) {
  const known = new Set(people);
  const columnOf = (card) => (card.owner && known.has(card.owner) ? card.owner : null);
  const moving = cards.find((card) => card.id === cardId);
  if (!moving) return cards;
  const fromOwner = columnOf(moving);
  const next = cards.map((card) => ({ ...card }));
  const target = next
    .filter((card) => columnOf(card) === owner && card.id !== cardId)
    .sort((a, b) => a.position - b.position);
  const moved = next.find((card) => card.id === cardId);
  moved.owner = owner;
  const at = index == null ? target.length : Math.max(0, Math.min(index, target.length));
  target.splice(at, 0, moved);
  target.forEach((card, i) => {
    card.position = i;
  });
  if (fromOwner !== owner) {
    next
      .filter((card) => columnOf(card) === fromOwner)
      .sort((a, b) => a.position - b.position)
      .forEach((card, i) => {
        card.position = i;
      });
  }
  return next;
}

/** Where a dragged card lands among cards whose middles are at ``midpoints``. */
export function dropIndex(midpoints, y) {
  let index = 0;
  for (const mid of midpoints) {
    if (y < mid) return index;
    index += 1;
  }
  return index;
}

export function stepsToText(steps) {
  return (steps || []).join("\n");
}

export function textToSteps(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function stepCounts(card) {
  return SECTIONS.map((section) => ({
    key: section.key,
    label: section.label,
    count: (card[section.key] || []).length,
  }));
}

export function personName(hass, entityId) {
  if (!entityId) return "Unassigned";
  const state = hass && hass.states ? hass.states[entityId] : undefined;
  const name = state && state.attributes ? state.attributes.friendly_name : undefined;
  if (name) return name;
  const objectId = entityId.split(".").pop() || entityId;
  return objectId.charAt(0).toUpperCase() + objectId.slice(1).replace(/_/g, " ");
}

export function initials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

export function ratingLabel(rating) {
  const found = RATINGS.find((r) => r.key === rating);
  return found ? found.label : "Not rated";
}

/** True when two or more people rated a card and didn't all agree. */
export function ratingsDiffer(card, people) {
  const ratings = card.ratings || {};
  const given = people.map((person) => ratings[person]).filter(Boolean);
  return given.length > 1 && new Set(given).size > 1;
}

/* ----- Jobs integration (household_management), its documented API v1 ----- */

const JOBS_PLATFORM = "household_management";

/**
 * Every job the Jobs integration has, read from its job sensors. They're found
 * by platform in the entity registry, never by entity id.
 */
export function jobEntityIds(hass) {
  if (!hass || !hass.states) return [];
  const entities = hass.entities;
  return entities
    ? Object.keys(entities).filter(
        (id) => id.startsWith("sensor.") && entities[id] && entities[id].platform === JOBS_PLATFORM,
      )
    : Object.keys(hass.states).filter((id) => id.startsWith("sensor."));
}

export function jobsFromHass(hass, ids = jobEntityIds(hass)) {
  if (!hass || !hass.states) return [];
  const jobs = [];
  for (const entityId of ids) {
    const state = hass.states[entityId];
    const attrs = (state && state.attributes) || {};
    if (!attrs.job_id || !("kind" in attrs)) continue;
    jobs.push({
      job_id: String(attrs.job_id),
      entity_id: entityId,
      name: attrs.friendly_name || entityId,
      room: attrs.room || "",
      owner: attrs.owner || null,
      overdue: !!attrs.overdue,
      state: state.state,
      kind: attrs.kind,
    });
  }
  jobs.sort((a, b) => (a.room || "~").localeCompare(b.room || "~") || a.name.localeCompare(b.name));
  return jobs;
}

/** Which card each linked job is on: job id to card. */
export function jobCardMap(cards) {
  const map = new Map();
  for (const card of cards) {
    for (const jobId of card.linked_jobs || []) map.set(jobId, card);
  }
  return map;
}

/** Jobs on no card. */
export function unlinkedJobs(jobs, cards) {
  const linked = jobCardMap(cards);
  return jobs.filter((job) => !linked.has(job.job_id));
}

/** Group jobs by room, rooms in order, jobs with no room last. */
export function groupByRoom(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    const room = job.room || "No room";
    if (!groups.has(room)) groups.set(room, []);
    groups.get(room).push(job);
  }
  return [...groups.entries()].map(([room, items]) => ({ room, jobs: items }));
}

/** Jobs whose name or room has every word typed. */
export function filterJobs(jobs, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return jobs;
  return jobs.filter((job) => {
    const text = `${job.name} ${job.room}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Open a job's details: the Jobs tab's own sheet when its card API v1 is
 * there, otherwise Home Assistant's details for the job's sensor.
 */
export async function openJob(hass, job, from) {
  const tile = typeof customElements !== "undefined" ? customElements.get("household-job-tile") : undefined;
  const ok = tile && Math.floor(Number(tile.apiVersion)) === 1 && typeof tile.openJob === "function";
  if (ok) {
    try {
      if (await tile.openJob(hass, job.job_id)) return;
    } catch (err) {
      // fall through to the entity's details
    }
  }
  if (from && job.entity_id) {
    from.dispatchEvent(
      new CustomEvent("hass-more-info", { detail: { entityId: job.entity_id }, bubbles: true, composed: true }),
    );
  }
}

/** An empty card for the new card form. */
export function blankCard(owner) {
  return {
    id: null,
    owner: owner || null,
    title: "",
    card_type: "regular",
    noticing: [],
    planning: [],
    doing: [],
    minimum_standard: "",
    notes: "",
    ratings: {},
    linked_jobs: [],
  };
}

/** A filled-in form for copying a card: same job, no ratings, "(copy)" on the name. */
export function draftCopy(card) {
  return {
    ...blankCard(card.owner),
    title: `${card.title || "Untitled"} (copy)`.slice(0, 120),
    card_type: card.card_type || "regular",
    noticing: [...(card.noticing || [])],
    planning: [...(card.planning || [])],
    doing: [...(card.doing || [])],
    minimum_standard: card.minimum_standard || "",
    notes: card.notes || "",
  };
}

export function typeLabel(cardType) {
  const found = CARD_TYPES.find((type) => type.key === cardType);
  return found ? found.label : CARD_TYPES[0].label;
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style") el.setAttribute("style", value);
    else if (key === "value") el.value = value;
    else if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2), value);
    } else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

function icon(name) {
  return h("ha-icon", { icon: name });
}

function ownerFromKey(key) {
  return key === UNASSIGNED || !key ? null : key;
}

function keyFromOwner(owner) {
  return owner || UNASSIGNED;
}

/** Walk up through shadow roots to find the element that scrolls the page. */
function findScroller(start) {
  let node = start;
  while (node) {
    if (node instanceof Element) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
        return node;
      }
    }
    node = node.parentNode || node.host;
  }
  return document.scrollingElement || document.documentElement;
}

/**
 * Give an open sheet or menu its own browser history entry, so the phone's
 * Back button closes it instead of leaving the page behind it.
 *
 * onBack runs when Back is pressed. release() takes the entry away again when
 * the sheet closes some other way, and resolves once the browser has done so.
 */
export function pushBackLayer(onBack, win = typeof window !== "undefined" ? window : undefined) {
  if (!win || !win.history || !win.history.pushState) {
    return { release: () => Promise.resolve() };
  }
  const token = `fp-${Math.random().toString(36).slice(2)}`;
  const base = win.history.state && typeof win.history.state === "object" ? win.history.state : {};
  win.history.pushState({ ...base, fairPlayLayer: token }, "");
  let active = true;
  const onPop = (ev) => {
    const state = ev.state;
    if (state && state.fairPlayLayer === token) return;
    active = false;
    win.removeEventListener("popstate", onPop);
    onBack();
  };
  win.addEventListener("popstate", onPop);
  return {
    release() {
      if (!active) return Promise.resolve();
      active = false;
      win.removeEventListener("popstate", onPop);
      const state = win.history.state;
      if (!state || state.fairPlayLayer !== token) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          win.removeEventListener("popstate", done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 400);
        win.addEventListener("popstate", done);
        win.history.back();
      });
    },
  };
}

const THEME = `
  :host {
    --fp-radius: var(--ha-card-border-radius, 12px);
    --fp-gap: 12px;
    --fp-text: var(--primary-text-color);
    --fp-muted: var(--secondary-text-color);
    --fp-line: var(--divider-color, rgba(127, 127, 127, 0.25));
    --fp-accent: var(--primary-color);
    --fp-surface: var(--card-background-color, var(--ha-card-background, #fff));
    --fp-column: var(--secondary-background-color, rgba(127, 127, 127, 0.08));
    color: var(--fp-text);
    font-family: var(--paper-font-body1_-_font-family, inherit);
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    flex: none;
    border: none;
    border-radius: 50%;
    background: none;
    color: var(--fp-muted);
    --mdc-icon-size: 20px;
  }
  .icon-btn:hover,
  .icon-btn:focus-visible {
    background: var(--fp-line);
    color: var(--fp-text);
    outline: none;
  }
`;

/* ------------------------------------------------------------------ */
/* Browser-only elements                                               */
/* ------------------------------------------------------------------ */

if (typeof HTMLElement !== "undefined" && typeof customElements !== "undefined") {
  /* ---------------- Menu ---------------- */

  class FairPlayMenu extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._onOutside = (ev) => {
        if (!ev.composedPath().includes(this)) this.close();
      };
      this._onKey = (ev) => {
        if (ev.key === "Escape") this.close();
      };
    }

    open(anchor, items) {
      const rect = anchor.getBoundingClientRect();
      const list = h(
        "div",
        { class: "menu", role: "menu" },
        items.map((item) =>
          h(
            "button",
            {
              class: `item${item.danger ? " danger" : ""}`,
              role: "menuitem",
              onclick: async () => {
                await this.close();
                item.action();
              },
            },
            icon(item.icon),
            h("span", {}, item.label),
          ),
        ),
      );
      this.shadowRoot.replaceChildren(
        h(
          "style",
          {},
          THEME +
            `
          .menu {
            position: fixed;
            z-index: 10;
            min-width: 200px;
            max-width: calc(100vw - 16px);
            padding: 6px 0;
            background: var(--fp-surface);
            border-radius: 12px;
            box-shadow: 0 4px 18px rgba(0, 0, 0, 0.25);
          }
          .item {
            display: flex;
            align-items: center;
            gap: 12px;
            width: 100%;
            padding: 10px 16px;
            border: none;
            background: none;
            text-align: left;
            --mdc-icon-size: 20px;
          }
          .item ha-icon { color: var(--fp-muted); }
          .item:hover, .item:focus-visible { background: var(--fp-line); outline: none; }
          .danger, .danger ha-icon { color: var(--error-color, #db4437); }
        `,
        ),
        list,
      );
      Object.assign(this.style, { position: "fixed", inset: "0", zIndex: "9", pointerEvents: "none" });
      list.style.pointerEvents = "auto";
      document.body.append(this);
      const width = list.offsetWidth;
      const height = list.offsetHeight;
      let left = Math.min(rect.right - width, window.innerWidth - width - 8);
      left = Math.max(8, left);
      let top = rect.bottom + 4;
      if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
      list.style.left = `${left}px`;
      list.style.top = `${top}px`;
      const first = list.querySelector("button");
      if (first) first.focus({ preventScroll: true });
      this._layer = pushBackLayer(() => this._remove());
      setTimeout(() => {
        document.addEventListener("pointerdown", this._onOutside, true);
        document.addEventListener("keydown", this._onKey, true);
      });
    }

    _remove() {
      document.removeEventListener("pointerdown", this._onOutside, true);
      document.removeEventListener("keydown", this._onKey, true);
      this.remove();
    }

    async close() {
      this._remove();
      if (this._layer) await this._layer.release();
    }
  }

  /* ---------------- Editor sheet ---------------- */

  class FairPlayEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._pending = {};
      this._timer = null;
      this._saving = 0;
      this._fields = {};
      this._onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          this.close();
        }
      };
    }

    /**
     * board: the <fair-play-card> that opened this (gives callWS, people, names)
     * card: the card to edit, or for a new card the draft to start from
     * mode: "edit" saves as you type; "create" saves nothing until Create
     * after: for a new copy, the card it goes after
     */
    open(board, card, { focusTitle = false, mode = "edit", after = null } = {}) {
      this.board = board;
      this.card = card;
      this.mode = mode;
      this._after = after;
      this._draftOwner = card.owner || null;
      this._draftType = card.card_type || "regular";
      this._draftRating = "";
      this._linked = [...(card.linked_jobs || [])];
      this._pickerOpen = false;
      this._query = "";
      this._build();
      document.body.append(this);
      document.addEventListener("keydown", this._onKey, true);
      this._layer = pushBackLayer(() => this._closedByBack());
      requestAnimationFrame(() => {
        const title = this._fields.title;
        if (focusTitle && title) {
          title.focus();
          title.select();
        }
      });
    }

    get cardId() {
      return this.card ? this.card.id : null;
    }

    _build() {
      const card = this.card;
      const field = (name, el) => {
        this._fields[name] = el;
        el.addEventListener("input", () => this._queue(name));
        return el;
      };

      const title = field(
        "title",
        h("input", {
          class: "title",
          type: "text",
          maxlength: 120,
          placeholder: "Name the job",
          value: card.title || "",
          "aria-label": "Job name",
        }),
      );

      this._typeButtons = CARD_TYPES.map((type) =>
        h(
          "button",
          {
            class: "seg",
            type: "button",
            "aria-pressed": String(card.card_type === type.key),
            onclick: () => this._setType(type.key),
          },
          type.label,
        ),
      );

      const owner = h(
        "select",
        { class: "owner", "aria-label": "Held by", onchange: () => this._move(owner.value) },
        this.board.columnChoices().map((choice) =>
          h(
            "option",
            { value: choice.key, selected: choice.key === keyFromOwner(this.board.columnOwner(card)) },
            choice.name,
          ),
        ),
      );
      this._owner = owner;

      const me = this.board.me;
      const rating = h(
        "select",
        {
          class: "rating",
          "aria-label": "My rating",
          disabled: me ? null : true,
          onchange: () => this._rate(rating.value),
        },
        h("option", { value: "", selected: !(me && card.ratings && card.ratings[me]) }, "Not rated"),
        RATINGS.map((r) =>
          h("option", { value: r.key, selected: !!(me && card.ratings && card.ratings[me] === r.key) }, r.label),
        ),
      );
      this._rating = rating;

      const sections = SECTIONS.map((section) =>
        h(
          "label",
          { class: `block section ${section.key}` },
          h("span", { class: "label" }, section.label),
          h("span", { class: "hint" }, section.hint),
          field(
            section.key,
            h("textarea", {
              rows: Math.max(2, (card[section.key] || []).length + 1),
              value: stepsToText(card[section.key]),
            }),
          ),
        ),
      );

      const linkedBlock = this._buildLinked();

      const minimum = h(
        "label",
        { class: "block" },
        h("span", { class: "label" }, "Minimum standard"),
        h("span", { class: "hint" }, "What done well enough looks like, agreed together"),
        field(
          "minimum_standard",
          h("input", { type: "text", maxlength: 300, value: card.minimum_standard || "" }),
        ),
      );

      const notes = h(
        "label",
        { class: "block" },
        h("span", { class: "label" }, "Notes"),
        field("notes", h("textarea", { rows: 3, value: card.notes || "" })),
      );

      const creating = this.mode === "create";
      this._status = h("span", { class: "status", "aria-live": "polite" }, "");
      this._deleteButton = h(
        "button",
        { class: "text-btn danger", type: "button", onclick: () => this._delete() },
        "Delete",
      );
      const footer = creating
        ? [
            h("button", { class: "text-btn cancel", type: "button", onclick: () => this.close() }, "Cancel"),
            this._status,
            h("button", { class: "done create", type: "button", onclick: () => this._create() }, "Create"),
          ]
        : [
            this._deleteButton,
            h(
              "button",
              { class: "text-btn", type: "button", onclick: () => this._duplicate() },
              icon("mdi:content-copy"),
              "Duplicate",
            ),
            this._status,
            h("button", { class: "done", type: "button", onclick: () => this.close() }, "Done"),
          ];

      const sheet = h(
        "div",
        {
          class: `sheet${creating ? " creating" : ""}`,
          role: "dialog",
          "aria-modal": "true",
          "aria-label": creating ? "New card" : "Edit card",
        },
        creating ? h("div", { class: "kicker" }, this._after ? "Copy of a card" : "New card") : null,
        h(
          "div",
          { class: "head" },
          title,
          h(
            "button",
            { class: "icon-btn", type: "button", "aria-label": "Close", onclick: () => this.close() },
            icon("mdi:close"),
          ),
        ),
        h(
          "div",
          { class: "body" },
          h(
            "div",
            { class: "row" },
            h("div", { class: "segs", role: "group", "aria-label": "Kind of job" }, this._typeButtons),
            h("label", { class: "owner-wrap" }, h("span", { class: "hint" }, "Held by"), owner),
            h(
              "label",
              { class: "owner-wrap" },
              h(
                "span",
                { class: "hint" },
                me ? "My rating, private until weights are revealed" : "Rating needs your login linked to a person on the board",
              ),
              rating,
            ),
          ),
          sections,
          linkedBlock,
          minimum,
          notes,
        ),
        h("div", { class: "foot" }, footer),
      );

      // A tap outside closes an existing card, which is already saved. It
      // doesn't throw away a new card's form: that takes Cancel or Back.
      const backdrop = h("div", {
        class: "backdrop",
        onclick: () => {
          if (!creating) this.close();
        },
      });

      this.shadowRoot.replaceChildren(h("style", {}, THEME + EDITOR_CSS), backdrop, sheet);
    }

    /* ----- Linked jobs ----- */

    _buildLinked() {
      this._chipsEl = h("div", { class: "chips" });
      this._pickerEl = h("div", { class: "picker-wrap" });
      this._linkButton = h(
        "button",
        { class: "text-btn link-btn", type: "button", onclick: () => this._togglePicker() },
        icon("mdi:link-variant-plus"),
        "Link jobs",
      );
      const jobs = this.board.jobs();
      const block = h(
        "div",
        { class: "block linked" },
        h("div", { class: "linked-head" }, h("span", { class: "label" }, "Linked jobs"), this._linkButton),
        h(
          "span",
          { class: "hint" },
          jobs.length
            ? "Whoever holds this card owns these jobs in Jobs"
            : "No jobs found. Is the Jobs integration set up?",
        ),
        this._chipsEl,
        this._pickerEl,
      );
      this._drawChips();
      return block;
    }

    _drawChips() {
      const byId = new Map(this.board.jobs().map((job) => [job.job_id, job]));
      this._chipsEl.replaceChildren(
        ...this._linked.map((id) => {
          const job = byId.get(id);
          return h(
            "span",
            { class: `job-chip${job && job.overdue ? " overdue" : ""}${job ? "" : " missing"}` },
            h(
              "button",
              {
                class: "chip-name",
                type: "button",
                title: job ? "Open in Jobs" : "This job isn't in Jobs any more",
                onclick: () => job && openJob(this.board.hass, job, this.board),
              },
              job ? job.name : "Job not found",
              job && job.overdue ? " · overdue" : "",
            ),
            h(
              "button",
              {
                class: "chip-x",
                type: "button",
                "aria-label": `Unlink ${job ? job.name : "this job"}`,
                onclick: () => this._setLinked(this._linked.filter((other) => other !== id)),
              },
              "×",
            ),
          );
        }),
      );
    }

    _togglePicker() {
      this._pickerOpen = !this._pickerOpen;
      this._linkButton.replaceChildren(
        icon(this._pickerOpen ? "mdi:chevron-up" : "mdi:link-variant-plus"),
        this._pickerOpen ? "Done linking" : "Link jobs",
      );
      if (!this._pickerOpen) {
        this._pickerEl.replaceChildren();
        return;
      }
      const search = h("input", {
        type: "search",
        class: "job-search",
        placeholder: "Search jobs or rooms",
        "aria-label": "Search jobs",
        value: this._query,
      });
      this._listEl = h("div", { class: "job-list" });
      search.addEventListener("input", () => {
        this._query = search.value;
        this._drawList();
      });
      this._pickerEl.replaceChildren(search, this._listEl);
      this._drawList();
      search.focus();
    }

    _drawList() {
      if (!this._listEl) return;
      const jobs = filterJobs(this.board.jobs(), this._query);
      const taken = jobCardMap(this.board.cards());
      const groups = groupByRoom(jobs).map((group) =>
        h(
          "div",
          { class: "room" },
          h("div", { class: "room-name" }, group.room),
          group.jobs.map((job) => {
            const other = taken.get(job.job_id);
            const blocked = !!(other && other.id !== this.card.id);
            const checked = this._linked.includes(job.job_id);
            const box = h("input", {
              type: "checkbox",
              checked: checked ? true : null,
              disabled: blocked ? true : null,
              dataset: { job: job.job_id },
            });
            box.addEventListener("change", () => {
              const next = box.checked
                ? [...this._linked, job.job_id]
                : this._linked.filter((id) => id !== job.job_id);
              this._setLinked(next);
            });
            return h(
              "label",
              { class: `job-row${blocked ? " taken" : ""}` },
              box,
              h("span", { class: "job-name" }, job.name),
              blocked ? h("span", { class: "on-card" }, `On ${other.title || "another card"}`) : null,
            );
          }),
        ),
      );
      this._listEl.replaceChildren(...(groups.length ? groups : [h("div", { class: "hint" }, "No jobs match")]));
    }

    async _setLinked(next) {
      const before = this._linked;
      this._linked = next;
      this._drawChips();
      this._drawList();
      if (this.mode === "create") return;
      this._linkSaving = (this._linkSaving || 0) + 1;
      this._setStatus("Saving…");
      try {
        const result = await this.board.linkJobs(this.card.id, next);
        if (result && result.card) this.card = result.card;
        this._setStatus("Saved");
      } catch (err) {
        this._linked = before;
        this._drawChips();
        this._drawList();
        this._setStatus("Couldn't save");
      } finally {
        this._linkSaving -= 1;
      }
    }

    _setType(key) {
      this._typeButtons.forEach((button, i) => {
        button.setAttribute("aria-pressed", String(CARD_TYPES[i].key === key));
      });
      if (this.mode === "create") {
        this._draftType = key;
        return;
      }
      this._pending.card_type = key;
      this._schedule(0);
    }

    _queue(name) {
      const el = this._fields[name];
      const value = SECTIONS.some((s) => s.key === name) ? textToSteps(el.value) : el.value;
      this._pending[name] = value;
      if (el.tagName === "TEXTAREA") {
        el.rows = Math.max(name === "notes" ? 3 : 2, el.value.split("\n").length + 1);
      }
      if (this.mode === "create") {
        delete this._pending[name];
        if (name === "title") this._fields.title.classList.remove("missing");
        return;
      }
      this._schedule(600);
    }

    _schedule(delay) {
      clearTimeout(this._timer);
      this._setStatus("Saving…");
      this._timer = setTimeout(() => this.flush(), delay);
    }

    async flush() {
      if (this.mode === "create") return;
      clearTimeout(this._timer);
      this._timer = null;
      const changes = this._pending;
      if (!Object.keys(changes).length) return;
      this._pending = {};
      this._saving += 1;
      try {
        const result = await this.board.callWS({
          type: `${DOMAIN}/cards/update`,
          card_id: this.card.id,
          ...changes,
        });
        if (result && result.card) this.card = result.card;
        this._setStatus(this._timer ? "Saving…" : "Saved");
      } catch (err) {
        this._pending = { ...changes, ...this._pending };
        this._setStatus("Couldn't save");
        this.board.toast(`Couldn't save: ${(err && err.message) || "unknown error"}`);
      } finally {
        this._saving -= 1;
      }
    }

    _setStatus(text) {
      if (this._status) this._status.textContent = text;
    }

    async _move(key) {
      const owner = ownerFromKey(key);
      if (this.mode === "create") {
        this._draftOwner = owner;
        return;
      }
      await this.flush();
      try {
        const result = await this.board.moveCard(this.card.id, owner, null);
        if (result && result.card) this.card = result.card;
        this._setStatus("Saved");
      } catch (err) {
        this._owner.value = keyFromOwner(this.board.columnOwner(this.card));
      }
    }

    async _rate(value) {
      if (this.mode === "create") {
        this._draftRating = value;
        return;
      }
      try {
        const result = await this.board.rateCard(this.card.id, value || null);
        if (result && result.card) this.card = result.card;
        this._setStatus("Saved");
      } catch (err) {
        const mine = this.board.me && this.card.ratings ? this.card.ratings[this.board.me] : "";
        this._rating.value = mine || "";
      }
    }

    async _duplicate() {
      await this.flush();
      const original = this.card;
      await this.close(false);
      this.board.openDuplicate(original);
    }

    /** The new card's fields, read from the form. */
    draftFields() {
      const fields = {
        title: this._fields.title.value.trim(),
        card_type: this._draftType,
        minimum_standard: this._fields.minimum_standard.value.trim(),
        notes: this._fields.notes.value.trim(),
      };
      for (const section of SECTIONS) fields[section.key] = textToSteps(this._fields[section.key].value);
      return fields;
    }

    async _create() {
      if (this._creating) return;
      const fields = this.draftFields();
      if (!fields.title) {
        this._fields.title.classList.add("missing");
        this._fields.title.placeholder = "Give the job a name first";
        this._fields.title.focus();
        return;
      }
      this._creating = true;
      this._setStatus("Saving…");
      const message = { type: `${DOMAIN}/cards/create`, owner: this._draftOwner, ...fields };
      if (this._after) message.after = this._after;
      try {
        const result = await this.board.callWS(message);
        if (this._linked.length && result && result.card) {
          await this.board.linkJobs(result.card.id, this._linked).catch(() => {});
        }
        if (this._draftRating && result && result.card) {
          await this.board.rateCard(result.card.id, this._draftRating).catch(() => {});
        }
        await this.close(false);
      } catch (err) {
        this._creating = false;
        this._setStatus("Couldn't save");
        this.board.toast(`Couldn't make the card: ${(err && err.message) || "unknown error"}`);
      }
    }

    async _delete() {
      if (!this._confirmDelete) {
        this._confirmDelete = true;
        this._deleteButton.textContent = "Tap again to delete";
        this._deleteButton.classList.add("armed");
        setTimeout(() => {
          this._confirmDelete = false;
          if (this._deleteButton) {
            this._deleteButton.textContent = "Delete";
            this._deleteButton.classList.remove("armed");
          }
        }, 3000);
        return;
      }
      clearTimeout(this._timer);
      this._pending = {};
      const id = this.card.id;
      this.close(false);
      await this.board.deleteCard(id);
    }

    /** Take in changes made elsewhere, without touching what's being typed. */
    sync(card) {
      if (this.mode === "create") return;
      if (!card) {
        this.board.toast("That card was deleted on another screen.");
        this.close(false);
        return;
      }
      this.card = card;
      const active = this.shadowRoot.activeElement;
      for (const [name, el] of Object.entries(this._fields)) {
        if (el === active || name in this._pending) continue;
        const value = SECTIONS.some((s) => s.key === name) ? stepsToText(card[name]) : card[name] || "";
        if (el.value !== value) el.value = value;
      }
      if (!("card_type" in this._pending)) {
        this._typeButtons.forEach((button, i) => {
          button.setAttribute("aria-pressed", String(CARD_TYPES[i].key === card.card_type));
        });
      }
      if (this._rating && this._rating !== active) {
        const mine = this.board.me && card.ratings ? card.ratings[this.board.me] || "" : "";
        if (this._rating.value !== mine) this._rating.value = mine;
      }
      if (!this._linkSaving && JSON.stringify(card.linked_jobs || []) !== JSON.stringify(this._linked)) {
        this._linked = [...(card.linked_jobs || [])];
        this._drawChips();
        this._drawList();
      }
      const ownerKey = keyFromOwner(this.board.columnOwner(card));
      if (this._owner && this._owner !== active && this._owner.value !== ownerKey) {
        this._owner.value = ownerKey;
      }
    }

    /** Close the sheet. An existing card saves what's left; a new one is dropped. */
    async close(save = true) {
      this._teardown(save);
      if (this._layer) await this._layer.release();
    }

    _closedByBack() {
      this._layer = null;
      this._teardown(true);
    }

    _teardown(save) {
      if (this._closed) return;
      this._closed = true;
      document.removeEventListener("keydown", this._onKey, true);
      if (save) this.flush();
      if (this.board && this.board._editor === this) this.board._editor = null;
      this.remove();
    }
  }

  const EDITOR_CSS = `
    :host { position: fixed; inset: 0; z-index: 8; }
    .backdrop {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.45);
    }
    .sheet {
      position: absolute;
      left: 50%;
      top: 50%;
      transform: translate(-50%, -50%);
      display: flex;
      flex-direction: column;
      width: min(600px, calc(100vw - 32px));
      max-height: calc(100vh - 48px);
      background: var(--fp-surface);
      border-radius: 16px;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
      overflow: hidden;
    }
    @media (max-width: 600px) {
      .sheet {
        left: 0;
        right: 0;
        top: auto;
        bottom: 0;
        transform: none;
        width: 100%;
        max-height: 92vh;
        border-radius: 16px 16px 0 0;
        padding-bottom: env(safe-area-inset-bottom);
      }
    }
    .head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 8px 8px 16px;
      border-bottom: 1px solid var(--fp-line);
    }
    .kicker {
      padding: 12px 16px 0;
      font-size: 0.8rem;
      font-weight: 500;
      color: var(--fp-accent);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .creating .head { padding-top: 2px; }
    .title.missing::placeholder { color: var(--error-color, #db4437); }
    .title {
      flex: 1;
      min-width: 0;
      padding: 6px 0;
      border: none;
      background: none;
      color: var(--fp-text);
      font-size: 1.25rem;
      font-weight: 500;
      outline: none;
    }
    .body {
      flex: 1;
      overflow-y: auto;
      padding: 12px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      overscroll-behavior: contain;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: flex-end;
      justify-content: space-between;
    }
    .segs {
      display: inline-flex;
      border: 1px solid var(--fp-line);
      border-radius: 999px;
      overflow: hidden;
    }
    .seg {
      padding: 6px 14px;
      border: none;
      background: none;
      color: var(--fp-muted);
    }
    .seg[aria-pressed="true"] {
      background: var(--fp-accent);
      color: var(--text-primary-color, #fff);
    }
    .owner-wrap { display: flex; flex-direction: column; gap: 2px; }
    select, input[type="text"], textarea {
      box-sizing: border-box;
      width: 100%;
      padding: 8px 10px;
      border: 1px solid var(--fp-line);
      border-radius: 8px;
      background: var(--fp-column);
      color: var(--fp-text);
      font: inherit;
    }
    select { width: auto; min-width: 160px; }
    textarea { resize: vertical; line-height: 1.45; }
    select:focus, input[type="text"]:focus, textarea:focus {
      outline: 2px solid var(--fp-accent);
      outline-offset: -1px;
    }
    .block { display: flex; flex-direction: column; gap: 4px; }
    .label { font-weight: 500; }
    .hint { font-size: 0.85rem; color: var(--fp-muted); }

    .job-chip {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      border: 1px solid var(--fp-line);
      border-radius: 999px;
      background: var(--fp-column);
      color: var(--fp-text);
      font: inherit;
      font-size: 0.85rem;
      overflow: hidden;
    }
    .job-chip.overdue { border-color: var(--warning-color, #ffa600); }
    .job-chip.missing { opacity: 0.6; font-style: italic; }
    .linked-head { display: flex; align-items: center; justify-content: space-between; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip-name, .chip-x {
      border: none;
      background: none;
      color: inherit;
      font: inherit;
      padding: 4px 4px 4px 10px;
    }
    .chip-x { padding: 4px 10px 4px 4px; color: var(--fp-muted); font-size: 1rem; line-height: 1; }
    .picker-wrap:empty { display: none; }
    .picker-wrap {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border: 1px solid var(--fp-line);
      border-radius: 8px;
    }
    .job-search {
      box-sizing: border-box;
      width: 100%;
      padding: 8px 10px;
      border: 1px solid var(--fp-line);
      border-radius: 8px;
      background: var(--fp-column);
      color: var(--fp-text);
      font: inherit;
    }
    .job-list { max-height: 260px; overflow-y: auto; overscroll-behavior: contain; }
    .job-list .room { margin-top: 8px; }
    .job-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 2px;
      min-height: 32px;
    }
    .job-row input { width: 18px; height: 18px; flex: none; }
    .job-name { flex: 1; min-width: 0; }
    .job-row.taken { color: var(--fp-muted); }
    .job-list .room-name {
      font-size: 0.75rem;
      font-weight: 500;
      color: var(--fp-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .on-card { font-size: 0.8rem; color: var(--fp-muted); text-align: right; }
    .section .label::before {
      content: "";
      display: inline-block;
      width: 8px;
      height: 8px;
      margin-right: 8px;
      border-radius: 50%;
      background: var(--fp-section-color);
      vertical-align: middle;
    }
    .noticing { --fp-section-color: var(--amber-color, #ffc107); }
    .planning { --fp-section-color: var(--blue-color, #2196f3); }
    .doing { --fp-section-color: var(--green-color, #4caf50); }
    .foot {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 16px;
      border-top: 1px solid var(--fp-line);
    }
    .status { flex: 1; text-align: right; font-size: 0.85rem; color: var(--fp-muted); }
    .text-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      border: none;
      border-radius: 8px;
      background: none;
      color: var(--fp-accent);
      --mdc-icon-size: 18px;
    }
    .text-btn:hover { background: var(--fp-line); }
    .danger { color: var(--error-color, #db4437); }
    .danger.armed { background: var(--error-color, #db4437); color: #fff; }
    .done {
      padding: 8px 20px;
      border: none;
      border-radius: 999px;
      background: var(--fp-accent);
      color: var(--text-primary-color, #fff);
      font-weight: 500;
    }
  `;

  /* ---------------- The board card ---------------- */

  class FairPlayCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._config = {};
      this._people = [];
      this._cards = [];
      this.me = null;
      this._reveal = false;
      this._loaded = false;
      this._error = null;
      this._unsub = null;
      this._subscribing = false;
      this._drag = null;
      this._editor = null;
      this._namesKey = "";
      this._suppressClick = false;
      this._onPointerMove = this._onPointerMove.bind(this);
      this._onPointerUp = this._onPointerUp.bind(this);
      this._onDragKey = this._onDragKey.bind(this);
      this.shadowRoot.addEventListener("pointerdown", (ev) => this._onPointerDown(ev));
      this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
      this.shadowRoot.addEventListener("keydown", (ev) => this._onKeyDown(ev));
    }

    /* ----- Lovelace API ----- */

    static getStubConfig() {
      return {};
    }

    setConfig(config) {
      this._config = { title: "Fair Play", show_unassigned: true, ...(config || {}) };
      this._render();
    }

    getCardSize() {
      return 8;
    }

    getGridOptions() {
      return { columns: "full", min_columns: 6 };
    }

    set hass(hass) {
      this._hass = hass;
      if (!this._unsub && !this._subscribing && this.isConnected) this._subscribe();
      this._refreshJobs();
      const key = `${this._computeNamesKey()}#${this._jobsKey}`;
      if (key !== this._namesKey) {
        this._namesKey = key;
        this._render();
        if (this._editor) {
          this._editor._drawChips();
          this._editor._drawList();
        }
      }
    }

    /** Re-read the Jobs integration's jobs from hass, cheaply. */
    _refreshJobs() {
      const hass = this._hass;
      if (!hass) return;
      if (hass.entities !== this._entitiesRef || !this._jobIds) {
        this._entitiesRef = hass.entities;
        this._jobIds = jobEntityIds(hass);
      }
      const states = this._jobIds.map((id) => hass.states[id]);
      const changed =
        !this._jobStates ||
        states.length !== this._jobStates.length ||
        states.some((state, i) => state !== this._jobStates[i]);
      if (!changed) return;
      this._jobStates = states;
      this._jobs = jobsFromHass(hass, this._jobIds);
      this._jobsById = new Map(this._jobs.map((job) => [job.job_id, job]));
      this._jobsKey = this._jobs.map((j) => `${j.job_id}|${j.name}|${j.overdue}|${j.room}`).join(";");
    }

    /** The Jobs integration's jobs, for the editor's picker. */
    jobs() {
      return this._jobs || [];
    }

    cards() {
      return this._cards;
    }

    async linkJobs(cardId, jobIds) {
      try {
        return await this.callWS({ type: `${DOMAIN}/cards/link_jobs`, card_id: cardId, job_ids: jobIds });
      } catch (err) {
        this.toast(`Couldn't link the jobs: ${(err && err.message) || "unknown error"}`);
        throw err;
      }
    }

    get hass() {
      return this._hass;
    }

    connectedCallback() {
      if (this._hass && !this._unsub && !this._subscribing) this._subscribe();
      this._resize = new ResizeObserver(() => this._updateNarrow());
      this._resize.observe(this);
      this._render();
    }

    disconnectedCallback() {
      if (this._resize) this._resize.disconnect();
      this._cancelDrag();
      if (this._unsub) {
        this._unsub();
        this._unsub = null;
      }
    }

    /* ----- Data ----- */

    _subscribe() {
      this._subscribing = true;
      this._hass.connection
        .subscribeMessage((data) => this._onData(data), { type: `${DOMAIN}/subscribe` })
        .then((unsub) => {
          this._subscribing = false;
          if (!this.isConnected) {
            unsub();
            return;
          }
          this._unsub = unsub;
          this._error = null;
        })
        .catch((err) => {
          this._subscribing = false;
          this._error =
            err && err.code === "not_loaded"
              ? "Fair Play isn't set up yet. Add the Household Fair Play integration in Settings, Devices & services."
              : `Couldn't load the cards: ${(err && err.message) || "unknown error"}`;
          this._render();
        });
    }

    _onData(data) {
      this._people = data.people || [];
      this._cards = data.cards || [];
      this.me = data.me || null;
      this._reveal = !!data.reveal_ratings;
      this._loaded = true;
      this._error = null;
      if (this._drag && this._drag.started) {
        this._renderAfterDrag = true;
      } else {
        this._render();
      }
      if (this._editor) {
        this._editor.sync(this._cards.find((card) => card.id === this._editor.cardId));
      }
    }

    _computeNamesKey() {
      if (!this._hass) return "";
      return this._people
        .map((person) => {
          const state = this._hass.states[person];
          const attrs = (state && state.attributes) || {};
          return `${person}|${attrs.friendly_name || ""}|${attrs.entity_picture || ""}|${attrs.user_id || ""}`;
        })
        .concat(this._hass.user ? this._hass.user.id : "")
        .join(";");
    }

    callWS(message) {
      return this._hass.callWS(message);
    }

    columnChoices() {
      return buildColumns(this._people, [], { showUnassigned: true }).map((column) => ({
        key: column.key,
        name: this._columnName(column.owner),
      }));
    }

    /** The column a card shows in: its owner, or null for the unassigned deck. */
    columnOwner(card) {
      return card.owner && this._people.includes(card.owner) ? card.owner : null;
    }

    _columnName(owner) {
      return owner ? personName(this._hass, owner) : "Unassigned";
    }

    async moveCard(cardId, owner, index) {
      this._cards = applyMove(this._cards, this._people, cardId, owner, index);
      this._render();
      try {
        const message = { type: `${DOMAIN}/cards/move`, card_id: cardId, owner };
        if (index !== null && index !== undefined) message.index = index;
        return await this.callWS(message);
      } catch (err) {
        this.toast(`Couldn't move the card: ${(err && err.message) || "unknown error"}`);
        throw err;
      }
    }

    async rateCard(cardId, rating) {
      try {
        return await this.callWS({ type: `${DOMAIN}/cards/rate`, card_id: cardId, rating });
      } catch (err) {
        this.toast(`Couldn't save your rating: ${(err && err.message) || "unknown error"}`);
        throw err;
      }
    }

    async setReveal(reveal) {
      try {
        await this.callWS({ type: `${DOMAIN}/board/reveal`, reveal });
      } catch (err) {
        this.toast(`Couldn't change the weights view: ${(err && err.message) || "unknown error"}`);
      }
    }

    /** Open an empty form for a new card in a column. Nothing is saved until Create. */
    createCard(owner) {
      this.openEditor(blankCard(owner), { mode: "create", focusTitle: true });
    }

    /** Open a form filled in from ``card``. The copy is saved only on Create. */
    openDuplicate(card) {
      this.openEditor(draftCopy(card), { mode: "create", after: card.id, focusTitle: true });
    }

    async deleteCard(cardId) {
      try {
        await this.callWS({ type: `${DOMAIN}/cards/delete`, card_id: cardId });
      } catch (err) {
        this.toast(`Couldn't delete the card: ${(err && err.message) || "unknown error"}`);
      }
    }

    async openEditor(card, options = {}) {
      if (this._editor) await this._editor.close();
      const editor = document.createElement("fair-play-editor");
      this._editor = editor;
      editor.open(this, card, options);
    }

    toast(text) {
      const el = this.shadowRoot.querySelector(".toast");
      if (!el) return;
      el.textContent = text;
      el.classList.add("show");
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
    }

    /* ----- Rendering ----- */

    _render() {
      if (!this.shadowRoot) return;
      if (this._drag && this._drag.started) {
        this._renderAfterDrag = true;
        return;
      }
      const scrollLeft = this._board ? this._board.scrollLeft : 0;
      const children = [h("style", {}, THEME + BOARD_CSS)];
      const showTitle = this._config.title !== false && this._config.title !== "";
      const card = h("ha-card", {});
      const revealButton = this._loaded && !this._error
        ? h(
            "button",
            {
              class: `reveal-btn${this._reveal ? " on" : ""}`,
              type: "button",
              "aria-pressed": String(this._reveal),
              title: this._reveal
                ? "Hide everyone's ratings again"
                : "Show everyone's ratings, on every screen",
            },
            icon(this._reveal ? "mdi:eye-off-outline" : "mdi:eye-outline"),
            this._reveal ? "Hide weights" : "Reveal weights",
          )
        : null;
      const unlinkedCount = unlinkedJobs(this.jobs(), this._cards).length;
      const unlinkedButton =
        this._loaded && !this._error && this.jobs().length
          ? h(
              "button",
              {
                class: `unlinked-btn${this._showUnlinked ? " on" : ""}`,
                type: "button",
                "aria-pressed": String(!!this._showUnlinked),
                title: "Jobs that aren't on any card",
              },
              icon("mdi:link-variant-off"),
              `Unlinked ${unlinkedCount}`,
            )
          : null;
      if (showTitle || revealButton) {
        card.append(
          h(
            "div",
            { class: `card-header${showTitle ? "" : " bare"}` },
            h("span", { class: "header-title" }, showTitle ? this._config.title : ""),
            unlinkedButton,
            revealButton,
          ),
        );
      }

      if (this._error) {
        card.append(h("div", { class: "message" }, this._error));
      } else if (!this._loaded) {
        card.append(h("div", { class: "message" }, "Loading cards…"));
      } else {
        const columns = buildColumns(this._people, this._cards, {
          showUnassigned: this._config.show_unassigned !== false,
        });
        const board = h(
          "div",
          { class: "board", style: `--fp-columns: ${columns.length}` },
          columns.map((column) => this._renderColumn(column)),
        );
        this._board = board;
        if (this._showUnlinked && this.jobs().length) card.append(this._renderUnlinked());
        card.append(board);
      }
      card.append(h("div", { class: "toast", role: "status" }));
      children.push(card);
      this.shadowRoot.replaceChildren(...children);
      if (this._board) this._board.scrollLeft = scrollLeft;
      this._updateNarrow();
    }

    _updateNarrow() {
      if (!this._board) return;
      const narrow = this.clientWidth > 0 && this.clientWidth < 560;
      this._board.classList.toggle("narrow", narrow);
    }

    _renderColumn(column) {
      const name = this._columnName(column.owner);
      const state = column.owner && this._hass ? this._hass.states[column.owner] : undefined;
      const attrs = (state && state.attributes) || {};
      const isMe = this._hass && this._hass.user && attrs.user_id === this._hass.user.id;
      const avatar = column.owner
        ? attrs.entity_picture
          ? h("img", { class: "avatar", src: attrs.entity_picture, alt: "" })
          : h("span", { class: "avatar initials" }, initials(name))
        : h("span", { class: "avatar deck" }, icon("mdi:cards-outline"));
      const regular = column.cards.filter((card) => card.card_type !== "project").length;
      const projects = column.cards.length - regular;
      return h(
        "section",
        { class: `column${column.owner ? "" : " unassigned"}`, dataset: { key: column.key } },
        h(
          "div",
          { class: "col-head" },
          avatar,
          h(
            "div",
            { class: "col-title" },
            h("span", { class: "name" }, name, isMe ? h("span", { class: "me" }, " (you)") : null),
            h(
              "span",
              { class: "count" },
              column.cards.length === 1 ? "1 card" : `${column.cards.length} cards`,
              projects ? ` · ${projects} project${projects === 1 ? "" : "s"}` : "",
            ),
          ),
          h(
            "button",
            {
              class: "icon-btn add-btn",
              type: "button",
              title: `New card for ${name}`,
              "aria-label": `New card for ${name}`,
              dataset: { key: column.key },
            },
            icon("mdi:plus"),
          ),
        ),
        h(
          "div",
          { class: "list", dataset: { key: column.key } },
          column.cards.map((card) => this._renderCard(card)),
          h("div", { class: "empty" }, column.cards.length ? "" : "No cards yet. Drag one here or tap +."),
        ),
      );
    }

    _renderCard(card) {
      const counts = stepCounts(card);
      return h(
        "article",
        {
          class: `fp-card${card.card_type === "project" ? " project" : ""}`,
          tabindex: 0,
          dataset: { id: card.id },
          "aria-label": card.title || "Untitled card",
        },
        h(
          "div",
          { class: "top" },
          h("span", { class: "handle", title: "Drag to move", "aria-hidden": "true" }, icon("mdi:drag-vertical")),
          h("div", { class: `title${card.title ? "" : " untitled"}` }, card.title || "Untitled card"),
          h(
            "button",
            { class: "icon-btn menu-btn", type: "button", "aria-label": "Card options" },
            icon("mdi:dots-vertical"),
          ),
        ),
        h(
          "div",
          { class: "meta" },
          h("span", { class: "chip" }, typeLabel(card.card_type)),
          h(
            "span",
            { class: "counts" },
            counts.map((c) =>
              h(
                "span",
                { class: `count-dot ${c.key}${c.count ? "" : " zero"}`, title: `${c.label}: ${c.count}` },
                `${c.label.charAt(0)} ${c.count}`,
              ),
            ),
          ),
        ),
        card.minimum_standard ? h("div", { class: "msc" }, card.minimum_standard) : null,
        this._renderJobs(card),
        this._renderRatings(card),
      );
    }

    _renderJobs(card) {
      const ids = card.linked_jobs || [];
      if (!ids.length) return null;
      const byId = this._jobsById || new Map();
      const overdue = ids.filter((id) => byId.get(id) && byId.get(id).overdue).length;
      return h(
        "div",
        { class: "jobs-row" },
        ids.slice(0, 3).map((id) => {
          const job = byId.get(id);
          return h(
            "button",
            {
              class: `job-chip small${job && job.overdue ? " overdue" : ""}${job ? "" : " missing"}`,
              type: "button",
              title: job ? "Open in Jobs" : "This job isn't in Jobs any more",
              dataset: { job: id },
            },
            job ? job.name : "Job not found",
          );
        }),
        ids.length > 3 ? h("span", { class: "more" }, `+${ids.length - 3} more`) : null,
        overdue ? h("span", { class: "overdue-note" }, `${overdue} overdue`) : null,
      );
    }

    _renderUnlinked() {
      const jobs = unlinkedJobs(this.jobs(), this._cards);
      return h(
        "div",
        { class: "unlinked" },
        h(
          "div",
          { class: "unlinked-head" },
          jobs.length
            ? `${jobs.length} job${jobs.length === 1 ? " isn't" : "s aren't"} on any card yet. Open a card and use Link jobs to add them.`
            : "Every job is on a card.",
        ),
        groupByRoom(jobs).map((group) =>
          h(
            "div",
            { class: "room" },
            h("div", { class: "room-name" }, group.room),
            h(
              "div",
              { class: "room-jobs" },
              group.jobs.map((job) =>
                h(
                  "button",
                  {
                    class: `job-chip small${job.overdue ? " overdue" : ""}`,
                    type: "button",
                    title: "Open in Jobs",
                    dataset: { job: job.job_id },
                  },
                  job.name,
                ),
              ),
            ),
          ),
        ),
      );
    }

    _renderRatings(card) {
      const ratings = card.ratings || {};
      const total = this._people.length;
      if (this._reveal) {
        if (!card.rated_count) return null;
        const differ = ratingsDiffer(card, this._people);
        return h(
          "div",
          { class: `ratings revealed${differ ? " differ" : ""}` },
          this._people.map((person) => {
            const name = personName(this._hass, person);
            const rating = ratings[person];
            return h(
              "span",
              { class: `rating-chip ${rating || "none"}`, title: `${name}: ${ratingLabel(rating)}` },
              `${initials(name)} ${rating ? ratingLabel(rating) : "–"}`,
            );
          }),
          differ ? h("span", { class: "differ-note" }, "Different") : null,
        );
      }
      const mine = this.me ? ratings[this.me] : undefined;
      if (!mine && !card.rated_count) return null;
      return h(
        "div",
        { class: "ratings" },
        mine ? h("span", { class: `rating-chip ${mine}` }, `You: ${ratingLabel(mine)}`) : null,
        h("span", { class: "rated-count" }, `Rated ${card.rated_count || 0} of ${total}`),
      );
    }

    /* ----- Clicks, menu, keyboard ----- */

    _onClick(ev) {
      if (this._suppressClick) {
        this._suppressClick = false;
        return;
      }
      const target = ev.target;
      if (target.closest(".unlinked-btn")) {
        this._showUnlinked = !this._showUnlinked;
        this._render();
        return;
      }
      const chip = target.closest(".job-chip[data-job]");
      if (chip) {
        const job = this._jobsById && this._jobsById.get(chip.dataset.job);
        if (job) openJob(this._hass, job, this);
        return;
      }
      if (target.closest(".reveal-btn")) {
        this.setReveal(!this._reveal);
        return;
      }
      const add = target.closest(".add-btn");
      if (add) {
        this.createCard(ownerFromKey(add.dataset.key));
        return;
      }
      const cardEl = target.closest(".fp-card");
      if (!cardEl) return;
      const card = this._cards.find((c) => c.id === cardEl.dataset.id);
      if (!card) return;
      const menuButton = target.closest(".menu-btn");
      if (menuButton) {
        this._openMenu(menuButton, card);
        return;
      }
      this.openEditor(card);
    }

    _onKeyDown(ev) {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const cardEl = ev.target.classList && ev.target.classList.contains("fp-card") ? ev.target : null;
      if (!cardEl) return;
      ev.preventDefault();
      const card = this._cards.find((c) => c.id === cardEl.dataset.id);
      if (card) this.openEditor(card);
    }

    _openMenu(anchor, card) {
      const owner = this.columnOwner(card);
      const columns = buildColumns(this._people, this._cards, {
        showUnassigned: true,
      });
      const column = columns.find((c) => c.owner === owner);
      const index = column ? column.cards.findIndex((c) => c.id === card.id) : -1;
      const items = [{ label: "Edit", icon: "mdi:pencil", action: () => this.openEditor(card) }];
      for (const other of columns) {
        if (other.owner === owner) continue;
        if (!other.owner && this._config.show_unassigned === false) continue;
        items.push({
          label: other.owner ? `Move to ${this._columnName(other.owner)}` : "Move to Unassigned",
          icon: other.owner ? "mdi:account-arrow-right" : "mdi:cards-outline",
          action: () => this.moveCard(card.id, other.owner, null).catch(() => this._render()),
        });
      }
      if (index > 0) {
        items.push({
          label: "Move up",
          icon: "mdi:arrow-up",
          action: () => this.moveCard(card.id, owner, index - 1).catch(() => this._render()),
        });
      }
      if (column && index >= 0 && index < column.cards.length - 1) {
        items.push({
          label: "Move down",
          icon: "mdi:arrow-down",
          action: () => this.moveCard(card.id, owner, index + 1).catch(() => this._render()),
        });
      }
      items.push({
        label: "Duplicate",
        icon: "mdi:content-copy",
        action: () => this.openDuplicate(card),
      });
      document.createElement("fair-play-menu").open(anchor, items);
    }

    /* ----- Drag and drop (pointer events: mouse, touch and pen) ----- */

    _onPointerDown(ev) {
      if (ev.button !== 0 || this._drag) return;
      const target = ev.target;
      const cardEl = target.closest && target.closest(".fp-card");
      if (!cardEl || target.closest(".menu-btn")) return;
      const onHandle = !!target.closest(".handle");
      // Touch drags only from the grip, so the page still scrolls normally.
      if (!onHandle && ev.pointerType !== "mouse") return;
      if (onHandle) ev.preventDefault();
      this._drag = {
        id: cardEl.dataset.id,
        cardEl,
        pointerId: ev.pointerId,
        pointerType: ev.pointerType,
        startX: ev.clientX,
        startY: ev.clientY,
        x: ev.clientX,
        y: ev.clientY,
        started: false,
      };
      window.addEventListener("pointermove", this._onPointerMove, { passive: false });
      window.addEventListener("pointerup", this._onPointerUp);
      window.addEventListener("pointercancel", this._onPointerUp);
      window.addEventListener("keydown", this._onDragKey, true);
    }

    _onPointerMove(ev) {
      const drag = this._drag;
      if (!drag || ev.pointerId !== drag.pointerId) return;
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      if (!drag.started) {
        if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
        this._startDrag();
      }
      ev.preventDefault();
      this._moveGhost();
      this._updateDropTarget();
    }

    _startDrag() {
      const drag = this._drag;
      const rect = drag.cardEl.getBoundingClientRect();
      drag.offsetX = drag.startX - rect.left;
      drag.offsetY = drag.startY - rect.top;
      drag.fromKey = drag.cardEl.closest(".list").dataset.key;
      drag.fromIndex = [...drag.cardEl.parentNode.querySelectorAll(".fp-card")].indexOf(drag.cardEl);

      const ghost = drag.cardEl.cloneNode(true);
      ghost.classList.add("ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = "0px";
      ghost.style.top = "0px";
      this.shadowRoot.append(ghost);
      // A transformed parent shifts position: fixed; measure and correct for it.
      const placed = ghost.getBoundingClientRect();
      drag.fixX = placed.left;
      drag.fixY = placed.top;
      drag.ghost = ghost;

      const placeholder = h("div", { class: "placeholder", style: `height: ${rect.height}px` });
      drag.cardEl.before(placeholder);
      drag.cardEl.classList.add("hidden");
      drag.placeholder = placeholder;
      drag.targetKey = drag.fromKey;
      drag.targetIndex = drag.fromIndex;
      drag.scroller = findScroller(this);
      drag.started = true;
      this.classList.add("dragging");
      const selection = window.getSelection && window.getSelection();
      if (selection) selection.removeAllRanges();
      if (drag.pointerType === "touch" && navigator.vibrate) navigator.vibrate(10);
      this._autoScrollLoop();
    }

    _moveGhost() {
      const drag = this._drag;
      const x = drag.x - drag.offsetX - drag.fixX;
      const y = drag.y - drag.offsetY - drag.fixY;
      drag.ghost.style.transform = `translate(${x}px, ${y}px) rotate(1.5deg)`;
    }

    _updateDropTarget() {
      const drag = this._drag;
      const hit = this.shadowRoot.elementFromPoint
        ? this.shadowRoot.elementFromPoint(drag.x, drag.y)
        : null;
      if (!hit) return;
      let list = hit.closest(".list");
      if (!list) {
        const column = hit.closest(".column");
        if (column) list = column.querySelector(".list");
      }
      if (!list) return;
      const cards = [...list.querySelectorAll(".fp-card")].filter((el) => el !== drag.cardEl);
      const mids = cards.map((el) => {
        const r = el.getBoundingClientRect();
        return r.top + r.height / 2;
      });
      const index = dropIndex(mids, drag.y);
      const before = cards[index] || list.querySelector(".empty");
      if (drag.placeholder.nextSibling !== before || drag.placeholder.parentNode !== list) {
        list.insertBefore(drag.placeholder, before);
      }
      drag.targetKey = list.dataset.key;
      drag.targetIndex = index;
      this.shadowRoot.querySelectorAll(".column").forEach((col) => {
        col.classList.toggle("over", col.dataset.key === list.dataset.key);
      });
    }

    _autoScrollLoop() {
      const drag = this._drag;
      if (!drag || !drag.started) return;
      const edge = 64;
      const speed = 14;
      let moved = false;
      const scroller = drag.scroller;
      if (scroller) {
        const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
        const bottom =
          scroller === document.scrollingElement ? window.innerHeight : scroller.getBoundingClientRect().bottom;
        if (drag.y < top + edge) {
          scroller.scrollTop -= speed;
          moved = true;
        } else if (drag.y > bottom - edge) {
          scroller.scrollTop += speed;
          moved = true;
        }
      }
      const board = this._board;
      if (board && board.scrollWidth > board.clientWidth) {
        const r = board.getBoundingClientRect();
        if (drag.x < r.left + edge) {
          board.scrollLeft -= speed;
          moved = true;
        } else if (drag.x > r.right - edge) {
          board.scrollLeft += speed;
          moved = true;
        }
      }
      if (moved) this._updateDropTarget();
      drag.raf = requestAnimationFrame(() => this._autoScrollLoop());
    }

    _onDragKey(ev) {
      if (ev.key === "Escape" && this._drag) {
        ev.stopPropagation();
        this._cancelDrag();
      }
    }

    _onPointerUp(ev) {
      const drag = this._drag;
      if (!drag || ev.pointerId !== drag.pointerId) return;
      if (!drag.started || ev.type === "pointercancel") {
        this._cancelDrag();
        return;
      }
      const { id, fromKey, fromIndex, targetKey, targetIndex } = drag;
      this._endDrag();
      this._suppressClick = true;
      setTimeout(() => {
        this._suppressClick = false;
      }, 0);
      if (targetKey === fromKey && targetIndex === fromIndex) {
        this._render();
        return;
      }
      this.moveCard(id, ownerFromKey(targetKey), targetIndex).catch(() => this._render());
    }

    _cancelDrag() {
      if (!this._drag) return;
      const started = this._drag.started;
      this._endDrag();
      if (started) this._render();
    }

    _endDrag() {
      const drag = this._drag;
      window.removeEventListener("pointermove", this._onPointerMove, { passive: false });
      window.removeEventListener("pointerup", this._onPointerUp);
      window.removeEventListener("pointercancel", this._onPointerUp);
      window.removeEventListener("keydown", this._onDragKey, true);
      if (!drag) return;
      if (drag.raf) cancelAnimationFrame(drag.raf);
      if (drag.ghost) drag.ghost.remove();
      if (drag.placeholder) drag.placeholder.remove();
      if (drag.cardEl) drag.cardEl.classList.remove("hidden");
      this.classList.remove("dragging");
      this._drag = null;
      if (this._renderAfterDrag) {
        this._renderAfterDrag = false;
        this._render();
      }
    }
  }

  const BOARD_CSS = `
    :host { display: block; }
    :host(.dragging) { user-select: none; -webkit-user-select: none; }
    ha-card { overflow: hidden; }
    .card-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 16px 16px 4px;
      font-size: var(--ha-card-header-font-size, 1.5rem);
      color: var(--ha-card-header-color, var(--fp-text));
      line-height: 1.3;
    }
    .card-header.bare { padding: 8px 12px 0; }
    .header-title { flex: 1; min-width: 0; }
    .reveal-btn, .unlinked-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border: 1px solid var(--fp-line);
      border-radius: 999px;
      background: none;
      color: var(--fp-muted);
      font-size: 0.85rem;
      --mdc-icon-size: 18px;
    }
    .unlinked-btn.on, .reveal-btn.on {
      background: var(--fp-accent);
      border-color: var(--fp-accent);
      color: var(--text-primary-color, #fff);
    }

    .job-chip {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      border: 1px solid var(--fp-line);
      border-radius: 999px;
      background: var(--fp-column);
      color: var(--fp-text);
      font: inherit;
      font-size: 0.85rem;
      overflow: hidden;
    }
    .job-chip.overdue { border-color: var(--warning-color, #ffa600); }
    .job-chip.missing { opacity: 0.6; font-style: italic; }
    .job-chip.small {
      padding: 2px 8px;
      font-size: 0.75rem;
      cursor: pointer;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .jobs-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      margin: 6px 8px 0 28px;
      font-size: 0.75rem;
    }
    .jobs-row .more { color: var(--fp-muted); }
    .overdue-note { color: var(--warning-color, #ffa600); font-weight: 500; }
    .unlinked {
      margin: 8px 12px 0;
      padding: 10px 12px;
      border-radius: var(--fp-radius);
      background: var(--fp-column);
    }
    .unlinked-head { font-size: 0.9rem; margin-bottom: 6px; }
    .unlinked .room { margin-top: 6px; }
    .unlinked .room-name, .room-name {
      font-size: 0.75rem;
      font-weight: 500;
      color: var(--fp-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-bottom: 4px;
    }
    .room-jobs { display: flex; flex-wrap: wrap; gap: 4px; }
    .ratings {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin: 6px 8px 0 28px;
      font-size: 0.75rem;
    }
    .ratings.differ {
      padding: 4px 6px;
      margin-left: 22px;
      border-radius: 8px;
      background: rgba(var(--rgb-warning-color, 255, 166, 0), 0.15);
    }
    .rating-chip {
      padding: 1px 8px;
      border-radius: 999px;
      border: 1px solid var(--fp-line);
      color: var(--fp-text);
    }
    .rating-chip.light { border-color: var(--green-color, #4caf50); }
    .rating-chip.medium { border-color: var(--amber-color, #ffc107); }
    .rating-chip.heavy { border-color: var(--red-color, #f44336); }
    .rating-chip.none { color: var(--fp-muted); }
    .rated-count, .differ-note { color: var(--fp-muted); }
    .differ-note { font-weight: 500; color: var(--warning-color, #ffa600); }
    .message { padding: 16px; color: var(--fp-muted); }
    .board {
      display: grid;
      grid-template-columns: repeat(var(--fp-columns), minmax(240px, 1fr));
      gap: var(--fp-gap);
      padding: 12px;
      overflow-x: auto;
      align-items: start;
    }
    .board.narrow { grid-template-columns: 1fr; }
    .column {
      display: flex;
      flex-direction: column;
      min-width: 0;
      background: var(--fp-column);
      border-radius: var(--fp-radius);
      border: 2px solid transparent;
      transition: border-color 0.15s;
    }
    .column.over { border-color: var(--fp-accent); }
    .col-head {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 6px 6px 12px;
    }
    .avatar {
      width: 32px;
      height: 32px;
      flex: none;
      border-radius: 50%;
      object-fit: cover;
    }
    .initials, .deck {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--fp-accent);
      color: var(--text-primary-color, #fff);
      font-weight: 500;
      font-size: 0.9rem;
      --mdc-icon-size: 18px;
    }
    .deck { background: var(--fp-line); color: var(--fp-muted); }
    .col-title { display: flex; flex-direction: column; flex: 1; min-width: 0; }
    .name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .me { color: var(--fp-muted); font-weight: 400; }
    .count { font-size: 0.8rem; color: var(--fp-muted); }
    .list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 4px 8px 10px;
      min-height: 56px;
    }
    .empty {
      font-size: 0.85rem;
      color: var(--fp-muted);
      text-align: center;
      padding: 0 8px;
    }
    .empty:not(:empty) { padding: 16px 8px; }
    .fp-card {
      position: relative;
      background: var(--fp-surface);
      border: 1px solid var(--fp-line);
      border-radius: 10px;
      padding: 6px 2px 8px 0;
      cursor: pointer;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
      outline: none;
    }
    .fp-card:focus-visible { box-shadow: 0 0 0 2px var(--fp-accent); }
    .fp-card.project { border-left: 4px solid var(--fp-accent); }
    .fp-card.hidden { display: none; }
    .top { display: flex; align-items: flex-start; gap: 2px; }
    .handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      min-height: 36px;
      flex: none;
      color: var(--fp-muted);
      cursor: grab;
      touch-action: none;
      --mdc-icon-size: 20px;
    }
    .title {
      flex: 1;
      min-width: 0;
      padding-top: 7px;
      font-weight: 500;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .untitled { color: var(--fp-muted); font-style: italic; font-weight: 400; }
    .menu-btn { width: 32px; height: 32px; }
    .meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 2px 8px 0 28px;
      font-size: 0.78rem;
    }
    .chip {
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--fp-column);
      color: var(--fp-muted);
    }
    .project .chip {
      background: var(--fp-accent);
      color: var(--text-primary-color, #fff);
    }
    .counts { display: inline-flex; gap: 8px; color: var(--fp-muted); }
    .count-dot::before {
      content: "";
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-right: 3px;
      border-radius: 50%;
      background: var(--fp-section-color);
      vertical-align: middle;
    }
    .count-dot.zero { opacity: 0.5; }
    .noticing { --fp-section-color: var(--amber-color, #ffc107); }
    .planning { --fp-section-color: var(--blue-color, #2196f3); }
    .doing { --fp-section-color: var(--green-color, #4caf50); }
    .msc {
      padding: 4px 10px 0 28px;
      font-size: 0.82rem;
      color: var(--fp-muted);
      overflow-wrap: anywhere;
    }
    .placeholder {
      border: 2px dashed var(--fp-accent);
      border-radius: 10px;
      opacity: 0.6;
      box-sizing: border-box;
    }
    .ghost {
      position: fixed;
      z-index: 20;
      margin: 0;
      pointer-events: none;
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.3);
      opacity: 0.95;
      will-change: transform;
    }
    .toast {
      position: absolute;
      left: 50%;
      bottom: 12px;
      transform: translate(-50%, 20px);
      max-width: calc(100% - 32px);
      padding: 8px 14px;
      border-radius: 8px;
      background: var(--primary-text-color);
      color: var(--card-background-color, #fff);
      font-size: 0.9rem;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s, transform 0.2s;
    }
    .toast.show { opacity: 1; transform: translate(-50%, 0); }
    ha-card { position: relative; }
  `;

  /* ---------------- Sidebar panel ---------------- */

  class FairPlayPanel extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._menuButton = document.createElement("ha-menu-button");
      this._board = document.createElement("fair-play-card");
      this._board.setConfig({ title: false });
      this.shadowRoot.append(
        h(
          "style",
          {},
          `
          :host {
            display: flex;
            flex-direction: column;
            height: 100%;
            background: var(--primary-background-color);
          }
          .toolbar {
            display: flex;
            align-items: center;
            height: var(--header-height, 56px);
            padding: 0 12px 0 4px;
            flex: none;
            background: var(--app-header-background-color, var(--primary-color));
            color: var(--app-header-text-color, var(--text-primary-color, #fff));
            border-bottom: var(--app-header-border-bottom, none);
            box-sizing: border-box;
          }
          .main-title { margin-left: 12px; font-size: 20px; font-weight: 400; }
          .content {
            flex: 1;
            overflow-y: auto;
            padding: 16px;
            box-sizing: border-box;
          }
          fair-play-card { max-width: 1400px; margin: 0 auto; }
          @media (max-width: 600px) { .content { padding: 8px; } }
        `,
        ),
        h("div", { class: "toolbar" }, this._menuButton, h("div", { class: "main-title" }, "Fair Play")),
        h("div", { class: "content" }, this._board),
      );
    }

    set hass(hass) {
      this._menuButton.hass = hass;
      this._board.hass = hass;
    }

    set narrow(narrow) {
      this._menuButton.narrow = narrow;
    }

    set panel(panel) {
      this._panel = panel;
    }
  }

  const define = (name, cls) => {
    if (!customElements.get(name)) customElements.define(name, cls);
  };
  define("fair-play-menu", FairPlayMenu);
  define("fair-play-editor", FairPlayEditor);
  define("fair-play-card", FairPlayCard);
  define("fair-play-panel", FairPlayPanel);

  window.customCards = window.customCards || [];
  if (!window.customCards.some((card) => card.type === "fair-play-card")) {
    window.customCards.push({
      type: "fair-play-card",
      name: "Fair Play cards",
      description: "Household jobs as Fair Play cards, shared between people.",
      preview: false,
    });
  }

  // eslint-disable-next-line no-console
  console.info(`%c FAIR-PLAY-CARD %c ${VERSION} `, "background:#03a9f4;color:#fff", "");
}
