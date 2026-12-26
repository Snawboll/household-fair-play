// Browser-like checks of the card in jsdom, with a fake Home Assistant.
// jsdom has no layout, so the drag test fakes card positions.
import nodeAssert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<!doctype html><body></body>`, { pretendToBeVisual: true });
const w = dom.window;
for (const k of ["HTMLElement","customElements","document","Node","Element","getComputedStyle","requestAnimationFrame","cancelAnimationFrame","navigator"]) {
  try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k] }); }
}
globalThis.window = w;
w.ResizeObserver = globalThis.ResizeObserver = class { observe(){} disconnect(){} };
const mod = await import("../../custom_components/household_fair_play/frontend/fair-play-card.js");
const { applyMove } = mod;

// Fake server
let people = ["person.alex", "person.sam"];
let cards = []; let n = 0; const subs = [];
const push = () => subs.forEach((cb) => cb({ people, cards: structuredClone(cards) }));
const calls = [];
const hass = {
  user: { id: "u1" },
  states: { "person.alex": { attributes: { friendly_name: "Alex", user_id: "u1" } }, "person.sam": { attributes: { friendly_name: "Sam" } } },
  connection: { subscribeMessage: async (cb) => { subs.push(cb); setTimeout(push); return () => {}; } },
  callWS: async (m) => {
    calls.push(m);
    const t = m.type.split("/").slice(1).join("/");
    if (t === "cards/create") { const c = { id: "c" + ++n, title: m.title || "", card_type: "regular", owner: m.owner ?? null, position: cards.filter(x => x.owner === (m.owner ?? null)).length, noticing: [], planning: [], doing: [], minimum_standard: "", notes: "", linked_jobs: [] }; cards.push(c); push(); return { card: structuredClone(c) }; }
    if (t === "cards/update") { const c = cards.find(x => x.id === m.card_id); for (const [k, v] of Object.entries(m)) if (!["type","id","card_id"].includes(k)) c[k] = v; push(); return { card: structuredClone(c) }; }
    if (t === "cards/move") { cards = applyMove(cards, people, m.card_id, m.owner, m.index); push(); return { card: cards.find(x => x.id === m.card_id) }; }
    if (t === "cards/duplicate") { const o = cards.find(x => x.id === m.card_id); const c = { ...structuredClone(o), id: "c" + ++n, title: o.title + " (copy)" }; cards.push(c); push(); return { card: c }; }
    if (t === "cards/delete") { cards = cards.filter(x => x.id !== m.card_id); push(); return null; }
    throw new Error("unknown " + m.type);
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = document.createElement("fair-play-card");
el.setConfig({});
document.body.append(el);
el.hass = hass;
await sleep(20);
const sr = el.shadowRoot;
const assert = (c, m) => nodeAssert.ok(c, m);
assert(sr.querySelectorAll(".column").length === 3, "three columns");
assert(sr.querySelector(".column .name").textContent.includes("Alex") && sr.querySelector(".me"), "Alex column marked as you");
// Create in Sam's column via +
sr.querySelectorAll(".add-btn")[1].click();
await sleep(20);
let editor = document.querySelector("fair-play-editor");
assert(editor, "editor opened on new card");
const esr = editor.shadowRoot;
const title = esr.querySelector("input.title");
title.value = "Bins"; title.dispatchEvent(new w.Event("input"));
const doing = esr.querySelector(".doing textarea");
doing.value = "Wheel out\n\nBring back\n"; doing.dispatchEvent(new w.Event("input"));
await sleep(700);
const upd = calls.filter(c => c.type.endsWith("update")).pop();
assert(upd && upd.title === "Bins" && JSON.stringify(upd.doing) === '["Wheel out","Bring back"]', "autosave sends title and steps");
// Project type
esr.querySelectorAll(".seg")[1].click(); await sleep(20);
assert(cards[0].card_type === "project", "type toggle saves");
// owner select
const sel = esr.querySelector("select.owner"); sel.value = "__unassigned__"; sel.dispatchEvent(new w.Event("change")); await sleep(20);
assert(cards[0].owner === null, "owner select moves card to deck");
// Done closes
esr.querySelector(".done").click(); await sleep(20);
assert(!document.querySelector("fair-play-editor"), "Done closes editor");
assert(sr.querySelector(".unassigned .fp-card .title").textContent === "Bins", "card shows in deck");
assert(sr.querySelector(".unassigned .fp-card.project"), "project styling");
// Menu: move to Alex
sr.querySelector(".fp-card .menu-btn").click(); await sleep(20);
let menu = document.querySelector("fair-play-menu");
const items = [...menu.shadowRoot.querySelectorAll(".item")].map(b => b.textContent);
assert(items.includes("Move to Alex") && items.includes("Move to Sam") && items.includes("Duplicate"), "menu items: " + items.join(", "));
[...menu.shadowRoot.querySelectorAll(".item")].find(b => b.textContent === "Move to Alex").click(); await sleep(20);
assert(cards[0].owner === "person.alex", "menu moves to Alex");
// Duplicate via menu opens editor on copy
sr.querySelector(".fp-card .menu-btn").click(); await sleep(10);
menu = document.querySelector("fair-play-menu");
[...menu.shadowRoot.querySelectorAll(".item")].find(b => b.textContent === "Duplicate").click(); await sleep(30);
editor = document.querySelector("fair-play-editor");
assert(editor && editor.shadowRoot.querySelector("input.title").value === "Bins (copy)", "duplicate opens copy");
// remote change syncs into open editor (not focused field)
const copyId = editor.cardId;
await hass.callWS({ type: "household_fair_play/cards/update", card_id: copyId, notes: "From other phone" }); await sleep(10);
assert(editor.shadowRoot.querySelectorAll("textarea")[3].value === "From other phone", "remote edit shows in editor");
// Delete needs two taps
const del = editor.shadowRoot.querySelector(".danger"); del.click(); await sleep(5);
assert(cards.length === 2, "first tap arms delete");
del.click(); await sleep(20);
assert(cards.length === 1 && !document.querySelector("fair-play-editor"), "second tap deletes");
// Click card opens editor; deleted elsewhere closes it
sr.querySelector(".fp-card").click(); await sleep(10);
editor = document.querySelector("fair-play-editor");
assert(editor, "tap card opens editor");
await hass.callWS({ type: "household_fair_play/cards/delete", card_id: editor.cardId }); await sleep(10);
assert(!document.querySelector("fair-play-editor"), "editor closes when card deleted elsewhere");
// XSS
await hass.callWS({ type: "household_fair_play/cards/create", title: "<img src=x onerror=alert(1)>" }); await sleep(10);
assert(!sr.querySelector(".fp-card img") && sr.querySelector(".fp-card .title").textContent.startsWith("<img"), "titles are text, not HTML");
// Panel
const panel = document.createElement("fair-play-panel"); document.body.append(panel); panel.hass = hass; panel.narrow = true; await sleep(20);
assert(panel.shadowRoot.querySelector("fair-play-card").shadowRoot.querySelectorAll(".column").length === 3, "panel shows the board");
// Not loaded error
const el2 = document.createElement("fair-play-card"); el2.setConfig({}); document.body.append(el2);
el2.hass = { ...hass, connection: { subscribeMessage: async () => { throw { code: "not_loaded", message: "x" }; } } }; await sleep(10);
assert(el2.shadowRoot.querySelector(".message").textContent.includes("isn't set up"), "not-set-up message");
