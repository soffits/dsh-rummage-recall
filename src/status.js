import { statSync } from 'node:fs'
import { metaOf, runCommand } from './recall.js'

export const STAT_EVERY_MS = 2_000
export const BUSY_REFRESH_MS = 30_000
export const IDLE_REFRESH_MS = 120_000
export const MAX_SESSIONS = 256

export function indexOf(meta) {
  const index = meta?.index
  return typeof index === 'object' && index !== null && !Array.isArray(index) ? index : undefined
}

function pauseLine(value) {
  if (typeof value === 'string') return value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ''
  const what = typeof value.what === 'string' && value.what !== '' ? value.what : 'memory'
  return typeof value.until_local === 'string' && value.until_local !== '' ? `${what} paused until ${value.until_local}` : `${what} paused`
}

export function pausedOf(meta) {
  const index = indexOf(meta)
  return pauseLine(meta?.paused) || pauseLine(index?.paused_memory) || pauseLine(index?.paused)
}

export function scopeOf(meta) {
  const scope = meta?.scope
  if (typeof scope === 'string') return scope
  return typeof scope?.name === 'string' ? scope.name : ''
}

export function isBusy(meta) {
  const state = indexOf(meta)?.state
  return pausedOf(meta) !== '' || (typeof state === 'string' && state !== 'complete')
}

export function parseStatus(stdout) {
  let value
  try {
    value = JSON.parse(stdout.trim())
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  return metaOf(typeof value.state === 'string' ? { index: value } : value)
}

export function createStatus({ config, cwdOf, run = runCommand, stat = safeStat, now = Date.now, timeoutMs = 5_000 }) {
  const sessions = new Map()

  function entryFor(sessionId) {
    let entry = sessions.get(sessionId)
    if (entry === undefined) {
      entry = { meta: undefined, cwd: undefined, statAt: 0, mtimeMs: undefined, askedAt: 0, pending: undefined }
      sessions.set(sessionId, entry)
      while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value)
    }
    return entry
  }

  function remember(sessionId, cwd, meta) {
    if (typeof sessionId !== 'string' || sessionId === '' || meta === undefined) return
    const entry = entryFor(sessionId)
    entry.meta = meta
    if (typeof cwd === 'string' && cwd !== '') entry.cwd = cwd
    entry.askedAt = now()
    entry.mtimeMs = fileTime(meta)
  }

  function fileTime(meta) {
    const file = indexOf(meta)?.file
    return typeof file === 'string' && file !== '' ? stat(file)?.mtimeMs : undefined
  }

  async function ask(sessionId, entry) {
    const cwd = entry.cwd ?? cwdOf(sessionId)
    if (typeof cwd === 'string' && cwd !== '') entry.cwd = cwd
    entry.askedAt = now()
    const result = await run(config().command, ['status', '--line', '--json'], {
      input: '',
      timeoutMs,
      ...(entry.cwd === undefined ? {} : { cwd: entry.cwd }),
    })
    if (result.code !== 0 || result.timedOut || result.error !== undefined) return
    const meta = parseStatus(result.stdout)
    if (meta === undefined) return
    entry.meta = meta
    entry.mtimeMs = fileTime(meta)
  }

  async function read(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const entry = entryFor(sessionId)
    const at = now()
    let due = entry.meta === undefined
      ? at - entry.askedAt >= BUSY_REFRESH_MS || entry.askedAt === 0
      : at - entry.askedAt >= (isBusy(entry.meta) ? BUSY_REFRESH_MS : IDLE_REFRESH_MS)
    const file = indexOf(entry.meta)?.file
    if (!due && typeof file === 'string' && file !== '' && at - entry.statAt >= STAT_EVERY_MS) {
      entry.statAt = at
      const mtimeMs = stat(file)?.mtimeMs
      if (mtimeMs !== entry.mtimeMs) due = true
    }
    if (due) {
      entry.pending ??= ask(sessionId, entry).finally(() => {
        entry.pending = undefined
      })
      await entry.pending
    }
    return entry.meta ?? null
  }

  async function command(verb, sessionId, rawInput) {
    const entry = entryFor(sessionId)
    const cwd = entry.cwd ?? cwdOf(sessionId)
    const input = JSON.stringify({
      command_args: String(rawInput ?? '').trim(),
      session_id: sessionId,
      ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
    })
    const result = await run(config().command, [verb, '--hook'], {
      input,
      timeoutMs,
      ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
    })
    entry.askedAt = 0
    let line = ''
    try {
      const reply = JSON.parse(result.stdout)
      if (typeof reply?.reason === 'string') line = reply.reason.split('\n')[0]
    } catch {
      line = (result.stdout.trim() || result.stderr.trim()).split('\n')[0] ?? ''
    }
    if (result.code === 0 && !result.timedOut && result.error === undefined) return { kind: 'success', text: line || `rummage ${verb}: done` }
    const why = result.timedOut ? 'no answer in time' : result.error !== undefined ? result.error.message : line || `exit ${result.code}`
    return { kind: 'error', text: `rummage ${verb}: ${why}` }
  }

  return { remember, read, command, get size() { return sessions.size } }
}

function safeStat(path) {
  try {
    return statSync(path)
  } catch {
    return undefined
  }
}
