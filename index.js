import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createRecall } from './src/recall.js'
import { PAGE_KIND, bytesOf, createPage, routeOf, senderOf } from './src/page.js'
import { createStatus } from './src/status.js'
import { createRoutes } from './src/routes.js'

const { appendPluginRecord } = await import('@deepseek-ai/dsh-session-store').catch((error) => {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
  return import('@deepseek-ai/dsh-session')
})

export const name = 'rummage-recall'

export const Config = z.object({
  enabled: z.boolean().default(true).description('Recall for every message a person writes.'),
  command: z.string().default('rummage').description('The rummage command (a name on PATH or a full path).'),
  sources: z.array(z.string()).default([])
    .description('Only these rummage sources (`rummage sources` lists them); empty means all.'),
  maxItems: z.natural().min(1).max(20).default(4).description('Most leads per message.'),
  maxChars: z.natural().min(200).max(20000).default(1500).description('Size budget of the leads block, in characters.'),
  timeoutMs: z.natural().min(100).max(60000).default(3000)
    .description('A recall slower than this is dropped and the message goes on without leads.'),
  page: z.object({
    file: z.string().default('').description('A short text file every chat gets with its first message, after a compaction and when a list line changed; empty means none.'),
    people: z.array(z.object({
      senders: z.array(z.string()).default([]).description('Who this is, as channel:id of the recorded sender, e.g. telegram:12345.'),
      file: z.string().default('').description('The page for that person.'),
    })).default([]).description('People with a page of their own. Anyone else, and a message without a recorded sender, gets `file`.'),
    maxBytes: z.natural().min(200).max(20000).default(3000).description('Most bytes of the page.'),
    command: z.array(z.string()).default([]).description('Rewrites the file (command and arguments), run when it is older than refreshMinutes.'),
    refreshMinutes: z.natural().min(1).max(1440).default(10).description('How old the file may get before the command runs.'),
    waitMs: z.natural().min(0).max(60000).default(3000).description('How long a message waits for the command; after that it goes on with the file as it is.'),
    models: z.array(z.string()).default([]).description('Only models whose provider/model contains one of these; empty means all.'),
  }).default({}).description('A page of current facts for every chat.'),
})

export function apply(ctx, config) {
  const cwdOfSession = (session) => ctx.get('workingDirectory')?.get(session) ?? session?.header?.cwd
  const status = createStatus({
    config: () => config,
    cwdOf: (sessionId) => {
      const session = ctx.get('agents')?.get(sessionId)?.session
      return session === undefined ? undefined : cwdOfSession(session)
    },
  })
  const page = createPage({ config: () => config.page, warn: (line) => ctx.logger.warn(line) })
  const pageFor = async (payload, sessionId, cwd, message, people) => {
    const found = await page.forChat(sessionId, routeOf(payload), cwd, people.map(senderOf))
    if (found === undefined) return undefined
    const what = found.form === 'whole' ? 'now page' : 'now page, what changed'
    return createUserMessage({
      content: [{ type: 'text', text: found.text }],
      source: { kind: PAGE_KIND, form: 'notice', summary: `${what} · ${bytesOf(found.text)} bytes`, messageId: message.id },
    })
  }
  const recall = createRecall({
    config: () => config,
    createUserMessage,
    appendRecord: appendPluginRecord,
    warn: (line) => ctx.logger.warn(line),
    cwdOf: (agent) => cwdOfSession(agent?.session),
    onMeta: status.remember,
    pageFor,
    imagePath: (ref) => ctx.get('attachments')?.imageHostPath(ref),
  })
  ctx.on('agent/pre-step', (payload, next) => recall.preStep(payload, next))
  ctx.on('session/event', (session, event) => {
    const sessionId = String(session?.header?.id ?? session?.id ?? '')
    if (event?.type === 'compaction/end') page.forget(sessionId)
    if (event?.type === 'user/message' && event.data?.source?.kind === PAGE_KIND) page.arrived(sessionId)
    recall.onSessionEvent(session, event)
  })

  ctx.inject(['commands'], (sub) => {
    sub.commands.register({
      name: 'rummage-pause',
      description: 'Pause rummage memory for this session (recall, index or all; optionally for a while, e.g. 2h)',
      input: { hint: '[recall|index|all] [2h]' },
      handler: ({ agent, rawInput }) => status.command('pause', String(agent.id), rawInput),
    })
    sub.commands.register({
      name: 'rummage-resume',
      description: 'Resume rummage memory for this session',
      handler: ({ agent, rawInput }) => status.command('resume', String(agent.id), rawInput),
    })
  })

  ctx.inject(['connection', 'webServer'], (sub) => {
    for (const route of createRoutes(status)) sub.connection.fetch.register(route)
  })
}
