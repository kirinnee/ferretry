/**
 * THE ONE-TAP ANSWER ON A ROW'S FACE, for every list that draws the Inbox's row (`features/places/inbox-row.tsx`): the Inbox and a ferret's own
 * agenda in its chat. It says which rows offer it (ONLY a plain "Got it"), sends it once per tap for the round its button was drawn for, and
 * hands back the machine's words when it was not taken.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { agendaInPlace, ROUND_CHANGED, type ShownRound, shownReply } from '../lib/agenda-reply.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { CHANGED_SINCE } from '../lib/ask-answers.ts';
import { inPlaceAnswer } from '../lib/places.ts';
import { useMayAnswer } from './use-may-answer.ts';
import { useFresh } from './use-fresh.ts';
import { useTopicFacts } from './use-places.ts';
import { useTopicsOff } from './use-topics-off.ts';

export function useRowAnswers({
  runtime,
  shown,
  onStale,
}: {
  readonly runtime: AgendaRuntime;
  /** An agenda id to the round its answer button was drawn for (`topic-index.ts`). */
  readonly shown: ReadonlyMap<string, ShownRound>;
  /** An answer was refused because the round changed: the row's button no longer stands for anything. */
  readonly onStale: (id: string) => void;
}) {
  const daemon = runtime.connection.daemonId;
  // What the machine did not take is kept on this device until the owner has seen it.
  const { outbox } = runtime.answers;
  const allRefusals = useSyncExternalStore(outbox.subscribe, outbox.refusals, outbox.refusals);
  const kept = useMemo(() => allRefusals.filter(each => each.daemonId === daemon), [allRefusals, daemon]);
  // A tap that never left this device (its button stood for nothing any more), by the row's id.
  const [unsent, setUnsent] = useState<ReadonlyMap<string, string>>(new Map());
  const sending = useRef(new Set<string>());
  // An answered row is gone at once and the next one slides under the thumb.
  const [fresh, moved] = useFresh(() => false);

  // An answer refused because its round was rewritten: the button drawn for the old one goes, and the row's round is read again. Every list that
  // draws the button has this, so a second press is never sent under the old round.
  const stale = useRef(onStale);
  stale.current = onStale;
  useEffect(() => {
    for (const each of kept)
      if (each.itemId !== undefined && each.message === CHANGED_SINCE) stale.current(each.itemId);
  }, [kept]);

  /** What a row offers on its face: ONLY a plain "Got it". An item with more than one answer (a choice, an approval) has no button: a press opens it. */
  const mayAnswer = useMayAnswer();
  const offered = (row: AskRow): { readonly key: string; readonly label: string } | undefined => {
    if (!mayAnswer) return undefined;
    const ask = inPlaceAnswer(row);
    if (ask !== undefined) return ask.label === 'Got it' ? { key: ask.key, label: ask.label } : undefined;
    const agenda = agendaInPlace(row, shown.get(row.id));
    return agenda?.label === 'Got it' ? { key: 'agenda', label: agenda.label } : undefined;
  };

  const answer = useCallback(
    (row: AskRow) => {
      if (sending.current.has(row.id)) return;
      sending.current.add(row.id);
      setUnsent(before => new Map([...before].filter(([id]) => id !== row.id)));
      const ask = inPlaceAnswer(row);
      // An agenda is answered with the round its button was drawn for, never the one it is at when the tap lands.
      const round = ask === undefined ? shownReply(shown.get(row.id)) : undefined;
      if (ask === undefined && round === undefined) {
        sending.current.delete(row.id);
        setUnsent(before => new Map(before).set(row.id, ROUND_CHANGED));
        onStale(row.id);
        return;
      }
      moved();
      // The row is gone in this frame. What the machine says comes later, and only a no brings the row back.
      const posted =
        ask !== undefined
          ? runtime.answers.post(daemon, row, { route: 'act', body: ask.body('') })
          : runtime.answers.reply(daemon, row, round?.round ?? { etag: '' }, round?.reply ?? { type: 'got-it' });
      posted
        .then(({ outcome }) => outcome)
        .catch(() => undefined)
        .finally(() => sending.current.delete(row.id));
    },
    [runtime, daemon, shown, onStale, moved],
  );

  return {
    offered,
    answer,
    /** What the machine said when it refused the last answer to this row. */
    refusedOf: (id: string): string | undefined => unsent.get(id) ?? kept.findLast(each => each.itemId === id)?.message,
    /** Every answer the machine did not take, on this machine. */
    kept,
    /** Too new to touch: a row was answered a moment ago and another one stands under the same thumb. */
    fresh,
  };
}

const NO_TOPICS: readonly AskRow[] = [];

/** The same for a list that knows no topics (a ferret's own agenda): only the rounds of its Got it rows are read, for the button they draw. */
export function useListAnswers(runtime: AgendaRuntime, rows: readonly AskRow[], held: boolean) {
  const topicsOff = useTopicsOff(runtime.connection.daemonId);
  const { snapshot, drop } = useTopicFacts(
    runtime.client,
    NO_TOPICS,
    rows.filter(row => row.gotIt !== undefined),
    // A list this device only held (a locked machine) offers no answer; the rounds are read once the machine has answered.
    !held,
    topicsOff,
  );
  return useRowAnswers({ runtime, shown: snapshot.shown, onStale: drop });
}
