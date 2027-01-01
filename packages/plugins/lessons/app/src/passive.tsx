/**
 * PASSIVE LEARNING, PER FERRET: whether a ferret's fixed instructions tell it to file lessons.
 *
 * That is all the switch controls. Switching a running ferret re-instructs it with a queued message
 * that does not interrupt it — it costs that ferret one turn — and the daemon's own `note` says so,
 * which is why every switch here surfaces the note rather than a sentence of its own.
 */

import type { FerretLessons, FerretLessonsPatchResult } from '../../contract/index.ts';
import { useCallback, useMemo } from 'react';
import { type LessonsConnection, useLessonsRead } from './api.ts';

/**
 * How often a list that shows the mark re-reads which ferrets learn, while the app is in view.
 *
 * The answer moves only when somebody switches a ferret: a switch made here is applied at once from its
 * own answer, so this read is for a switch made elsewhere (the CLI, another device) — which can wait a
 * few minutes to grow its mark. It is read on every machine the list shows, beside the records list
 * itself, so a quick beat here was a steady share of an idle page's traffic for an answer that almost
 * never changes.
 */
const PASSIVE_LESSONS_POLL_MS = 300_000;

export interface PassiveLessonsState {
  /** `null` until the first read answers — and for a daemon that cannot answer it. */
  readonly records: readonly FerretLessons[] | null;
  /** True while no read has answered and the last one failed (a daemon without the route): the wait is over. */
  readonly unavailable: boolean;
  readonly passive: ReadonlySet<string>;
  /** Switches one ferret and returns what the daemon did; throws with its refusal. */
  readonly set: (ferretId: string, passive: boolean) => Promise<FerretLessonsPatchResult>;
  /** Reads now, shows what was read, and says whether this ferret learns. */
  readonly look: (ferretId: string) => Promise<boolean>;
}

/** The ferrets a place is about. All of them is one record for every ferret ever started: only for a person who asked to see them. */
export type WhichFerrets = 'running' | 'named' | 'all';

const asked = (only: string | undefined, which: WhichFerrets): { readonly query?: Readonly<Record<string, string>> } =>
  only !== undefined ? { query: { ferret: only } } : which === 'all' ? {} : { query: { which } };
const NOBODY: ReadonlySet<string> = new Set();

export function usePassiveLessons(
  connection: LessonsConnection,
  {
    only,
    which,
    pollMs = PASSIVE_LESSONS_POLL_MS,
  }:
    | {
        /** The one ferret a place is about: the machine is asked for its record alone. */
        readonly only: string;
        readonly which?: undefined;
        readonly pollMs?: number;
      }
    | {
        readonly only?: undefined;
        readonly which: WhichFerrets;
        readonly pollMs?: number;
      },
): PassiveLessonsState {
  const { api } = connection;
  const {
    value,
    error,
    set: show,
  } = useLessonsRead(connection, (from, call) => from.ferrets({ ...asked(only, which ?? 'all'), ...call }), {
    every: pollMs,
  });
  const set = useCallback(
    async (ferretId: string, passive: boolean) => {
      const result = await api.setPassive({ params: { ferretId }, body: { passive } });
      show(current => [...(current ?? []).filter(entry => entry.ferretId !== ferretId), result.lessons]);
      return result;
    },
    [api, show],
  );
  const look = useCallback(
    async (ferretId: string) => {
      const now = await api.ferrets(asked(only, which ?? 'all'));
      show(() => now);
      return now.some(entry => entry.ferretId === ferretId && entry.passive);
    },
    [api, only, which, show],
  );
  const passive = useMemo(
    () => (value === undefined ? NOBODY : new Set(value.filter(entry => entry.passive).map(entry => entry.ferretId))),
    [value],
  );
  return { records: value ?? null, unavailable: value === undefined && error !== undefined, passive, set, look };
}
