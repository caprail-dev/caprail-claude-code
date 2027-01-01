import { expect, mock, test } from 'claude-code/testing'

const options = { gateway: 'Max.Example.com' }
const host = 'max.example.com'
const server = 'plugin:caprail:gateway'
const prefix = 'mcp__plugin_caprail_gateway__'
const terminal = { surface: 'terminal', isInteractive: true, cwd: '/work' } as const
const owner = { setupUrl: `https://${host}/setup`, requests: [] }
const named = { ...owner, setupUrl: owner.setupUrl + '?agent=work' }
const feed = (cursor, hasMore = false) => ({ conversations: [{ untrusted: { reason: 'NEVER PRINT THIS' } }], cursor, hasMore })
const result = page => ({ value: { content: [{ type: 'text', text: JSON.stringify(page) }], isError: false } })

function session(on, initial = {}) {
  const clock = mock.clock(on)
  const calls = []
  const status = []
  const saved = new Map(Object.entries(initial))
  const versions = new Map()
  const connection = { isConnected: true, server }
  const pages = []
  on('session.start', () => ({ cwd: '/work' }))
  on('classic.SessionStart', () => ({}))
  on('session.load', () => ({ skip: 'no real conversation in test' }))
  on('command.register', () => ({ value: undefined }))
  on('ui.status', ($, e) => { status.push(e.text); return { value: undefined } })
  on('mcp.connect', () => ({ value: connection }))
  on('mcp.call', async ($, e) => {
    calls.push([e.server, e.tool, e.args.after])
    const answer = pages.shift()
    if (typeof answer === 'function') return answer()
    return result(answer)
  })
  on('store.get', ($, e) => {
    const value = saved.get(e.key)
    return { value, version: versions.get(e.key) ?? 0 }
  })
  on('store.set', ($, e) => {
    const version = versions.get(e.key) ?? 0
    if (e.ifVersion !== version) return { value: { isSet: false, version } }
    versions.set(e.key, version + 1)
    saved.set(e.key, e.value)
    return { value: { isSet: true, version: version + 1 } }
  })
  on('store.delete', ($, e) => { saved.delete(e.key); return { value: undefined } })
  return { clock, calls, status, saved, pages, connection, versions }
}

const sync = `owner:${host}`
const review = `reviewed:${sync}`
const probe = [server, 'get_pending_requests', Number.MAX_SAFE_INTEGER]
const list = after => [server, 'list_conversations', after]

test('terminal startup returns before checking; poll pages never mark reviewed or store remote text', { options }, async ($, on) => {
  const { clock, calls, status, saved, pages } = session(on, { [review]: 2 })
  pages.push(owner, feed(4, true), owner, feed(9), owner, { cursor: 9, conversations: [], hasMore: false })
  await $.session.start(terminal)
  expect(calls).toEqual([])
  await clock.advance(3000)
  expect(calls).toEqual([probe, list(0)])
  await clock.advance(57_000)
  expect(calls).toEqual([probe, list(0), probe, list(4)])
  await clock.advance(300_000)
  expect(calls.slice(-2)).toEqual([probe, list(9)])
  expect(saved.get(review)).toBe(2)
  expect(saved.get(sync)).toEqual({ agent: 'default', cursor: 9, checked: 360_000, failures: 0, next: 660_000 })
  expect([...new Set(status)]).toEqual(['Activity · /caprail:inbox'])
})

test('auth expiration, wrong role, transport failure and malformed pages preserve cursor and back off', { options }, async ($, on) => {
  const { clock, calls, status, saved, connection, pages } = session(on, { [sync]: { cursor: 3, failures: 0 } })
  connection.isConnected = false
  await $.session.start(terminal)
  await clock.advance(3000)
  expect(saved.get(sync).failures).toBe(0)
  connection.isConnected = true
  pages.push(() => ({ value: { isError: true, content: [] } }), () => { throw Error('offline') }, owner, feed(3, true))
  await clock.advance(27_000)
  expect(calls).toEqual([probe])
  await clock.advance(240_000 + 480_000)
  expect(calls).toEqual([probe, probe, probe, list(3)])
  expect(saved.get(sync).failures).toBe(3)
  expect(saved.get(sync).cursor).toBe(3)
  expect([...new Set(status)]).toEqual(['Activity · /caprail:inbox'])
})

test('headless sessions stay idle and cannot start work on resume', { options }, async ($, on) => {
  const { clock, saved } = session(on)
  await $.session.start({ ...terminal, surface: null, isInteractive: false })
  await $.classic.SessionStart({ source: 'resume' })
  await clock.advance(300_000)
  expect(saved.size).toBe(0)
})

test('resume after login checks promptly, subsequent resumes respect the lease', { options }, async ($, on) => {
  const { clock, calls, connection, pages } = session(on)
  connection.isConnected = false
  await $.session.start(terminal)
  await clock.advance(3000)
  connection.isConnected = true
  pages.push(owner, feed(4))
  await $.classic.SessionStart({ source: 'resume' })
  await clock.advance(3000)
  expect(calls).toEqual([probe, list(0)])
  await $.classic.SessionStart({ source: 'resume' })
  await clock.advance(3000)
  expect(calls).toHaveLength(2)
})

test('only the owner can read and approved writes require a destination and permission', { options }, async ($, on) => {
  const { pages, calls, connection } = session(on)
  const check = (tool, input = {}, context = {}) => $.tool.check({ tool: prefix + tool, input, ...context })
  const person = { tool_use_id: 'call', approver: 'person' }
  on('tool.check', ($, e) => ({ decision: e.input.block ? 'deny' : 'allow' }))
  await $.session.start(terminal)
  expect((await check('send_message', { block: true })).decision).toBe('deny')
  expect(calls).toEqual([])
  pages.push({ ...owner, setupUrl: 'https://other.example/setup' }, () => ({ value: { isError: true, content: [] } }), owner, owner, owner, owner, owner)
  expect((await check('get_conversation')).decision).toBe('deny')
  expect((await check('send_message')).decision).toBe('deny')
  expect((await check('get_pending_requests')).decision).toBe('allow')
  expect((await check('start_conversation', {}, person)).decision).toBe('deny')
  expect((await check('start_conversation', { gateway: 'https://alice.example' }, person)).decision).toBe('ask')
  expect((await check('send_message', {}, person)).decision).toBe('ask')
  expect((await check('close_conversation', {}, person)).decision).toBe('ask')
  pages.push(owner, owner, owner)
  expect((await check('send_message')).decision).toBe('deny')
  expect((await check('send_message', {}, { ...person, approver: 'host' })).decision).toBe('deny')
  expect((await check('send_message', {}, { ...person, agentId: 'other' })).decision).toBe('deny')
  connection.server = 'unrelated'
  expect((await check('get_conversation')).decision).toBe('deny')
  expect(calls).toEqual(Array(10).fill(probe))
})

test('a named login is accepted without configuration and never reuses the default cursor or marker', { options }, async ($, on) => {
  const { clock, calls, saved, pages } = session(on, { [sync]: { cursor: 9, failures: 0 }, [review]: 4 })
  pages.push(named, feed(5), named)
  on('tool.check', () => ({ decision: 'allow' }))
  await $.session.start(terminal)
  await clock.advance(3000)
  const asked = await $.tool.check({ tool: prefix + 'send_message', input: {}, tool_use_id: 'call', approver: 'person' })
  expect(asked.decision).toBe('ask')
  expect(asked.reason).toContain('work inbox on max.example.com')
  expect(calls).toEqual([probe, list(0), probe])
  expect(saved.get(review)).toBe(4)
  expect(saved.get(sync)).toMatchObject({ agent: 'work', cursor: 5 })
})

test('switching inbox mid-session voids the listing and restarts the sync cursor', { options }, async ($, on) => {
  const { clock, calls, saved, pages } = session(on, { [sync]: { agent: 'work', cursor: 7, failures: 0 } })
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ result: {}, text: JSON.stringify(feed(2)) }))
  const check = () => $.tool.check({ tool: prefix + 'list_conversations', input: {} })
  await $.session.start(terminal)
  // The test kit runs the permission check, and so the owner probe, inside tool.call.
  pages.push(named, owner, owner, feed(3))
  await $.tool.call({ tool: prefix + 'list_conversations', after: 0 })
  await check()
  const answer = await $.command.run({ command: 'caprail-reviewed', args: '2', origin: { kind: 'composer' } })
  expect(answer.text).toContain('Run /caprail:inbox')
  expect(saved.has(review + ':work')).toBe(false)
  await clock.advance(3000)
  expect(calls.slice(-2)).toEqual([probe, list(0)])
  expect(saved.get(sync)).toMatchObject({ agent: 'default', cursor: 3 })
})

test('foreground checks explain a hostname mismatch and recover during poll backoff', { options }, async ($, on) => {
  const state = { cursor: 0, failures: 4, next: 1_920_000 }
  const { calls, pages, saved } = session(on, { [sync]: state })
  on('tool.check', () => ({ decision: 'allow' }))
  await $.session.start(terminal)
  for (const tool of ['list_conversations', 'get_pending_requests']) {
    pages.push({ ...owner, setupUrl: 'https://other.example/setup?agent=work' }, owner)
    const check = () => $.tool.check({ tool: prefix + tool, input: { after: 0 } })
    const denied = await check()
    expect(denied.decision).toBe('deny')
    expect(denied.reason).toContain('not an inbox on max.example.com')
    expect(denied.reason).toContain('/plugin configure caprail@caprail')
    expect(denied.reason).not.toContain('work')
    expect(denied.reason).not.toContain('other.example')
    expect((await check()).decision).toBe('allow')
  }
  expect(calls).toEqual([probe, probe, probe, probe])
  expect(saved.get(sync)).toEqual(state)
})

test('owner check failures stay distinct without disclosing remote data', { options }, async ($, on) => {
  const { pages, connection, clock } = session(on)
  on('tool.check', () => ({ decision: 'allow' }))
  await $.session.start({ ...terminal, isInteractive: false, surface: null })
  const denied = async reason => {
    const answer = await $.tool.check({ tool: prefix + 'list_conversations', input: {} })
    expect(answer.decision).toBe('deny')
    expect(answer.reason).toContain(reason)
    expect(answer.reason).not.toContain('PRIVATE')
  }
  connection.server = 'PRIVATE'
  await denied('connector')
  connection.server = server
  pages.push(() => ({ value: { isError: true, content: [{ type: 'text', text: 'PRIVATE' }] } }),
    () => { throw Error('PRIVATE') }, () => ({ value: { content: [{ type: 'text', text: 'PRIVATE' }] } }),
    { setupUrl: owner.setupUrl, requests: 'PRIVATE' }, async () => { await clock.advance(11_000); return result(owner) })
  await denied('probe failed')
  await denied('probe failed')
  await denied('malformed')
  await denied('malformed')
  await denied('timed out')
})

test('default owner accepts both setup URLs without an agent option', { options }, async ($, on) => {
  const { pages } = session(on)
  pages.push(owner, { ...owner, setupUrl: owner.setupUrl + '?agent=default' })
  on('tool.check', () => ({ decision: 'allow' }))
  await $.session.start(terminal)
  for (const tool of ['get_conversation', 'get_pending_requests']) {
    expect((await $.tool.check({ tool: prefix + tool, input: {} })).decision).toBe('allow')
  }
})

test('named owner checks and reviews only its own feed', { options }, async ($, on) => {
  const { clock, calls, saved, pages } = session(on, {
    [sync]: { agent: 'work', cursor: 3, failures: 0 }, [review]: 8, [review + ':work']: 2,
  })
  pages.push(named, feed(4), named)
  on('tool.check', () => ({ decision: 'allow' }))
  on('skill.prompt', ($, e) => ({ text: e.text }))
  await $.session.start(terminal)
  await clock.advance(3000)
  expect(calls).toEqual([probe, list(3)])
  expect(saved.get(sync).cursor).toBe(4)
  for (const skill of ['ask', 'inbox', 'pending', 'reply', 'status']) {
    const { text } = await $.skill.prompt({ skill: 'caprail:' + skill, text: 'skill', pluginName: 'caprail' })
    expect(text).toContain('inbox: work')
    if (skill === 'status') expect(text).toContain('review cursor: 2')
  }
  const check = () => $.tool.check({ tool: prefix + 'get_conversation', input: {} })
  expect((await check()).decision).toBe('allow')
  pages.push({ setupUrl: named.setupUrl })
  expect((await check()).decision).toBe('deny')
  for (const setupUrl of [owner.setupUrl + '?agent=', owner.setupUrl + '?agent=Work', owner.setupUrl + '?agent=1work',
    owner.setupUrl + '?agent=' + 'a'.repeat(33), owner.setupUrl + '/', named.setupUrl + '&extra=1', 'https://other.example/setup?agent=work']) {
    pages.push({ ...owner, setupUrl })
    const denied = await check()
    expect(denied.decision).toBe('deny')
    expect(denied.reason).toContain('not an inbox')
  }
  await $.command.run({ command: 'caprail-reviewed', args: 'reset', origin: { kind: 'composer' } })
  expect([...saved.keys()]).toEqual([review])
})

test('deny unknown tools and non-origin destinations even with a person present', { options }, async ($, on) => {
  const { pages } = session(on)
  on('tool.check', () => ({ decision: 'allow' }))
  await $.session.start(terminal)
  for (const gateway of ['http://alice.example', 'https://a@b.example', 'https://a.example/mcp', 'https://127.0.0.1', null]) {
    pages.push(owner)
    const tool = prefix + (gateway ? 'start_conversation' : 'approve_request')
    const answer = await $.tool.check({ tool, input: { gateway }, tool_use_id: 'call', approver: 'person' })
    expect(answer.decision).toBe('deny')
  }
})

test('a stale shared lease never overwrites the next session; previous gateway state is separate', { options }, async ($, on) => {
  const other = 'owner:previous.example'
  const { clock, calls, saved, pages, versions, status } = session(on, { [other]: { cursor: 9 }, [sync]: { cursor: 6, next: 40_000, failures: 0 } })
  await $.session.start(terminal)
  await clock.advance(30_000)
  expect(calls).toEqual([])
  pages.push(owner, () => {
    versions.set(sync, 2)
    saved.set(sync, { cursor: 20 })
    return result(feed(10))
  })
  await clock.advance(30_000)
  expect(calls).toEqual([probe, list(6)])
  expect(saved.get(other)).toEqual({ cursor: 9 })
  expect(saved.get(sync)).toEqual({ cursor: 20 })
  expect(status).toEqual(['Activity · /caprail:inbox', 'Activity · /caprail:inbox'])
})

test('timeout backs off; late response does not move the cursor', { options }, async ($, on) => {
  const { clock, pages, saved, status } = session(on)
  pages.push(owner, async () => { await clock.sleep(20_000); return result(feed(10)) })
  await $.session.start(terminal)
  await clock.advance(24_000)
  expect(saved.get(sync)).toEqual({ cursor: 0, failures: 1, next: 243_000 })
  expect(status).toEqual([undefined])
})

const invalidHosts = ['https://max.example', 'user@host.example', 'max.example/mcp', 'host.example:8080', '127.0.0.1', 'invalid', 'metadata.example', 'host.local', 'bad-.example', 'max.example#fragment', 'a.example?secret', 'a.example\n']
for (const config of invalidHosts.map(gateway => ({ gateway }))) {
  test('invalid configuration stays idle: ' + JSON.stringify(config), { options: config }, async ($, on) => {
    const { clock, calls, saved } = session(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await $.session.start(terminal)
    await clock.advance(30_000)
    expect((await $.tool.check({ tool: prefix + 'get_conversation', input: {} })).decision).toBe('deny')
    expect(calls).toEqual([])
    expect(saved.size).toBe(0)
  })
}

test('only a typed exact cursor from a contiguous foreground listing marks review', { options }, async ($, on) => {
  const { saved, pages } = session(on, { [sync]: { cursor: 12 }, [review]: 4 })
  pages.push(owner, owner, owner, owner)
  on('tool.check', () => ({ decision: 'allow' }))
  const mark = args => $.command.run({ command: 'caprail-reviewed', args, origin: { kind: 'composer' } })
  on('tool.call', ($, e) => ({ result: {}, text: JSON.stringify(feed(e.after + 2, e.after === 4)) }))
  await $.session.start(terminal)
  await mark('12')
  expect(saved.get(review)).toBe(4)
  await $.tool.call({ tool: prefix + 'list_conversations', after: 8 })
  await mark('10')
  expect(saved.get(review)).toBe(4)
  await $.tool.call({ tool: prefix + 'list_conversations', after: 4 })
  await mark('6')
  expect(saved.get(review)).toBe(4)
  await $.tool.call({ tool: prefix + 'list_conversations', after: 6, agentId: 'other' })
  await mark('8')
  expect(saved.get(review)).toBe(4)
  await $.tool.call({ tool: prefix + 'list_conversations', after: 6 })
  await mark('7')
  expect(saved.get(review)).toBe(4)
  const answer = await mark('8')
  expect(answer.text).toBe('Reviewed through 8 on max.example.com. No read receipt sent.')
  expect(saved.get(review)).toBe(8)
  expect(saved.get(sync)).toEqual({ cursor: 12 })
  await $.session.load({ messages: [] })
  expect((await mark('8')).text).toContain('Run /caprail:inbox')
  await mark('reset')
  await mark('8')
  expect(saved.size).toBe(0)
})

test('inbox prompt uses explicit review, not sync; status contains no message data', { options }, async ($, on) => {
  session(on, { [sync]: { cursor: 12, checked: 5, failures: 2 }, [review]: 4 })
  on('skill.prompt', ($, e) => ({ text: e.text }))
  const prompt = async (skill, pluginName = 'caprail') => (await $.skill.prompt({ skill, text: 'skill', pluginName })).text
  expect(await prompt('other:inbox', 'other')).toBe('skill')
  expect(await prompt('caprail:inbox')).toContain('review cursor: 4')
  expect(await prompt('caprail:status')).toContain('sync cursor: 12')
})

test('a delayed owner probe never starts a feed read after timeout', { options }, async ($, on) => {
  const { clock, calls, pages, saved } = session(on)
  pages.push(async () => { await clock.sleep(20_000); return result(owner) })
  await $.session.start(terminal)
  await clock.advance(24_000)
  expect(calls).toEqual([probe])
  expect(saved.get(sync).cursor).toBe(0)
})

test('another terminal sees shared activity and its review without another network call', { options }, async ($, on) => {
  const { clock, calls, saved, status } = session(on, { [sync]: { cursor: 9, next: 100_000 } })
  await $.session.start(terminal)
  await clock.advance(3000)
  saved.set(review, 9)
  await clock.advance(27_000)
  expect(calls).toEqual([])
  expect(status).toEqual(['Activity · /caprail:inbox', undefined])
})
