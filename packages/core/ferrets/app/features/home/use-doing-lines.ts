/**
 * WHAT A WORKING FERRET DOES, for the first page's "Ferrets now": the last step of its conversation, read through the
 * `ferrets.doing` hook (Conversation provides it; without it the row says its state and folder).
 *
 * THE RULES OF THE READ. Only for the working rows on screen, and for at most {@link DOING_OPENING_MAX} of them: the page opens
 * inside a budget of requests, so the first four working rows say what they do and the rest say their state and folder. Again only when one of them changes (its row moved,
 * or `ferrets.changed` names it), never on a timer. At least {@link DOING_MIN_MS} between two reads of one ferret. It STANDS STILL:
 * the line last read stays while the next is read, and when a read fails or finds nothing to say.
 */
import { useEffect, useRef, useState } from 'react';
import { FerretsChanged, type FerretsDoing } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';

/** The most ferrets whose step is read: one request each, on opening. */
export const DOING_OPENING_MAX = 4;

/** The fewest milliseconds between two reads of one ferret. */
export const DOING_MIN_MS = 20_000;

export interface DoingCandidate {
  readonly id: string;
  /** Changes when the ferret's row does (its state and when it began). */
  readonly signature: string;
}

export function useDoingLines(
  client: LiveFerretsClient,
  provider: FerretsDoing | undefined,
  candidates: readonly DoingCandidate[],
  enabled: boolean,
  now: () => number = Date.now,
): ReadonlyMap<string, string> {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(() => new Map());
  const held = useRef({ readAt: new Map<string, number>(), inFlight: new Set<string>() });
  // A read that lands after the candidates moved on is still kept: its ferret is not read again for 20 seconds.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = candidates.map(each => `${each.id}|${each.signature}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the candidates: a new array of the same rows reads nothing
  useEffect(() => {
    if (provider === undefined || !enabled || candidates.length === 0) return undefined;
    const request = (ferret: string): void => {
      const { readAt, inFlight } = held.current;
      if (inFlight.has(ferret) || now() - (readAt.get(ferret) ?? Number.NEGATIVE_INFINITY) < DOING_MIN_MS) return;
      inFlight.add(ferret);
      readAt.set(ferret, now());
      void provider
        .doing(ferret)
        .then(line => {
          if (!mounted.current || line === undefined || line.trim() === '') return;
          setLines(before => (before.get(ferret) === line ? before : new Map(before).set(ferret, line)));
        })
        .catch(() => undefined)
        .finally(() => inFlight.delete(ferret));
    };
    for (const each of candidates) request(each.id);
    const stop = client.subscribe?.(FerretsChanged, change => {
      if (candidates.some(each => each.id === change.ferret)) request(change.ferret);
    });
    return () => stop?.();
  }, [client, provider, enabled, key]);
  return lines;
}
