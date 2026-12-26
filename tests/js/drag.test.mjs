// Browser-like checks of the card in jsdom, with a fake Home Assistant.
// jsdom has no layout, so the drag test fakes card positions.
import nodeAssert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<!doctype html><body></body>`, { pretendToBeVisual: true });
const w = dom.window;
for (const k of ["HTMLElement","customElements","document","Node","Element","getComputedStyle","requestAnimationFrame","cancelAnimationFrame","navigator"]) { try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k] }); } }
globalThis.window = w; w.ResizeObserver = globalThis.ResizeObserver = class { observe(){} disconnect(){} };
const { applyMove } = await import("../../custom_components/household_fair_play/frontend/fair-play-card.js");
let people = ["person.alex", "person.sam"];
let cards = [
  { id: "a", title: "A", owner: "person.alex", position: 0, card_type: "regular" },
  { id: "b", title: "B", owner: "person.alex", position: 1, card_type: "regular" },
  { id: "c", title: "C", owner: "person.sam", position: 0, card_type: "regular" },
];
const subs = []; const calls = [];
const push = () => subs.forEach((cb) => cb({ people, cards: structuredClone(cards) }));
const hass = { user: { id: "u" }, states: {}, connection: { subscribeMessage: async (cb) => { subs.push(cb); setTimeout(push); return () => {}; } },
  callWS: async (m) => { calls.push(m); cards = applyMove(cards, people, m.card_id, m.owner, m.index); push(); return { card: {} }; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = document.createElement("fair-play-card"); el.setConfig({}); document.body.append(el); el.hass = hass; await sleep(20);
const sr = el.shadowRoot;
// fake layout: columns side by side 300px wide; cards 50px tall starting y=100
const layout = () => {
  sr.querySelectorAll(".column").forEach((col, ci) => {
    col.querySelectorAll(".fp-card").forEach((card, i) => {
      card.getBoundingClientRect = () => ({ left: ci * 300, top: 100 + i * 60, width: 280, height: 50, right: ci * 300 + 280, bottom: 150 + i * 60 });
    });
  });
};
layout();
sr.elementFromPoint = (x, y) => { const col = sr.querySelectorAll(".column")[Math.floor(x / 300)]; return col ? col.querySelector(".list") : null; };
const fire = (target, type, x, y, pointerType) => {
  const ev = new w.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, button: 0, cancelable: true });
  Object.defineProperty(ev, "pointerId", { value: 1 }); Object.defineProperty(ev, "pointerType", { value: pointerType });
  target.dispatchEvent(ev);
};
const assert = (c, m) => nodeAssert.ok(c, m);

// Touch drag from handle: A (Alex, idx0) to Sam after C
let handle = sr.querySelector('.fp-card[data-id="a"] .handle');
fire(handle, "pointerdown", 10, 110, "touch");
fire(w, "pointermove", 20, 120, "touch");
assert(sr.querySelector(".ghost") && sr.querySelector(".placeholder"), "drag starts with ghost and placeholder");
fire(w, "pointermove", 350, 200, "touch");
fire(w, "pointerup", 350, 200, "touch");
await sleep(20);
let m = calls.pop();
assert(m && m.card_id === "a" && m.owner === "person.sam" && m.index === 1, "touch drag moves A to Sam at index 1: " + JSON.stringify(m));
assert(!sr.querySelector(".ghost") && !sr.querySelector(".placeholder"), "ghost cleaned up");

// Touch on card body (not handle) does not drag
layout();
fire(sr.querySelector('.fp-card[data-id="b"] .title'), "pointerdown", 10, 110, "touch");
fire(w, "pointermove", 350, 200, "touch");
assert(!sr.querySelector(".ghost"), "touch on card body scrolls instead of dragging");
fire(w, "pointerup", 350, 200, "touch");

// Mouse drag from body to deck (x=650), top
layout();
fire(sr.querySelector('.fp-card[data-id="b"] .title'), "pointerdown", 10, 110, "mouse");
fire(w, "pointermove", 650, 90, "mouse");
fire(w, "pointerup", 650, 90, "mouse");
await sleep(20);
m = calls.pop();
assert(m && m.card_id === "b" && m.owner === null && m.index === 0, "mouse drag to deck: " + JSON.stringify(m));
// click after drag suppressed (no editor)
assert(!document.querySelector("fair-play-editor"), "no editor after drag");

// Escape cancels
layout();
fire(sr.querySelector('.fp-card[data-id="c"] .handle'), "pointerdown", 310, 110, "mouse");
fire(w, "pointermove", 650, 90, "mouse");
w.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
fire(w, "pointerup", 650, 90, "mouse");
await sleep(10);
assert(calls.length === 0 && !sr.querySelector(".ghost"), "Escape cancels the drag");

// Drop in same spot: no call
layout();
fire(sr.querySelector('.fp-card[data-id="c"] .handle'), "pointerdown", 310, 110, "mouse");
fire(w, "pointermove", 320, 115, "mouse");
fire(w, "pointerup", 320, 115, "mouse");
await sleep(10);
assert(calls.length === 0, "dropping where it started does nothing");
