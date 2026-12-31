const server = 'plugin:caprail:gateway'
const prefix = 'mcp__plugin_caprail_gateway__'
const configure = 'Use /plugin configure caprail@caprail with only your own hostname (max.example.com), then restart.'
const reconnect = 'Check /mcp → plugin:caprail:gateway and reconnect as the default inbox owner. Check gateway availability and remove duplicate entries.'
const minute = 60_000

function validHost(host) {
  return typeof host === 'string' && host.length <= 253 && /\.[a-z][a-z0-9-]*$/i.test(host) &&
    !/\.(localhost|local|localdomain|internal|intranet|lan|home|corp|private|invalid|arpa|onion|alt)$/i.test(host) &&
    !/(^|\.)(metadata|instance-data|localhost)(\.|$)/i.test(host) &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

function data(result) {
  if (result.isError) throw Error()
  return result.structuredContent ?? JSON.parse(result.content[0].text)
}

function cursor(page, after) {
  if (!Array.isArray(page.conversations) || typeof page.hasMore !== 'boolean' ||
      !Number.isSafeInteger(page.cursor) || page.cursor < after ||
      (page.conversations.length ? page.cursor === after : page.cursor !== after || page.hasMore)) throw Error()
  return page.cursor
}

// Native MCP owns cancellation. Stop waiting locally; never commit a late result.
async function bounded($, read) {
  let timer, expired = false
  const deadline = new Promise((_, reject) => {
    timer = $.clock.after(10_000, () => { expired = true; reject(Error()) })
  })
  try { return await Promise.race([read(() => { if (expired) throw Error() }), deadline]) }
  finally { timer.cancel() }
}

async function connected($) {
  const connection = await $.mcp.connect('gateway')
  return connection.isConnected && connection.server === server
}

async function owner($, host) {
  // Owner-only capability. The high cursor avoids fetching introductions.
  const probe = data(await $.mcp.call(server, 'get_pending_requests', { after: Number.MAX_SAFE_INTEGER }))
  if (probe.setupUrl !== `https://${host}/setup` || !Array.isArray(probe.requests)) throw Error()
}

async function poll($, host, key, reviewedKey) {
  try {
    const now = await $.clock.now()
    const held = await $.store.get(key, { isVersioned: true })
    const state = held.value ?? { cursor: 0, failures: 0 }
    const reviewed = await $.store.get(reviewedKey) ?? 0
    if (state.next > now && state.next <= now + 60 * minute) {
      $.ui.status(state.cursor > reviewed ? 'Activity · /caprail:inbox' : undefined)
      return
    }
    // A server still joining or waiting on OAuth shouldn't delay another terminal.
    if (!await connected($)) return
    // A shared lease covers competing terminals and expires if this one exits.
    const lease = await $.store.set(key, { ...state, next: now + minute }, { ifVersion: held.version })
    if (!lease.isSet) return
    let update
    try {
      const page = await bounded($, async check => {
        await owner($, host)
        check()
        return data(await $.mcp.call(server, 'list_conversations', { after: state.cursor }))
      })
      update = { cursor: cursor(page, state.cursor), checked: now, failures: 0,
        next: now + (page.hasMore ? 30_000 : 5 * minute) }
    } catch {
      const failures = Math.min(5, state.failures + 1)
      update = { ...state, failures, next: now + Math.min(60, 2 ** failures * 2) * minute }
    }
    const saved = await $.store.set(key, update, { ifVersion: lease.version })
    if (saved.isSet) $.ui.status(update.cursor > reviewed ? 'Activity · /caprail:inbox' : undefined)
  } catch { /* Storage or MCP unavailable: leave any lease to expire. */ }
}

export function register(on, options) {
  const host = validHost(options.gateway) ? options.gateway.toLowerCase() : null
  const key = `owner:${host}`
  const reviewedKey = `reviewed:${key}`
  let interactive = false
  let listing
  let generation = 0

  on('mcp.connect', { server: 'plugin:caprail:gateway' }, ($, e, next) => host ? next(e) : { deny: configure })
    .catch(() => ({ deny: configure }))
  on('session.start', async ($, e, next) => {
    interactive = e.isInteractive
    if (interactive && host) {
      $.clock.after(3000, () => poll($, host, key, reviewedKey))
      $.clock.every(30_000, () => poll($, host, key, reviewedKey))
      await $.command.register({ name: 'caprail-reviewed', argumentHint: '<cursor|reset>',
        description: 'Mark the Caprail inbox through a cursor you reviewed in this session' })
    }
    return next(e)
  })
  on('session.load', ($, e, next) => {
    generation++
    listing = undefined
    return next(e)
  })
  on('classic.SessionStart', ($, e, next) => {
    if (interactive && host && e.source === 'resume') $.clock.after(3000, () => poll($, host, key, reviewedKey))
    return next(e)
  })

  on('tool.check', { tool: /^mcp__plugin_caprail_gateway__/ }, async ($, e, next) => {
    if (!host) return { decision: 'deny', reason: configure }
    const rule = await next(e)
    if (rule.decision === 'deny') return rule
    try {
      await bounded($, async check => {
        if (!await connected($)) throw Error()
        check()
        await owner($, host)
      })
    } catch { return { decision: 'deny', reason: reconnect } }
    const tool = e.tool.slice(prefix.length)
    if (['get_pending_requests', 'list_conversations', 'get_conversation'].includes(tool)) return rule
    if (!['start_conversation', 'send_message', 'close_conversation'].includes(tool)) {
      return { decision: 'deny', reason: 'Unsupported Caprail tool.' }
    }
    if (tool === 'start_conversation' && !validHost(/^https:\/\/(.+)$/.exec(e.input.gateway)?.[1])) {
      return { decision: 'deny', reason: 'Confirm the exact destination HTTPS origin first.' }
    }
    // For a direct hook or plugin call, 'ask' can run without a dialog.
    if (!interactive || e.agentId || !e.tool_use_id || e.approver !== 'person' ||
        next.origin.plugin !== 'engine' || next.origin.tier !== 'core') {
      return { decision: 'deny', reason: 'Caprail writes require your approval in the main interactive session.' }
    }
    return { decision: 'ask', reason: 'Confirm the Caprail destination and exact disclosure or irreversible action.' }
  }).catch(() => ({ decision: 'deny', reason: reconnect }))

  // Only a contiguous foreground listing can offer a review marker, never a timer.
  on('tool.call', { tool: 'mcp__plugin_caprail_gateway__list_conversations' }, async ($, e, next) => {
    const start = generation
    const result = await next(e)
    if (host && !e.agentId && next.origin.plugin === 'engine' && next.origin.tier === 'core' &&
        typeof result.text === 'string' && !result.isError && !result.deny) {
      try {
        const after = e.after ?? 0
        if (after === 0 || after === listing?.cursor || after === await $.store.get(reviewedKey)) {
          const page = JSON.parse(result.text)
          if (start === generation) listing = { cursor: cursor(page, after), complete: !page.hasMore }
        }
      } catch { /* Truncated or non-JSON tool result: don't infer a cursor. */ }
    }
    return result
  })

  on('command.run', { command: 'caprail-reviewed' }, async ($, e) => {
    const show = text => ({ text, isTextDisplayOnly: true })
    if (!host || !interactive || e.origin.kind !== 'composer') return show('Enter the command yourself in the terminal.')
    if (e.args.trim() === 'reset') {
      generation++
      listing = undefined
      await $.store.delete(reviewedKey)
      await $.store.delete(key)
      $.ui.status(undefined)
      return show(`Reset local review and sync markers for ${host}. No gateway data changed.`)
    }
    if (!listing?.complete || !listing.cursor || e.args.trim() !== String(listing.cursor)) {
      return show('Run /caprail:inbox and enter its review cursor yourself.')
    }
    const through = listing.cursor
    const old = await $.store.get(reviewedKey, { isVersioned: true })
    if (through > (old.value ?? 0) && !(await $.store.set(reviewedKey, through, { ifVersion: old.version })).isSet) {
      return show('Another session updated the marker; check /caprail:inbox again.')
    }
    if ((await $.store.get(key))?.cursor <= through) $.ui.status(undefined)
    return show(`Reviewed through ${through} on ${host}. No read receipt sent.`)
  })

  on('skill.prompt', { skill: /^(caprail:)?(inbox|status)$/ }, async ($, e, next) => {
    const result = await next(e)
    if (e.pluginName !== 'caprail') return result
    if (!host) return { text: configure }
    const reviewed = await $.store.get(reviewedKey) ?? 0
    const sync = await $.store.get(key)
    const info = e.skill.endsWith('status')
      ? `Configured hostname: ${host}. Last successful local check (Unix ms): ${sync?.checked ?? 'none'}; consecutive failures (capped at 5): ${sync?.failures ?? 0}; sync cursor: ${sync?.cursor ?? 0}.`
      : 'Offer /caprail-reviewed N with the final numeric feed cursor only after a complete summary. Only the user may enter it.'
    return { text: `${result.text}\nLocal owner review cursor: ${reviewed}. ${info}` }
  })
}
