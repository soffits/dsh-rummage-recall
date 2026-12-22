import assert from 'node:assert/strict'
import { mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bytesOf, changesBetween, createPage, fileFor, fit, modelAllowed, routeOf, senderOf } from '../src/page.js'

const PAGE = '# Now\nMade 10:00\n\n## In play\n- trip: 1 May\n- garden\n'

async function setup(over = {}, deps = {}) {
  const file = join(await mkdtemp(join(tmpdir(), 'page-')), 'now.md')
  await writeFile(file, PAGE)
  const warnings = []
  const config = { file, maxBytes: 3000, command: [], refreshMinutes: 10, waitMs: 50, models: [], ...over }
  const page = createPage({ config: () => config, warn: (line) => warnings.push(line), ...deps })
  const get = async (sessionId, route) => {
    const found = await page.forChat(sessionId, route)
    if (found !== undefined) page.arrived(sessionId)
    return found
  }
  return { file, warnings, page: { ...page, forChat: get }, raw: page }
}

test('a chat gets the whole page once, then nothing until a list line changes', async () => {
  const { page, file } = await setup()
  const first = await page.forChat('a', 'x/y')
  assert.equal(first.form, 'whole')
  assert.match(first.text, /- trip: 1 May/)
  assert.equal(await page.forChat('a', 'x/y'), undefined)
  await writeFile(file, PAGE.replace('10:00', '11:00'))
  assert.equal(await page.forChat('a', 'x/y'), undefined)
  assert.equal((await page.forChat('b', 'x/y')).form, 'whole')
})

test('a changed line arrives with its heading and the line it replaces', async () => {
  const { page, file } = await setup()
  const long = PAGE + Array.from({ length: 40 }, (_, n) => `- item ${n}`).join('\n')
  await writeFile(file, long)
  await page.forChat('a')
  await writeFile(file, long.replace('trip: 1 May', 'trip: date open'))
  const next = await page.forChat('a')
  assert.equal(next.form, 'changes')
  assert.match(next.text, /New or changed:\nIn play:\n- trip: date open\n\nNo longer on it:\nIn play:\n- trip: 1 May/)
  assert.doesNotMatch(next.text, /item 3/)
})

test('after a compaction the chat gets the whole page again', async () => {
  const { page } = await setup()
  await page.forChat('a')
  page.forget('a')
  assert.equal((await page.forChat('a')).form, 'whole')
})

test('the page stays silent on a model outside the list, and when the model is unknown', async () => {
  const { page } = await setup({ models: ['claude'] })
  assert.equal(await page.forChat('a', 'openai/gpt'), undefined)
  assert.equal(await page.forChat('a', undefined), undefined)
  assert.equal((await page.forChat('a', 'claude-code/Claude-opus')).form, 'whole')
  assert.equal(modelAllowed([], undefined), true)
})

test('the route comes from the step, else from the agent', () => {
  assert.equal(routeOf({ modelSelection: { provider: 'p', model: 'm' } }), 'p/m')
  assert.equal(routeOf({ agent: { model: { current: () => ({ provider: 'p', model: 'n' }) } } }), 'p/n')
  assert.equal(routeOf({}), undefined)
})

test('an old page is rewritten first, and a slow command does not hold the message', async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  let runs = 0
  const { page, file } = await setup({ command: ['make-page', '--out'] }, {
    wait: () => new Promise((resolve) => setTimeout(resolve, 5)),
    run: async (command, args) => {
      runs += 1
      assert.deepEqual([command, ...args], ['make-page', '--out'])
      await gate
      await writeFile(file, PAGE.replace('garden', 'balcony'))
      return { code: 0, stderr: '' }
    },
  })
  await page.forChat('fresh')
  assert.equal(runs, 0)
  await utimes(file, 0, 0)
  assert.match((await page.forChat('a')).text, /garden/)
  await page.forChat('b')
  assert.equal(runs, 1)
  release()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.match(await readFile(file, 'utf8'), /balcony/)
  assert.match((await page.forChat('a')).text, /balcony/)
})

test('a missing file or a failing command is logged once and adds nothing new', async () => {
  const { page, warnings } = await setup({ file: '/nonexistent/now.md' })
  assert.equal(await page.forChat('a'), undefined)
  assert.equal(await page.forChat('a'), undefined)
  assert.equal(warnings.length, 1)
  const none = await setup({ file: '' })
  assert.equal(await none.page.forChat('a'), undefined)
  assert.equal(none.warnings.length, 0)
})

test('a page over the budget is cut at a line, counted in bytes', () => {
  const long = Array.from({ length: 100 }, () => '- 一二三四五').join('\n')
  const cut = fit(long, 400)
  assert.ok(bytesOf(cut) <= 400)
  assert.match(cut, /\(cut here: the file is longer\)$/)
})

test('the same line under two headings is two entries', () => {
  const { added, gone } = changesBetween('# a\n- x\n', '# a\n- x\n# b\n- x\n')
  assert.deepEqual([added.length, gone.length], [1, 0])
})

test('a page that never reached the chat is offered again', async () => {
  const { raw } = await setup()
  assert.equal((await raw.forChat('a')).form, 'whole')
  assert.equal((await raw.forChat('a')).form, 'whole')
  raw.arrived('a')
  assert.equal(await raw.forChat('a'), undefined)
})

test('each person gets their own page, and anyone unclear gets the common one', () => {
  const settings = { file: 'all.md', people: [{ senders: ['telegram:1', 'web:a'], file: 'ana.md' }, { senders: ['telegram:2'], file: 'ben.md' }] }
  assert.equal(fileFor(settings, ['telegram:1']), 'ana.md')
  assert.equal(fileFor(settings, ['web:a', 'telegram:1']), 'ana.md')
  assert.equal(fileFor(settings, ['telegram:2']), 'ben.md')
  for (const senders of [[], [undefined], ['telegram:3'], ['telegram:1', 'telegram:2'], ['telegram:1', undefined]]) {
    assert.equal(fileFor(settings, senders), 'all.md')
  }
  assert.equal(senderOf({ source: { kind: 'user', principal: { channel: 'telegram', id: '1' } } }), 'telegram:1')
  assert.equal(senderOf({ source: { kind: 'user' } }), undefined)
})

test('a second person in the chat gets their page whole, without lines of the first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'page-'))
  const [all, ana, ben] = ['all.md', 'ana.md', 'ben.md'].map((name) => join(dir, name))
  await writeFile(all, '# Now\n- trip\n')
  await writeFile(ana, '# Now\n- trip\n- a present for Ben\n')
  await writeFile(ben, '# Now\n- trip\n- dentist\n')
  const config = () => ({ file: all, people: [{ senders: ['t:1'], file: ana }, { senders: ['t:2'], file: ben }], command: [], models: [], maxBytes: 3000 })
  const page = createPage({ config, warn: () => {} })
  const get = async (...senders) => {
    const found = await page.forChat('a', 'x/y', undefined, senders)
    page.arrived('a')
    return found
  }
  assert.match((await get('t:1')).text, /present/)
  const second = await get('t:2')
  assert.equal(second.form, 'whole')
  assert.doesNotMatch(second.text, /present/)
  assert.doesNotMatch((await get(undefined)).text, /present|dentist/)
})
