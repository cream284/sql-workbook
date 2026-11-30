import { api } from './api'
import type { Answer, Submission } from './types'

export interface SubmissionRequest {
  activityId: string
  version: string
  attemptId: string
  revision: number
  answers: Record<string, Answer>
}

const memory = new Map<string, SubmissionRequest>()
const keyFor = (userId: string, activityId: string) =>
  `sql-workbook:submit:${encodeURIComponent(userId)}:${activityId}`

export function submissionPending(userId: string, activityId: string, version?: string) {
  const key = keyFor(userId, activityId)
  try {
    const fromMemory = memory.get(key)
    const item = fromMemory ?? JSON.parse(localStorage.getItem(key) ?? 'null') as SubmissionRequest | null
    return item && (version === undefined || item.version === version) ? item : null
  } catch {
    return null
  }
}

export function clearPending(userId: string, activityId: string) {
  const key = keyFor(userId, activityId)
  memory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // Storage may be disabled.
  }
}

export async function sendSubmission(userId: string, payload: SubmissionRequest) {
  const key = keyFor(userId, payload.activityId)
  memory.set(key, payload)
  try {
    localStorage.setItem(key, JSON.stringify(payload))
  } catch {
    // The unchanged request remains retryable while the page is open.
  }
  const result = await api<Submission>('/submissions', 'POST', payload)
  clearPending(userId, payload.activityId)
  return result
}
