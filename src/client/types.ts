export type Cell = string | number | null
export type CourseId = '30' | '60'
export type Stage = 'intro' | 'concept' | 'practice' | 'quiz' | 'challenge'
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'local' | 'conflict' | 'error'

export interface Answer {
  choice?: number
  sql?: string
  cards?: (string | null)[]
  evidence?: Cell[][][]
  revealed?: boolean
}

export interface Question {
  id: string
  type: 'choice' | 'sql' | 'cards'
  prompt: string
  concept: string
  options?: string[]
  ordered?: boolean
  check?: string
  hints?: string[]
  reference?: string[]
}

export interface CardQuestion extends Question {
  type: 'cards'
  mode?: 'assemble' | 'repair' | 'multi'
  cards: { id: string; sql: string; label: string; retired?: boolean }[]
  slots: { label: string; prefix?: string; suffix?: string; initial?: string; stage?: string }[]
  guidedOptions?: string[][]
  guidance?: {
    opening: string
    slots: string[]
    example?: { before: string; action: string; after: string }
  }
  walkthrough?: {
    prompt: string
    steps: { slot: number; cardId: string; reason: string }[]
  }
}

export interface Draft {
  revision: number
  answers: Record<string, Answer>
  stage?: Stage
  index?: number
  practiceIndex?: number
}

export interface LessonSummary {
  id: string
  title: string
  summary: string
  chapter: number
  minutes: number
  status: 'locked' | 'ready' | 'complete'
  kind?: 'lesson' | 'exam'
  carried?: boolean
}

export interface LessonVisual {
  caption: string
  steps: {
    label: string
    columns?: string[]
    rows?: Cell[][]
    note?: string
  }[]
}

export interface Activity extends Omit<LessonSummary, 'status' | 'kind'> {
  version?: string
  seed?: string
  fixtures?: string[]
  kind: 'lesson' | 'exam' | 'review'
  explanation: string[]
  visual?: LessonVisual
  beginner?: { goal: string; glossary: { sql: string; label: string }[] }
  example: string
  exampleGuide?: { caption: string; steps: { sql: string; label: string; effect: string }[] }
  questions: Question[]
  challenge?: Question
  draft: Draft | null
  submission?: Submission
}

export interface Bootstrap {
  user: { id: string; email: string }
  version: string
  courseId: CourseId
  courses: { id: CourseId; days: number; completedCount: number; version: string; title: string }[]
  continuity: { availableDays: number; nextDay: number; applied: boolean; initialized: boolean; carriedCount: number }
  examDays: string[]
  seed: string
  fixtures: string[]
  lessons: LessonSummary[]
  dueCount: number
  today: string
  streak: number
  completedCount: number
  drafts: { id: string; updatedAt: string | number }[]
}

export interface QuestionResult {
  id: string
  correct: boolean
  concept: string
  explanation: string
  misconception?: string
  answer?: number
  sql?: string
}

export interface Submission {
  activityId: string
  attemptId: string
  score: number
  total: number
  correctCount: number
  completed: boolean
  submittedAt?: string
  results: QuestionResult[]
}

export interface SqlResult {
  columns: string[]
  rows: Cell[][]
}
