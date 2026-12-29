/**
 * WHERE A FERRET'S REQUESTS STAND BETWEEN THE MESSAGES OF ITS CHAT, worked out from times alone. PURE.
 *
 * A Request lies right after the last row that was there when it was raised, and stays there: it goes by when it was RAISED, never by when it ended,
 * so an answer does not move it and a message that comes later comes under it. A row without a time keeps its place and says nothing about
 * anybody else's. In one place the ended ones come first, by time, and the ones that still wait come last, nearest to what is written next.
 */
import type { TranscriptEntry } from './transcript-entries.ts';

/** The most Requests one chat lays between its messages. */
export const MOST_PLACED_REQUESTS = 100;

/** What is read of a Request here; everything else on it is handed through. */
interface PlacedRequest {
  /** Its number (`A12`). */
  readonly id: string;
  /** The instant it was raised. */
  readonly at: string;
  /** Anything but `open` is over. */
  readonly state: string;
}

export type ChatRow<Entry, Request> =
  | { readonly kind: 'entry'; readonly entry: Entry }
  | { readonly kind: 'request'; readonly key: string; readonly request: Request }
  /** So many older ones are not laid out; it stands right above the first that is. */
  | { readonly kind: 'more'; readonly count: number };

/** A Request with a time nobody can read goes to the end: it is never left out. */
const raisedAt = (request: PlacedRequest): number => {
  const at = Date.parse(request.at);
  return Number.isNaN(at) ? Number.POSITIVE_INFINITY : at;
};

/** `A9` before `A10`. */
const byId = (a: PlacedRequest, b: PlacedRequest): number =>
  a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const byTime = (a: PlacedRequest, b: PlacedRequest): number => {
  const [left, right] = [raisedAt(a), raisedAt(b)];
  return left === right ? byId(a, b) : left - right;
};

const waits = (request: PlacedRequest): boolean => request.state === 'open';

/** Each once, oldest first. Over the cap the ones that wait are kept before any that is over, then the newest. */
function chosen<Request extends PlacedRequest>(
  requests: readonly Request[],
): { readonly kept: readonly Request[]; readonly rest: number } {
  const each = [...new Map(requests.map(request => [request.id, request])).values()].sort(byTime);
  const rest = Math.max(0, each.length - MOST_PLACED_REQUESTS);
  if (rest === 0) return { kept: each, rest };
  const ranked = [...each.filter(request => !waits(request)), ...each.filter(waits)];
  const kept = new Set(ranked.slice(rest));
  return { kept: each.filter(request => kept.has(request)), rest };
}

export function placeRequests<Entry extends Pick<TranscriptEntry, 'at'>, Request extends PlacedRequest>(
  entries: readonly Entry[],
  requests: readonly Request[],
): readonly ChatRow<Entry, Request>[] {
  const { kept, rest } = chosen(requests);
  /** By the number of rows above it. */
  const places = new Map<number, Request[]>();
  // From the newest down: what was too late for a newer Request is too late for an older one, so the rows are walked once.
  let above = entries.length;
  for (const request of [...kept].reverse()) {
    const raised = raisedAt(request);
    while (above > 0 && !((entries[above - 1]?.at ?? Number.POSITIVE_INFINITY) <= raised)) above -= 1;
    places.set(above, [request, ...(places.get(above) ?? [])]);
  }
  const rows: ChatRow<Entry, Request>[] = [];
  let untold = rest;
  const lay = (place: number): void => {
    const here = places.get(place);
    if (here === undefined) return;
    if (untold > 0) rows.push({ kind: 'more', count: untold });
    untold = 0;
    for (const request of [...here.filter(each => !waits(each)), ...here.filter(waits)])
      rows.push({ kind: 'request', key: `request:${request.id}`, request });
  };
  lay(0);
  for (const [at, entry] of entries.entries()) {
    rows.push({ kind: 'entry', entry });
    lay(at + 1);
  }
  return rows;
}
