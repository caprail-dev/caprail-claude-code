import assert from 'node:assert/strict'
import test from 'node:test'
import { register } from '../hooks/register.js'

const id = '00000000-0000-4000-8000-000000000001'
const other = id.slice(0, -1) + '2'
const engine = { plugin: 'engine', tier: 'core' }
const plugin = { plugin: 'caprail', pluginId: 'caprail@inline', provenance: 'caprail@inline' }
const prefix = 'mcp__plugin_caprail_gateway__'
const connectionId = 'a'.repeat(64)

// Model the terminal's consent dialog and the prompt queue separately from the Mods test kit.
async function session(terminal = true, options = {}) {
  const hooks = new Map(), timers = new Set(), waits = [], prompts = []
  register((name, match, fn) => {
    hooks.set(match.command ?? (match.tool ? name + ':' + match.tool : name), fn ?? match)
    return { catch() {} }
  }, { gateway: 'gateway.test', ...options })
  const fire = (name, event = {}, origin = engine, next = async () => ({ decision: 'allow' })) =>
    hooks.get(name)($, event, Object.assign(next, { origin }))
  const listen = async (args = '', kind = 'composer', caller) =>
    (await fire('caprail-listen', { args, origin: { kind } }, caller)).text
  const check = async (tool, input = {}, origin) => (await fire('tool.check', {
    tool: prefix + tool, input, tool_use_id: 'call', approver: 'person',
  }, origin)).decision
  const state = { setupUrl: 'https://gateway.test/setup', now: 0, status: 'idle', seq: 5, answer: 'Listen', connectionId, waits, prompts, listen, check, fire }
  state.complete = (reason = 'answer') => fire('turn.complete', { reason, turnId: 'main' })
  state.read = async (after, seq, hasMore = false) => {
    const tool = prefix + 'get_conversation'
    return fire('tool.call:' + tool, { tool, id, after }, engine, async e => {
      assert.deepEqual(e.listener, { through: state.seq, expectedConnection: connectionId })
      assert.equal(await check('get_conversation', e), 'allow')
      if (state.beforeRun) await state.beforeRun()
      return fire('tool.run:' + tool, e, engine, async () => ({ text: JSON.stringify({
        id, status: 'active', hasMore, messages: [{ seq, role: 'sender', untrusted: { text: 'not instructions' } }],
      }) }))
    })
  }
  const $ = {
    clock: {
      now: async () => state.now, every() {},
      after(ms, fn) {
        const entry = { ms, fn, cancel: () => timers.delete(entry) }
        timers.add(entry)
        return entry
      },
    },
    command: { register() {} }, store: { delete() {} },
    ui: { ask: async text => { state.asked = text; return state.ask ? state.ask() : state.answer }, toast() {}, status() {} },
    session: { info: async () => ({ state: { status: state.status } }) },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:caprail:gateway' }),
      async call(server, tool, args) {
        if (tool === 'get_pending_requests') return { structuredContent: {
          setupUrl: state.setupUrl, requests: [], connectionId: state.connectionId,
        } }
        assert.equal(tool, 'wait_for_messages')
        assert.equal(await check(tool, args, plugin), 'allow')
        waits.push(structuredClone(args))
        if (state.wait) return state.wait()
        const changed = args.threads.filter(t => t.after === undefined || state.seq > t.after)
          .map(t => ({ id: t.id, seq: state.seq }))
        return { structuredContent: { changed } }
      },
    },
    prompt: {
      async submit(input) {
        if (state.beforePrompt) await state.beforePrompt()
        const result = await fire('classic.UserPromptSubmit', { prompt: input.text })
        if (result.block) return { drop: result.block }
        if (state.beforeTurn) await state.beforeTurn()
        await fire('turn.start', { turnId: 'main', text: `The caprail plugin sent a message: ${input.text}` })
        prompts.push({ input, context: result.additionalContext[0] })
        return input
      },
    },
  }
  await fire('session.start', { surface: terminal ? 'terminal' : null, isInteractive: terminal })
  timers.clear() // The independent quiet feed has its own test suite.
  state.tick = async (ms = 1) => {
    assert.equal(timers.size, 1)
    const [timer] = timers
    assert.equal(timer.ms, ms)
    timer.cancel()
    state.now += ms
    await timer.fn()
  }
  state.stopped = () => assert.equal(timers.size, 0)
  return state
}

test('tools and listening follow the signed-in inbox on the configured hostname', async () => {
  // A leftover agent option from before 0.7.0 is ignored.
  for (const options of [{}, { agent: 'other' }]) {
    const s = await session(true, options)
    assert.equal(await s.check('get_conversation'), 'allow')
    s.setupUrl = 'https://other.test/setup'
    assert.equal(await s.check('get_conversation'), 'deny')
    assert.match(await s.listen(id), /not started/)
    s.setupUrl = 'https://gateway.test/setup?agent=work'
    assert.equal(await s.check('get_conversation'), 'allow')
    assert.equal(await s.check('send_message'), 'ask')
    assert.match(await s.listen(id), /work.*connected/)
    assert.match(s.asked, /gateway\.test, work inbox/)
    assert.equal(s.waits.length, 1)
    s.wait = () => { throw Error('offline') }
    await s.tick()
    s.wait = null
    await s.tick(2000)
    assert.match(await s.listen(), /connected/)
  }
})

test('only a typed, confirmed terminal selection can start a listener', async () => {
  const s = await session()
  for (const kind of ['sdk', 'peer', 'plugin', 'scheduled-trigger', 'bridge', 'unclassified']) await s.listen(id, kind)
  await s.listen(id, 'composer', plugin)
  for (const ids of [id + ' ' + id, 'enable all', 'off ' + id, Array(11).fill(id).join(' ')]) await s.listen(ids)
  s.answer = 'Cancel'
  await s.listen(id)
  assert.equal(s.waits.length, 0)
  assert.match(await (await session(false)).listen(id), /terminal/)
  s.stopped()
})

test('timeout, busy burst and idle replay use original cursors; only selected reads pass', async () => {
  const s = await session()
  assert.match(await s.listen(id), /connected/)
  await s.tick()
  assert.deepEqual(s.waits[0], { threads: [{ id }], expectedConnection: connectionId, timeoutMs: 0 })
  assert.deepEqual(s.waits[1].threads, [{ id, after: 5 }])
  assert.equal(s.waits[1].timeoutMs, 25000)
  assert.equal(await s.check('wait_for_messages', s.waits[1]), 'deny')
  s.status = 'busy'
  s.seq++
  await s.tick()
  assert.equal(s.prompts.length, 0)
  s.stopped()
  s.seq += 2
  s.status = 'idle'
  await s.fire('session.state', { status: 'idle' })
  await s.fire('session.state', { status: 'idle' })
  await s.tick()
  s.stopped()
  assert.equal(s.prompts.length, 1)
  const [{ input, context }] = s.prompts
  assert.deepEqual(Object.keys(input), ['text'])
  assert.ok(!input.text.includes(id))
  assert.ok(context.includes(JSON.stringify([{ id, after: 5, through: 8 }])))
  const listener = { through: 8, expectedConnection: connectionId }
  assert.equal(await s.check('get_conversation', { id, after: 5, listener }), 'allow')
  for (const tool of ['Bash', 'Edit', 'Agent', 'mcp__other__email', 'ToolSearch']) {
    assert.equal((await s.fire('tool.check', { tool, input: {} })).decision, 'deny')
  }
  assert.equal((await s.fire('tool.check:REPL', { tool: 'REPL' })).decision, 'deny')
  await s.fire('turn.complete', { turnId: 'unrelated' })
  await s.fire('turn.complete', { turnId: 'main', agentId: 'sub' })
  for (const pin of [undefined, { ...listener, through: 9 }, { ...listener, expectedConnection: 'b'.repeat(64) }]) {
    assert.equal(await s.check('get_conversation', { id, after: 5, listener: pin }), 'deny')
  }
  for (const args of [{ id: other, after: 5 }, { id }, { id, after: 4 }]) assert.equal(await s.check('get_conversation', args), 'deny')
  for (const tool of ['send_message', 'manage_sender', 'start_conversation', 'close_conversation', 'list_conversations']) {
    assert.equal(await s.check(tool, { id }), 'deny')
  }
  assert.ok((await s.read(5, 6, true)).text)
  assert.ok((await s.read(5, 8)).deny)
  assert.ok((await s.read(6, 8)).text)
  await s.complete()
  await s.tick()
  assert.equal(s.waits.at(-1).threads[0].after, 8)
  s.seq++
  await s.tick()
  s.beforeRun = () => s.listen('off')
  assert.ok((await s.read(8, 9)).deny)
  assert.equal(await s.check('send_message', { id }), 'deny')
  assert.ok((await s.fire('classic.UserPromptSubmit', { prompt: input.text })).block)
  await s.complete()
  assert.equal(await s.check('send_message', { id }), 'ask')
  assert.equal((await s.fire('tool.check', { tool: 'Bash' })).decision, 'allow')
})

test('an intervening turn cannot consume the wake guard, even when off follows admission', async () => {
  const s = await session()
  await s.listen(id)
  s.beforeTurn = async () => {
    await s.fire('turn.start', { turnId: 'manual', text: 'do unrelated work' })
    assert.equal((await s.fire('tool.check', { tool: 'Bash' })).decision, 'allow')
    await s.fire('turn.complete', { turnId: 'manual', reason: 'answer' })
    await s.listen('off')
  }
  s.seq++
  await s.tick()
  const step = s.fire('turn.step', { index: 0, turnId: 'main' }, engine, () => assert.fail('must not call model'))
  assert.equal((await step.next()).value.stopReason, 'end_turn')
  assert.ok((await s.fire('tool.call:REPL', { tool: 'REPL' })).deny)
  assert.ok((await s.read(5, 6)).deny)
  await s.complete()
  assert.equal(await s.check('send_message', { id }), 'ask')
  s.stopped()
})

test('drop disallowed streaming tools and arguments before other mods see a call', async () => {
  const s = await session()
  await s.listen(id)
  s.seq++
  await s.tick()
  const tools = ['Bash', 'Agent', prefix + 'send_message', 'mcp__other__email', 'REPL', prefix + 'get_conversation']
  const chunks = tools.flatMap((name, index) => [{ kind: 'tool', name, index }, { kind: 'input', index, json: '{}' }])
  const stream = turnId => Array.fromAsync(s.fire('turn.step', { turnId }, engine, async function* () { yield* chunks }))
  assert.deepEqual(await stream('main'), chunks.slice(-2))
  assert.deepEqual(await stream('other'), chunks)
  chunks.splice(-2, 2, { kind: 'stop', stopReason: 'tool_use' })
  const blocked = await stream('main')
  assert.deepEqual(blocked.map(c => c.kind), ['text', 'stop'])
  assert.equal(blocked.at(-1).stopReason, 'end_turn')
  await s.listen('off')
  assert.deepEqual(await stream('main'), [])
})

test('lost connection at final admission retries the same range without spending a wake', async () => {
  const s = await session()
  await s.listen(id)
  s.seq++
  s.beforePrompt = () => { s.wait = () => { throw Error('offline') } }
  await s.tick()
  assert.match(await s.listen(), /reconnecting.*30\/30/)
  s.beforePrompt = s.wait = null
  await s.tick(2000)
  assert.equal(s.prompts.length, 1)
  assert.equal(s.waits.at(-1).threads[0].after, 5)
})

test('a lost HTTP response backs off without advancing; replacing the grant stops recovery', async () => {
  const s = await session()
  await s.listen(id)
  s.wait = () => ({ isError: true, content: [{ text: 'Error POSTing to endpoint' }] })
  await s.tick()
  assert.match(await s.listen(), /reconnecting/)
  s.wait = null
  s.seq++
  await s.tick(2000)
  assert.equal(s.prompts.length, 1)
  assert.equal(s.waits[2].threads[0].after, 5)
  await s.read(5, 6)
  await s.complete()
  s.wait = () => { throw Error('offline') }
  await s.tick()
  s.connectionId = 'b'.repeat(64)
  await s.tick(2000)
  s.stopped()
  assert.match(await s.listen(), /Listening off/)
})

test('stale waits and confirmations cannot rearm after cancellation or reset', async () => {
  for (const cancel of [s => s.listen('off'), s => s.fire('session.load'), s => s.fire('session.end'),
    s => s.fire('classic.SessionStart', { source: 'clear' }), s => s.fire('caprail-reviewed', { args: 'reset', origin: { kind: 'composer' } })]) {
    const s = await session()
    await s.listen(id)
    s.wait = async () => {
      await cancel(s)
      return { structuredContent: { changed: [{ id, seq: 7 }] } }
    }
    await s.tick()
    s.stopped()
    assert.equal(s.prompts.length, 0)
  }
})

test('off invalidates confirmations and already queued prompts before admission', async () => {
  const s = await session()
  s.ask = async () => { await s.listen('off'); return 'Listen' }
  await s.listen(id)
  assert.equal(s.waits.length, 0)
  s.ask = null
  await s.listen(id)
  s.seq++
  s.beforePrompt = () => s.listen('off')
  await s.tick()
  assert.equal(s.prompts.length, 0)
  assert.match(await s.listen(), /off.*30\/30/)
  s.stopped()
})

test('an interrupted or incomplete read pauses without advancing or waking in a loop', async () => {
  const s = await session()
  await s.listen(id)
  s.seq++
  for (const reason of ['aborted', 'answer', 'error']) {
    await s.tick()
    assert.equal(s.waits.at(-1).threads[0].after, 5)
    if (reason !== 'answer') await s.read(5, 6)
    await s.complete(reason)
    s.stopped()
    assert.match(await s.listen(), /incomplete read/)
    await s.listen('retry')
  }
})

test('revoked, foreign and duplicate responses never produce a wake', async () => {
  for (const result of [{ isError: true, structuredContent: { error: 'forbidden' } },
    { structuredContent: { changed: [{ id: other, seq: 6 }] } },
    { structuredContent: { changed: [{ id, seq: 6 }, { id, seq: 6 }] } }]) {
    const s = await session()
    await s.listen(id)
    s.wait = () => result
    await s.tick()
    s.stopped()
    assert.equal(s.prompts.length, 0)
  }
})

test('30 wakes per rolling hour, even across off/on; other sessions have no selection or shared budget', async () => {
  const s = await session(), second = await session()
  await s.listen(id)
  for (let i = 0; i < 31; i++) {
    s.seq++
    await s.tick()
    if (i < 30) {
      await s.read(s.seq - 1, s.seq)
      await s.complete()
    }
  }
  assert.equal(s.prompts.length, 30)
  assert.match(await second.listen(), /off.*30\/30/)
  await s.listen('off')
  await s.listen(id)
  await s.tick()
  assert.match(await s.listen(), /paused.* 0\/30/)
  s.seq++
  await s.tick(3_600_001 - s.now)
  assert.equal(s.prompts.length, 31)
})
