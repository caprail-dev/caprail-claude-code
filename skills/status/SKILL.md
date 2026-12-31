---
description: Check my configured Caprail gateway, owner sign-in, synchronization and connection problems, without fetching messages.
---

Require the validated hostname supplied below. If absent, don't connect. Check that mods are enabled and use `/plugin configure caprail@caprail` with just `max.example.com` (no scheme, port, path or credentials), then restart.

Show the expected HTTPS `/mcp` endpoint. Discover only `mcp__plugin_caprail_gateway__` tools, including deferred ones. Expect `list_conversations`, `get_conversation`, `get_pending_requests`, `start_conversation` (requires `gateway`), `send_message`, `close_conversation`. Test owner access with `get_pending_requests({after: 9007199254740991})` only. Require success and matching `setupUrl` at this origin's `/setup`. Do not display returned content, errors verbatim, credentials, links from messages or invitations. Never inspect files, logs, environment or token storage. No writes or other tools.

Report live owner access only on success. If unavailable, check `/mcp` → `plugin:caprail:gateway`, remove duplicate connectors, verify DNS/TLS and gateway version. Missing owner tools can indicate sender mode: sign out and reconnect as **owner** of the **default** inbox (not a named agent) in the browser, never in chat. Don't infer a particular failure from cached discovery. Report local check time, failures and review vs sync markers only if supplied, otherwise unknown. A poll is neither review nor proof of remote delivery. Do not show incoming questions here.
