/**
 * THE ONE REQUEST THAT STANDS UNFOLDED IN THE LIST. One at a time: a press on another row folds the first. The row stays where the finger is: what folds above
 * it is taken back from the scroll in the same frame. A Request that is over leaves the machine's list, so its row is kept here, in its place, until it is
 * folded: the person sees how it ended where they pressed, and the row below does not come up under the finger.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ShownRequest } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { readAsk } from '../../lib/ask-find.ts';
import type { InboxFilter } from '../../lib/places.ts';
import { endedRequest } from '../../lib/request-over.ts';
import { scrollerOf } from '../../shell.ts';
import type { RequestsFeed } from './requests-feed.ts';

interface Unfolded {
  readonly row: AskRow;
  /** Where it stood in its list when it was last there. */
  readonly at: number;
  readonly filter: InboxFilter;
}

export interface UnfoldedRequest {
  readonly id: string | undefined;
  /** How it ended, once the machine has said so. */
  readonly over: ShownRequest | undefined;
  /** The list as it is drawn: the machine's rows, and the unfolded one in its place when it has left them. */
  readonly rows: readonly AskRow[];
  /** Unfolds the row, or folds it when it is the one that stands unfolded. `pressed` is anything inside that row. */
  readonly toggle: (row: AskRow, pressed: Element) => void;
}

export function useUnfolded(
  runtime: AgendaRuntime,
  feed: RequestsFeed,
  listed: readonly AskRow[],
  filter: InboxFilter,
): UnfoldedRequest {
  const [chosen, setChosen] = useState<Unfolded | undefined>();
  const [ended, setEnded] = useState<ShownRequest | undefined>();
  const open = chosen?.filter === filter ? chosen : undefined;
  const id = open?.row.id;
  const at = listed.findIndex(row => row.id === id);
  const here = at === -1 ? undefined : listed[at];
  if (open !== undefined && here !== undefined && (open.at !== at || open.row !== here))
    setChosen({ ...open, row: here, at });
  // Put off or brought back: it stands in the other list, and is not over.
  const moved = here === undefined && [...feed.rows, ...feed.parked].some(row => row.id === id);
  const left = id !== undefined && here === undefined && !moved;
  const over = left && ended?.id === id ? ended : undefined;

  const { client } = runtime;
  const { list } = feed;
  // Read once it is gone, and again with every newer list until the machine's record says how it ended.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `list` is the clock of the next try
  useEffect(() => {
    if (id === undefined || !left || over !== undefined) return undefined;
    let live = true;
    void readAsk(client, id).then(
      ask => {
        const end = endedRequest(ask);
        if (live && end !== undefined) setEnded(end);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, id, left, over, list]);

  const held = useRef<{ readonly line: Element; readonly top: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const was = held.current;
    held.current = undefined;
    if (was === undefined || !was.line.isConnected) return;
    const moved = was.line.getBoundingClientRect().top - was.top;
    const scroller = scrollerOf(was.line) ?? document.scrollingElement;
    if (moved !== 0 && scroller !== null) scroller.scrollTop += moved;
  });

  const toggle = useCallback(
    (row: AskRow, pressed: Element): void => {
      const line = pressed.closest('li');
      if (line !== null) held.current = { line, top: line.getBoundingClientRect().top };
      setEnded(undefined);
      setChosen(before =>
        before?.row.id === row.id && before.filter === filter
          ? undefined
          : { row, at: Math.max(0, listed.indexOf(row)), filter },
      );
    },
    [filter, listed],
  );

  const rows = open !== undefined && left ? [...listed.slice(0, open.at), open.row, ...listed.slice(open.at)] : listed;
  return { id: moved ? undefined : id, over, rows, toggle };
}
