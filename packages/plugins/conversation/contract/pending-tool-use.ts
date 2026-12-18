import type { PendingToolUse, TranscriptEvent } from './wire-read.ts';

/** The harness's id of the assistant message an event belongs to, when it names one (only messages and calls do). */
const messageIdOf = (event: TranscriptEvent): string | undefined =>
  event.kind === 'tool-result' ? undefined : event.messageId;

/**
 * Whether the window PROVABLY holds the start of the assistant message that made `call`: its first event in the window is not the
 * window's first, and before it sits an event of a DIFFERENT assistant message (a call or text that names another message id),
 * which is what ends an earlier stretch of the transcript. Nothing else proves it: a user-role record is no proof (a harness
 * meta record or a queue echo is filed as one, and a real transcript holds a dozen of them inside ONE assistant message), and
 * neither is a result (it may answer an earlier call of this very message, the window having been cut inside it; one whose call
 * is in the window follows a call that is itself an event of a message, so it adds nothing). The message is found by the id its
 * events carry, never by walking back to the nearest result or user record. A call that names no message cannot be placed, so it
 * is not held.
 */
function holdsMessageStart(events: readonly TranscriptEvent[], call: TranscriptEvent): boolean {
  const id = messageIdOf(call);
  if (id === undefined) return false;
  const first = events.findIndex(event => messageIdOf(event) === id);
  if (first <= 0) return false;
  return events.slice(0, first).some(event => {
    const other = messageIdOf(event);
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
 * - the window PROVABLY holds the start of the assistant message that made the call: the first event carrying that message's id
 *   is not the window's first, and an event of ANOTHER assistant message (a call or text with a different message id) sits before
 *   it.
 *   A user-role record (a harness meta record, a queue echo) never counts: a real message holds many of them inside it. A window that begins inside that message
 *   cannot say what the message did before it (an older shell call of it may be waiting just outside), so it is none, and so is a
 *   call that names no message (a harness that does not say which message made it, Codex today). A message longer than the
 *   window is therefore simply refused, however many results sit between its calls;
 * - its input is an object whose `command` is a string.
 *
 * It returns the id, the tool and the command: nothing else of the call, and none of the conversation around it.
 */
export function pendingToolUseIn(events: readonly TranscriptEvent[]): PendingToolUse | undefined {
  const answered = new Set<string>();
  for (const event of events) if (event.kind === 'tool-result') answered.add(event.result.callId);
  const open = events.flatMap(event =>
    event.kind === 'tool-call' && !answered.has(event.call.id) ? [event.call] : [],
  );
  const newest = events.findLast(event => event.kind === 'tool-call');
  if (newest?.kind !== 'tool-call') return undefined;
  const call = newest.call;
  if (!holdsMessageStart(events, newest)) return undefined;
  if (answered.has(call.id)) return undefined;
  if (open.some(other => other.name === call.name && other.id !== call.id)) return undefined;
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? { toolUseId: call.id, tool: call.name, input: { command } } : undefined;
}
