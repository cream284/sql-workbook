import './beginner-demo.css'
import type { Activity, LessonVisual } from './types'

const phaseNames = ['작은 표 보기', 'SQL의 역할 보기', '실행 결과 보기'] as const

interface DemoOptions {
  step: number
  readOnly: boolean
  fromQuiz: boolean
  sqlOpen: boolean
  fullResult: boolean
  canExpandResult: boolean
  running: boolean
  escape: (value: unknown) => string
  result: () => string
  example: () => string
}

function sampleTable(step: LessonVisual['steps'][number], escape: DemoOptions['escape']) {
  const columns = step.columns ?? []
  return `<figure class="beginner-sample">
    <figcaption>${escape(step.label)}</figcaption>
    ${columns.length ? `<div class="concept-table-scroll" role="region" tabindex="0" aria-label="${escape(step.label)}">
      <table class="concept-table">
        <thead><tr>${columns.map(column => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead>
        <tbody>${(step.rows ?? []).map(row => `<tr>${row.map(cell => cell === null
          ? '<td class="null-cell">NULL</td>'
          : `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>${step.rows?.length === 0 ? '<p>결과 0행</p>' : ''}` : ''}
    ${step.note ? `<p>${escape(step.note)}</p>` : ''}
  </figure>`
}

function demoContent(activity: Activity, { step, escape, sqlOpen, fullResult, canExpandResult, running, result, example }: DemoOptions) {
  const visual = activity.visual
  const sample = visual?.steps.find(item => item.columns?.length) ?? visual?.steps[0]
  const outcome = visual?.steps.at(-1)
  if (step === 0) {
    return `${visual ? `<p>${escape(visual.caption)}</p>` : ''}
      ${sample ? sampleTable(sample, escape) : `<p>${escape(activity.explanation[0])}</p>`}`
  }
  if (step === 1) {
    const guide = activity.exampleGuide
    const transitions = visual?.steps.filter(item => item !== sample && item !== outcome) ?? []
    return `${guide ? `<p>${escape(guide.caption)}</p>
      <dl class="beginner-sql-parts">${guide.steps.map(part => `<div>
        <dt><code>${escape(part.sql)}</code></dt>
        <dd><strong>${escape(part.label)}</strong>${escape(part.effect)}</dd>
      </div>`).join('')}</dl>` : ''}
      ${transitions.map(item => sampleTable(item, escape)).join('')}
      <details class="beginner-notes">
        <summary>SQL 용어와 설명 보기</summary>
        ${activity.beginner?.glossary.length ? `<dl class="beginner-glossary">
          ${activity.beginner.glossary.map(term => `<div><dt><code>${escape(term.sql)}</code></dt><dd>${escape(term.label)}</dd></div>`).join('')}
        </dl>` : ''}
        ${activity.explanation.map(line => `<p>${escape(line)}</p>`).join('')}
      </details>`
  }
  return `${outcome && outcome !== sample ? sampleTable(outcome, escape) : ''}
    <h4 id="beginner-run-title">예제 SQL 실행 결과</h4>
    <div id="beginner-demo-result" class="beginner-demo-result sql-results" aria-labelledby="beginner-run-title" aria-live="polite">${result()}</div>
    <div class="beginner-demo-tools">
      ${running ? '<button class="button secondary small" type="button" data-action="cancel-sql">실행 중단</button>'
        : '<button class="button secondary small" type="button" data-action="sql" data-id="example">예제 다시 실행</button>'}
      <button class="button secondary small" type="button" data-action="beginner-example-sql" aria-expanded="${sqlOpen}" aria-controls="beginner-example">
        ${sqlOpen ? '예제 SQL 접기' : '예제 SQL 보기'}
      </button>
      ${canExpandResult ? `<button class="button secondary small" type="button" data-action="beginner-example-rows" aria-expanded="${fullResult}" aria-controls="beginner-demo-result">
        ${fullResult ? '앞 5개 행만 보기' : '전체 결과 보기'}
      </button>` : ''}
    </div>
    <div id="beginner-example"${sqlOpen ? '' : ' hidden'}>${sqlOpen ? example() : ''}</div>`
}

export function renderBeginnerDemo(activity: Activity, options: DemoOptions) {
  const { step, readOnly, fromQuiz, escape } = options
  const final = step === phaseNames.length - 1
  const returnButton = readOnly
    ? '<button class="button secondary" type="button" data-action="return-outcome">결과로 돌아가기</button>'
    : fromQuiz
      ? '<button class="button secondary" type="button" data-action="beginner-demo-return-quiz">확인 퀴즈로 돌아가기</button>'
      : `<button class="button ${final ? 'primary' : 'secondary'}" type="button" data-action="stage" data-stage="practice">${final ? 'SQL 실습하기' : '실습 먼저 하기'}</button>`
  return `<section class="activity-card stage-content beginner-demo" aria-labelledby="beginner-demo-title">
    <h2 id="beginner-demo-title">개념과 예제</h2>
    <p class="beginner-demo-goal"><strong>오늘 할 일</strong> ${escape(activity.beginner?.goal)}</p>
    <ol class="beginner-demo-progress" aria-label="시범 단계">
      ${phaseNames.map((label, index) => `<li${index === step ? ' aria-current="step"' : ''}>${label}</li>`).join('')}
    </ol>
    <div class="beginner-demo-phase">
      <h3 id="beginner-demo-heading" tabindex="-1">${phaseNames[step]}</h3>
      ${demoContent(activity, options)}
    </div>
    <div class="activity-actions beginner-demo-actions">
      ${step > 0 ? `<button class="button secondary" type="button" data-action="beginner-demo-step" data-index="${step - 1}">이전 시범</button>`
        : !readOnly && !fromQuiz ? '<button class="button secondary" type="button" data-action="stage" data-stage="intro">이전</button>' : ''}
      ${returnButton}
      ${final ? '' : `<button class="button primary" type="button" data-action="beginner-demo-step" data-index="${step + 1}">${phaseNames[step + 1]} <span aria-hidden="true">→</span></button>`}
    </div>
  </section>`
}
