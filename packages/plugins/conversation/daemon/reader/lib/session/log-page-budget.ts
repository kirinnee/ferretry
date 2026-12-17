/**
 * THE BYTE BUDGET OF ONE LOG PAGE.
 *
 * A page is bounded by an event COUNT (`MAX_LOG_TAIL`), and a count says nothing about bytes: 2,000 events that
 * hold tool results can be many megabytes in one answer, read, scrubbed, rendered, encoded and sent in one go.
 * So a page is also bounded by `LOG_PAGE_MAX_BYTES`, and whichever bound is hit first wins.
 *
 * TWO MEASURES, BOTH CHEAP. {@link newestWithinBytes} measures the RAW record (an event carries the length of the
 * record it came from, so nothing is decoded to know it) and cuts before anything is rendered. The rendered answer
 * is larger than its raw record only by indentation and escaping, so {@link newestRecords} lets the caller cut
 * again, by whole records, when the rendered answer still passes the budget. A record is never split: a cut
 * moves back over equal byte offsets exactly as `newestWholeRecords` does, so the page's `start` is the first kept
 * record's offset and the next older read continues there, with no gap and no duplicate.
 *
 * ONE RECORD CAN BE BIGGER THAN THE BUDGET. It is still served (a page is never empty while older history exists),
 * with the long bodies of its events shortened by {@link clipEvent}, which says so in the text and lets the caller
 * mark the page `truncated`.
 */

import type { TranscriptEvent } from '../transcript/types.ts';

/** Where the record of event `index` begins in `events`: the index of its first event. */
function recordStart(events: readonly TranscriptEvent[], index: number): number {
  let at = index;
  const offset = events[index]?.byteOffset;
  while (offset !== undefined && at > 0 && events[at - 1]?.byteOffset === offset) at -= 1;
  return at;
}

/** How many records `events` holds: an event with no offset is a record of its own. */
export function recordCount(events: readonly TranscriptEvent[]): number {
  let count = 0;
  for (let index = 0; index < events.length; index += 1) if (recordStart(events, index) === index) count += 1;
  return count;
}

/** The newest `count` whole records of `events` (at least one, and all of them when there are fewer). */
export function newestRecords(events: readonly TranscriptEvent[], count: number): readonly TranscriptEvent[] {
  let kept = 0;
  let cut = events.length;
  while (cut > 0 && kept < Math.max(1, count)) {
    cut = recordStart(events, cut - 1);
    kept += 1;
  }
  return cut === 0 ? events : events.slice(cut);
}

/**
 * The newest whole records of `events` whose raw bytes fit in `maxBytes`: records are added, newest first, until the
 * next older one would pass it. The newest record is always kept, so a page is never empty because one record is big.
 */
export function newestWithinBytes(events: readonly TranscriptEvent[], maxBytes: number): readonly TranscriptEvent[] {
  let used = 0;
  let cut = events.length;
  while (cut > 0) {
    const begin = recordStart(events, cut - 1);
    used += events[begin]?.byteLength ?? 0;
    if (used > maxBytes && cut < events.length) break;
    cut = begin;
  }
  return cut === 0 ? events : events.slice(cut);
}

/** `text` cut to at most `cap` characters, never between the halves of a surrogate pair. */
function clipText(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const code = text.charCodeAt(cap - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? cap - 1 : cap;
  return `${text.slice(0, end)}\n[truncated: ${String(text.length - end)} more characters]`;
}

/**
 * The event with the long text bodies of what it renders — a message, reasoning, a tool call's input, a tool's
 * result — cut to `cap` characters each, and whether anything was cut.
 */
export function clipEvent(
  event: TranscriptEvent,
  cap: number,
): { readonly event: TranscriptEvent; readonly clipped: boolean } {
  switch (event.kind) {
    case 'message':
    case 'reasoning': {
      const text = clipText(event.text, cap);
      return text === event.text ? { event, clipped: false } : { event: { ...event, text }, clipped: true };
    }
    case 'tool-call': {
      const input = JSON.stringify(event.call.input);
      if (input.length <= cap) return { event, clipped: false };
      return { event: { ...event, call: { ...event.call, input: clipText(input, cap) } }, clipped: true };
    }
    case 'tool-result': {
      const text = event.result.text === undefined ? undefined : clipText(event.result.text, cap);
      if (text === event.result.text) return { event, clipped: false };
      return { event: { ...event, result: { ...event.result, text } }, clipped: true };
    }
    default:
      return { event, clipped: false };
  }
}
