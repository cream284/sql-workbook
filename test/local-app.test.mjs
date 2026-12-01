import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const baseUrl = process.env.WORKBOOK_TEST_URL;
const protectedUrl = process.env.WORKBOOK_TEST_PROTECTED_URL;
const legacyUrl = process.env.WORKBOOK_TEST_LEGACY_URL;

async function request(path, { email, courseId, method = "GET", body, url = baseUrl } = {}) {
  const headers = { Accept: "application/json" };
  if (email) headers["X-Local-Learner"] = email;
  if (courseId) headers["X-Workbook-Course"] = courseId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(new URL(path, url), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
}

async function json(path, options) {
  const response = await request(path, options);
  assert.equal(response.status, 200, `${options?.method ?? "GET"} ${path}`);
  return response.json();
}

async function localCurriculum() {
  return Promise.all([
    readFile(".private/course.json", "utf8").then(JSON.parse),
    readFile(".private/expected.json", "utf8").then(JSON.parse),
  ]);
}

function correctAnswer(question, expected) {
  if (question.type === "choice") return { choice: question.answer };
  const placement = question.type === "cards" ? { cards: question.solutionCards } : { sql: question.sql };
  return expected ? { ...placement, evidence: expected[question.id] } : placement;
}

function examDays(course) {
  return course.version === "3" ? ["30", "60"] : ["15", "30"];
}

function allAnswers(lesson, expected) {
  return Object.fromEntries(lesson.questions.map(question => [question.id, correctAnswer(question, expected)]));
}

function selectCourse(email, from, courseId, carryOver = false) {
  return json("/api/course", { email, courseId: from, method: "PUT", body: { courseId, carryOver } });
}

test("protected origin denies an unauthenticated direct request", { skip: !protectedUrl }, async () => {
  for (const route of ["/", "/index.html", "/api/bootstrap", "/api/history"]) {
    const response = await request(route, { url: protectedUrl });
    assert([301, 302, 303, 307, 308, 401, 403].includes(response.status),
      `Direct access to ${route} unexpectedly returned ${response.status}`);
  }
});

test("account drafts, stale writes, repeat submissions, unlock, and answer isolation", { skip: !baseUrl }, async () => {
  const [course, expected] = await localCurriculum();
  const email = `${randomUUID()}@example.test`;
  const secondEmail = `${randomUUID()}@example.test`;
  const bootstrap = await json("/api/bootstrap", { email });
  const context = { email, courseId: bootstrap.courseId };
  assert.equal(bootstrap.completedCount, 0);
  assert.equal(bootstrap.lessons[0].status, "ready");
  assert.equal(bootstrap.lessons[1].status, "locked");
  assert.equal(bootstrap.dueCount, 0);
  assert.notEqual((await request("/api/lessons/2", context)).status, 200);

  const lesson = await json("/api/lessons/1", context);
  assert.equal(lesson.draft, null);
  assert.equal(lesson.kind, "lesson");
  const privateLesson = course.lessons[0];
  assert.deepEqual(lesson.beginner, privateLesson.beginner);
  for (const question of lesson.questions) {
    const definition = privateLesson.questions.find(item => item.id === question.id);
    assert.deepEqual(question.guidedOptions, definition.guidedOptions);
    assert(!Object.hasOwn(question, "answer"));
    assert(!Object.hasOwn(question, "sql"));
    assert(!Object.hasOwn(question, "explanation"));
    assert(!Object.hasOwn(question, "solutionCards"));
    assert(!Object.hasOwn(question, "optionFeedback"));
  }

  const choice = privateLesson.questions.find(question => question.type === "choice");
  const wrongChoice = (choice.answer + 1) % choice.options.length;
  for (const value of [choice.answer, wrongChoice]) {
    const response = await json("/api/feedback/1", {
      ...context, method: "POST", body: { questionId: choice.id, answer: { choice: value } },
    });
    assert.equal(response.correct, value === choice.answer);
    assert.equal(response.misconception, value === wrongChoice ? choice.optionFeedback?.[value] : undefined);
    assert(!Object.hasOwn(response, "optionFeedback"));
  }
  const partialAnswers = { [choice.id]: { choice: choice.answer } };
  const version = lesson.version ?? bootstrap.version;
  const draftPayload = { version, revision: 0, answers: partialAnswers, index: 0, practiceIndex: 0 };
  const invalidPractice = await request("/api/drafts/1", {
    ...context,
    method: "PUT",
    body: { ...draftPayload, practiceIndex: lesson.questions.filter(question => question.type !== "choice").length },
  });
  assert.equal(invalidPractice.status, 400);
  const saved = await json("/api/drafts/1", { ...context, method: "PUT", body: draftPayload });
  assert.equal(saved.revision, 1);
  const stale = await request("/api/drafts/1", { ...context, method: "PUT", body: draftPayload });
  assert.equal(stale.status, 409);

  const restored = await json("/api/lessons/1", context);
  assert.deepEqual(restored.draft.answers, partialAnswers);
  assert.equal(restored.draft.index, 0);
  assert.equal(restored.draft.practiceIndex, 0);
  const isolated = await json("/api/lessons/1", { email: secondEmail });
  assert.equal(isolated.draft, null);

  const answers = allAnswers(course.lessons[0], expected);
  answers[choice.id] = { choice: wrongChoice };
  const payload = {
    activityId: "1",
    version,
    attemptId: randomUUID(),
    revision: saved.revision,
    answers,
  };
  const first = await json("/api/submissions", { ...context, method: "POST", body: payload });
  assert.equal(first.completed, true);
  assert.equal(first.total, lesson.questions.length);
  assert.equal(first.correctCount, lesson.questions.length - 1);
  assert.equal(first.results.find(result => result.id === choice.id).misconception, choice.optionFeedback?.[wrongChoice]);
  const replay = await json("/api/submissions", { ...context, method: "POST", body: payload });
  assert.deepEqual(replay, first);

  const updated = await json("/api/bootstrap", context);
  assert.equal(updated.completedCount, 1);
  assert.equal(updated.lessons[0].status, "complete");
  assert.equal(updated.lessons[1].status, "ready");
  assert.equal(updated.dueCount, 0);
  const history = await json("/api/history", context);
  assert.equal(history.submissions.length, 1);
  const otherHistory = await json("/api/history", { email: secondEmail });
  assert.deepEqual(otherHistory.submissions, []);
});

test("completing the entire course unlocks both exams and resumes exam drafts", { skip: !baseUrl }, async () => {
  const [course, expected] = await localCurriculum();
  const email = `${randomUUID()}@example.test`;
  const bootstrap = await json("/api/bootstrap", { email });
  const context = { email, courseId: bootstrap.courseId };
  const exams = examDays(course);
  if (course.version === "3") {
    assert.equal(bootstrap.courseId, "60");
    assert.deepEqual(bootstrap.examDays, exams);
    assert.equal(bootstrap.lessons.at(-1).id, "60");
    assert.equal(bootstrap.lessons.reduce((total, lesson) => total + lesson.minutes, 0), 690);
    for (const id of exams) assert.notEqual((await request(`/api/lessons/${id}`, context)).status, 200);
  }

  for (const lesson of course.lessons) {
    const isExam = exams.includes(lesson.id);
    const activity = await json(`/api/lessons/${lesson.id}`, context);
    const version = activity.version ?? bootstrap.version;
    assert.equal(activity.kind, isExam ? "exam" : "lesson");
    assert.equal(version, course.version);
    if (course.version !== "1") {
      assert(!activity.questions.some(question => question.type === "sql"), `Day ${lesson.id} requires free-text SQL`);
    }
    const answers = allAnswers(lesson, expected);
    let revision = 0;

    if (isExam) {
      assert.equal(activity.beginner, undefined);
      for (const question of activity.questions) {
        assert(!Object.hasOwn(question, "guidedOptions"));
        assert(!Object.hasOwn(question, "optionFeedback"));
      }
      const examQuestion = lesson.questions.find(question => question.type === "cards") ?? lesson.questions[0];
      const published = activity.questions.find(question => question.id === examQuestion.id);
      assert(!Object.hasOwn(published, "answer"));
      assert(!Object.hasOwn(published, "sql"));
      assert(!Object.hasOwn(published, "solutionCards"));
      assert(!Object.hasOwn(published, "explanation"));
      assert(!Object.hasOwn(published, "hints"));
      assert(!Object.hasOwn(published, "walkthrough"));
      assert.equal(activity.exampleGuide, undefined);
      const partial = { [examQuestion.id]: correctAnswer(examQuestion) };
      if (examQuestion.type === "cards") partial[examQuestion.id].cards = examQuestion.solutionCards.map((card, i) => i ? null : card);
      const saved = await json(`/api/drafts/${lesson.id}`, {
        ...context,
        method: "PUT",
        body: { version, revision, answers: partial, index: 2 },
      });
      revision = saved.revision;
      const restored = await json(`/api/lessons/${lesson.id}`, context);
      assert.deepEqual(restored.draft.answers, partial);
      assert.equal(restored.draft.index, 2);
    }

    const result = await json("/api/submissions", {
      ...context,
      method: "POST",
      body: { activityId: lesson.id, version, attemptId: randomUUID(), revision, answers },
    });
    assert.equal(result.correctCount, lesson.questions.length, `Day ${lesson.id} solution`);
    assert.equal(result.score, 100);
  }

  const finalState = await json("/api/bootstrap", context);
  assert.equal(finalState.completedCount, course.lessons.length);
  const history = await json("/api/history", context);
  assert.equal(history.submissions.length, course.lessons.length);
});

test("after an update, active draft and completed history stay on their original content version", {
  skip: !baseUrl || !legacyUrl,
}, async (t) => {
  const [course, expected] = await localCurriculum();
  if (course.version === "3") return t.skip("Covered by the expanded track upgrade test");
  const email = `${randomUUID()}@example.test`;
  const { version: legacyVersion } = await json("/api/bootstrap", { email, url: legacyUrl });
  const archived = course.archives?.find(({ course }) => course.version === legacyVersion);
  assert(archived, "The previous local server version must be in the active course archive");
  assert.notEqual(legacyVersion, course.version);

  const firstLesson = archived.course.lessons[0];
  const submitLegacy = (lesson, revision, url) => json("/api/submissions", {
    email, url, method: "POST",
    body: {
      activityId: lesson.id, version: legacyVersion, attemptId: randomUUID(), revision,
      answers: allAnswers(lesson, archived.expected),
    },
  });
  const first = await submitLegacy(firstLesson, 0, legacyUrl);
  assert.equal(first.score, 100);

  const secondLesson = archived.course.lessons[1];
  const question = secondLesson.questions.find(question => question.type === "sql");
  const draft = { [question.id]: { sql: question.sql } };
  const saved = await json("/api/drafts/2", {
    email, url: legacyUrl, method: "PUT",
    body: { version: legacyVersion, revision: 0, answers: draft, stage: "quiz", index: 1 },
  });

  const updated = await json("/api/bootstrap", { email });
  assert.equal(updated.completedCount, 1);
  assert(updated.drafts.some(item => item.id === "2"));
  const restored = await json("/api/lessons/2", { email });
  assert.equal(restored.version, legacyVersion);
  assert.equal(restored.draft.revision, saved.revision);
  assert.equal(restored.draft.index, 1);
  assert.deepEqual(restored.draft.answers, draft);
  const originalResult = await json("/api/lessons/1", { email });
  assert.equal(originalResult.version, legacyVersion);
  assert.deepEqual(originalResult.submission, first);

  assert.equal((await submitLegacy(secondLesson, saved.revision)).score, 100);
  const next = await json("/api/lessons/3", { email });
  assert.equal(next.version, course.version);
  assert(next.questions.some(question => question.type === "cards"));
  const currentResult = await json("/api/submissions", {
    email, method: "POST",
    body: {
      activityId: "3", version: next.version, attemptId: randomUUID(), revision: 0,
      answers: allAnswers(course.lessons[2], expected),
    },
  });
  assert.equal(currentResult.score, 100);
  const progressed = await json("/api/bootstrap", { email });
  assert.equal(progressed.completedCount, 3);
  assert.equal(progressed.lessons[3].status, "ready");
  const { submissions } = await json("/api/history", { email });
  assert.deepEqual(submissions.map(item => item.version).sort(), [legacyVersion, legacyVersion, course.version].sort());
});

test("the expanded track carries only the contiguous prefix and keeps exam attempts separate", {
  skip: !baseUrl,
}, async (t) => {
  const [course] = await localCurriculum();
  if (course.version !== "3") return t.skip("Requires the expanded track");
  const archived = course.archives.find(({ course }) => course.version === "2");
  const email = `${randomUUID()}@example.test`;
  const original = await json("/api/bootstrap", { email });
  assert.equal(original.courseId, "60");
  assert.deepEqual(original.courses.map(track => track.id).sort(), ["30", "60"]);
  assert(original.courses.every(track => track.completedCount === 0));

  const standard = await selectCourse(email, "60", "30");
  const oldContext = { email, courseId: "30" };
  assert.equal(standard.courseId, "30");
  assert.deepEqual(standard.examDays, ["15", "30"]);
  assert.equal(standard.lessons.length, 30);
  assert.equal((await json("/api/bootstrap", { email })).courseId, "30");
  assert.equal(standard.lessons.reduce((total, lesson) => total + lesson.minutes, 0), 525);
  const staleTrack = await request("/api/drafts/1", {
    email, courseId: "60", method: "PUT",
    body: { version: course.version, revision: 0, answers: {} },
  });
  assert.equal(staleTrack.status, 409);
  const tooEarly = await request("/api/course", {
    ...oldContext, method: "PUT", body: { courseId: "60", carryOver: true },
  });
  assert.equal(tooEarly.status, 409);
  assert.equal((await json("/api/bootstrap", { email })).courseId, "30");

  for (const lesson of archived.course.lessons) {
    const result = await json("/api/submissions", {
      ...oldContext, method: "POST",
      body: {
        activityId: lesson.id, version: archived.course.version, attemptId: randomUUID(), revision: 0,
        answers: allAnswers(lesson, archived.expected),
      },
    });
    assert.equal(result.score, 100, `Archived Day ${lesson.id}`);
  }
  const originalProgress = await json("/api/bootstrap", oldContext);
  const covered = new Set(Object.values(course.legacyCoverage).flat());
  let prefix = 0;
  while (prefix < 29 && covered.has(String(prefix + 1))) prefix++;
  assert(prefix > 0 && prefix <= 29);
  assert.equal(originalProgress.continuity.availableDays, prefix);
  assert.equal(originalProgress.completedCount, 30);
  assert.equal((await json("/api/history", oldContext)).submissions.length, 30);

  const expanded = await selectCourse(email, "30", "60", true);
  const newContext = { email, courseId: "60" };
  assert.equal(expanded.courseId, "60");
  assert.equal(expanded.completedCount, prefix);
  assert.equal(expanded.continuity.carriedCount, prefix);
  assert.deepEqual(expanded.examDays, ["30", "60"]);
  assert(expanded.lessons.slice(0, prefix).every(lesson => lesson.status === "complete" && lesson.carried));
  assert.equal(expanded.lessons[prefix].status, "ready");
  assert.equal(expanded.lessons[59].status, "locked");
  assert.deepEqual((await json("/api/history", newContext)).submissions, []);
  const carriedLesson = await json("/api/lessons/1", newContext);
  assert.equal(carriedLesson.carried, true);
  assert.equal(carriedLesson.submission, undefined);
  if (prefix === 29) {
    const exam = await json("/api/lessons/30", newContext);
    assert.equal(exam.kind, "exam");
    assert.equal(exam.draft, null);
    assert.equal(exam.submission, undefined);
  } else {
    assert.equal(expanded.lessons[29].status, "locked");
  }

  const movedBack = await selectCourse(email, "60", "30");
  assert.equal(movedBack.completedCount, 30);
  assert.equal((await json("/api/history", oldContext)).submissions.length, 30);
  const resumed = await selectCourse(email, "30", "60");
  assert.equal(resumed.completedCount, prefix);
  assert.equal(resumed.continuity.carriedCount, prefix);
});

test("an existing 30-day learner keeps an older draft when switching tracks", {
  skip: !baseUrl || !legacyUrl,
}, async (t) => {
  const [course] = await localCurriculum();
  if (course.version !== "3") return t.skip("Requires the expanded track");
  const email = `${randomUUID()}@example.test`;
  const { version } = await json("/api/bootstrap", { email, url: legacyUrl });
  const archived = course.archives.find(({ course }) => course.version === version);
  assert(archived, "The previous local server version must be in the active course archive");
  const [firstLesson, secondLesson] = archived.course.lessons;
  const historical = { email, url: legacyUrl };
  const first = await json("/api/submissions", {
    ...historical, method: "POST",
    body: { activityId: "1", version, attemptId: randomUUID(), revision: 0, answers: allAnswers(firstLesson, archived.expected) },
  });
  const question = secondLesson.questions.find(question => question.type !== "choice");
  const partial = correctAnswer(question);
  if (partial.cards) partial.cards = partial.cards.map((card, index) => index ? null : card);
  const answers = { [question.id]: partial };
  const saved = await json("/api/drafts/2", {
    ...historical, method: "PUT",
    body: { version, revision: 0, answers, stage: "quiz", index: 1 },
  });

  const existing = await json("/api/bootstrap", { email });
  const oldContext = { email, courseId: "30" };
  assert.equal(existing.courseId, "30");
  assert.equal(existing.completedCount, 1);
  assert(existing.drafts.some(item => item.id === "2"));

  const fresh = await selectCourse(email, "30", "60");
  assert.equal(fresh.courseId, "60");
  assert.equal(fresh.completedCount, 0);
  assert.deepEqual(fresh.drafts, []);
  assert.equal((await json("/api/bootstrap", { email })).courseId, "60");

  await selectCourse(email, "60", "30");
  const restored = await json("/api/lessons/2", oldContext);
  assert.equal(restored.version, version);
  assert.equal(restored.draft.revision, saved.revision);
  assert.equal(restored.draft.index, 1);
  assert.deepEqual(restored.draft.answers, answers);
  const completed = await json("/api/lessons/1", oldContext);
  assert.equal(completed.version, version);
  assert.deepEqual(completed.submission, first);

  const submitted = await json("/api/submissions", {
    ...oldContext, method: "POST",
    body: {
      activityId: "2", version, attemptId: randomUUID(), revision: saved.revision,
      answers: allAnswers(secondLesson, archived.expected),
    },
  });
  assert.equal(submitted.score, 100);
  assert.equal((await json("/api/bootstrap", oldContext)).completedCount, 2);
  assert.equal((await json("/api/history", oldContext)).submissions.length, 2);
  const alreadyStarted = await selectCourse(email, "30", "60", true);
  assert.equal(alreadyStarted.completedCount, 0);
});
