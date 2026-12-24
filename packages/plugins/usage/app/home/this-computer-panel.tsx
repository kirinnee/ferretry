/**
 * `home.today:computer`: "This computer" on a computer's first page: how busy it is and how much memory and disk is free.
 *
 * ONE read of `GET /v1/usage/system` when the page opens and one more each time it is shown again; System's own polling stays on
 * System. When the computer comes back after a gap it reads once more, if the read failed or is older than the gap. Whether a fact is a problem is the daemon's own decision (`tilesOf` reads it), never a limit chosen here. A figure that
 * was not read is "not known". A daemon that refuses the route has no card at all.
 */
import { FactRow, HomeCard, staleAfterGap, useComputerBack } from '@ferretry/app';
import { useDocumentVisible } from '@ferretry/app/ui';
import { useEffect, useRef, useState } from 'react';
import type { SystemView } from '../../contract/index.ts';
import { fetchSystem } from '../features/system/system-api.ts';
import { type Tile, tilesOf } from '../features/system/system-model.ts';
import { callRefusal, daemonInsightsSystemPath, type UsageClient, useDaemonConnection } from '../shell.ts';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly view: SystemView }
  /** The machine did not answer this time: the facts are not known. */
  | { readonly kind: 'unknown' }
  /** The daemon refuses the route (too old, or this device may not read it): no card. */
  | { readonly kind: 'refused' };

const NOT_KNOWN = 'not known';

interface Fact {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'warn';
}

const factOf = (tile: Tile | undefined, label: string, say: (value: string) => string): Fact => {
  if (tile === undefined || tile.value === 'Not known') return { label, value: NOT_KNOWN };
  return { label, value: say(tile.value), ...(tile.problem ? { tone: 'warn' as const } : {}) };
};

/** Work waiting for a processor pushes the load over 100%: here that is just "full", the exact load stands on System. */
const processorWords = (value: string): string => (Number.parseInt(value, 10) >= 100 ? 'full' : `${value} busy`);

/** "38% busy", "25 GB free", "412 GB free": the three facts, in the words the page uses. */
export function computerFacts(view: SystemView | undefined): readonly Fact[] {
  const tiles = view === undefined ? [] : tilesOf(view);
  const tile = (id: Tile['id']): Tile | undefined => tiles.find(entry => entry.id === id);
  return [
    factOf(tile('load'), 'Processor', processorWords),
    factOf(tile('memory'), 'Memory', value => value),
    factOf(tile('disk'), 'Disk', value => value),
  ];
}

export function ThisComputerPanel({ client }: { readonly client: UsageClient }) {
  const connection = useDaemonConnection();
  const visible = useDocumentVisible();
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  /** When the last read that answered did, and how to read again: the computer coming back asks for it (no timer). */
  const lastOkAt = useRef<number | undefined>(undefined);
  const readAgain = useRef<() => void>(() => undefined);
  useComputerBack(before => {
    if (staleAfterGap(lastOkAt.current, before)) readAgain.current();
  });
  useEffect(() => {
    if (!visible) return undefined;
    const controller = new AbortController();
    const run = (): void => {
      fetchSystem(client, controller.signal).then(
        view => {
          if (controller.signal.aborted) return;
          lastOkAt.current = Date.now();
          setRead({ kind: 'ready', view });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const refusal = callRefusal(error);
          const refused = refusal !== undefined && (refusal.status === 404 || refusal.status === 403);
          // A refusal is an answer: the card stays away until the page is opened again. Only an unreachable machine reads when it is back.
          if (refused) lastOkAt.current = Date.now();
          // A failed read keeps what was known; with nothing known the facts say "not known".
          setRead(held => (held.kind === 'ready' ? held : { kind: refused ? 'refused' : 'unknown' }));
        },
      );
    };
    readAgain.current = run;
    run();
    return () => {
      readAgain.current = () => undefined;
      controller.abort();
    };
  }, [client, visible]);
  if (read.kind === 'reading' || read.kind === 'refused') return null;
  return (
    <HomeCard title="This computer" link={{ label: 'System', to: daemonInsightsSystemPath(connection.daemonId) }}>
      <FactRow facts={computerFacts(read.kind === 'ready' ? read.view : undefined)} />
    </HomeCard>
  );
}
