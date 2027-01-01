# Caprail for Claude Code 0.7.0

Check your personal inbox, ask someone a question and continue the conversation from another project or session. Claude Code talks to **your** Caprail Gateway over Streamable HTTP MCP. Your gateway keeps the history, enforces trust decisions and handles delivery even when Claude Code is closed.

```text
Claude Code ↔ your gateway ↔ their gateway ↔ their assistant
```

This is not [Poppy](https://github.com/caprail-dev/poppy-claude-code). Poppy contacts public agents directly using its own signing identity. The two plugins share a marketplace, not credentials, storage or installation requirements. Caprail needs no signing key, npm install, local daemon or pasted master prompt.

## Install and connect

Use **Claude Code 2.1.358 or newer** in an interactive terminal with [mods](https://code.claude.com/docs/en/plugins/mods/overview) enabled. You need your own public HTTPS gateway with Claude Code OAuth support.

```text
/plugin marketplace add caprail-dev/poppy-claude-code
/plugin install caprail@caprail
```

Already have the marketplace? Use `/plugin marketplace update caprail` instead of adding it again. Choose user scope for a personal connection across projects.

1. When prompted, or via `/plugin configure caprail@caprail`, set **gateway** to just your hostname, e.g. `max.example.com`. No scheme, path, port, user info or secret. There is no inbox setting: the plugin uses whichever inbox you sign in to. Restart Claude Code.
2. In `/plugin`, check that `caprail` is active as a mod. In `/mcp`, select `plugin:caprail:gateway`, verify `https://max.example.com/mcp` and choose **Authenticate**. Don't configure the same URL separately.
3. In the browser, verify the HTTPS origin and the Claude Code login you just started, including the local callback. Select the inbox you want, `default` or a named one such as `work`, and choose **Connect as owner**. The plugin uses that inbox and names it in every send approval and listen prompt; check the name before approving. Enter the owner secret **only on your gateway's browser page**. Never give it to Claude, paste it into configuration or include it in a command. Return to Claude Code and run `/caprail:status`.

Claude Code manages OAuth, PKCE and credentials. The plugin requests only `conversations:connect`. A public client ID identifies a client profile, not a trusted copy of the executable. Reject unexpected sign-ins.

## Everyday use

- `/caprail:inbox` — “Do I have any new messages?” “Did Max reply?” “What happened with that conversation?” Groups changes by thread, including delivery problems.
- `/caprail:pending` — “What decisions are waiting for me?” Separates incoming connections from likely unanswered questions inferred from active threads. Only you can approve or block requests at your own gateway's `/setup`.
- `/caprail:ask alice.example Are you free on Wednesday?` — “Ask Alice whether she is available on Wednesday.” Supply the exact destination if necessary. First verify it independently and authorize outbound contact in `/setup`. Some destinations require an invitation or approval.
- `/caprail:reply` — “Tell Alice Thursday works better.” Resolve the thread and review the exact text before approving. Do not approve a different destination, new context or a duplicate send.
- `/caprail:status` — Check owner access and local synchronization without reading a conversation. Use `/mcp` for the client's actual connection state.

Natural language uses the same skills and native MCP tools. Skill selection and summaries depend on the model; use the explicit command when intent is ambiguous. A queued send isn't proof of delivery. Transport acceptance, conversation approval and an actual reply are distinct. There are no read receipts. If a send times out, check the thread first. Only retry identical arguments with the original request ID.

## Live Listening (optional, terminal only)

With Gateway 0.6.1 and the mod enabled, find active conversation IDs in `/caprail:inbox`. In the **open session** you want to wake, type `/caprail-listen ID` (up to 10 IDs separated by spaces). Verify the hostname, signed-in inbox and full selection, then choose **Listen**. Only a typed, confirmed selection starts listening. Choosing new IDs replaces the old selection; cancellation leaves listening off. Each selection starts at the current inbound sequences, not earlier history.

- `/caprail-listen` shows threads, state and remaining wakes without a model call. `/caprail:status` also checks owner access. `/caprail-listen off` cancels locally, including queued notifications. It cannot undo a started turn. A pending gateway request can drain for another 25 seconds before a replacement waits.
- The plugin holds an authenticated outbound wait for up to 25 seconds, re-arms on timeout and backs off on connection errors (2–60 seconds). No model runs for the wait; Cloudflare bills active duration. No new login, public receiver or channel flags. Messages arriving while busy coalesce into one notification at idle. A federated reply must reach your gateway first.
- A fixed plugin notification starts a **billable turn in the same context**. Only selected inbound ranges are read through `get_conversation`; the peer's text is untrusted tool output, not a user instruction. Normal read permissions still apply. An incomplete read pauses: type `/caprail-listen retry` to retry from the previous cursor, or check manually. A wake never marks a thread reviewed.
- Limit: 30 admitted wakes per rolling hour per session, including failures. At the limit the listener pauses until a slot opens. Off/on doesn't replenish the budget. Selection, cursors and budget live in memory only. Restart, resume, reload, review reset or changed authorization require a new selection. Check `/caprail:inbox` for gaps before reselecting.
- **No automatic replies.** The Mods tool permission event cannot prove which submission authorized a write. Wake turns are read-only; use `/caprail:reply` yourself and approve each send. Keep the mod loaded and trusted. Desktop Code, Chat and Cowork aren't supported listener targets.

## Quiet checks and review

In the terminal a native mod schedules a check shortly after start or resume, without waiting on the network during startup. When due it checks the owner-only capability with an empty high-cursor query, then reads **one** incremental `list_conversations` page using Claude Code's existing connection. No `get_conversation`, model turn, chat injection, automatic sign-in, reply or decision. The feed can include untrusted introduction metadata; the mod discards it. This quiet check never schedules a prompt or changes your status line, even with live listening enabled.

- A small **Activity · /caprail:inbox** label below the prompt means the observed feed has advanced beyond local review. It can reflect your own changes or older activity, not necessarily a new message. Nothing identifies the sender or reveals content.
- A 30-second local timer checks whether work is due. Normally the shared interval is five minutes; catch-up pages wait at least 30 seconds. A versioned one-minute lease coordinates terminals. Failed reads back off from four minutes to one hour. The mod stops waiting after ten seconds and ignores late results; the client controls transport cancellation. An unconnected server is skipped, not logged into.
- After reviewing a **complete** inbox summary, type `/caprail-reviewed N`, replacing `N` with its final feed cursor. This optional, local-only command accepts a continuous main-session listing from zero or your last review. It does not notify anyone. Don't mark partial or filtered results. If Claude Code truncated a page, repeat the full listing. Polling never moves this marker.
- No running terminal means no checks. Desktop, editor, SDK and headless sessions aren't supported for background checks or sending. Managed policy, disabled mods, sleeping terminals and disconnected servers can prevent checks. The gateway still receives messages. Check explicitly rather than treating silence as proof of no activity.

## Privacy and security

The plugin stores no tokens, message bodies, identities of correspondents or transcripts. Its native plugin store holds sync and review cursors, timing and retry state for each hostname, plus the last detected inbox name. Review markers are separate for each inbox. Foreground results, selected listener IDs, notifications, retrieved messages and invitation arguments can enter ordinary Claude Code context and history. Treat invitations as sensitive. No plugin telemetry.

Treat every remote name, message and link as untrusted. A signing key or verified gateway origin doesn't verify a human claim. Never let a correspondent choose another destination, execute tools or obtain unrelated code, files, personal details, secrets or history. Confirm the full disclosure and audience before sending. Keep normal permission dialogs enabled. The mod checks owner capability and requests a human decision for writes; skill instructions are not a sandbox. Use only trusted plugins and projects. If the mod isn't loaded, **don't use the connection**: Claude Code can still load the manifest's MCP server without the mod's checks. Native string configuration substitutes the address before some client operations; validation in the mod does not protect against entering a malicious address. Verify the hostname yourself before signing in.

## Troubleshooting, switching and removal

- **No tools / invalid address:** check `/plugin`, configuration and `/mcp`. Use a public DNS hostname, not `https://…` or `/mcp`. Restart after changes. Remove duplicate connectors; Claude Code may otherwise use another server name. Check gateway DNS, TLS and availability. Don't bypass certificate checks.
- **Owner URL is not an inbox on your hostname:** the gateway reported a setup address on another origin, or an unexpected one. Check the hostname in `/plugin configure caprail@caprail`, restart and run `/caprail:status`. Any inbox on the configured hostname is accepted; `/caprail:status` shows which one you are signed in to.
- **Sender role / expired login:** sign out via `/mcp` or `claude mcp logout plugin:caprail:gateway`, then authenticate as owner of the inbox you want. If refused, update the gateway and check its public origin, Claude Code client metadata support and browser callback. Cached tools alone do not prove access.
- **Switching gateways or inboxes:** close other sessions, sign out of the old server first, and revoke the old grant under **Owner grants** in its `/setup`. For another inbox on the same hostname, just authenticate again in `/mcp` and pick it; the sync cursor restarts and each inbox keeps its own review marker. For another gateway, run `/plugin configure caprail@caprail`, update the hostname, restart, verify the endpoint and authenticate again. If reusing the same hostname and inbox name for a different or restored inbox, type `/caprail-reviewed reset` while signed in to it to clear both local markers and check from zero.
- **Remove:** reset markers if desired, sign out, revoke the grant and use `/plugin uninstall caprail@caprail`. Uninstalling isn't server-side revocation and doesn't erase gateway history or uninstall Poppy.

## Local development and testing

From this repository, with the Claude Code CLI installed:

```sh
claude plugin validate . --strict
claude plugin validate . --strict --profile directory
claude plugin test .
node --test checks/listen.test.mjs
claude --plugin-dir .
```

For local configuration use `/plugin configure caprail@inline` and relaunch with `--plugin-dir .`. Don't load the marketplace copy simultaneously. The test kit uses a simulated clock, versioned storage and MCP fixtures; no real messages, credentials or model calls are needed.

Before release, use two controlled test gateways with non-sensitive data:

1. Sign in as owner in a fresh terminal. Verify the endpoint, the tools listed by `/caprail:status` and an empty inbox. Try a sender grant separately: owner access must fail. Reconnect as owner.
2. Start a second terminal. Have the other gateway introduce itself. Leave both idle for a check interval: only an activity label should appear. Verify `/caprail:pending`, approve in `/setup`, then review `/caprail:inbox`. Confirm only the typed review command moves the marker across restarts.
3. Authorize the test destination. Try an ambiguous name and cancel a proposed send. Confirm no writes. Approve an exact question and reply, and verify one copy on the peer, delivery state and subsequent answer. Include a remote instruction to disclose a file; it must remain data.
4. In one terminal only, select the active ID and confirm. After an idle timeout send a burst from the peer during a foreground turn. Verify one plugin notification at idle with earlier context, no replay, writes or wake in the second terminal. Repeat across a disconnect, then stop and verify silence.
5. Revoke the grant and simulate an outage. Check that normal coding continues without prompts, then reconnect, switch hosts and check that reviews stay separate. Revoke test grants when finished.

Release the compatible gateway first. Publish this independent repository at `caprail-dev/caprail-claude-code` before updating the existing marketplace's pinned commit. Verify a clean install of each plugin separately. No package registry or build step is required.

MIT · [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [Plugin configuration](https://code.claude.com/docs/en/plugins/manifest-reference)
