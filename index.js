import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createRecall } from './src/recall.js'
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
  const recall = createRecall({
    config: () => config,
    createUserMessage,
    appendRecord: appendPluginRecord,
    warn: (line) => ctx.logger.warn(line),
    cwdOf: (agent) => cwdOfSession(agent?.session),
    onMeta: status.remember,
    imagePath: (ref) => ctx.get('attachments')?.imageHostPath(ref),
  })
  ctx.on('agent/pre-step', (payload, next) => recall.preStep(payload, next))
  ctx.on('session/event', (session, event) => recall.onSessionEvent(session, event))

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
