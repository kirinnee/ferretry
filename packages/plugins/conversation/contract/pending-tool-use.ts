import type { PendingToolUse, TranscriptEvent } from './wire-read.ts';

/**
 * The harness's id of the REAL model message an event belongs to, when it names one. Only the model's own messages and calls
 * count: the Claude reader keeps a message id on records of other roles, and marks synthetic assistant text (`inputSource:
 * 'harness'`, written by the harness, never by the model) — none of those says where a model message starts or ends.
 */
const modelMessageIdOf = (event: TranscriptEvent): string | undefined =>
  event.kind === 'tool-result' ||
  event.role !== 'assistant' ||
  (event.kind === 'message' && event.inputSource === 'harness')
    ? undefined
    : event.messageId;

/**
 * Whether the window PROVABLY holds the start of the assistant message that made `call`.
 *
 * The first event of the message is not the window's first, and before it sits an
 * event of a DIFFERENT real model message (a call or text that names another message id), which is what ends an earlier
 * stretch of the transcript. Nothing else proves it: a user-role record, a synthetic or harness-written assistant text and any
 * other non-model record is no proof (a harness meta record or a queue echo is filed as one, and a real transcript holds a
 * dozen of them inside ONE assistant message), and neither is a result (it may answer an earlier call of this very message, the
 * window having been cut inside it). The message is found by the id its model events carry, never by walking back to the
 * nearest result or user record. A call that names no message, or is not the model's, cannot be placed, so it is not held.
 */
function holdsMessageStart(events: readonly TranscriptEvent[], call: TranscriptEvent): boolean {
  const id = modelMessageIdOf(call);
  if (id === undefined) return false;
  const first = events.findIndex(event => modelMessageIdOf(event) === id);
  if (first <= 0) return false;
  return events.slice(0, first).some(event => {
    const other = modelMessageIdOf(event);
    return other !== undefined && other !== id;
  });
}

/** The turn a Codex message or call belongs to (the reader carries it forward from the rollout's turn markers), when it names one. */
const turnOf = (event: TranscriptEvent): string | undefined =>
  event.kind === 'tool-result' ? undefined : event.turnId;

/**
 * Whether the window PROVABLY holds the start of the Codex turn that made `call`: the first record of that turn is not the
 * window's first, and a record of a DIFFERENT turn sits before it. A record that names no turn (before the window's first
 * marker, or after a turn's end) is no proof, and neither is a result. A turn longer than the window is simply refused.
 */
function holdsTurnStart(events: readonly TranscriptEvent[], call: TranscriptEvent): boolean {
  const id = turnOf(call);
  if (id === undefined) return false;
  const first = events.findIndex(event => turnOf(event) === id);
  if (first <= 0) return false;
  return events.slice(0, first).some(event => {
    const other = turnOf(event);
    return other !== undefined && other !== id;
  });
}

/**
 * Whether the turn of `call` is still the newest thing the transcript says: the turn was not completed or aborted after the
 * call or superseded by a later start/context boundary (`turnEnded`), and no message or call of another turn, or of none,
 * follows it (a later turn began). A later result is an answer to an earlier call and says nothing of the turn.
 */
function turnStillOpen(events: readonly TranscriptEvent[], newest: TranscriptEvent): boolean {
  if (newest.kind !== 'tool-call' || newest.turnEnded === true) return false;
  const after = events.slice(events.lastIndexOf(newest) + 1);
  return after.every(event => event.kind === 'tool-result' || turnOf(event) === newest.turnId);
}

/**
 * Whether the Codex process of THIS launch wrote `call`: its record starts at or after the byte position of the conversation
 * file where the launch began (measured before the process started, in the SAME file). A rollout cannot say which process
 * wrote a call (Codex can cold-resume with no boundary at all) and a clock cannot either (a moved conversation keeps another
 * machine's stamps), but everything a dead process or another machine wrote is before that position. No position, or a call
 * that names no place in its file, is no proof.
 */
function writtenSince(call: TranscriptEvent, since: number | undefined): boolean {
  return since !== undefined && call.kind === 'tool-call' && call.byteOffset !== undefined && call.byteOffset >= since;
}

/**
 * The command of a CODEX shell call, exactly as the pinned Codex prints it after `$ ` on its approval prompt. MEASURED (codex
 * 0.170.0, a fake model endpoint, a private tmux; fixtures `tests/fixtures/codex-approval`): the model's shell tool is
 * `exec_command`, its `cmd` string is the prompt's command verbatim (a multi-line command keeps its lines, a long one only
 * wraps at the pane's edge), and `workdir`, `login`, `shell`, `prefix_rule`, `justification` and `sandbox_permissions` change
 * nothing of it. The older `shell` / `shell_command` / `local_shell` forms are not offered by that Codex, so their prompt form is
 * unproved and they answer `undefined`.
 */
function codexCommand(call: { readonly name: string; readonly input: unknown }): string | undefined {
  if (call.name !== 'exec_command') return undefined;
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const cmd = (input as Readonly<Record<string, unknown>>).cmd;
  return typeof cmd === 'string' ? cmd : undefined;
}

/**
 * THE SHELL CALL A FERRET IS WAITING ON, read from the newest events of its own transcript (`ConversationApi.pendingToolUse`).
 *
 * It answers only when the picture is unambiguous, and `undefined` otherwise (the Warden then refuses, which is always safe):
 *
 * - the NEWEST tool call of the tail is the one (a call that is not the newest cannot be the prompt on screen);
 * - no result has come back for it yet (a call with a result is over, so no prompt is for it);
 * - no OTHER call of the same tool is still unanswered in the tail (two shell calls waiting: which one is asked about is
 *   not something a transcript can say);
 * - the window PROVABLY holds the start of the assistant message that made the call (`holdsMessageStart`): the first event
 *   carrying that message's id is not the window's first and an
 *   event of ANOTHER real model message sits before it. A user-role record (a harness meta record, a queue echo), a synthetic
 *   assistant text and a result never count. A window that begins inside the message cannot say what the message did before
 *   it (an older shell call of it may be waiting just outside), so it is none, and so is a call that names no message (a
 *   harness that does not say which message made it, Codex today). The transcript's first message is refused too: byte zero
 *   of a replaceable file is no independent proof of its logical start. A message longer than the window is therefore simply
 *   refused, however many results sit between its calls;
 * - its input is an object whose `command` is a string.
 *
 * - A CODEX call (it names its turn, `turnId`) is held to the same standard with the TURN in the place of the message:
 *   `holdsTurnStart`, and `turnStillOpen` (the turn was not completed or aborted after the call and no other turn follows),
 *   and its command is the `cmd` of `exec_command` (`codexCommand`). Pane (TUI) ferrets only: a protocol ferret's approval
 *   arrives with its exact command over the wire and is not read from here. And it must have been written by the LIVE process:
 *   `writtenSince` the launch (`options.since`, the byte position of the conversation file where the ferret's current launch
 *   began). The turn only groups calls; liveness comes from that position, since a rollout alone cannot tell a resumed
 *   process's call from a dead one's, and a clock cannot tell it from an imported one's.
 *
 * It returns the id, the tool and the command: nothing else of the call, and none of the conversation around it.
 */
export function pendingToolUseIn(
  events: readonly TranscriptEvent[],
  options: { readonly since?: number } = {},
): PendingToolUse | undefined {
  const answered = new Set<string>();
  for (const event of events) if (event.kind === 'tool-result') answered.add(event.result.callId);
  const open = events.flatMap(event =>
    event.kind === 'tool-call' && !answered.has(event.call.id) ? [event.call] : [],
  );
  const placeOf = new Map<string, number | undefined>();
  for (const event of events) if (event.kind === 'tool-call') placeOf.set(event.call.id, event.byteOffset);
  const newest = events.findLast(event => event.kind === 'tool-call');
  if (newest?.kind !== 'tool-call') return undefined;
  const call = newest.call;
  const codex = newest.turnId !== undefined;
  if (codex ? !holdsTurnStart(events, newest) || !turnStillOpen(events, newest) : !holdsMessageStart(events, newest))
    return undefined;
  if (answered.has(call.id)) return undefined;
  // A Codex call written BEFORE the launch's position is a dead process's (it cannot be waiting on a prompt any more), so it
  // does not compete with the live one; a call that names no place in its file cannot be told apart and still does.
  const competes = (other: (typeof open)[number]): boolean => {
    if (other.name !== call.name || other.id === call.id) return false;
    if (!codex || options.since === undefined) return true;
    const at = placeOf.get(other.id);
    return at === undefined || at >= options.since;
  };
  if (open.some(competes)) return undefined;
  if (codex) {
    if (!writtenSince(newest, options.since)) return undefined;
    const cmd = codexCommand(call);
    return cmd === undefined ? undefined : { toolUseId: call.id, tool: call.name, input: { command: cmd } };
  }
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? { toolUseId: call.id, tool: call.name, input: { command } } : undefined;
}
