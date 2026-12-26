// The rating select and the shared "Reveal weights" switch, in jsdom with a
// fake server that hides other people's ratings the way the real one does.
import nodeAssert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<!doctype html><body></body>`, { pretendToBeVisual: true });
const w = dom.window;
for (const k of ["HTMLElement", "customElements", "document", "Node", "Element", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "navigator"]) {
  try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k] }); }
}
globalThis.window = w;
w.ResizeObserver = globalThis.ResizeObserver = class { observe() {} disconnect() {} };
await import("../../custom_components/household_fair_play/frontend/fair-play-card.js");

const people = ["person.alex", "person.sam"];
let reveal = false;
const card = { id: "c1", title: "Laundry", card_type: "regular", owner: null, position: 0, noticing: [], planning: [], doing: [], minimum_standard: "", notes: "", ratings: { "person.sam": "light" } };
const subs = [];
const calls = [];
const view = () => {
  const ratings = reveal ? { ...card.ratings } : card.ratings["person.alex"] ? { "person.alex": card.ratings["person.alex"] } : {};
  return { ...card, ratings, rated_count: Object.keys(card.ratings).length };
};
const push = () => subs.forEach((cb) => cb({ people, me: "person.alex", reveal_ratings: reveal, cards: [view()] }));
const hass = {
  user: { id: "u1" },
  states: { "person.alex": { attributes: { friendly_name: "Alex Example", user_id: "u1" } }, "person.sam": { attributes: { friendly_name: "Sam Sample" } } },
  connection: { subscribeMessage: async (cb) => { subs.push(cb); setTimeout(push); return () => {}; } },
  callWS: async (m) => {
    calls.push(m);
    if (m.type.endsWith("cards/rate")) {
      if (m.rating) card.ratings["person.alex"] = m.rating; else delete card.ratings["person.alex"];
      push();
      return { card: view() };
    }
    if (m.type.endsWith("board/reveal")) { reveal = m.reveal; push(); return { reveal_ratings: reveal }; }
    throw new Error(m.type);
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => nodeAssert.ok(c, m);

const el = document.createElement("fair-play-card");
el.setConfig({});
document.body.append(el);
el.hass = hass;
await sleep(20);
const sr = el.shadowRoot;

assert(!sr.querySelector(".rating-chip"), "Sam's rating is not shown while hidden");
assert(sr.querySelector(".rated-count").textContent === "Rated 1 of 2", "shows how many have rated");

sr.querySelector(".fp-card").click();
await sleep(10);
const editor = document.querySelector("fair-play-editor");
const select = editor.shadowRoot.querySelector("select.rating");
assert(select && !select.disabled && select.value === "", "editor has an empty My rating select");
select.value = "heavy";
select.dispatchEvent(new w.Event("change"));
await sleep(10);
const rate = calls.find((c) => c.type.endsWith("cards/rate"));
assert(rate && rate.rating === "heavy" && !("person" in rate), "rating sends only the card and rating, never a person");
editor.shadowRoot.querySelector(".done").click();
await sleep(10);

assert(sr.querySelector(".rating-chip").textContent === "You: Heavy", "your own rating shows on the card");
assert(sr.querySelector(".rated-count").textContent === "Rated 2 of 2", "count goes up");

sr.querySelector(".reveal-btn").click();
await sleep(10);
assert(reveal === true, "reveal switch is shared through the server");
const chips = [...sr.querySelectorAll(".rating-chip")].map((c) => c.textContent);
nodeAssert.deepEqual(chips, ["AE Heavy", "SS Light"]);
assert(sr.querySelector(".ratings.differ") && sr.querySelector(".differ-note"), "different ratings are highlighted");
assert(sr.querySelector(".reveal-btn").textContent.includes("Hide weights"), "button now hides");

sr.querySelector(".reveal-btn").click();
await sleep(10);
assert(!sr.querySelector(".ratings.revealed"), "hidden again");

// Someone not on the board can't rate.
const el2 = document.createElement("fair-play-card");
el2.setConfig({ title: false });
document.body.append(el2);
el2.hass = { ...hass, connection: { subscribeMessage: async (cb) => { setTimeout(() => cb({ people, me: null, reveal_ratings: false, cards: [view()] })); return () => {}; } } };
await sleep(20);
assert(el2.shadowRoot.querySelector(".reveal-btn"), "reveal button shows even with no title");
el2.shadowRoot.querySelector(".fp-card").click();
await sleep(10);
const ed2 = document.querySelector("fair-play-editor");
assert(ed2.shadowRoot.querySelector("select.rating").disabled, "rating is disabled for someone not on the board");
