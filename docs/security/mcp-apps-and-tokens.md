---
title: MCP Apps and the two token exceptions
summary: Someone else's code in your chat, and the two places a ferret is handed a renewed token.
---

# MCP Apps, and the two token exceptions

Both belong to the Ferretry harness ([ferretry-harness.md](../ferretry-harness.md)). The contracts are in
[grants.md](../grants.md), [secrets.md](../secrets.md) and [audit.md](../audit.md); this is the summary.

## MCP Apps: someone else's code, in your chat

An MCP server can answer a tool with a small web page (an "MCP App"). **That page is code written by whoever runs the MCP
server**, and it is drawn inside your chat.

- **Off for each server until you review and turn it on.** Settings › MCP › server › Screens shows a sealed preview and the full
  source. One yes pins the daemon-read page bytes and enables that server in the same write; its later switch turns it off and on. These writes use `fleet.configure`
  and its passkey gate. Off, only the tool's text stays. A changed page is refused by the daemon, with a review link; calls
  from an off or unpinned screen are refused too. The old machine-wide switch is gone.
- **Where it runs.** In a frame with no origin of its own (`sandbox="allow-scripts"` only), under a policy that denies every
  ordinary request, form, popup, download and permission. It holds no credential, session id or daemon address, and the page
  re-checks its bytes against their hash. An app that asks for network access is shown as text, never run. A declaration the
  host cannot read exactly (or more than 64 domains) counts as asking for network.
- **What it can ask.** Only to call a tool of **its own** MCP server, or read a `ui://` resource of it. Every call opens a
  consent sheet showing the tool and its arguments ("Allow once" is never remembered), and the agent asks the ferret's own
  permission layer for it too. The daemon checks the app belongs to
  that ferret, the agent checks the call is for the server that served the app and for a tool the server offers apps, and the
  answer is masked like any other output.
- **What it cannot do by itself.** Reach another server, another ferret's app, a file, a secret, or any route of the daemon.
- **Residuals, said plainly.**
  - The **consent sheet is a convenience of the page, not the gate.** Every app `tools/call` is also a `session/request_permission`
    from the agent, under that ferret's permission mode and recorded like any other tool's ask, so posting the route directly no longer skips
    the ferret's permission layer. What is left: a ferret on `allow-once` (free mode's default) allows it without a person
    looking, so on such a ferret any unlocked `fleet.use` device (including one paired with `fy pair --limited`) can still
    run an app-visible tool of its connected servers. See [grants.md](../grants.md#declared-gaps).
  - **A prompt-injected ferret can rewrite the agent's home** (it is writable by the model). That can make an app's calls
    refuse; it cannot send them to another server, add an app or change an app's HTML.
  - **A request that escapes the frame** (self-navigation, prerender, WebRTC) now has a third-party author. It can carry the
    viewing device's IP address, the time you looked, the tool input and the masked results the app was given. See
    `docs/mcp-apps-frame.md` (the frame pull request).
  - **A failed launch-binding write followed by a restart** can retain a stale identity only for page bytes already approved
    byte for byte. The warning, attempted invalidation, lifecycle cleanup and accepted combined-failure residual are in
    [the frame contract](../mcp-apps-frame.md#declared-gaps).

## Two places a ferret is handed a renewed token

"No route returns a secret value" ([secrets.md](../secrets.md)) has **exactly two exceptions**. Each is for a running ferret, about
itself, and about a token its own launch already holds:

1. **MCP renewal** — `POST /v1/ferrets/:ferretId/mcp/token`: the renewed sign-in token of an MCP server its launch already
   binds, so a ferret that outlives a twelve-hour token keeps working.
2. **ChatGPT sign-in renewal** — `POST /v1/ferrets/:ferretId/chatgpt/token` (once the ChatGPT sign-in is set up): the current
   ChatGPT access token, for the one variable `OPENAI_API_KEY`, so a running Ferretry-harness agent keeps working after the
   one-hour access token expires. It answers only a `ferretry-free` or `ferretry-strict` ferret whose runtime's login is a
   ChatGPT sign-in that binds `OPENAI_API_KEY` for that harness (what its launch would bind now, the same shape as MCP's).
   The daemon does the refreshing; **the refresh token never leaves the daemon**.

For both: only the ferret's own session credential is accepted (the owner, a device, the Warden and every other ferret are
refused), the route is `secrets.use`, the variable must be one this launch binds now, the answer is never cached, calls are
limited (30 per 60 seconds for ChatGPT), and the log records the ferret and the variable **name**, never the token
([audit.md](../audit.md)). The Vault has no general getter: the one reader is keyed to what the calling plugin itself wrote, and
only these two plugins may ask for it.

**What is left:** the agent holds the renewed token in memory and can read its own environment, so a ferret that is tricked
into printing it can leak the token. Both exceptions extend that existing boundary in time (a renewed token), not in kind.

Two more things about the ChatGPT sign-in itself: the browser that opens the sign-in address keeps OpenAI's `id_token_hint` in its
history (Ferretry writes it nowhere), and a daemon that dies after OpenAI rotated the refresh token but before it was sealed is
signed out and needs a new sign-in. A sign-in or sign-out is recorded as the **device that did it**, not as "this computer".
