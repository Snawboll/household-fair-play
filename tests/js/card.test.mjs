import { test } from "node:test";
import assert from "node:assert/strict";

import {
  UNASSIGNED,
  applyMove,
  buildColumns,
  dropIndex,
  initials,
  personName,
  stepCounts,
  stepsToText,
  textToSteps,
  typeLabel,
} from "../../custom_components/household_fair_play/frontend/fair-play-card.js";

const people = ["person.alex", "person.sam"];
const card = (id, owner, position, extra = {}) => ({ id, owner, position, ...extra });

test("columns: one per person in order, then the unassigned deck", () => {
  const columns = buildColumns(people, [
    card("b", "person.sam", 1),
    card("a", "person.sam", 0),
    card("c", null, 0),
    card("d", "person.gone", 0),
  ]);
  assert.deepEqual(
    columns.map((c) => c.key),
    ["person.alex", "person.sam", UNASSIGNED],
  );
  assert.deepEqual(columns[1].cards.map((c) => c.id), ["a", "b"]);
  // A card held by someone no longer set up shows in the deck.
  assert.deepEqual(columns[2].cards.map((c) => c.id), ["c", "d"]);
});

test("columns: the deck can be hidden", () => {
  const columns = buildColumns(people, [], { showUnassigned: false });
  assert.deepEqual(columns.map((c) => c.key), people);
});

test("applyMove: between columns renumbers both", () => {
  const cards = [
    card("a", "person.alex", 0),
    card("b", "person.alex", 1),
    card("c", "person.sam", 0),
  ];
  const next = applyMove(cards, people, "a", "person.sam", 0);
  const cols = buildColumns(people, next);
  assert.deepEqual(cols[0].cards.map((c) => [c.id, c.position]), [["b", 0]]);
  assert.deepEqual(cols[1].cards.map((c) => [c.id, c.position]), [["a", 0], ["c", 1]]);
  // The original list is untouched.
  assert.equal(cards[0].owner, "person.alex");
});

test("applyMove: within a column and to the end", () => {
  const cards = [card("a", null, 0), card("b", null, 1), card("c", null, 2)];
  let next = applyMove(cards, people, "a", null, 2);
  assert.deepEqual(buildColumns(people, next)[2].cards.map((c) => c.id), ["b", "c", "a"]);
  next = applyMove(cards, people, "c", null, null);
  assert.deepEqual(buildColumns(people, next)[2].cards.map((c) => c.id), ["a", "b", "c"]);
  next = applyMove(cards, people, "b", null, 99);
  assert.deepEqual(buildColumns(people, next)[2].cards.map((c) => c.id), ["a", "c", "b"]);
});

test("applyMove: unknown card leaves cards alone", () => {
  const cards = [card("a", null, 0)];
  assert.equal(applyMove(cards, people, "zzz", null, 0), cards);
});

test("dropIndex finds the gap under the pointer", () => {
  const mids = [10, 30, 50];
  assert.equal(dropIndex(mids, 0), 0);
  assert.equal(dropIndex(mids, 20), 1);
  assert.equal(dropIndex(mids, 49), 2);
  assert.equal(dropIndex(mids, 80), 3);
  assert.equal(dropIndex([], 5), 0);
});

test("steps round-trip through text, dropping blank lines", () => {
  assert.deepEqual(textToSteps("  Check the bin \n\n Wheel it out\r\n"), ["Check the bin", "Wheel it out"]);
  assert.equal(stepsToText(["One", "Two"]), "One\nTwo");
  assert.equal(stepsToText(undefined), "");
  assert.deepEqual(textToSteps(""), []);
});

test("stepCounts covers noticing, planning and doing", () => {
  const counts = stepCounts({ noticing: ["a"], planning: [], doing: ["b", "c"] });
  assert.deepEqual(counts.map((c) => [c.key, c.count]), [["noticing", 1], ["planning", 0], ["doing", 2]]);
});

test("names fall back sensibly", () => {
  const hass = { states: { "person.alex": { attributes: { friendly_name: "Alex Example" } } } };
  assert.equal(personName(hass, "person.alex"), "Alex Example");
  assert.equal(personName(hass, "person.sam_jones"), "Sam jones");
  assert.equal(personName(hass, null), "Unassigned");
  assert.equal(initials("Alex Example"), "AE");
  assert.equal(typeLabel("project"), "Project");
  assert.equal(typeLabel("whatever"), "Daily or weekly");
});

test("ratings: labels and spotting a difference", async () => {
  const { ratingLabel, ratingsDiffer } = await import(
    "../../custom_components/household_fair_play/frontend/fair-play-card.js"
  );
  assert.equal(ratingLabel("heavy"), "Heavy");
  assert.equal(ratingLabel(undefined), "Not rated");
  assert.equal(ratingsDiffer({ ratings: { "person.alex": "heavy", "person.sam": "light" } }, people), true);
  assert.equal(ratingsDiffer({ ratings: { "person.alex": "heavy", "person.sam": "heavy" } }, people), false);
  assert.equal(ratingsDiffer({ ratings: { "person.alex": "heavy" } }, people), false);
  // Ratings from someone no longer on the board don't count.
  assert.equal(ratingsDiffer({ ratings: { "person.alex": "heavy", "person.gone": "light" } }, people), false);
});

test("jobs: read from the Jobs integration's sensors, by platform", async () => {
  const { jobsFromHass, unlinkedJobs, groupByRoom, filterJobs, jobCardMap } = await import(
    "../../custom_components/household_fair_play/frontend/fair-play-card.js"
  );
  const hass = {
    entities: {
      "sensor.clean_the_oven": { platform: "household_management" },
      "sensor.mow_lawn": { platform: "household_management" },
      "sensor.household_sessions": { platform: "household_management" },
      "sensor.lookalike": { platform: "something_else" },
    },
    states: {
      "sensor.clean_the_oven": { state: "due", attributes: { job_id: "oven", kind: "recurring", friendly_name: "Clean the oven", room: "Kitchen", overdue: true } },
      "sensor.mow_lawn": { state: "done", attributes: { job_id: "mow", kind: "recurring", friendly_name: "Mow lawn", room: "Outside" } },
      "sensor.household_sessions": { state: "0", attributes: { sessions: [] } },
      "sensor.lookalike": { state: "due", attributes: { job_id: "fake", kind: "recurring", friendly_name: "Not a job" } },
    },
  };
  const jobs = jobsFromHass(hass);
  assert.deepEqual(jobs.map((j) => j.job_id), ["oven", "mow"]);
  assert.equal(jobs[0].overdue, true);
  const cards = [{ id: "c1", title: "Kitchen", linked_jobs: ["oven"] }];
  assert.equal(jobCardMap(cards).get("oven").id, "c1");
  assert.deepEqual(unlinkedJobs(jobs, cards).map((j) => j.job_id), ["mow"]);
  assert.deepEqual(groupByRoom(jobs).map((g) => g.room), ["Kitchen", "Outside"]);
  assert.deepEqual(filterJobs(jobs, "out").map((j) => j.job_id), ["mow"]);
  assert.deepEqual(filterJobs(jobs, "clean kitchen").map((j) => j.job_id), ["oven"]);
});
