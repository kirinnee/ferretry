/**
 * WHICH REQUESTS HAVE A CARD: the asks (`A3`) a registered kind lists as a waiting card on this machine (the shell's request seam), so the
 * Requests page can say "Open" only where the card on top can really be opened. It reads each kind through the shared read
 * (`listKind`) when the page opens and whenever a kind says it changed. A kind that cannot be read keeps what it last listed.
 */
import { type RequestKind, useRequestKinds } from '@ferretry/app';
import { useEffect, useState } from 'react';
import { listKind } from './kind-reads.ts';

const NONE: ReadonlySet<string> = new Set();

export function useCardAsks(daemon: string | undefined): ReadonlySet<string> {
  const kinds = useRequestKinds(daemon ?? '');
  const [asks, setAsks] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    const held = new Map<RequestKind, readonly string[]>();
    let alive = true;
    const publish = (): void => {
      if (alive) setAsks(new Set([...held.values()].flat()));
    };
    const read = (kind: RequestKind, fresh: boolean): void => {
      listKind(kind, { fresh }).then(
        cards => {
          held.set(
            kind,
            cards.flatMap(card => (card.pending && card.ask !== undefined ? [card.ask] : [])),
          );
          publish();
        },
        () => undefined,
      );
    };
    const stops = kinds.map(kind => {
      read(kind, false);
      return kind.subscribe?.(() => read(kind, true));
    });
    return () => {
      alive = false;
      for (const stop of stops) stop?.();
    };
  }, [kinds]);
  return daemon === undefined ? NONE : asks;
}
