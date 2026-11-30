/// <reference types="vite/client" />
import initSqlJs, { type Database } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import type { Cell, SqlResult } from './types'

const sqlite = initSqlJs({ locateFile: () => wasmUrl })
const maxRows = 250

function runStatements(db: Database, script: string): SqlResult {
  let visible: SqlResult = { columns: [], rows: [] }
  for (const statement of db.iterateStatements(script)) {
    const columns = statement.getColumnNames()
    const rows: Cell[][] = []
    while (statement.step()) {
      if (rows.length >= maxRows) throw new Error('결과가 250행을 넘습니다. 결과 행 수를 줄여 주세요.')
      rows.push(statement.get().map(value => {
        if (value instanceof Uint8Array) {
          throw new Error('이 실습은 텍스트, 숫자, NULL 결과를 지원합니다.')
        }
        return value
      }))
    }
    if (columns.length > 0) visible = { columns, rows }
  }
  return visible
}

self.addEventListener('message', async event => {
  const { id, seed, sql, check } = event.data as {
    id: number
    seed: string
    sql: string
    check?: string
  }
  let db: Database | undefined
  try {
    const SQL = await sqlite
    db = new SQL.Database()
    db.exec('PRAGMA foreign_keys = ON;')
    db.exec(seed)
    const result = runStatements(db, sql)
    self.postMessage({ id, result: check ? runStatements(db, check) : result })
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  } finally {
    db?.close()
  }
})
