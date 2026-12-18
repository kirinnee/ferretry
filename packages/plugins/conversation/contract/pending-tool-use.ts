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

/** What the caller proved about the window: it began at the very start of the transcript (nothing older exists). */
export interface PendingToolUseWindow {
  readonly completePrefix?: boolean;
}

/**
 * Whether the window PROVABLY holds the start of the assistant message that made `call`.
 *
 * Either the reader PROVED the window is the transcript's complete prefix (it began at the file's first byte and nothing was
 * cut from its newest end): then the first event of the message is its true start, wherever it sits, the transcript's first
 * message included. Or, with no such proof, the first event of the message is not the window's first, and before it sits an
 * event of a DIFFERENT real model message (a call or text that names another message id), which is what ends an earlier
 * stretch of the transcript. Nothing else proves it: a user-role record, a synthetic or harness-written assistant text and any
 * other non-model record is no proof (a harness meta record or a queue echo is filed as one, and a real transcript holds a
 * dozen of them inside ONE assistant message), and neither is a result (it may answer an earlier call of this very message, the
 * window having been cut inside it). The message is found by the id its model events carry, never by walking back to the
 * nearest result or user record. A call that names no message, or is not the model's, cannot be placed, so it is not held.
 */
function holdsMessageStart(
  events: readonly TranscriptEvent[],
  call: TranscriptEvent,
  window: PendingToolUseWindow,
): boolean {
  const id = modelMessageIdOf(call);
  if (id === undefined) return false;
  if (window.completePrefix === true) return true;
  const first = events.findIndex(event => modelMessageIdOf(event) === id);
  if (first <= 0) return false;
  return events.slice(0, first).some(event => {
    const other = modelMessageIdOf(event);
    return other !== undefined && other !== id;
  });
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
 * - the window PROVABLY holds the start of the assistant message that made the call (`holdsMessageStart`): the reader says the
 *   window is the transcript's complete prefix, or the first event carrying that message's id is not the window's first and an
 *   event of ANOTHER real model message sits before it. A user-role record (a harness meta record, a queue echo), a synthetic
 *   assistant text and a result never count. A window that begins inside the message cannot say what the message did before
 *   it (an older shell call of it may be waiting just outside), so it is none, and so is a call that names no message (a
 *   harness that does not say which message made it, Codex today). A message longer than the window is therefore simply
 *   refused, however many results sit between its calls;
 * - its input is an object whose `command` is a string.
 *
 * It returns the id, the tool and the command: nothing else of the call, and none of the conversation around it.
 */
export function pendingToolUseIn(
  events: readonly TranscriptEvent[],
  window: PendingToolUseWindow = {},
): PendingToolUse | undefined {
  const answered = new Set<string>();
  for (const event of events) if (event.kind === 'tool-result') answered.add(event.result.callId);
  const open = events.flatMap(event =>
    event.kind === 'tool-call' && !answered.has(event.call.id) ? [event.call] : [],
  );
  const newest = events.findLast(event => event.kind === 'tool-call');
  if (newest?.kind !== 'tool-call') return undefined;
  const call = newest.call;
  if (!holdsMessageStart(events, newest, window)) return undefined;
  if (answered.has(call.id)) return undefined;
  if (open.some(other => other.name === call.name && other.id !== call.id)) return undefined;
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? { toolUseId: call.id, tool: call.name, input: { command } } : undefined;
}
