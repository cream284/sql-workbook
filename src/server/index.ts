import { createRemoteJWKSet, jwtVerify } from 'jose';
import courseData from '../../.private/course.json';
import expectedData from '../../.private/expected.json';
import { carryOverPrefix, examDays, isExamDay, type CourseId } from './courses';
import {
  advanceReviews, dueConcepts, gradeQuestion, learningStreak, localDay,
  type Answer, type ConceptState, type Grade, type Question, type SqlEvidence,
} from './learning';

interface ConceptVisual {
  caption: string;
  steps: {
    label: string;
    columns?: string[];
    rows?: (string | number | null)[][];
    note?: string;
  }[];
}

interface ExampleGuide {
  caption: string;
  steps: { sql: string; label: string; effect: string }[];
}

interface Lesson {
  id: string;
  title: string;
  summary: string;
  chapter: number;
  minutes: number;
  explanation: string[];
  example: string;
  visual?: ConceptVisual;
  exampleGuide?: ExampleGuide;
  beginner?: { goal: string; glossary: { sql: string; label: string }[] };
  questions: Question[];
  challenge?: Question;
}

interface Course {
  version: string;
  seed: string;
  fixtures: string[];
  lessons: Lesson[];
  reviews: Question[];
  legacyCoverage?: Record<string, string[]>;
}

interface Workbook {
  id: CourseId;
  course: Course;
  expected: Record<string, SqlEvidence>;
  lessonById: Map<string, Lesson>;
  reviewById: Map<string, Question>;
}

function workbook(course: Course, expected: Workbook['expected']): Workbook {
  return {
    id: course.lessons.length === 60 ? '60' : '30',
    course, expected,
    lessonById: new Map(course.lessons.map(lesson => [lesson.id, lesson])),
    reviewById: new Map(course.reviews.map(question => [question.id, question])),
  };
}

interface PrivateCourse extends Course {
  archives?: Array<Pick<Workbook, 'course' | 'expected'>>;
}

const active = workbook(courseData as PrivateCourse, expectedData);
const versions = new Map<string, Workbook>([[active.course.version, active]]);
for (const archive of (courseData as PrivateCourse).archives ?? []) {
  if (versions.has(archive.course.version)) throw new Error('A course version was included more than once.');
  versions.set(archive.course.version, workbook(archive.course, archive.expected));
}
const heads = new Map<CourseId, Workbook>();
for (const available of versions.values()) {
  const current = heads.get(available.id);
  if (!current || available.course.version.localeCompare(current.course.version, undefined, { numeric: true }) > 0) {
    heads.set(available.id, available);
  }
}
const reviewSize = 3;

interface Env {
  ASSETS: Fetcher;
  WORKBOOK_DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUDIENCE?: string;
  LOCAL_DEV?: string;
  LOCAL_DEV_EMAIL?: string;
}

interface Identity {
  id: string;
  email: string;
}

interface StoredState {
  course_version: string;
  revision: number;
  completed: string;
  concepts: string;
  active_days: string;
}

interface State {
  version: string;
  revision: number;
  completed: string[];
  concepts: Record<string, ConceptState>;
  activeDays: string[];
  exists: boolean;
}

interface Scope {
  workbook: Workbook;
  user: Identity;
  state: State;
}

interface CoursePreference {
  selected_course: CourseId;
  carried_days: number | null;
}

interface LearningContext {
  user: Identity;
  selected: CourseId;
  scopes: Map<CourseId, Scope>;
  continuity: { availableDays: number; nextDay: number; applied: boolean; initialized: boolean; carriedCount: number };
}

type Answers = Record<string, Answer>;

interface Progress {
  answers: Answers;
  stage?: string;
  index?: number;
  practiceIndex?: number;
}

interface StoredDraft {
  revision: number;
  draft: string;
  question_ids: string | null;
  active: number;
}

interface StoredSubmission {
  request_hash: string;
  result: string;
}

interface Submission {
  activityId: string;
  version?: string;
  attemptId: string;
  submittedAt: string;
  score: number;
  total: number;
  correctCount: number;
  completed: boolean;
  results: Grade[];
  answers: Answers;
}

interface Activity {
  lesson: Lesson;
  kind: 'lesson' | 'exam' | 'review';
  draft: StoredDraft | null;
}

class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

const jsonHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: jsonHeaders });
}

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

const issuerKeys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function authenticate(request: Request, env: Env, url: URL): Promise<Identity | null> {
  const issuer = env.ACCESS_TEAM_DOMAIN?.replace(/\/$/, '');
  const audience = env.ACCESS_AUDIENCE?.trim();
  if (env.ACCESS_TEAM_DOMAIN !== undefined || env.ACCESS_AUDIENCE !== undefined) {
    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !audience ||
        !token || token.length > 16384) return null;

    try {
      let keys = issuerKeys.get(issuer);
      if (!keys) {
        keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
        issuerKeys.set(issuer, keys);
      }
      const { payload } = await jwtVerify(token, keys, {
        issuer, audience, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'],
      });
      if (payload.type !== 'app' || !payload.sub ||
          typeof payload.email !== 'string' || !emailPattern.test(payload.email)) return null;
      return { id: await digest(`${issuer}:${payload.sub}`), email: payload.email };
    } catch {
      return null;
    }
  }

  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (env.LOCAL_DEV !== '1' || !loopback) return null;
  const email = (request.headers.get('X-Local-Learner') ?? env.LOCAL_DEV_EMAIL ?? 'learner@example.test').toLowerCase();
  if (!emailPattern.test(email) || email.length > 254) return null;
  return { id: await digest(`local:${email}`), email };
}

async function scopeLearner(request: Request, url: URL, db: D1Database, identity: Identity): Promise<Identity> {
  const resetId = await db.prepare('SELECT reset_id FROM learner_resets WHERE user_id = ?')
    .bind(identity.id).first<string>('reset_id');
  const id = resetId === null ? identity.id : await digest(`reset:${identity.id}:${resetId}`);
  if (request.method === 'GET' && url.pathname === '/api/bootstrap') return { ...identity, id };

  const claimed = request.headers.get('X-Workbook-Learner');
  const writes = request.method !== 'GET' && request.method !== 'HEAD';
  if ((claimed !== null && claimed !== id) || (writes && resetId !== null && claimed === null)) {
    throw new ApiError(409, '학습 기록이 새로 시작되었습니다. 페이지를 새로고침해 주세요.', 'learner_scope_changed');
  }
  return { ...identity, id };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, '올바른 요청 형식이 아닙니다.');
  }
  return value as Record<string, unknown>;
}

async function requestBody(request: Request, url: URL): Promise<Record<string, unknown>> {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) throw new ApiError(403, '이 주소에서 제출할 수 없습니다.');
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    throw new ApiError(415, 'JSON 요청이 필요합니다.');
  }
  if (!request.body) throw new ApiError(400, '요청 본문이 비어 있습니다.');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 768_000) {
        await reader.cancel();
        throw new ApiError(413, '제출할 내용이 너무 큽니다.');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return record(JSON.parse(body));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, '요청을 읽을 수 없습니다.');
  } finally {
    reader.releaseLock();
  }
}

function evidence(value: unknown): SqlEvidence {
  if (!Array.isArray(value) || value.length > 16 ||
      !value.every(rows => Array.isArray(rows) && rows.length <= 500 &&
        rows.every(row => Array.isArray(row) && row.length <= 50 && row.every(cell =>
          cell === null || (typeof cell === 'number' && Number.isFinite(cell)) ||
          (typeof cell === 'string' && cell.length <= 8192))))) {
    throw new ApiError(400, 'SQL 실행 결과 형식이 올바르지 않습니다.');
  }
  return value as SqlEvidence;
}

function parseAnswer(input: unknown, question: Question, keepEvidence: boolean): Answer {
  const answer = record(input);
  const revealed = answer.revealed === true ? { revealed: true as const } : {};
  if (question.type === 'choice') {
    if (typeof answer.choice !== 'number' || !Number.isInteger(answer.choice) ||
        answer.choice < 0 || answer.choice >= (question.options?.length ?? 0)) {
      throw new ApiError(400, '보기 번호가 올바르지 않습니다.');
    }
    return { choice: answer.choice, ...revealed };
  }
  if (question.type === 'cards') {
    const tiles = new Set(question.cards?.map(card => card.id));
    if (!Array.isArray(answer.cards) || answer.cards.length !== question.slots?.length ||
        !answer.cards.every(id => id === null || (typeof id === 'string' && tiles.has(id)))) {
      throw new ApiError(400, '카드 배치 형식이 올바르지 않습니다.');
    }
    const placed = answer.cards.filter((id): id is string => id !== null);
    if (new Set(placed).size !== placed.length) throw new ApiError(400, '같은 카드를 두 번 배치할 수 없습니다.');
    return {
      cards: answer.cards,
      ...(keepEvidence && answer.evidence !== undefined ? { evidence: evidence(answer.evidence) } : {}),
      ...revealed,
    };
  }
  if (typeof answer.sql !== 'string' || answer.sql.length > 8192) {
    throw new ApiError(400, 'SQL 답안 형식이 올바르지 않습니다.');
  }
  return {
    sql: answer.sql,
    ...(keepEvidence && answer.evidence !== undefined ? { evidence: evidence(answer.evidence) } : {}),
    ...revealed,
  };
}

function parseAnswers(value: unknown, questions: Question[], keepEvidence: boolean): Answers {
  const supplied = record(value);
  const answers: Answers = {};
  for (const question of questions) {
    if (Object.hasOwn(supplied, question.id)) {
      answers[question.id] = parseAnswer(supplied[question.id], question, keepEvidence);
    }
  }
  if (Object.keys(supplied).length !== Object.keys(answers).length) {
    throw new ApiError(400, '이 활동에 포함되지 않은 문제의 답안이 있습니다.');
  }
  return answers;
}

function revisionOf(body: Record<string, unknown>, version: string): number {
  if (body.version !== version) throw new ApiError(409, '과정이 업데이트되었습니다. 페이지를 새로고침해 주세요.');
  if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 0) {
    throw new ApiError(400, '저장 버전이 올바르지 않습니다.');
  }
  return body.revision;
}

function hasBeginnerSupport(workbook: Workbook, kind: Activity['kind']): boolean {
  return workbook === active && workbook.id === '60' && kind === 'lesson';
}

function responseQuestion(
  question: Question,
  { showHints, showWalkthrough, showGuidedOptions }: {
    showHints: boolean;
    showWalkthrough?: boolean;
    showGuidedOptions?: boolean;
  },
) {
  return {
    id: question.id,
    concept: question.concept,
    prompt: question.prompt,
    type: question.type,
    options: question.options,
    ordered: question.ordered,
    check: question.check,
    mode: question.mode,
    cards: question.cards?.map(({ id, sql, label, retired }) => ({ id, sql, label, retired })),
    slots: question.slots?.map(({ label, prefix, suffix, initial, stage }) => ({ label, prefix, suffix, initial, stage })),
    guidedOptions: showGuidedOptions && question.type === 'cards' ? question.guidedOptions : undefined,
    guidance: showHints ? question.guidance : undefined,
    walkthrough: showWalkthrough ? question.walkthrough : undefined,
    hints: showHints ? question.hints : undefined,
    reference: question.reference,
  };
}

function publicLesson(lesson: Lesson) {
  const { id, title, summary, chapter, minutes } = lesson;
  return { id, title, summary, chapter, minutes };
}

function lessonStatus(lesson: Lesson, state: State) {
  if (state.completed.includes(lesson.id)) return 'complete';
  const previous = String(Number(lesson.id) - 1);
  return Number(lesson.id) === 1 || state.completed.includes(previous) ? 'ready' : 'locked';
}

function reviewQuestions(course: Course, state: State, today: string): Question[] {
  return dueConcepts(state.concepts, today).slice(0, reviewSize).flatMap(([concept, item]) => {
    const variants = course.reviews.filter(question => question.concept === concept);
    const previous = variants.findIndex(question => question.id === item.lastQuestionId);
    return variants.length ? [variants[(previous + 1) % variants.length]] : [];
  });
}

function reviewLesson(questions: Question[]): Lesson {
  return {
    id: 'review',
    title: '오늘의 복습',
    summary: '풀었던 문제의 개념을 새 문제로 다시 연습합니다.',
    chapter: 0,
    minutes: 10,
    explanation: ['먼저 기억나는 방법으로 풀어 보세요. 채점 후에는 해설을 확인할 수 있습니다.'],
    example: '',
    questions,
  };
}

async function workbookForActivity(db: D1Database, scope: Scope, activityId: string): Promise<Workbook> {
  const { user, workbook } = scope;
  let version = await db.prepare(
    `SELECT course_version FROM drafts
     WHERE user_id = ? AND activity_id = ? AND (active = 1 OR question_ids IS NOT NULL)
     ORDER BY updated_at DESC LIMIT 1`,
  ).bind(user.id, activityId).first<string>('course_version');
  if (!version && activityId !== 'review') {
    version = await db.prepare(
      `SELECT course_version FROM submissions
       WHERE user_id = ? AND activity_id = ?
       ORDER BY submitted_at DESC LIMIT 1`,
    ).bind(user.id, activityId).first<string>('course_version');
  }
  if (!version) return workbook;
  const selected = versions.get(version);
  if (!selected || selected.id !== workbook.id) throw new ApiError(409, '이어서 공부하려면 운영자가 기존 과정 버전을 복원해야 합니다.');
  return selected;
}

async function fetchState(db: D1Database, user: Identity, version: string): Promise<State> {
  // Keep the existing progress row as the anchor as content versions change.
  const row = await db.prepare(
    `SELECT course_version, revision, completed, concepts, active_days
     FROM learner_state WHERE user_id = ? ORDER BY revision DESC, course_version LIMIT 1`,
  ).bind(user.id).first<StoredState>();

  return row ? {
    exists: true,
    version: row.course_version,
    revision: row.revision,
    completed: JSON.parse(row.completed),
    concepts: JSON.parse(row.concepts),
    activeDays: JSON.parse(row.active_days),
  } : { version, revision: 0, completed: [], concepts: {}, activeDays: [], exists: false };
}

async function getScope(db: D1Database, identity: Identity, workbook: Workbook): Promise<Scope> {
  const user = workbook.id === '30' ? identity : { ...identity, id: await digest(`course:${identity.id}:${workbook.id}`) };
  return { user, workbook, state: await fetchState(db, user, workbook.course.version) };
}

async function hasLearningRecord(db: D1Database, scope: Scope | undefined): Promise<boolean> {
  if (!scope) return false;
  if (scope.state.exists) return true;
  const row = await db.prepare(
    `SELECT activity_id FROM drafts WHERE user_id = ? AND (active = 1 OR question_ids IS NOT NULL)
     UNION ALL SELECT activity_id FROM submissions WHERE user_id = ? LIMIT 1`,
  ).bind(scope.user.id, scope.user.id).first<string>('activity_id');
  return row !== null;
}

async function learningContext(db: D1Database, identity: Identity): Promise<LearningContext> {
  const preference = await db.prepare(
    'SELECT selected_course, carried_days FROM learner_course_preferences WHERE user_id = ?',
  ).bind(identity.id).first<CoursePreference>();
  const scopes = new Map(await Promise.all([...heads.values()].map(async workbook =>
    [workbook.id, await getScope(db, identity, workbook)] as const)));
  const [hasLegacy, hasNew] = await Promise.all([
    hasLearningRecord(db, scopes.get('30')),
    hasLearningRecord(db, scopes.get('60')),
  ]);
  const selected = preference?.selected_course ?? (hasLegacy || !scopes.has('60') ? '30' : '60');
  if (!scopes.has(selected)) throw new ApiError(409, '이어서 공부하려면 운영자가 기존 과정을 복원해야 합니다.');

  const availableDays = carryOverPrefix(
    scopes.get('30')?.state.completed ?? [],
    scopes.get('60')?.workbook.course.legacyCoverage ?? {},
  ).length;
  const carriedCount = preference?.carried_days ?? 0;
  return {
    user: identity, selected, scopes,
    continuity: {
      availableDays, nextDay: availableDays + 1, carriedCount,
      initialized: hasNew || preference?.carried_days != null,
      applied: carriedCount > 0,
    },
  };
}

function checkCourseScope(request: Request, context: LearningContext) {
  const claimed = request.headers.get('X-Workbook-Course');
  const writes = request.method !== 'GET' && request.method !== 'HEAD';
  if ((claimed !== null && claimed !== context.selected) || (claimed === null && writes && heads.size > 1)) {
    throw new ApiError(409, '학습 과정이 바뀌었습니다. 페이지를 새로고침해 주세요.', 'course_scope_changed');
  }
}

async function chooseCourse(db: D1Database, context: LearningContext, body: Record<string, unknown>): Promise<void> {
  const { courseId, carryOver } = body;
  if ((courseId !== '30' && courseId !== '60') || !context.scopes.has(courseId) ||
      (carryOver !== undefined && typeof carryOver !== 'boolean') || (carryOver && courseId !== '60')) {
    throw new ApiError(400, '선택할 수 있는 학습 과정이 아닙니다.');
  }
  if (carryOver && !context.continuity.initialized && !context.continuity.availableDays) {
    throw new ApiError(409, '이어갈 수 있는 완료 진도가 없습니다.');
  }

  const { id } = context.user;
  const current = context.selected;
  const writes = [db.prepare(
    `INSERT OR IGNORE INTO learner_course_preferences (user_id, selected_course) VALUES (?, ?)`,
  ).bind(id, current)];
  if (courseId === '30') {
    writes.push(db.prepare(
      'UPDATE learner_course_preferences SET selected_course = ? WHERE user_id = ? AND selected_course = ?',
    ).bind(courseId, id, current));
  } else {
    const scope = context.scopes.get('60')!;
    // The first choice is final. Progress and snapshots may have appeared after bootstrap.
    const count = carryOver ? context.continuity.availableDays : 0;
    writes.push(db.prepare(
      `UPDATE learner_course_preferences
       SET selected_course = '60', carried_days = COALESCE(carried_days, CASE
         WHEN EXISTS (SELECT 1 FROM learner_state WHERE user_id = ?)
           OR EXISTS (SELECT 1 FROM drafts WHERE user_id = ? AND (active = 1 OR question_ids IS NOT NULL))
           OR EXISTS (SELECT 1 FROM submissions WHERE user_id = ?)
         THEN 0 ELSE ? END)
       WHERE user_id = ? AND selected_course = ?`,
    ).bind(scope.user.id, scope.user.id, scope.user.id, count, id, current));

    if (count > 0) {
      const days = Array.from({ length: count }, (_, index) => String(index + 1));
      writes.push(db.prepare(
        `INSERT OR IGNORE INTO learner_state (user_id, course_version, revision, completed)
         SELECT ?, ?, 1, ? FROM learner_course_preferences
         WHERE user_id = ? AND selected_course = '60' AND carried_days = ?
           AND NOT EXISTS (SELECT 1 FROM learner_state WHERE user_id = ?)`,
      ).bind(scope.user.id, scope.workbook.course.version, JSON.stringify(days), id, count, scope.user.id));
    }
  }
  const results = await db.batch(writes);
  if (!results[1].meta.changes) {
    throw new ApiError(409, '다른 곳에서 학습 과정을 바꿨습니다. 페이지를 새로고침해 주세요.', 'course_scope_changed');
  }
}

async function fetchDraft(db: D1Database, user: Identity, version: string, activityId: string): Promise<StoredDraft | null> {
  return db.prepare(
    'SELECT revision, draft, question_ids, active FROM drafts WHERE user_id = ? AND course_version = ? AND activity_id = ?',
  ).bind(user.id, version, activityId).first<StoredDraft>();
}

async function fetchPrior(db: D1Database, user: Identity, version: string, activityId: string): Promise<Submission | undefined> {
  const result = await db.prepare(
    'SELECT result FROM submissions WHERE user_id = ? AND course_version = ? AND activity_id = ? ORDER BY submitted_at DESC LIMIT 1',
  ).bind(user.id, version, activityId).first<string>('result');
  return result ? JSON.parse(result) : undefined;
}

async function getActivity(
  db: D1Database, user: Identity, workbook: Workbook, state: State, activityId: string, now: Date, createReview = false,
): Promise<Activity> {
  const { course, lessonById, reviewById } = workbook;
  const version = course.version;
  if (activityId === 'review') {
    let draft = await fetchDraft(db, user, version, activityId);
    if (!draft?.question_ids && createReview) {
      const questions = reviewQuestions(course, state, localDay(now));
      if (!questions.length) throw new ApiError(404, '오늘 복습할 문제가 없습니다.');
      await db.prepare(
        `INSERT INTO drafts (user_id, course_version, activity_id, question_ids, updated_at)
         VALUES (?, ?, 'review', ?, ?)
         ON CONFLICT (user_id, course_version, activity_id) DO UPDATE SET question_ids = excluded.question_ids
         WHERE drafts.question_ids IS NULL`,
      ).bind(user.id, version, JSON.stringify(questions.map(question => question.id)), now.toISOString()).run();
      draft = await fetchDraft(db, user, version, activityId);
    }
    if (!draft?.question_ids) throw new ApiError(404, '오늘 복습할 문제가 없습니다.');
    const ids: string[] = JSON.parse(draft.question_ids);
    const questions = ids.map(id => reviewById.get(id));
    if (questions.some(question => !question)) throw new ApiError(409, '복습 문제 버전이 달라졌습니다.');
    return { lesson: reviewLesson(questions as Question[]), kind: 'review', draft };
  }

  const lesson = lessonById.get(activityId);
  if (!lesson) throw new ApiError(404, '수업을 찾을 수 없습니다.');
  if (lessonStatus(lesson, state) === 'locked') throw new ApiError(403, '이전 수업을 먼저 완료해 주세요.');
  return { lesson, kind: isExamDay(workbook.id, lesson.id) ? 'exam' : 'lesson', draft: await fetchDraft(db, user, version, activityId) };
}

function allQuestions(lesson: Lesson): Question[] {
  return lesson.challenge ? [...lesson.questions, lesson.challenge] : lesson.questions;
}

async function bootstrap(db: D1Database, context: LearningContext, today: string) {
  const { selected, scopes, continuity } = context;
  const { user, workbook: { course }, state } = scopes.get(selected)!;
  const carriedCount = selected === '60' ? continuity.carriedCount : 0;
  const drafts = await db.prepare(
    `SELECT activity_id AS id, updated_at AS updatedAt, course_version AS version
     FROM drafts WHERE user_id = ? AND active = 1 ORDER BY updated_at DESC`,
  ).bind(user.id).all<{ id: string; updatedAt: string; version: string }>();
  return json({
    user: context.user,
    courseId: selected,
    courses: [...scopes.entries()].sort(([left], [right]) => Number(right) - Number(left)).map(([id, scope]) => ({
      id,
      days: Number(id),
      title: `${id}일 과정`,
      completedCount: scope.state.completed.length,
      version: scope.workbook.course.version,
    })),
    examDays: examDays[selected],
    continuity,
    version: course.version,
    seed: course.seed,
    fixtures: course.fixtures,
    lessons: course.lessons.map(lesson => ({
      ...publicLesson(lesson),
      kind: isExamDay(selected, lesson.id) ? 'exam' : 'lesson',
      status: lessonStatus(lesson, state),
      carried: Number(lesson.id) <= carriedCount,
    })),
    drafts: drafts.results,
    dueCount: dueConcepts(state.concepts, today).length,
    today,
    streak: learningStreak(state.activeDays, today),
    completedCount: state.completed.length,
  });
}

async function getActivityResponse(
  db: D1Database, user: Identity, workbook: Workbook, activity: Activity, carriedCount: number,
) {
  const { lesson, draft, kind } = activity;
  const { course, id } = workbook;
  const current = heads.get(id);
  const currentLesson = current?.lessonById.get(lesson.id);
  const sharesExample = currentLesson?.example === lesson.example && current?.course.seed === course.seed;
  const visual = lesson.visual ?? (sharesExample ? currentLesson?.visual : undefined);
  const showBeginner = hasBeginnerSupport(workbook, kind);
  const beginner = showBeginner ? lesson.beginner : undefined;
  return json({
    ...publicLesson(lesson),
    version: course.version,
    seed: course.seed,
    fixtures: course.fixtures,
    kind,
    carried: kind === 'lesson' && Number(lesson.id) <= carriedCount,
    explanation: lesson.explanation,
    example: lesson.example,
    visual: kind === 'lesson' ? visual : undefined,
    exampleGuide: kind === 'lesson' ? lesson.exampleGuide ?? (sharesExample ? currentLesson?.exampleGuide : undefined) : undefined,
    beginner: beginner ? {
      goal: beginner.goal,
      glossary: beginner.glossary.map(({ sql, label }) => ({ sql, label })),
    } : undefined,
    questions: lesson.questions.map(question => responseQuestion(question, {
      showHints: kind !== 'exam',
      showWalkthrough: kind === 'lesson',
      showGuidedOptions: showBeginner,
    })),
    challenge: lesson.challenge ? responseQuestion(lesson.challenge, { showHints: kind !== 'exam' }) : undefined,
    draft: draft ? { answers: {}, ...JSON.parse(draft.draft), revision: draft.revision } : null,
    submission: kind === 'review' ? undefined : await fetchPrior(db, user, course.version, lesson.id),
  });
}

const conflict = '다른 곳에 저장된 답안이 있습니다. 새로고침한 후 이어서 진행해 주세요.';

async function saveDraft(
  db: D1Database, user: Identity, version: string, activity: Activity, body: Record<string, unknown>, now: Date,
) {
  const { lesson, draft, kind } = activity;
  const revision = revisionOf(body, version);
  if (revision !== (draft?.revision ?? 0)) throw new ApiError(409, conflict);
  if (kind === 'exam' && await fetchPrior(db, user, version, lesson.id)) {
    throw new ApiError(409, '이미 제출한 시험입니다.');
  }
  const questions = allQuestions(lesson);
  const progress: Progress = { answers: parseAnswers(body.answers, questions, false) };
  if (body.stage !== undefined) {
    if (typeof body.stage !== 'string' || body.stage.length > 40) throw new ApiError(400, '단계 값이 올바르지 않습니다.');
    progress.stage = body.stage;
  }
  if (body.index !== undefined) {
    if (typeof body.index !== 'number' || !Number.isInteger(body.index) || body.index < 0 ||
        body.index > questions.length) throw new ApiError(400, '문제 위치가 올바르지 않습니다.');
    progress.index = body.index;
  }
  if (body.practiceIndex !== undefined) {
    const practiceCount = lesson.questions.filter(question => question.type !== 'choice').length;
    if (kind !== 'lesson' || typeof body.practiceIndex !== 'number' || !Number.isInteger(body.practiceIndex) ||
        body.practiceIndex < 0 || body.practiceIndex >= practiceCount) {
      throw new ApiError(400, '실습 위치가 올바르지 않습니다.');
    }
    progress.practiceIndex = body.practiceIndex;
  }
  const payload = JSON.stringify(progress);
  if (new TextEncoder().encode(payload).byteLength > 80_000) throw new ApiError(413, '답안이 너무 길어 저장할 수 없습니다.');

  const saved = await db.prepare(
    `INSERT INTO drafts (user_id, course_version, activity_id, revision, draft, active, updated_at)
     SELECT ?, ?, ?, 1, ?, 1, ?
     WHERE ? = 0 OR EXISTS (
       SELECT 1 FROM drafts WHERE user_id = ? AND course_version = ? AND activity_id = ?
     )
     ON CONFLICT (user_id, course_version, activity_id) DO UPDATE SET
       revision = drafts.revision + 1, draft = excluded.draft, active = 1, updated_at = excluded.updated_at
     WHERE drafts.revision = ?
     RETURNING revision`,
  ).bind(user.id, version, lesson.id, payload, now.toISOString(), revision,
    user.id, version, lesson.id, revision).first<{ revision: number }>();
  if (!saved) throw new ApiError(409, conflict);
  return json(saved);
}

async function findSubmission(db: D1Database, user: Identity, version: string, attemptId: string) {
  return db.prepare(
    'SELECT request_hash, result FROM submissions WHERE user_id = ? AND course_version = ? AND attempt_id = ?',
  ).bind(user.id, version, attemptId).first<StoredSubmission>();
}

function idempotentResponse(previous: StoredSubmission, requestHash: string): Response {
  if (previous.request_hash !== requestHash) throw new ApiError(409, '이미 사용한 제출 번호입니다.');
  return json(JSON.parse(previous.result));
}

function stableAnswers(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)));
  });
}

async function submit(
  db: D1Database, scope: Scope, body: Record<string, unknown>, now: Date,
) {
  const { user, state } = scope;
  const { activityId, attemptId, version } = body;
  if (typeof activityId !== 'string' || typeof attemptId !== 'string' ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(attemptId)) throw new ApiError(400, '제출 번호가 올바르지 않습니다.');
  if (typeof version !== 'string' || !version || version.length > 128) throw new ApiError(400, '과정 버전이 올바르지 않습니다.');
  const requestHash = await digest(stableAnswers({ activityId, revision: body.revision, answers: body.answers }));
  const previous = await findSubmission(db, user, version, attemptId);
  if (previous) return idempotentResponse(previous, requestHash);

  const workbook = await workbookForActivity(db, scope, activityId);
  const { course, expected } = workbook;
  const revision = revisionOf(body, course.version);
  const { lesson, draft, kind } = await getActivity(db, user, workbook, state, activityId, now);
  if (revision !== (draft?.revision ?? 0)) throw new ApiError(409, conflict);
  if (kind === 'exam' && state.completed.includes(activityId)) throw new ApiError(409, '이미 제출한 시험입니다.');

  const questions = allQuestions(lesson);
  const answers = parseAnswers(body.answers, questions, true);
  if (kind !== 'exam' && lesson.questions.some(question => !answers[question.id])) {
    throw new ApiError(400, '각 문제에 답안을 입력해 주세요.');
  }
  const gradedQuestions = questions.filter(question => question !== lesson.challenge || answers[question.id]);
  const showBeginner = hasBeginnerSupport(workbook, kind);
  const results = gradedQuestions.map(question => gradeQuestion(
    question, answers[question.id], expected[question.id], showBeginner && question !== lesson.challenge,
  ));
  const qualifiedResults = results.map(result => answers[result.id]?.revealed ? { ...result, correct: false } : result);
  const total = lesson.questions.length;
  const correctCount = results.slice(0, total).filter(result => result.correct).length;
  const today = localDay(now);
  const submittedAt = now.toISOString();
  const completed = kind === 'review' || state.completed.includes(activityId)
    ? state.completed
    : [...state.completed, activityId];
  const concepts = advanceReviews(state.concepts, lesson.questions, qualifiedResults.slice(0, total), today, kind === 'review');
  const activeDays = state.activeDays.includes(today) ? state.activeDays : [...state.activeDays, today];
  const result: Submission = {
    activityId, version, attemptId, submittedAt, results, total, correctCount,
    score: Math.round(100 * correctCount / total),
    completed: true,
    answers: parseAnswers(body.answers, questions, false),
  };
  const serialized = JSON.stringify(result);
  if (new TextEncoder().encode(serialized).byteLength > 96_000) {
    throw new ApiError(413, '제출할 답안이 너무 깁니다.');
  }
  const commit = crypto.randomUUID();
  const committed = 'EXISTS (SELECT 1 FROM submissions WHERE user_id = ? AND course_version = ? AND attempt_id = ? AND commit_id = ?)';
  const committedBind = [user.id, course.version, attemptId, commit];

  const writes = await db.batch([
    db.prepare('INSERT OR IGNORE INTO learner_state (user_id, course_version) VALUES (?, ?)')
      .bind(user.id, state.version),
    db.prepare(
      `INSERT OR IGNORE INTO submissions (user_id, course_version, attempt_id, activity_id, request_hash, commit_id, submitted_at, result)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM learner_state AS state
       WHERE state.user_id = ? AND state.course_version = ? AND state.revision = ?
         AND COALESCE((SELECT revision FROM drafts WHERE user_id = ? AND course_version = ? AND activity_id = ?), 0) = ?`,
    ).bind(user.id, course.version, attemptId, activityId, requestHash, commit, submittedAt, serialized,
      user.id, state.version, state.revision, user.id, course.version, activityId, revision),
    db.prepare(
      `UPDATE learner_state SET revision = revision + 1, completed = ?, concepts = ?, active_days = ?
       WHERE user_id = ? AND course_version = ? AND ${committed}`,
    ).bind(JSON.stringify(completed), JSON.stringify(concepts), JSON.stringify(activeDays),
      user.id, state.version, ...committedBind),
    db.prepare(
      `INSERT INTO drafts (user_id, course_version, activity_id, revision, updated_at)
       SELECT ?, ?, ?, 1, ? WHERE ${committed}
       ON CONFLICT (user_id, course_version, activity_id) DO UPDATE SET
         revision = drafts.revision + 1, question_ids = NULL, active = 0, draft = '{}', updated_at = excluded.updated_at`,
    ).bind(user.id, course.version, activityId, submittedAt, ...committedBind),
  ]);
  if (writes[1].meta.changes) return json(result);
  const concurrent = await findSubmission(db, user, course.version, attemptId);
  if (concurrent) return idempotentResponse(concurrent, requestHash);
  throw new ApiError(409, conflict);
}

async function api(request: Request, url: URL, env: Env, identity: Identity) {
  const db = env.WORKBOOK_DB;
  const now = new Date();
  const { pathname } = url;
  const { method } = request;
  const context = await learningContext(db, identity);
  if (method === 'GET' && pathname === '/api/bootstrap') return bootstrap(db, context, localDay(now));
  checkCourseScope(request, context);

  if (method === 'PUT' && pathname === '/api/course') {
    await chooseCourse(db, context, await requestBody(request, url));
    return bootstrap(db, await learningContext(db, identity), localDay(now));
  }
  const scope = context.scopes.get(context.selected)!;
  const { user, state } = scope;
  const carriedCount = context.selected === '60' ? context.continuity.carriedCount : 0;
  if (method === 'GET' && pathname === '/api/history') {
    const rows = await db.prepare(
      'SELECT course_version, result FROM submissions WHERE user_id = ? ORDER BY submitted_at DESC LIMIT 100',
    ).bind(user.id).all<{ course_version: string; result: string }>();
    return json({ submissions: rows.results.map(row => ({ version: row.course_version, ...JSON.parse(row.result) })) });
  }
  if (method === 'GET' && pathname === '/api/review') {
    const workbook = await workbookForActivity(db, scope, 'review');
    return getActivityResponse(db, user, workbook, await getActivity(db, user, workbook, state, 'review', now, true), carriedCount);
  }
  const lessonMatch = /^\/api\/lessons\/(\d{1,2})$/.exec(pathname);
  if (method === 'GET' && lessonMatch) {
    const workbook = await workbookForActivity(db, scope, lessonMatch[1]);
    return getActivityResponse(db, user, workbook, await getActivity(db, user, workbook, state, lessonMatch[1], now), carriedCount);
  }
  const draftMatch = /^\/api\/drafts\/(\d{1,2}|review)$/.exec(pathname);
  if (method === 'PUT' && draftMatch) {
    const body = await requestBody(request, url);
    const workbook = await workbookForActivity(db, scope, draftMatch[1]);
    const activity = await getActivity(db, user, workbook, state, draftMatch[1], now);
    return saveDraft(db, user, workbook.course.version, activity, body, now);
  }
  const feedbackMatch = /^\/api\/feedback\/(\d{1,2}|review)$/.exec(pathname);
  if (method === 'POST' && feedbackMatch) {
    const workbook = await workbookForActivity(db, scope, feedbackMatch[1]);
    const activity = await getActivity(db, user, workbook, state, feedbackMatch[1], now);
    if (activity.kind === 'exam') throw new ApiError(403, '시험 해설은 제출 후 볼 수 있습니다.');
    const body = await requestBody(request, url);
    const question = allQuestions(activity.lesson).find(item => item.id === body.questionId);
    if (!question) throw new ApiError(404, '문제를 찾을 수 없습니다.');
    const showOptionFeedback = hasBeginnerSupport(workbook, activity.kind) && question !== activity.lesson.challenge;
    return json(gradeQuestion(
      question, parseAnswer(body.answer, question, true), workbook.expected[question.id], showOptionFeedback,
    ));
  }
  if (method === 'POST' && pathname === '/api/submissions') {
    return submit(db, scope, await requestBody(request, url), now);
  }
  throw new ApiError(404, '페이지를 찾을 수 없습니다.');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const identity = await authenticate(request, env, url);
    if (!identity) return json({ error: '허용된 계정으로 로그인해 주세요.' }, 403);
    try {
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const user = await scopeLearner(request, url, env.WORKBOOK_DB, identity);
        return await api(request, url, env, user);
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: '허용되지 않은 요청입니다.' }, 405);
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      for (const [name, value] of Object.entries(jsonHeaders)) response.headers.set(name, value);
      response.headers.set('Referrer-Policy', 'same-origin');
      response.headers.set('X-Frame-Options', 'DENY');
      return response;
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message, code: error.code }, error.status);
      console.error(error instanceof Error ? error.name : 'UnexpectedError');
      return json({ error: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500);
    }
  },
};
