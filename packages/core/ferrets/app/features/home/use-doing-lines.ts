/**
 * WHAT A WORKING FERRET DOES, for the first page's "Ferrets now": the last step its lead's subtree read names for it
 * (`GET /v1/ferrets/:ferretId/subtree`, masked excerpts, one request per LEAD, answering for every helper of that lead at once).
 *
 * THE RULES OF THE READ. Only for the rows on screen. Again only when one of them changes (its row moved, or `ferrets.changed`
 * names it), never on a timer. At most one request per lead per {@link DOING_MIN_MS}. It STANDS STILL: the line last read stays
 * while the next is read (a failed read changes nothing), and a ferret that is no longer a candidate keeps its line out of sight
 * rather than blinking back to a placeholder.
 *
 * A ferret with no lead is not in any subtree, so it has no such line: the row says its state and folder.
 */
import { useEffect, useRef, useState } from 'react';
import { FerretsChanged, SubtreeViewSchema } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';

/** The fewest milliseconds between two reads of one lead's subtree. */
export const DOING_MIN_MS = 20_000;

/** The kinds of a subtree line that say what a ferret does (a task or card line is a reference, not a step). */
const STEP_KINDS: ReadonlySet<string> = new Set(['doing', 'turn', 'note']);

const SUBTREE_ROUTE = 'GET /v1/ferrets/:ferretId/subtree';

export interface DoingCandidate {
  readonly id: string;
  readonly parent: string;
  /** Changes when the ferret's row does (its state and when it began). */
  readonly signature: string;
}

export function useDoingLines(
  client: LiveFerretsClient,
  candidates: readonly DoingCandidate[],
  enabled: boolean,
  now: () => number = Date.now,
): ReadonlyMap<string, string> {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(() => new Map());
  const held = useRef({ readAt: new Map<string, number>(), inFlight: new Set<string>() });
  // A read that lands after the candidates moved on is still kept: its lead is not read again for 20 seconds.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = candidates.map(each => `${each.id}|${each.parent}|${each.signature}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the candidates: a new array of the same rows reads nothing
  useEffect(() => {
    if (!enabled || candidates.length === 0) return undefined;
    const request = (parent: string): void => {
      const { readAt, inFlight } = held.current;
      if (inFlight.has(parent) || now() - (readAt.get(parent) ?? Number.NEGATIVE_INFINITY) < DOING_MIN_MS) return;
      inFlight.add(parent);
      readAt.set(parent, now());
      void client
        .call<unknown>(SUBTREE_ROUTE, { params: { ferretId: parent }, quiet: true })
        .then(answer => {
          const view = SubtreeViewSchema.safeParse(answer);
          if (!mounted.current || !view.success) return;
          const found = new Map<string, string>();
          for (const row of view.data.rows)
            if (
              row.state !== 'ended' &&
              row.last !== undefined &&
              STEP_KINDS.has(row.last.kind) &&
              row.last.text.trim() !== ''
            )
              found.set(row.id, row.last.text.trim());
          setLines(before => {
            const next = new Map(before);
            for (const [id, text] of found) next.set(id, text);
            return [...found].every(([id, text]) => before.get(id) === text) ? before : next;
          });
        })
        .catch(() => undefined)
        .finally(() => inFlight.delete(parent));
    };
    for (const parent of new Set(candidates.map(each => each.parent))) request(parent);
    const stop = client.subscribe?.(FerretsChanged, change => {
      const named = candidates.find(each => each.id === change.ferret);
      if (named !== undefined) request(named.parent);
    });
    return () => {
      stop?.();
    };
  }, [client, enabled, key]);
  return lines;
}
