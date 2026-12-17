import type { PendingToolUse, TranscriptEvent } from './wire-read.ts';

/** What closes an assistant's run of events: a tool's result, or something a user (or the harness's user channel) said. */
const closesRun = (event: TranscriptEvent): boolean =>
  event.kind === 'tool-result' || (event.kind === 'message' && event.role === 'user');

/** Whether an event that closes the run holding `index` sits before it in the window: the run's start is in view. */
function holdsTurnStart(events: readonly TranscriptEvent[], index: number): boolean {
  let start = index;
  while (start > 0 && !closesRun(events[start - 1] as TranscriptEvent)) start -= 1;
  return start > 0;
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
 * - the window PROVABLY holds the start of the current turn: before the first event of the assistant's own run that holds the
 *   call there is a tool result or a user message. A window that begins inside that run cannot say what came before it
 *   (an older shell call may be waiting just outside it), so it is none;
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
  if (!holdsTurnStart(events, events.lastIndexOf(newest))) return undefined;
  if (answered.has(call.id)) return undefined;
  if (open.some(other => other.name === call.name && other.id !== call.id)) return undefined;
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? { toolUseId: call.id, tool: call.name, input: { command } } : undefined;
}
