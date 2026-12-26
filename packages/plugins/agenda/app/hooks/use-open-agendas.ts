/**
 * EVERY OPEN AGENDA OF A TOPIC (Work E16): the topic read lists the newest {@link OPEN_AGENDAS_LISTED} open agendas and does not say there are more,
 * so a page of 50 snoozed ones could hide the one that waits on the owner. When the read is as long as it can be, this reads the rest of the
 * open agendas a page at a time (`GET /v1/agendas?state=open&before=`) until none is left, and the Decisions tab and its count draw from the
 * whole. It reads again whenever the topic read moves (`stamp`).
 *
 * `more` says what is still unknown: `reading` while the pages come, `cut` when they could not all be read (a failed page, or more than
 * {@link MAX_OPEN_PAGES} of them), `none` when every open agenda is in `agendas`.
 */

import { useEffect, useMemo, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { mayHaveMoreOpen, openCursor } from '../lib/topic-model.ts';
import { type AgendaSummaryRead, readOpenAgendas, type TopicReadView } from '../lib/topic-read.ts';

/** The most pages read for one topic: 40 pages is 2000 open agendas, far past anything a person answers. */
export const MAX_OPEN_PAGES = 40;

export type MoreOpen = 'none' | 'reading' | 'cut';

interface Rest {
  readonly scope: string;
  readonly agendas: readonly AgendaSummaryRead[];
  readonly status: 'reading' | 'done' | 'cut';
}

export function useOpenAgendas(
  runtime: AgendaRuntime,
  topic: string,
  read: TopicReadView,
  stamp: string,
): { readonly agendas: readonly AgendaSummaryRead[]; readonly more: MoreOpen } {
  const scope = `${topic}:${stamp}`;
  const long = mayHaveMoreOpen(read.agendas);
  const [rest, setRest] = useState<Rest | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scope` is the re-read signal; `read` is what it was made from
  useEffect(() => {
    if (!long) return;
    let live = true;
    void (async () => {
      let found: readonly AgendaSummaryRead[] = [];
      let cursor = openCursor(read.agendas, topic);
      for (let page = 0; page < MAX_OPEN_PAGES && cursor !== undefined; page += 1) {
        try {
          const next = await readOpenAgendas(runtime.client, topic, cursor);
          found = [...found, ...next.agendas];
          cursor = next.next;
        } catch {
          if (live) setRest({ scope, agendas: found, status: 'cut' });
          return;
        }
        if (!live) return;
        if (cursor !== undefined) setRest({ scope, agendas: found, status: 'reading' });
      }
      if (live) setRest({ scope, agendas: found, status: cursor === undefined ? 'done' : 'cut' });
    })();
    return () => {
      live = false;
    };
  }, [runtime.client, topic, long, scope]);
  return useMemo(() => {
    if (!long) return { agendas: read.agendas, more: 'none' };
    // What an earlier read of this topic found is kept while the next is read, so the list does not blink.
    const kept = rest !== null && rest.scope.startsWith(`${topic}:`) ? rest.agendas : [];
    const known = new Set(read.agendas.map(agenda => agenda.id));
    const agendas = [...read.agendas, ...kept.filter(agenda => !known.has(agenda.id))];
    return { agendas, more: rest?.scope === scope ? (rest.status === 'done' ? 'none' : rest.status) : 'reading' };
  }, [long, read.agendas, rest, scope, topic]);
}
