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
  readonly text?: string;
  /** When it was written, in ISO form. */
  readonly timestamp?: string;
  /** The turn it belongs to: a tool that marks the turns in its transcript (Codex) names it, Claude does not. */
  readonly turnId?: string;
  /** `harness`: the tool wrote it itself, not the model and not a person. */
  readonly inputSource?: string;
  readonly call?: { readonly id: string; readonly name?: string; readonly input?: unknown };
  readonly result?: { readonly callId: string };
  /** Codex: a later turn superseded this call, so nothing will ever answer it. */
  readonly turnEnded?: boolean;
}

export function betweenSteps(events: readonly StepEvent[]): boolean {
  const newest = events.at(-1);
  if (newest === undefined || newest.kind === 'tool-call') return false;
  if (newest.kind === 'message' && newest.role !== 'user') return false;
  return openCalls(events).length === 0;
}

/** The line Claude writes in place of an answer when the login is full. Its other lines of its own ("No response requested.") cut nothing. */
const LIMIT_LINE =
  /^\s*(?:You(?:'|’)ve hit your\b.*\blimit\b|You(?:'|’)re out of extra usage|Claude (?:AI )?usage limit)/iu;
/** What the tool writes in a person's place and nobody has to answer; Codex marks a turn its owner stopped so (`<turn_aborted>`). */
const NO_QUESTION = /^\s*</u;

/**
 * Whether the last turn of a ferret AT REST was cut just now and not finished. Either the tool's own line about a full login stands where
 * the answer would, or nobody answered the last message of a transcript that marks its turns: Codex writes no line about the limit among
 * its messages, and says in words when a person stopped a turn. Claude always writes the line, so its unanswered message proves nothing.
 * Only what was written from `sinceMs` on counts: an old cut is one nobody went on with, and nobody asks for now. Notes the tool wrote
 * after it hide nothing. Whatever is not surely seen, or carries no time, is a turn that is over.
 */
export function cutAtRest(events: readonly StepEvent[], sinceMs: number): boolean {
  const newest = events.findLast(
    event => !(event.kind === 'message' && event.role === 'user' && event.inputSource === 'harness'),
  );
  if (newest?.kind !== 'message' || newest.text === undefined) return false;
  if (newest.timestamp === undefined || !(Date.parse(newest.timestamp) >= sinceMs)) return false;
  if (newest.role === 'assistant') return newest.inputSource === 'harness' && LIMIT_LINE.test(newest.text);
  return newest.role === 'user' && newest.turnId !== undefined && !NO_QUESTION.test(newest.text);
}

/** The calls nothing has answered, but for those whose turn is over. */
function openCalls(events: readonly StepEvent[]): readonly NonNullable<StepEvent['call']>[] {
  const answered = new Set(events.flatMap(event => (event.result === undefined ? [] : [event.result.callId])));
  return events.flatMap(({ call, turnEnded }) =>
    call === undefined || turnEnded === true || answered.has(call.id) ? [] : [call],
  );
}

/** How much of a call is named: enough to know it again. */
const CALL_WORDS = 160;

/** One call as it may be told and kept: masked before it is cut (a call can carry a key), the tool alone when it cannot be masked. */
async function namedCall(
  call: NonNullable<StepEvent['call']>,
  mask: (text: string) => Promise<string>,
): Promise<string> {
  const tool = call.name ?? 'a tool';
  try {
    return (await mask(`${tool} ${JSON.stringify(call.input ?? {})}`)).slice(0, CALL_WORDS);
  } catch {
    return tool;
  }
}

/**
 * What a moved ferret is told of a step that began after the last look and went with its pane: the break and the end of the pane are two
 * moments, so a call can fall between them, done, half done or not at all. `undefined`: every call is answered. Unread (`events` absent):
 * said too, never silent. These words stand in the ferret's history and the journal afterwards.
 */
export async function cutCallWords(
  events: readonly StepEvent[] | undefined,
  mask: (text: string) => Promise<string>,
): Promise<string | undefined> {
  if (events === undefined)
    return 'One thing could not be checked: whether a call you had just begun was cut by the move. If your conversation ends in a call without an answer, look whether it was done before you make it again.';
  const open = await Promise.all(openCalls(events).map(async call => await namedCall(call, mask)));
  if (open.length === 0) return undefined;
  return `One thing may have been lost after all: ${open.length === 1 ? 'this call began' : 'these calls began'} just as you were moved and may have been cut, done or half done: ${open.join('; ')}. Look whether it was done before you make it again.`;
}
