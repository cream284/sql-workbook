import type { CourseId } from './types'

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message)
  }
}

let learnerId: string | undefined
let courseId: CourseId | undefined

function scopeChanged(): never {
  window.location.reload()
  throw new ApiError(409, '학습 기록이 새로 시작되었습니다. 페이지를 새로고침해 주세요.', 'learner_scope_changed')
}

function courseScopeChanged(): never {
  window.history.replaceState(null, '', '#home')
  window.location.reload()
  throw new ApiError(409, '선택한 학습 과정이 바뀌었습니다.', 'course_scope_changed')
}

export async function api<T>(path: string, method = 'GET', payload?: unknown, keepalive = false): Promise<T> {
  let response: Response
  try {
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    const headers = new Headers()
    if (body) headers.set('Content-Type', 'application/json')
    if (learnerId) headers.set('X-Workbook-Learner', learnerId)
    if (courseId) headers.set('X-Workbook-Course', courseId)
    response = await fetch('/api' + path, {
      method,
      keepalive: keepalive && (!body || new TextEncoder().encode(body).byteLength < 60000),
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw new ApiError(0, '연결을 확인한 뒤 다시 시도해 주세요.')
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    if (response.status >= 500) throw new ApiError(response.status, '학습 서버에 연결할 수 없습니다.')
    throw new ApiError(401, '로그인 세션이 끝났습니다. 다시 로그인해 주세요.')
  }
  const data = await response.json()
  if (!response.ok) {
    if (response.status === 409 && data && typeof data === 'object' && 'code' in data) {
      if (data.code === 'learner_scope_changed') scopeChanged()
      if (data.code === 'course_scope_changed') courseScopeChanged()
    }
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error
      : '요청을 처리할 수 없습니다.'
    throw new ApiError(response.status, message)
  }
  if (path === '/bootstrap' && method === 'GET') {
    const user = data && typeof data === 'object' && 'user' in data ? data.user : undefined
    if (!user || typeof user !== 'object' || !('id' in user) || typeof user.id !== 'string') {
      throw new ApiError(500, '학습 계정을 확인할 수 없습니다.')
    }
    if (learnerId && learnerId !== user.id) scopeChanged()
    learnerId = user.id
    const selected = data && typeof data === 'object' && 'courseId' in data && data.courseId === '60' ? '60' : '30'
    if (courseId && courseId !== selected) courseScopeChanged()
    courseId = selected
  }
  return data as T
}
