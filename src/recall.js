import { spawn } from 'node:child_process'

export const SOURCE_KIND = 'rummage-recall'
export const RECORD_TYPE = 'plugin:rummage-recall/outcome'
export const HOOK_EVENT = 'UserPromptSubmit'
export const HARNESS = 'dsh'
export const MAX_META_CHARS = 2000
export const MAX_REMEMBERED = 1024
export const MAX_OUTPUT_BYTES = 256 * 1024

const AGENT_PRINCIPALS = new Set(['dsh-session', 'cron-job', 'external'])

export function isPersonMessage(message, { subagent = false } = {}) {
  const source = message?.source
  if (message?.role !== 'user' || source?.kind !== 'user') return false
  if (typeof source.principal === 'object' && source.principal !== null) return !AGENT_PRINCIPALS.has(source.principal.kind)
  if (typeof source.rpcId === 'string') return !source.rpcId.startsWith('telegram-claim:')
  return !subagent
}

export function isSubagent(agent) {
  const header = agent?.session?.header
  return (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0) || typeof header?.parentSession === 'string'
}

export function promptOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const text = content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  return text.trim()
}

export const MAX_IMAGES = 4

export function imagesOf(message, imagePath) {
  const content = Array.isArray(message?.content) ? message.content : []
  const paths = []
  for (const block of content) {
    if (block?.type !== 'image' || typeof block.attachment !== 'object' || block.attachment === null) continue
    try {
      const path = imagePath(block.attachment)
      if (typeof path === 'string' && path !== '') paths.push(path)
    } catch {
    }
  }
  return paths
}

export function recallArgs(config) {
  const args = ['recall', '--hook']
  for (const source of config.sources ?? []) args.push('-s', source)
  args.push('--max-items', String(config.maxItems), '--max-chars', String(config.maxChars))
  return args
}

export function metaOf(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const fits = (object) => {
    try {
      const json = JSON.stringify(object)
      return json !== undefined && json.length <= MAX_META_CHARS
    } catch {
      return false
    }
  }
  if (Object.keys(value).length === 0) return undefined
  if (fits(value)) return JSON.parse(JSON.stringify(value))
  const short = {}
  for (const key of ['scope', 'index', 'paused', 'status']) if (value[key] !== undefined) short[key] = value[key]
  if (fits(short)) return JSON.parse(JSON.stringify(short))
  const name = typeof value.scope === 'string' ? value.scope : value.scope?.name
  const tiny = {}
  if (typeof name === 'string') tiny.scope = name.slice(0, 200)
  if (typeof value.status === 'string') tiny.status = value.status.slice(0, 200)
  return Object.keys(tiny).length > 0 ? tiny : undefined
}

export function parseReply(stdout) {
  const raw = stdout.trim()
  if (raw === '') return { kind: 'empty' }
  let reply
  try {
    reply = JSON.parse(raw)
  } catch {
    return { kind: 'error', reason: `not JSON: ${raw.slice(0, 120)}` }
  }
  const meta = metaOf(reply?.rummage)
  const withMeta = meta === undefined ? {} : { meta }
  const output = reply?.hookSpecificOutput
  if (output === undefined && meta !== undefined) return { kind: 'empty', ...withMeta }
  const text = output?.additionalContext
  if (typeof text !== 'string') return { kind: 'error', reason: 'no hookSpecificOutput.additionalContext in the reply' }
  return text.trim() === '' ? { kind: 'empty', ...withMeta } : { kind: 'context', text: text.trim(), ...withMeta }
}

export function countLeads(text) {
  return (text.match(/^- #\S+/gmu) ?? []).length
}

export function summaryOf(leads, durationMs) {
  const parts = ['rummage recall']
  if (leads > 0) parts.push(`${leads} ${leads === 1 ? 'lead' : 'leads'}`)
  parts.push(`${Math.round(durationMs)} ms`)
  return parts.join(' · ')
}

export function runCommand(command, args, { input, timeoutMs, signal, cwd }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(cwd === undefined ? {} : { cwd }) })
    } catch (error) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, aborted: false, error })
      return
    }
    const out = []
    const err = []
    let outBytes = 0
    let errBytes = 0
    let timedOut = false
    let aborted = false
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const kill = () => {
      try {
        child.kill('SIGKILL')
      } catch {
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    const onAbort = () => {
      aborted = true
      kill()
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk) => {
      if (outBytes < MAX_OUTPUT_BYTES) out.push(chunk)
      outBytes += chunk.length
    })
    child.stderr.on('data', (chunk) => {
      if (errBytes < MAX_OUTPUT_BYTES) err.push(chunk)
      errBytes += chunk.length
    })
    child.on('error', (error) => finish({ stdout: '', stderr: '', code: null, timedOut, aborted, error }))
    child.on('close', (code) =>
      finish({
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        code,
        timedOut,
        aborted,
      }),
    )
    child.stdin.on('error', () => {
    })
    child.stdin.end(input)
  })
}

function bound(collection, limit) {
  while (collection.size > limit) {
    const oldest = collection.keys().next().value
    collection.delete(oldest)
  }
}

export function createRecall({ config, createUserMessage, appendRecord, warn, cwdOf = () => undefined, onMeta = () => {}, pageFor = async () => undefined, imagePath = () => undefined, run = runCommand, now = () => performance.now(), defer = setImmediate }) {
  const handled = new Set()
  const pending = new Map()
  let failing = false

  async function recall(prompt, images, sessionId, cwd, signal) {
    const settings = config()
    const input = JSON.stringify({
      hook_event_name: HOOK_EVENT,
      prompt,
      ...(images.length > 0 ? { images } : {}),
      session_id: sessionId,
      ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
      harness: HARNESS,
    })
    const started = now()
    const result = await run(settings.command, recallArgs(settings), { input, timeoutMs: settings.timeoutMs, signal })
    const durationMs = Math.max(0, now() - started)
    if (result.aborted) return { kind: 'aborted' }
    let failure
    if (result.timedOut) failure = { reason: 'timeout', detail: `no answer within ${settings.timeoutMs} ms` }
    else if (result.error !== undefined) failure = { reason: 'error', detail: `${settings.command}: ${result.error.message}` }
    else if (result.code !== 0) failure = { reason: 'error', detail: `exit ${result.code}: ${result.stderr.trim().slice(0, 300)}` }
    let reply
    if (failure === undefined) {
      reply = parseReply(result.stdout)
      if (reply.kind === 'error') failure = { reason: 'error', detail: reply.reason }
    }
    if (failure !== undefined) {
      if (!failing) warn(`rummage-recall: recall failed (${failure.reason}): ${failure.detail}; adding nothing until it works again`)
      failing = true
      return { kind: 'skipped', reason: failure.reason, durationMs, detail: failure.detail }
    }
    failing = false
    const meta = reply.meta === undefined ? {} : { meta: reply.meta }
    if (reply.kind === 'empty') return { kind: 'skipped', reason: 'no-match', durationMs, ...meta }
    return { kind: 'context', text: reply.text, leads: countLeads(reply.text), durationMs, ...meta }
  }

  async function preStep(payload, next) {
    const decision = await next()
    const settings = config()
    if (!settings.enabled || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    if (payload?.signal?.aborted) return decision
    const where = { subagent: isSubagent(payload?.agent) }
    const people = decision.messages.filter((message) => isPersonMessage(message, where) && !handled.has(message.id))
    if (people.length === 0) return decision
    for (const message of people) handled.add(message.id)
    bound(handled, MAX_REMEMBERED)
    const prompt = people.map(promptOf).filter((text) => text !== '').join('\n\n')
    const images = people.flatMap((message) => imagesOf(message, imagePath)).slice(0, MAX_IMAGES)
    const last = people.at(-1)
    const sessionId = String(payload?.agent?.id ?? payload?.agent?.session?.id ?? '')
    let cwd
    try {
      cwd = cwdOf(payload?.agent)
    } catch {
      cwd = undefined
    }
    const silent = prompt === '' && images.length === 0
    const [page, outcome] = await Promise.all([
      pageFor(payload, sessionId, cwd, last, people),
      silent ? { kind: 'silent' } : recall(prompt, images, sessionId, cwd, payload?.signal),
    ])
    const at = decision.messages.lastIndexOf(last)
    const withNotices = (...notices) => {
      const added = notices.filter((notice) => notice !== undefined)
      if (added.length === 0) return decision
      return { ...decision, messages: [...decision.messages.slice(0, at + 1), ...added, ...decision.messages.slice(at + 1)] }
    }
    if (outcome.kind === 'aborted' || outcome.kind === 'silent') return withNotices(page)
    if (outcome.meta !== undefined) onMeta(sessionId, cwd, outcome.meta)
    if (outcome.kind === 'skipped') {
      pending.set(last.id, {
        reason: outcome.reason,
        durationMs: Math.round(outcome.durationMs),
        ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
        ...(outcome.meta === undefined ? {} : { rummage: outcome.meta }),
        messageId: last.id,
        ...(typeof payload?.turn === 'number' ? { turn: payload.turn } : {}),
      })
      bound(pending, MAX_REMEMBERED)
      return withNotices(page)
    }
    const notice = createUserMessage({
      content: [{ type: 'text', text: outcome.text }],
      source: {
        kind: SOURCE_KIND,
        form: 'notice',
        summary: summaryOf(outcome.leads, outcome.durationMs),
        leads: outcome.leads,
        durationMs: Math.round(outcome.durationMs),
        ...(outcome.meta === undefined ? {} : { rummage: outcome.meta }),
        messageId: last.id,
      },
    })
    return withNotices(page, notice)
  }

  function onSessionEvent(session, event) {
    if (event?.type !== 'user/message' || pending.size === 0) return
    const id = event.data?.id
    const data = pending.get(id)
    if (data === undefined) return
    pending.delete(id)
    defer(() => {
      try {
        appendRecord(session, RECORD_TYPE, data)
      } catch (error) {
        warn(`rummage-recall: could not record a skipped recall: ${error?.message ?? error}`)
      }
    })
  }

  return { preStep, onSessionEvent, recall, get pendingCount() { return pending.size } }
}

export function listenForMessages(ctx, recall) {
  ctx.on('agent/pre-step', (payload, next) => recall.preStep(payload, next), { prepend: true })
}
