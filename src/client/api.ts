export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function api<T>(path: string, method = 'GET', payload?: unknown, keepalive = false): Promise<T> {
  let response: Response
  try {
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    response = await fetch('/api' + path, {
      method,
      keepalive: keepalive && (!body || new TextEncoder().encode(body).byteLength < 60000),
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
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
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error
      : '요청을 처리할 수 없습니다.'
    throw new ApiError(response.status, message)
  }
  return data as T
}
