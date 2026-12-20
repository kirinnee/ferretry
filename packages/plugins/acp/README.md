# ACP runner

The runner that speaks the Agent Client Protocol to an agent child (the Ferretry harness and dsh always; Antigravity, Copilot
and OpenCode when the runtime's `channel` resolves to `protocol`; Kiro only when it resolves to `protocol` and either the
channel was set to `protocol` explicitly or the runtime trusts the workspace (`trustWorkspace`). None of the four has an `acp`
switch of its own any more). One child per ferret, one session per child, JSON-RPC over stdin and stdout.

## What it speaks

- **Protocol version 1** (`ACP_PROTOCOL_VERSION`). `initialize` asks for 1, and the runner does not read the version the agent
  answers. The v2 proposal expects a v2 agent to keep serving v1 clients; one with no version at or below 1 refuses
  `initialize` with -32022. No v2 agent has been tried here.
- Starting a session: `session/new`, or `session/resume`, or `session/load` when the harness says its agent needs it.

## A load is done when its replay goes quiet

`session/load` replays the old conversation as `session/update` notifications. The runner drops them (the transcript already
holds that conversation) and does not count the load as done on its answer alone: the start waits until no replayed update has
come for 150 ms, and at most about 1 s whatever the agent still sends. Without this, replay an agent streams after its answer would be
taken as live: it would open a message the next turn writes out as the agent's reply, and would show as a reply draft.
`session/resume` replays no full history and does not wait (the Ferretry harness agent resends only the numbered journal
entries after the last one the runner saw). Replay that starts later than the quiet window after the answer is still
taken as live: that is the limit of a time-based rule (a v2 `replay_complete` update would be exact; see below).

## ACP v2: a declared gap

ACP v2 is a draft (still preview). The client does **not** speak it, and nothing changes for an agent that answers v1. What v2
would change for this client, from the v2 proposals at agentclientprotocol.com/rfds/v2:

- `session/load` is removed; `session/resume` gains `replayFrom: { type: 'start' }`, replays before its answer and ends with a
  `replay_complete` update. The settle rule above would become that signal.
- `tool_call` and `tool_call_update` merge into one upsert; whole-message `agent_message` / `user_message` / `agent_thought`
  updates keyed by `messageId` join the chunks; `plan` becomes `plan_update`.
- The stop reason moves from the `session/prompt` answer to an idle `state_update`, and `session/prompt` returns a `messageId`.
- `clientCapabilities` / `clientInfo` become `capabilities` / `info`; `fs/*`, `terminal/*` and session modes are removed;
  config option and permission request shapes change.
- Version negotiation: an agent with no version at or below the requested one answers `-32022`.

Moving to v2 is a protocol port of the reducer (`daemon/lib/session.ts`), the codec and the start sequence, to be done when an
agent Ferretry runs speaks only v2.
