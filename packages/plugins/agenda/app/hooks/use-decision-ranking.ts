/**
 * THE BOARD'S RANKING OF A TOPIC'S DECISIONS (Work E16): what each answer frees, read again whenever something that can change it moved. That is
 * the topic (`stamp`: an answer, a new ask), the board (`board.changed`: an answer frees a task, a task moves), and the window getting focus
 * again. A burst of board events is ONE read, a moment after the last. A read that comes back after a newer one started is dropped.
 */

import { defineEvent } from '@ferretry/kernel/contract';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { type DecisionRanking, NO_RANKING, readDecisionRanking } from '../lib/topic-read.ts';

/**
 * Board's `board.changed` as this page hears it: the NAME is Board's fact (its contract owns it and the payload; a test pins the name to Board's own
 * event), and the page reads nothing of the payload, only that the board moved. Agenda imports nothing of Board's, as it calls its routes by name.
 */
export const BoardMoved = defineEvent('board.changed', z.looseObject({}));

/** How long after the last board event the ranking is read again. */
export const RANKING_DEBOUNCE_MS = 250;

export function useDecisionRanking(runtime: AgendaRuntime, topic: string, stamp: string): DecisionRanking {
  const { client } = runtime;
  const [held, setHeld] = useState<{ readonly topic: string; readonly ranking: DecisionRanking }>({
    topic,
    ranking: NO_RANKING,
  });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => setTurn(value => value + 1), RANKING_DEBOUNCE_MS);
    };
    const off = (client as { subscribe?: (event: typeof BoardMoved, listener: () => void) => () => void }).subscribe?.(
      BoardMoved,
      again,
    );
    globalThis.addEventListener?.('focus', again);
    return () => {
      off?.();
      globalThis.removeEventListener?.('focus', again);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` and `turn` are the re-read signals
  useEffect(() => {
    let live = true;
    void readDecisionRanking(client, topic).then(found => live && setHeld({ topic, ranking: found }));
    return () => {
      live = false;
    };
  }, [client, topic, stamp, turn]);
  // A ranking read for another topic is nobody's ranking of this one.
  return held.topic === topic ? held.ranking : NO_RANKING;
}
