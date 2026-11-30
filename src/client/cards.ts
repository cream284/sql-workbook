import type { Answer, CardQuestion, Question } from './types'

export type CardSelection =
  | { kind: 'card'; cardId: string; slot?: number }
  | { kind: 'slot'; index: number }

export const isCardQuestion = (question: Question): question is CardQuestion => question.type === 'cards'

export function placements(question: CardQuestion, answer?: Answer): (string | null)[] {
  return question.slots.map((slot, index) => answer?.cards ? (answer.cards[index] ?? null) : (slot.initial ?? null))
}

export function composeSql(question: CardQuestion, cards: (string | null)[], placeholders = false) {
  const bank = new Map(question.cards.map(card => [card.id, card]))
  return question.slots.map((slot, index) => {
    const id = cards[index]
    const sql = id === null || id === undefined ? undefined : bank.get(id)?.sql
    return (slot.prefix ?? '') + (sql ?? (placeholders ? '…' : '')) + (slot.suffix ?? '')
  }).join(' ')
}

export function place(cards: (string | null)[], cardId: string, target: number, from?: number) {
  if (target === from || cards[target] === cardId) return cards
  const next = [...cards]
  if (from !== undefined) next[from] = cards[target]
  next[target] = cardId
  return next
}

export function isCardAnswerComplete(question: CardQuestion, answer?: Answer) {
  if (!answer?.cards || answer.cards.length !== question.slots.length) return false
  const bank = new Set(question.cards.map(card => card.id))
  return answer.cards.every(id => id != null && bank.has(id))
    && new Set(answer.cards).size === answer.cards.length
}

const modeTitle = {
  assemble: '카드로 쿼리 만들기',
  repair: '잘못 배치된 카드 고치기',
  multi: '단계별로 쿼리 완성하기',
}

function renderTile(card: CardQuestion['cards'][number], escape: (value: unknown) => string) {
  return `<code>${escape(card.sql)}</code>${card.label.trim() !== card.sql.trim()
    ? `<span class="tile-explanation">${escape(card.label)}</span>` : ''}`
}

function renderGuidanceExample(
  example: NonNullable<NonNullable<CardQuestion['guidance']>['example']>,
  escape: (value: unknown) => string,
) {
  const steps = [
    { label: '적용 전', text: example.before },
    { label: 'SQL이 하는 일', text: example.action },
    { label: '적용 후', text: example.after },
  ]
  return `<figure class="card-guidance-example"><figcaption>예시</figcaption>
    <ol class="concept-steps" role="list">${steps.map(step => `<li class="concept-step">
      <p class="concept-step-label">${step.label}</p><p class="concept-step-note">${escape(step.text)}</p>
    </li>`).join('')}</ol>
  </figure>`
}

interface CardBuilderOptions {
  selected?: CardSelection
  guidance?: CardQuestion['guidance']
  walkthroughCount?: number
  slotFirst: boolean
  undoCount: number
  disabled: boolean
  escape: (value: unknown) => string
  schema: string
  output: string
  running: boolean
}

function renderWalkthrough(question: CardQuestion, options: CardBuilderOptions) {
  const { walkthroughCount, escape, disabled } = options
  const walkthrough = question.walkthrough
  if (walkthroughCount === undefined || !walkthrough?.steps.length) return ''
  const total = walkthrough.steps.length
  const revealed = Math.min(walkthroughCount, total)
  const step = walkthrough.steps[revealed - 1]
  const slot = step && question.slots[step.slot]
  const card = step && question.cards.find(item => item.id === step.cardId)
  const id = escape(question.id)
  const prompt = walkthrough.prompt || options.guidance?.opening
  const previousHints = walkthrough.steps.slice(0, Math.max(0, revealed - 1)).map(previous => {
    const previousSlot = question.slots[previous.slot]
    const previousCard = question.cards.find(item => item.id === previous.cardId)
    if (!previousSlot || !previousCard) return ''
    return `<li><strong>${escape(previousSlot.label)}</strong> · <code>${escape(previousCard.sql)}</code>
      <p>${escape(previous.reason)}</p></li>`
  }).join('')
  return `<section class="card-walkthrough" aria-labelledby="walkthrough-${id}">
    <div class="walkthrough-heading"><h3 id="walkthrough-${id}">한 칸씩 풀어보기</h3><span>${revealed} / ${total} 힌트</span></div>
    ${prompt ? `<p class="walkthrough-prompt">${escape(prompt)}</p>` : ''}
    ${step && slot && card ? `<div class="walkthrough-reveal" id="walkthrough-hint-${id}" tabindex="-1">
      <p><strong>${escape(slot.label)}</strong> 슬롯에 <code>${escape(card.sql)}</code> 카드를 놓아 보세요.</p>
      <p>${escape(step.reason)}</p>
      <button class="button secondary small" type="button" data-action="walkthrough-slot"
        data-id="${id}" data-index="${step.slot}" ${disabled ? 'disabled' : ''}>이 슬롯으로 이동</button>
    </div>` : ''}
    ${previousHints ? `<details class="walkthrough-previous"><summary>이전 힌트 ${revealed - 1}개</summary><ol>${previousHints}</ol></details>` : ''}
    ${revealed < total ? `<button class="button primary small" type="button" data-action="walkthrough-next"
      data-id="${id}" ${disabled ? 'disabled' : ''}>${revealed ? '다음 칸 힌트 보기' : '첫 칸 힌트 보기'}</button>` : ''}
  </section>`
}

export function renderCardBuilder(question: CardQuestion, answer: Answer, options: CardBuilderOptions) {
  const { selected, guidance, disabled, escape, running } = options
  const values = placements(question, answer)
  const populated = values.filter(id => id !== null).length
  const bank = new Map(question.cards.map(card => [card.id, card]))
  const selectedLabel = selected?.kind === 'card' ? bank.get(selected.cardId)?.label : undefined
  const targetIndex = selected?.kind === 'slot' ? selected.index : undefined
  const targetLabel = targetIndex === undefined ? undefined : question.slots[targetIndex]?.label
  const id = escape(question.id)
  const sections = question.slots.map((slot, index) => {
    const cardId = values[index]
    const tile = cardId ? bank.get(cardId) : undefined
    const clue = guidance?.slots[index]
    const clueId = `slot-clue-${id}-${index}`
    const targeted = targetIndex === index
    const picked = selected?.kind === 'card' && selected.slot === index
    const section = slot.stage && slot.stage !== question.slots[index - 1]?.stage
      ? `<h4 class="card-stage">${escape(slot.stage)}</h4>` : ''
    return `${section}<div class="card-slot">
      <button class="tile-slot ${tile ? 'filled' : 'empty'} ${picked ? 'picked' : ''} ${targeted ? 'targeted' : ''}"
        type="button" data-action="place-card" data-id="${id}" data-index="${index}"
        aria-pressed="${picked || targeted}" aria-label="${escape(slot.label)} 슬롯 · ${tile ? escape(tile.label) : '비어 있음'}"
        ${clue ? `aria-describedby="${clueId}"` : ''} ${disabled ? 'disabled' : ''}>
        <span class="slot-text"><span class="slot-label">${escape(slot.label)}</span>
          ${clue ? `<span id="${clueId}" class="slot-clue">${escape(clue)}</span>` : ''}
          ${tile ? renderTile(tile, escape) : `<code>${targeted ? '카드 고르기' : '+ 카드 놓기'}</code>`}</span>
      </button>
      ${tile ? `<button class="tile-remove" type="button" data-action="remove-card" data-id="${id}" data-index="${index}"
        aria-label="${escape(slot.label)} 슬롯의 카드 빼기" ${disabled ? 'disabled' : ''}>×</button>` : ''}
    </div>`
  }).join('')
  const slotPanel = `<div class="tile-area"><h3>쿼리 구성</h3><div class="tile-slots">${sections}</div></div>`
  const bankPanel = `<div class="tile-bank"><h3>카드 모음</h3>
    ${targetLabel ? `<p class="tile-target">놓을 슬롯 · ${escape(targetLabel)}</p>` : ''}
    <div class="tiles">
    ${question.cards.map(card => {
      if (card.retired || values.includes(card.id)) return ''
      return `<button class="sql-tile" type="button" data-action="pick-card" data-id="${id}" data-card="${escape(card.id)}"
        aria-pressed="${selected?.kind === 'card' && selected.slot === undefined && selected.cardId === card.id}" ${disabled ? 'disabled' : ''}>${renderTile(card, escape)}</button>`
    }).join('') || '<p>모든 카드를 배치했습니다.</p>'}
  </div></div>`
  return `<section class="card-builder" aria-label="SQL 카드 조립">
    <div class="card-builder-head"><strong>${modeTitle[question.mode ?? 'assemble']}</strong><span>${populated} / ${values.length} 슬롯</span></div>
    ${renderWalkthrough(question, options)}
    ${guidance?.opening ? `<p class="card-guidance">${escape(guidance.opening)}</p>` : ''}
    ${guidance?.example ? renderGuidanceExample(guidance.example, escape) : ''}
    <p class="card-builder-help">${guidance ? '슬롯을 누른 뒤 그 역할에 맞는 카드를 골라 보세요.' : options.slotFirst ? '카드와 슬롯을 하나씩 고르세요. 배치한 카드를 누르면 옮기거나 교체할 수 있어요.' : '카드를 고른 뒤 놓을 슬롯을 누르세요. 배치한 카드를 고르고 다른 슬롯을 누르면 이동하거나 자리를 바꿉니다.'}</p>
    <div class="card-builder-grid${guidance ? ' guided' : ''}">
      ${guidance ? slotPanel + bankPanel : bankPanel + slotPanel}
    </div>
    <div class="card-builder-controls">
      <p class="tile-status" role="status">${targetLabel ? `놓을 슬롯 · ${escape(targetLabel)}` : selectedLabel ? `선택한 카드 · ${escape(selectedLabel)}` : '선택한 카드가 없습니다.'}</p>
      ${selected ? `<button class="text-button small" type="button" data-action="clear-card" data-id="${id}">선택 취소</button>` : ''}
      <button class="button secondary small" type="button" data-action="undo-card" data-id="${id}"
        ${!options.undoCount || disabled ? 'disabled' : ''}>되돌리기</button>
    </div>
    <div class="card-query"><div class="editor-head"><span>구성한 SQL</span><span>SQLite</span></div>
      <pre class="code-example">${escape(composeSql(question, values, true))}</pre></div>
    <div class="editor-actions">
      ${running ? '<button class="button secondary small" type="button" data-action="cancel-sql">실행 중단</button>' :
        `<button class="button dark small" type="button" data-action="sql" data-id="${id}" ${disabled ? 'disabled' : ''}>SQL 실행 <span aria-hidden="true">▷</span></button>`}
    </div>
    ${options.schema}
    <div class="sql-results" aria-live="polite">${options.output}</div>
  </section>`
}
