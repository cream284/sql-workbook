import type { Answer, CardQuestion, Question } from './types'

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

interface CardBuilderOptions {
  selected?: { cardId: string; slot?: number }
  undoCount: number
  disabled: boolean
  escape: (value: unknown) => string
  schema: string
  output: string
  running: boolean
}

export function renderCardBuilder(question: CardQuestion, answer: Answer, options: CardBuilderOptions) {
  const { selected, disabled, escape, running } = options
  const values = placements(question, answer)
  const populated = values.filter(id => id !== null).length
  const bank = new Map(question.cards.map(card => [card.id, card]))
  const selectedLabel = selected ? bank.get(selected.cardId)?.label : undefined
  const id = escape(question.id)
  const sections = question.slots.map((slot, index) => {
    const cardId = values[index]
    const tile = cardId ? bank.get(cardId) : undefined
    const section = slot.stage && slot.stage !== question.slots[index - 1]?.stage
      ? `<h4 class="card-stage">${escape(slot.stage)}</h4>` : ''
    return `${section}<div class="card-slot">
      <button class="tile-slot ${tile ? 'filled' : 'empty'} ${selected?.slot === index ? 'picked' : ''}"
        type="button" data-action="place-card" data-id="${id}" data-index="${index}"
        aria-label="${escape(slot.label)} 슬롯 · ${tile ? escape(tile.label) : '비어 있음'}" ${disabled ? 'disabled' : ''}>
        <span class="slot-text"><span class="slot-label">${escape(slot.label)}</span>${tile ? renderTile(tile, escape) : '<code>+ 카드 놓기</code>'}</span>
      </button>
      ${tile ? `<button class="tile-remove" type="button" data-action="remove-card" data-id="${id}" data-index="${index}"
        aria-label="${escape(slot.label)} 슬롯의 카드 빼기" ${disabled ? 'disabled' : ''}>×</button>` : ''}
    </div>`
  }).join('')
  return `<section class="card-builder" aria-label="SQL 카드 조립">
    <div class="card-builder-head"><strong>${modeTitle[question.mode ?? 'assemble']}</strong><span>${populated} / ${values.length} 슬롯</span></div>
    <p class="card-builder-help">카드를 고른 뒤 놓을 슬롯을 누르세요. 배치한 카드를 고르고 다른 슬롯을 누르면 이동하거나 자리를 바꿉니다.</p>
    <div class="card-builder-grid">
      <div class="tile-bank"><h3>카드 모음</h3><div class="tiles">
        ${question.cards.map(card => {
          const used = values.includes(card.id)
          if (used) return ''
          return `<button class="sql-tile" type="button" data-action="pick-card" data-id="${id}" data-card="${escape(card.id)}"
            aria-pressed="${selected?.slot === undefined && selected?.cardId === card.id}" ${disabled ? 'disabled' : ''}>${renderTile(card, escape)}</button>`
        }).join('') || '<p>모든 카드를 배치했습니다.</p>'}
      </div></div>
      <div class="tile-area"><h3>쿼리 구성</h3><div class="tile-slots">${sections}</div></div>
    </div>
    <div class="card-builder-controls">
      <p class="tile-status" role="status">${selectedLabel ? `선택한 카드 · ${escape(selectedLabel)}` : '선택한 카드가 없습니다.'}</p>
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
