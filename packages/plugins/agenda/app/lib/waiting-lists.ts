/**
 * EVERYTHING THAT WAITS ON THE OWNER, for the places that say WHO waits (a computer's first page, the ferrets' "Needs you" group, the
 * Needs you panel). Items and Requests are two lists in the store and stay two lists here; these places need both, because a ferret at a
 * command to allow stands still just as one with a question does. Nothing is known to be all until BOTH lists are read.
 */

import { withoutTwins } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaCall } from './agenda-call.ts';
import { ME_QUERY, ME_REQUESTS_QUERY } from './ask-find.ts';
import type { AskList, AskStore } from './ask-store.ts';
import type { DaemonId } from './machine.ts';

const WAITING_QUERIES = [ME_QUERY, ME_REQUESTS_QUERY] as const;

export interface WaitingLists {
  /** The agenda items; none while the list is only what this device held. */
  readonly items: readonly AskRow[];
  /** The Requests, each once; none while the list is only what this device held. */
  readonly requests: readonly AskRow[];
  /** Both, the items first. */
  readonly rows: readonly AskRow[];
  /** A cursor when either list has more behind it, `null` when both ended, `undefined` while either was never read. */
  readonly next: string | null | undefined;
  /** Either list is only what this device held. */
  readonly held: boolean;
  /** The last read of either failed. */
  readonly failed: boolean;
  /** When the older of the two live reads was sent; `undefined` while either has none. */
  readonly readAt: number | undefined;
  /** The two lists' own rows, as the store holds them: they change only when a list was read again. */
  readonly read: readonly [readonly AskRow[], readonly AskRow[]];
}

const made = new WeakMap<AskList, WeakMap<AskList, WaitingLists>>();

/** The two lists as one answer: the SAME object for the same two lists, so a screen redraws only when one moved. */
function waitingOf(items: AskList, requests: AskList): WaitingLists {
  const known = made.get(items)?.get(requests);
  if (known !== undefined) return known;
  const ownItems = items.held ? [] : items.rows.filter(row => row.request === undefined);
  const ownRequests = requests.held ? [] : withoutTwins(requests.rows.filter(row => row.request !== undefined));
  const value: WaitingLists = {
    items: ownItems,
    requests: ownRequests,
    rows: [...ownItems, ...ownRequests],
    next: items.next === undefined || requests.next === undefined ? undefined : (items.next ?? requests.next),
    held: items.held || requests.held,
    failed: items.failed || requests.failed,
    readAt:
      items.readAt === undefined || requests.readAt === undefined ? undefined : Math.min(items.readAt, requests.readAt),
    read: [items.rows, requests.rows],
  };
  const inner = made.get(items) ?? new WeakMap<AskList, WaitingLists>();
  inner.set(requests, value);
  made.set(items, inner);
  return value;
}

export const waitingIn = (store: AskStore, daemon: DaemonId): WaitingLists =>
  waitingOf(store.list(daemon, ME_QUERY), store.list(daemon, ME_REQUESTS_QUERY));

/** Keeps both lists alive in the store until the returned function runs. */
export function retainWaiting(store: AskStore, daemon: DaemonId): () => void {
  const releases = WAITING_QUERIES.map(query => store.retain(daemon, query));
  return () => {
    for (const release of releases) release();
  };
}

/** Reads both lists. `stale` says of one whether it needs a read (every one does when it is left out). */
export async function readWaiting(
  store: AskStore,
  daemon: DaemonId,
  client: AgendaCall,
  since?: number,
  stale: (readAt: number | undefined) => boolean = () => true,
): Promise<void> {
  await Promise.all(
    WAITING_QUERIES.filter(query => stale(store.list(daemon, query).readAt)).map(
      async query => await store.read(daemon, client, query, since),
    ),
  );
}

/** Reads at most `pages` more of each list that has more behind it. */
export async function walkWaiting(store: AskStore, daemon: DaemonId, client: AgendaCall, pages: number): Promise<void> {
  await Promise.all(WAITING_QUERIES.map(async query => await store.walk(daemon, client, query, pages)));
}
