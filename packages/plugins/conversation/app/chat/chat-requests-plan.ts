/**
 * WHICH REQUESTS A CHAT DRAWS, AND AFTER WHICH ROW: the pure part (`placeRequests` does the order). A chat loads its newest part first, so while older
 * messages are not loaded only the Requests raised at or after the first loaded message are laid out: older ones would stand in a pile at the top.
 */
import type { FerretRequest } from '@ferretry/core-asks/contract/v2';
import type { ChatRequestRows } from './chat-requests-read.ts';
import { placeRequests } from './chat-requests.ts';
import { screenIdOf, type TranscriptEntry } from './transcript-entries.ts';

export interface ChatRequestPlan {
  /** Requests raised before the first row on screen (only when the whole talk is loaded). */
  readonly top: readonly FerretRequest[];
  /** Requests that lie right after the row with that id. */
  readonly after: ReadonlyMap<string, readonly FerretRequest[]>;
  /** One quiet line when older Requests are not laid out; never a number the daemon did not give. */
  readonly older: string | undefined;
}

export const NO_PLAN: ChatRequestPlan = { top: [], after: new Map(), older: undefined };

/** The history control's words for "nothing older to load". `unavailable` is a chat that offers no older page: everything it has is on screen. */
const WHOLE: ReadonlySet<string> = new Set(['unavailable', 'start', 'gone']);

export function planChatRequests(
  entries: readonly TranscriptEntry[],
  read: ChatRequestRows | undefined,
  history: string | undefined,
): ChatRequestPlan {
  if (read === undefined || read.requests.length === 0) return NO_PLAN;
  const whole = history === undefined || WHOLE.has(history);
  const firstAt = entries.find(entry => entry.at !== undefined)?.at;
  const asked = whole
    ? read.requests
    : read.requests.filter(request => firstAt !== undefined && Date.parse(request.at) >= firstAt);
  const top: FerretRequest[] = [];
  const after = new Map<string, FerretRequest[]>();
  let last: string | undefined;
  let left = 0;
  for (const row of placeRequests(entries, asked)) {
    if (row.kind === 'entry') last = screenIdOf(row.entry);
    else if (row.kind === 'more') left += row.count;
    else if (last === undefined) top.push(row.request);
    else after.set(last, [...(after.get(last) ?? []), row.request]);
  }
  const older =
    left > 0
      ? `${String(left)} older ${left === 1 ? 'request is' : 'requests are'} not shown here.`
      : read.more && whole
        ? 'Older requests are not shown here.'
        : undefined;
  return { top, after, older };
}
