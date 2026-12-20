/**
 * The Find screen's reading of the engine, as one small state machine.
 *
 * - A new filter starts a new search but KEEPS the rows on screen (dimmed, `loading`) until the first page of the new one
 *   arrives, so the list never empties and jumps while it loads.
 * - A page that arrives after the filter changed again is dropped (`generation`).
 * - "Show more" appends the next page after the rows shown; a cursor the engine no longer accepts starts over from page one.
 * - While the engine says it is indexing, the first page is asked again every `pollMs`.
 * - A failure to read is told once, as a failure for THIS filter; the other lists' rows are never hidden because one list
 *   is late (that is in the answer's `lists`, not here). A read that is refused or fails also drops the list names the
 *   older answer carried, so a chip or a line never speaks for an answer that is no longer the latest.
 * - `ask` is whether, and how, the machine is asked: `ask` asks; `probe` asks the same question with NO list chosen, only to
 *   learn which lists the machine has; `hold` waits; `skip` does not ask. A list chosen that only this browser has joined is
 *   never put in a request: nothing about a membership leaves the browser.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RegistryFindItem, RegistryFindList } from '../../../contract/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';
import { readFindPage, refusalOf } from './find-api.ts';
import { appendPage, type FailureKind, type FindFilter, filterKey } from './find-model.ts';

interface FindState {
  readonly rows: readonly RegistryFindItem[];
  readonly lists: readonly RegistryFindList[];
  readonly next: string | undefined;
  readonly indexing: boolean;
  /** The first page of the current filter is on its way (the rows shown may be the previous filter's). */
  readonly loading: boolean;
  readonly loadingMore: boolean;
  /** "Show more" failed: the rows already shown stay. */
  readonly moreFailed: boolean;
  /** There is no answer for the current filter, and why. */
  readonly failure: FailureKind | undefined;
  /** At least one answer has come for the current filter. */
  readonly answered: boolean;
  /** The machine has been asked which lists it has, whatever else it was asked. */
  readonly probed: boolean;
  /** How many first-page reads have ended: what the index poll waits on, so two reads that end in one render still re-arm it. */
  readonly reads: number;
}

const INITIAL: FindState = {
  rows: [],
  lists: [],
  next: undefined,
  indexing: false,
  loading: true,
  loadingMore: false,
  moreFailed: false,
  failure: undefined,
  answered: false,
  probed: false,
  reads: 0,
};

export const DEFAULT_POLL_MS = 3_000;

/** Whether the machine is asked for the current filter. */
type FindAsk = 'ask' | 'probe' | 'hold' | 'skip';

/** What the hook needs to know of the registries this browser joined: whether they have been read, and which are ready. */
interface FindLiveFacts {
  readonly settled: boolean;
  readonly ready: ReadonlySet<string>;
}

/**
 * Whether, and how, the machine is asked. With no list chosen it is simply asked. With one chosen, the machine's own lists
 * are learned first (a question with no list in it); a list only this browser has joined is then never put in a request.
 */
function askOf(filter: FindFilter, state: FindState, live: FindLiveFacts | undefined): FindAsk {
  if (filter.list === 'all' || live === undefined || state.failure !== undefined) return 'ask';
  if (!state.probed) return 'probe';
  if (state.lists.some(list => list.id === filter.list)) return 'ask';
  if (!live.settled) return 'hold';
  return live.ready.has(filter.list) ? 'skip' : 'ask';
}

export interface FindHandle extends FindState {
  readonly loadMore: () => void;
  readonly retry: () => void;
}

export function useFind(
  client: RegistryClient,
  filter: FindFilter,
  pollMs: number = DEFAULT_POLL_MS,
  live?: FindLiveFacts,
): FindHandle {
  const [state, setState] = useState<FindState>(INITIAL);
  const ask = askOf(filter, state, live);
  const generation = useRef(0);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const key = filterKey(filter);
  const askRef = useRef(ask);
  askRef.current = ask;

  const first = useCallback(
    async (keepRows: boolean): Promise<void> => {
      const mine = ++generation.current;
      if (askRef.current === 'hold' || askRef.current === 'skip') {
        // Not asked: no read is made, and the answer a skipped filter has is no rows, with the lists the page already knows.
        setState(previous => ({
          ...previous,
          rows: [],
          next: undefined,
          indexing: false,
          loading: askRef.current === 'hold',
          loadingMore: false,
          moreFailed: false,
          failure: undefined,
          answered: askRef.current === 'skip',
          reads: previous.reads + 1,
        }));
        return;
      }
      setState(previous => ({
        ...previous,
        loading: true,
        loadingMore: false,
        moreFailed: false,
        ...(keepRows ? {} : { rows: [], next: undefined }),
      }));
      try {
        const probing = askRef.current === 'probe';
        const answer = await readFindPage(client, probing ? { ...filterRef.current, list: 'all' } : filterRef.current);
        if (mine !== generation.current) return;
        if (probing) {
          // Only the lists matter here; the rows of this question were asked without the list that was chosen.
          setState(previous => ({
            ...previous,
            rows: [],
            lists: answer.lists,
            next: undefined,
            indexing: answer.indexing,
            probed: true,
            reads: previous.reads + 1,
          }));
          return;
        }
        setState(previous => ({
          rows: answer.items,
          lists: answer.lists,
          next: answer.next,
          indexing: answer.indexing,
          loading: false,
          loadingMore: false,
          moreFailed: false,
          failure: undefined,
          answered: true,
          probed: true,
          reads: previous.reads + 1,
        }));
      } catch (error) {
        if (mine !== generation.current) return;
        const refusal = refusalOf(error);
        setState(previous =>
          refusal.kind === 'indexing' || refusal.kind === 'cursor'
            ? {
                ...previous,
                rows: [],
                next: undefined,
                indexing: true,
                loading: false,
                failure: undefined,
                answered: false,
                reads: previous.reads + 1,
              }
            : {
                ...previous,
                rows: [],
                lists: [],
                next: undefined,
                indexing: false,
                loading: false,
                failure: refusal.kind,
                answered: false,
                reads: previous.reads + 1,
              },
        );
      }
    },
    [client],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the trigger: a new filter starts a new search.
  useEffect(() => {
    void first(true);
    return () => {
      generation.current += 1;
    };
  }, [key, first, ask]);

  // While the engine is still building the index, ask the first page again; stop the moment it says it is ready.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` re-arms the poll after every read, even two that end in one render.
  useEffect(() => {
    if (!state.indexing || state.loading) return undefined;
    const timer = setTimeout(() => void first(true), pollMs);
    return () => clearTimeout(timer);
  }, [state.indexing, state.loading, state.reads, first, pollMs]);

  const loadMore = useCallback((): void => {
    const cursor = state.next;
    if (cursor === undefined || state.loadingMore || state.loading) return;
    const mine = generation.current;
    setState(previous => ({ ...previous, loadingMore: true, moreFailed: false }));
    void readFindPage(client, filterRef.current, cursor).then(
      answer => {
        if (mine !== generation.current) return;
        setState(previous => ({
          ...previous,
          rows: appendPage(previous.rows, answer.items),
          lists: answer.lists,
          next: answer.next,
          indexing: answer.indexing,
          loadingMore: false,
        }));
      },
      (error: unknown) => {
        if (mine !== generation.current) return;
        if (refusalOf(error).kind === 'cursor') void first(false);
        else setState(previous => ({ ...previous, loadingMore: false, moreFailed: true }));
      },
    );
  }, [client, first, state.loading, state.loadingMore, state.next]);

  const retry = useCallback((): void => void first(false), [first]);

  return { ...state, loadMore, retry };
}
