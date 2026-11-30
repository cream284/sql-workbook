import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import initSqlJs from "sql.js";

const coursePath = resolve(process.argv[2] ?? ".private/course.json");
const expectedPath = resolve(dirname(coursePath), "expected.json");
const course = JSON.parse(await readFile(coursePath, "utf8"));
const exams = new Map([
  [15, { minutes: 30, questions: 12, sql: 6 }],
  [30, { minutes: 40, questions: 16, sql: 8 }],
]);
const synthesis = new Set([5, 10, 14, 20, 27, 28, 29]);
const chapterEnds = [5, 10, 15, 20, 26, 30];

function nonempty(value, name) {
  assert(typeof value === "string" && value.trim(), `${name} is required`);
}

function register(questions, question, source) {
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
  } else {
    assert.equal(question.type, "sql", `${label} has an unknown question type`);
    nonempty(question.sql, `${label} solution`);
    if (question.check !== undefined) nonempty(question.check, `${label} state check`);
    if (question.ordered !== undefined) assert.equal(typeof question.ordered, "boolean", `${label} ordered flag`);
  }
  questions.set(question.id, question);
}

function collectQuestions(course) {
  const questions = new Map();
  const requiredConcepts = new Map();
  const reviewVariants = new Map();

  nonempty(course.version, "Course version");
  nonempty(course.seed, "Primary SQL seed");
  assert(Array.isArray(course.fixtures) && course.fixtures.length >= 2, "At least two grading fixtures are required");
  assert.equal(course.fixtures[0], course.seed, "First fixture must equal the practice seed");
  for (const fixture of course.fixtures) nonempty(fixture, "Grading fixture");
  assert.equal(new Set(course.fixtures.map(fixture => fixture.trim())).size, course.fixtures.length, "Grading fixtures must differ");
  assert(Array.isArray(course.lessons) && course.lessons.length === 30, "Exactly 30 lesson entries are required");
  assert(Array.isArray(course.reviews), "Course reviews must be an array");
  let courseMinutes = 0;

  for (const [index, lesson] of course.lessons.entries()) {
    const day = index + 1;
    const label = `Day ${day}`;
    const exam = exams.get(day);
    courseMinutes += lesson.minutes;
    assert.equal(lesson.id, String(day), `${label} has an unexpected ID`);
    assert.equal(lesson.chapter, chapterEnds.findIndex(end => day <= end) + 1, `${label} has an unexpected chapter`);
    assert.equal(lesson.minutes, exam?.minutes ?? (synthesis.has(day) ? 20 : 15), `${label} has an unexpected duration`);
    nonempty(lesson.title, `${label} title`);
    nonempty(lesson.summary, `${label} summary`);
    assert(Array.isArray(lesson.explanation), `${label} explanation must be an array`);
    for (const paragraph of lesson.explanation) nonempty(paragraph, `${label} explanation paragraph`);
    assert(Array.isArray(lesson.questions), `${label} questions must be an array`);
    for (const question of lesson.questions) register(questions, question, label);
    if (lesson.challenge) register(questions, lesson.challenge, `${label} challenge`);
    const sqlCount = lesson.questions.filter(question => question.type === "sql").length;
    if (exam) {
      assert.equal(lesson.questions.length, exam.questions, `${label} has an unexpected exam item count`);
      assert(sqlCount >= exam.sql, `${label} has too few SQL problems`);
      assert(lesson.questions.some(question => question.type === "choice"), `${label} needs a reasoning question`);
      continue;
    }
    assert(lesson.explanation.length > 0, `${label} needs an explanation`);
    nonempty(lesson.example, `${label} SQL example`);
    assert(sqlCount > 0 && lesson.questions.some(question => question.type === "choice"), `${label} needs both a practice query and a reasoning question`);
    for (const question of lesson.questions) {
      for (const concept of [question.concept, ...(question.covers ?? [])]) {
        if (!requiredConcepts.has(concept)) requiredConcepts.set(concept, day);
      }
    }
  }

  assert.equal(courseMinutes, 525, "The required course should run 525 minutes");
  for (const question of course.reviews) {
    register(questions, question, "Review");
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

function gradeRows(database, question) {
  let rows = readLastResult(database, question.sql);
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

function compile(course) {
  const { questions, requiredConcepts } = collectQuestions(course);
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
    if (exams.has(Number(lesson.id))) continue;
    try {
      withFixture(course.seed, database => database.exec(lesson.example));
    } catch (error) {
      throw new Error(`Day ${lesson.id} example: ${error.message}`);
    }
  }

  for (const question of questions.values()) {
    if (question.type !== "sql") continue;
    expected[question.id] = course.fixtures.map((fixture, index) => {
      try {
        return withFixture(fixture, database => gradeRows(database, question));
      } catch (error) {
        throw new Error(`Question ${question.id}, fixture ${index + 1}: ${error.message}`);
      }
    });
  }

  return { expected, questionCount: questions.size, conceptCount: requiredConcepts.size };
}

const { expected, questionCount, conceptCount } = compile(course);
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

const temporaryPath = `${expectedPath}.${randomUUID()}.tmp`;
try {
  await writeFile(temporaryPath, JSON.stringify(expected), { mode: 0o600, flag: "wx" });
  await rename(temporaryPath, expectedPath);
} finally {
  await rm(temporaryPath, { force: true });
}

console.log(`Validated ${course.lessons.length} days, ${conceptCount} concepts, ${questionCount} questions, and ${Object.keys(expected).length} SQL solutions on ${course.fixtures.length} fixtures.`);
