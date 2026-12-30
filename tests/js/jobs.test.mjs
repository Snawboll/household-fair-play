// Linking jobs from the edit screen, chips on cards, and the Unlinked list,
// with a fake Home Assistant and a fake Jobs integration.
import nodeAssert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<!doctype html><body></body>`, { pretendToBeVisual: true, url: "https://ha.example/fair-play" });
const w = dom.window;
for (const k of ["HTMLElement", "customElements", "document", "Node", "Element", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "navigator", "history", "CustomEvent"]) {
  try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k] }); }
}
globalThis.window = w;
w.ResizeObserver = globalThis.ResizeObserver = class { observe() {} disconnect() {} };
await import("../../custom_components/household_fair_play/frontend/fair-play-card.js");

const people = ["person.alex"];
const cards = [
  { id: "k", title: "Kitchen deep clean", card_type: "project", owner: "person.alex", position: 0, noticing: [], planning: [], doing: [], minimum_standard: "", notes: "", ratings: {}, linked_jobs: [] },
  { id: "g", title: "Garden and lawn", card_type: "project", owner: null, position: 0, noticing: [], planning: [], doing: [], minimum_standard: "", notes: "", ratings: {}, linked_jobs: ["mow"] },
];
const calls = [];
const subs = [];
const push = () => subs.forEach((cb) => cb({ people, me: null, reveal_ratings: false, cards: structuredClone(cards) }));
const job = (id, name, room, extra = {}) => ({ state: "due", attributes: { job_id: id, kind: "recurring", friendly_name: name, room, ...extra } });
let hass = {
  user: { id: "u1" },
  entities: {
    "sensor.clean_the_oven": { platform: "household_management" },
    "sensor.clean_the_rangehood": { platform: "household_management" },
    "sensor.mow_lawn": { platform: "household_management" },
  },
  states: {
    "person.alex": { attributes: { friendly_name: "Alex" } },
    "sensor.clean_the_oven": job("oven", "Clean the oven", "Kitchen", { overdue: true }),
    "sensor.clean_the_rangehood": job("hood", "Clean the rangehood", "Kitchen"),
    "sensor.mow_lawn": job("mow", "Mow lawn", "Outside"),
  },
  connection: { subscribeMessage: async (cb) => { subs.push(cb); setTimeout(push); return () => {}; } },
  callWS: async (m) => {
    calls.push(m);
    if (m.type.endsWith("cards/link_jobs")) {
      const card = cards.find((c) => c.id === m.card_id);
      card.linked_jobs = m.job_ids;
      push();
      return { card: structuredClone(card) };
    }
    return {};
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => nodeAssert.ok(c, m);
const editor = () => document.querySelector("fair-play-editor");

const el = document.createElement("fair-play-card");
el.setConfig({});
document.body.append(el);
el.hass = hass;
await sleep(20);
const sr = el.shadowRoot;

// The garden card shows its job as a chip.
const gardenTile = sr.querySelector('.fp-card[data-id="g"]');
assert(gardenTile.querySelector(".job-chip").textContent === "Mow lawn", "linked job shows as a chip on the card");

// Unlinked list
sr.querySelector(".unlinked-btn").click();
await sleep(10);
assert(sr.querySelector(".unlinked-btn").textContent.includes("2"), "two jobs are unlinked");
const unlinked = [...sr.querySelectorAll(".unlinked .job-chip")].map((c) => c.textContent);
nodeAssert.deepEqual(unlinked, ["Clean the oven", "Clean the rangehood"]);

// Open the kitchen card and link the oven.
sr.querySelector('.fp-card[data-id="k"] .title').click();
await sleep(20);
let esr = editor().shadowRoot;
esr.querySelector(".link-btn").click();
await sleep(10);
let rows = [...esr.querySelectorAll(".job-row")];
nodeAssert.deepEqual(rows.map((r) => r.querySelector(".job-name").textContent), ["Clean the oven", "Clean the rangehood", "Mow lawn"]);
const mowRow = rows.find((r) => r.textContent.includes("Mow lawn"));
assert(mowRow.querySelector("input").disabled && mowRow.textContent.includes("On Garden and lawn"), "a job on another card can't be picked");
const search = esr.querySelector(".job-search");
search.value = "range";
search.dispatchEvent(new w.Event("input"));
rows = [...esr.querySelectorAll(".job-row")];
assert(rows.length === 1 && rows[0].textContent.includes("rangehood"), "search narrows the list");
search.value = "";
search.dispatchEvent(new w.Event("input"));
const ovenBox = esr.querySelector('.job-row input[data-job="oven"]');
ovenBox.checked = true;
ovenBox.dispatchEvent(new w.Event("change"));
await sleep(20);
const link = calls.find((c) => c.type.endsWith("cards/link_jobs"));
nodeAssert.deepEqual(link, { type: "household_fair_play/cards/link_jobs", card_id: "k", job_ids: ["oven"] });
assert(esr.querySelector(".chips .job-chip").textContent.includes("Clean the oven"), "linked job shows as a chip in the editor");
assert(esr.querySelector(".chips .job-chip.overdue"), "an overdue job is flagged");

// Unlink with the cross.
esr.querySelector(".chip-x").click();
await sleep(20);
nodeAssert.deepEqual(calls.filter((c) => c.type.endsWith("cards/link_jobs")).pop().job_ids, []);
ovenBox.checked = true;
ovenBox.dispatchEvent(new w.Event("change"));
await sleep(20);
editor().shadowRoot.querySelector(".done").click();
await sleep(50);

// The board tile shows the chip and the overdue count.
const kitchenTile = sr.querySelector('.fp-card[data-id="k"]');
assert(kitchenTile.querySelector(".overdue-note").textContent === "1 overdue", "the card says how many of its jobs are overdue");

// Tapping a chip opens the job: Jobs' own sheet when its card API is there...
let opened = null;
class FakeTile extends w.HTMLElement {
  static apiVersion = 1;
  static async openJob(_hass, id) { opened = id; return true; }
}
w.customElements.define("household-job-tile", FakeTile);
kitchenTile.querySelector(".job-chip").click();
await sleep(10);
assert(opened === "oven", "chip opens the job through the Jobs card API");
assert(!editor(), "tapping a chip doesn't open the card");

// ...and Home Assistant's details otherwise.
FakeTile.openJob = async () => false;
let moreInfo = null;
w.addEventListener("hass-more-info", (ev) => { moreInfo = ev.detail.entityId; });
sr.querySelector('.fp-card[data-id="g"] .job-chip').click();
await sleep(10);
assert(moreInfo === "sensor.mow_lawn", "falls back to the job's entity details");

// A job renamed in Jobs shows its new name.
hass = { ...hass, states: { ...hass.states, "sensor.mow_lawn": job("mow", "Mow the lawn", "Outside") } };
el.hass = hass;
await sleep(10);
assert(sr.querySelector('.fp-card[data-id="g"] .job-chip').textContent === "Mow the lawn", "chips follow changes in Jobs");
