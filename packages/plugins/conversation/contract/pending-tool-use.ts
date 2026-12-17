import type { PendingToolUse, TranscriptEvent } from './wire-read.ts';

/**
 * THE SHELL CALL A FERRET IS WAITING ON, read from the newest events of its own transcript (`ConversationApi.pendingToolUse`).
 *
 * It answers only when the picture is unambiguous, and `undefined` otherwise (the Warden then refuses, which is always safe):
 *
 * - the NEWEST tool call of the tail is the one (a call that is not the newest cannot be the prompt on screen);
 * - no result has come back for it yet (a call with a result is over, so no prompt is for it);
 * - no OTHER call of the same tool is still unanswered in the tail (two shell calls waiting: which one is asked about is
 *   not something a transcript can say);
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
  if (answered.has(call.id)) return undefined;
  if (open.some(other => other.name === call.name && other.id !== call.id)) return undefined;
  const input = call.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? { toolUseId: call.id, tool: call.name, input: { command } } : undefined;
}
