import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from './recall.js'

export const PAGE_KIND = 'rummage-recall-page'
export const PAGE_COMMAND_TIMEOUT_MS = 60_000
export const MAX_SESSIONS = 1024

const encoder = new TextEncoder()
export const bytesOf = (text) => encoder.encode(text).length

export function routeOf(payload) {
  let route = payload?.modelSelection
  if (typeof route?.model !== 'string') {
    try {
      route = payload?.agent?.model?.current?.()
    } catch {
      route = undefined
    }
  }
  return typeof route?.model === 'string' ? `${route.provider ?? ''}/${route.model}` : undefined
}

export function modelAllowed(models, route) {
  if (!Array.isArray(models) || models.length === 0) return true
  return typeof route === 'string' && models.some((part) => route.toLowerCase().includes(part.toLowerCase()))
}

export function senderOf(message) {
  const principal = message?.source?.principal
  return principal?.channel && principal?.id ? `${principal.channel}:${principal.id}` : undefined
}

export function fileFor(settings, senders) {
  const files = new Set((senders.length === 0 ? [undefined] : senders).map((sender) =>
    (sender && (settings.people ?? []).find((person) => person.file && person.senders?.includes(sender))?.file) || settings.file))
  return files.size === 1 ? [...files][0] : settings.file
}

export function expandHome(file) {
  return file === '~' || file.startsWith('~/') ? join(homedir(), file.slice(1)) : file
}

export function fit(text, maxBytes) {
  const trimmed = text.trim()
  if (bytesOf(trimmed) <= maxBytes) return trimmed
  const cut = '(cut here: the file is longer)'
  const kept = []
  let size = bytesOf(cut)
  for (const line of trimmed.split('\n')) {
    size += bytesOf(line) + 1
    if (size > maxBytes) break
    kept.push(line)
  }
  return [...kept, cut].join('\n')
}

export function entriesOf(text) {
  const entries = new Map()
  let heading = ''
  for (const line of text.split('\n')) {
    if (/^#{1,6}\s/u.test(line)) heading = line.replace(/^#+\s*/u, '').trim()
    else if (/^\s*[-*]\s/u.test(line)) entries.set(`${heading}\n${line.trim()}`, { heading, line: line.trim() })
  }
  return entries
}

export function changesBetween(before, after) {
  const was = entriesOf(before)
  const is = entriesOf(after)
  const added = [...is].filter(([key]) => !was.has(key)).map(([, entry]) => entry)
  const gone = [...was].filter(([key]) => !is.has(key)).map(([, entry]) => entry)
  return { added, gone }
}

function grouped(entries) {
  const lines = []
  let heading
  for (const entry of entries) {
    if (entry.heading !== heading) lines.push(`${entry.heading}:`)
    heading = entry.heading
    lines.push(entry.line)
  }
  return lines
}

export function pageText(file, page) {
  return `The page at ${file}, for every chat to start from the same facts. It says when it was made; what a person says now is newer.\n\n${page}`
}

export function changeText(file, { added, gone }) {
  const parts = [`The page at ${file} changed since this chat last got it.`]
  if (added.length > 0) parts.push('', 'New or changed:', ...grouped(added))
  if (gone.length > 0) parts.push('', 'No longer on it:', ...grouped(gone))
  return parts.join('\n')
}

function remember(pages, sessionId, page) {
  pages.delete(sessionId)
  pages.set(sessionId, page)
  if (pages.size > MAX_SESSIONS) pages.delete(pages.keys().next().value)
}

export function createPage({ config, warn, run = runCommand, clock = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()) }) {
  const shown = new Map()
  const offered = new Map()
  let refreshing
  let failing = false

  function complain(reason) {
    if (!failing) warn(`rummage-recall: the page is not available: ${reason}; adding none until it works again`)
    failing = true
  }

  async function ageMs(path) {
    try {
      return clock() - (await stat(path)).mtimeMs
    } catch {
      return Infinity
    }
  }

  async function refresh(settings, path, cwd) {
    if (settings.command.length === 0 || (await ageMs(path)) < settings.refreshMinutes * 60_000) return
    refreshing ??= run(settings.command[0], settings.command.slice(1), { input: '', timeoutMs: PAGE_COMMAND_TIMEOUT_MS, cwd })
      .then((result) => {
        if (result.code !== 0) complain(result.error?.message ?? (result.timedOut ? 'its command timed out' : `its command failed: ${result.stderr.trim().slice(0, 300)}`))
      })
      .finally(() => {
        refreshing = undefined
      })
    await Promise.race([refreshing, wait(settings.waitMs)])
  }

  async function forChat(sessionId, route, cwd, senders = []) {
    const settings = config()
    if (!settings?.file || !modelAllowed(settings.models, route)) return undefined
    const file = fileFor(settings, senders)
    const path = expandHome(file)
    let page
    try {
      await refresh(settings, path, cwd)
      page = fit(await readFile(path, 'utf8'), settings.maxBytes)
    } catch (error) {
      complain(error?.message ?? String(error))
      return undefined
    }
    if (page === '') return undefined
    if (refreshing === undefined) failing = false
    const seen = shown.get(sessionId)
    const full = pageText(file, page)
    if (seen?.file !== file) {
      remember(offered, sessionId, { file, page })
      return { text: full, form: 'whole' }
    }
    const changes = changesBetween(seen.page, page)
    if (changes.added.length + changes.gone.length === 0) return undefined
    remember(offered, sessionId, { file, page })
    const short = changeText(file, changes)
    return bytesOf(short) < bytesOf(full) ? { text: short, form: 'changes' } : { text: full, form: 'whole' }
  }

  function arrived(sessionId) {
    if (!offered.has(sessionId)) return
    remember(shown, sessionId, offered.get(sessionId))
    offered.delete(sessionId)
  }

  return { forChat, arrived, forget: (sessionId) => shown.delete(sessionId) }
}
