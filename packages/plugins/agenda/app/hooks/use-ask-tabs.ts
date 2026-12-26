/**
 * THE FERRET'S OWN TABS OF ONE ASK, read for exactly the version on screen: a rewritten ask never stands beside the facts of the
 * version before it. The page holds the answers back until this read has settled, so nobody approves over facts still on their way.
 */

import { useCallback, useEffect, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { readAskTabs } from '../lib/ask-find.ts';
import type { AskTabText } from '../lib/ask-view.ts';
import { aheadOf } from '../lib/read-ahead.ts';

/** After this long the page says the notes could not be read, and the answers are free; notes that come later still show. */
const TABS_WAIT_MS = 10_000;

export interface AskTabsRead {
  readonly tabs: readonly AskTabText[];
  /** `none`: this ask has no tabs to read. `failed` is said on the page, beside a way to read them again. */
  readonly state: 'none' | 'reading' | 'ready' | 'failed';
  readonly again: () => void;
}

interface Settled {
  readonly key: string;
  readonly tabs: readonly AskTabText[];
  readonly failed: boolean;
}

/** `version` is the ask's as it was read; `undefined` while it is not, or for an ask that has no tabs. */
export function useAskTabs(runtime: AgendaRuntime, id: string, version: number | undefined): AskTabsRead {
  const { client } = runtime;
  // Read ahead of the press that led here: the answers are free on the first frame, and the notes are read again behind it.
  const [settled, setSettled] = useState<Settled | undefined>(() => {
    const { ask, tabs } = aheadOf(client, id);
    return ask === undefined || tabs === undefined ? undefined : { key: `${id}@${ask.version}#0`, tabs, failed: false };
  });
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn(last => last + 1), []);
  const key = version === undefined ? undefined : `${id}@${version}#${turn}`;
  useEffect(() => {
    if (key === undefined) return undefined;
    let live = true;
    const fail = () => live && setSettled({ key, tabs: [], failed: true });
    const timer = setTimeout(fail, TABS_WAIT_MS);
    readAskTabs(client, id)
      .then(tabs => live && setSettled({ key, tabs, failed: false }), fail)
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, id, key]);
  if (key === undefined) return { tabs: [], state: 'none', again };
  if (settled?.key !== key) return { tabs: [], state: 'reading', again };
  return { tabs: settled.tabs, state: settled.failed ? 'failed' : 'ready', again };
}
