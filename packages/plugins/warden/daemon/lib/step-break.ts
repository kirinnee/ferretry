/**
 * WHETHER A WORKING FERRET STANDS BETWEEN TWO STEPS, read off the newest events of its own transcript. Pure.
 *
 * A step is a tool call and its answer. Between two of them the model thinks: nothing the ferret started for this turn runs, and
 * everything it was told so far is written down, so its conversation can go on elsewhere with no step done twice. The break is
 * therefore: the newest event is a tool's answer (or the message that began the turn), and no call in the tail waits for its own.
 *
 * Words of the ferret's own as the newest event are NOT a break: they come right before its next call or the end of its turn. A tail
 * that is empty, or whose window does not even hold one event that decides it, is no break either.
 */
export interface StepEvent {
  readonly kind: 'message' | 'tool-call' | 'tool-result';
  readonly role?: string;
  readonly call?: { readonly id: string };
  readonly result?: { readonly callId: string };
  /** Codex: a later turn superseded this call, so nothing will ever answer it. */
  readonly turnEnded?: boolean;
}

export function betweenSteps(events: readonly StepEvent[]): boolean {
  const newest = events.at(-1);
  if (newest === undefined || newest.kind === 'tool-call') return false;
  if (newest.kind === 'message' && newest.role !== 'user') return false;
  const answered = new Set(events.flatMap(event => (event.result === undefined ? [] : [event.result.callId])));
  return events.every(event => event.call === undefined || event.turnEnded === true || answered.has(event.call.id));
}
