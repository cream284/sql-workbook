export type SqlValue = string | number | null;
export type SqlEvidence = SqlValue[][][];

export type Answer = (
  { choice: number } |
  { sql: string; evidence?: SqlEvidence } |
  { cards: (string | null)[]; evidence?: SqlEvidence }
) & { revealed?: true };

export interface SqlCard {
  id: string;
  sql: string;
  label: string;
  retired?: boolean;
}

export interface CardSlot {
  label: string;
  prefix?: string;
  suffix?: string;
  initial?: string;
  stage?: string;
  requiredSql?: string;
}

export interface Question {
  id: string;
  concept: string;
  prompt: string;
  type: 'choice' | 'sql' | 'cards';
  options?: string[];
  optionFeedback?: string[];
  answer?: number;
  sql?: string;
  ordered?: boolean;
  check?: string;
  cards?: SqlCard[];
  slots?: CardSlot[];
  guidedOptions?: string[][];
  mode?: 'assemble' | 'repair' | 'multi';
  guidance?: {
    opening: string;
    slots: string[];
    example?: { before: string; action: string; after: string };
  };
  walkthrough?: { prompt: string; steps: { slot: number; cardId: string; reason: string }[] };
  hints?: string[];
  reference?: string[];
  explanation: string;
  covers?: string[];
}

export interface Grade {
  id: string;
  concept: string;
  correct: boolean;
  explanation: string;
  misconception?: string;
  answer?: number;
  sql?: string;
}

export interface ConceptState {
  due: string;
  rung: number;
  lastQuestionId: string;
  incorrect: boolean;
}

export function localDay(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function learningStreak(activeDays: string[], today: string): number {
  const days = new Set(activeDays);
  let date = days.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (days.has(date)) {
    streak += 1;
    date = addDays(date, -1);
  }
  return streak;
}

export function dueConcepts(concepts: Record<string, ConceptState>, today: string) {
  return Object.entries(concepts)
    .filter(([, state]) => state.due <= today)
    .sort(([leftName, left], [rightName, right]) =>
      left.due.localeCompare(right.due) ||
      Number(right.incorrect) - Number(left.incorrect) ||
      leftName.localeCompare(rightName));
}

const reviewIntervals = [1, 3, 7, 14];

export function advanceReviews(
  current: Record<string, ConceptState>,
  questions: Question[],
  grades: Grade[],
  today: string,
  scheduledReview = false,
): Record<string, ConceptState> {
  const conceptGrades = new Map<string, Grade>();
  for (const [index, question] of questions.entries()) {
    const grade = grades[index];
    for (const concept of new Set([question.concept, ...(question.covers ?? [])])) {
      if (conceptGrades.get(concept)?.correct !== false) conceptGrades.set(concept, grade);
    }
  }

  const next = { ...current };
  for (const [concept, grade] of conceptGrades) {
    const previous = current[concept];
    if (grade.correct && previous &&
        (!scheduledReview || previous.due > today || previous.lastQuestionId === grade.id)) continue;

    const rung = grade.correct && previous
      ? Math.min(previous.rung + 1, reviewIntervals.length - 1)
      : 0;

    next[concept] = {
      due: addDays(today, reviewIntervals[rung]),
      rung,
      lastQuestionId: grade.id,
      incorrect: !grade.correct,
    };
  }
  return next;
}

export function matchesSqlEvidence(actual: SqlEvidence, expected: SqlEvidence, ordered: boolean): boolean {
  if (actual.length !== expected.length) return false;
  return expected.every((expectedRows, index) => {
    const actualRows = actual[index];
    if (actualRows.length !== expectedRows.length) return false;
    const actualKeys = actualRows.map(row => JSON.stringify(row));
    const expectedKeys = expectedRows.map(row => JSON.stringify(row));
    if (!ordered) {
      actualKeys.sort();
      expectedKeys.sort();
    }
    return actualKeys.every((key, rowIndex) => key === expectedKeys[rowIndex]);
  });
}

export function assembleCards(question: Question, placement: (string | null)[]): string | null {
  const { cards, slots } = question;
  if (!cards || !slots?.length || slots.length !== placement.length || new Set(placement).size !== placement.length) {
    return null;
  }
  const byId = new Map(cards.map(card => [card.id, card]));
  const clauses: string[] = [];
  for (const [index, slot] of slots.entries()) {
    const id = placement[index];
    const card = id === null ? undefined : byId.get(id);
    if (!card || (slot.requiredSql !== undefined && card.sql.trim() !== slot.requiredSql)) return null;
    clauses.push(`${slot.prefix ?? ''}${card.sql}${slot.suffix ?? ''}`);
  }
  return clauses.join(' ');
}

export function gradeQuestion(
  question: Question, attempt: Answer | undefined, expected?: SqlEvidence, showOptionFeedback = false,
): Grade {
  const grade = {
    id: question.id,
    concept: question.concept,
    explanation: question.explanation,
  };
  if (question.type === 'choice') {
    const choice = attempt && 'choice' in attempt ? attempt.choice : undefined;
    const correct = choice !== undefined && choice === question.answer;
    const misconception = showOptionFeedback && choice !== undefined && !correct
      ? question.optionFeedback?.[choice]
      : undefined;
    return {
      ...grade,
      correct,
      answer: question.answer,
      ...(misconception ? { misconception } : {}),
    };
  }
  if (!expected) throw new Error(`Missing SQL reference for ${question.id}`);
  const submittedSql = question.type === 'cards'
    ? attempt && 'cards' in attempt && assembleCards(question, attempt.cards)
    : attempt && 'sql' in attempt && attempt.sql;
  const evidence = attempt && 'evidence' in attempt ? attempt.evidence : undefined;
  return {
    ...grade,
    correct: Boolean(submittedSql && submittedSql.trim() && evidence &&
      matchesSqlEvidence(evidence, expected, Boolean(question.ordered))),
    sql: question.sql,
  };
}
