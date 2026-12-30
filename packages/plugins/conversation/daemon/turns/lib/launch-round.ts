/**
 * WHETHER A FERRET'S LAUNCH BECAME A ROUND, read off the newest events of its transcript. Pure.
 *
 * Ferrets records every launch (a start, a move, a revive) as working, whether or not a message goes in, and the first look at the
 * idle screen makes the ferret idle: often seconds before its first message. That is no round. One was there only when somebody or the
 * model wrote something from the launch to that look.
 */
interface WrittenEvent {
  readonly kind: 'message' | 'tool-call' | 'tool-result';
  readonly role: string;
  readonly text?: string;
  readonly timestamp?: string;
  readonly inputSource?: string;
}

/** What a tool writes in a person's place when it opens a conversation: its environment, the folder's instructions. */
const OPENING = /^\s*(?:<|# AGENTS\.md instructions for )/u;

export function wroteBetween(events: readonly WrittenEvent[], since: string, until: string): boolean {
  const [from, to] = [Date.parse(since), Date.parse(until)];
  return events.some(event => {
    const at = event.timestamp === undefined ? Number.NaN : Date.parse(event.timestamp);
    if (!(at >= from && at <= to)) return false;
    if (event.kind !== 'message' || event.role !== 'user') return true;
    return event.inputSource !== 'harness' && !OPENING.test(event.text ?? '');
  });
}
