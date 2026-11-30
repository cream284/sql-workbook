import assert from "node:assert/strict";
import { test } from "node:test";
import { carryOverPrefix, isExamDay } from "../src/server/courses.ts";

test("exam days belong to the selected course", () => {
  assert.equal(isExamDay("30", "15"), true);
  assert.equal(isExamDay("60", "15"), false);
  assert.equal(isExamDay("30", "30"), true);
  assert.equal(isExamDay("60", "30"), true);
  assert.equal(isExamDay("60", "60"), true);
});

test("completed equivalencies stop at the first gap and exclude legacy exams", () => {
  const coverage = { 1: ["1", "3"], 2: ["2"], 3: ["4"], 15: ["5"], 30: ["6"] };
  assert.deepEqual(carryOverPrefix(["1", "3"], coverage), ["1"]);
  assert.deepEqual(carryOverPrefix(["1", "2", "3", "15", "30"], coverage), ["1", "2", "3", "4"]);
});

test("carrying progress cannot complete or skip the expanded midterm", () => {
  const covered = Array.from({ length: 60 }, (_, index) => String(index + 1));
  assert.deepEqual(carryOverPrefix(["1"], { 1: covered }), covered.slice(0, 29));
});
