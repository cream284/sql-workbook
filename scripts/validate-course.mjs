import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import initSqlJs from "sql.js";
import { assembleCards, matchesSqlEvidence } from "../src/server/learning.ts";

const coursePath = resolve(process.argv[2] ?? ".private/course.json");
const expectedPath = resolve(dirname(coursePath), "expected.json");
const course = JSON.parse(await readFile(coursePath, "utf8"));
const midterm = { minutes: 30, questions: 12, sql: 6, cards: { choice: 4, assemble: 6, repair: 2, multi: 0 } };
const final = { minutes: 40, questions: 16, sql: 8, cards: { choice: 4, assemble: 8, repair: 0, multi: 4 } };

const standardPlan = {
  chapterEnds: [5, 10, 15, 20, 26, 30],
  regularMinutes: 15,
  synthesis: new Set([5, 10, 14, 20, 27, 28, 29]),
  synthesisMinutes: 20,
  exams: new Map([[15, midterm], [30, final]]),
  totalMinutes: 525,
};
const expandedPlan = {
  chapterEnds: [5, 10, 15, 20, 25, 30, 35, 40, 46, 52, 57, 60],
  regularMinutes: 10,
  synthesis: new Set([10, 20, 27, 29, 40, 46, 57, 59]),
  synthesisMinutes: 15,
  exams: new Map([[30, midterm], [60, final]]),
  totalMinutes: 690,
};

function nonempty(value, name) {
  assert(typeof value === "string" && value.trim(), `${name} is required`);
}

function validateCards(question, label) {
  assert(["assemble", "repair", "multi"].includes(question.mode), `${label} has an invalid card mode`);
  assert(Array.isArray(question.slots) && question.slots.length > 0, `${label} needs card slots`);
  assert(Array.isArray(question.cards) && question.cards.length >= question.slots.length, `${label} needs enough cards`);
  assert(Array.isArray(question.solutionCards), `${label} needs a reference placement`);
  assert(Array.isArray(question.hints) && question.hints.length > 0, `${label} needs a hint`);
  for (const hint of question.hints) nonempty(hint, `${label} hint`);
  if (question.guidance !== undefined) {
    nonempty(question.guidance?.opening, `${label} guidance opening`);
    assert(Array.isArray(question.guidance.slots) && question.guidance.slots.length === question.slots.length,
      `${label} guidance must cover every slot`);
    for (const line of question.guidance.slots) nonempty(line, `${label} slot guidance`);
    if (question.guidance.example !== undefined) {
      for (const phase of ["before", "action", "after"]) {
        nonempty(question.guidance.example?.[phase], `${label} worked example ${phase}`);
      }
    }
  }
  if (question.reference !== undefined) {
    assert(Array.isArray(question.reference), `${label} reference must be an array`);
    for (const line of question.reference) nonempty(line, `${label} reference`);
  }

  const cardIds = new Set();
  for (const card of question.cards) {
    nonempty(card?.id, `${label} card ID`);
    assert(!cardIds.has(card.id), `${label} has duplicate card IDs`);
    cardIds.add(card.id);
    nonempty(card.label, `${label} card label`);
    assert(/\p{Script=Hangul}/u.test(card.label), `${label} card label needs Korean text`);
    nonempty(card.sql, `${label} card SQL`);
    if (card.retired !== undefined) assert.equal(typeof card.retired, "boolean", `${label} invalid retired flag`);
    assert(!(card.retired && question.solutionCards.includes(card.id)), `${label} solution uses a retired card`);
  }
  const initialCards = new Set();
  const stages = new Set();
  let wrongInitial = false;
  for (const [index, slot] of question.slots.entries()) {
    nonempty(slot?.label, `${label} slot label`);
    if (slot.requiredSql !== undefined) nonempty(slot.requiredSql, `${label} required SQL Fragment`);
    for (const part of ["prefix", "suffix"]) {
      if (slot[part] !== undefined) assert.equal(typeof slot[part], "string", `${label} invalid slot ${part}`);
    }
    if (slot.initial !== undefined) {
      assert(cardIds.has(slot.initial) && !initialCards.has(slot.initial), `${label} has an invalid starting card`);
      initialCards.add(slot.initial);
      wrongInitial ||= slot.initial !== question.solutionCards[index];
    }
    if (slot.stage !== undefined) {
      nonempty(slot.stage, `${label} stage label`);
      stages.add(slot.stage);
    }
  }
  if (question.mode === "repair") assert(wrongInitial, `${label} needs a wrongly placed starting card`);
  if (question.mode === "multi") {
    assert(stages.size >= 2 && question.slots.every(slot => slot.stage), `${label} needs at least two named stages`);
  }
  if (question.walkthrough !== undefined) {
    nonempty(question.walkthrough?.prompt, `${label} walkthrough prompt`);
    const { steps } = question.walkthrough;
    assert(Array.isArray(steps) && steps.length === question.slots.length, `${label} walkthrough must cover each slot`);
    const coveredSlots = new Set();
    for (const step of steps) {
      assert(Number.isInteger(step?.slot) && step.slot >= 0 && step.slot < question.slots.length && !coveredSlots.has(step.slot),
        `${label} walkthrough contains an invalid or repeated slot`);
      coveredSlots.add(step.slot);
      assert.equal(step.cardId, question.solutionCards[step.slot], `${label} walkthrough card must match its slot`);
      nonempty(step.reason, `${label} walkthrough step reason`);
    }
  }
  nonempty(assembleCards(question, question.solutionCards), `${label} assembled solution`);
}

function register(questions, question, source, { useCards, optional = false }) {
  assert(question && typeof question === "object", `${source} has an invalid question`);
  const label = `${source}, question ${question.id ?? "(without id)"}`;
  nonempty(question.id, `${label} id`);
  assert(!questions.has(question.id), `${label} duplicates a question ID`);
  nonempty(question.concept, `${label} concept`);
  nonempty(question.prompt, `${label} prompt`);
  nonempty(question.explanation, `${label} explanation`);
  if (question.covers !== undefined) {
    assert(Array.isArray(question.covers), `${label} covers must be an array`);
    for (const concept of question.covers) nonempty(concept, `${label} covered concept`);
  }
  if (question.type === "choice") {
    assert(Array.isArray(question.options) && question.options.length >= 2, `${label} needs choices`);
    for (const option of question.options) nonempty(option, `${label} option`);
    assert.equal(new Set(question.options.map(option => option.trim())).size, question.options.length, `${label} has duplicate choices`);
    assert(Number.isInteger(question.answer) && question.answer >= 0 && question.answer < question.options.length, `${label} has an invalid correct choice`);
  } else if (question.type === "cards" || question.type === "sql") {
    if (question.type === "cards") {
      assert(useCards, `${label} introduces cards into a legacy version`);
      validateCards(question, label);
    } else {
      assert(!useCards || optional, `${label} requires free-text SQL`);
    }
    nonempty(question.sql, `${label} solution`);
    if (question.check !== undefined) nonempty(question.check, `${label} state check`);
    if (question.ordered !== undefined) assert.equal(typeof question.ordered, "boolean", `${label} ordered flag`);
  } else {
    assert.fail(`${label} has an unknown question type`);
  }
  questions.set(question.id, question);
}

function validateConceptVisual(visual, label) {
  nonempty(visual?.caption, `${label} illustration caption`);
  assert(Array.isArray(visual.steps) && visual.steps.length >= 2 && visual.steps.length <= 3,
    `${label} illustration requires two or three steps`);
  for (const step of visual.steps) {
    nonempty(step?.label, `${label} illustration step label`);
    if (step.note !== undefined) nonempty(step.note, `${label} illustration step note`);
    if (step.columns === undefined && step.rows === undefined) {
      nonempty(step.note, `${label} text-only illustration step`);
      continue;
    }
    assert(Array.isArray(step.columns) && step.columns.length > 0 && Array.isArray(step.rows),
      `${label} illustration table requires columns and rows`);
    for (const column of step.columns) nonempty(column, `${label} illustration column`);
    for (const row of step.rows) {
      assert(Array.isArray(row) && row.length === step.columns.length,
        `${label} illustration rows must match the columns`);
      assert(row.every(cell => cell === null || typeof cell === "string" || Number.isFinite(cell)),
        `${label} illustration contains an invalid cell`);
    }
  }
}

function validateExampleGuide(guide, example, label) {
  nonempty(guide?.caption, `${label} example guide caption`);
  assert(Array.isArray(guide.steps) && guide.steps.length >= 2 && guide.steps.length <= 4,
    `${label} example guide requires two to four steps`);
  const fragments = new Set();
  for (const step of guide.steps) {
    nonempty(step?.label, `${label} example guide step label`);
    nonempty(step?.effect, `${label} example guide step effect`);
    nonempty(step?.sql, `${label} example guide SQL fragment`);
    const offset = typeof example === "string" ? example.indexOf(step.sql) : -1;
    assert(offset >= 0 && example.indexOf(step.sql, offset + 1) === -1,
      `${label} example guide SQL must match one fragment in the executable example`);
    assert(!fragments.has(step.sql), `${label} example guide repeats a SQL fragment`);
    fragments.add(step.sql);
  }
}

function validateBeginnerLesson(lesson, label) {
  const { beginner } = lesson;
  nonempty(beginner?.goal, `${label} beginner goal`);
  assert(Array.isArray(beginner.glossary) && beginner.glossary.length >= 1 && beginner.glossary.length <= 4,
    `${label} needs one to four glossary terms`);
  const terms = new Set();
  for (const term of beginner.glossary) {
    nonempty(term?.sql, `${label} glossary SQL term`);
    nonempty(term?.label, `${label} glossary meaning`);
    const normalized = term.sql.trim().toLowerCase();
    assert(!terms.has(normalized), `${label} repeats a glossary term`);
    terms.add(normalized);
  }

  const normalizeSql = sql => sql.trim().replace(/;+$/, "").replace(/\s+/g, " ").trim().toLowerCase();
  const demo = normalizeSql(lesson.example);
  for (const question of lesson.questions) {
    const item = `${label}, question ${question.id}`;
    if (question.type === "cards") {
      assert.notEqual(normalizeSql(question.sql), demo, `${item} repeats the lesson's executable example`);
      assert(Array.isArray(question.guidedOptions) && question.guidedOptions.length === question.slots.length,
        `${item} guided choices must cover every slot`);
      const available = new Set(question.cards.filter(card => !card.retired).map(card => card.id));
      for (const [index, options] of question.guidedOptions.entries()) {
        assert(Array.isArray(options) && options.length >= 2 && options.length <= 4,
          `${item} slot ${index + 1} needs two to four guided choices`);
        assert(new Set(options).size === options.length && options.every(id => available.has(id)),
          `${item} slot ${index + 1} has a duplicate, missing, or retired guided choice`);
        assert(options.includes(question.solutionCards[index]),
          `${item} slot ${index + 1} excludes the canonical card`);
      }
    }
    if (question.type === "choice" && question.optionFeedback !== undefined) {
      assert(Array.isArray(question.optionFeedback) && question.optionFeedback.length === question.options.length,
        `${item} feedback must align with its choices`);
      for (const [index, feedback] of question.optionFeedback.entries()) {
        if (index === question.answer) assert.equal(typeof feedback, "string", `${item} correct-option feedback`);
        else nonempty(feedback, `${item} choice ${index + 1} explanation`);
      }
    }
  }
}

function collectQuestions(course, plan, requireBeginner) {
  const questions = new Map();
  const requiredConcepts = new Map();
  const reviewVariants = new Map();
  const { chapterEnds, exams, regularMinutes, synthesis, synthesisMinutes, totalMinutes } = plan;
  const days = chapterEnds.at(-1);

  nonempty(course.version, "Course version");
  const useCards = course.version !== "1";
  nonempty(course.seed, "Primary SQL seed");
  assert(Array.isArray(course.fixtures) && course.fixtures.length >= 2, "At least two grading fixtures are required");
  assert.equal(course.fixtures[0], course.seed, "First fixture must equal the practice seed");
  for (const fixture of course.fixtures) nonempty(fixture, "Grading fixture");
  assert.equal(new Set(course.fixtures.map(fixture => fixture.trim())).size, course.fixtures.length, "Grading fixtures must differ");
  assert(Array.isArray(course.lessons) && course.lessons.length === days, `Exactly ${days} lesson entries are required`);
  assert(Array.isArray(course.reviews), "Course reviews must be an array");
  let courseMinutes = 0;

  for (const [index, lesson] of course.lessons.entries()) {
    const day = index + 1;
    const label = `Day ${day}`;
    const exam = exams.get(day);
    courseMinutes += lesson.minutes;
    assert.equal(lesson.id, String(day), `${label} has an unexpected ID`);
    assert.equal(lesson.chapter, chapterEnds.findIndex(end => day <= end) + 1, `${label} has an unexpected chapter`);
    assert.equal(lesson.minutes, exam?.minutes ?? (synthesis.has(day) ? synthesisMinutes : regularMinutes),
      `${label} has an unexpected duration`);
    nonempty(lesson.title, `${label} title`);
    nonempty(lesson.summary, `${label} summary`);
    assert(Array.isArray(lesson.explanation), `${label} explanation must be an array`);
    for (const paragraph of lesson.explanation) nonempty(paragraph, `${label} explanation paragraph`);
    if (lesson.visual !== undefined) validateConceptVisual(lesson.visual, label);
    if (lesson.exampleGuide !== undefined) validateExampleGuide(lesson.exampleGuide, lesson.example, label);
    assert(Array.isArray(lesson.questions), `${label} questions must be an array`);
    for (const question of lesson.questions) register(questions, question, label, { useCards });
    if (lesson.challenge) register(questions, lesson.challenge, `${label} challenge`, { useCards, optional: true });
    const queryFormat = useCards ? "cards" : "sql";
    const queryCount = lesson.questions.filter(question => question.type === queryFormat).length;
    if (exam) {
      assert.equal(lesson.questions.length, exam.questions, `${label} has an unexpected exam item count`);
      if (useCards) {
        for (const [type, count] of Object.entries(exam.cards)) {
          const actual = lesson.questions.filter(question =>
            type === "choice" ? question.type === "choice" : question.type === "cards" && question.mode === type,
          ).length;
          assert.equal(actual, count, `${label} has an unexpected ${type} item count`);
        }
      } else {
        assert(queryCount >= exam.sql, `${label} has too few SQL problems`);
        assert(lesson.questions.some(question => question.type === "choice"), `${label} needs a reasoning question`);
      }
      continue;
    }
    assert(lesson.explanation.length > 0, `${label} needs an explanation`);
    nonempty(lesson.example, `${label} SQL example`);
    if (plan === expandedPlan) {
      assert(lesson.visual && lesson.exampleGuide, `${label} needs a concept illustration and SQL example guide`);
      for (const question of lesson.questions.filter(question => question.type === "cards")) {
        assert(question.guidance?.example && question.walkthrough,
          `${label}, question ${question.id} needs a worked example and walkthrough`);
      }
    }
    assert(queryCount > 0 && lesson.questions.some(question => question.type === "choice"),
      `${label} needs both a practice query and a reasoning question`);
    if (requireBeginner) validateBeginnerLesson(lesson, label);
    for (const question of lesson.questions) {
      for (const concept of [question.concept, ...(question.covers ?? [])]) {
        if (!requiredConcepts.has(concept)) requiredConcepts.set(concept, day);
      }
    }
  }

  assert.equal(courseMinutes, totalMinutes, `The required course should run ${totalMinutes} minutes`);
  for (const question of course.reviews) {
    register(questions, question, "Review", { useCards });
    const prompts = reviewVariants.get(question.concept) ?? new Set();
    prompts.add(question.prompt.trim());
    reviewVariants.set(question.concept, prompts);
  }

  for (const [concept, day] of requiredConcepts) {
    assert((reviewVariants.get(concept)?.size ?? 0) >= 2, `Concept ${concept} needs two distinct review variants`);
    for (const examDay of exams.keys()) {
      if (day >= examDay) continue;
      const assessed = course.lessons[examDay - 1].questions.some(question =>
        question.concept === concept || question.covers?.includes(concept),
      );
      assert(assessed, `Day ${examDay} exam omits concept ${concept}`);
    }
  }

  return { questions, requiredConcepts };
}

const SQLite = await initSqlJs();

function withFixture(fixture, run) {
  const database = new SQLite.Database();
  try {
    database.run("PRAGMA foreign_keys = ON");
    database.exec(fixture);
    return run(database);
  } finally {
    database.close();
  }
}

function gradeRows(database, question, sql = question.sql) {
  let rows = readLastResult(database, sql);
  if (question.check) rows = readLastResult(database, question.check);
  assert(rows, "produces no result set");
  for (const row of rows) {
    assert(row.length <= 50, "produces more than 50 columns");
    for (const cell of row) {
      assert(cell === null || (typeof cell === "string" && cell.length <= 8192) || Number.isFinite(cell),
        "uses a value the learner workspace cannot submit");
    }
  }
  return rows;
}

function readLastResult(database, script) {
  let result;
  for (const statement of database.iterateStatements(script)) {
    const columns = statement.getColumnNames();
    const rows = [];
    while (statement.step()) {
      assert(rows.length < 250, "produces more than 250 rows");
      rows.push(statement.get());
    }
    if (columns.length) result = rows;
  }
  return result;
}

function compile(course, requireBeginner = false) {
  assert(["1", "2", "3"].includes(course.version), "Unsupported course version");
  const plan = course.version === "3" ? expandedPlan : standardPlan;
  const { questions, requiredConcepts } = collectQuestions(course, plan, requireBeginner);
  const expected = Object.create(null);

  for (const [index, fixture] of course.fixtures.entries()) {
    try {
      withFixture(fixture, database => {
        const invalidKeys = database.exec("PRAGMA foreign_key_check");
        assert(invalidKeys.length === 0, "contains broken foreign keys");
      });
    } catch (error) {
      throw new Error(`Fixture ${index + 1}: ${error.message}`);
    }
  }

  for (const lesson of course.lessons) {
    if (plan.exams.has(Number(lesson.id))) continue;
    try {
      withFixture(course.seed, database => database.exec(lesson.example));
    } catch (error) {
      throw new Error(`Day ${lesson.id} example: ${error.message}`);
    }
  }

  for (const question of questions.values()) {
    if (question.type === "choice") continue;
    expected[question.id] = course.fixtures.map((fixture, index) => {
      try {
        const rows = withFixture(fixture, database => gradeRows(database, question));
        if (question.type === "cards") {
          const assembled = assembleCards(question, question.solutionCards);
          const cardRows = withFixture(fixture, database => gradeRows(database, question, assembled));
          assert(matchesSqlEvidence([cardRows], [rows], Boolean(question.ordered)), "assembled solution changes the result");
        }
        return rows;
      } catch (error) {
        throw new Error(`Question ${question.id}, fixture ${index + 1}: ${error.message}`);
      }
    });
  }

  return { expected, questionCount: questions.size, conceptCount: requiredConcepts.size };
}

function validateLegacyCoverage(course, archive) {
  const coverage = course.legacyCoverage;
  assert(coverage && typeof coverage === "object" && !Array.isArray(coverage),
    "The expanded course needs a legacy coverage map");
  assert.deepEqual(Object.keys(coverage).sort((left, right) => Number(left) - Number(right)),
    archive.lessons.map(lesson => lesson.id), "Legacy coverage must include exactly the 30-day lessons");
  const eligible = new Set(course.lessons
    .filter(lesson => !expandedPlan.exams.has(Number(lesson.id)))
    .map(lesson => lesson.id));
  for (const [lessonId, ids] of Object.entries(coverage)) {
    assert(Array.isArray(ids) && new Set(ids).size === ids.length,
      `Legacy lesson ${lessonId} must map to a list of unique new lessons`);
    if (standardPlan.exams.has(Number(lessonId))) {
      assert.equal(ids.length, 0, "Legacy exams cannot confer completion in the expanded course");
    }
    assert(ids.every(id => eligible.has(id)), `Legacy lesson ${lessonId} maps to a missing lesson or exam`);
  }

  const oldExamDays = [...standardPlan.exams.keys()];
  for (const [index, newDay] of [...expandedPlan.exams.keys()].entries()) {
    const oldQuestions = archive.lessons[oldExamDays[index] - 1].questions;
    const newQuestions = course.lessons[newDay - 1].questions;
    assert.deepEqual(newQuestions.map(question => question.id), oldQuestions.map(question => question.id),
      `Day ${newDay} exam must preserve the archived question IDs and order`);
  }
}

const { expected, questionCount, conceptCount } = compile(course, course.version === "3");
const versions = new Set([course.version]);
if (course.archives !== undefined) {
  assert(Array.isArray(course.archives), "Course archives must be an array");
  for (const archive of course.archives) {
    const archivedCourse = archive?.course;
    assert(archivedCourse && typeof archivedCourse === "object", "Course archive is missing its course");
    nonempty(archivedCourse.version, "Archived course version");
    assert(!versions.has(archivedCourse.version), "Course version IDs must be unique");
    assert(archivedCourse.archives === undefined, "Keep course archives in a flat list");
    const archivedReferences = archive.expected;
    assert(archivedReferences && typeof archivedReferences === "object" && !Array.isArray(archivedReferences),
      "Course archive is missing its SQL references");
    const { expected: recomputed } = compile(archivedCourse);
    assert.equal(Object.keys(archivedReferences).length, Object.keys(recomputed).length,
      "Course archive SQL reference count does not match");
    for (const [questionId, rows] of Object.entries(recomputed)) {
      assert(JSON.stringify(archivedReferences[questionId]) === JSON.stringify(rows),
        `Archived SQL references do not match for ${questionId}`);
    }
    versions.add(archivedCourse.version);
  }
}
if (course.version === "3") {
  assert(versions.has("1") && versions.has("2"), "The expanded course must retain both 30-day archives");
  const previous = course.archives.find(archive => archive.course.version === "2");
  validateLegacyCoverage(course, previous.course);
}

const temporaryPath = `${expectedPath}.${randomUUID()}.tmp`;
try {
  await writeFile(temporaryPath, JSON.stringify(expected), { mode: 0o600, flag: "wx" });
  await rename(temporaryPath, expectedPath);
} finally {
  await rm(temporaryPath, { force: true });
}

console.log(`Validated ${course.lessons.length} days, ${conceptCount} concepts, ${questionCount} questions, and ${Object.keys(expected).length} SQL solutions on ${course.fixtures.length} fixtures.`);
