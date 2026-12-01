import { api, ApiError } from './api'
import type { Activity, Answer, Draft, SaveStatus, Stage } from './types'

interface DraftData {
  answers: Record<string, Answer>
  stage: Stage
  index: number
  practiceIndex?: number
}

interface PendingDraft {
  version: string
  revision: number
  data: DraftData
  base?: DraftData
  sent?: DraftData
  updatedAt: number
}

const prefix = (user: string) => `sql-workbook:draft:${encodeURIComponent(user)}:`
const canonical = (value: DraftData) => JSON.stringify([
  value.stage,
  value.index,
  value.practiceIndex,
  Object.entries(value.answers).sort(([left], [right]) => left.localeCompare(right))
    .map(([id, answer]) => [id, Object.entries(answer).sort(([left], [right]) => left.localeCompare(right))]),
])
const same = (left: DraftData, right: DraftData) => canonical(left) === canonical(right)
const tabId = (() => {
  try {
    const id = sessionStorage.getItem('sql-workbook:tab') ?? crypto.randomUUID()
    sessionStorage.setItem('sql-workbook:tab', id)
    return id
  } catch {
    return crypto.randomUUID()
  }
})()

function pendingDrafts(user: string) {
  const drafts: { id: string; key: string; saved: PendingDraft }[] = []
  const start = prefix(user)
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(start)) continue
      const raw = localStorage.getItem(key)
      if (!raw) continue
      const saved = JSON.parse(raw) as PendingDraft
      if (saved.data && typeof saved.updatedAt === 'number') {
        drafts.push({ id: key.slice(start.length).split(':', 1)[0], key, saved })
      }
    }
  } catch {
    // Browser storage can be disabled. Confirmed server drafts remain available.
  }
  return drafts.sort((left, right) => right.saved.updatedAt - left.saved.updatedAt)
}

function remove(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // Storage access can be restricted by browser settings.
  }
}

export function localActivities(user: string) {
  return pendingDrafts(user).map(({id, saved}) => ({id, updatedAt: saved.updatedAt}))
}

export function clearSubmittedLocalDrafts(user: string, activityId: string, revision: number, version: string) {
  for (const pending of pendingDrafts(user)) {
    if (pending.id === activityId && pending.saved.version === version && pending.saved.revision <= revision) {
      remove(pending.key)
    }
  }
}

export class DraftSession {
  revision: number
  data: DraftData
  status: SaveStatus = 'idle'
  error = ''
  private key: string
  private latest: DraftData
  private timer = 0
  private writing?: Promise<boolean>
  private sent?: DraftData
  private destroyed = false
  private remote?: DraftData
  private localAvailable = false
  private shouldRecordOpen: boolean

  constructor(
    private readonly user: string,
    readonly activity: Activity,
    private readonly version: string,
    private readonly onStatus: () => void,
  ) {
    this.revision = activity.draft?.revision ?? 0
    this.data = this.normalize(activity.draft)
    this.latest = this.data
    this.key = prefix(user) + activity.id + ':' + tabId
    this.shouldRecordOpen = !activity.draft?.stage
    if (activity.draft?.stage) this.status = 'saved'

    if (activity.submission) {
      clearSubmittedLocalDrafts(user, activity.id, this.revision, this.version)
      return
    }
    const local = pendingDrafts(user).filter(({id, saved}) => id === activity.id && saved.version === version)
    const different = local.find(({saved}) => !same(saved.data, this.latest))
    for (const pending of local) {
      if (same(pending.saved.data, this.latest)) remove(pending.key)
    }
    if (!different) return
    this.key = different.key
    this.data = different.saved.data
    this.localAvailable = true
    const knownRemote = [different.saved.base, different.saved.sent].some(item => item && same(this.latest, item))
    if (different.saved.revision !== this.revision && !knownRemote) {
      this.remote = this.latest
      this.status = 'conflict'
    } else {
      this.status = 'local'
      this.schedule()
    }
  }

  private normalize(draft: Draft | null): DraftData {
    const allowed = new Set(this.activity.questions.map(question => question.id))
    if (this.activity.challenge) allowed.add(this.activity.challenge.id)
    const answers = Object.fromEntries(
      Object.entries(draft?.answers ?? {}).filter(([id]) => allowed.has(id)),
    )
    const defaultStage = this.activity.kind === 'lesson' ? 'intro' : 'quiz'
    return {
      answers,
      stage: this.activity.kind === 'lesson' ? (draft?.stage ?? defaultStage) : 'quiz',
      index: Math.max(0, Math.min(draft?.index ?? 0, Math.max(0, this.activity.questions.length - 1))),
      practiceIndex: this.activity.kind === 'lesson' ? draft?.practiceIndex : undefined,
    }
  }

  get conflict(): boolean {
    return this.remote !== undefined
  }

  update(data: Partial<DraftData>) {
    if (this.destroyed || this.conflict || this.activity.submission) return
    const next = { ...this.data, ...data }
    if (same(this.data, next) && !this.shouldRecordOpen) return
    this.data = next
    this.persist()
    this.status = 'saving'
    this.onStatus()
    this.schedule()
  }

  private persist() {
    try {
      localStorage.setItem(this.key, JSON.stringify({
        version: this.version,
        revision: this.revision,
        data: this.data,
        base: this.latest,
        sent: this.sent,
        updatedAt: Date.now(),
      } satisfies PendingDraft))
      this.localAvailable = true
    } catch {
      this.localAvailable = false
    }
  }

  private schedule() {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.flush(), 650)
  }

  flush(keepalive = false): Promise<boolean> {
    window.clearTimeout(this.timer)
    if (this.activity.submission || this.destroyed) return Promise.resolve(true)
    if (this.conflict) return Promise.resolve(false)
    if (this.writing) return this.writing.then(saved => saved ? this.flush(keepalive) : false)
    if (same(this.latest, this.data) && !this.shouldRecordOpen) {
      remove(this.key)
      this.status = this.revision > 0 ? 'saved' : 'idle'
      this.onStatus()
      return Promise.resolve(true)
    }
    const data = this.data
    this.sent = data
    this.persist()
    this.status = 'saving'
    this.onStatus()
    this.writing = this.write(data, keepalive).finally(() => {
      this.writing = undefined
      this.sent = undefined
    })
    return this.writing
  }

  private async write(data: DraftData, keepalive: boolean) {
    try {
      const { revision } = await api<{ revision: number }>(
        `/drafts/${encodeURIComponent(this.activity.id)}`, 'PUT',
        { ...data, version: this.version, revision: this.revision }, keepalive,
      )
      this.revision = revision
      this.latest = data
      this.shouldRecordOpen = false
      if (same(this.data, data)) {
        remove(this.key)
        this.status = 'saved'
      } else {
        this.persist()
        this.schedule()
        this.status = this.localAvailable ? 'local' : 'saving'
      }
      this.onStatus()
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && await this.getRemote()) {
        this.onStatus()
        return !this.conflict
      }
      this.error = error instanceof Error ? error.message : '저장할 수 없습니다.'
      this.status = this.localAvailable ? 'local' : 'error'
      this.onStatus()
      return false
    }
  }

  async getRemote() {
    try {
      const url = this.activity.kind === 'review' ? '/review' : '/lessons/' + encodeURIComponent(this.activity.id)
      const fresh = await api<Activity>(url)
      if (fresh.version && fresh.version !== this.version) return false
      if (fresh.questions.some((question, index) => question.id !== this.activity.questions[index]?.id)
        || fresh.questions.length !== this.activity.questions.length) return false
      if (fresh.submission) {
        this.activity.submission = fresh.submission
        clearSubmittedLocalDrafts(this.user, this.activity.id, fresh.draft?.revision ?? this.revision, this.version)
        this.status = 'saved'
        return true
      }
      const remote = this.normalize(fresh.draft)
      this.revision = fresh.draft?.revision ?? 0
      this.latest = remote
      this.shouldRecordOpen = !fresh.draft?.stage
      if (same(this.data, remote)) {
        remove(this.key)
        this.status = 'saved'
      } else {
        this.remote = remote
        this.status = 'conflict'
      }
      return true
    } catch {
      return false
    }
  }

  resolve(keepLocal: boolean) {
    if (!this.remote) return
    if (keepLocal) {
      this.status = 'local'
      this.persist()
    } else {
      this.data = this.remote
      this.status = 'saved'
      remove(this.key)
    }
    this.remote = undefined
    if (keepLocal) this.schedule()
    this.onStatus()
  }

  dispose() {
    this.destroyed = true
    window.clearTimeout(this.timer)
  }
}
