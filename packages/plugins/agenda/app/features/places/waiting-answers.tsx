/**
 * ANSWERS THAT STILL WAIT: he is told "Answered" at the press, so where the machine cannot be reached one quiet line says that they have not
 * left this device yet. Only once the oldest has waited a few seconds: on an ordinary connection it never shows.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';

/** How long an answer may be on its way before it is said. */
const WAITS_AFTER_MS = 4_000;

export function WaitingAnswers({ runtime }: { readonly runtime: AgendaRuntime }) {
  const { outbox } = runtime.answers;
  const all = useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
  const mine = all.filter(each => each.daemonId === runtime.connection.daemonId && !each.held);
  const oldest = mine[0]?.id;
  const [late, setLate] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (oldest === undefined) return undefined;
    const timer = setTimeout(() => setLate(oldest), WAITS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [oldest]);
  if (oldest === undefined || late !== oldest) return null;
  return (
    <p className="fy-asks__status" data-waiting-answers="" role="status">
      {mine.length === 1 ? '1 answer waits' : `${mine.length} answers wait`} to be sent.
    </p>
  );
}
