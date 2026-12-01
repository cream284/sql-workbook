import './styles.css'
import { api, ApiError } from './api'
import { renderBeginnerDemo } from './beginner-demo'
import { type CardSelection, type GuidedPractice, composeSql, guidedAnswer, isCardAnswerComplete, isCardQuestion, place, placements, renderCardBuilder } from './cards'
import { clearSubmittedLocalDrafts, DraftSession, localActivities } from './drafts'
import { SqlRunner, sqlRunner } from './sql'
import { clearPending, sendSubmission, submissionPending } from './submissions'
import type { Activity, Answer, Bootstrap, CardQuestion, CourseId, LessonSummary, LessonVisual, Question, QuestionResult, SqlResult, Stage, Submission } from './types'

const legacyChapters = [
  { title: '필요한 행과 열 찾기', level: '입문', symbol: '▤' },
  { title: '숫자로 요약하기', level: '초급', symbol: 'Σ' },
  { title: '테이블 연결하기', level: '초급', symbol: '⨝' },
  { title: '쿼리를 단계로 나누기', level: '중급', symbol: '∷' },
  { title: '데이터 변경과 분석', level: '심화', symbol: '↗' },
  { title: '실무형 과제와 종합 평가', level: '응용', symbol: '✓' },
]
const extendedChapters = [
  { title: '표 읽기와 조회', level: '입문', symbol: '01' },
  { title: '조건과 정렬', level: '초급', symbol: '02' },
  { title: '조건 확장과 집계 입문', level: '초급', symbol: '03' },
  { title: '그룹별 요약', level: '초급', symbol: '04' },
  { title: '두 표 연결하기', level: '초급', symbol: '05' },
  { title: '조인 종합과 중간시험', level: '중급', symbol: '06' },
  { title: '서브쿼리', level: '중급', symbol: '07' },
  { title: '쿼리 나누고 합치기', level: '중급', symbol: '08' },
  { title: '테이블과 데이터 변경', level: '중급', symbol: '09' },
  { title: '윈도 함수', level: '심화', symbol: '10' },
  { title: '결과 검증과 프로젝트', level: '응용', symbol: '11' },
  { title: '전 범위 복습과 최종시험', level: '종합', symbol: '12' },
]
const stages: { id: Stage; title: string; minutes: number }[] = [
  { id: 'intro', title: '떠올리기', minutes: 3 },
  { id: 'concept', title: '개념과 예제', minutes: 4 },
  { id: 'practice', title: 'SQL 실습', minutes: 5 },
  { id: 'quiz', title: '확인 퀴즈', minutes: 3 },
]

const rootElement = document.querySelector<HTMLElement>('#app')
if (!rootElement) throw new Error('앱을 시작할 수 없습니다.')
const root = rootElement

let bootstrap: Bootstrap | undefined
let active: DraftSession | undefined
let closingDraft: Promise<boolean> | undefined
let history: Submission[] = []
let historyLoading = false
let selectedChapter = 0
let completedCache: Record<string, Submission> = {}
let chapterWasSelected = false
let courseChooserOpen = false
let courseSwitching = false
let courseSwitchError = ''
let feedback: Record<string, QuestionResult> = {}
let output: Record<string, { result?: SqlResult; error?: string }> = {}
let running = ''
let busy = false
let message = ''
let failure = ''
let requestId = 0
let confirmSubmit = false
let schemaOpen = false
let schema: SqlResult | undefined
let schemaRequest: Promise<SqlResult> | undefined
let schemaVersion: string | undefined
let exampleGuideIndex = 0
let revisitingConcept = false
let beginnerDemoStep = 0
let beginnerDemoSqlOpen = false
let beginnerDemoFullResult = false
let beginnerDemoFromQuiz = false
const selectedCards = new Map<string, CardSelection>()
const guidedPractices = new Map<string, GuidedPractice>()
const undoCards = new Map<string, (string | null)[][]>()
const shownHints = new Map<string, number>()
const shownWalkthroughSteps = new Map<string, number>()
const openReferences = new Set<string>()
const schemaRunner = new SqlRunner()

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character] ?? character,
)

const currentRoute = () => location.hash.slice(1)
const dayNumber = (id: string) => id.padStart(2, '0')
const chaptersForCourse = () => bootstrap?.courseId === '60' ? extendedChapters : legacyChapters
const examDays = () => bootstrap?.examDays ?? (bootstrap?.courseId === '60' ? ['30', '60'] : ['15', '30'])
const localScope = (data: Bootstrap) => data.courseId === '60' ? `${data.user.id}:60` : data.user.id
const choiceName = (index: number) => String.fromCharCode(65 + index)
const activityTitle = (id: string) => id === 'review' ? '오답 복습' :
  bootstrap?.lessons.find(lesson => lesson.id === id)?.title ?? `${id}회차`
const study = (id: string) => '#study/' + encodeURIComponent(id)
const canAnswer = () => !!active && !active.conflict && !busy
const done = (question: Question, answers: Record<string, Answer>) => {
  const answer = answers[question.id]
  if (isCardQuestion(question)) return isCardAnswerComplete(question, answer)
  return question.type === 'choice' ? Number.isInteger(answer?.choice) : Boolean(answer?.sql?.trim())
}
const activityVersion = (activity = active?.activity) => activity?.version ?? bootstrap?.version ?? ''
const activitySeed = () => active?.activity.seed ?? bootstrap?.seed ?? ''
const activityFixtures = () => active?.activity.fixtures ?? bootstrap?.fixtures ?? []
const showsBeginnerDemo = (activity: Activity) => bootstrap?.courseId === '60' && activity.kind === 'lesson' && !!activity.beginner

function resetBeginnerDemo() {
  beginnerDemoStep = 0
  beginnerDemoSqlOpen = false
  beginnerDemoFullResult = false
  beginnerDemoFromQuiz = false
}

function nav() {
  const route = currentRoute()
  const item = (id: string, title: string, badge?: number) =>
    `<a href="#${id}" class="nav-item${(id === 'home' ? !route || route === 'home' : route === id) ? ' current' : ''}"${(id === 'home' ? !route || route === 'home' : route === id) ? ' aria-current="page"' : ''}>${title}${badge ? `<span class="badge">${badge}</span>` : ''}</a>`
  return `<header class="site-header"><div class="shell header-inner">
    <a class="brand" href="#home"><span class="brand-mark" aria-hidden="true">&gt;_</span> SQL 워크북</a>
    <nav aria-label="주 메뉴">${item('home', '학습 지도')}${item('review', '복습', bootstrap?.dueCount)}${item('history', '시험 기록')}</nav>
    <span class="account" title="${escapeHtml(bootstrap?.user.email)}" aria-label="${escapeHtml(bootstrap?.user.email)}">${escapeHtml(bootstrap?.user.email.slice(0, 1).toUpperCase() ?? '')}</span>
  </div></header>`
}

function recentDrafts() {
  if (!bootstrap) return []
  const map = new Map<string, number>()
  const scope = localScope(bootstrap)
  for (const draft of [...bootstrap.drafts, ...localActivities(scope)]) {
    const updated = new Date(draft.updatedAt).getTime() || 0
    map.set(draft.id, Math.max(updated, map.get(draft.id) ?? 0))
  }
  if (submissionPending(scope, 'review')) map.set('review', Date.now())
  return [...map.entries()]
    .sort((first, second) => second[1] - first[1])
    .map(([id]) => id)
    .filter(id => id === 'review' || bootstrap?.lessons.some(lesson => lesson.id === id && (lesson.status === 'ready' || lesson.carried)))
}

function lessonCard(lesson: LessonSummary) {
  const status = lesson.carried ? '이전 진도 반영' : { locked: '잠김', ready: '학습하기', complete: '완료' }[lesson.status]
  const tag = lesson.status === 'locked' ? 'div' : 'a'
  return `<${tag} class="lesson-card ${lesson.status}${lesson.carried ? ' carried' : ''}" ${lesson.status === 'locked' ? 'aria-disabled="true"' : `href="${study(lesson.id)}"`}>
    <span class="day-number" aria-hidden="true">${lesson.status === 'complete' ? '✓' : dayNumber(lesson.id)}</span>
    <span class="lesson-card-copy">
      <strong>${escapeHtml(lesson.title)}</strong>
      <span>${escapeHtml(lesson.summary)}</span>
    </span>
    <span class="lesson-meta"><span>${lesson.minutes}분</span><span class="lesson-status">${status}${lesson.status === 'ready' ? ' →' : ''}</span></span>
  </${tag}>`
}

function renderCourseChooser(data: Bootstrap) {
  const { courses, courseId, continuity } = data
  const canCarry = Boolean(continuity && !continuity.initialized && continuity.availableDays > 0)
  const switchButton = (course: CourseId, text: string, carry = false) =>
    `<button class="button ${carry ? 'primary' : 'secondary'} small" type="button"
      data-action="switch-course" data-course="${course}" data-carry="${carry}" ${courseSwitching ? 'disabled' : ''}>${text}</button>`
  return `<section id="course-chooser" class="course-chooser" aria-labelledby="course-chooser-title">
    <div class="course-chooser-heading"><h2 id="course-chooser-title">학습 과정 선택</h2><p>과정별 진도, 복습, 시험 기록을 각각 이어갈 수 있어요.</p></div>
    <div class="course-choices">${courses.map(course => {
      const current = course.id === courseId
      const carryEligible = course.id === '60' && !course.completedCount && canCarry
      return `<article class="course-choice${current ? ' active-course' : ''}">
        <div class="course-choice-top"><h3>${escapeHtml(course.title)}</h3>${current ? '<span class="course-current">현재 과정</span>' : ''}</div>
        <p class="course-choice-count">${course.completedCount} / ${course.days}회차 완료</p>
        ${!current && carryEligible ? `<p class="course-continuity">이전 과정에서 익힌 내용으로 ${continuity.availableDays}회차까지 진도를 반영할 수 있어요.</p>
          <div class="course-choice-actions">${switchButton(course.id, `${continuity.nextDay}회차에서 시작`, true)}${switchButton(course.id, '1회차부터 시작')}</div>`
          : !current ? `<div class="course-choice-actions">${switchButton(course.id,
              course.id === '30' ? '30일 과정 열기' : continuity?.initialized ? '60일 과정 이어서 학습' : '60일 과정 시작')}</div>`
          : ''}
      </article>`
    }).join('')}</div>
    ${courseSwitching ? '<p class="course-switch-status" role="status">학습 과정을 여는 중입니다.</p>' : ''}
    ${courseSwitchError ? `<p class="course-switch-status" role="alert">${escapeHtml(courseSwitchError)}</p>` : ''}
  </section>`
}

function renderHome() {
  if (!bootstrap) return ''
  const { lessons, completedCount, dueCount } = bootstrap
  const next = lessons.find(lesson => lesson.status === 'ready')
  const current = next ?? lessons.at(-1)
  const resumeIds = recentDrafts()
  const resume = resumeIds[0]
  const chapters = chaptersForCourse()
  const chapter = chapters[selectedChapter] ?? chapters[0]
  const visibleLessons = lessons.filter(lesson => lesson.chapter === selectedChapter + 1)
  const chapterComplete = visibleLessons.filter(lesson => lesson.status === 'complete').length
  const percent = Math.round(100 * completedCount / lessons.length)
  const hasCourses = (bootstrap.courses?.length ?? 0) > 1
  const currentCourse = bootstrap.courses?.find(course => course.id === bootstrap?.courseId)
  return `<main class="shell home${bootstrap.courseId === '60' ? ' extended-course-home' : ''}">
    <div class="home-heading"><div><h1>학습 지도</h1><p>${escapeHtml(currentCourse?.title ?? `SQL ${lessons.length}일 과정`)} · ${chapters.length}개 챕터</p></div>
      ${hasCourses ? `<button class="button secondary" type="button" data-action="toggle-courses" aria-expanded="${courseChooserOpen}"${courseChooserOpen ? ' aria-controls="course-chooser"' : ''} ${courseSwitching ? 'disabled' : ''}>과정 선택 <span aria-hidden="true">${courseChooserOpen ? '▴' : '▾'}</span></button>` : ''}
    </div>
    ${hasCourses && courseChooserOpen ? renderCourseChooser(bootstrap) : ''}
    <div class="home-grid">
      <section class="next-card">
        <div class="next-card-copy">
          <p class="eyebrow">${resume ? '진행 중인 학습' : current && next ? `다음 회차 · ${current.minutes}분` : '과정 완료'}</p>
          <h2>${escapeHtml(resume ? activityTitle(resume) : current && next ? current.title : `${lessons.length}회차를 모두 마쳤어요.`)}</h2>
          <p>${escapeHtml(resume ? '마지막으로 저장한 위치에서 다시 시작해요.' : current && next ? current.summary : '오늘의 복습에서 배운 감각을 이어가세요.')}</p>
          <a class="button primary" href="${resume ? study(resume) : next ? study(next.id) : '#review'}">${resume ? '이어서 학습' : next ? '수업 시작' : '복습하기'} <span aria-hidden="true">→</span></a>
        </div>
        <div class="sql-motif" aria-hidden="true">
          <span class="sql-caption"><i></i><i></i><i></i> workbook.sql</span>
          <span><em>SELECT</em> skills</span><span><em>FROM</em> workbook</span>
          <span><em>ORDER BY</em> day<span class="sql-semicolon">;</span></span>
        </div>
      </section>
      <section class="progress-card" aria-label="과정 진행률">
        <h2>내 학습 진도</h2>
        <div class="progress-numbers"><strong>${completedCount}</strong><span> / ${lessons.length}회차 완료</span></div>
        <div class="progress-track" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100" aria-label="학습 진도"><span style="width:${percent}%"></span></div>
        ${bootstrap.courseId === '60' && bootstrap.continuity?.carriedCount ? `<p class="carried-note">이전 진도 ${bootstrap.continuity.carriedCount}회차 포함</p>` : ''}
        <a class="review-link" href="#review"><span>오늘의 복습</span><span>${dueCount}문제 <span aria-hidden="true">›</span></span></a>
      </section>
    </div>
    ${resumeIds.length > 1 ? `<section class="resume-list"><h2>진행 중인 다른 학습</h2>
      ${resumeIds.slice(1).map(id => `<a href="${study(id)}">${escapeHtml(activityTitle(id))} <span aria-hidden="true">→</span></a>`).join('')}</section>` : ''}
    <div class="chapter-area">
      <aside class="chapter-navigation"><h2>챕터</h2><div class="chapter-buttons">
        ${chapters.map((entry, index) => `<button type="button" data-action="chapter" data-index="${index}" class="chapter-option ${index === selectedChapter ? 'selected' : ''}" aria-pressed="${index === selectedChapter}"><span class="chapter-symbol" aria-hidden="true">${entry.symbol}</span><span><strong>${entry.title}</strong><small>${entry.level}</small></span></button>`).join('')}
      </div>${bootstrap.courseId === '60' ? `<div class="chapter-picker"><label for="chapter-picker">챕터 선택</label><select id="chapter-picker" data-chapter-picker>
        ${chapters.map((entry, index) => `<option value="${index}" ${index === selectedChapter ? 'selected' : ''}>${index + 1}. ${entry.title}</option>`).join('')}
      </select></div>` : ''}</aside>
      <section class="chapter-lessons"><div class="section-head"><div><p class="eyebrow">챕터 ${selectedChapter + 1} · ${chapter.level}</p><h2>${chapter.title}</h2></div><span class="section-count">${chapterComplete} / ${visibleLessons.length} 완료</span></div>
        <div class="lesson-list">${visibleLessons.map(lessonCard).join('')}</div>
      </section>
    </div>
  </main>`
}

function renderReview() {
  const count = bootstrap?.dueCount ?? 0
  const inProgress = recentDrafts().includes('review')
  const mistakes = history.flatMap(submission => submission.results.filter(result => !result.correct)
    .map(result => ({ result, date: submission.submittedAt, activityId: submission.activityId })))
  return `<main class="shell narrow overview-screen">
    <p class="eyebrow">간격 복습</p><h1>오늘의 복습</h1>
    <section class="overview-card"><div class="overview-symbol" aria-hidden="true">↻</div><h2>${count ? `기다리는 문제가 ${count}개 있어요` : inProgress ? '진행 중인 복습이 있어요' : '오늘의 복습을 모두 마쳤어요'}</h2>
      <p>${count || inProgress ? '밀린 문제부터 최대 3개를 풀어요. 같은 개념을 다른 질문과 데이터로 떠올려 보세요.' : '예정된 날짜에 다음 문제가 열립니다. 학습 지도에서 이어서 공부할 수 있어요.'}</p>
      <a class="button primary" href="${count || inProgress ? study('review') : '#home'}">${inProgress ? '복습 이어서 하기' : count ? '10분 복습 시작' : '학습 지도로'} <span aria-hidden="true">→</span></a>
    </section>
    <section class="overview-card"><h2>오답 기록</h2>
      ${historyLoading ? '<p role="status">오답 기록을 불러오는 중입니다.</p>' :
        message ? `<p role="status">${escapeHtml(message)}</p>` :
        mistakes.length ? `<div class="solution-list">
          ${mistakes.map(({ result, date, activityId }) => `<details class="solution"><summary>${escapeHtml(activityTitle(activityId))} · ${escapeHtml(date?.slice(0, 10) ?? '')}</summary>${renderFeedback(result)}</details>`).join('')}
        </div>` : '<p>제출한 수업과 시험의 오답이 여기에 기록됩니다.</p>'}
    </section>
  </main>`
}

function renderHistory() {
  return `<main class="shell narrow overview-screen"><p class="eyebrow">평가</p><h1>시험 기록</h1>
    ${historyLoading ? '<p role="status">시험 기록을 불러오는 중입니다.</p>' : ''}
    ${message ? `<p role="status">${escapeHtml(message)}</p>` : ''}
    <div class="exam-list">${examDays().map((id, index) => {
      const record = history.find(result => result.activityId === id) ?? completedCache[id]
      const lesson = bootstrap?.lessons.find(item => item.id === id)
      return `<section class="exam-card"><div><p class="eyebrow">${escapeHtml(id)}회차 · ${lesson?.minutes ?? (index === 0 ? 30 : 40)}분</p><h2>${index === 0 ? '중간시험' : '최종시험'}</h2>
        <p>${record ? `${record.correctCount} / ${record.total}개 정답` : lesson?.status === 'ready' ? '이전 회차를 마쳤어요.' : '이전 회차를 마치면 열립니다.'}</p></div>
        ${record ? `<div class="exam-score"><strong>${record.score}점</strong><a href="${study(id)}">결과 보기 <span aria-hidden="true">→</span></a></div>` :
          lesson?.status === 'ready' ? `<a class="button secondary" href="${study(id)}">${recentDrafts().includes(id) ? '이어서 풀기' : '시험 시작'}</a>` : '<span class="status-tag">잠김</span>'}
      </section>`
    }).join('')}</div>
  </main>`
}

function resultTable(result: SqlResult, limit?: number) {
  if (!result.columns.length) return '<p class="result-empty">실행을 완료했습니다.</p>'
  const rows = result.rows.slice(0, limit)
  return `<div class="result-scroll"><table class="result-table"><thead><tr>${result.columns.map(column => `<th scope="col">${escapeHtml(column)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => cell === null ? '<td class="null-cell">NULL</td>' : `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="result-count">결과 ${result.rows.length}행${rows.length < result.rows.length ? ` · 앞 ${rows.length}행 표시` : ''}</p>`
}

function sqlOutput(id: string, limit?: number) {
  const value = output[id]
  if (running === id) return '<p class="result-empty" role="status">SQL을 실행하는 중입니다.</p>'
  if (value?.result) return resultTable(value.result, limit)
  if (value?.error) return `<p class="result-empty sql-error" role="alert">${escapeHtml(value.error)}</p>`
  return '<p class="result-empty">실행 결과가 여기에 표시됩니다.</p>'
}

function sqlPanel(question: Question, answer: Answer) {
  return `<section class="sql-panel"><div class="editor-head"><label for="sql-${escapeHtml(question.id)}">SQL 편집기</label><span>SQLite</span></div>
    <textarea id="sql-${escapeHtml(question.id)}" data-sql="${escapeHtml(question.id)}" rows="7" spellcheck="false" maxlength="8000" placeholder="SELECT …" ${!canAnswer() ? 'disabled' : ''}>${escapeHtml(answer.sql)}</textarea>
    <div class="editor-actions">
      ${running === question.id ? '<button class="button secondary small" type="button" data-action="cancel-sql">실행 중단</button>' :
        `<button class="button dark small" type="button" data-action="sql" data-id="${escapeHtml(question.id)}" ${busy ? 'disabled' : ''}>SQL 실행 <span aria-hidden="true">▷</span></button>`}
      <kbd>Ctrl + Enter</kbd>
    </div>
    ${schemaPanel(question.id)}
    <div class="sql-results" id="result-${escapeHtml(question.id)}" aria-live="polite">${sqlOutput(question.id)}</div>
  </section>`
}

function schemaPanel(id: string) {
  return `<details class="sql-schema" ${schemaOpen ? 'open' : ''}><summary>테이블 구조</summary>
    <div id="schema-${escapeHtml(id)}">${schema ? renderSchema(schema) : '<p>테이블을 불러오는 중입니다.</p>'}</div></details>`
}

function renderSchema(result: SqlResult) {
  return result.rows.map(row => `<section><strong>${escapeHtml(row[0])}</strong><pre class="code-example">${escapeHtml(row[1])}</pre></section>`).join('')
}

function questionSupport(question: Question, showHints = true) {
  const hints = showHints ? question.hints ?? [] : []
  const reference = question.reference ?? []
  const count = shownHints.get(question.id) ?? 0
  const id = escapeHtml(question.id)
  if (!hints.length && !reference.length) return ''
  return `<div class="question-support">
    ${hints.length ? `<div class="question-hints">
      ${count ? `<ol aria-label="공개한 힌트">${hints.slice(0, count).map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ol>` : ''}
      ${count < hints.length ? `<button class="button secondary small" type="button" data-action="hint" data-id="${id}">${count ? '다음 힌트' : '힌트 보기'}</button>` : ''}
    </div>` : ''}
    ${reference.length ? `<details class="question-reference" data-id="${id}" ${openReferences.has(question.id) ? 'open' : ''}>
      <summary>관련 개념</summary><ul>${reference.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul></details>` : ''}
  </div>`
}

function questionContent(question: Question, showFeedback: boolean, practice = false) {
  const answer = active?.data.answers[question.id] ?? {}
  const isCard = isCardQuestion(question)
  const guidedPractice = practice && isCard ? guidedPracticeFor(question) : undefined
  const builder = isCard ? renderCardBuilder(question, answer, {
    selected: selectedCards.get(question.id),
    guidance: showFeedback ? question.guidance : undefined,
    walkthroughCount: practice && !guidedPractice ? (shownWalkthroughSteps.get(question.id) ?? 0) : undefined,
    guidedPractice,
    goal: guidedPractice ? active?.activity.beginner?.goal : undefined,
    slotFirst: showFeedback,
    undoCount: undoCards.get(question.id)?.length ?? 0,
    disabled: !canAnswer(),
    escape: escapeHtml,
    schema: schemaPanel(question.id),
    output: sqlOutput(question.id),
    running: running === question.id,
  }) : ''
  return `<fieldset class="question-body" ${!canAnswer() ? 'disabled' : ''}><legend>${escapeHtml(question.prompt)}</legend>
    ${question.type === 'choice' ? `<div class="choice-list">
      ${(question.options ?? []).map((option, index) => `<label class="choice"><input type="radio" name="${escapeHtml(question.id)}" data-choice="${escapeHtml(question.id)}" value="${index}" ${index === answer.choice ? 'checked' : ''}><span class="choice-letter" aria-hidden="true">${choiceName(index)}</span><span>${escapeHtml(option)}</span></label>`).join('')}
    </div>` : builder || sqlPanel(question, answer)}
    ${showFeedback ? questionSupport(question, !guidedPractice) : question.type === 'choice' ? schemaPanel(question.id) : ''}
    ${showFeedback ? `<div class="feedback-section"><button class="button secondary small" type="button" data-action="feedback" data-id="${escapeHtml(question.id)}" ${busy ? 'disabled' : ''}>답 확인</button>
      <div id="feedback-${escapeHtml(question.id)}" aria-live="polite">${feedback[question.id] ? renderFeedback(feedback[question.id], question.type === 'choice' && Boolean(active?.activity.beginner) && active?.data.stage === 'quiz') : ''}</div></div>` : ''}
  </fieldset>`
}

function renderFeedback(result: QuestionResult, canRevisitDemo = false) {
  return `<div class="answer-feedback ${result.correct ? 'correct' : 'incorrect'}">
    <strong>${result.correct ? '정답이에요' : '다시 확인해 보세요'}</strong>
    ${result.misconception ? `<p>${escapeHtml(result.misconception)}</p>` : ''}
    <p>${escapeHtml(result.explanation)}</p>
    ${!result.correct && result.answer != null ? `<p>정답 · ${choiceName(result.answer)}</p>` : ''}
    ${!result.correct && result.sql ? `<pre class="code-example">${escapeHtml(result.sql)}</pre>` : ''}
    ${!result.correct && canRevisitDemo ? '<button class="button secondary small" type="button" data-action="beginner-demo-restart">시범 다시 보기</button>' : ''}
  </div>`
}

function renderOutcome(activity: Activity, submission: Submission) {
  const allQuestions = [...activity.questions, ...(activity.challenge ? [activity.challenge] : [])]
  const next = bootstrap?.lessons.find(lesson => lesson.status === 'ready')
  return `<section class="activity-card outcome">
    <div class="outcome-head"><div class="overview-symbol" aria-hidden="true">✓</div>
      <p class="eyebrow">${activity.kind === 'exam' ? '시험 제출 완료' : '학습 완료'}</p>
      <h2>${submission.score}점</h2><p>${submission.correctCount} / ${submission.total}개 정답</p>
      ${activity.kind === 'exam' ? '<p class="muted">권장 숙달 기준은 80점입니다.</p>' : ''}
    </div>
    <div class="solution-list">
      ${submission.results.map((result, index) => `<details class="solution"><summary><span class="solution-indicator ${result.correct ? 'correct' : 'incorrect'}" aria-label="${result.correct ? '정답' : '오답'}">${result.correct ? '✓' : '×'}</span> <span>${index + 1}. ${escapeHtml(allQuestions.find(question => question.id === result.id)?.prompt ?? result.concept)}</span></summary>${renderFeedback(result)}</details>`).join('')}
    </div>
    <div class="activity-actions"><a class="button secondary" href="#home">학습 지도</a>
      ${activity.kind === 'lesson' ? '<button class="button secondary" type="button" data-action="revisit-concept">개념과 예제 다시 보기</button>' : ''}
      ${next && next.id !== activity.id ? `<a class="button primary" href="${study(next.id)}">다음 회차 <span aria-hidden="true">→</span></a>` : `<a class="button primary" href="#review">복습으로 <span aria-hidden="true">→</span></a>`}
    </div>
  </section>`
}

function lessonIntro(activity: Activity) {
  const due = bootstrap?.dueCount ?? 0
  const first = activity.id === '1'
  if (showsBeginnerDemo(activity)) {
    return `<section class="activity-card stage-content"><h2>오늘 할 일</h2>
      <p>${escapeHtml(activity.beginner?.goal)}</p>
      ${due && !first ? '<a class="button secondary" href="#study/review">오늘의 복습 풀기</a>' : ''}
      <div class="activity-actions"><button class="button primary" type="button" data-action="stage" data-stage="concept">개념과 예제 보기 <span aria-hidden="true">→</span></button></div>
    </section>`
  }
  return `<section class="activity-card stage-content"><h2>${first ? '첫 쿼리 전에 생각해 보기' : '지난 내용 떠올리기'}</h2>
    <p>${first ? '상품 목록에서 이름만 보고 싶다면, 표의 어느 부분을 꺼내야 할까요? 떠오르는 답을 생각한 뒤 첫 예제로 확인해 보세요.' :
      due ? '예정된 복습 문제를 먼저 풀면, 지금 수업에 앞서 지난 개념을 떠올릴 수 있어요.' : '이전 회차에서 가장 최근에 배운 SQL을 한 줄 떠올려 보세요.'}</p>
    ${due && !first ? '<a class="button secondary" href="#study/review">오늘의 복습 풀기</a>' : ''}
    <div class="activity-actions"><button class="button primary" type="button" data-action="stage" data-stage="concept">개념과 예제 보기 <span aria-hidden="true">→</span></button></div>
  </section>`
}

function renderLessonVisual(visual: LessonVisual) {
  return `<figure class="concept-visual"><figcaption>${escapeHtml(visual.caption)}</figcaption>
    <ol class="concept-steps" role="list">${visual.steps.map(step => {
      const columns = step.columns ?? []
      const rows = step.rows ?? []
      return `<li class="concept-step">
        <p class="concept-step-label">${escapeHtml(step.label)}</p>
        ${columns.length ? `<div class="concept-table-scroll" role="region" tabindex="0" aria-label="${escapeHtml(step.label)} 표">
          <table class="concept-table"><thead><tr>${columns.map(column => `<th scope="col">${escapeHtml(column)}</th>`).join('')}</tr></thead>
            <tbody>${rows.map(row => `<tr>${row.map(cell => cell === null ? '<td class="null-cell">NULL</td>' : `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table></div>
          ${step.rows && rows.length === 0 ? '<p class="concept-step-note">결과 0행</p>' : ''}` : ''}
        ${step.note ? `<p class="concept-step-note">${escapeHtml(step.note)}</p>` : ''}
      </li>`
    }).join('')}</ol></figure>`
}

function renderExampleCode(sql: string, fragment?: string) {
  if (!fragment) return escapeHtml(sql)
  const start = sql.indexOf(fragment)
  if (start < 0) return escapeHtml(sql)
  const end = start + fragment.length
  return `${escapeHtml(sql.slice(0, start))}<mark>${escapeHtml(sql.slice(start, end))}</mark>${escapeHtml(sql.slice(end))}`
}

function renderExampleEffect(step: NonNullable<Activity['exampleGuide']>['steps'][number], index: number) {
  return `<p class="example-guide-label"><span class="example-guide-number" aria-hidden="true">${index + 1}</span>${escapeHtml(step.label)}</p>
    <code>${escapeHtml(step.sql)}</code>
    <p>${escapeHtml(step.effect)}</p>`
}

function renderLessonExample(activity: Activity, showExecution = true) {
  const guide = activity.exampleGuide
  const selected = guide?.steps[exampleGuideIndex]
  const panel = `<div class="sql-panel example-panel"><div class="editor-head"><label>예제 SQL</label><span>SQLite</span></div>
    <pre id="example-sql-code" class="code-example"><code>${renderExampleCode(activity.example, selected?.sql)}</code></pre>
    ${showExecution ? `<div class="editor-actions">${running === 'example' ? '<button class="button secondary small" type="button" data-action="cancel-sql">실행 중단</button>' : '<button class="button dark small" type="button" data-action="sql" data-id="example">예제 실행 ▷</button>'}</div>
    <div class="sql-results" aria-live="polite">${sqlOutput('example')}</div>` : ''}</div>`
  if (!guide || !selected) return panel

  return `<figure class="example-guide"><figcaption>${escapeHtml(guide.caption)}</figcaption>
    <div class="example-guide-steps" role="group" aria-label="예제 SQL 구문 선택">
      ${guide.steps.map((step, index) => `<button class="example-guide-step" type="button"
        data-action="example-guide-step" data-index="${index}" aria-pressed="${index === exampleGuideIndex}"
        aria-controls="example-sql-code example-guide-effect"><span class="example-guide-number">${index + 1}</span>
        <span>${escapeHtml(step.label)}</span></button>`).join('')}
    </div>
    <div class="example-guide-grid">
      <div id="example-guide-effect" class="example-guide-effect" aria-live="polite" aria-atomic="true">
        ${renderExampleEffect(selected, exampleGuideIndex)}
      </div>
      ${panel}
    </div>
  </figure>`
}

function lessonConcept(activity: Activity, readOnly = false) {
  if (showsBeginnerDemo(activity)) {
    return renderBeginnerDemo(activity, {
      step: beginnerDemoStep,
      readOnly,
      fromQuiz: beginnerDemoFromQuiz,
      sqlOpen: beginnerDemoSqlOpen,
      fullResult: beginnerDemoFullResult,
      canExpandResult: (output.example?.result?.rows.length ?? 0) > 5,
      running: running === 'example',
      escape: escapeHtml,
      result: () => sqlOutput('example', beginnerDemoFullResult ? undefined : 5),
      example: () => renderLessonExample(activity, false),
    })
  }
  return `<section class="activity-card stage-content"><h2>개념과 예제</h2>
    ${activity.explanation.map(line => `<p class="lesson-paragraph">${escapeHtml(line)}</p>`).join('')}
    ${activity.visual ? renderLessonVisual(activity.visual) : ''}
    ${activity.example ? renderLessonExample(activity) : ''}
    <div class="activity-actions">${readOnly
      ? '<button class="button secondary" type="button" data-action="return-outcome">결과로 돌아가기</button>'
      : '<button class="button secondary" type="button" data-action="stage" data-stage="intro">이전</button><button class="button primary" type="button" data-action="stage" data-stage="practice">실습하기 <span aria-hidden="true">→</span></button>'}</div>
  </section>`
}

function lessonPracticeQuestions(activity: Activity) {
  return activity.questions.filter(question => question.type !== 'choice')
}

function currentPracticeIndex(session: DraftSession) {
  const questions = lessonPracticeQuestions(session.activity)
  const firstUnanswered = questions.findIndex(question => !done(question, session.data.answers))
  const lastIndex = Math.max(0, questions.length - 1)
  const preferred = session.data.practiceIndex ?? (firstUnanswered >= 0 ? firstUnanswered : lastIndex)
  return Math.min(Math.max(0, preferred), lastIndex)
}

function lessonPractice(activity: Activity) {
  const questions = lessonPracticeQuestions(activity)
  const index = active ? currentPracticeIndex(active) : 0
  const practiceQuestion = questions[index]
  return `<section class="activity-card stage-content"><h2>SQL 실습</h2>
    ${questions.length > 1 ? `<div class="practice-questions" role="group" aria-label="실습 문제">
      ${questions.map((question, number) => `<button class="button secondary small" type="button"
        data-action="practice-question" data-index="${number}" aria-pressed="${number === index}"
        ${!canAnswer() ? 'disabled' : ''}>실습 ${number + 1}${active && done(question, active.data.answers) ? ' · 작성 완료' : ''}</button>`).join('')}
    </div>` : ''}
    ${practiceQuestion ? questionContent(practiceQuestion, true, active?.data.stage === 'practice') : `<p>${escapeHtml(activity.summary)}</p>`}
    <div class="activity-actions">
      ${index > 0
        ? `<button class="button secondary" type="button" data-action="practice-question" data-index="${index - 1}">이전 실습</button>`
        : '<button class="button secondary" type="button" data-action="stage" data-stage="concept">이전</button>'}
      ${index < questions.length - 1
        ? `<button class="button primary" type="button" data-action="practice-question" data-index="${index + 1}">다음 실습 <span aria-hidden="true">→</span></button>`
        : '<button class="button primary" type="button" data-action="stage" data-stage="quiz">확인 퀴즈 <span aria-hidden="true">→</span></button>'}
    </div>
  </section>`
}

function lessonChallenge(activity: Activity) {
  if (!activity.challenge) return lessonPractice(activity)
  return `<section class="activity-card stage-content">
    <p class="eyebrow">10분 · 선택 활동</p><h2>선택 도전</h2>
    ${questionContent(activity.challenge, true)}
    <div class="activity-actions"><button class="button primary" type="button" data-action="stage" data-stage="quiz">확인 퀴즈로 돌아가기</button></div>
  </section>`
}

function quizQuestions(activity: Activity) {
  if (activity.kind !== 'lesson') return activity.questions
  const confirmation = activity.questions.filter(question => question.type === 'choice')
  return confirmation.length ? confirmation : activity.questions
}

function openUnansweredPractice(session: DraftSession) {
  if (quizQuestions(session.activity) === session.activity.questions) return false
  const index = lessonPracticeQuestions(session.activity).findIndex(question => !done(question, session.data.answers))
  if (index < 0) return false
  session.update({ stage: 'practice', practiceIndex: index })
  message = `실습 ${index + 1}번의 답을 작성하면 확인 퀴즈로 넘어갈 수 있어요.`
  return true
}

function renderQuiz(session: DraftSession) {
  const { activity, data } = session
  const isTimed = activity.kind === 'exam'
  const questions = quizQuestions(activity)
  const index = Math.min(data.index, questions.length - 1)
  const question = questions[index]
  const answered = questions.filter(item => done(item, data.answers)).length
  if (!question) return `<section class="activity-card stage-content"><h2>지금 풀 복습 문제가 없어요</h2><a class="button primary" href="#home">학습 지도로</a></section>`
  const total = questions.length
  const last = index === total - 1
  const challenge = activity.challenge
  return `<section class="activity-card stage-content">
    <div class="quiz-header"><h2>${activity.kind === 'lesson' ? '확인 퀴즈' : isTimed ? '시험 문제' : '복습 문제'}</h2><span>${answered} / ${total} 답변</span></div>
    <ol class="questions" aria-label="문항 목록">${questions.map((item, number) => `<li><button type="button" data-action="question" data-index="${number}" class="${index === number ? 'current ' : ''}${done(item, data.answers) ? 'answered' : ''}" aria-label="${number + 1}번${done(item, data.answers) ? ' 답변 완료' : ''}" ${index === number ? 'aria-current="step"' : ''}>${number + 1}</button></li>`).join('')}</ol>
    <p class="eyebrow question-kicker">문항 ${index + 1}</p>
    ${questionContent(question, !isTimed)}
    ${challenge && last ? '<button class="button secondary challenge-entry" type="button" data-action="stage" data-stage="challenge">선택 도전 · 10분 <span aria-hidden="true">→</span></button>' : ''}
    ${confirmSubmit ? `<div class="notice warning">미응답 ${total - answered}문항은 오답으로 채점됩니다. 답안을 제출할까요?</div>` : ''}
    <div class="activity-actions">
      ${index > 0 ? `<button class="button secondary" type="button" data-action="question" data-index="${index - 1}">이전 문제</button>` : activity.kind === 'lesson' ? '<button class="button secondary" type="button" data-action="stage" data-stage="practice">실습으로</button>' : ''}
      ${last ? `<button class="button primary" type="button" data-action="submit" ${busy || session.conflict ? 'disabled' : ''}>${busy ? '처리 중…' : confirmSubmit ? '최종 제출' : isTimed ? '시험 제출' : '답안 제출'}<span aria-hidden="true"> →</span></button>` :
      `<button class="button primary" type="button" data-action="question" data-index="${index + 1}">다음 문제 <span aria-hidden="true">→</span></button>`}
    </div>
  </section>`
}

const saveLabels = {
  idle: '',
  saving: '저장 중…',
  saved: '저장됨',
  local: '이 기기에 저장됨 · 동기화 대기',
  conflict: '저장 충돌',
  error: '저장 실패',
}

function renderActivity(session: DraftSession) {
  const { activity, data } = session
  const status = saveLabels[session.status]
  const chapter = chaptersForCourse()[activity.chapter - 1]
  const chapterLabel = activity.kind === 'review' ? '간격 복습' : `챕터 ${activity.chapter} · ${chapter?.level ?? ''} · ${activity.id}회차`
  return `<main class="shell narrow activity">
    <div class="activity-top"><a class="back-link" href="#${activity.kind === 'review' ? 'review' : 'home'}">← ${activity.kind === 'review' ? '복습' : '학습 지도'}</a>
      ${activity.submission ? '' : `<div class="save-area"><span id="save-status" role="status">${status}</span><button class="button secondary small" type="button" data-action="save-exit" ${busy ? 'disabled' : ''}>저장하고 나가기</button></div>`}
    </div>
    <div class="activity-heading"><p class="eyebrow">${chapterLabel} · ${activity.minutes}분</p><h1>${escapeHtml(activity.title)}</h1><p>${escapeHtml(activity.summary)}</p></div>
    ${activity.carried && !activity.submission ? '<p class="notice">이전 과정의 진도가 반영된 회차입니다. 개념과 예제를 다시 보거나 문제를 풀 수 있어요.</p>' : ''}
    ${activity.kind === 'exam' && !activity.submission ? '<div class="exam-note">권장 시간이 지나도 제출할 수 있습니다. 해설은 제출 후에 열립니다.</div>' : ''}
    ${activity.kind === 'lesson' && !activity.submission ? `<ol class="stage-track" aria-label="수업 단계">
      ${stages.map((stage, index) => `<li><button class="${stage.id === data.stage ? 'current' : ''}" type="button" data-action="stage" data-stage="${stage.id}" ${stage.id === data.stage ? 'aria-current="step"' : ''}><span>${index + 1}</span>${stage.title}</button></li>`).join('')}
    </ol>` : ''}
    ${session.conflict ? '<section class="notice warning"><h2>두 기기에 서로 다른 초안이 있어요</h2><p>계속 작성할 초안을 선택해 주세요.</p><div><button type="button" class="button primary small" data-action="keep-local">이 기기 초안</button><button type="button" class="button secondary small" data-action="keep-remote">서버 초안</button></div></section>' : ''}
    ${message ? `<p class="notice ${message.includes('다시 로그인') ? 'warning' : ''}" role="status">${escapeHtml(message)} ${message.includes('다시 로그인') ? '<button type="button" class="text-button" data-action="reload">다시 로그인</button>' : ''}</p>` : ''}
    ${activity.submission ? revisitingConcept ? lessonConcept(activity, true) : renderOutcome(activity, activity.submission) :
      data.stage === 'intro' ? lessonIntro(activity) : data.stage === 'concept' ? lessonConcept(activity) :
      data.stage === 'practice' ? lessonPractice(activity) : data.stage === 'challenge' ? lessonChallenge(activity) : renderQuiz(session)}
  </main>`
}

function render() {
  const route = currentRoute()
  const title = active?.activity.title ?? (route === 'history' ? '시험 기록' : route === 'review' ? '오늘의 복습' : '학습 지도')
  document.title = title + ' · SQL 워크북'
  if (!bootstrap || failure) {
    root.innerHTML = `<main class="shell narrow loading-screen"><a class="brand" href="#home"><span class="brand-mark" aria-hidden="true">&gt;_</span> SQL 워크북</a>
      ${failure ? `<h1>학습 앱을 열 수 없습니다</h1><p role="alert">${escapeHtml(failure)}</p><button class="button primary" type="button" data-action="reload">다시 열기</button>` : '<p role="status">학습 기록을 불러오는 중입니다.</p>'}
    </main>`
    return
  }
  const body = active ? renderActivity(active) : route.startsWith('study/') ?
    `<main class="shell narrow loading-screen"><a class="back-link" href="#home">← 학습 지도</a><p role="status">${escapeHtml(message || '학습을 불러오는 중입니다.')}</p>${message ? '<button class="button secondary" type="button" data-action="retry">다시 시도</button>' : ''}</main>` :
    route === 'review' ? renderReview() : route === 'history' ? renderHistory() : renderHome()
  root.innerHTML = nav() + body
}

function updateSaveStatus(session: DraftSession) {
  if (session !== active) return
  if (session.conflict || session.activity.submission) {
    render()
    return
  }
  const label = root.querySelector('#save-status')
  if (label) label.textContent = saveLabels[session.status]
}

async function refresh() {
  bootstrap = await api<Bootstrap>('/bootstrap')
  const next = bootstrap.lessons.find(lesson => lesson.status === 'ready')
  if (!chapterWasSelected) selectedChapter = (next?.chapter ?? chaptersForCourse().length) - 1
}

async function selectCourse(course: CourseId, carryOver: boolean) {
  if (!bootstrap || bootstrap.courseId === course || courseSwitching || active) return
  courseSwitching = true
  courseSwitchError = ''
  render()
  try {
    await closingDraft
    await api<Bootstrap>('/course', 'PUT', { courseId: course, carryOver })
    window.history.replaceState(null, '', '#home')
    window.location.reload()
  } catch (error) {
    if (error instanceof ApiError && error.status === 0) {
      // The course may have changed even if its response did not reach this tab.
      try {
        await refresh()
      } catch (refreshError) {
        if (refreshError instanceof ApiError &&
            (refreshError.code === 'course_scope_changed' || refreshError.code === 'learner_scope_changed')) return
      }
    }
    courseSwitching = false
    courseSwitchError = error instanceof Error ? error.message : '학습 과정을 바꿀 수 없습니다.'
    render()
  }
}

async function navigate() {
  const token = ++requestId
  if (active) {
    const previous = active
    active = undefined
    const closing = previous.flush(true)
    closingDraft = closing
    void closing.finally(() => {
      previous.dispose()
      if (closingDraft === closing) closingDraft = undefined
    })
  }
  sqlRunner.cancel()
  feedback = {}
  output = {}
  running = ''
  message = ''
  busy = false
  confirmSubmit = false
  schemaOpen = false
  exampleGuideIndex = 0
  revisitingConcept = false
  resetBeginnerDemo()
  selectedCards.clear()
  guidedPractices.clear()
  undoCards.clear()
  shownHints.clear()
  shownWalkthroughSteps.clear()
  openReferences.clear()
  if (!bootstrap) return
  const route = currentRoute()
  if (!route.startsWith('study/')) {
    if (route === 'history' || route === 'review') {
      historyLoading = true
      render()
      try {
        const response = await api<{ submissions: Submission[] }>('/history')
        if (token !== requestId) return
        history = response.submissions
      } catch (error) {
        if (token !== requestId) return
        message = error instanceof Error ? error.message : '학습 기록을 불러올 수 없습니다.'
      } finally {
        if (token === requestId) {
          historyLoading = false
          render()
        }
      }
    } else {
      render()
    }
    window.scrollTo({ top: 0, behavior: 'instant' })
    if (route !== 'history') {
      try {
        await refresh()
        if (token === requestId) render()
      } catch { /* Continue displaying the most recent dashboard after a disconnect. */ }
    }
    return
  }

  const id = route.slice('study/'.length)
  if (id !== 'review' && !bootstrap.lessons.some(lesson => lesson.id === id)) {
    message = '유효한 회차를 선택해 주세요.'
    render()
    return
  }
  render()
  try {
    const scope = localScope(bootstrap)
    const pending = submissionPending(scope, id)
    let prior: Submission | undefined
    if (pending) {
      try {
        prior = await sendSubmission(scope, pending)
        clearSubmittedLocalDrafts(scope, id, pending.revision, pending.version)
        completedCache[id] = prior
      } catch (error) {
        if (error instanceof ApiError && !error.code && [400, 404, 409, 413].includes(error.status)) {
          clearPending(scope, id)
        } else {
          throw error
        }
      }
    }
    if (token !== requestId || !bootstrap) return
    const activity: Activity = prior && id === 'review' ? {
      id, title: '오답 복습', summary: '기억에서 다시 꺼낸 개념을 확인하세요.', chapter: 0, minutes: 10,
      kind: 'review', explanation: [], example: '', questions: [], draft: null, submission: prior,
    } : await api<Activity>(id === 'review' ? '/review' : `/lessons/${id}`)
    if (token !== requestId || !bootstrap) return
    const version = activityVersion(activity)
    if (version !== schemaVersion) {
      schema = undefined
      schemaVersion = version
      schemaRunner.cancel()
    }
    const session: DraftSession = new DraftSession(scope, activity, version, () => updateSaveStatus(session))
    active = session
    render()
    if (!activity.submission && activity.questions.length > 0 && !session.conflict) {
      session.update({ stage: session.data.stage })
    }
    window.scrollTo({ top: 0, behavior: 'instant' })
  } catch (error) {
    if (token !== requestId) return
    message = error instanceof Error ? error.message : '학습을 열 수 없습니다.'
    render()
  }
}

async function start() {
  render()
  try {
    await refresh()
    await navigate()
  } catch (error) {
    failure = error instanceof Error ? error.message : '서버에 연결할 수 없습니다.'
    render()
  }
}

function updateAnswer(id: string, answer: Answer) {
  const session = active
  if (!session || !canAnswer()) return
  if (bootstrap) clearPending(localScope(bootstrap), session.activity.id)
  const previous = session.data.answers[id]
  const merged = previous?.revealed ? { ...answer, revealed: true } : answer
  session.update({
    answers: { ...session.data.answers, [id]: merged },
    ...(session.data.stage === 'practice' ? { practiceIndex: currentPracticeIndex(session) } : {}),
  })
  delete feedback[id]
  const feedbackBlock = document.getElementById('feedback-' + id)
  if (feedbackBlock) feedbackBlock.innerHTML = ''
  const questions = quizQuestions(session.activity)
  const status = root.querySelector('.quiz-header > span')
  if (status) status.textContent = `${questions.filter(question => done(question, session.data.answers)).length} / ${questions.length} 답변`
  const itemIndex = questions.findIndex(question => question.id === id)
  const item = root.querySelector<HTMLButtonElement>(`.questions button[data-index="${itemIndex}"]`)
  if (item && itemIndex >= 0) {
    const answered = done(questions[itemIndex], session.data.answers)
    item.classList.toggle('answered', answered)
    item.setAttribute('aria-label', `${itemIndex + 1}번${answered ? ' 답변 완료' : ''}`)
  }
  if (confirmSubmit) {
    confirmSubmit = false
    root.querySelector('.stage-content .notice.warning')?.remove()
    const submit = root.querySelector('[data-action="submit"]')
    if (submit) submit.textContent = '시험 제출 →'
  }
}

function getQuestion(id: string) {
  return active?.activity.questions.find(question => question.id === id) ??
    (active?.activity.challenge?.id === id ? active.activity.challenge : undefined)
}

function guidedPracticeFor(question: CardQuestion) {
  const session = active
  if (bootstrap?.courseId !== '60' || !session || session.activity.kind !== 'lesson' ||
      session.data.stage !== 'practice' || !question.slots.length ||
      question.guidedOptions?.length !== question.slots.length) return undefined
  const current = lessonPracticeQuestions(session.activity)[currentPracticeIndex(session)]
  if (current?.id !== question.id) return undefined
  const previous = guidedPractices.get(question.id)
  if (previous) return previous
  const values = placements(question, session.data.answers[question.id])
  const firstEmpty = values.indexOf(null)
  const initial: GuidedPractice = {
    slot: firstEmpty === -1 ? values.length - 1 : firstEmpty,
    fullBank: false,
    hints: new Map(),
  }
  guidedPractices.set(question.id, initial)
  return initial
}

function editGuidedPractice(action: string, id: string) {
  const session = active
  const question = getQuestion(id)
  if (!canAnswer() || !session || !question || !isCardQuestion(question) || running) return
  const practice = guidedPracticeFor(question)
  if (!practice) return
  const values = placements(question, session.data.answers[id])
  if (action === 'guided-toggle-bank') {
    practice.fullBank = !practice.fullBank
    selectedCards.delete(id)
    render()
    root.querySelector<HTMLElement>('[data-action="guided-toggle-bank"]')?.focus({ preventScroll: true })
    return
  }
  if (practice.fullBank) return
  if (action === 'guided-next' && values[practice.slot]) {
    const next = practice.slot + 1 < values.length ? practice.slot + 1 : values.indexOf(null)
    if (next >= 0) practice.slot = next
  }
  if (action === 'guided-prev' && practice.slot > 0) practice.slot -= 1
  if (action === 'guided-hint') {
    const maxTier = guidedAnswer(question, practice.slot) ? 3 : 2
    const nextTier = (practice.hints.get(practice.slot) ?? 0) + 1
    if (nextTier > maxTier) return
    practice.hints.set(practice.slot, nextTier)
    if (nextTier === 3) updateAnswer(id, { cards: values, revealed: true })
  }
  render()
  const focused = document.getElementById((action === 'guided-hint' ? 'guided-hint-' : 'guided-slot-title-') + id)
  focused?.focus({ preventScroll: true })
  focused?.scrollIntoView({ block: 'nearest' })
}

function revealWalkthrough(id: string) {
  const session = active
  if (!session || !canAnswer() || session.activity.kind !== 'lesson' || session.data.stage !== 'practice') return
  const question = lessonPracticeQuestions(session.activity)[currentPracticeIndex(session)]
  const revealed = shownWalkthroughSteps.get(id) ?? 0
  if (question?.id !== id || !isCardQuestion(question) || !question.walkthrough?.steps[revealed]) return
  const answer = session.data.answers[id]
  shownWalkthroughSteps.set(id, revealed + 1)
  updateAnswer(id, { cards: placements(question, answer), revealed: true })
  render()
  const hint = document.getElementById('walkthrough-hint-' + id)
  hint?.focus({ preventScroll: true })
  hint?.scrollIntoView({ block: 'nearest' })
}

function editCards(action: string, id: string, rawIndex?: string, cardId?: string) {
  if (!canAnswer() || !active || running) return
  const question = getQuestion(id)
  if (!question || !isCardQuestion(question)) return
  const values = placements(question, active.data.answers[id])
  const selected = selectedCards.get(id)
  const slotFirst = active.activity.kind !== 'exam'
  const index = rawIndex === undefined ? -1 : Number(rawIndex)
  const stack = undoCards.get(id) ?? []
  let next = values
  let focusIndex = index

  if (action === 'guided-pick') {
    const guided = guidedPracticeFor(question)
    if (!guided || guided.fullBank || index !== guided.slot || !cardId ||
        !question.guidedOptions?.[index]?.includes(cardId) ||
        !question.cards.some(card => card.id === cardId && !card.retired) ||
        values.some((value, position) => value === cardId && position !== index)) return
    next = place(values, cardId, index)
  } else if (action === 'pick-card' && cardId && !values.includes(cardId) && question.cards.some(card => card.id === cardId)) {
    const target = selected?.kind === 'slot' ? selected.index : selected?.slot
    if (slotFirst && target !== undefined) {
      next = place(values, cardId, target)
      focusIndex = target
      selectedCards.delete(id)
    } else if (selected?.kind === 'card' && selected.cardId === cardId && selected.slot === undefined) {
      selectedCards.delete(id)
    } else {
      selectedCards.set(id, { kind: 'card', cardId })
      const firstEmpty = values.indexOf(null)
      focusIndex = firstEmpty < 0 ? 0 : firstEmpty
    }
  } else if (action === 'place-card' && Number.isInteger(index) && index >= 0 && index < values.length) {
    const present = values[index]
    if (selected?.kind === 'card') {
      next = place(values, selected.cardId, index, selected.slot)
      selectedCards.delete(id)
    } else if (selected?.kind === 'slot' && selected.index === index) {
      selectedCards.delete(id)
    } else if (selected?.kind === 'slot' && present) {
      next = place(values, present, selected.index, index)
      focusIndex = selected.index
      selectedCards.delete(id)
    } else if (present) {
      selectedCards.set(id, { kind: 'card', cardId: present, slot: index })
    } else if (slotFirst) {
      selectedCards.set(id, { kind: 'slot', index })
    } else {
      message = '카드 모음에서 놓을 카드를 먼저 골라 주세요.'
    }
  } else if (action === 'remove-card' && Number.isInteger(index) && index >= 0 && index < values.length) {
    next = [...values]
    next[index] = null
    selectedCards.delete(id)
  } else if (action === 'undo-card') {
    next = stack.pop() ?? values
    selectedCards.delete(id)
    focusIndex = Math.max(0, values.findIndex((tile, slot) => tile !== next[slot]))
  } else if (action === 'clear-card') {
    focusIndex = selected?.kind === 'slot' ? selected.index : selected?.slot ?? values.indexOf(null)
    cardId = selected?.kind === 'card' ? selected.cardId : undefined
    selectedCards.delete(id)
  }

  if (next !== values) {
    if (action !== 'undo-card') stack.push(values)
    if (stack.length > 50) stack.shift()
    undoCards.set(id, stack)
    updateAnswer(id, { cards: next })
    delete output[id]
  }
  render()
  if (action === 'guided-pick' && cardId) {
    root.querySelector<HTMLElement>(`[data-action="guided-pick"][data-id="${CSS.escape(id)}"][data-card="${CSS.escape(cardId)}"]`)?.focus({ preventScroll: true })
    return
  }
  if (action === 'undo-card') {
    const guidedHeading = document.getElementById('guided-slot-title-' + id)
    if (guidedHeading) {
      guidedHeading.focus()
      return
    }
  }
  const nextSelection = selectedCards.get(id)
  if (action === 'place-card' && nextSelection?.kind === 'slot') {
    const firstCard = root.querySelector<HTMLElement>(`[data-action="pick-card"][data-id="${CSS.escape(id)}"]`)
    if (firstCard) {
      firstCard.focus()
      return
    }
  }
  if (focusIndex >= 0) {
    const target = root.querySelector<HTMLElement>(`[data-action="place-card"][data-id="${CSS.escape(id)}"][data-index="${focusIndex}"]`)
    target?.focus({ preventScroll: true })
    if (next !== values || (slotFirst && action === 'pick-card' && nextSelection?.kind === 'card')) {
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  } else if (cardId) {
    root.querySelector<HTMLElement>(`[data-action="pick-card"][data-id="${CSS.escape(id)}"][data-card="${CSS.escape(cardId)}"]`)?.focus({ preventScroll: true })
  }
}

function sourceSql(question: Question, answer: Answer) {
  if (!isCardQuestion(question)) return answer.sql
  return isCardAnswerComplete(question, answer) && answer.cards ? composeSql(question, answer.cards) : undefined
}

function recordInitialCards(question?: Question) {
  if (!active || !question || !isCardQuestion(question)) return
  const current = active.data.answers[question.id]
  if (current?.cards) return
  const initial = { cards: placements(question, current) }
  if (isCardAnswerComplete(question, initial)) updateAnswer(question.id, initial)
}

async function run(id: string) {
  const session = active
  if (!session || !bootstrap || busy) return
  const question = getQuestion(id)
  recordInitialCards(question)
  const sql = id === 'example' ? session.activity.example : question && sourceSql(question, session.data.answers[id] ?? {})
  if (!sql?.trim()) {
    output[id] = { error: question && isCardQuestion(question) ? '모든 슬롯에 카드를 놓아 주세요.' : '실행할 SQL을 입력해 주세요.' }
    render()
    document.getElementById('sql-' + id)?.focus()
    return
  }
  running = id
  const demoHasFocus = id === 'example' && !!document.activeElement?.closest('.beginner-demo')
  render()
  if (demoHasFocus) document.getElementById('beginner-demo-heading')?.focus({ preventScroll: true })
  try {
    const result = await sqlRunner.run(activitySeed(), sql, question?.check)
    if (session === active) output[id] = { result }
  } catch (error) {
    if (session === active) output[id] = { error: error instanceof Error ? error.message : 'SQL을 실행할 수 없습니다.' }
  } finally {
    if (session === active && running === id) {
      running = ''
      const keepDemoFocus = id === 'example' && document.activeElement?.id === 'beginner-demo-heading'
      render()
      if (keepDemoFocus) document.getElementById('beginner-demo-heading')?.focus({ preventScroll: true })
    }
  }
}

async function withEvidence(question: Question, answer: Answer): Promise<Answer> {
  if (question.type === 'choice' || !bootstrap) return answer
  const sql = sourceSql(question, answer)
  if (!sql?.trim()) return answer
  const fixtures = activityFixtures()
  try {
    const evidence: NonNullable<Answer['evidence']> = []
    for (const fixture of fixtures) {
      const result = await sqlRunner.run(fixture, sql, question.check)
      evidence.push(result.rows)
    }
    return { ...answer, evidence }
  } catch {
    return { ...answer, evidence: [] }
  }
}

async function check(id: string) {
  const session = active
  const question = getQuestion(id)
  if (!session || !question || session.activity.kind === 'exam' || busy || running || session.conflict) return
  recordInitialCards(question)
  const answer = session.data.answers[id]
  if (!done(question, session.data.answers)) {
    message = isCardQuestion(question) ? '모든 슬롯에 카드를 놓아 주세요.' : '먼저 답안을 입력해 주세요.'
    render()
    return
  }
  busy = true
  message = ''
  render()
  try {
    const payload = await withEvidence(question, answer)
    if (active !== session) return
    const result = await api<QuestionResult>(`/feedback/${session.activity.id}`, 'POST', { questionId: id, answer: payload })
    if (active !== session) return
    feedback[id] = result
    if (!result.correct) session.update({ answers: { ...session.data.answers, [id]: { ...answer, revealed: true } } })
  } catch (error) {
    if (active !== session) return
    message = error instanceof Error ? error.message : '답을 확인할 수 없습니다.'
  } finally {
    if (active === session) {
      busy = false
      render()
    }
  }
}

async function submit() {
  const session = active
  if (!session || !bootstrap || busy || running || session.conflict) return
  const { activity } = session
  const scope = localScope(bootstrap)
  const missing = activity.questions.findIndex(question => !done(question, session.data.answers))
  if (activity.kind !== 'exam' && missing >= 0) {
    if (!openUnansweredPractice(session)) {
      session.update({ index: quizQuestions(activity).indexOf(activity.questions[missing]) })
      message = '확인 퀴즈의 모든 문제에 답해 주세요.'
    }
    render()
    root.querySelector<HTMLElement>('.stage-content h2')?.scrollIntoView({ block: 'nearest' })
    return
  }
  if (activity.kind === 'exam' && missing >= 0 && !confirmSubmit) {
    confirmSubmit = true
    render()
    return
  }

  busy = true
  message = ''
  render()
  try {
    if (!await session.flush() || active !== session || session.activity.submission) return
    const version = activityVersion(activity)
    const pending = submissionPending(scope, activity.id, version)
    let request = pending?.revision === session.revision ? pending : null
    if (!request) {
      const allQuestions = [...activity.questions, ...(activity.challenge ? [activity.challenge] : [])]
      const answers: Record<string, Answer> = {}
      for (const question of allQuestions) {
        if (active !== session) return
        if (done(question, session.data.answers)) answers[question.id] = await withEvidence(question, session.data.answers[question.id])
      }
      request = {
        activityId: activity.id, version, attemptId: crypto.randomUUID(), revision: session.revision, answers,
      }
    }
    if (active !== session) return
    const result = await sendSubmission(scope, request)
    if (active !== session) return
    activity.submission = result
    completedCache[activity.id] = result
    clearSubmittedLocalDrafts(scope, activity.id, session.revision, version)
    try { await refresh() } catch { /* The submitted result is already confirmed. */ }
    window.scrollTo({ top: 0, behavior: 'instant' })
  } catch (error) {
    if (active !== session) return
    if (error instanceof ApiError && !error.code && error.status === 409) {
      clearPending(scope, activity.id)
      await session.getRemote()
      if (active !== session) return
    } else if (error instanceof ApiError && [400, 404, 413].includes(error.status)) {
      clearPending(scope, activity.id)
    }
    if (!activity.submission) message = error instanceof Error ? error.message : '답안을 제출할 수 없습니다.'
  } finally {
    if (active === session) {
      busy = false
      render()
    }
  }
}

async function saveExit() {
  const session = active
  if (!session || busy) return
  if (session.conflict) {
    location.hash = 'home'
    return
  }
  busy = true
  render()
  const saved = await session.flush()
  if (active !== session) return
  busy = false
  if (saved || session.status === 'local' || session.status === 'conflict') {
    location.hash = 'home'
  } else {
    message = session.error || '저장을 완료할 수 없습니다. 연결을 확인해 주세요.'
    render()
  }
}

root.addEventListener('click', event => {
  const target = (event.target as Element).closest<HTMLElement>('[data-action]')
  if (!target) return
  const { action, id, index, stage, card, course, carry } = target.dataset
  if (action === 'reload') location.reload()
  if (action === 'retry') void navigate()
  if (action === 'toggle-courses') {
    courseChooserOpen = !courseChooserOpen
    courseSwitchError = ''
    render()
    root.querySelector<HTMLElement>('[data-action="toggle-courses"]')?.focus({ preventScroll: true })
  }
  if (action === 'switch-course' && (course === '30' || course === '60')) void selectCourse(course, carry === 'true')
  if (action === 'chapter') {
    selectedChapter = Number(index)
    chapterWasSelected = true
    render()
    root.querySelector<HTMLElement>(`.chapter-option[data-index="${index}"]`)?.focus()
  }
  if (action === 'save-exit') void saveExit()
  if (action === 'keep-local' || action === 'keep-remote') {
    active?.resolve(action === 'keep-local')
    message = ''
    render()
  }
  if (action === 'cancel-sql') sqlRunner.cancel()
  if ((action === 'revisit-concept' || action === 'return-outcome') &&
      active?.activity.kind === 'lesson' && active.activity.submission) {
    revisitingConcept = action === 'revisit-concept'
    if (revisitingConcept && showsBeginnerDemo(active.activity)) resetBeginnerDemo()
    render()
    const heading = root.querySelector<HTMLElement>(revisitingConcept ? '.stage-content h2' : '.outcome-head h2')
    heading?.setAttribute('tabindex', '-1')
    heading?.focus()
  }
  if (action === 'beginner-demo-restart' && canAnswer() && active?.data.stage === 'quiz' && showsBeginnerDemo(active.activity)) {
    resetBeginnerDemo()
    beginnerDemoFromQuiz = true
    active.update({ stage: 'concept' })
    render()
    document.getElementById('beginner-demo-heading')?.focus()
  }
  if (action === 'beginner-demo-return-quiz' && canAnswer() && beginnerDemoFromQuiz && active?.data.stage === 'concept') {
    beginnerDemoFromQuiz = false
    active.update({ stage: 'quiz' })
    render()
    const heading = root.querySelector<HTMLElement>('.stage-content h2')
    heading?.setAttribute('tabindex', '-1')
    heading?.focus()
  }
  if (action === 'beginner-demo-step' && active && showsBeginnerDemo(active.activity) && target.closest('.beginner-demo')) {
    const nextStep = Number(index)
    if (Number.isInteger(nextStep) && nextStep >= 0 && nextStep <= 2) {
      beginnerDemoStep = nextStep
      if (nextStep === 2 && !running && !output.example?.result && active.activity.example.trim()) void run('example')
      else render()
      document.getElementById('beginner-demo-heading')?.focus()
    }
  }
  if ((action === 'beginner-example-sql' || action === 'beginner-example-rows') && target.closest('.beginner-demo')) {
    if (action === 'beginner-example-sql') beginnerDemoSqlOpen = !beginnerDemoSqlOpen
    else beginnerDemoFullResult = !beginnerDemoFullResult
    render()
    root.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({ preventScroll: true })
  }
  if (action === 'example-guide-step' && active && (active.data.stage === 'concept' || revisitingConcept)) {
    const selected = Number(index)
    const step = active.activity.exampleGuide?.steps[selected]
    if (step && selected !== exampleGuideIndex) {
      exampleGuideIndex = selected
      for (const stepButton of root.querySelectorAll('[data-action="example-guide-step"]')) {
        stepButton.setAttribute('aria-pressed', String(stepButton === target))
      }
      const code = root.querySelector('#example-sql-code code')
      const effect = root.querySelector('#example-guide-effect')
      if (code) code.innerHTML = renderExampleCode(active.activity.example, step.sql)
      if (effect) effect.innerHTML = renderExampleEffect(step, selected)
    }
  }
  if (action === 'practice-question' && canAnswer() && active?.data.stage === 'practice') {
    const selected = Number(index)
    if (lessonPracticeQuestions(active.activity)[selected]) {
      active.update({ practiceIndex: selected })
      message = ''
      render()
      if (target.closest('.activity-actions')) {
        root.querySelector<HTMLElement>('.stage-content h2')?.scrollIntoView({ block: 'nearest' })
      } else {
        root.querySelector<HTMLElement>(`.practice-questions [data-index="${selected}"]`)?.focus({ preventScroll: true })
      }
    }
  }
  if (action === 'walkthrough-next' && id) revealWalkthrough(id)
  if (id && action && ['guided-toggle-bank', 'guided-next', 'guided-prev', 'guided-hint'].includes(action)) {
    message = ''
    editGuidedPractice(action, id)
  }
  if (action === 'walkthrough-slot' && id && index !== undefined) {
    root.querySelector<HTMLElement>(`[data-action="place-card"][data-id="${CSS.escape(id)}"][data-index="${CSS.escape(index)}"]`)?.focus()
  }
  if (id && action && ['guided-pick', 'pick-card', 'place-card', 'remove-card', 'undo-card', 'clear-card'].includes(action)) {
    message = ''
    editCards(action, id, index, card)
  }
  if (action === 'hint' && id && active?.activity.kind !== 'exam') {
    const lastCount = shownHints.get(id) ?? 0
    const question = getQuestion(id)
    const allowed = question?.hints?.length ?? 0
    shownHints.set(id, Math.min(allowed, lastCount + 1))
    render()
    root.querySelector<HTMLElement>(`[data-action="hint"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
  }
  if (action === 'stage' || action === 'question') {
    if (!canAnswer() || !active) return
    message = ''
    if (action === 'stage') {
      if (stage !== 'quiz' || !openUnansweredPractice(active)) active.update({ stage: stage as Stage })
    } else if (quizQuestions(active.activity)[Number(index)]) {
      active.update({ index: Number(index) })
    }
    confirmSubmit = false
    render()
    root.querySelector<HTMLElement>('.stage-content h2')?.scrollIntoView({ block: 'nearest' })
  }
  if (action === 'sql' && id) void run(id)
  if (action === 'feedback' && id) void check(id)
  if (action === 'submit') void submit()
})

root.addEventListener('input', event => {
  const input = event.target as HTMLInputElement
  if (input.dataset.sql) updateAnswer(input.dataset.sql, { sql: input.value })
  if (input.dataset.choice) updateAnswer(input.dataset.choice, { choice: Number(input.value) })
})

root.addEventListener('change', event => {
  if (!(event.target instanceof HTMLSelectElement) || !event.target.hasAttribute('data-chapter-picker')) return
  const selected = Number(event.target.value)
  if (!chaptersForCourse()[selected]) return
  selectedChapter = selected
  chapterWasSelected = true
  render()
  root.querySelector<HTMLElement>('[data-chapter-picker]')?.focus({ preventScroll: true })
})

root.addEventListener('keydown', event => {
  const input = event.target as HTMLTextAreaElement
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && input.dataset.sql) {
    event.preventDefault()
    void run(input.dataset.sql)
  }
  if (event.key === 'Escape') {
    const builder = input.closest('.card-builder')
    const picked = builder?.querySelector<HTMLElement>('[data-action="clear-card"]')
    if (picked?.dataset.id) editCards('clear-card', picked.dataset.id)
  }
})

root.addEventListener('toggle', event => {
  const target = event.target as HTMLDetailsElement
  if (!target.isConnected) return
  if (target.matches('.question-reference') && target.dataset.id) {
    if (target.open) openReferences.add(target.dataset.id)
    else openReferences.delete(target.dataset.id)
  }
  if (target.matches('.sql-schema') && target.isConnected) {
    schemaOpen = target.open
    if (target.open && !schema && !schemaRequest && bootstrap) {
      const version = activityVersion()
      const request = schemaRunner.run(activitySeed(),
        "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
      schemaRequest = request
      void request.then(result => {
        if (version !== schemaVersion) return
        schema = result
        const panels = root.querySelectorAll('.sql-schema > div')
        for (const panel of panels) panel.innerHTML = renderSchema(result)
      }).catch(error => {
        const panel = target.querySelector('div')
        if (panel) panel.textContent = error instanceof Error ? error.message : '테이블을 불러올 수 없습니다.'
      }).finally(() => {
        if (schemaRequest === request) schemaRequest = undefined
      })
    }
  }
}, true)
window.addEventListener('hashchange', () => void navigate())
window.addEventListener('online', () => void active?.flush())
window.addEventListener('pagehide', () => void active?.flush(true))
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void active?.flush(true)
})

void start()
