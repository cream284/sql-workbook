import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  advanceReviews,
  assembleCards,
  dueConcepts,
  gradeQuestion,
  learningStreak,
  localDay,
  matchesSqlEvidence,
} from "../src/server/learning.ts";

test("Seoul review days change at the local midnight, including across years", () => {
  assert.equal(localDay(new Date("2026-12-31T14:59:59.999Z")), "2026-12-31");
  assert.equal(localDay(new Date("2026-12-31T15:00:00.000Z")), "2027-01-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("the current streak survives until a full day passes without learning", () => {
  const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-30"];
  assert.equal(learningStreak(days, "2026-12-31"), 3);
  assert.equal(learningStreak(days, "2027-01-01"), 0);
});

test("recall uses dates when actually reviewed, resets on error, and ignores same-day correction", () => {
  const question = id => ({ id, concept: "counts", covers: [] });
  const apply = (current, id, correct, today) =>
    advanceReviews(current, [question(id)], [{ id, concept: "counts", correct }], today, true);
  let state = apply({}, "intro", true, "2026-12-01");
  assert.equal(state.counts.due, "2026-12-02");
  assert.deepEqual(dueConcepts(state, "2026-12-01"), []);
  assert.equal(dueConcepts(state, "2026-12-03")[0][0], "counts");
  assert.deepEqual(advanceReviews(state, [question("later-lesson")],
    [{ id: "later-lesson", concept: "counts", correct: true }], "2026-12-03"), state);
  state = apply(state, "variant-a", true, "2026-12-03");
  assert.equal(state.counts.due, "2026-12-06");
  state = apply(state, "variant-b", true, "2026-12-06");
  assert.equal(state.counts.due, "2026-12-13");
  state = apply(state, "variant-a", true, "2026-12-13");
  assert.equal(state.counts.due, "2026-12-27");
  state = apply(state, "variant-b", false, "2026-12-27");
  assert.equal(state.counts.due, "2026-12-28");
  assert.equal(state.counts.rung, 0);
  assert.equal(state.counts.incorrect, true);
  assert.deepEqual(apply(state, "variant-b", true, "2026-12-27"), state);
});

test("SQL comparison preserves duplicate counts, NULLs, value types, and explicit order across fixtures", () => {
  const expected = [[[null, 2], [null, 2], ["a", 1]], []];
  const reversed = [[["a", 1], [null, 2], [null, 2]], []];
  assert.equal(matchesSqlEvidence(reversed, expected, false), true);
  assert.equal(matchesSqlEvidence(reversed, expected, true), false);
  assert.equal(matchesSqlEvidence([expected[0]], expected, false), false);
  assert.equal(matchesSqlEvidence([[[null, 2], ["a", 1], ["a", 1]], []], expected, false), false);
  assert.equal(matchesSqlEvidence([[[null, 2], ["NULL", 2], ["a", 1]], []], expected, false), false);
  assert.equal(matchesSqlEvidence([[[null, 2], [null, "2"], ["a", 1]], []], expected, false), false);
});

test("SQL submission requires a query, and choice index zero is a valid answer", () => {
  const question = { id: "q", concept: "counts", explanation: "Example", type: "sql", sql: "SELECT 1" };
  const evidence = [[[1]]];
  assert.equal(gradeQuestion(question, { sql: "SELECT 1", evidence }, evidence).correct, true);
  assert.equal(gradeQuestion(question, { sql: " ", evidence }, evidence).correct, false);
  assert.equal(gradeQuestion({ ...question, type: "choice", answer: 0 }, { choice: 0 }).correct, true);
});

test("beginner feedback explains only the chosen misconception in eligible wrong answers", () => {
  const question = {
    id: "q", type: "choice", concept: "alias", answer: 0, explanation: "An alias changes the heading.",
    optionFeedback: ["", "The stored value does not change.", "The table name stays the same."],
  };
  const incorrect = gradeQuestion(question, { choice: 2 }, undefined, true);
  assert.equal(incorrect.correct, false);
  assert.equal(incorrect.misconception, question.optionFeedback[2]);
  assert.equal(incorrect.explanation, question.explanation);
  assert.equal(gradeQuestion(question, { choice: 0 }, undefined, true).misconception, undefined);
  assert.equal(gradeQuestion(question, undefined, undefined, true).misconception, undefined);
  assert.equal(gradeQuestion(question, { choice: 2 }).misconception, undefined);
});

const cardQuestion = {
  id: "cards",
  concept: "where",
  explanation: "Example",
  type: "cards",
  mode: "multi",
  cards: [
    { id: "selected", sql: "id", label: "id" },
    { id: "filter", sql: "status = 'paid'", label: "Paid" },
    { id: "alternate", sql: "status IN ('paid')", label: "Paid via IN" },
  ],
  slots: [
    { label: "Pick the column", prefix: "SELECT ", suffix: " FROM orders", stage: "Read" },
    { label: "Pick the condition", prefix: "WHERE ", stage: "Filter" },
  ],
  sql: "SELECT id FROM orders WHERE status = 'paid'",
  solutionCards: ["selected", "filter"],
};

test("card assembly includes slot scaffolding and rejects invalid placements", () => {
  assert.equal(assembleCards(cardQuestion, ["selected", "filter"]), cardQuestion.sql);
  assert.equal(assembleCards(cardQuestion, ["selected", null]), null);
  assert.equal(assembleCards(cardQuestion, ["selected", "unknown"]), null);
  assert.equal(assembleCards(cardQuestion, ["selected", "selected"]), null);
  assert.equal(assembleCards(cardQuestion, ["filter"]), null);
});

test("card grading accepts equivalent results but requires a complete unique placement", () => {
  const expected = [[[1], [2]], [[3]]];
  assert.equal(gradeQuestion(cardQuestion, { cards: ["selected", "alternate"], evidence: expected }, expected).correct, true);
  assert.equal(gradeQuestion(cardQuestion, { cards: ["selected", "alternate"], evidence: [[[2]], [[3]]] }, expected).correct, false);
  assert.equal(gradeQuestion(cardQuestion, { cards: ["selected", null], evidence: expected }, expected).correct, false);
});

test("card grading enforces a requested result column name even when row values match", () => {
  const question = {
    ...cardQuestion,
    cards: [
      { id: "expected", sql: "order_status" },
      { id: "different", sql: "status" },
    ],
    slots: [{ prefix: "SELECT status AS ", suffix: " FROM orders", requiredSql: "order_status" }],
    sql: "SELECT status AS order_status FROM orders",
  };
  const evidence = [[["paid"], ["pending"]]];
  assert.equal(gradeQuestion(question, { cards: ["expected"], evidence }, evidence).correct, true);
  assert.equal(gradeQuestion(question, { cards: ["different"], evidence }, evidence).correct, false);
});
