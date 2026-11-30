import type { SqlResult } from './types'

const timeoutMs = 3000

export class SqlRunner {
  private worker: Worker | undefined
  private pending: { reject: (error: Error) => void; timer: number } | undefined
  private counter = 0

  run(seed: string, sql: string, check?: string): Promise<SqlResult> {
    this.cancel()
    const worker = this.worker ??= new Worker(new URL('./sql-worker.ts', import.meta.url), { type: 'module' })
    const id = ++this.counter
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.cancel('SQL 실행 시간이 초과되었습니다. 쿼리를 줄인 뒤 다시 실행해 주세요.')
      }, timeoutMs)
      this.pending = { reject, timer }
      worker.onmessage = ({ data }) => {
        if (data.id !== id) return
        this.finish()
        if ('error' in data) reject(new Error(data.error))
        else resolve(data.result)
      }
      worker.onerror = () => this.cancel('SQL 엔진을 불러올 수 없습니다. 페이지를 새로 고쳐 주세요.')
      worker.postMessage({ id, seed, sql, check })
    })
  }

  private finish() {
    if (this.pending) window.clearTimeout(this.pending.timer)
    this.pending = undefined
  }

  cancel(message = 'SQL 실행을 중단했습니다.') {
    if (!this.pending) return
    const { reject } = this.pending
    this.finish()
    this.worker?.terminate()
    this.worker = undefined
    reject(new Error(message))
  }
}

export const sqlRunner = new SqlRunner()
