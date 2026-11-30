import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const baseUrl = process.env.WORKBOOK_TEST_URL;
const protectedUrl = process.env.WORKBOOK_TEST_PROTECTED_URL;

async function request(path, { email, method = "GET", body, url = baseUrl } = {}) {
  const headers = { Accept: "application/json" };
  if (email) headers["X-Local-Learner"] = email;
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
  return question.type === "choice"
    ? { choice: question.answer }
    : { sql: question.sql, evidence: expected[question.id] };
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
  assert.equal(bootstrap.completedCount, 0);
  assert.equal(bootstrap.lessons[0].status, "ready");
  assert.equal(bootstrap.lessons[1].status, "locked");
  assert.equal(bootstrap.dueCount, 0);
  assert.notEqual((await request("/api/lessons/2", { email })).status, 200);

  const lesson = await json("/api/lessons/1", { email });
  assert.equal(lesson.draft, null);
  assert.equal(lesson.kind, "lesson");
  for (const question of lesson.questions) {
    assert(!Object.hasOwn(question, "answer"));
    assert(!Object.hasOwn(question, "sql"));
    assert(!Object.hasOwn(question, "explanation"));
  }

  const choice = course.lessons[0].questions.find(question => question.type === "choice");
  const partialAnswers = { [choice.id]: { choice: choice.answer } };
  const draftPayload = { version: bootstrap.version, revision: 0, answers: partialAnswers, index: 0 };
  const saved = await json("/api/drafts/1", { email, method: "PUT", body: draftPayload });
  assert.equal(saved.revision, 1);
  const stale = await request("/api/drafts/1", { email, method: "PUT", body: draftPayload });
  assert.equal(stale.status, 409);

  const restored = await json("/api/lessons/1", { email });
  assert.deepEqual(restored.draft.answers, partialAnswers);
  assert.equal(restored.draft.index, 0);
  const isolated = await json("/api/lessons/1", { email: secondEmail });
  assert.equal(isolated.draft, null);

  const answers = {};
  for (const question of course.lessons[0].questions) {
    answers[question.id] = correctAnswer(question, expected);
  }
  answers[choice.id] = { choice: (choice.answer + 1) % choice.options.length };
  const payload = {
    activityId: "1",
    version: bootstrap.version,
    attemptId: randomUUID(),
    revision: saved.revision,
    answers,
  };
  const first = await json("/api/submissions", { email, method: "POST", body: payload });
  assert.equal(first.completed, true);
  assert.equal(first.total, lesson.questions.length);
  assert.equal(first.correctCount, lesson.questions.length - 1);
  const replay = await json("/api/submissions", { email, method: "POST", body: payload });
  assert.deepEqual(replay, first);

  const updated = await json("/api/bootstrap", { email });
  assert.equal(updated.completedCount, 1);
  assert.equal(updated.lessons[0].status, "complete");
  assert.equal(updated.lessons[1].status, "ready");
  assert.equal(updated.dueCount, 0);
  const history = await json("/api/history", { email });
  assert.equal(history.submissions.length, 1);
  const otherHistory = await json("/api/history", { email: secondEmail });
  assert.deepEqual(otherHistory.submissions, []);
});

test("completing all 30 days unlocks both exams and resumes exam drafts", { skip: !baseUrl }, async () => {
  const [course, expected] = await localCurriculum();
  const email = `${randomUUID()}@example.test`;
  const { version } = await json("/api/bootstrap", { email });

  for (const lesson of course.lessons) {
    const isExam = lesson.id === "15" || lesson.id === "30";
    const activity = await json(`/api/lessons/${lesson.id}`, { email });
    assert.equal(activity.kind, isExam ? "exam" : "lesson");
    const answers = Object.fromEntries(lesson.questions.map(question =>
      [question.id, correctAnswer(question, expected)],
    ));
    let revision = 0;

    if (isExam) {
      const [firstQuestion] = activity.questions;
      assert(!Object.hasOwn(firstQuestion, "answer"));
      assert(!Object.hasOwn(firstQuestion, "sql"));
      const partial = { [firstQuestion.id]: answers[firstQuestion.id] };
      const saved = await json(`/api/drafts/${lesson.id}`, {
        email,
        method: "PUT",
        body: { version, revision, answers: partial, index: 2 },
      });
      revision = saved.revision;
      const restored = await json(`/api/lessons/${lesson.id}`, { email });
      assert.deepEqual(restored.draft.answers, partial);
      assert.equal(restored.draft.index, 2);
    }

    const result = await json("/api/submissions", {
      email,
      method: "POST",
      body: { activityId: lesson.id, version, attemptId: randomUUID(), revision, answers },
    });
    assert.equal(result.correctCount, lesson.questions.length, `Day ${lesson.id} solution`);
    assert.equal(result.score, 100);
  }

  const finalState = await json("/api/bootstrap", { email });
  assert.equal(finalState.completedCount, 30);
  const history = await json("/api/history", { email });
  assert.equal(history.submissions.length, 30);
});
