// The phone's Back button closes an open card or menu instead of leaving the
// page, and closing them another way leaves no extra history behind.
import nodeAssert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<!doctype html><body></body>`, { pretendToBeVisual: true, url: "https://ha.example/fair-play" });
const w = dom.window;
for (const k of ["HTMLElement", "customElements", "document", "Node", "Element", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "navigator", "history"]) {
  try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k] }); }
}
globalThis.window = w;
w.ResizeObserver = globalThis.ResizeObserver = class { observe() {} disconnect() {} };
await import("../../custom_components/household_fair_play/frontend/fair-play-card.js");

const people = ["person.alex"];
const cards = [{ id: "c1", title: "Bins", card_type: "regular", owner: null, position: 0, noticing: [], planning: [], doing: [], minimum_standard: "", notes: "", ratings: {} }];
const calls = [];
const subs = [];
const push = () => subs.forEach((cb) => cb({ people, me: null, reveal_ratings: false, cards: structuredClone(cards) }));
const hass = {
  user: { id: "u1" },
  states: { "person.alex": { attributes: { friendly_name: "Alex" } } },
  connection: { subscribeMessage: async (cb) => { subs.push(cb); setTimeout(push); return () => {}; } },
  callWS: async (m) => {
    calls.push(m);
    if (m.type.endsWith("cards/update")) { Object.assign(cards[0], { notes: m.notes }); push(); return { card: structuredClone(cards[0]) }; }
    if (m.type.endsWith("cards/create")) { const c = { ...cards[0], ...m, id: "c" + (cards.length + 1) }; cards.push(c); push(); return { card: c }; }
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
const startUrl = w.location.href;

// Back closes an open card, and saves what was typed.
sr.querySelector(".fp-card").click();
await sleep(20);
assert(editor(), "card opened");
const notes = editor().shadowRoot.querySelectorAll("textarea")[3];
notes.value = "Typed before Back";
notes.dispatchEvent(new w.Event("input"));
w.history.back();
await sleep(50);
assert(!editor(), "Back closes the card");
assert(w.location.href === startUrl, "the page behind stays where it was");
assert(calls.some((c) => c.type.endsWith("cards/update") && c.notes === "Typed before Back"), "Back still saves the change");

// Done closes it and takes its history entry away again.
sr.querySelector(".fp-card").click();
await sleep(20);
editor().shadowRoot.querySelector(".done").click();
await sleep(50);
assert(!editor(), "Done closes the card");
assert(!(w.history.state && w.history.state.fairPlayLayer), "no history entry is left behind");

// Back throws away a new card's form.
sr.querySelector(".add-btn").click();
await sleep(20);
const t = editor().shadowRoot.querySelector("input.title");
t.value = "Half typed";
t.dispatchEvent(new w.Event("input"));
w.history.back();
await sleep(50);
assert(!editor(), "Back closes the new card form");
assert(!calls.some((c) => c.type.endsWith("cards/create")), "and saves nothing");

// Back closes the menu.
sr.querySelector(".menu-btn").click();
await sleep(20);
assert(document.querySelector("fair-play-menu"), "menu open");
w.history.back();
await sleep(50);
assert(!document.querySelector("fair-play-menu"), "Back closes the menu");

// A menu item that opens the card leaves exactly one entry: Back then closes the card.
sr.querySelector(".menu-btn").click();
await sleep(20);
[...document.querySelector("fair-play-menu").shadowRoot.querySelectorAll(".item")].find((b) => b.textContent === "Edit").click();
await sleep(500);
assert(editor() && !document.querySelector("fair-play-menu"), "Edit from the menu opens the card");
w.history.back();
await sleep(50);
assert(!editor(), "one Back closes it");
assert(w.location.href === startUrl, "still on the same page");
assert(w.history.state === null || !w.history.state.fairPlayLayer, "history is back where it started");
